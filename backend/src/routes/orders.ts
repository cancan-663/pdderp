import { Router } from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { db, nowIso, todayDateStr, runInTransaction } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { idempotencyGuard } from '../middleware/idempotency';
import { nextDocNo } from '../services/docNo';
import { getAvailableQty, lockStockForOrder, releaseOrderStock } from '../services/ledger';
import { publishEvent } from '../services/mq';
import { dispatchPtlLightsForTask } from '../services/ptl';
import { writeAuditLog } from '../services/audit';

const router = Router();
const uploadMem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

/**
 * 按客户价格体系带出有效价格（客户专属协议价 > 客户等级价 > SKU 基础价）
 * 严格由后端计算，禁止前端传价格！
 */
function resolveCustomerPrice(skuCode: string, customerCode: string): {
  price: number;
  priceSource: 'CUSTOMER_PROTOCOL' | 'CUSTOMER_LEVEL' | 'BASE_PRICE';
  basePrice: number;
  avgCost: number;
} {
  const sku = db.prepare('SELECT base_price, avg_cost FROM sku WHERE sku_code = ?').get(skuCode) as any;
  if (!sku) throw new Error(`SKU [${skuCode}] 不存在`);
  const today = todayDateStr();

  const cust = db.prepare('SELECT customer_code, level, status FROM customer WHERE customer_code = ?').get(customerCode) as any;
  if (!cust || cust.status !== 'ACTIVE') {
    throw new Error(`客户 [${customerCode}] 不存在或已禁用`);
  }

  // 1. 客户专属协议价
  const protocol = db
    .prepare(`
      SELECT price FROM price_rule
      WHERE rule_type = 'CUSTOMER' AND sku_code = ? AND customer_code = ? AND status = 'ACTIVE'
        AND valid_from <= ? AND valid_to >= ?
      ORDER BY id DESC LIMIT 1
    `)
    .get(skuCode, customerCode, today, today) as { price: number } | undefined;
  if (protocol) {
    return { price: Number(protocol.price), priceSource: 'CUSTOMER_PROTOCOL', basePrice: Number(sku.base_price), avgCost: Number(sku.avg_cost) };
  }

  // 2. 客户等级价
  const lvl = db
    .prepare(`
      SELECT price FROM price_rule
      WHERE rule_type = 'LEVEL' AND sku_code = ? AND customer_level = ? AND status = 'ACTIVE'
        AND valid_from <= ? AND valid_to >= ?
      ORDER BY id DESC LIMIT 1
    `)
    .get(skuCode, cust.level, today, today) as { price: number } | undefined;
  if (lvl) {
    return { price: Number(lvl.price), priceSource: 'CUSTOMER_LEVEL', basePrice: Number(sku.base_price), avgCost: Number(sku.avg_cost) };
  }

  return { price: Number(sku.base_price), priceSource: 'BASE_PRICE', basePrice: Number(sku.base_price), avgCost: Number(sku.avg_cost) };
}

/**
 * 内部辅助：为已确认订单经 MQ 幂等生成出库任务 CK 并触发声光标签亮灯（若已启用）
 */
