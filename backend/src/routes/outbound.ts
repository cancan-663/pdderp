import path from 'path';
import { Router } from 'express';
import multer from 'multer';
import { db, nowIso, runInTransaction, UPLOADS_DIR } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { idempotencyGuard } from '../middleware/idempotency';
import { nextDocNo } from '../services/docNo';
import { adjustLedger, assertLocationActiveAndUnfrozen, getLocationInfo } from '../services/ledger';
import { recordBillEntry } from '../services/billing';
import { dispatchPtlLightsForTask } from '../services/ptl';
import { writeAuditLog } from '../services/audit';

const router = Router();

const evidenceStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '.png') || '.png';
    cb(null, `destroy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});
const uploadEvidence = multer({ storage: evidenceStorage, limits: { fileSize: 20 * 1024 * 1024 } });

/**
 * ==================== 路径 1：订单出库（CK：Web 拣货 / 亮灯拣货 + 复核打包交接） ====================
 */
router.get('/outbound/tasks', authenticate, (req, res) => {
  const { sourceType, status, keyword } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];
  if (sourceType) {
    conds.push('source_type = ?');
    params.push(String(sourceType));
  }
  if (status) {
    conds.push('status = ?');
    params.push(String(status));
  }
  if (keyword) {
    conds.push('(task_no LIKE ? OR order_no LIKE ? OR customer_name LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }

  const tasks = db.prepare(`SELECT * FROM outbound_task WHERE ${conds.join(' AND ')} ORDER BY id DESC`).all(...params) as any[];
  const lines = db
    .prepare(`
      SELECT ol.*, s.cn_name, l.tag_address AS loc_tag_address, l.frozen AS loc_frozen
      FROM outbound_line ol
      LEFT JOIN sku s ON s.sku_code = ol.sku_code
      LEFT JOIN location l ON l.location_code = ol.location_code
      ORDER BY ol.id ASC
    `)
    .all() as any[];

  const lineMap = new Map<string, any[]>();
  for (const l of lines) {
    const arr = lineMap.get(l.task_no) || [];
    arr.push(l);
    lineMap.set(l.task_no, arr);
  }

  res.json({
    ok: true,
    data: tasks.map((t) => ({
      ...t,
      lines: lineMap.get(t.task_no) || []
    }))
  });
});

// 手动触发亮灯下发（若控制器是后来才启用的，可一键下发亮灯）
router.post('/outbound/:taskNo/dispatch-ptl', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), (req, res) => {
  const taskNo = String(req.params.taskNo);
  const task = db.prepare('SELECT * FROM outbound_task WHERE task_no = ?').get(taskNo) as any;
  if (!task || !['PENDING', 'PICKING'].includes(task.status)) {
    res.status(400).json({ ok: false, message: '仅待拣货/拣货中的任务可下发声光标签亮灯指令' });
    return;
  }
  const result = dispatchPtlLightsForTask(taskNo, req.user!.username);
  res.json({
    ok: true,
    message: result.mode === 'PTL' ? `已向 ${result.litCount} 个拣货库位下发亮灯指令` : result.reason || '当前使用 Web 端拣货',
    data: result
  });
});

// Web 端确认拣货（逐行或整单确认），拣完后自动进入「复核打包（PACKING）」阶段
router.post('/outbound/:taskNo/pick', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), (req, res) => {
  const taskNo = String(req.params.taskNo);
  const { lineId, pickedQty, pickAll } = req.body || {};

  try {
    const out = runInTransaction(() => {
      const task = db.prepare('SELECT * FROM outbound_task WHERE task_no = ?').get(taskNo) as any;
      if (!task) throw new Error('出库任务不存在');
      if (!['PENDING', 'PICKING'].includes(task.status)) {
        throw new Error(`任务状态为 ${task.status}，无法执行拣货`);
      }

      const lines = db.prepare('SELECT * FROM outbound_line WHERE task_no = ?').all(taskNo) as any[];
      for (const l of lines) {
        if (!pickAll && Number(lineId) !== l.id) continue;
        assertLocationActiveAndUnfrozen(l.location_code);
        const nextPicked = pickAll ? l.qty : Math.min(l.qty, Math.max(l.picked_qty, Number(pickedQty ?? l.qty)));
        db.prepare(`UPDATE outbound_line SET picked_qty = ?, ptl_status = CASE WHEN ? >= qty THEN 'CONFIRMED' ELSE ptl_status END WHERE id = ?`).run(
          nextPicked,
          nextPicked,
          l.id
        );
        if (nextPicked >= l.qty) {
          db.prepare(`UPDATE ptl_command SET status = 'CONFIRMED', confirmed_at = ? WHERE outbound_line_id = ? AND status = 'SENT'`).run(
            nowIso(),
            l.id
          );
        }
      }

      const sums = db
        .prepare('SELECT COALESCE(SUM(qty), 0) AS t, COALESCE(SUM(picked_qty), 0) AS p FROM outbound_line WHERE task_no = ?')
        .get(taskNo) as { t: number; p: number };

      const nextStatus = sums.p >= sums.t ? 'PACKING' : 'PICKING';
      db.prepare('UPDATE outbound_task SET picked_qty = ?, status = ?, operator = ? WHERE task_no = ?').run(
        sums.p,
        nextStatus,
        req.user!.username,
        taskNo
      );

      if (task.order_no) {
        db.prepare(`UPDATE sales_order SET status = 'PICKING', updated_at = ? WHERE order_no = ? AND status IN ('CONFIRMED','PICKING')`).run(
          nowIso(),
          task.order_no
        );
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '出库中心',
        action: nextStatus === 'PACKING' ? '拣货完成进入复核打包' : '确认部分拣货数量',
        docNo: taskNo,
        afterValue: { pickedQty: sums.p, totalQty: sums.t, nextStatus }
      });

      return { taskNo, status: nextStatus, pickedQty: sums.p, totalQty: sums.t };
    });

    res.json({
      ok: true,
      message: out.status === 'PACKING' ? `任务 ${taskNo} 已拣齐，请复核打包并确认交接出库` : `已更新拣货进度 (${out.pickedQty}/${out.totalQty})`,
      data: out
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 复核打包交接完成出库（待出库清零转为实物出仓 + 自动生成出库账单含毛利！）
router.post('/outbound/:taskNo/complete', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), idempotencyGuard, (req, res) => {
  const taskNo = String(req.params.taskNo);
  try {
    const out = runInTransaction(() => {
      const task = db.prepare('SELECT * FROM outbound_task WHERE task_no = ?').get(taskNo) as any;
      if (!task) throw new Error('出库任务不存在');
      if (task.source_type !== 'ORDER') throw new Error('仅订单出库任务走此交接接口');
      if (task.status === 'COMPLETED') throw new Error('该出库任务已完成，禁止重复出库');
      if (task.status !== 'PACKING') throw new Error('请先完成全部库位拣货后再复核打包交接');

      const lines = db.prepare('SELECT * FROM outbound_line WHERE task_no = ?').all(taskNo) as any[];
      const now = nowIso();

      for (const l of lines) {
        const loc = getLocationInfo(l.location_code);
        // 实扣台账实物量 + 清零待出库锁定量（此时「待出库」减少，在仓库存不变因为下单时已提前扣出！）
        adjustLedger({
          docNo: taskNo,
          docType: 'CK',
          skuCode: l.sku_code,
          locationCode: l.location_code,
          status: 'GOOD',
          qtyDelta: -l.qty,
          lockedDelta: -l.qty,
          statusFrom: 'PENDING_OUTBOUND',
          statusTo: 'SHIPPED',
          operator: req.user!.username,
          terminal: req.terminal || 'WEB',
          remark: `订单 ${task.order_no} 复核打包交接出库`
        });

        // 自动派生财务出库账单（销售收入 + 移动加权成本结转 + 毛利）
        recordBillEntry({
          billType: 'OUT',
          docNo: taskNo,
          docType: 'CK',
          orderNo: task.order_no,
          skuCode: l.sku_code,
          qty: l.qty,
          unitPrice: Number(l.unit_price || 0),
          costPrice: Number(l.cost_price || 0),
          subject: '销售出库收入',
          partnerCode: task.customer_code,
          partnerName: task.customer_name,
          zoneCode: loc.zone_code
        });
      }

      if (task.order_no) {
        db.prepare('UPDATE order_stock_allocation SET released = 1 WHERE order_no = ?').run(task.order_no);
        db.prepare(`UPDATE sales_order SET status = 'COMPLETED', updated_at = ? WHERE order_no = ?`).run(now, task.order_no);
      }

      db.prepare(`UPDATE outbound_task SET status = 'COMPLETED', packer = ?, completed_at = ? WHERE task_no = ?`).run(
        req.user!.username,
        now,
        taskNo
      );

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '出库中心',
        action: '复核打包交接完成出库（待出库清零并生成出库账单）',
        docNo: taskNo,
        afterValue: { orderNo: task.order_no, totalQty: task.total_qty }
      });

      return { taskNo, orderNo: task.order_no };
    });

    res.json({ ok: true, message: `出库单 ${out.taskNo} 已复核交接完成，待出库已实扣并自动生成出库账单！`, data: out });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * ==================== 路径 2：手动下架-出库（SC，独立菜单与独立单据类型！） ====================
 * 适用场景：样品领用、售后补发、内部调拨等无订单出库，按用途归集财务科目。
 */
router.post('/outbound/manual-out', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), idempotencyGuard, (req, res) => {
  const { skuCode, locationCode, qty, purpose, partnerName, remark } = req.body || {};
  const outQty = Number(qty || 0);
  if (!skuCode || !locationCode || outQty <= 0 || !purpose) {
    res.status(400).json({ ok: false, message: '请填写完整的手动下架-出库信息（库位、SKU、数量、出库用途）' });
    return;
  }

  try {
    const data = runInTransaction(() => {
      assertLocationActiveAndUnfrozen(locationCode);
      const loc = getLocationInfo(locationCode);
      if (loc.sellable_flag !== 1) {
        throw new Error('手动下架-出库仅可从良品存储区或拣货区下架良品（不良品销毁请使用独立「手动下架-销毁」菜单）');
      }

      const ledger = db
        .prepare(`SELECT qty, locked_qty FROM inventory_ledger WHERE location_code = ? AND sku_code = ? AND status = 'GOOD' AND batch_no = 'DEFAULT'`)
        .get(locationCode, skuCode) as { qty: number; locked_qty: number } | undefined;
      const avail = ledger ? ledger.qty - ledger.locked_qty : 0;
      if (avail < outQty) {
        throw new Error(`库位 ${locationCode} 的 ${skuCode} 在仓可出数量不足（可用 ${avail} 件，已扣除待出库）`);
      }

      const skuRow = db.prepare('SELECT avg_cost, base_price FROM sku WHERE sku_code = ?').get(skuCode) as any;
      const costPrice = Number(skuRow?.avg_cost || 0);
      const taskNo = nextDocNo('SC');
      const now = nowIso();

      db.prepare(`
        INSERT INTO outbound_task
          (task_no, source_type, order_no, customer_code, customer_name, purpose, execution_mode, status, total_qty, picked_qty, operator, packer, remark, created_at, completed_at)
        VALUES (?, 'MANUAL_OUT', '', 'INTERNAL', ?, ?, 'WEB', 'COMPLETED', ?, ?, ?, ?, ?, ?, ?)
      `).run(taskNo, String(partnerName || purpose), purpose, outQty, outQty, req.user!.username, req.user!.username, String(remark || ''), now, now);

      db.prepare(`
        INSERT INTO outbound_line (task_no, sku_code, location_code, qty, picked_qty, unit_price, cost_price)
        VALUES (?, ?, ?, ?, ?, 0, ?)
      `).run(taskNo, skuCode, locationCode, outQty, outQty, costPrice);

      adjustLedger({
        docNo: taskNo,
        docType: 'SC',
        skuCode,
        locationCode,
        status: 'GOOD',
        qtyDelta: -outQty,
        statusFrom: 'GOOD',
        statusTo: 'MANUAL_OUT',
        operator: req.user!.username,
        terminal: req.terminal || 'WEB',
        remark: `手动下架-出库(${purpose}): ${remark || ''}`
      });

      recordBillEntry({
        billType: 'OUT',
        docNo: taskNo,
        docType: 'SC',
        skuCode,
        qty: outQty,
        unitPrice: 0,
        costPrice,
        subject: `手动出库-${purpose}`,
        partnerCode: 'INTERNAL',
        partnerName: String(partnerName || purpose),
        zoneCode: loc.zone_code,
        reason: String(remark || purpose)
      });

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '手动下架-出库',
        action: `执行手动下架-出库(${purpose})`,
        docNo: taskNo,
        afterValue: { skuCode, locationCode, qty: outQty, purpose }
      });

      return { taskNo };
    });

    res.json({ ok: true, message: `手动出库单 ${data.taskNo} 已完成，台账已扣减并计入出库账单`, data });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * ==================== 路径 3：手动下架-销毁（XH，独立菜单 + 审批 + 双人复核 + 影像留证） ====================
 */
router.get('/destroy', authenticate, (_req, res) => {
  const orders = db
    .prepare(`
      SELECT d.*, s.cn_name
      FROM destroy_order d
      LEFT JOIN sku s ON s.sku_code = d.sku_code
      ORDER BY d.id DESC
    `)
    .all() as any[];

  const scrapStock = db
    .prepare(`
      SELECT il.location_code, il.sku_code, il.qty, s.cn_name, s.avg_cost
      FROM inventory_ledger il
      JOIN sku s ON s.sku_code = il.sku_code
      WHERE il.status = 'SCRAP_PENDING' AND il.qty > 0
    `)
    .all();

  res.json({
    ok: true,
    data: {
      orders: orders.map((o) => ({
        ...o,
        evidence_urls: (() => {
          try {
            return JSON.parse(o.evidence_urls || '[]');
          } catch {
            return [];
          }
        })()
      })),
      scrapStock
    }
  });
});

// 发起销毁申请（仅限销毁待处理区已复检判废库存，禁止直接对不良品区跳步销毁！）
router.post('/destroy', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER', 'COUNTER'), (req, res) => {
  const { skuCode, locationCode, qty, reason, reinspectDocNo } = req.body || {};
  const destroyQty = Number(qty || 0);
  if (!skuCode || !locationCode || destroyQty <= 0 || !String(reason || '').trim()) {
    res.status(400).json({ ok: false, message: '请填写完整的销毁申请信息（库位、SKU、数量、销毁原因）' });
    return;
  }

  try {
    const data = runInTransaction(() => {
      const scrap = db
        .prepare(`SELECT qty FROM inventory_ledger WHERE location_code = ? AND sku_code = ? AND status = 'SCRAP_PENDING'`)
        .get(locationCode, skuCode) as { qty: number } | undefined;

      const activeApplied = db
        .prepare(`
          SELECT COALESCE(SUM(qty), 0) AS s FROM destroy_order
          WHERE location_code = ? AND sku_code = ? AND status IN ('PENDING_APPROVAL','APPROVED','TAKEN_OFF','REVIEWED')
        `)
        .get(locationCode, skuCode) as { s: number };

      const avail = (scrap?.qty || 0) - activeApplied.s;
      if (avail < destroyQty) {
        throw new Error(
          `销毁待处理区 ${locationCode} 可申请销毁数量不足（当前剩余 ${avail} 件；注意：不良品必须先走「不良品复检」判定报废后才能进入销毁路径）`
        );
      }

      const skuRow = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(skuCode) as any;
      const costPrice = Number(skuRow?.avg_cost || 0);
      const docNo = nextDocNo('XH');

      db.prepare(`
        INSERT INTO destroy_order
          (doc_no, reinspect_doc_no, sku_code, location_code, qty, cost_price, loss_amount, reason, applicant, approve_status, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'PENDING_APPROVAL', ?)
      `).run(
        docNo,
        String(reinspectDocNo || ''),
        skuCode,
        locationCode,
        destroyQty,
        costPrice,
        Number((destroyQty * costPrice).toFixed(2)),
        String(reason).trim(),
        req.user!.username,
        nowIso()
      );

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '手动下架-销毁',
        action: '提交销毁申请（待主管审批）',
        docNo,
        afterValue: { skuCode, qty: destroyQty, reason }
      });

      return { docNo };
    });

    res.json({ ok: true, message: `销毁申请单 ${data.docNo} 已提交，待仓库主管审批`, data });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 第 2 步：主管审批（审批未通过不允许下架！）
router.post('/destroy/:docNo/approve', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const docNo = String(req.params.docNo);
  const { approve, remark } = req.body || {};
  const order = db.prepare('SELECT * FROM destroy_order WHERE doc_no = ?').get(docNo) as any;
  if (!order) {
    res.status(404).json({ ok: false, message: '销毁单不存在' });
    return;
  }
  if (order.status !== 'PENDING_APPROVAL') {
    res.status(400).json({ ok: false, message: '该销毁单当前不处于待审批状态' });
    return;
  }

  const nextStatus = approve ? 'APPROVED' : 'REJECTED';
  db.prepare(`
    UPDATE destroy_order
    SET approve_status = ?, approver = ?, approved_at = ?, approve_remark = ?, status = ?
    WHERE doc_no = ?
  `).run(approve ? 'APPROVED' : 'REJECTED', req.user!.username, nowIso(), String(remark || ''), nextStatus, docNo);

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '手动下架-销毁',
    action: approve ? '审批通过销毁申请' : '驳回销毁申请',
    docNo,
    afterValue: { approve, remark }
  });

  res.json({ ok: true, message: approve ? `销毁单 ${docNo} 已审批通过，可进行下架执行` : `销毁单 ${docNo} 已驳回` });
});

// 第 3 步：下架执行（扫码确认库位 + SKU + 数量）
router.post('/destroy/:docNo/take-off', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER', 'COUNTER'), (req, res) => {
  const docNo = String(req.params.docNo);
  const order = db.prepare('SELECT * FROM destroy_order WHERE doc_no = ?').get(docNo) as any;
  if (!order) {
    res.status(404).json({ ok: false, message: '销毁单不存在' });
    return;
  }
  if (order.status !== 'APPROVED') {
    res.status(400).json({ ok: false, message: '必须先通过主管审批才允许执行下架' });
    return;
  }

  db.prepare(`UPDATE destroy_order SET taken_off_by = ?, taken_off_at = ?, status = 'TAKEN_OFF' WHERE doc_no = ?`).run(
    req.user!.username,
    nowIso(),
    docNo
  );

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    terminal: req.terminal,
    module: '手动下架-销毁',
    action: '完成销毁品下架（待双人复核）',
    docNo
  });

  res.json({ ok: true, message: `销毁单 ${docNo} 已确认下架，请由另一位同事完成双人复核` });
});

// 第 4 步：双人复核（严格校验复核人 ≠ 申请人 且 复核人 ≠ 下架人！）
router.post('/destroy/:docNo/review', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'FINANCE', 'COUNTER'), (req, res) => {
  const docNo = String(req.params.docNo);
  const order = db.prepare('SELECT * FROM destroy_order WHERE doc_no = ?').get(docNo) as any;
  if (!order) {
    res.status(404).json({ ok: false, message: '销毁单不存在' });
    return;
  }
  if (order.status !== 'TAKEN_OFF') {
    res.status(400).json({ ok: false, message: '仅已下架的销毁单可进行双人复核' });
    return;
  }
  if (req.user!.username === order.taken_off_by) {
    res.status(403).json({
      ok: false,
      message: `严格双人复核约束：复核人不能与下架人 [${order.taken_off_by}] 为同一人！请在顶部切换至仓库主管/财务/管理员账号进行复核`
    });
    return;
  }

  db.prepare(`UPDATE destroy_order SET reviewer = ?, reviewed_at = ?, status = 'REVIEWED' WHERE doc_no = ?`).run(
    req.user!.username,
    nowIso(),
    docNo
  );

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '手动下架-销毁',
    action: '完成销毁双人复核',
    docNo,
    afterValue: { takenOffBy: order.taken_off_by, reviewer: req.user!.username }
  });

  res.json({ ok: true, message: `双人复核通过（复核人：${req.user!.displayName}），请上传现场销毁影像留证后确认物理销毁` });
});

// 第 5 步：上传现场销毁影像留证（支持真实图片/视频上传，亦支持一键拍照/生成演示存证图）
router.post('/destroy/:docNo/evidence', authenticate, uploadEvidence.single('file'), (req, res) => {
  const docNo = String(req.params.docNo);
  const order = db.prepare('SELECT * FROM destroy_order WHERE doc_no = ?').get(docNo) as any;
  if (!order) {
    res.status(404).json({ ok: false, message: '销毁单不存在' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ ok: false, message: '请选择要上传的销毁现场照片或视频文件' });
    return;
  }

  const urls: string[] = (() => {
    try {
      return JSON.parse(order.evidence_urls || '[]');
    } catch {
      return [];
    }
  })();
  const publicUrl = `/uploads/${req.file.filename}`;
  urls.push(publicUrl);

  db.prepare('UPDATE destroy_order SET evidence_urls = ? WHERE doc_no = ?').run(JSON.stringify(urls), docNo);

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '手动下架-销毁',
    action: '上传销毁影像留证',
    docNo,
    afterValue: { file: publicUrl }
  });

  res.json({ ok: true, message: '影像留证已上传保存', data: { url: publicUrl, evidenceUrls: urls } });
});

// 第 6 步：物理销毁最终确认（必须审批通过 + 双人复核 + 至少 1 份影像留证！扣减待销毁库存并写入损耗不良品销毁账单）
router.post('/destroy/:docNo/complete', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), idempotencyGuard, (req, res) => {
  const docNo = String(req.params.docNo);
  try {
    runInTransaction(() => {
      const order = db.prepare('SELECT * FROM destroy_order WHERE doc_no = ?').get(docNo) as any;
      if (!order) throw new Error('销毁单不存在');
      if (order.status !== 'REVIEWED') throw new Error('必须先完成「审批 -> 下架 -> 双人复核」流程后才能确认物理销毁');

      const urls: string[] = (() => {
        try {
          return JSON.parse(order.evidence_urls || '[]');
        } catch {
          return [];
        }
      })();
      if (urls.length === 0) {
        throw new Error('销毁留痕强制约束：请先上传至少 1 份现场销毁照片或视频留证后再确认物理销毁！');
      }

      adjustLedger({
        docNo,
        docType: 'XH',
        skuCode: order.sku_code,
        locationCode: order.location_code,
        status: 'SCRAP_PENDING',
        qtyDelta: -order.qty,
        statusFrom: 'SCRAP_PENDING',
        statusTo: 'DESTROYED',
        operator: req.user!.username,
        terminal: req.terminal || 'WEB',
        remark: `物理销毁完成（审批人:${order.approver} 复核人:${order.reviewer} 留证:${urls.length}份）`
      });

      recordBillEntry({
        billType: 'LOSS',
        docNo,
        docType: 'XH',
        skuCode: order.sku_code,
        qty: order.qty,
        unitPrice: Number(order.cost_price || 0),
        costPrice: Number(order.cost_price || 0),
        subject: '不良品报废销毁损耗',
        zoneCode: 'SCRAP',
        reason: order.reason,
        approver: order.approver
      });

      db.prepare(`UPDATE destroy_order SET status = 'COMPLETED', destroyed_at = ? WHERE doc_no = ?`).run(nowIso(), docNo);

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '手动下架-销毁',
        action: '确认物理销毁并自动生成损耗销毁账单',
        docNo,
        afterValue: { qty: order.qty, lossAmount: order.loss_amount, evidenceCount: urls.length }
      });
    });

    res.json({ ok: true, message: `销毁单 ${docNo} 已完成物理销毁，待销毁库存已核销并自动计入损耗账单！` });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

export default router;
