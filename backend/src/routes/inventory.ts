import { Router } from 'express';
import { db, nowIso, runInTransaction } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { idempotencyGuard } from '../middleware/idempotency';
import { nextDocNo } from '../services/docNo';
import {
  adjustLedger,
  assertLocationActiveAndUnfrozen,
  getGlobalStockSummary,
  getLocationInfo,
  getSkuMatrix,
  getStockBoardByLocation,
  getStockBoardBySku,
  recommendPutawayLocation,
  validateLocationCapacity
} from '../services/ledger';
import { recordBillEntry } from '../services/billing';
import { writeAuditLog } from '../services/audit';

const router = Router();

/**
 * ==================== 库存看板（截图核心需求：每个 SKU 或库位的多个库存状态） ====================
 */
router.get('/inventory/board', authenticate, (req, res) => {
  const view = String(req.query.view || 'SKU').toUpperCase();
  const keyword = req.query.keyword ? String(req.query.keyword).trim() : undefined;
  const onlyNonZero = req.query.onlyNonZero === 'true';

  // 全局 6 大状态顶部汇总（严格排除盘点冻结量，与客户可售 100% 一致）
  const summary = getGlobalStockSummary();

  if (view === 'MATRIX') {
    const matrix = getSkuMatrix(req.query.seriesCode ? String(req.query.seriesCode) : undefined);
    res.json({ ok: true, data: { view: 'MATRIX', summary, matrix } });
    return;
  }

  if (view === 'LOCATION') {
    const items = getStockBoardByLocation({
      keyword,
      zoneCode: req.query.zoneCode ? String(req.query.zoneCode) : undefined,
      onlyNonZero
    });
    res.json({ ok: true, data: { view: 'LOCATION', summary, items } });
    return;
  }

  const items = getStockBoardBySku({
    keyword,
    seriesCode: req.query.seriesCode ? String(req.query.seriesCode) : undefined,
    modelCode: req.query.modelCode ? String(req.query.modelCode) : undefined,
    colorCode: req.query.colorCode ? String(req.query.colorCode) : undefined,
    status: req.query.status ? String(req.query.status) : undefined,
    onlyNonZero
  });
  res.json({ ok: true, data: { view: 'SKU', summary, items } });
});

