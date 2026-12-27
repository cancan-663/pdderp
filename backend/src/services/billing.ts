import { db, nowIso, todayDateStr, runInTransaction } from '../db/connection';

export interface BillEntryInput {
  billType: 'IN' | 'OUT' | 'LOSS';
  docNo: string;
  docType: string;
  orderNo?: string;
  skuCode: string;
  qty: number;
  unitPrice: number;
  costPrice: number;
  subject: string;
  partnerCode?: string;
  partnerName?: string;
  zoneCode?: string;
  reason?: string;
  approver?: string;
  occurredAt?: string;
}

/**
 * 财务账单流水唯一写入口：只能由已完成业务单据自动派生，严禁人工直接录入金额。
 */
export function recordBillEntry(input: BillEntryInput): void {
  const amount = Number((input.qty * input.unitPrice).toFixed(2));
  const costAmount = Number((input.qty * input.costPrice).toFixed(2));
  // 仅销售出库（CK）核算销售毛利；样品领用/售后补发/内部调拨（SC）单独归集费用成本，不污染销售毛利！
  const grossProfit = input.billType === 'OUT' && input.docType === 'CK' ? Number((amount - costAmount).toFixed(2)) : 0;

  db.prepare(`
    INSERT INTO bill_entry
      (bill_type, doc_no, doc_type, order_no, sku_code, qty, unit_price, cost_price,
       amount, cost_amount, gross_profit, subject, partner_code, partner_name,
       zone_code, reason, approver, audit_status, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
  `).run(
    input.billType,
    input.docNo,
    input.docType,
    input.orderNo || '',
    input.skuCode,
    input.qty,
    Number(input.unitPrice.toFixed(4)),
    Number(input.costPrice.toFixed(4)),
    amount,
    costAmount,
    grossProfit,
    input.subject,
    input.partnerCode || '',
    input.partnerName || '',
    input.zoneCode || '',
    input.reason || '',
    input.approver || '',
    input.occurredAt || nowIso()
  );
}

/**
 * 每日三方对账引擎（文档 4.5 & 6.1 & 4.2.3）：
 * 1. 订单与出库核对：已确认/拣货中/已出库订单行总数 vs 对应 CK 出库任务数
 * 2. 台账与流水核对：当前台账实物总量 vs inventory_log 累计净变动量
 * 3. 账单与单据核对：已出库销售订单总金额 vs OUT(ORDER) 账单流水总金额，已完成销毁单损失金额 vs LOSS(XH) 账单流水
 * 4. 不良品区闭合核对：不良品入账量 vs (当前不良品存量 + 复检返良 + 复检转报废)
 * 差异仅写入 reconcile_diff 告警，绝不自动篡改业务数据。
 */