export function notifyOutboundForOrder(orderNo: string, operator: string, role: string) {
  const order = db.prepare('SELECT * FROM sales_order WHERE order_no = ?').get(orderNo) as any;
  if (!order) throw new Error(`订单 ${orderNo} 不存在`);
  if (!['CONFIRMED', 'PICKING'].includes(order.status)) {
    throw new Error(`订单 ${orderNo} 状态为 ${order.status}，无法推送出库`);
  }

  const lines = db.prepare('SELECT * FROM sales_order_line WHERE order_no = ?').all(orderNo) as any[];
  const eventPayload = {
    eventType: 'ORDER_CONFIRMED',
    orderNo: order.order_no,
    customerCode: order.customer_code,
    occurredAt: nowIso(),
    lines: lines.map((l) => ({
      sku: l.sku_code,
      series: l.series_label,
      model: l.model_label,
      color: l.color_label,
      qty: l.qty,
      price: l.price_snapshot
    }))
  };

  let createdTaskNo = '';
  let ptlResult: { mode: 'PTL' | 'WEB'; litCount: number; reason?: string } = { mode: 'WEB', litCount: 0 };

  const mqRes = publishEvent({
    eventType: 'ORDER_CONFIRMED',
    bizKey: order.order_no,
    payload: eventPayload,
    consumer: () => {
      // 幂等检查：是否已存在对应 CK 任务
      const existingTask = db
        .prepare(`SELECT task_no FROM outbound_task WHERE order_no = ? AND source_type = 'ORDER'`)
        .get(order.order_no) as { task_no: string } | undefined;
      if (existingTask) {
        createdTaskNo = existingTask.task_no;
        return;
      }

      const allocs = db
        .prepare(`
          SELECT a.*, l.price_snapshot, l.cost_snapshot
          FROM order_stock_allocation a
          JOIN sales_order_line l ON l.id = a.order_line_id
          WHERE a.order_no = ? AND a.released = 0
          ORDER BY a.id ASC
        `)
        .all(order.order_no) as any[];

      if (allocs.length === 0) {
        throw new Error(`订单 ${order.order_no} 无有效的待出库锁定分配明细`);
      }

      const taskNo = nextDocNo('CK');
      const totalQty = allocs.reduce((s, x) => s + x.qty, 0);
      db.prepare(`
        INSERT INTO outbound_task
          (task_no, source_type, order_no, customer_code, customer_name, purpose, execution_mode, status, total_qty, picked_qty, operator, remark, created_at)
        VALUES (?, 'ORDER', ?, ?, ?, ?, 'WEB', 'PENDING', ?, 0, ?, ?, ?)
      `).run(
        taskNo,
        order.order_no,
        order.customer_code,
        order.customer_name,
        order.source === 'PDD_IMPORT' ? '拼多多订单发货' : '客户订单发货',
        totalQty,
        operator,
        order.remark || '',
        nowIso()
      );

      for (const a of allocs) {
        db.prepare(`
          INSERT INTO outbound_line
            (task_no, sku_code, location_code, ledger_id, qty, picked_qty, unit_price, cost_price)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?)
        `).run(taskNo, a.sku_code, a.location_code, a.ledger_id, a.qty, a.price_snapshot, a.cost_snapshot);
      }

      createdTaskNo = taskNo;
      ptlResult = dispatchPtlLightsForTask(taskNo, operator);

      writeAuditLog({
        operator,
        role,
        module: '订单通知MQ',
        action: `消费订单确认事件，生成出库单 ${taskNo}（执行模式：${ptlResult.mode}）`,
        docNo: taskNo,
        afterValue: { orderNo: order.order_no, taskNo, ptlResult }
      });
    }
  });

  return { mqRes, taskNo: createdTaskNo, ptlResult };
}

/**
 * 表 6-1 契约接口：/api/stock/available
 * 下单端实时读取在仓库存（已扣除待出库数量！）并自动带出当前客户的有效价格
 */
