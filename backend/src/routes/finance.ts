import { Router } from 'express';
import { db, nowIso } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { runThreeWayReconcile } from '../services/billing';
import { writeAuditLog } from '../services/audit';

const router = Router();

function buildBillFilter(query: any) {
  const conds: string[] = ['1=1'];
  const params: any[] = [];

  if (query.billType && ['IN', 'OUT', 'LOSS'].includes(String(query.billType))) {
    conds.push('b.bill_type = ?');
    params.push(String(query.billType));
  }

  const periodMode = String(query.periodMode || 'DAY').toUpperCase();
  if (periodMode === 'MONTH' && query.month) {
    // YYYY-MM
    conds.push('b.occurred_at LIKE ?');
    params.push(`${String(query.month)}%`);
  } else if (periodMode === 'YEAR' && query.year) {
    // YYYY
    conds.push('b.occurred_at LIKE ?');
    params.push(`${String(query.year)}%`);
  } else {
    if (query.startDate) {
      conds.push('b.occurred_at >= ?');
      params.push(`${String(query.startDate)} 00:00:00`);
    }
    if (query.endDate) {
      conds.push('b.occurred_at <= ?');
      params.push(`${String(query.endDate)} 23:59:59`);
    }
  }

  if (query.skuCode) {
    conds.push('b.sku_code LIKE ?');
    params.push(`%${String(query.skuCode).trim()}%`);
  }
  if (query.partnerCode) {
    conds.push('(b.partner_code = ? OR b.partner_name LIKE ?)');
    params.push(String(query.partnerCode), `%${String(query.partnerCode)}%`);
  }
  if (query.docType) {
    conds.push('b.doc_type = ?');
    params.push(String(query.docType));
  }
  if (query.zoneCode) {
    conds.push('b.zone_code = ?');
    params.push(String(query.zoneCode));
  }

  return { whereSql: conds.join(' AND '), params, periodMode };
}

/**
 * 表 6-1 契约接口：/api/bill/query
 * 三类账单（IN 入库 / OUT 出库 / LOSS 损耗不良品销毁）统一按日/月/年区间查询聚合（绝不手工录入！）
 */
router.get('/bill/query', authenticate, (req, res) => {
  const { whereSql, params, periodMode } = buildBillFilter(req.query);

  const entries = db
    .prepare(`
      SELECT b.*, s.cn_name
      FROM bill_entry b
      LEFT JOIN sku s ON s.sku_code = b.sku_code
      WHERE ${whereSql}
      ORDER BY b.occurred_at DESC, b.id DESC
    `)
    .all(...params) as any[];

  const summary = db
    .prepare(`
      SELECT
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'IN' THEN amount ELSE 0 END), 2), 0) AS in_amount,
        COALESCE(SUM(CASE WHEN bill_type = 'IN' THEN qty ELSE 0 END), 0) AS in_qty,
        -- 纯净销售收入、销售成本、销售毛利（严格仅统计销售出库 CK，排除样品领用/补发/调拨 SC 污染）
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'CK' THEN amount ELSE 0 END), 2), 0) AS out_revenue,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'CK' THEN cost_amount ELSE 0 END), 2), 0) AS out_cost,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'CK' THEN (amount - cost_amount) ELSE 0 END), 2), 0) AS out_gross_profit,
        COALESCE(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'CK' THEN qty ELSE 0 END), 0) AS out_qty,
        -- 手动下架出库费用分项（样品/补发/调拨各自独立核算）
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject LIKE '%样品%' THEN cost_amount ELSE 0 END), 2), 0) AS sample_cost,
        COALESCE(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject LIKE '%样品%' THEN qty ELSE 0 END), 0) AS sample_qty,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject LIKE '%补发%' THEN cost_amount ELSE 0 END), 2), 0) AS reship_cost,
        COALESCE(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject LIKE '%补发%' THEN qty ELSE 0 END), 0) AS reship_qty,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject NOT LIKE '%样品%' AND subject NOT LIKE '%补发%' THEN cost_amount ELSE 0 END), 2), 0) AS transfer_cost,
        COALESCE(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' THEN qty ELSE 0 END), 0) AS manual_out_qty,
        -- 损耗与报废销毁成本
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'LOSS' THEN amount ELSE 0 END), 2), 0) AS loss_amount,
        COALESCE(SUM(CASE WHEN bill_type = 'LOSS' THEN qty ELSE 0 END), 0) AS loss_qty,
        COUNT(*) AS total_rows
      FROM bill_entry b
      WHERE ${whereSql}
    `)
    .get(...params) as any;

  // 统计当前筛选项下的已出库订单笔数，供拼多多真实利润分析按单估算快递/包装成本
  const shippedOrderCount = (
    db
      .prepare(`
        SELECT COUNT(DISTINCT order_no) AS cnt
        FROM bill_entry b
        WHERE ${whereSql} AND b.bill_type = 'OUT' AND b.doc_type = 'CK' AND b.order_no != ''
      `)
      .get(...params) as any
  ).cnt;
  summary.shipped_order_count = Number(shippedOrderCount || 0);

  // 按日/月/年聚合分组汇总（展示“同一份流水上的三种聚合区间”）
  const groupExpr =
    periodMode === 'YEAR' ? 'substr(b.occurred_at, 1, 7)' : periodMode === 'MONTH' ? 'substr(b.occurred_at, 1, 10)' : 'substr(b.occurred_at, 1, 10)';

  const trend = db
    .prepare(`
      SELECT ${groupExpr} AS period_key,
             b.bill_type,
             SUM(b.qty) AS qty,
             ROUND(SUM(b.amount), 2) AS amount,
             ROUND(SUM(b.cost_amount), 2) AS cost_amount,
             ROUND(SUM(b.gross_profit), 2) AS gross_profit
      FROM bill_entry b
      WHERE ${whereSql}
      GROUP BY period_key, b.bill_type
      ORDER BY period_key ASC
    `)
    .all(...params);

  res.json({
    ok: true,
    data: {
      costingMethod: '移动加权平均法（已冻结）',
      summary,
      trend,
      entries
    }
  });
});