export function runThreeWayReconcile(operator = 'SYSTEM_JOB', bizDate = todayDateStr()) {
  return runInTransaction(() => {
    const diffs: Array<{ checkType: string; detail: string }> = [];

    // 检查 1：订单与出库任务一致性
    const missingOutbound = db
      .prepare(`
        SELECT o.order_no, o.status
        FROM sales_order o
        LEFT JOIN outbound_task t ON t.order_no = o.order_no AND t.source_type = 'ORDER'
        WHERE o.status IN ('CONFIRMED','PICKING','SHIPPED','COMPLETED')
          AND t.id IS NULL
      `)
      .all() as Array<{ order_no: string; status: string }>;
    for (const m of missingOutbound) {
      diffs.push({
        checkType: 'ORDER_VS_OUTBOUND',
        detail: `订单 ${m.order_no} 状态为 ${m.status}，但缺失对应的销售出库任务 CK`
      });
    }

    // 检查 2：台账实物总量 vs 台账变动流水净增量（按 SKU 逐一核对）
    const ledgerVsLog = db
      .prepare(`
        SELECT
          s.sku_code,
          COALESCE((SELECT SUM(qty) FROM inventory_ledger WHERE sku_code = s.sku_code), 0) AS ledger_qty,
          COALESCE((SELECT SUM(qty_delta) FROM inventory_log WHERE sku_code = s.sku_code), 0) AS log_qty
        FROM sku s
      `)
      .all() as Array<{ sku_code: string; ledger_qty: number; log_qty: number }>;
    for (const r of ledgerVsLog) {
      if (Number(r.ledger_qty) !== Number(r.log_qty)) {
        diffs.push({
          checkType: 'LEDGER_VS_LOG',
          detail: `SKU [${r.sku_code}] 台账实物总量(${r.ledger_qty}) 与 变动流水净增量(${r.log_qty}) 不一致`
        });
      }
    }

    // 检查 3：订单待出库锁定明细 vs 台账 locked_qty 核对
    const allocVsLocked = db
      .prepare(`
        SELECT
          COALESCE((SELECT SUM(qty) FROM order_stock_allocation WHERE released = 0), 0) AS alloc_qty,
          COALESCE((SELECT SUM(locked_qty) FROM inventory_ledger), 0) AS ledger_locked_qty
      `)
      .get() as { alloc_qty: number; ledger_locked_qty: number };
    if (Number(allocVsLocked.alloc_qty) !== Number(allocVsLocked.ledger_locked_qty)) {
      diffs.push({
        checkType: 'ALLOC_VS_LOCKED',
        detail: `待出库订单锁定明细之和(${allocVsLocked.alloc_qty}) 与 台账 locked_qty 之和(${allocVsLocked.ledger_locked_qty}) 不一致`
      });
    }

    // 检查 4：销售订单已出库金额 vs 出库账单流水金额
    const orderVsBill = db
      .prepare(`
        SELECT
          COALESCE((SELECT ROUND(SUM(total_amount), 2) FROM sales_order WHERE status IN ('SHIPPED','COMPLETED')), 0) AS shipped_order_amt,
          COALESCE((SELECT ROUND(SUM(amount), 2) FROM bill_entry WHERE bill_type = 'OUT' AND doc_type = 'CK'), 0) AS bill_out_amt
      `)
      .get() as { shipped_order_amt: number; bill_out_amt: number };
    if (Math.abs(Number(orderVsBill.shipped_order_amt) - Number(orderVsBill.bill_out_amt)) > 0.05) {
      diffs.push({
        checkType: 'BILL_VS_ORDER_AMOUNT',
        detail: `已出库销售订单总额(¥${orderVsBill.shipped_order_amt}) 与 销售出库账单总额(¥${orderVsBill.bill_out_amt}) 存在差异`
      });
    }

    // 检查 5：销毁单金额 vs 损耗销毁账单金额
    const destroyVsBill = db
      .prepare(`
        SELECT
          COALESCE((SELECT ROUND(SUM(loss_amount), 2) FROM destroy_order WHERE status = 'COMPLETED'), 0) AS destroy_amt,
          COALESCE((SELECT ROUND(SUM(amount), 2) FROM bill_entry WHERE bill_type = 'LOSS' AND doc_type = 'XH'), 0) AS bill_loss_amt
      `)
      .get() as { destroy_amt: number; bill_loss_amt: number };
    if (Math.abs(Number(destroyVsBill.destroy_amt) - Number(destroyVsBill.bill_loss_amt)) > 0.05) {
      diffs.push({
        checkType: 'BILL_VS_DESTROY_AMOUNT',
        detail: `已完成销毁单总额(¥${destroyVsBill.destroy_amt}) 与 损耗账单 XH 总额(¥${destroyVsBill.bill_loss_amt}) 存在差异`
      });
    }

    // 检查 6：不良品区账实闭合核对
    const defectiveCheck = db
      .prepare(`
        SELECT
          COALESCE((SELECT SUM(qty_delta) FROM inventory_log WHERE status_to = 'DEFECTIVE' AND qty_delta > 0), 0) AS def_in,
          COALESCE((SELECT SUM(-qty_delta) FROM inventory_log WHERE status_from = 'DEFECTIVE' AND qty_delta < 0), 0) AS def_out,
          COALESCE((SELECT SUM(qty) FROM inventory_ledger WHERE status = 'DEFECTIVE'), 0) AS def_current
      `)
      .get() as { def_in: number; def_out: number; def_current: number };
    if (Number(defectiveCheck.def_in) - Number(defectiveCheck.def_out) !== Number(defectiveCheck.def_current)) {
      diffs.push({
        checkType: 'DEFECTIVE_CLOSURE',
        detail: `不良品区出入库不闭合：入(${defectiveCheck.def_in}) - 出(${defectiveCheck.def_out}) ≠ 当前不良品存量(${defectiveCheck.def_current})`
      });
    }

    const totalChecks = 6;
    const status = diffs.length === 0 ? 'PASS' : 'WARN';
    const summary =
      diffs.length === 0
        ? `全部 ${totalChecks} 项三方对账通过（订单/出库/台账/待出库锁/财务账单/不良品闭合 100% 一致）`
        : `发现 ${diffs.length} 项对账异常，已写入异常表待人工核查（系统未自动修改数据）`;

    const runRes = db
      .prepare(`
        INSERT INTO reconcile_run (biz_date, total_checks, diff_count, status, summary, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(bizDate, totalChecks, diffs.length, status, summary, operator, nowIso());
    const runId = Number(runRes.lastInsertRowid);

    for (const d of diffs) {
      db.prepare(`
        INSERT INTO reconcile_diff (run_id, biz_date, check_type, diff_detail, handled, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(runId, bizDate, d.checkType, d.detail, nowIso());
    }

    return {
      runId,
      bizDate,
      totalChecks,
      diffCount: diffs.length,
      status,
      summary,
      diffs
    };
  });
}
