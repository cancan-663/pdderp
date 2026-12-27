import { Router } from 'express';
import { db, nowIso, runInTransaction } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { idempotencyGuard } from '../middleware/idempotency';
import { dispatchPtlLightsForTask, fallbackPtlTasksToWeb } from '../services/ptl';
import { adjustLedger, getLocationInfo, recalculateMovingAvgCost, recommendPutawayLocation, validateLocationCapacity } from '../services/ledger';
import { nextDocNo } from '../services/docNo';
import { recordBillEntry } from '../services/billing';
import { writeAuditLog } from '../services/audit';

const router = Router();

/**
 * ==================== 外设接入设置模块（表 6-1：/api/device/register, test, enable） ====================
 */
router.get('/devices', authenticate, (_req, res) => {
  const devices = db.prepare('SELECT * FROM device ORDER BY id ASC').all() as any[];
  const bindings = db
    .prepare(`
      SELECT b.*, l.zone_code, z.zone_name, l.capacity, l.sku_limit
      FROM device_binding b
      JOIN location l ON l.location_code = b.location_code
      JOIN zone z ON z.zone_code = l.zone_code
      ORDER BY b.location_code ASC
    `)
    .all() as any[];

  const bindMap = new Map<string, any[]>();
  for (const b of bindings) {
    const arr = bindMap.get(b.device_code) || [];
    arr.push(b);
    bindMap.set(b.device_code, arr);
  }

  res.json({
    ok: true,
    data: devices.map((d) => ({
      ...d,
      conn_params: (() => {
        try {
          return JSON.parse(d.conn_params || '{}');
        } catch {
          return {};
        }
      })(),
      bindings: bindMap.get(d.device_code) || []
    }))
  });
});

// 表 6-1 契约：/api/device/register（仅系统管理员，注册后状态必为 UNTESTED 且默认停用）
router.post('/device/register', authenticate, requireRoles('ADMIN'), (req, res) => {
  const { deviceCode, deviceName, deviceType, vendorModel, protocol, connParams, boundWorkstation } = req.body || {};
  const code = String(deviceCode || '').trim().toUpperCase();
  if (!code || !deviceName || !['PRINTER', 'PDA', 'PTL_CTRL'].includes(deviceType)) {
    res.status(400).json({ ok: false, message: '请填写完整的设备编码、名称与类型（PRINTER / PDA / PTL_CTRL）' });
    return;
  }

  try {
    const now = nowIso();
    db.prepare(`
      INSERT INTO device
        (device_code, device_name, device_type, vendor_model, protocol, conn_params, bound_workstation, status, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'UNTESTED', 0, ?, ?)
    `).run(
      code,
      String(deviceName).trim(),
      deviceType,
      String(vendorModel || 'Generic-Model'),
      ['TCP', 'MQTT', 'VIRTUAL', 'PROPRIETARY'].includes(protocol) ? protocol : 'VIRTUAL',
      JSON.stringify(connParams || {}),
      String(boundWorkstation || ''),
      now,
      now
    );

    writeAuditLog({
      operator: req.user!.username,
      role: req.user!.role,
      module: '外设接入设置',
      action: '注册新外设（默认未测试/停用）',
      docNo: code,
      afterValue: { code, deviceType, protocol }
    });

    res.json({ ok: true, message: `外设 ${code} 已注册，请先执行连通性测试通过后再启用` });
  } catch (err: any) {
    res.status(409).json({ ok: false, message: `设备编码已存在或注册失败：${err.message}` });
  }
});

// 表 6-1 契约：/api/device/test（连通性测试与状态探测，不产生业务单据）
router.post('/device/test', authenticate, requireRoles('ADMIN'), (req, res) => {
  const { deviceCode, simulateFail } = req.body || {};
  const dev = db.prepare('SELECT * FROM device WHERE device_code = ?').get(String(deviceCode || '').trim()) as any;
  if (!dev) {
    res.status(404).json({ ok: false, message: '设备不存在' });
    return;
  }

  const now = nowIso();
  if (simulateFail) {
    db.prepare(`UPDATE device SET status = 'ERROR', last_tested_at = ?, last_error = '心跳探测超时（模拟故障）', updated_at = ? WHERE device_code = ?`).run(
      now,
      now,
      dev.device_code
    );
    res.status(400).json({ ok: false, message: `设备 ${dev.device_code} 连通性测试失败：心跳探测超时` });
    return;
  }

  const nextStatus = dev.enabled === 1 ? 'ONLINE' : 'TEST_PASSED';
  db.prepare(`UPDATE device SET status = ?, last_tested_at = ?, last_error = '', updated_at = ? WHERE device_code = ?`).run(
    nextStatus,
    now,
    now,
    dev.device_code
  );

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '外设接入设置',
    action: '外设连通性测试通过',
    docNo: dev.device_code,
    beforeValue: dev.status,
    afterValue: nextStatus
  });

  res.json({
    ok: true,
    message: `设备 ${dev.device_code} 连通性测试通过（协议：${dev.protocol}，延迟 12ms）`,
    data: { deviceCode: dev.device_code, status: nextStatus, protocolVersion: `${dev.protocol}/v1.2`, latencyMs: 12 }
  });
});

