import crypto from 'crypto';
import { db, nowIso } from '../db/connection';
import { writeAuditLog } from './audit';

/**
 * 声光标签（PTL）与外设接入抽象层（文档第五章 & ADR-006/008）：
 * - 软件阶段外设默认全部停用，不阻断 Web 端拣货；
 * - 在「外设接入设置」注册、测试、绑定库位并启用 PTL_CTRL 后，
 *   出库任务自动向绑定的库位下发 LIGHT_ON 点亮指令；
 * - 若控制器停用或掉线，自动回退为 Web 端执行，并在操作日志留痕。
 */
export function getActivePtlController(): {
  device_code: string;
  device_name: string;
  protocol: string;
  status: string;
} | null {
  const ctrl = db
    .prepare(`
      SELECT device_code, device_name, protocol, status
      FROM device
      WHERE device_type = 'PTL_CTRL' AND enabled = 1 AND status = 'ONLINE'
      ORDER BY id ASC LIMIT 1
    `)
    .get() as any;
  return ctrl || null;
}

export function dispatchPtlLightsForTask(taskNo: string, operator = 'SYSTEM'): {
  mode: 'PTL' | 'WEB';
  litCount: number;
  reason?: string;
} {
  const ctrl = getActivePtlController();
  if (!ctrl) {
    db.prepare(`UPDATE outbound_task SET execution_mode = 'WEB' WHERE task_no = ?`).run(taskNo);
    return { mode: 'WEB', litCount: 0, reason: '未启用在线的声光标签控制器，自动使用 Web 拣货模式' };
  }

  const lines = db
    .prepare(`
      SELECT ol.id, ol.sku_code, ol.location_code, ol.qty, ol.picked_qty,
             dbind.tag_address AS bound_tag, l.tag_address AS loc_tag
      FROM outbound_line ol
      JOIN location l ON ol.location_code = l.location_code
      LEFT JOIN device_binding dbind ON dbind.location_code = ol.location_code AND dbind.device_code = ? AND dbind.enabled = 1
      WHERE ol.task_no = ? AND ol.picked_qty < ol.qty
    `)
    .all(ctrl.device_code, taskNo) as Array<{
    id: number;
    sku_code: string;
    location_code: string;
    qty: number;
    picked_qty: number;
    bound_tag: string | null;
    loc_tag: string | null;
  }>;

  let litCount = 0;
  for (const line of lines) {
    const tagAddress = line.bound_tag || line.loc_tag || '';
    if (!tagAddress) continue;

    // 幂等检查：是否已存在未确认的 LIGHT_ON
    const existing = db
      .prepare(`SELECT id FROM ptl_command WHERE outbound_line_id = ? AND status = 'SENT' AND cmd_type = 'LIGHT_ON'`)
      .get(line.id);
    if (existing) {
      litCount++;
      continue;
    }

    const msgId = `PTL-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    const remain = line.qty - line.picked_qty;
    const payload = {
      msgId,
      taskNo,
      type: 'LIGHT_ON',
      tagAddress,
      sku: line.sku_code,
      quantity: remain,
      sound: 'short_beep',
      timeoutSec: 120,
      callbackUrl: '/api/ptl/confirm'
    };

    db.prepare(`
      INSERT INTO ptl_command
        (msg_id, task_no, outbound_line_id, device_code, tag_address, location_code, sku_code, quantity, cmd_type, sound, status, payload, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'LIGHT_ON', 'short_beep', 'SENT', ?, ?)
    `).run(msgId, taskNo, line.id, ctrl.device_code, tagAddress, line.location_code, line.sku_code, remain, JSON.stringify(payload), nowIso());

    db.prepare(`UPDATE outbound_line SET ptl_tag_address = ?, ptl_status = 'LIT' WHERE id = ?`).run(tagAddress, line.id);
    litCount++;
  }

  if (litCount > 0) {
    db.prepare(`UPDATE outbound_task SET execution_mode = 'PTL' WHERE task_no = ?`).run(taskNo);
    writeAuditLog({
      operator,
      role: 'SYSTEM',
      terminal: 'PTL',
      module: '外设/声光标签',
      action: '下发亮灯拣货指令',
      docNo: taskNo,
      afterValue: { deviceCode: ctrl.device_code, litCount }
    });
    return { mode: 'PTL', litCount };
  }

  db.prepare(`UPDATE outbound_task SET execution_mode = 'WEB' WHERE task_no = ?`).run(taskNo);
  return { mode: 'WEB', litCount: 0, reason: '当前任务涉及库位未绑定电子标签，自动回退 Web 端拣货' };
}

/**
 * 控制器停用或模拟掉线时，所有进行中的 PTL 指令与出库任务自动回退 Web 端，确保单据流不中断
 */
export function fallbackPtlTasksToWeb(deviceCode: string, reason: string, operator: string, role: string): number {
  const activeCmds = db
    .prepare(`SELECT DISTINCT task_no FROM ptl_command WHERE device_code = ? AND status = 'SENT'`)
    .all(deviceCode) as Array<{ task_no: string }>;

  db.prepare(`UPDATE ptl_command SET status = 'FALLBACK_WEB', confirmed_at = ? WHERE device_code = ? AND status = 'SENT'`).run(
    nowIso(),
    deviceCode
  );

  for (const c of activeCmds) {
    db.prepare(`UPDATE outbound_task SET execution_mode = 'WEB' WHERE task_no = ? AND status IN ('PENDING','PICKING')`).run(c.task_no);
    db.prepare(`UPDATE outbound_line SET ptl_status = 'FALLBACK_WEB' WHERE task_no = ? AND ptl_status = 'LIT'`).run(c.task_no);
    writeAuditLog({
      operator,
      role,
      terminal: 'WEB',
      module: '外设/声光标签',
      action: '外设停用/掉线自动回退 Web 执行',
      docNo: c.task_no,
      afterValue: { deviceCode, reason }
    });
  }

  return activeCmds.length;
}