// 台账变动流水查询（追溯每一笔单据对库存的影响）
router.get('/inventory/logs', authenticate, (req, res) => {
  const { skuCode, docNo, limit } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];
  if (skuCode) {
    conds.push('sku_code = ?');
    params.push(String(skuCode));
  }
  if (docNo) {
    conds.push('doc_no LIKE ?');
    params.push(`%${docNo}%`);
  }
  const maxRows = Math.min(300, Math.max(20, Number(limit || 100)));
  const rows = db
    .prepare(`SELECT * FROM inventory_log WHERE ${conds.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...params, maxRows);
  res.json({ ok: true, data: rows });
});

/**
 * ==================== 移库管理（YK：移库在途不允许被锁定，目的容量校验失败回滚） ====================
 */
router.get('/inventory/moves', authenticate, (_req, res) => {
  const rows = db
    .prepare(`
      SELECT m.*, s.cn_name
      FROM move_order m
      LEFT JOIN sku s ON s.sku_code = m.sku_code
      ORDER BY m.id DESC
    `)
    .all();
  res.json({ ok: true, data: rows });
});

router.post('/inventory/moves', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'COUNTER', 'RECEIVER'), idempotencyGuard, (req, res) => {
  const { skuCode, fromLocation, toLocation, qty, remark, instantConfirm } = req.body || {};
  const moveQty = Number(qty || 0);
  if (!skuCode || !fromLocation || !toLocation || moveQty <= 0) {
    res.status(400).json({ ok: false, message: '请填写完整的移库信息（SKU、源库位、目标库位、大于0的数量）' });
    return;
  }
  if (fromLocation === toLocation) {
    res.status(400).json({ ok: false, message: '源库位与目标库位不能相同' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      assertLocationActiveAndUnfrozen(fromLocation);
      assertLocationActiveAndUnfrozen(toLocation);

      const srcLoc = getLocationInfo(fromLocation);
      const dstLoc = getLocationInfo(toLocation);
      if (srcLoc.sellable_flag !== 1 || dstLoc.sellable_flag !== 1) {
        throw new Error('日常移库仅限良品存储区与拣货区之间互移（不良品转移请走不良品复检流程）');
      }

      // 校验源库位未锁定的可用良品是否足够
      const srcLedger = db
        .prepare(`
          SELECT id, qty, locked_qty
          FROM inventory_ledger
          WHERE location_code = ? AND sku_code = ? AND status = 'GOOD' AND batch_no = 'DEFAULT'
        `)
        .get(fromLocation, skuCode) as { id: number; qty: number; locked_qty: number } | undefined;

      const avail = srcLedger ? srcLedger.qty - srcLedger.locked_qty : 0;
      if (avail < moveQty) {
        throw new Error(`源库位 ${fromLocation} 的 ${skuCode} 在仓可移数量不足（可用 ${avail} 件，不含已锁待出库）`);
      }

      // 提前校验目标库位容量与混放规则（失败整单回滚）
      validateLocationCapacity(toLocation, skuCode, moveQty);

      const docNo = nextDocNo('YK');
      const now = nowIso();

      // 1. 源库位扣减良品
      adjustLedger({
        docNo,
        docType: 'YK',
        skuCode,
        locationCode: fromLocation,
        status: 'GOOD',
        qtyDelta: -moveQty,
        locationFrom: fromLocation,
        locationTo: toLocation,
        statusFrom: 'GOOD',
        statusTo: instantConfirm ? 'GOOD' : 'IN_TRANSIT',
        operator: req.user!.username,
        terminal: req.terminal || 'WEB',
        remark: `移库移出 ${fromLocation}`
      });

      if (instantConfirm) {
        // 一步确认移库（同事务一减一加）
        adjustLedger({
          docNo,
          docType: 'YK',
          skuCode,
          locationCode: toLocation,
          status: 'GOOD',
          qtyDelta: moveQty,
          locationFrom: fromLocation,
          locationTo: toLocation,
          statusFrom: 'GOOD',
          statusTo: 'GOOD',
          operator: req.user!.username,
          terminal: req.terminal || 'WEB',
          remark: `移库确认入库 ${toLocation}`
        });

        db.prepare(`
          INSERT INTO move_order (doc_no, sku_code, qty, from_location, to_location, status, operator, terminal, remark, created_at, completed_at)
          VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?)
        `).run(docNo, skuCode, moveQty, fromLocation, toLocation, req.user!.username, req.terminal || 'WEB', String(remark || ''), now, now);
      } else {
        // 两步移库：移库期间计入在途（IN_TRANSIT），禁止被订单锁定！
        adjustLedger({
          docNo,
          docType: 'YK',
          skuCode,
          locationCode: toLocation,
          status: 'IN_TRANSIT',
          qtyDelta: moveQty,
          locationFrom: fromLocation,
          locationTo: toLocation,
          statusFrom: 'GOOD',
          statusTo: 'IN_TRANSIT',
          operator: req.user!.username,
          terminal: req.terminal || 'WEB',
          remark: `移库在途（暂不可售），待目标库位扫码确认`,
          skipCapacityCheck: true
        });

        db.prepare(`
          INSERT INTO move_order (doc_no, sku_code, qty, from_location, to_location, status, operator, terminal, remark, created_at)
          VALUES (?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?, ?, ?)
        `).run(docNo, skuCode, moveQty, fromLocation, toLocation, req.user!.username, req.terminal || 'WEB', String(remark || ''), now);
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '库存移库',
        action: instantConfirm ? '一步移库完成' : '发起移库（进入移库在途）',
        docNo,
        afterValue: { skuCode, fromLocation, toLocation, qty: moveQty }
      });

      return { docNo, status: instantConfirm ? 'COMPLETED' : 'IN_PROGRESS' };
    });

    res.json({
      ok: true,
      message: result.status === 'COMPLETED' ? `移库单 ${result.docNo} 已完成` : `移库单 ${result.docNo} 已发出，库存转为在途待确认`,
      data: result
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 确认在途移库单到库位
router.post('/inventory/moves/:docNo/confirm', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'COUNTER', 'RECEIVER'), (req, res) => {
  const docNo = String(req.params.docNo);
  try {
    runInTransaction(() => {
      const m = db.prepare('SELECT * FROM move_order WHERE doc_no = ?').get(docNo) as any;
      if (!m) throw new Error('移库单不存在');
      if (m.status !== 'IN_PROGRESS') throw new Error('仅进行中的在途移库单可确认');

      // 扣减在途
      adjustLedger({
        docNo,
        docType: 'YK',
        skuCode: m.sku_code,
        locationCode: m.to_location,
        status: 'IN_TRANSIT',
        qtyDelta: -m.qty,
        statusFrom: 'IN_TRANSIT',
        statusTo: 'GOOD',
        operator: req.user!.username,
        terminal: req.terminal || 'WEB',
        remark: '移库到货消除在途',
        skipCapacityCheck: true
      });
      // 增加目标库位良品
      adjustLedger({
        docNo,
        docType: 'YK',
        skuCode: m.sku_code,
        locationCode: m.to_location,
        status: 'GOOD',
        qtyDelta: m.qty,
        locationFrom: m.from_location,
        locationTo: m.to_location,
        statusFrom: 'IN_TRANSIT',
        statusTo: 'GOOD',
        operator: req.user!.username,
        terminal: req.terminal || 'WEB',
        remark: '移库扫码确认入目标库位'
      });

      db.prepare(`UPDATE move_order SET status = 'COMPLETED', completed_at = ? WHERE doc_no = ?`).run(nowIso(), docNo);
      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '库存移库',
        action: '确认在途移库到达目标库位',
        docNo
      });
    });
    res.json({ ok: true, message: `移库单 ${docNo} 已确认完成，库存恢复可售` });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * ==================== 盲盘与盈亏调整审批（PD：冻结库位 + 盲盘隐藏账面数 + 主管审批） ====================
 */
router.get('/inventory/counts', authenticate, (_req, res) => {
  const orders = db.prepare('SELECT * FROM count_order ORDER BY id DESC').all() as any[];
  const diffs = db
    .prepare(`
      SELECT cd.*, s.cn_name
      FROM count_diff cd
      LEFT JOIN sku s ON s.sku_code = cd.sku_code
      ORDER BY cd.id ASC
    `)
    .all() as any[];

  const diffMap = new Map<string, any[]>();
  for (const d of diffs) {
    const arr = diffMap.get(d.doc_no) || [];
    arr.push(d);
    diffMap.set(d.doc_no, arr);
  }

  // 严格盲盘原则：当盘点单处于 IN_PROGRESS（盘点录入阶段）时，不向前端返回账面数 book_qty！
  const data = orders.map((o) => {
    const rows = (diffMap.get(o.doc_no) || []).map((d) => {
      if (o.status === 'IN_PROGRESS') {
        const { book_qty, diff_qty, ...blindRow } = d;
        return { ...blindRow, blind_mode: true };
      }
      return d;
    });
    return { ...o, items: rows };
  });

  res.json({ ok: true, data });
});

router.post('/inventory/counts', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'COUNTER'), (req, res) => {
  const { scope, zoneCodes, locationCodes } = req.body || {};
  if (!['FULL', 'ZONE', 'CYCLE'].includes(scope)) {
    res.status(400).json({ ok: false, message: '盘点范围仅支持 FULL（全盘）、ZONE（按库区抽盘）、CYCLE（循环盘点）' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      let targetLocs: Array<{ location_code: string; zone_code: string }> = [];
      if (scope === 'FULL') {
        targetLocs = db
          .prepare(`SELECT location_code, zone_code FROM location WHERE zone_code IN ('PICK','GOOD_STORE') AND status = 'ACTIVE' AND frozen = 0`)
          .all() as any[];
      } else if (scope === 'ZONE') {
        const zs = Array.isArray(zoneCodes) && zoneCodes.length > 0 ? zoneCodes : ['PICK'];
        const ph = zs.map(() => '?').join(',');
        targetLocs = db
          .prepare(`SELECT location_code, zone_code FROM location WHERE zone_code IN (${ph}) AND status = 'ACTIVE' AND frozen = 0`)
          .all(...zs) as any[];
      } else {
        const ls = Array.isArray(locationCodes) && locationCodes.length > 0 ? locationCodes : [];
        if (ls.length === 0) throw new Error('循环盘点请至少选择一个目标库位');
        const ph = ls.map(() => '?').join(',');
        targetLocs = db
          .prepare(`SELECT location_code, zone_code FROM location WHERE location_code IN (${ph}) AND status = 'ACTIVE' AND frozen = 0`)
          .all(...ls) as any[];
      }

      if (targetLocs.length === 0) {
        throw new Error('没有符合条件的未冻结库位可供盘点');
      }

      const locCodes = targetLocs.map((l) => l.location_code);
      const ph = locCodes.map(() => '?').join(',');
      const ledgers = db
        .prepare(`
          SELECT location_code, sku_code, status, qty, locked_qty
          FROM inventory_ledger
          WHERE location_code IN (${ph}) AND status = 'GOOD' AND qty > 0
          ORDER BY location_code ASC, sku_code ASC
        `)
        .all(...locCodes) as Array<{ location_code: string; sku_code: string; status: string; qty: number; locked_qty: number }>;

      if (ledgers.length === 0) {
        throw new Error('选定库位当前无良品库存可盘点');
      }

      const docNo = nextDocNo('PD');
      const now = nowIso();
      const distinctZones = [...new Set(targetLocs.map((l) => l.zone_code))].join(',');

      db.prepare(`
        INSERT INTO count_order (doc_no, scope, target_zones, freeze_flag, status, operator, created_at)
        VALUES (?, ?, ?, 1, 'IN_PROGRESS', ?, ?)
      `).run(docNo, scope, distinctZones, req.user!.username, now);

      // 冻结目标库位（禁止移库与拣货并发）
      const involvedLocs = [...new Set(ledgers.map((l) => l.location_code))];
      for (const lc of involvedLocs) {
        db.prepare('UPDATE location SET frozen = 1, frozen_doc_no = ? WHERE location_code = ?').run(docNo, lc);
      }

      for (const l of ledgers) {
        db.prepare(`
          INSERT INTO count_diff (doc_no, location_code, sku_code, ledger_status, book_qty, actual_qty, diff_qty, reason, approve_status)
          VALUES (?, ?, ?, ?, ?, NULL, 0, '', 'PENDING')
        `).run(docNo, l.location_code, l.sku_code, l.status, l.qty);
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '盲盘管理',
        action: '创建盲盘单并冻结目标库位',
        docNo,
        afterValue: { scope, frozenLocations: involvedLocs, itemCount: ledgers.length }
      });

      return { docNo, frozenLocations: involvedLocs, itemCount: ledgers.length };
    });

    res.json({
      ok: true,
      message: `盲盘单 ${result.docNo} 已开启，已冻结 ${result.frozenLocations.length} 个库位（录入阶段隐藏账面数）`,
      data: result
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 盲盘暂存进度（不结束盘点单、不揭晓账面数，防止漏填中途丢失）
router.post('/inventory/counts/:docNo/draft', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'COUNTER'), (req, res) => {
  const docNo = String(req.params.docNo);
  const { entries } = req.body || {};
  if (!Array.isArray(entries)) {
    res.status(400).json({ ok: false, message: '参数格式错误' });
    return;
  }

  try {
    const saved = runInTransaction(() => {
      const order = db.prepare('SELECT * FROM count_order WHERE doc_no = ?').get(docNo) as any;
      if (!order) throw new Error('盘点单不存在');
      if (order.status !== 'IN_PROGRESS') throw new Error('当前盘点单不在录入阶段，无法暂存');

      let filledCount = 0;
      for (const e of entries) {
        const diffRow = db.prepare('SELECT * FROM count_diff WHERE id = ? AND doc_no = ?').get(Number(e.id), docNo) as any;
        if (!diffRow) continue;
        const isBlank = e.actualQty === null || e.actualQty === undefined || e.actualQty === '';
        if (isBlank) {
          db.prepare('UPDATE count_diff SET actual_qty = NULL, diff_qty = 0, reason = ? WHERE id = ?').run(String(e.reason || ''), diffRow.id);
        } else {
          const actual = Math.max(0, Math.floor(Number(e.actualQty)));
          db.prepare('UPDATE count_diff SET actual_qty = ?, diff_qty = ?, reason = ? WHERE id = ?').run(
            actual,
            actual - diffRow.book_qty,
            String(e.reason || ''),
            diffRow.id
          );
          filledCount++;
        }
      }
      return filledCount;
    });
    res.json({ ok: true, message: `已暂存盲盘进度（已填 ${saved} 项，未填项保持空白）`, data: { saved } });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 盲盘录入实盘数（严格校验所有项均已显式填写，禁止把漏填空值当 0 提交产生虚假盘亏！）
router.post('/inventory/counts/:docNo/submit', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'COUNTER'), (req, res) => {
  const docNo = String(req.params.docNo);
  const { entries } = req.body || {}; // [{ id, actualQty, reason }]
  if (!Array.isArray(entries) || entries.length === 0) {
    res.status(400).json({ ok: false, message: '请录入实盘数量后再提交' });
    return;
  }

  try {
    const result = runInTransaction(() => {
      const order = db.prepare('SELECT * FROM count_order WHERE doc_no = ?').get(docNo) as any;
      if (!order) throw new Error('盘点单不存在');
      if (order.status !== 'IN_PROGRESS') throw new Error('当前盘点单不在盲盘录入阶段');

      const allDiffs = db.prepare('SELECT * FROM count_diff WHERE doc_no = ? ORDER BY id ASC').all(docNo) as any[];
      const entryMap = new Map<number, any>(entries.map((e: any) => [Number(e.id), e]));

      // 强校验：每一条盘点明细都必须有明确的数字输入（包括确实为 0 时必须显式输入 0）
      const missingItems: string[] = [];
      for (const diffRow of allDiffs) {
        const e = entryMap.get(diffRow.id);
        const val = e ? e.actualQty : diffRow.actual_qty;
        if (val === null || val === undefined || val === '' || Number.isNaN(Number(val)) || Number(val) < 0) {
          missingItems.push(`${diffRow.location_code}/${diffRow.sku_code}`);
        }
      }
      if (missingItems.length > 0) {
        throw new Error(
          `尚有 ${missingItems.length} 项未填写实盘数量（如 ${missingItems.slice(0, 3).join('、')}），请全部填写后再提交；若确认无货请明确输入 0`
        );
      }

      let hasDiff = false;
      for (const diffRow of allDiffs) {
        const e = entryMap.get(diffRow.id);
        const actual = Math.max(0, Math.floor(Number(e ? e.actualQty : diffRow.actual_qty)));
        const delta = actual - diffRow.book_qty;
        if (delta !== 0) hasDiff = true;
        db.prepare('UPDATE count_diff SET actual_qty = ?, diff_qty = ?, reason = ? WHERE id = ?').run(
          actual,
          delta,
          String(e?.reason ?? diffRow.reason ?? ''),
          diffRow.id
        );
      }

      if (!hasDiff) {
        // 账实完全一致，直接完成并解冻库位
        db.prepare(`UPDATE count_diff SET approve_status = 'APPROVED' WHERE doc_no = ?`).run(docNo);
        db.prepare(`UPDATE count_order SET status = 'COMPLETED', completed_at = ?, approve_remark = '账实一致无需盈亏调整' WHERE doc_no = ?`).run(
          nowIso(),
          docNo
        );
        db.prepare(`UPDATE location SET frozen = 0, frozen_doc_no = '' WHERE frozen_doc_no = ?`).run(docNo);
      } else {
        db.prepare(`UPDATE count_order SET status = 'PENDING_APPROVAL' WHERE doc_no = ?`).run(docNo);
      }

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '盲盘管理',
        action: hasDiff ? '提交盲盘实盘数（存在盈亏差异待主管审批）' : '提交盲盘实盘数（账实一致自动解冻）',
        docNo
      });

      return { docNo, hasDiff, status: hasDiff ? 'PENDING_APPROVAL' : 'COMPLETED' };
    });

    res.json({
      ok: true,
      message: result.hasDiff ? '盲盘已提交，发现盈亏差异，已进入主管审批阶段' : '盲盘账实 100% 一致，盘点单已完成并解除库位冻结',
      data: result
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 盘点盈亏审批（仅仓库主管 / 系统管理员）
router.post('/inventory/counts/:docNo/approve', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const docNo = String(req.params.docNo);
  const { approve, remark, reasons } = req.body || {}; // reasons: { [diffId]: reasonText }

  try {
    runInTransaction(() => {
      const order = db.prepare('SELECT * FROM count_order WHERE doc_no = ?').get(docNo) as any;
      if (!order) throw new Error('盘点单不存在');
      if (order.status !== 'PENDING_APPROVAL') throw new Error('当前盘点单不处于待审批状态');

      const diffs = db.prepare('SELECT * FROM count_diff WHERE doc_no = ?').all(docNo) as any[];

      if (!approve) {
        db.prepare(`UPDATE count_diff SET approve_status = 'REJECTED' WHERE doc_no = ?`).run(docNo);
        db.prepare(`UPDATE count_order SET status = 'REJECTED', approver = ?, approve_remark = ?, completed_at = ? WHERE doc_no = ?`).run(
          req.user!.username,
          String(remark || '驳回重盘'),
          nowIso(),
          docNo
        );
        db.prepare(`UPDATE location SET frozen = 0, frozen_doc_no = '' WHERE frozen_doc_no = ?`).run(docNo);
        writeAuditLog({
          operator: req.user!.username,
          role: req.user!.role,
          module: '盲盘管理',
          action: '驳回盘点盈亏调整并解冻库位',
          docNo,
          afterValue: { remark }
        });
        return;
      }

      // 审批通过：校验差异行原因必填，修正台账并自动写入盘亏损耗账单
      for (const d of diffs) {
        if (d.diff_qty === 0) {
          db.prepare(`UPDATE count_diff SET approve_status = 'APPROVED' WHERE id = ?`).run(d.id);
          continue;
        }
        const finalReason = (reasons && reasons[d.id]) || d.reason || String(remark || '').trim();
        if (!finalReason) {
          throw new Error(`库位 ${d.location_code} SKU ${d.sku_code} 存在差异 (${d.diff_qty})，调整原因必填`);
        }

        const skuRow = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(d.sku_code) as any;
        const unitCost = Number(skuRow?.avg_cost || 0);
        const locInfo = getLocationInfo(d.location_code);

        adjustLedger({
          docNo,
          docType: 'PD',
          skuCode: d.sku_code,
          locationCode: d.location_code,
          status: 'GOOD',
          qtyDelta: d.diff_qty,
          statusFrom: 'GOOD',
          statusTo: 'GOOD',
          operator: req.user!.username,
          remark: `盘点盈亏调整(${d.diff_qty > 0 ? '盘盈' : '盘亏'}): ${finalReason}`,
          skipFrozenCheck: true,
          skipCapacityCheck: true
        });

        // 盘亏记入损耗不良品销毁账单（表 4-5）
        if (d.diff_qty < 0) {
          recordBillEntry({
            billType: 'LOSS',
            docNo,
            docType: 'PD',
            skuCode: d.sku_code,
            qty: Math.abs(d.diff_qty),
            unitPrice: unitCost,
            costPrice: unitCost,
            subject: '盘点盘亏损耗',
            zoneCode: locInfo.zone_code,
            reason: finalReason,
            approver: req.user!.username
          });
        }

        db.prepare(`UPDATE count_diff SET reason = ?, approve_status = 'APPROVED' WHERE id = ?`).run(finalReason, d.id);
      }

      db.prepare(`UPDATE count_order SET status = 'COMPLETED', approver = ?, approve_remark = ?, completed_at = ? WHERE doc_no = ?`).run(
        req.user!.username,
        String(remark || '审批通过'),
        nowIso(),
        docNo
      );
      db.prepare(`UPDATE location SET frozen = 0, frozen_doc_no = '' WHERE frozen_doc_no = ?`).run(docNo);

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        module: '盲盘管理',
        action: '审批通过盘点盈亏调整并修正台账',
        docNo,
        afterValue: { remark, diffCount: diffs.filter((x) => x.diff_qty !== 0).length }
      });
    });

    res.json({ ok: true, message: approve ? `盘点单 ${docNo} 审批通过，台账已修正且库位已解冻` : `盘点单 ${docNo} 已驳回并解冻库位` });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

/**
 * ==================== 不良品复检与返良/报废分流（FJ，对应表 6-1 /api/reinspect/submit） ====================
 * 严格约束（ADR-009）：不良品不等于报废，禁止直改台账状态，必须先人工复检审批 -> 返良上架或生成销毁单 XH！
 */
router.get('/reinspect', authenticate, (_req, res) => {
  const orders = db
    .prepare(`
      SELECT r.*, s.cn_name, s.avg_cost
      FROM reinspect_order r
      LEFT JOIN sku s ON s.sku_code = r.sku_code
      ORDER BY r.id DESC
    `)
    .all();

  const defectiveStock = db
    .prepare(`
      SELECT il.id, il.location_code, il.sku_code, il.qty, s.cn_name, s.avg_cost
      FROM inventory_ledger il
      JOIN sku s ON s.sku_code = il.sku_code
      WHERE il.status = 'DEFECTIVE' AND il.qty > 0
      ORDER BY il.qty DESC
    `)
    .all();

  res.json({ ok: true, data: { orders, defectiveStock } });
});

// 表 6-1 契约接口：/api/reinspect/submit
router.post('/reinspect/submit', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'RECEIVER', 'COUNTER'), (req, res) => {
  const { skuCode, fromLocation, targetLocation, qty, result, reason } = req.body || {};
  const checkQty = Number(qty || 0);
  if (!skuCode || !fromLocation || checkQty <= 0 || !['RETURN_GOOD', 'SCRAP'].includes(result) || !String(reason || '').trim()) {
    res.status(400).json({ ok: false, message: '请填写完整的复检信息（SKU、来源库位、数量、判定结论 RETURN_GOOD/SCRAP、判定原因）' });
    return;
  }

  try {
    const data = runInTransaction(() => {
      const defRow = db
        .prepare(`SELECT qty FROM inventory_ledger WHERE location_code = ? AND sku_code = ? AND status = 'DEFECTIVE'`)
        .get(fromLocation, skuCode) as { qty: number } | undefined;

      // 扣除已在审批中的同库位复检数量，防止超提复检单
      const pendingSum = db
        .prepare(`SELECT COALESCE(SUM(qty), 0) AS p FROM reinspect_order WHERE from_location = ? AND sku_code = ? AND status = 'PENDING_APPROVAL'`)
        .get(fromLocation, skuCode) as { p: number };

      const availableDef = (defRow?.qty || 0) - pendingSum.p;
      if (availableDef < checkQty) {
        throw new Error(`不良品区 ${fromLocation} 的 ${skuCode} 可复检数量不足（当前待复检 ${availableDef} 件）`);
      }

      let finalTarget = String(targetLocation || '').trim().toUpperCase();
      if (result === 'RETURN_GOOD') {
        finalTarget = finalTarget || recommendPutawayLocation(skuCode, checkQty, ['PICK', 'GOOD_STORE']);
        const loc = getLocationInfo(finalTarget);
        if (loc.sellable_flag !== 1) throw new Error('返良上架目标库位必须属于良品存储区或拣货区');
      } else {
        const scrapLoc = db.prepare(`SELECT location_code FROM location WHERE zone_code = 'SCRAP' AND status = 'ACTIVE' LIMIT 1`).get() as any;
        finalTarget = finalTarget || scrapLoc?.location_code || 'X-01-01-1-01';
      }

      const docNo = nextDocNo('FJ');
      const now = nowIso();
      db.prepare(`
        INSERT INTO reinspect_order
          (doc_no, sku_code, qty, from_location, target_location, result, reason, inspector, approve_status, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'PENDING_APPROVAL', ?, ?)
      `).run(docNo, skuCode, checkQty, fromLocation, finalTarget, result, String(reason).trim(), req.user!.username, now, now);

      writeAuditLog({
        operator: req.user!.username,
        role: req.user!.role,
        terminal: req.terminal,
        module: '不良品复检',
        action: `提交不良品复检单（结论：${result === 'RETURN_GOOD' ? '可返良上架' : '判定报废'}）`,
        docNo,
        afterValue: { skuCode, qty: checkQty, result, reason }
      });

      return { docNo, targetLocation: finalTarget };
    });

    res.json({ ok: true, message: `复检单 ${data.docNo} 已提交，待仓库主管审批后分流执行`, data });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// 审批不良品复检单：通过后自动执行返良上架（不进损耗账单）或移入销毁待处理区并自动生成销毁单 XH
router.post('/reinspect/:docNo/approve', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const docNo = String(req.params.docNo);
  const { approve, remark } = req.body || {};

  try {
    const out = runInTransaction(() => {
      const order = db.prepare('SELECT * FROM reinspect_order WHERE doc_no = ?').get(docNo) as any;
      if (!order) throw new Error('复检单不存在');
      if (order.status !== 'PENDING_APPROVAL') throw new Error('该复检单已处理');

      if (!approve) {
        db.prepare(`UPDATE reinspect_order SET approve_status = 'REJECTED', approve_by = ?, approve_remark = ?, status = 'REJECTED', updated_at = ? WHERE doc_no = ?`).run(
          req.user!.username,
          String(remark || '驳回'),
          nowIso(),
          docNo
        );
        writeAuditLog({
          operator: req.user!.username,
          role: req.user!.role,
          module: '不良品复检',
          action: '驳回复检单',
          docNo
        });
        return { linkedDocNo: '' };
      }

      if (order.result === 'RETURN_GOOD') {
        // 路径 1：可返良 -> 独立单据返良上架，从不良品区移回良品区并恢复可售，不产生损耗账单！
        const flDocNo = nextDocNo('FL');
        adjustLedger({
          docNo: flDocNo,
          docType: 'FL',
          skuCode: order.sku_code,
          locationCode: order.from_location,
          status: 'DEFECTIVE',
          qtyDelta: -order.qty,
          locationFrom: order.from_location,
          locationTo: order.target_location,
          statusFrom: 'DEFECTIVE',
          statusTo: 'GOOD',
          operator: req.user!.username,
          remark: `复检单 ${docNo} 判定可返良，移出不良品区`
        });
        adjustLedger({
          docNo: flDocNo,
          docType: 'FL',
          skuCode: order.sku_code,
          locationCode: order.target_location,
          status: 'GOOD',
          qtyDelta: order.qty,
          locationFrom: order.from_location,
          locationTo: order.target_location,
          statusFrom: 'DEFECTIVE',
          statusTo: 'GOOD',
          operator: req.user!.username,
          remark: `复检单 ${docNo} 返良上架，重新计入在仓库存`
        });

        db.prepare(`
          UPDATE reinspect_order
          SET approve_status = 'APPROVED', approve_by = ?, approve_remark = ?, linked_doc_no = ?, status = 'COMPLETED', updated_at = ?
          WHERE doc_no = ?
        `).run(req.user!.username, String(remark || '审批通过，返良上架'), flDocNo, nowIso(), docNo);

        writeAuditLog({
          operator: req.user!.username,
          role: req.user!.role,
          module: '不良品复检',
          action: '审批通过并执行返良上架（不计损耗）',
          docNo,
          afterValue: { linkedDocNo: flDocNo, targetLocation: order.target_location, qty: order.qty }
        });

        return { linkedDocNo: flDocNo, path: 'RETURN_GOOD' };
      } else {
        // 路径 2：判定报废 -> 从不良品区移至销毁待处理区，并自动生成销毁单 XH（走完整销毁审批+双人复核+影像留证）
        const xhDocNo = nextDocNo('XH');
        const skuRow = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(order.sku_code) as any;
        const costPrice = Number(skuRow?.avg_cost || 0);

        adjustLedger({
          docNo,
          docType: 'FJ',
          skuCode: order.sku_code,
          locationCode: order.from_location,
          status: 'DEFECTIVE',
          qtyDelta: -order.qty,
          locationFrom: order.from_location,
          locationTo: order.target_location,
          statusFrom: 'DEFECTIVE',
          statusTo: 'SCRAP_PENDING',
          operator: req.user!.username,
          remark: `复检单 ${docNo} 判废，移出不良品区`
        });
        adjustLedger({
          docNo,
          docType: 'FJ',
          skuCode: order.sku_code,
          locationCode: order.target_location,
          status: 'SCRAP_PENDING',
          qtyDelta: order.qty,
          locationFrom: order.from_location,
          locationTo: order.target_location,
          statusFrom: 'DEFECTIVE',
          statusTo: 'SCRAP_PENDING',
          operator: req.user!.username,
          remark: `复检单 ${docNo} 判废，移入销毁待处理区`
        });

        db.prepare(`
          INSERT INTO destroy_order
            (doc_no, reinspect_doc_no, sku_code, location_code, qty, cost_price, loss_amount, reason, applicant, approve_status, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'PENDING_APPROVAL', ?)
        `).run(
          xhDocNo,
          docNo,
          order.sku_code,
          order.target_location,
          order.qty,
          costPrice,
          Number((order.qty * costPrice).toFixed(2)),
          `复检单 ${docNo} 判定报废：${order.reason}`,
          order.inspector,
          nowIso()
        );

        db.prepare(`
          UPDATE reinspect_order
          SET approve_status = 'APPROVED', approve_by = ?, approve_remark = ?, linked_doc_no = ?, status = 'COMPLETED', updated_at = ?
          WHERE doc_no = ?
        `).run(req.user!.username, String(remark || '审批判废，已生成销毁单'), xhDocNo, nowIso(), docNo);

        writeAuditLog({
          operator: req.user!.username,
          role: req.user!.role,
          module: '不良品复检',
          action: '审批通过判废并生成销毁单XH',
          docNo,
          afterValue: { linkedDocNo: xhDocNo, qty: order.qty }
        });

        return { linkedDocNo: xhDocNo, path: 'SCRAP' };
      }
    });

    res.json({
      ok: true,
      message: !approve
        ? `复检单 ${docNo} 已驳回`
        : out.path === 'RETURN_GOOD'
        ? `审批通过！已生成返良单 ${out.linkedDocNo} 并重新计入在仓库存`
        : `审批通过！已移入销毁待处理区并生成销毁单 ${out.linkedDocNo}（请至「手动下架-销毁」完成审批与双人复核留证）`,
      data: out
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

export default router;