// 表 6-1 契约：/api/device/enable（启用/停用外设；未测试不允许启用；停用自动回退 Web 端）
router.post('/device/enable', authenticate, requireRoles('ADMIN'), (req, res) => {
  const { deviceCode, enabled, bindings } = req.body || {};
  const dev = db.prepare('SELECT * FROM device WHERE device_code = ?').get(String(deviceCode || '').trim()) as any;
  if (!dev) {
    res.status(404).json({ ok: false, message: '设备不存在' });
    return;
  }

  try {
    const out = runInTransaction(() => {
      const now = nowIso();
      if (enabled && !['TEST_PASSED', 'ONLINE'].includes(dev.status)) {
        throw new Error(`设备 ${dev.device_code} 当前状态为 ${dev.status}，必须先通过连通性测试才允许启用！`);
      }

      // 若传入库位绑定映射，更新绑定表并同步到 location.tag_address
      if (Array.isArray(bindings)) {
        db.prepare('DELETE FROM device_binding WHERE device_code = ?').run(dev.device_code);
        for (const b of bindings) {
          if (!b.locationCode || !b.tagAddress) continue;
          db.prepare(`
            INSERT INTO device_binding (device_code, location_code, tag_address, enabled, updated_at)
            VALUES (?, ?, ?, 1, ?)
          `).run(dev.device_code, b.locationCode, String(b.tagAddress).trim().toUpperCase(), now);
          db.prepare('UPDATE location SET tag_address = ? WHERE location_code = ?').run(
            String(b.tagAddress).trim().toUpperCase(),
            b.locationCode
          );
        }
      }

      const nextEnabled = enabled ? 1 : 0;
      const nextStatus = enabled ? 'ONLINE' : 'TEST_PASSED';
      db.prepare('UPDATE device SET enabled = ?, status = ?, updated_at = ? WHERE device_code = ?').run(
        nextEnabled,
        nextStatus,
        now,
        dev.device_code
      );

      let affectedTasks = 0;
      if (!enabled && dev.device_type === 'PTL_CTRL') {
        affectedTasks = fallbackPtlTasksToWeb(dev.device_code, '管理员手动停用控制器', req.user!.username, req.user!.role);
      } else if (enabled && dev.device_type === 'PTL_CTRL') {
        // 控制器启用后，自动为当前所有待拣货/拣货中的订单出库任务下发亮灯指令！
        const activeTasks = db
          .prepare(`SELECT task_no FROM outbound_task WHERE source_type = 'ORDER' AND status IN ('PENDING','PICKING')`)
          .all() as Array<{ task_no: string }>;
        for (const t of activeTasks) {
          const r = dispatchPtlLightsForTask(t.task_no, req.user!.username);
          if (r.mode === 'PTL') affectedTasks++;
        }
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '外设接入设置',
        action: enabled ? '启用外设驱动' : '停用外设驱动（自动回退Web执行）',
        docNo: dev.device_code,
        beforeValue: { enabled: dev.enabled, status: dev.status },
        afterValue: { enabled: nextEnabled, status: nextStatus, affectedTasks }
      });

      return { nextEnabled, nextStatus, affectedTasks };
    });

    res.json({
      ok: true,
      message: enabled
        ? `设备 ${dev.device_code} 已启用上线${out.affectedTasks > 0 ? `，已自动点亮 ${out.affectedTasks} 个进行中拣货任务` : ''}`
        : `设备 ${dev.device_code} 已停用${out.affectedTasks > 0 ? `，${out.affectedTasks} 个任务已自动无损回退至 Web 端执行` : ''}`,
      data: out
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 演练：模拟外设突发掉线，验证业务自动回退 Web 端不中断单据流
router.post('/device/:deviceCode/simulate-offline', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const deviceCode = String(req.params.deviceCode);
  const dev = db.prepare('SELECT * FROM device WHERE device_code = ?').get(deviceCode) as any;
  if (!dev) {
    res.status(404).json({ ok: false, message: '设备不存在' });
    return;
  }

  const affected = runInTransaction(() => {
    db.prepare(`UPDATE device SET status = 'OFFLINE', last_error = '模拟网络断线/掉线', updated_at = ? WHERE device_code = ?`).run(
      nowIso(),
      deviceCode
    );
    const count = dev.device_type === 'PTL_CTRL' ? fallbackPtlTasksToWeb(deviceCode, '控制器突发掉线演练', req.user!.username, req.user!.role) : 0;
    writeAuditLog({
      operator: req.user!.username,
      role: req.user!.role,
      module: '外设接入设置',
      action: '模拟外设掉线并触发自动回退Web',
      docNo: deviceCode,
      afterValue: { fallbackTaskCount: count }
    });
    return count;
  });

  res.json({
    ok: true,
    message: `已模拟 ${deviceCode} 掉线！${affected} 个进行中任务已自动回退 Web 端执行，单据流零中断（重新测试通过即可恢复在线）`
  });
});

// 绑定/修改单个库位电子标签映射
router.post('/device/:deviceCode/bind-location', authenticate, requireRoles('ADMIN'), (req, res) => {
  const deviceCode = String(req.params.deviceCode);
  const { locationCode, tagAddress } = req.body || {};
  if (!locationCode || !tagAddress) {
    res.status(400).json({ ok: false, message: '请选择库位与电子标签地址' });
    return;
  }
  const cleanTag = String(tagAddress).trim().toUpperCase();
  try {
    runInTransaction(() => {
      db.prepare(`
        INSERT INTO device_binding (device_code, location_code, tag_address, enabled, updated_at)
        VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(location_code) DO UPDATE SET device_code = excluded.device_code, tag_address = excluded.tag_address, updated_at = excluded.updated_at
      `).run(deviceCode, locationCode, cleanTag, nowIso());
      db.prepare('UPDATE location SET tag_address = ? WHERE location_code = ?').run(cleanTag, locationCode);
      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '外设接入设置',
        action: '绑定库位与声光标签地址',
        docNo: locationCode,
        afterValue: { deviceCode, locationCode, tagAddress: cleanTag }
      });
    });
    res.json({ ok: true, message: `已将库位 ${locationCode} 绑定到标签地址 ${cleanTag}` });
  } catch (err: any) {
    res.status(409).json({ ok: false, message: `标签地址冲突或绑定失败：${err.message}` });
  }
});

/**
 * ==================== 声光标签（PTL）模拟器接口（表 6-1：/api/ptl/command, /api/ptl/confirm） ====================
 */
router.get('/ptl/board', authenticate, (_req, res) => {
  const controllers = db.prepare(`SELECT * FROM device WHERE device_type = 'PTL_CTRL'`).all() as any[];
  const slots = db
    .prepare(`
      SELECT l.location_code, l.zone_code, l.tag_address, l.capacity, l.sku_limit, l.frozen,
             dbind.device_code,
             (SELECT GROUP_CONCAT(sku_code || '(' || (qty - locked_qty) || '/' || locked_qty || ')', ', ')
              FROM inventory_ledger il WHERE il.location_code = l.location_code AND il.status = 'GOOD' AND il.qty > 0) AS stock_summary
      FROM location l
      LEFT JOIN device_binding dbind ON dbind.location_code = l.location_code
      WHERE l.zone_code = 'PICK'
      ORDER BY l.location_code ASC
    `)
    .all() as any[];

  const activeCmds = db
    .prepare(`
      SELECT pc.*, s.cn_name
      FROM ptl_command pc
      LEFT JOIN sku s ON s.sku_code = pc.sku_code
      WHERE pc.status IN ('SENT','ALARM')
      ORDER BY pc.id ASC
    `)
    .all() as any[];

  const recentLogs = db.prepare('SELECT * FROM ptl_command ORDER BY id DESC LIMIT 30').all();

  const cmdByLoc = new Map<string, any>();
  for (const c of activeCmds) {
    if (!cmdByLoc.has(c.location_code)) {
      cmdByLoc.set(c.location_code, c);
    }
  }

  res.json({
    ok: true,
    data: {
      controllers,
      slots: slots.map((s) => ({
        ...s,
        activeCommand: cmdByLoc.get(s.location_code) || null
      })),
      activeCommands: activeCmds,
      recentLogs
    }
  });
});

// 表 6-1 契约：/api/ptl/command（下发/触发亮灯指令）
router.post('/ptl/command', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), (req, res) => {
  const { taskNo } = req.body || {};
  if (!taskNo) {
    res.status(400).json({ ok: false, message: '请提供出库任务号 taskNo' });
    return;
  }
  const result = dispatchPtlLightsForTask(String(taskNo), req.user!.username);
  res.json({ ok: true, data: result });
});

