import { Router } from 'express';
import { db, nowIso, runInTransaction } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { idempotencyGuard } from '../middleware/idempotency';
import { nextDocNo } from '../services/docNo';
import { adjustLedger, recalculateMovingAvgCost, recommendPutawayLocation, getLocationInfo } from '../services/ledger';
import { recordBillEntry } from '../services/billing';
import { writeAuditLog } from '../services/audit';

const router = Router();

// 入库单列表（支持按 RK / RS / RT 筛选）
router.get('/inbound', authenticate, (req, res) => {
  const { docType, status, keyword } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];
  if (docType) {
    conds.push('doc_type = ?');
    params.push(String(docType));
  }
  if (status) {
    conds.push('status = ?');
    params.push(String(status));
  }
  if (keyword) {
    conds.push('(doc_no LIKE ? OR supplier_name LIKE ? OR source_order_no LIKE ? OR box_code LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const orders = db
    .prepare(`SELECT * FROM inbound_order WHERE ${conds.join(' AND ')} ORDER BY id DESC`)
    .all(...params) as any[];

  const lines = db
    .prepare(`
      SELECT l.*, s.cn_name, s.avg_cost
      FROM inbound_line l
      LEFT JOIN sku s ON s.sku_code = l.sku_code
      ORDER BY l.id ASC
    `)
    .all() as any[];

  const qcList = db.prepare('SELECT * FROM qc_order ORDER BY id DESC').all() as any[];

  const lineMap = new Map<string, any[]>();
  for (const l of lines) {
    const arr = lineMap.get(l.doc_no) || [];
    arr.push(l);
    lineMap.set(l.doc_no, arr);
  }

  const qcMap = new Map<string, any[]>();
  for (const q of qcList) {
    const arr = qcMap.get(q.rt_doc_no) || [];
    arr.push(q);
    qcMap.set(q.rt_doc_no, arr);
  }

  res.json({
    ok: true,
    data: orders.map((o) => ({
      ...o,
      lines: lineMap.get(o.doc_no) || [],
      qcOrders: qcMap.get(o.doc_no) || []
    }))
  });
});

// 推荐上架库位辅助接口
router.get('/inbound/recommend-location', authenticate, (req, res) => {
  const skuCode = String(req.query.skuCode || '');
  const qty = Math.max(1, Number(req.query.qty || 1));
  const grade = String(req.query.grade || 'GOOD');
  const preferredZones =
    grade === 'DEFECTIVE' ? ['DEFECTIVE'] : grade === 'SCRAP_PENDING' ? ['SCRAP'] : ['PICK', 'GOOD_STORE'];
  const suggested = recommendPutawayLocation(skuCode, qty, preferredZones);
  res.json({ ok: true, data: { suggestedLocation: suggested } });
});

/**
 * 新建入库收货单（同时支持三种模式：RK 正向大批量 / RS 散货上架 / RT 逆向退货）
 * 收货后数量先进入「收货暂存区(RECEIVING)」或「退货暂存区(RETURN_STAGING)」，明确不计入可售量！
 */
router.post('/inbound/receive', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER'), idempotencyGuard, (req, res) => {
  const { docType, supplierCode, supplierName, sourceOrderNo, boxCode, remark, lines } = req.body || {};
  if (!['RK', 'RS', 'RT'].includes(docType)) {
    res.status(400).json({ ok: false, message: '入库模式仅支持 RK（大批量采购）、RS（散货）、RT（逆向退货）' });
    return;
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    res.status(400).json({ ok: false, message: '请至少录入一行入库商品明细' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      const docNo = nextDocNo(docType);
      const now = nowIso();
      const stagingZone = docType === 'RT' ? 'RETURN_STAGING' : 'RECEIVING';
      const stagingLocRow = db
        .prepare(`SELECT location_code FROM location WHERE zone_code = ? AND status = 'ACTIVE' ORDER BY location_code ASC LIMIT 1`)
        .get(stagingZone) as { location_code: string } | undefined;

      if (!stagingLocRow) {
        throw new Error(`系统未配置可用的 ${stagingZone} 暂存库位`);
      }

      let totalQty = 0;
      for (const item of lines) {
        const qty = Number(item.qty || 0);
        if (!item.skuCode || qty <= 0) {
          throw new Error('每行必须选择有效 SKU 且数量大于 0');
        }
        const skuRow = db.prepare('SELECT sku_code, avg_cost, status FROM sku WHERE sku_code = ?').get(item.skuCode) as any;
        if (!skuRow) throw new Error(`SKU [${item.skuCode}] 不存在`);
        if (skuRow.status !== 'ACTIVE' && docType !== 'RT') {
          throw new Error(`SKU [${item.skuCode}] 已停用，禁止正向采购入库`);
        }
        totalQty += qty;
      }

      db.prepare(`
        INSERT INTO inbound_order
          (doc_no, doc_type, supplier_code, supplier_name, source_order_no, box_code, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?, 0, ?, ?, ?, ?, ?)
      `).run(
        docNo,
        docType,
        String(supplierCode || (docType === 'RT' ? 'PDD_SHOP' : 'SUP_DEFAULT')),
        String(supplierName || (docType === 'RT' ? '客户退货回仓' : '手机壳合作工厂')),
        String(sourceOrderNo || ''),
        String(boxCode || ''),
        totalQty,
        totalQty,
        String(remark || ''),
        req.user!.username,
        req.terminal || 'WEB',
        now,
        now
      );

      for (const item of lines) {
        const qty = Number(item.qty);
        const skuRow = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(item.skuCode) as any;
        const unitPrice = item.unitPrice !== undefined && item.unitPrice !== '' ? Number(item.unitPrice) : Number(skuRow.avg_cost || 0);
        const suggestedLoc =
          docType === 'RT'
            ? recommendPutawayLocation(item.skuCode, qty, ['DEFECTIVE'])
            : recommendPutawayLocation(item.skuCode, qty, docType === 'RK' ? ['GOOD_STORE', 'PICK'] : ['PICK', 'GOOD_STORE']);

        db.prepare(`
          INSERT INTO inbound_line
            (doc_no, sku_code, batch_no, expected_qty, received_qty, putaway_qty, unit_price, staging_location, suggested_location, status)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'RECEIVED')
        `).run(docNo, item.skuCode, String(item.batchNo || 'DEFAULT'), qty, qty, unitPrice, stagingLocRow.location_code, suggestedLoc);

        // 写入暂存区台账（明确不计入可售量！）
        adjustLedger({
          docNo,
          docType,
          skuCode: item.skuCode,
          locationCode: stagingLocRow.location_code,
          batchNo: String(item.batchNo || 'DEFAULT'),
          status: docType === 'RT' ? 'RETURN_STAGING' : 'RECEIVING',
          qtyDelta: qty,
          statusTo: docType === 'RT' ? 'RETURN_STAGING' : 'RECEIVING',
          operator: req.user!.username,
          terminal: req.terminal || 'WEB',
          remark: `${docType} 收货登记进入暂存区（未上架不计入在仓库存）`,
          skipCapacityCheck: false
        });
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '入库中心',
        action: `创建${docType}收货单并登记入暂存区`,
        docNo,
        afterValue: { docType, totalQty, lineCount: lines.length }
      });

      return { docNo, totalQty, stagingLocation: stagingLocRow.location_code };
    });

    res.json({ ok: true, message: `收货成功，单号 ${result.docNo}（已记入暂存区，待上架确认后计入在仓库存）`, data: result });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * 上架确认（支持 RK 大批量一次确认多行、RS 散货逐行确认、RT 逆向退货质检分级上架）
 * 严格遵循规则：
 * - 从暂存区扣减，写入目标库位（校验库位容量与混放规则）
 * - RK/RS 正向入库按移动加权平均法重算 SKU 成本，并写入入库账单流水
 * - RT 退货先生成 QC 质检单，良品入良品区，不良品入不良品区（待复检，不计可售）
 */
router.post('/inbound/:docNo/putaway', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER'), idempotencyGuard, (req, res) => {
  const docNo = String(req.params.docNo);
  const { items } = req.body || {}; // [{ lineId, targetLocation, qty?, overrideReason?, qcGrade?, qcRemark? }]

  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ ok: false, message: '请指定需要上架确认的明细行与目标库位' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      const order = db.prepare('SELECT * FROM inbound_order WHERE doc_no = ?').get(docNo) as any;
      if (!order) throw new Error(`入库单 ${docNo} 不存在`);
      if (order.status === 'COMPLETED' || order.status === 'CANCELLED') {
        throw new Error(`入库单 ${docNo} 当前状态为 ${order.status}，无法重复上架`);
      }

      let processedQty = 0;

      for (const it of items) {
        const line = db.prepare('SELECT * FROM inbound_line WHERE id = ? AND doc_no = ?').get(Number(it.lineId), docNo) as any;
        if (!line) throw new Error(`明细行 ${it.lineId} 不存在`);

        const remain = line.received_qty - line.putaway_qty;
        if (remain <= 0) continue;

        const putQty = it.qty ? Math.min(remain, Number(it.qty)) : remain;
        if (putQty <= 0) throw new Error('上架数量必须大于 0');

        const targetLocCode = String(it.targetLocation || line.suggested_location || '').trim().toUpperCase();
        if (!targetLocCode) throw new Error(`SKU ${line.sku_code} 必须指定目标库位`);

        // 人工改库位需记录原因
        if (line.suggested_location && targetLocCode !== line.suggested_location && order.doc_type !== 'RT') {
          if (!it.overrideReason || !String(it.overrideReason).trim()) {
            throw new Error(`修改系统推荐库位（${line.suggested_location} -> ${targetLocCode}）必须填写改位原因`);
          }
        }

        const targetLoc = getLocationInfo(targetLocCode);
        const isRT = order.doc_type === 'RT';
        const qcGrade: 'GOOD' | 'DEFECTIVE' | 'SCRAP_PENDING' = isRT
          ? (['GOOD', 'DEFECTIVE', 'SCRAP_PENDING'].includes(it.qcGrade) ? it.qcGrade : 'DEFECTIVE')
          : 'GOOD';

        // 校验库区匹配：良品只能进可售库区，不良品进不良品区，待销毁进销毁区
        if (qcGrade === 'GOOD' && targetLoc.sellable_flag !== 1) {
          throw new Error(`良品必须上架至良品存储区或拣货区，库位 ${targetLocCode} 属于 ${targetLoc.zone_name}`);
        }
        if (qcGrade === 'DEFECTIVE' && targetLoc.zone_code !== 'DEFECTIVE') {
          throw new Error(`质检不良品必须入不良品区（DEFECTIVE），当前选择库位 ${targetLocCode} 属于 ${targetLoc.zone_name}`);
        }
        if (qcGrade === 'SCRAP_PENDING' && targetLoc.zone_code !== 'SCRAP') {
          throw new Error(`待销毁品必须入销毁待处理区（SCRAP），当前选择库位 ${targetLocCode} 属于 ${targetLoc.zone_name}`);
        }

        const fromStatus = isRT ? 'RETURN_STAGING' : 'RECEIVING';

        // 1. 若是正向入库（RK / RS），在台账增加前按移动加权平均法重算最新成本
        let costAfter = Number(line.unit_price || 0);
        if (!isRT) {
          costAfter = recalculateMovingAvgCost(line.sku_code, putQty, Number(line.unit_price || 0));
        } else {
          const skuRow = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(line.sku_code) as any;
          costAfter = Number(skuRow?.avg_cost || line.unit_price || 0);
        }

        // 2. 暂存区扣减
        adjustLedger({
          docNo,
          docType: order.doc_type,
          skuCode: line.sku_code,
          locationCode: line.staging_location,
          batchNo: line.batch_no,
          status: fromStatus,
          qtyDelta: -putQty,
          locationFrom: line.staging_location,
          locationTo: targetLocCode,
          statusFrom: fromStatus,
          statusTo: qcGrade,
          operator: req.user!.username,
          terminal: req.terminal || 'WEB',
          remark: '上架移出暂存区'
        });

        // 3. 目标库位增加（自动触发分区受控混放 + 容量校验）
        adjustLedger({
          docNo,
          docType: order.doc_type,
          skuCode: line.sku_code,
          locationCode: targetLocCode,
          batchNo: line.batch_no,
          status: qcGrade,
          qtyDelta: putQty,
          locationFrom: line.staging_location,
          locationTo: targetLocCode,
          statusFrom: fromStatus,
          statusTo: qcGrade,
          operator: req.user!.username,
          terminal: req.terminal || 'WEB',
          remark: isRT ? `退货质检(${qcGrade})上架` : `${order.doc_type} 上架确认`
        });

        // 4. 若是逆向退货 RT，生成 QC 质检分级单
        if (isRT) {
          const qcNo = nextDocNo('QC');
          db.prepare(`
            INSERT INTO qc_order (qc_no, rt_doc_no, inbound_line_id, sku_code, grade, qty, inspector, remark, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(qcNo, docNo, line.id, line.sku_code, qcGrade, putQty, req.user!.username, String(it.qcRemark || ''), nowIso());
        }

        // 5. 自动派生财务入库账单（正向入库全量入账；退货仅良品入账，不良品待复检后判定）
        if (!isRT || qcGrade === 'GOOD') {
          recordBillEntry({
            billType: 'IN',
            docNo,
            docType: order.doc_type,
            skuCode: line.sku_code,
            qty: putQty,
            unitPrice: isRT ? costAfter : Number(line.unit_price || 0),
            costPrice: costAfter,
            subject: isRT ? '退货良品入库' : '采购入库成本',
            partnerCode: order.supplier_code,
            partnerName: order.supplier_name,
            zoneCode: targetLoc.zone_code
          });
        }

        const nextLinePutaway = line.putaway_qty + putQty;
        db.prepare(`
          UPDATE inbound_line
          SET putaway_qty = ?, target_location = ?, override_reason = ?, qc_grade = ?,
              status = CASE WHEN ? >= received_qty THEN 'COMPLETED' ELSE 'PARTIAL' END
          WHERE id = ?
        `).run(nextLinePutaway, targetLocCode, String(it.overrideReason || ''), qcGrade, nextLinePutaway, line.id);

        processedQty += putQty;
      }

      // 更新主单状态机
      const sums = db
        .prepare('SELECT COALESCE(SUM(putaway_qty), 0) AS p, COALESCE(SUM(received_qty), 0) AS r FROM inbound_line WHERE doc_no = ?')
        .get(docNo) as { p: number; r: number };
      const nextStatus = sums.p >= sums.r ? 'COMPLETED' : sums.p > 0 ? 'PARTIAL' : 'IN_PROGRESS';

      db.prepare('UPDATE inbound_order SET putaway_qty = ?, status = ?, updated_at = ? WHERE doc_no = ?').run(
        sums.p,
        nextStatus,
        nowIso(),
        docNo
      );

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '入库中心',
        action: '确认上架并更新台账',
        docNo,
        beforeValue: { status: order.status, putaway_qty: order.putaway_qty },
        afterValue: { status: nextStatus, putaway_qty: sums.p, processedQty }
      });

      return { docNo, processedQty, status: nextStatus };
    });

    res.json({ ok: true, message: `上架确认成功，本次上架 ${result.processedQty} 件`, data: result });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

export default router;