router.get('/stock/available', authenticate, (req, res) => {
  const customerCode =
    req.user!.role === 'CUSTOMER'
      ? req.user!.customerCode || 'C0001'
      : String(req.query.customerCode || 'C0001');
  const { seriesCode, modelCode, colorCode, keyword } = req.query;

  const conds = [`s.status = 'ACTIVE'`];
  const params: any[] = [];
  if (seriesCode) {
    conds.push('s.series_code = ?');
    params.push(String(seriesCode));
  }
  if (modelCode) {
    conds.push('s.model_code = ?');
    params.push(String(modelCode));
  }
  if (colorCode) {
    conds.push('s.color_code = ?');
    params.push(String(colorCode));
  }
  if (keyword) {
    conds.push('(s.sku_code LIKE ? OR s.cn_name LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const rows = db
    .prepare(`
      SELECT s.*,
             d1.dict_label AS series_label,
             d2.dict_label AS model_label,
             d3.dict_label AS color_label
      FROM sku s
      LEFT JOIN sku_dict d1 ON d1.dict_type = 'SERIES' AND d1.dict_code = s.series_code
      LEFT JOIN sku_dict d2 ON d2.dict_type = 'MODEL' AND d2.dict_code = s.model_code
      LEFT JOIN sku_dict d3 ON d3.dict_type = 'COLOR' AND d3.dict_code = s.color_code
      WHERE ${conds.join(' AND ')}
      ORDER BY s.series_code ASC, s.model_code ASC, s.color_code ASC
    `)
    .all(...params) as any[];

  const cust = db.prepare('SELECT customer_code, customer_name, level FROM customer WHERE customer_code = ?').get(customerCode) as any;

  const data = rows.map((r) => {
    const avail = getAvailableQty(r.sku_code);
    let priceInfo = { price: Number(r.base_price), priceSource: 'BASE_PRICE' as string, basePrice: Number(r.base_price), avgCost: Number(r.avg_cost) };
    if (cust) {
      try {
        priceInfo = resolveCustomerPrice(r.sku_code, customerCode);
      } catch {
        // fallback base price
      }
    }
    return {
      sku_code: r.sku_code,
      series_code: r.series_code,
      series_label: r.series_label || r.series_code,
      model_code: r.model_code,
      model_label: r.model_label || r.model_code,
      color_code: r.color_code,
      color_label: r.color_label || r.color_code,
      optional_suffix: r.optional_suffix,
      cn_name: r.cn_name,
      available_qty: avail, // 在仓库存（已扣待出库）
      base_price: priceInfo.basePrice,
      unit_price: priceInfo.price,
      price_source: priceInfo.priceSource
    };
  });

  res.json({ ok: true, data: { customer: cust, items: data } });
});

/**
 * 表 6-1 契约接口：/api/order/create
 * 核心约束：
 * 1. 下单要素为（系列/型号/颜色/可选第4段/件数），严禁前端传 SKU 编码或价格，由服务端组合查重并带出客户价格快照！
 * 2. 事务内立刻扣减在仓库存转入「待出库」（不计入在仓库存），同步到订单管理！
 */
router.post('/order/create', authenticate, idempotencyGuard, (req, res) => {
  const { customerCode: bodyCustCode, receiverName, receiverPhone, receiverAddress, remark, items, autoConfirm } = req.body || {};

  if (!Array.isArray(items) || items.length === 0) {
    res.status(400).json({ ok: false, message: '请至少选择一件商品下单' });
    return;
  }

  const customerCode =
    req.user!.role === 'CUSTOMER'
      ? req.user!.customerCode || ''
      : String(bodyCustCode || '').trim();

  if (!customerCode) {
    res.status(400).json({ ok: false, message: '缺少有效客户档案' });
    return;
  }

  try {
    const created = runInTransaction(() => {
      const cust = db.prepare('SELECT * FROM customer WHERE customer_code = ? AND status = ?').get(customerCode, 'ACTIVE') as any;
      if (!cust) throw new Error(`客户 [${customerCode}] 不存在或已被禁用`);

      const orderNo = nextDocNo('DD');
      const now = nowIso();
      const source = req.user!.role === 'CUSTOMER' ? 'PORTAL' : 'MANUAL';
      const shouldConfirm = req.user!.role !== 'CUSTOMER' && Boolean(autoConfirm);

      const resolvedLines: Array<{
        skuCode: string;
        seriesLabel: string;
        modelLabel: string;
        colorLabel: string;
        qty: number;
        price: number;
        cost: number;
        lineAmount: number;
      }> = [];

      for (const it of items) {
        const qty = Number(it.qty || 0);
        if (qty <= 0 || !Number.isInteger(qty)) {
          throw new Error('下单件数必须为正整数');
        }
        // 严格按表 3-1 字典段位组合出唯一 SKU，忽略前端可能私传的任何 skuCode / price
        const sCode = String(it.seriesCode || '').trim().toUpperCase();
        const mCode = String(it.modelCode || '').trim().toUpperCase();
        const cCode = String(it.colorCode || '').trim().toUpperCase();
        const opt = String(it.optionalSuffix || '').trim().toUpperCase();
        if (!sCode || !mCode || !cCode) {
          throw new Error('请通过系列、手机型号、颜色字典组合选择商品');
        }
        const computedSku = opt ? `${sCode}-${mCode}-${cCode}-${opt}` : `${sCode}-${mCode}-${cCode}`;

        const skuRow = db
          .prepare(`
            SELECT s.*,
                   d1.dict_label AS series_label,
                   d2.dict_label AS model_label,
                   d3.dict_label AS color_label
            FROM sku s
            LEFT JOIN sku_dict d1 ON d1.dict_type = 'SERIES' AND d1.dict_code = s.series_code
            LEFT JOIN sku_dict d2 ON d2.dict_type = 'MODEL' AND d2.dict_code = s.model_code
            LEFT JOIN sku_dict d3 ON d3.dict_type = 'COLOR' AND d3.dict_code = s.color_code
            WHERE s.sku_code = ?
          `)
          .get(computedSku) as any;

        if (!skuRow || skuRow.status !== 'ACTIVE') {
          throw new Error(`组合商品 [${computedSku}] 不存在或已停用`);
        }

        const priceInfo = resolveCustomerPrice(skuRow.sku_code, customerCode);
        resolvedLines.push({
          skuCode: skuRow.sku_code,
          seriesLabel: skuRow.series_label || skuRow.series_code,
          modelLabel: skuRow.model_label || skuRow.model_code,
          colorLabel: skuRow.color_label || skuRow.color_code,
          qty,
          price: priceInfo.price,
          cost: priceInfo.avgCost,
          lineAmount: Number((qty * priceInfo.price).toFixed(2))
        });
      }

      const totalQty = resolvedLines.reduce((s, l) => s + l.qty, 0);
      const totalAmount = Number(resolvedLines.reduce((s, l) => s + l.lineAmount, 0).toFixed(2));

      db.prepare(`
        INSERT INTO sales_order
          (order_no, source, external_order_no, customer_code, customer_name, receiver_name, receiver_phone, receiver_address,
           status, total_qty, total_amount, remark, created_by, confirmed_by, created_at, updated_at)
        VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderNo,
        source,
        cust.customer_code,
        cust.customer_name,
        String(receiverName || cust.contact_name || ''),
        String(receiverPhone || cust.phone || ''),
        String(receiverAddress || ''),
        shouldConfirm ? 'CONFIRMED' : 'PENDING_REVIEW',
        totalQty,
        totalAmount,
        String(remark || ''),
        req.user!.username,
        shouldConfirm ? req.user!.username : '',
        now,
        now
      );

      for (const line of resolvedLines) {
        const lineRes = db
          .prepare(`
            INSERT INTO sales_order_line
              (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(orderNo, line.skuCode, line.seriesLabel, line.modelLabel, line.colorLabel, line.qty, line.price, line.cost, line.lineAmount);

        // ★ 立刻扣减在仓库存并划入「待出库」（不计入在仓库存）
        lockStockForOrder({
          orderNo,
          orderLineId: Number(lineRes.lastInsertRowid),
          skuCode: line.skuCode,
          qty: line.qty,
          operator: req.user!.username,
          terminal: req.user!.role === 'CUSTOMER' ? 'PORTAL' : req.terminal || 'WEB'
        });
      }

      let notifyRes: any = null;
      if (shouldConfirm) {
        notifyRes = notifyOutboundForOrder(orderNo, req.user!.username, req.user!.role);
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.user!.role === 'CUSTOMER' ? 'PORTAL' : 'WEB',
        module: '订单管理',
        action: '提交客户订单（库存已即时转入待出库）',
        docNo: orderNo,
        afterValue: { customerCode, totalQty, totalAmount, status: shouldConfirm ? 'CONFIRMED' : 'PENDING_REVIEW' }
      });

      return { orderNo, totalQty, totalAmount, status: shouldConfirm ? 'CONFIRMED' : 'PENDING_REVIEW', notifyRes };
    });

    res.json({
      ok: true,
      message: `下单成功（单号 ${created.orderNo}），已同步至订单管理并将对应库存划为「待出库」`,
      data: created
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 订单列表查询（客户仅能看自己的订单，内部员工看全量订单）
router.get('/orders', authenticate, (req, res) => {
  const { status, source, keyword } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];

  if (req.user!.role === 'CUSTOMER') {
    conds.push('customer_code = ?');
    params.push(req.user!.customerCode || '__NONE__');
  }
  if (status) {
    conds.push('status = ?');
    params.push(String(status));
  }
  if (source) {
    conds.push('source = ?');
    params.push(String(source));
  }
  if (keyword) {
    conds.push('(order_no LIKE ? OR external_order_no LIKE ? OR customer_name LIKE ? OR receiver_name LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const orders = db
    .prepare(`SELECT * FROM sales_order WHERE ${conds.join(' AND ')} ORDER BY id DESC`)
    .all(...params) as any[];
  const lines = db.prepare('SELECT * FROM sales_order_line ORDER BY id ASC').all() as any[];
  const tasks = db.prepare(`SELECT order_no, task_no, status AS task_status, execution_mode FROM outbound_task WHERE source_type = 'ORDER'`).all() as any[];

  const lineMap = new Map<string, any[]>();
  for (const l of lines) {
    const arr = lineMap.get(l.order_no) || [];
    arr.push(l);
    lineMap.set(l.order_no, arr);
  }
  const taskMap = new Map<string, any>();
  for (const t of tasks) {
    taskMap.set(t.order_no, t);
  }

  res.json({
    ok: true,
    data: orders.map((o) => ({
      ...o,
      lines: lineMap.get(o.order_no) || [],
      outboundTask: taskMap.get(o.order_no) || null
    }))
  });
});

// 客服确认订单并触发 MQ 推送出库中心（兼容表 6-1 /api/order/notify）
router.post('/orders/:orderNo/confirm', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'SALES_CS'), (req, res) => {
  const orderNo = String(req.params.orderNo);
  try {
    const out = runInTransaction(() => {
      const order = db.prepare('SELECT * FROM sales_order WHERE order_no = ?').get(orderNo) as any;
      if (!order) throw new Error('订单不存在');
      if (order.status !== 'PENDING_REVIEW') throw new Error(`订单当前状态为 ${order.status}，无法重复确认`);

      db.prepare(`UPDATE sales_order SET status = 'CONFIRMED', confirmed_by = ?, updated_at = ? WHERE order_no = ?`).run(
        req.user!.username,
        nowIso(),
        orderNo
      );

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '订单管理',
        action: '审核确认订单并推送出库中心',
        docNo: orderNo
      });

      return notifyOutboundForOrder(orderNo, req.user!.username, req.user!.role);
    });

    res.json({
      ok: true,
      message: `订单 ${orderNo} 已确认，已生成出库任务 ${out.taskNo}（执行方式：${out.ptlResult.mode === 'PTL' ? '声光亮灯拣货' : 'Web 端拣货'}）`,
      data: out
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 表 6-1 契约接口：/api/order/notify（手工重试或外部触发推送已确认订单至出库）
router.post('/order/notify', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'SALES_CS'), (req, res) => {
  const { orderNo } = req.body || {};
  if (!orderNo) {
    res.status(400).json({ ok: false, message: '缺少 orderNo' });
    return;
  }
  try {
    const out = runInTransaction(() => notifyOutboundForOrder(String(orderNo), req.user!.username, req.user!.role));
    res.json({ ok: true, message: '订单出库通知已处理', data: out });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 取消订单（释放待出库库存回「在仓库存」！）
router.post('/orders/:orderNo/cancel', authenticate, (req, res) => {
  const orderNo = String(req.params.orderNo);
  const { reason } = req.body || {};
  try {
    const releasedQty = runInTransaction(() => {
      const order = db.prepare('SELECT * FROM sales_order WHERE order_no = ?').get(orderNo) as any;
      if (!order) throw new Error('订单不存在');
      if (req.user!.role === 'CUSTOMER') {
        if (order.customer_code !== req.user!.customerCode) throw new Error('无权取消他人订单');
        if (order.status !== 'PENDING_REVIEW') throw new Error('订单已进入仓内确认/拣货环节，请联系客服取消');
      } else if (!['ADMIN', 'SUPERVISOR', 'SALES_CS'].includes(req.user!.role)) {
        throw new Error('当前岗位无权取消订单');
      }

      if (['SHIPPED', 'COMPLETED', 'CANCELLED'].includes(order.status)) {
        throw new Error(`订单状态为 ${order.status}，不允许取消`);
      }

      const qty = releaseOrderStock(orderNo, req.user!.username, req.terminal || 'WEB');
      db.prepare(`UPDATE sales_order SET status = 'CANCELLED', remark = ?, updated_at = ? WHERE order_no = ?`).run(
        reason ? `${order.remark ? order.remark + ' | ' : ''}取消原因: ${reason}` : order.remark,
        nowIso(),
        orderNo
      );

      // 若已生成未完成的出库任务与亮灯指令，同步取消并灭灯
      const tasks = db.prepare(`SELECT task_no FROM outbound_task WHERE order_no = ? AND status IN ('PENDING','PICKING','PACKING')`).all(orderNo) as any[];
      for (const t of tasks) {
        db.prepare(`UPDATE outbound_task SET status = 'CANCELLED' WHERE task_no = ?`).run(t.task_no);
        db.prepare(`UPDATE ptl_command SET status = 'CONFIRMED', confirmed_at = ? WHERE task_no = ? AND status = 'SENT'`).run(nowIso(), t.task_no);
        db.prepare(`UPDATE outbound_line SET ptl_status = 'IDLE' WHERE task_no = ?`).run(t.task_no);
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '订单管理',
        action: '取消订单并释放待出库回在仓库存',
        docNo: orderNo,
        afterValue: { releasedQty: qty, reason }
      });
      return qty;
    });

    res.json({ ok: true, message: `订单 ${orderNo} 已取消，已释放 ${releasedQty} 件「待出库」库存回到「在仓库存」` });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * ==================== 拼多多订单 CSV / Excel 批量解析与导入（含 SKU 映射自动学习） ====================
 */
router.get('/orders/pdd/template', authenticate, (_req, res) => {
  const csv = [
    '订单号,商品名称,商家编码,商品规格,商品数量,商品单价,实收金额,收件人,手机,收货地址,买家留言',
    '261227-100001,星盾磁吸防摔壳适用苹果18,XD-IF18-BLUE,蓝色/苹果18,5,16.9,84.5,王小明,13800138001,广东省深圳市南山区科技园南区8栋,麻烦今天发货',
    '261227-100002,冰甲气囊防摔手机壳适用16PM,冰甲-16PM-黑色,曜石黑/苹果16 Pro Max,3,14.9,44.7,李芳,13900139002,上海市浦东新区张江高科晨晖路88号,不要发错型号',
    '261227-100005,星盾磁吸壳华为Mate70新款,PDD-NEW-HW70-GREEN,远峰绿/华为Mate70,6,15.0,90.0,孙强,13500135005,四川省成都市高新区天府软件园C区,请核对颜色'
  ].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pdd_orders_template.csv"');
  res.send('\uFEFF' + csv);
});

function pickField(row: Record<string, any>, candidates: string[]): string {
  for (const key of candidates) {
    if (row[key] !== undefined && row[key] !== null && String(row[key]).trim() !== '') {
      return String(row[key]).trim();
    }
  }
  return '';
}

// 第 1 步：上传拼多多 CSV/XLSX 解析并自动匹配表 3-1 SKU（未命中的返回给前端下拉映射）
router.post('/orders/pdd/parse', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'SALES_CS'), uploadMem.single('file'), (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ ok: false, message: '请上传拼多多导出的 CSV 或 Excel (.xlsx/.xls) 文件' });
      return;
    }

    const isCsv = req.file.originalname.toLowerCase().endsWith('.csv');
    const wb = isCsv
      ? XLSX.read(req.file.buffer.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string' })
      : XLSX.read(req.file.buffer, { type: 'buffer' });
    const firstSheet = wb.Sheets[wb.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(firstSheet, { defval: '' });

    if (rawRows.length === 0) {
      res.status(400).json({ ok: false, message: '表格内容为空，请检查文件内容' });
      return;
    }

    const allSkus = db.prepare(`SELECT sku_code, cn_name, base_price, status FROM sku WHERE status = 'ACTIVE'`).all() as any[];
    const skuSet = new Map<string, any>(allSkus.map((s) => [s.sku_code.toUpperCase(), s]));
    const mappings = db.prepare('SELECT pdd_key, sku_code FROM pdd_sku_mapping').all() as Array<{ pdd_key: string; sku_code: string }>;
    const mapDict = new Map<string, string>(mappings.map((m) => [m.pdd_key.trim().toUpperCase(), m.sku_code]));

    const parsed = rawRows.map((row, idx) => {
      const extOrderNo = pickField(row, ['订单号', '订单编号', '拼多多订单号', 'order_no', 'OrderNo']) || `PDD-ROW-${idx + 1}`;
      const goodsName = pickField(row, ['商品名称', '商品标题', 'goods_name']);
      const merchantCode = pickField(row, ['商家编码', '商家外部编码', 'SKU编码', '商品编码', 'sku_code']);
      const specText = pickField(row, ['商品规格', '规格', 'sku规格', 'spec']);
      const qty = Math.max(1, Number(pickField(row, ['商品数量', '数量', '购买数量', 'qty']) || 1));
      const paidAmount = Number(pickField(row, ['实收金额', '实付金额', '订单金额', 'amount']) || 0);
      let unitPrice = Number(pickField(row, ['商品单价', '单价', 'unit_price']) || 0);
      if (!unitPrice && paidAmount > 0 && qty > 0) {
        unitPrice = Number((paidAmount / qty).toFixed(2));
      }
      const receiverName = pickField(row, ['收件人', '收货人', '收货人姓名', 'receiver']);
      const receiverPhone = pickField(row, ['手机', '联系电话', '收货人手机', 'phone']);
      const receiverAddress = pickField(row, ['收货地址', '详细地址', 'address']);
      const buyerNote = pickField(row, ['买家留言', '备注', '商家备注', 'remark']);

      const pddKey = merchantCode || specText || goodsName;
      let matchedSku = '';
      let matchType: 'EXACT_SKU' | 'MAPPING_TABLE' | 'UNMAPPED' = 'UNMAPPED';

      // 优先 1：商家编码直接匹配表 3-1 SKU
      if (merchantCode && skuSet.has(merchantCode.toUpperCase())) {
        matchedSku = skuSet.get(merchantCode.toUpperCase()).sku_code;
        matchType = 'EXACT_SKU';
      }
      // 优先 2：查拼多多 SKU 映射学习表
      else if (pddKey && mapDict.has(pddKey.toUpperCase())) {
        const candidate = mapDict.get(pddKey.toUpperCase())!;
        if (skuSet.has(candidate.toUpperCase())) {
          matchedSku = candidate;
          matchType = 'MAPPING_TABLE';
        }
      }

      const duplicateOrder = db.prepare('SELECT order_no FROM sales_order WHERE external_order_no = ?').get(extOrderNo) as any;

      return {
        rowIndex: idx + 1,
        externalOrderNo: extOrderNo,
        alreadyImportedOrderNo: duplicateOrder?.order_no || '',
        goodsName,
        merchantCode,
        specText,
        pddKey,
        qty,
        unitPrice,
        paidAmount: paidAmount || Number((qty * unitPrice).toFixed(2)),
        receiverName,
        receiverPhone,
        receiverAddress,
        buyerNote,
        matchedSku,
        matchedCnName: matchedSku ? skuSet.get(matchedSku.toUpperCase())?.cn_name || '' : '',
        availableQty: matchedSku ? getAvailableQty(matchedSku) : 0,
        matchType,
        saveMapping: matchType === 'UNMAPPED'
      };
    });

    // 计算整批非重复导入行按 SKU 的累计需求，做前置库存充足预检
    const skuDemandMap = new Map<string, number>();
    for (const r of parsed) {
      if (!r.alreadyImportedOrderNo && r.matchedSku) {
        skuDemandMap.set(r.matchedSku, (skuDemandMap.get(r.matchedSku) || 0) + r.qty);
      }
    }

    const enrichedRows = parsed.map((r) => {
      const batchDemand = r.matchedSku ? skuDemandMap.get(r.matchedSku) || r.qty : 0;
      const stockInsufficient = Boolean(!r.alreadyImportedOrderNo && r.matchedSku && batchDemand > r.availableQty);
      return {
        ...r,
        batchDemand,
        stockInsufficient
      };
    });

    const duplicateCount = enrichedRows.filter((r) => Boolean(r.alreadyImportedOrderNo)).length;
    const stockInsufficientCount = enrichedRows.filter((r) => r.stockInsufficient).length;
    const unmappedCount = enrichedRows.filter((r) => !r.alreadyImportedOrderNo && r.matchType === 'UNMAPPED').length;
    const matchedCount = enrichedRows.filter((r) => !r.alreadyImportedOrderNo && r.matchType !== 'UNMAPPED').length;
    const totalImportQty = enrichedRows.filter((r) => !r.alreadyImportedOrderNo).reduce((s, x) => s + x.qty, 0);

    res.json({
      ok: true,
      data: {
        fileName: req.file.originalname,
        totalRows: enrichedRows.length,
        totalImportQty,
        matchedCount,
        unmappedCount,
        duplicateCount,
        stockInsufficientCount,
        rows: enrichedRows
      }
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: `解析拼多多表格失败：${err.message}` });
  }
});

// 第 2 步：确认导入拼多多订单（保存新学习映射 + 扣减在仓库存转「待出库」+ 可选一键自动确认推送出库）
router.post('/orders/pdd/import', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'SALES_CS'), (req, res) => {
  const { rows, autoConfirm } = req.body || {};
  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ ok: false, message: '没有可导入的订单行' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      const now = nowIso();
      // 确保拼多多默认汇总客户存在
      let pddCustomer = db.prepare(`SELECT * FROM customer WHERE customer_code = 'PDD_SHOP'`).get() as any;
      if (!pddCustomer) {
        db.prepare(`
          INSERT INTO customer (customer_code, customer_name, contact_name, phone, level, status, created_at)
          VALUES ('PDD_SHOP', '拼多多店铺散客汇总', '拼多多系统', '13800000000', 'STANDARD', 'ACTIVE', ?)
        `).run(now);
        pddCustomer = db.prepare(`SELECT * FROM customer WHERE customer_code = 'PDD_SHOP'`).get() as any;
      }

      // 1. 先保存用户勾选记忆的拼多多 SKU 映射关系
      let learnedMappings = 0;
      for (const r of rows) {
        if (!r.matchedSku) {
          throw new Error(`第 ${r.rowIndex} 行（拼多多单号 ${r.externalOrderNo}）尚未映射表 3-1 系统 SKU，请先选择后再导入`);
        }
        if (r.saveMapping && r.pddKey && r.pddKey.toUpperCase() !== String(r.matchedSku).toUpperCase()) {
          db.prepare(`
            INSERT INTO pdd_sku_mapping (pdd_key, pdd_goods_name, pdd_spec_text, sku_code, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(pdd_key) DO UPDATE SET sku_code = excluded.sku_code, updated_by = excluded.updated_by, updated_at = excluded.updated_at
          `).run(String(r.pddKey).trim(), String(r.goodsName || ''), String(r.specText || ''), r.matchedSku, req.user!.username, now);
          learnedMappings++;
        }
      }

      // 2. 按外部拼多多订单号分组（支持同一拼多多订单多商品行）
      const grouped = new Map<string, any[]>();
      for (const r of rows) {
        const key = String(r.externalOrderNo || '').trim();
        const arr = grouped.get(key) || [];
        arr.push(r);
        grouped.set(key, arr);
      }

      const importedOrders: Array<{ orderNo: string; externalOrderNo: string; taskNo?: string }> = [];
      let skippedDuplicates = 0;

      for (const [extNo, groupRows] of grouped.entries()) {
        // 防重导入
        const dup = db.prepare('SELECT order_no FROM sales_order WHERE external_order_no = ?').get(extNo);
        if (dup) {
          skippedDuplicates++;
          continue;
        }

        const first = groupRows[0];
        const orderNo = nextDocNo('DD');
        const totalQty = groupRows.reduce((s, x) => s + Number(x.qty || 1), 0);
        const totalAmount = Number(
          groupRows
            .reduce((s, x) => {
              const q = Number(x.qty || 1);
              const u = Number(x.unitPrice || 0);
              return s + (Number(x.paidAmount) || q * u);
            }, 0)
            .toFixed(2)
        );

        db.prepare(`
          INSERT INTO sales_order
            (order_no, source, external_order_no, customer_code, customer_name, receiver_name, receiver_phone, receiver_address,
             status, total_qty, total_amount, remark, created_by, confirmed_by, created_at, updated_at)
          VALUES (?, 'PDD_IMPORT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          orderNo,
          extNo,
          pddCustomer.customer_code,
          pddCustomer.customer_name,
          String(first.receiverName || ''),
          String(first.receiverPhone || ''),
          String(first.receiverAddress || ''),
          autoConfirm ? 'CONFIRMED' : 'PENDING_REVIEW',
          totalQty,
          totalAmount,
          String(first.buyerNote || '拼多多表格批量导入'),
          req.user!.username,
          autoConfirm ? req.user!.username : '',
          now,
          now
        );

        for (const r of groupRows) {
          const skuRow = db
            .prepare(`
              SELECT s.*,
                     d1.dict_label AS series_label,
                     d2.dict_label AS model_label,
                     d3.dict_label AS color_label
              FROM sku s
              LEFT JOIN sku_dict d1 ON d1.dict_type = 'SERIES' AND d1.dict_code = s.series_code
              LEFT JOIN sku_dict d2 ON d2.dict_type = 'MODEL' AND d2.dict_code = s.model_code
              LEFT JOIN sku_dict d3 ON d3.dict_type = 'COLOR' AND d3.dict_code = s.color_code
              WHERE s.sku_code = ?
            `)
            .get(r.matchedSku) as any;

          if (!skuRow) throw new Error(`映射目标 SKU [${r.matchedSku}] 不存在`);
          const qty = Math.max(1, Number(r.qty || 1));
          const unitPrice = Number(r.unitPrice || skuRow.base_price || 0);
          const lineAmt = Number((r.paidAmount ? Number(r.paidAmount) : qty * unitPrice).toFixed(2));
          const effectiveUnitPrice = qty > 0 ? Number((lineAmt / qty).toFixed(4)) : unitPrice;

          const lineRes = db
            .prepare(`
              INSERT INTO sales_order_line
                (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(
              orderNo,
              skuRow.sku_code,
              skuRow.series_label || skuRow.series_code,
              skuRow.model_label || skuRow.model_code,
              skuRow.color_label || skuRow.color_code,
              qty,
              effectiveUnitPrice,
              Number(skuRow.avg_cost || 0),
              lineAmt
            );

          // ★ 拼多多导入订单立刻扣减在仓库存进入「待出库」（不计入在仓库存）
          lockStockForOrder({
            orderNo,
            orderLineId: Number(lineRes.lastInsertRowid),
            skuCode: skuRow.sku_code,
            qty,
            operator: req.user!.username,
            terminal: 'PDD_IMPORT'
          });
        }

        let taskNo: string | undefined;
        if (autoConfirm) {
          const notify = notifyOutboundForOrder(orderNo, req.user!.username, req.user!.role);
          taskNo = notify.taskNo;
        }
        importedOrders.push({ orderNo, externalOrderNo: extNo, taskNo });
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '拼多多导入',
        action: `批量导入拼多多订单 ${importedOrders.length} 笔（记住新映射 ${learnedMappings} 条）`,
        afterValue: { importedCount: importedOrders.length, skippedDuplicates, learnedMappings, autoConfirm: Boolean(autoConfirm) }
      });

      return { importedOrders, skippedDuplicates, learnedMappings };
    });

    res.json({
      ok: true,
      message: `成功导入 ${result.importedOrders.length} 笔拼多多订单（已立刻转入「待出库」），记住新映射 ${result.learnedMappings} 条${
        result.skippedDuplicates > 0 ? `，跳过重复单 ${result.skippedDuplicates} 笔` : ''
      }`,
      data: result
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

export default router;