// 表 6-1 契约：/api/ptl/confirm（标签按键拍灭确认 或 触发声光异常报警）
router.post('/ptl/confirm', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), (req, res) => {
  const { msgId, alarm, alarmReason } = req.body || {};
  if (!msgId) {
    res.status(400).json({ ok: false, message: '缺少指令号 msgId' });
    return;
  }

  try {
    const out = runInTransaction(() => {
      const cmd = db.prepare('SELECT * FROM ptl_command WHERE msg_id = ?').get(String(msgId)) as any;
      if (!cmd) throw new Error('指令不存在');
      if (cmd.status === 'CONFIRMED') {
        return { msgId, alreadyConfirmed: true, taskNo: cmd.task_no };
      }

      if (alarm) {
        db.prepare(`UPDATE ptl_command SET status = 'ALARM', sound = 'alarm_siren' WHERE msg_id = ?`).run(msgId);
        db.prepare(`UPDATE outbound_line SET ptl_status = 'ALARM' WHERE id = ?`).run(cmd.outbound_line_id);
        writeAuditLog({
          operator: req.user!.username,
          role: req.user!.role,
          terminal: 'PTL',
          module: '声光标签异常',
          action: `声光标签触发拣货异常报警（${alarmReason || '缺货/数量不符'}）`,
          docNo: cmd.task_no,
          afterValue: { msgId, location: cmd.location_code, sku: cmd.sku_code, alarmReason }
        });
        return { msgId, alarm: true, taskNo: cmd.task_no };
      }

      // 正常按键拍灭：标记指令已确认 -> 累加出库行已拣数 -> 若整单拣齐则自动进入复核打包
      db.prepare(`UPDATE ptl_command SET status = 'CONFIRMED', confirmed_at = ? WHERE msg_id = ?`).run(nowIso(), msgId);
      db.prepare(`UPDATE outbound_line SET picked_qty = qty, ptl_status = 'CONFIRMED' WHERE id = ?`).run(cmd.outbound_line_id);

      const sums = db
        .prepare('SELECT COALESCE(SUM(qty), 0) AS t, COALESCE(SUM(picked_qty), 0) AS p FROM outbound_line WHERE task_no = ?')
        .get(cmd.task_no) as { t: number; p: number };
      const nextStatus = sums.p >= sums.t ? 'PACKING' : 'PICKING';
      db.prepare('UPDATE outbound_task SET picked_qty = ?, status = ?, operator = ? WHERE task_no = ?').run(
        sums.p,
        nextStatus,
        req.user!.username,
        cmd.task_no
      );

      const task = db.prepare('SELECT order_no FROM outbound_task WHERE task_no = ?').get(cmd.task_no) as any;
      if (task?.order_no) {
        db.prepare(`UPDATE sales_order SET status = 'PICKING', updated_at = ? WHERE order_no = ?`).run(nowIso(), task.order_no);
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: 'PTL',
        module: '声光标签拣货',
        action: `标签 ${cmd.tag_address} 按键确认熄灯（拣出 ${cmd.sku_code} x ${cmd.quantity}）`,
        docNo: cmd.task_no,
        afterValue: { msgId, taskStatus: nextStatus }
      });

      return { msgId, taskNo: cmd.task_no, taskStatus: nextStatus, pickedQty: sums.p, totalQty: sums.t };
    });

    res.json({
      ok: true,
      message: out.alarm
        ? `库位触发声光报警并已生成异常记录！`
        : out.taskStatus === 'PACKING'
        ? `标签已熄灭！出库任务 ${out.taskNo} 全部库位已拣齐，请至复核台打包交接`
        : `标签已熄灭，已推进下一库位（进度 ${out.pickedQty}/${out.totalQty}）`,
      data: out
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * ==================== 工业 PDA 扫码统一适配接口（表 6-1：/api/pda/*，支持断网队列幂等补传） ====================
 */
// 1. /api/pda/receive（扫码收货入暂存区）
router.post('/pda/receive', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER'), idempotencyGuard, (req, res) => {
  const { skuCode, qty, unitPrice, boxCode, docType } = req.body || {};
  const q = Number(qty || 0);
  if (!skuCode || q <= 0) {
    res.status(400).json({ ok: false, message: '请扫描有效 SKU 条码并输入大于 0 的收货件数' });
    return;
  }
  try {
    const out = runInTransaction(() => {
      const sku = db.prepare('SELECT sku_code, avg_cost, status FROM sku WHERE sku_code = ?').get(String(skuCode).trim().toUpperCase()) as any;
      if (!sku) throw new Error(`未识别的 SKU 条码：${skuCode}`);

      const type = docType === 'RK' ? 'RK' : 'RS';
      const docNo = nextDocNo(type);
      const now = nowIso();
      const staging = db.prepare(`SELECT location_code FROM location WHERE zone_code = 'RECEIVING' LIMIT 1`).get() as any;
      const suggested = recommendPutawayLocation(sku.sku_code, q, ['PICK', 'GOOD_STORE']);
      const price = unitPrice !== undefined ? Number(unitPrice) : Number(sku.avg_cost || 0);

      db.prepare(`
        INSERT INTO inbound_order (doc_no, doc_type, supplier_code, supplier_name, box_code, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
        VALUES (?, ?, 'PDA_SCAN', 'PDA扫码到货', ?, 'IN_PROGRESS', ?, ?, 0, 'PDA 扫码收货登记', ?, 'PDA', ?, ?)
      `).run(docNo, type, String(boxCode || ''), q, q, req.user!.username, now, now);

      db.prepare(`
        INSERT INTO inbound_line (doc_no, sku_code, expected_qty, received_qty, putaway_qty, unit_price, staging_location, suggested_location, status)
        VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'RECEIVED')
      `).run(docNo, sku.sku_code, q, q, price, staging.location_code, suggested);

      adjustLedger({
        docNo,
        docType: type,
        skuCode: sku.sku_code,
        locationCode: staging.location_code,
        status: 'RECEIVING',
        qtyDelta: q,
        statusTo: 'RECEIVING',
        operator: req.user!.username,
        terminal: 'PDA',
        remark: 'PDA 扫码收货入暂存区'
      });

      writeAuditLog({ operator: req.user!.username, role: req.user!.role, terminal: 'PDA', module: 'PDA扫码', action: 'PDA扫码收货', docNo, afterValue: { skuCode: sku.sku_code, qty: q } });
      return { docNo, skuCode: sku.sku_code, suggestedLocation: suggested };
    });
    res.json({ ok: true, message: `PDA 收货成功 ${out.docNo}，推荐上架库位：${out.suggestedLocation}`, data: out });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 2. /api/pda/putaway（扫码 SKU + 扫码库位直接确认上架）
router.post('/pda/putaway', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER'), idempotencyGuard, (req, res) => {
  const { skuCode, locationCode, qty, unitPrice } = req.body || {};
  const q = Number(qty || 0);
  const cleanSku = String(skuCode || '').trim().toUpperCase();
  const cleanLoc = String(locationCode || '').trim().toUpperCase();
  if (!cleanSku || !cleanLoc || q <= 0) {
    res.status(400).json({ ok: false, message: '请扫描 SKU 条码、目标库位码并输入件数' });
    return;
  }

  try {
    const out = runInTransaction(() => {
      const loc = getLocationInfo(cleanLoc);
      if (loc.sellable_flag !== 1) throw new Error(`库位 ${cleanLoc} 非良品存储/拣货区`);
      const sku = db.prepare('SELECT sku_code, avg_cost FROM sku WHERE sku_code = ?').get(cleanSku) as any;
      if (!sku) throw new Error(`SKU [${cleanSku}] 不存在`);

      // 优先消耗收货暂存区中该 SKU 的待上架量；若无暂存则自动生成散货上架单 RS
      const stagingRow = db
        .prepare(`SELECT id, location_code, qty FROM inventory_ledger WHERE sku_code = ? AND status = 'RECEIVING' AND qty >= ? LIMIT 1`)
        .get(cleanSku, q) as any;

      const price = unitPrice !== undefined && unitPrice !== '' ? Number(unitPrice) : Number(sku.avg_cost || 0);
      const newCost = recalculateMovingAvgCost(cleanSku, q, price);
      const docNo = nextDocNo('RS');
      const now = nowIso();

      if (stagingRow) {
        adjustLedger({
          docNo,
          docType: 'RS',
          skuCode: cleanSku,
          locationCode: stagingRow.location_code,
          status: 'RECEIVING',
          qtyDelta: -q,
          locationFrom: stagingRow.location_code,
          locationTo: cleanLoc,
          statusFrom: 'RECEIVING',
          statusTo: 'GOOD',
          operator: req.user!.username,
          terminal: 'PDA',
          remark: 'PDA扫码上架离开暂存区'
        });
      }

      adjustLedger({
        docNo,
        docType: 'RS',
        skuCode: cleanSku,
        locationCode: cleanLoc,
        status: 'GOOD',
        qtyDelta: q,
        statusFrom: 'RECEIVING',
        statusTo: 'GOOD',
        operator: req.user!.username,
        terminal: 'PDA',
        remark: 'PDA扫码直接上架确认'
      });

      db.prepare(`
        INSERT INTO inbound_order (doc_no, doc_type, supplier_code, supplier_name, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
        VALUES (?, 'RS', 'PDA_PUTAWAY', 'PDA散货直上', 'COMPLETED', ?, ?, ?, 'PDA 逐件扫码上架', ?, 'PDA', ?, ?)
      `).run(docNo, q, q, q, req.user!.username, now, now);

      recordBillEntry({
        billType: 'IN',
        docNo,
        docType: 'RS',
        skuCode: cleanSku,
        qty: q,
        unitPrice: price,
        costPrice: newCost,
        subject: 'PDA散货上架成本',
        partnerCode: 'PDA_PUTAWAY',
        partnerName: 'PDA散货直上',
        zoneCode: loc.zone_code
      });

      writeAuditLog({ operator: req.user!.username, role: req.user!.role, terminal: 'PDA', module: 'PDA扫码', action: 'PDA扫码上架确认', docNo, afterValue: { skuCode: cleanSku, locationCode: cleanLoc, qty: q } });
      return { docNo, skuCode: cleanSku, locationCode: cleanLoc, qty: q };
    });

    res.json({ ok: true, message: `PDA 扫码上架完成（${out.skuCode} x ${out.qty} -> ${out.locationCode}）`, data: out });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 3. /api/pda/move（扫码移库：源库位 -> SKU -> 目标库位，同事务增减）
router.post('/pda/move', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER', 'COUNTER'), idempotencyGuard, (req, res) => {
  const { skuCode, fromLocation, toLocation, qty } = req.body || {};
  const q = Number(qty || 0);
  const cleanSku = String(skuCode || '').trim().toUpperCase();
  const fromLoc = String(fromLocation || '').trim().toUpperCase();
  const toLoc = String(toLocation || '').trim().toUpperCase();
  if (!cleanSku || !fromLoc || !toLoc || q <= 0 || fromLoc === toLoc) {
    res.status(400).json({ ok: false, message: '请扫描不同的源/目的库位与有效 SKU 和件数' });
    return;
  }

  try {
    const out = runInTransaction(() => {
      validateLocationCapacity(toLoc, cleanSku, q);
      const src = db.prepare(`SELECT qty, locked_qty FROM inventory_ledger WHERE location_code = ? AND sku_code = ? AND status = 'GOOD'`).get(fromLoc, cleanSku) as any;
      if (!src || src.qty - src.locked_qty < q) throw new Error(`源库位 ${fromLoc} 可移数量不足`);

      const docNo = nextDocNo('YK');
      const now = nowIso();
      adjustLedger({ docNo, docType: 'YK', skuCode: cleanSku, locationCode: fromLoc, status: 'GOOD', qtyDelta: -q, locationFrom: fromLoc, locationTo: toLoc, statusFrom: 'GOOD', statusTo: 'GOOD', operator: req.user!.username, terminal: 'PDA', remark: 'PDA移库移出' });
      adjustLedger({ docNo, docType: 'YK', skuCode: cleanSku, locationCode: toLoc, status: 'GOOD', qtyDelta: q, locationFrom: fromLoc, locationTo: toLoc, statusFrom: 'GOOD', statusTo: 'GOOD', operator: req.user!.username, terminal: 'PDA', remark: 'PDA移库移入' });
      db.prepare(`INSERT INTO move_order (doc_no, sku_code, qty, from_location, to_location, status, operator, terminal, remark, created_at, completed_at) VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?, 'PDA', 'PDA扫码移库', ?, ?)`).run(docNo, cleanSku, q, fromLoc, toLoc, req.user!.username, now, now);

      writeAuditLog({ operator: req.user!.username, role: req.user!.role, terminal: 'PDA', module: 'PDA扫码', action: 'PDA扫码移库', docNo, afterValue: { cleanSku, fromLoc, toLoc, q } });
      return { docNo };
    });
    res.json({ ok: true, message: `PDA 移库完成（单号 ${out.docNo}）`, data: out });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 4. /api/pda/count（PDA 盲盘实盘数提交，不直接改账）
router.post('/pda/count', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'COUNTER'), idempotencyGuard, (req, res) => {
  const { docNo, locationCode, skuCode, actualQty, reason } = req.body || {};
  const diff = db
    .prepare('SELECT * FROM count_diff WHERE doc_no = ? AND location_code = ? AND sku_code = ?')
    .get(String(docNo || ''), String(locationCode || '').toUpperCase(), String(skuCode || '').toUpperCase()) as any;
  if (!diff) {
    res.status(404).json({ ok: false, message: '盘点单中未找到该库位与 SKU 的盘点明细' });
    return;
  }
  const actual = Math.max(0, Number(actualQty || 0));
  db.prepare('UPDATE count_diff SET actual_qty = ?, diff_qty = ?, reason = ? WHERE id = ?').run(
    actual,
    actual - diff.book_qty,
    String(reason || ''),
    diff.id
  );
  writeAuditLog({ operator: req.user!.username, role: req.user!.role, terminal: 'PDA', module: 'PDA盲盘', action: 'PDA盲盘录入实盘数（未改账）', docNo: String(docNo), afterValue: { locationCode, skuCode, actual } });
  res.json({ ok: true, message: `PDA 盲盘已记录实盘数 ${actual} 件（已隐藏账面数，请统一提交盘点单进入审批）` });
});

// 5. /api/pda/pick（PDA 扫码拣货确认 / 异常登记）
router.post('/pda/pick', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'PICKER'), idempotencyGuard, (req, res) => {
  const { taskNo, locationCode, skuCode, qty } = req.body || {};
  try {
    const out = runInTransaction(() => {
      const line = db
        .prepare('SELECT * FROM outbound_line WHERE task_no = ? AND location_code = ? AND sku_code = ?')
        .get(String(taskNo || ''), String(locationCode || '').toUpperCase(), String(skuCode || '').toUpperCase()) as any;
      if (!line) throw new Error('扫错库位或 SKU：该出库任务不包含此拣货明细！');

      const nextPicked = Math.min(line.qty, line.picked_qty + Math.max(1, Number(qty || line.qty)));
      db.prepare(`UPDATE outbound_line SET picked_qty = ?, ptl_status = CASE WHEN ? >= qty THEN 'CONFIRMED' ELSE ptl_status END WHERE id = ?`).run(
        nextPicked,
        nextPicked,
        line.id
      );
      if (nextPicked >= line.qty) {
        db.prepare(`UPDATE ptl_command SET status = 'CONFIRMED', confirmed_at = ? WHERE outbound_line_id = ? AND status = 'SENT'`).run(nowIso(), line.id);
      }

      const sums = db.prepare('SELECT COALESCE(SUM(qty),0) AS t, COALESCE(SUM(picked_qty),0) AS p FROM outbound_line WHERE task_no = ?').get(String(taskNo)) as { t: number; p: number };
      const nextStatus = sums.p >= sums.t ? 'PACKING' : 'PICKING';
      db.prepare(`UPDATE outbound_task SET picked_qty = ?, status = ?, operator = ? WHERE task_no = ?`).run(sums.p, nextStatus, req.user!.username, String(taskNo));

      writeAuditLog({ operator: req.user!.username, role: req.user!.role, terminal: 'PDA', module: 'PDA拣货', action: 'PDA扫码拣货确认', docNo: String(taskNo), afterValue: { locationCode, skuCode, nextPicked, nextStatus } });
      return { taskNo, nextPicked, nextStatus };
    });
    res.json({ ok: true, message: `PDA 拣货确认成功（当前任务状态：${out.nextStatus}）`, data: out });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

export default router;
