import { Router } from 'express';
import { db, todayDateStr } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { getGlobalStockSummary, getStockBoardBySku } from '../services/ledger';
import { notifyOutboundForOrder } from './orders';

const router = Router();

function dateOffsetStr(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 老板经营工作台总览接口（支持 range=today | 7d）
 * 修复：
 * 1. 库存汇总统一调用 getGlobalStockSummary()，独立拆出 frozen_qty，与客户可售 100% 一致
 * 2. 低库存预警返回准确全量总数 lowStockTotalCount，绝不被 LIMIT 8 截断
 * 3. 销售毛利严格仅统计销售出库 CK，排除样品领用/补发/调拨 SC 污染
 */
router.get('/dashboard/overview', authenticate, (req, res) => {
  const range = String(req.query.range || 'today') === '7d' ? '7d' : 'today';
  const today = todayDateStr();
  const startDate = range === '7d' ? dateOffsetStr(6) : today;
  const startTs = `${startDate} 00:00:00`;

  const prevStartDate = range === '7d' ? dateOffsetStr(13) : dateOffsetStr(1);
  const prevEndDate = range === '7d' ? dateOffsetStr(7) : dateOffsetStr(1);
  const prevStartTs = `${prevStartDate} 00:00:00`;
  const prevEndTs = `${prevEndDate} 23:59:59`;

  const stockSummary = getGlobalStockSummary();

  // 当前周期有效订单指标
  const periodOrders = db
    .prepare(`
      SELECT
        COUNT(*) AS order_count,
        COALESCE(SUM(total_qty), 0) AS total_qty,
        COALESCE(ROUND(SUM(total_amount), 2), 0) AS valid_order_amount,
        SUM(CASE WHEN source = 'PDD_IMPORT' THEN 1 ELSE 0 END) AS pdd_orders,
        SUM(CASE WHEN source = 'PORTAL' THEN 1 ELSE 0 END) AS portal_orders
      FROM sales_order
      WHERE status != 'CANCELLED' AND created_at >= ?
    `)
    .get(startTs) as any;

  // 对比上周期（昨日 或 上一个 7 天）
  const prevOrders = db
    .prepare(`
      SELECT
        COUNT(*) AS order_count,
        COALESCE(ROUND(SUM(total_amount), 2), 0) AS valid_order_amount
      FROM sales_order
      WHERE status != 'CANCELLED' AND created_at >= ? AND created_at <= ?
    `)
    .get(prevStartTs, prevEndTs) as any;

  // 当前周期纯净销售出库额与销售毛利（严格 doc_type = 'CK'，彻底排除样品领用等 SC 污染！）
  const periodSales = db
    .prepare(`
      SELECT
        COUNT(DISTINCT doc_no) AS shipped_task_count,
        COALESCE(SUM(qty), 0) AS shipped_qty,
        COALESCE(ROUND(SUM(amount), 2), 0) AS sales_revenue,
        COALESCE(ROUND(SUM(cost_amount), 2), 0) AS sales_cost,
        COALESCE(ROUND(SUM(amount - cost_amount), 2), 0) AS sales_gross_profit
      FROM bill_entry
      WHERE bill_type = 'OUT' AND doc_type = 'CK' AND occurred_at >= ?
    `)
    .get(startTs) as any;

  const prevSales = db
    .prepare(`
      SELECT
        COALESCE(ROUND(SUM(amount), 2), 0) AS sales_revenue,
        COALESCE(ROUND(SUM(amount - cost_amount), 2), 0) AS sales_gross_profit
      FROM bill_entry
      WHERE bill_type = 'OUT' AND doc_type = 'CK' AND occurred_at >= ? AND occurred_at <= ?
    `)
    .get(prevStartTs, prevEndTs) as any;

  // 当前未出库订单汇总
  const pendingOrderInfo = db
    .prepare(`
      SELECT
        COUNT(*) AS pending_order_count,
        SUM(CASE WHEN status = 'PENDING_REVIEW' THEN 1 ELSE 0 END) AS pending_review_count,
        COALESCE(SUM(total_qty), 0) AS pending_order_qty
      FROM sales_order
      WHERE status IN ('PENDING_REVIEW','CONFIRMED','PICKING')
    `)
    .get() as any;

  // 全局财务分项汇总（严格区分销售毛利 vs 样品/补发/调拨 vs 报废损失）
  const financeStats = db
    .prepare(`
      SELECT
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'IN' THEN amount ELSE 0 END), 2), 0) AS in_amount,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'CK' THEN amount ELSE 0 END), 2), 0) AS out_revenue,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'CK' THEN (amount - cost_amount) ELSE 0 END), 2), 0) AS gross_profit,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject LIKE '%样品%' THEN cost_amount ELSE 0 END), 2), 0) AS sample_cost,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject LIKE '%补发%' THEN cost_amount ELSE 0 END), 2), 0) AS reship_cost,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'OUT' AND doc_type = 'SC' AND subject NOT LIKE '%样品%' AND subject NOT LIKE '%补发%' THEN cost_amount ELSE 0 END), 2), 0) AS transfer_cost,
        COALESCE(ROUND(SUM(CASE WHEN bill_type = 'LOSS' THEN amount ELSE 0 END), 2), 0) AS loss_amount
      FROM bill_entry
    `)
    .get() as any;

  // 近 7 天每日真实销售出库趋势
  const dayKeys = Array.from({ length: 7 }, (_, i) => dateOffsetStr(6 - i));
  const rawTrend = db
    .prepare(`
      SELECT substr(occurred_at, 1, 10) AS biz_date,
             COALESCE(ROUND(SUM(amount), 2), 0) AS revenue,
             COALESCE(ROUND(SUM(amount - cost_amount), 2), 0) AS gross_profit,
             COALESCE(SUM(qty), 0) AS qty
      FROM bill_entry
      WHERE bill_type = 'OUT' AND doc_type = 'CK' AND occurred_at >= ?
      GROUP BY biz_date
    `)
    .all(`${dayKeys[0]} 00:00:00`) as Array<{ biz_date: string; revenue: number; gross_profit: number; qty: number }>;
  const trendMap = new Map(rawTrend.map((r) => [r.biz_date, r]));
  const salesTrend7d = dayKeys.map((dk) => {
    const hit = trendMap.get(dk);
    return {
      date: dk,
      label: dk === today ? '今天' : dk.slice(5).replace('-', '/'),
      revenue: hit ? Number(hit.revenue) : 0,
      grossProfit: hit ? Number(hit.gross_profit) : 0,
      qty: hit ? Number(hit.qty) : 0
    };
  });

  // 监测被盘点冻结阻塞的出库任务（异常卡单检测！）
  const blockedTasks = db
    .prepare(`
      SELECT ot.task_no, ot.order_no, so.external_order_no, so.source, so.customer_name,
             ol.sku_code, s.cn_name, ol.location_code, ol.qty, l.frozen_doc_no
      FROM outbound_task ot
      JOIN outbound_line ol ON ol.task_no = ot.task_no
      JOIN location l ON l.location_code = ol.location_code
      LEFT JOIN sales_order so ON so.order_no = ot.order_no
      LEFT JOIN sku s ON s.sku_code = ol.sku_code
      WHERE ot.source_type = 'ORDER'
        AND ot.status IN ('PENDING','PICKING')
        AND l.frozen = 1
      ORDER BY ot.id DESC
    `)
    .all() as any[];

  // 监测所有正在盘点冻结中的库位与冻结盘点单
  const frozenLocations = db
    .prepare(`
      SELECT l.location_code, l.frozen_doc_no, z.zone_name,
             COALESCE(SUM(CASE WHEN il.status = 'GOOD' THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS frozen_qty
      FROM location l
      JOIN zone z ON l.zone_code = z.zone_code
      LEFT JOIN inventory_ledger il ON il.location_code = l.location_code AND il.qty > 0
      WHERE l.frozen = 1
      GROUP BY l.location_code
    `)
    .all() as any[];

  // 拼多多未发货订单 48 小时发货倒计时
  const pddPending = db
    .prepare(`
      SELECT order_no, external_order_no, receiver_name, total_qty, total_amount, status, created_at
      FROM sales_order
      WHERE source = 'PDD_IMPORT' AND status IN ('PENDING_REVIEW','CONFIRMED','PICKING')
      ORDER BY created_at ASC
      LIMIT 10
    `)
    .all() as any[];
  const nowMs = Date.now();
  const pddUrgentOrders = pddPending.map((o) => {
    const createdMs = new Date(String(o.created_at).replace(' ', 'T')).getTime() || nowMs;
    const deadlineMs = createdMs + 48 * 3600 * 1000;
    const remainHours = Number(((deadlineMs - nowMs) / 3600000).toFixed(1));
    return {
      ...o,
      remainHours,
      urgency: remainHours <= 0 ? 'OVERDUE' : remainHours <= 12 ? 'URGENT' : 'NORMAL'
    };
  });

  // 全量低库存统计（修复 Bug 2：先算全量准确数量，绝不被 LIMIT 8 截断！）
  const allBoardSkus = getStockBoardBySku({ status: 'ACTIVE' });
  const allLowStockSkus = allBoardSkus
    .filter((s) => s.low_stock)
    .sort((a, b) => a.in_warehouse_qty - b.in_warehouse_qty);
  const lowStockTotalCount = allLowStockSkus.length;
  const lowStockSkus = allLowStockSkus.slice(0, 8);

  // 待办与审批计数
  const pendingReviewOrders = db
    .prepare(`SELECT order_no, customer_name, total_qty, remark FROM sales_order WHERE status = 'PENDING_REVIEW' ORDER BY id DESC LIMIT 5`)
    .all() as any[];
  const pendingInboundList = db
    .prepare(`
      SELECT io.doc_no, io.doc_type, (io.received_qty - io.putaway_qty) AS remain_qty,
             GROUP_CONCAT(s.cn_name || ' ' || (il.received_qty - il.putaway_qty) || '件', ' · ') AS detail_text
      FROM inbound_order io
      JOIN inbound_line il ON il.doc_no = io.doc_no AND il.received_qty > il.putaway_qty
      LEFT JOIN sku s ON s.sku_code = il.sku_code
      WHERE io.status IN ('IN_PROGRESS','PARTIAL')
      GROUP BY io.doc_no
      ORDER BY io.id DESC
    `)
    .all() as any[];
  const pendingDestroyList = db
    .prepare(`
      SELECT d.doc_no, d.sku_code, s.cn_name, d.qty, d.loss_amount, d.status
      FROM destroy_order d
      LEFT JOIN sku s ON s.sku_code = d.sku_code
      WHERE d.status IN ('PENDING_APPROVAL','APPROVED','TAKEN_OFF','REVIEWED')
      ORDER BY d.id DESC
    `)
    .all() as any[];
  const pendingReinspectCount = (db.prepare(`SELECT COUNT(*) AS c FROM reinspect_order WHERE status = 'PENDING_APPROVAL'`).get() as any).c;
  const pendingCountApprove = (db.prepare(`SELECT COUNT(*) AS c FROM count_order WHERE status = 'PENDING_APPROVAL'`).get() as any).c;
  const pendingOutboundPick = (db.prepare(`SELECT COUNT(*) AS c FROM outbound_task WHERE source_type = 'ORDER' AND status IN ('PENDING','PICKING','PACKING')`).get() as any).c;
  const dlqEvents = db.prepare(`SELECT event_id, biz_key, error_msg, created_at FROM mq_event WHERE status = 'DLQ' ORDER BY id DESC`).all() as any[];

  const todos = {
    pendingInboundPutaway: pendingInboundList.length,
    pendingOrderReview: pendingReviewOrders.length,
    pendingOutboundPick,
    pendingCountApprove,
    pendingReinspectApprove: pendingReinspectCount,
    pendingDestroyWorkflow: pendingDestroyList.length,
    dlqCount: dlqEvents.length,
    blockedPickCount: blockedTasks.length,
    lowStockTotalCount
  };

  // 构建经营工作台「优先处理」结构化行动建议（每条均带精准跳转路径与参数）
  const priorityActions: Array<{
    id: string;
    level: 'danger' | 'warning' | 'primary' | 'info';
    icon: string;
    title: string;
    subtitle: string;
    actionLabel: string;
    route: string;
  }> = [];

  if (blockedTasks.length > 0) {
    const first = blockedTasks[0];
    const totalBlockedQty = blockedTasks.reduce((s, x) => s + Number(x.qty || 0), 0);
    priorityActions.push({
      id: 'blocked_pick',
      level: 'warning',
      icon: 'Warning',
      title: `拣货区盘点中，${totalBlockedQty} 件暂时无法拣出`,
      subtitle: `${first.source === 'PDD_IMPORT' ? '拼多多' : first.customer_name} · 单号 ${first.external_order_no || first.order_no} · ${first.cn_name}（冻结盘点单 ${first.frozen_doc_no}）`,
      actionLabel: '查冻结原因',
      route: '/inventory/counts'
    });
  } else if (stockSummary.frozen_qty > 0) {
    priorityActions.push({
      id: 'frozen_stock',
      level: 'warning',
      icon: 'Warning',
      title: `盘点冻结 ${stockSummary.frozen_qty} 件，暂不可销售`,
      subtitle: `涉及 ${frozenLocations.length} 个库位（${frozenLocations.map((f) => f.location_code).slice(0, 3).join('、')}），完成盘点审批后自动解冻`,
      actionLabel: '去处理盘点',
      route: '/inventory/counts'
    });
  }

  if (dlqEvents.length > 0) {
    priorityActions.push({
      id: 'mq_dlq',
      level: 'danger',
      icon: 'CircleClose',
      title: `${dlqEvents.length} 笔订单推送出库任务失败`,
      subtitle: `单号 ${dlqEvents[0].biz_key}：${dlqEvents[0].error_msg || '队列消费异常'}`,
      actionLabel: '重新推送',
      route: '/system/audit?tab=mq'
    });
  }

  if (pendingReviewOrders.length > 0) {
    const first = pendingReviewOrders[0];
    const totalPendingReviewQty = pendingReviewOrders.reduce((s, x) => s + Number(x.total_qty || 0), 0);
    priorityActions.push({
      id: 'pending_review',
      level: 'primary',
      icon: 'Tickets',
      title:
        pendingReviewOrders.length === 1
          ? `${first.customer_name} · ${first.total_qty} 件待审核`
          : `共 ${pendingReviewOrders.length} 笔订单待审核（合计 ${totalPendingReviewQty} 件）`,
      subtitle: first.remark ? `客户备注：${first.remark}` : `订单号 ${first.order_no} 已锁库存，待审核后生成拣货单`,
      actionLabel: '去审核',
      route: '/orders?status=PENDING_REVIEW'
    });
  }

  if (pendingInboundList.length > 0) {
    const remainTotal = pendingInboundList.reduce((s, x) => s + Number(x.remain_qty || 0), 0);
    priorityActions.push({
      id: 'pending_putaway',
      level: 'primary',
      icon: 'Box',
      title: `${remainTotal} 件已收货，等待上架`,
      subtitle: pendingInboundList[0].detail_text || `共 ${pendingInboundList.length} 笔入库单在收货暂存区`,
      actionLabel: '查待上架',
      route: '/inbound?status=IN_PROGRESS'
    });
  }

  if (pendingDestroyList.length > 0) {
    const first = pendingDestroyList[0];
    priorityActions.push({
      id: 'pending_destroy',
      level: 'info',
      icon: 'Delete',
      title: `${first.qty} 件报废申请待处理（共 ${pendingDestroyList.length} 单）`,
      subtitle: `${first.cn_name || first.sku_code} · 预计损耗 ¥${Number(first.loss_amount || 0).toFixed(2)}`,
      actionLabel: '查看申请',
      route: '/outbound/destroy'
    });
  }

  if (pendingReinspectCount > 0 || stockSummary.defective_qty > 0) {
    priorityActions.push({
      id: 'defective_check',
      level: 'info',
      icon: 'Search',
      title:
        pendingReinspectCount > 0
          ? `${pendingReinspectCount} 笔不良品复检单待主管审批`
          : `不良品区有 ${stockSummary.defective_qty} 件待人工复检`,
      subtitle: '复检可返良的商品将直接回良品区销售，避免误报废损失',
      actionLabel: '去复检',
      route: '/inventory/reinspect'
    });
  }

  if (lowStockTotalCount > 0) {
    priorityActions.push({
      id: 'low_stock',
      level: 'warning',
      icon: 'DataLine',
      title: `${lowStockTotalCount} 款商品低于安全库存预警`,
      subtitle: `最紧缺：${allLowStockSkus.slice(0, 2).map((s) => `${s.cn_name}(剩${s.in_warehouse_qty}件)`).join('、')}`,
      actionLabel: '看补货建议',
      route: '/analytics'
    });
  }

  const latestReconcile = db.prepare('SELECT * FROM reconcile_run ORDER BY id DESC LIMIT 1').get() || null;
  const activeDevices = db.prepare('SELECT device_code, device_name, device_type, status, enabled FROM device ORDER BY id ASC').all();
  const recentLogs = db.prepare('SELECT * FROM operation_log ORDER BY id DESC LIMIT 10').all();

  const grossMargin =
    Number(periodSales.sales_revenue || 0) > 0
      ? Number(((Number(periodSales.sales_gross_profit || 0) / Number(periodSales.sales_revenue || 1)) * 100).toFixed(1))
      : 0;

  res.json({
    ok: true,
    data: {
      range,
      updatedAt: new Date().toTimeString().slice(0, 5),
      kpis: {
        validOrderAmount: Number(periodOrders.valid_order_amount || 0),
        validOrderCount: Number(periodOrders.order_count || 0),
        validOrderQty: Number(periodOrders.total_qty || 0),
        prevOrderAmount: Number(prevOrders.valid_order_amount || 0),
        salesRevenue: Number(periodSales.sales_revenue || 0),
        shippedTaskCount: Number(periodSales.shipped_task_count || 0),
        shippedQty: Number(periodSales.shipped_qty || 0),
        prevSalesRevenue: Number(prevSales.sales_revenue || 0),
        salesGrossProfit: Number(periodSales.sales_gross_profit || 0),
        prevSalesGrossProfit: Number(prevSales.sales_gross_profit || 0),
        grossMargin,
        pendingOutboundQty: Number(stockSummary.pending_outbound_qty || 0),
        pendingOrderCount: Number(pendingOrderInfo.pending_order_count || 0),
        pendingReviewCount: Number(pendingOrderInfo.pending_review_count || 0)
      },
      stockSummary,
      financeStats,
      todos,
      priorityActions,
      salesTrend7d,
      blockedTasks,
      frozenLocations,
      pddUrgentOrders,
      dlqEvents,
      lowStockTotalCount,
      lowStockSkus,
      latestReconcile,
      activeDevices,
      recentLogs
    }
  });
});

/**
 * 老板经营决策分析接口：智能补货建议 + 手机型号资金占用 + 30/60/90 天滞销与周转分析
 */
router.get('/analytics/replenish-and-slow', authenticate, (req, res) => {
  const leadDays = Math.min(30, Math.max(1, Number(req.query.leadDays || 4)));
  const salesWindowDays = Math.min(90, Math.max(7, Number(req.query.salesWindowDays || 30)));
  const windowStart = `${dateOffsetStr(salesWindowDays - 1)} 00:00:00`;

  const board = getStockBoardBySku({ status: 'ACTIVE' });

  // 统计每个 SKU 在统计窗口内的有效下单/销售数量
  const salesRows = db
    .prepare(`
      SELECT sol.sku_code,
             COALESCE(SUM(sol.qty), 0) AS sold_qty,
             MAX(so.created_at) AS last_sold_at
      FROM sales_order_line sol
      JOIN sales_order so ON so.order_no = sol.order_no
      WHERE so.status != 'CANCELLED' AND so.created_at >= ?
      GROUP BY sol.sku_code
    `)
    .all(windowStart) as Array<{ sku_code: string; sold_qty: number; last_sold_at: string }>;
  const salesMap = new Map(salesRows.map((r) => [r.sku_code, r]));

  // 历史最后一次出库/下单动销时间（不限窗口，用于识别 30/60/90 天滞销）
  const lastMoveRows = db
    .prepare(`
      SELECT sku_code, MAX(created_at) AS last_active_at
      FROM inventory_log
      WHERE doc_type IN ('CK','ORDER_LOCK','SC')
      GROUP BY sku_code
    `)
    .all() as Array<{ sku_code: string; last_active_at: string }>;
  const lastMoveMap = new Map(lastMoveRows.map((r) => [r.sku_code, r.last_active_at]));

  const nowMs = Date.now();
  let totalCapitalCost = 0;
  let needReplenishCount = 0;
  let slow30Count = 0;
  let slow60Count = 0;
  let slow90Count = 0;

  const modelCapitalMap = new Map<string, { model_code: string; model_label: string; total_qty: number; capital_cost: number; sku_count: number }>();

  const items = board.map((item) => {
    const s = salesMap.get(item.sku_code);
    const soldQty = Number(s?.sold_qty || 0);
    // 计算日均销量（演示新库刚建时按实际活跃天数或窗口平滑，确保既有真实感又不被除以30压成0）
    const dailyAvg = Number((soldQty / salesWindowDays).toFixed(2));
    const effectiveDaily = soldQty > 0 ? Math.max(dailyAvg, Number((soldQty / Math.min(salesWindowDays, 7)).toFixed(2))) : 0;

    const sellable = Number(item.in_warehouse_qty || 0);
    const incoming = Number(item.receiving_qty || 0);
    const safety = Number(item.safety_stock || 0);
    const capitalCost = Number((Number(item.total_physical_qty || 0) * Number(item.avg_cost || 0)).toFixed(2));
    totalCapitalCost += capitalCost;

    // 预计可售天数
    const daysOfSupply = effectiveDaily > 0 ? Number((sellable / effectiveDaily).toFixed(1)) : sellable > 0 ? 999 : 0;

    // 智能建议补货量 = max(0, ceil(日均销量 * 到货周期 + 安全库存 - 当前可售 - 在途收货))
    const targetLevel = Math.ceil(effectiveDaily * leadDays + safety);
    const suggestedReplenish = Math.max(0, targetLevel - sellable - incoming);
    if (suggestedReplenish > 0) needReplenishCount++;

    // 动销天数与滞销分级
    const lastActiveStr = lastMoveMap.get(item.sku_code) || item.created_at;
    const lastActiveMs = lastActiveStr ? new Date(String(lastActiveStr).replace(' ', 'T')).getTime() : nowMs;
    const idleDays = Math.max(0, Math.floor((nowMs - lastActiveMs) / (24 * 3600 * 1000)));

    let slowLevel: 'NORMAL' | 'OVERSTOCK' | 'SLOW_30' | 'SLOW_60' | 'SLOW_90' = 'NORMAL';
    let advice = '库存健康，暂不补货';
    if (suggestedReplenish > 0) {
      advice = sellable === 0 ? `已断货，建议立即补货 ${suggestedReplenish} 件` : `建议采购补货 ${suggestedReplenish} 件`;
    } else if (sellable > 0 && (idleDays >= 90 || (soldQty === 0 && sellable >= safety * 2))) {
      slowLevel = idleDays >= 90 ? 'SLOW_90' : 'OVERSTOCK';
      if (idleDays >= 90) slow90Count++;
      advice = '长期积压/动销偏慢，建议清仓评估';
    } else if (sellable > 0 && idleDays >= 60) {
      slowLevel = 'SLOW_60';
      slow60Count++;
      advice = '60天滞销，建议降价或组合促销';
    } else if (sellable > 0 && (idleDays >= 30 || daysOfSupply > 90)) {
      slowLevel = daysOfSupply > 90 ? 'OVERSTOCK' : 'SLOW_30';
      if (idleDays >= 30) slow30Count++;
      advice = '库存周转偏慢，建议放缓采购';
    }

    // 汇总按手机型号的资金占用
    const mKey = item.model_code;
    const mAgg = modelCapitalMap.get(mKey) || {
      model_code: item.model_code,
      model_label: item.model_label || item.model_code,
      total_qty: 0,
      capital_cost: 0,
      sku_count: 0
    };
    mAgg.total_qty += Number(item.total_physical_qty || 0);
    mAgg.capital_cost = Number((mAgg.capital_cost + capitalCost).toFixed(2));
    mAgg.sku_count += 1;
    modelCapitalMap.set(mKey, mAgg);

    return {
      sku_code: item.sku_code,
      cn_name: item.cn_name,
      series_label: item.series_label,
      model_code: item.model_code,
      model_label: item.model_label,
      color_label: item.color_label,
      avg_cost: Number(item.avg_cost || 0),
      base_price: Number(item.base_price || 0),
      in_warehouse_qty: sellable,
      incoming_qty: incoming,
      pending_outbound_qty: Number(item.pending_outbound_qty || 0),
      frozen_qty: Number(item.frozen_qty || 0),
      total_physical_qty: Number(item.total_physical_qty || 0),
      safety_stock: safety,
      sold_qty: soldQty,
      daily_avg_sales: effectiveDaily,
      days_of_supply: daysOfSupply,
      suggested_replenish: suggestedReplenish,
      capital_cost: capitalCost,
      idle_days: idleDays,
      slow_level: slowLevel,
      advice
    };
  });

  items.sort((a, b) => b.suggested_replenish - a.suggested_replenish || b.capital_cost - a.capital_cost);

  const modelCapital = [...modelCapitalMap.values()]
    .sort((a, b) => b.capital_cost - a.capital_cost)
    .map((m) => ({
      ...m,
      ratio: totalCapitalCost > 0 ? Number(((m.capital_cost / totalCapitalCost) * 100).toFixed(1)) : 0
    }));

  res.json({
    ok: true,
    data: {
      params: { leadDays, salesWindowDays },
      summary: {
        totalCapitalCost: Number(totalCapitalCost.toFixed(2)),
        needReplenishCount,
        totalSuggestedQty: items.reduce((s, x) => s + x.suggested_replenish, 0),
        slow30Count,
        slow60Count,
        slow90Count,
        overstockCount: items.filter((x) => x.slow_level !== 'NORMAL').length
      },
      modelCapital,
      items
    }
  });
});

/**
 * 全局快捷搜索接口：同时检索订单、SKU、库位、客户，支持顶部搜索框回车/点击直达
 */
router.get('/search/global', authenticate, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.json({ ok: true, data: { skus: [], orders: [], locations: [], customers: [] } });
    return;
  }
  const like = `%${q}%`;
  const skus = db
    .prepare(`SELECT sku_code, cn_name, base_price, status FROM sku WHERE sku_code LIKE ? OR cn_name LIKE ? LIMIT 6`)
    .all(like, like);
  const orders = db
    .prepare(`SELECT order_no, external_order_no, customer_name, status, total_qty, total_amount FROM sales_order WHERE order_no LIKE ? OR external_order_no LIKE ? OR customer_name LIKE ? OR receiver_name LIKE ? ORDER BY id DESC LIMIT 6`)
    .all(like, like, like, like);
  const locations = db
    .prepare(`SELECT l.location_code, z.zone_name, l.frozen, l.tag_address FROM location l JOIN zone z ON z.zone_code = l.zone_code WHERE l.location_code LIKE ? OR l.tag_address LIKE ? LIMIT 6`)
    .all(like, like);
  const customers = db
    .prepare(`SELECT customer_code, customer_name, level, phone FROM customer WHERE customer_code LIKE ? OR customer_name LIKE ? OR phone LIKE ? LIMIT 5`)
    .all(like, like, like);

  res.json({ ok: true, data: { skus, orders, locations, customers } });
});