// 财务审核单条账单流水（只审核不修改金额！）
router.post('/bill/:id/audit', authenticate, requireRoles('ADMIN', 'FINANCE'), (req, res) => {
  const row = db.prepare('SELECT * FROM bill_entry WHERE id = ?').get(Number(req.params.id)) as any;
  if (!row) {
    res.status(404).json({ ok: false, message: '账单流水不存在' });
    return;
  }
  db.prepare(`UPDATE bill_entry SET audit_status = 'AUDITED', audited_by = ?, audited_at = ? WHERE id = ?`).run(
    req.user!.username,
    nowIso(),
    row.id
  );
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '财务账单',
    action: '财务审核通过账单流水',
    docNo: row.doc_no,
    afterValue: { billId: row.id, amount: row.amount }
  });
  res.json({ ok: true, message: '账单流水已审核确认' });
});

// 账单导出（CSV，带导出操作审计记录与导出人水印信息）
router.get('/bill/export', authenticate, requireRoles('ADMIN', 'FINANCE', 'SUPERVISOR'), (req, res) => {
  const { whereSql, params } = buildBillFilter(req.query);
  const rows = db
    .prepare(`
      SELECT b.*, s.cn_name
      FROM bill_entry b
      LEFT JOIN sku s ON s.sku_code = b.sku_code
      WHERE ${whereSql}
      ORDER BY b.occurred_at DESC
    `)
    .all(...params) as any[];

  const header = ['账单类型', '单据号', '单据类型', '关联订单号', 'SKU编码', '商品名称', '数量', '单价', '移动加权成本', '金额', '成本总额', '毛利', '科目', '往来方', '库区', '原因', '审批人', '审核状态', '发生时间'];
  const typeLabel: Record<string, string> = { IN: '入库账单', OUT: '出库账单', LOSS: '损耗不良品销毁账单' };
  const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;

  const lines = [
    `# 导出人: ${req.user!.displayName} (${req.user!.username}) | 导出时间: ${nowIso()} | 计价法: 移动加权平均`,
    header.map(esc).join(','),
    ...rows.map((r) =>
      [
        typeLabel[r.bill_type] || r.bill_type,
        r.doc_no,
        r.doc_type,
        r.order_no,
        r.sku_code,
        r.cn_name || '',
        r.qty,
        r.unit_price,
        r.cost_price,
        r.amount,
        r.cost_amount,
        r.gross_profit,
        r.subject,
        r.partner_name || r.partner_code,
        r.zone_code,
        r.reason,
        r.approver,
        r.audit_status === 'AUDITED' ? '已审核' : '待审核',
        r.occurred_at
      ]
        .map(esc)
        .join(',')
    )
  ];

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '财务账单',
    action: `导出账单CSV（共 ${rows.length} 条）`,
    afterValue: req.query
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="erp_bills_${Date.now()}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
});

// 每日三方对账记录与手动触发
router.get('/finance/reconcile', authenticate, (_req, res) => {
  const runs = db.prepare('SELECT * FROM reconcile_run ORDER BY id DESC LIMIT 20').all();
  const diffs = db.prepare('SELECT * FROM reconcile_diff ORDER BY id DESC LIMIT 100').all();
  res.json({ ok: true, data: { runs, diffs } });
});

router.post('/finance/reconcile/run', authenticate, requireRoles('ADMIN', 'FINANCE', 'SUPERVISOR'), (req, res) => {
  const result = runThreeWayReconcile(req.user!.username);
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '三方对账',
    action: `手动触发三方对账（结果：${result.status}，异常数：${result.diffCount}）`,
    afterValue: result
  });
  res.json({ ok: true, message: result.summary, data: result });
});

router.post('/finance/reconcile/diffs/:id/handle', authenticate, requireRoles('ADMIN', 'FINANCE', 'SUPERVISOR'), (req, res) => {
  const { note } = req.body || {};
  db.prepare('UPDATE reconcile_diff SET handled = 1, handled_by = ?, handled_note = ? WHERE id = ?').run(
    req.user!.username,
    String(note || '已核实处理'),
    Number(req.params.id)
  );
  res.json({ ok: true, message: '对账异常已标记处理' });
});

export default router;