// 操作审计日志查询
router.get('/system/audit-logs', authenticate, (req, res) => {
  const { module, operator, docNo, limit } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];
  if (module) {
    conds.push('module LIKE ?');
    params.push(`%${module}%`);
  }
  if (operator) {
    conds.push('operator LIKE ?');
    params.push(`%${operator}%`);
  }
  if (docNo) {
    conds.push('doc_no LIKE ?');
    params.push(`%${docNo}%`);
  }
  const maxRows = Math.min(300, Math.max(20, Number(limit || 100)));
  const rows = db.prepare(`SELECT * FROM operation_log WHERE ${conds.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...params, maxRows);
  res.json({ ok: true, data: rows });
});

// MQ 事件与死信队列监控 + 人工重试
router.get('/system/mq-events', authenticate, (_req, res) => {
  const rows = db.prepare('SELECT * FROM mq_event ORDER BY id DESC LIMIT 100').all();
  res.json({ ok: true, data: rows });
});

router.post('/system/mq-events/:eventId/retry', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const ev = db.prepare('SELECT * FROM mq_event WHERE event_id = ?').get(String(req.params.eventId)) as any;
  if (!ev) {
    res.status(404).json({ ok: false, message: '事件不存在' });
    return;
  }
  if (ev.event_type === 'ORDER_CONFIRMED') {
    const out = notifyOutboundForOrder(ev.biz_key, req.user!.username, req.user!.role);
    res.json({ ok: true, message: '出库任务已重新推送', data: out });
    return;
  }
  res.status(400).json({ ok: false, message: '暂不支持重新推送该类型任务' });
});

export default router;
