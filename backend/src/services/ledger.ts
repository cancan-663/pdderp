import { db, nowIso, runInTransaction } from '../db/connection';

export type LedgerStatus =
  | 'GOOD'
  | 'DEFECTIVE'
  | 'RECEIVING'
  | 'RETURN_STAGING'
  | 'IN_TRANSIT'
  | 'SHIP_STAGING'
  | 'SCRAP_PENDING';

export interface LedgerAdjustInput {
  docNo: string;
  docType: string;
  skuCode: string;
  locationCode: string;
  batchNo?: string;
  status: LedgerStatus;
  qtyDelta: number; // +增加 / -减少
  lockedDelta?: number;
  locationFrom?: string;
  locationTo?: string;
  statusFrom?: string;
  statusTo?: string;
  operator: string;
  terminal?: string;
  remark?: string;
  skipCapacityCheck?: boolean;
  skipFrozenCheck?: boolean;
}

export function markSkuHasDocs(skuCode: string): void {
  db.prepare('UPDATE sku SET has_docs = 1, updated_at = ? WHERE sku_code = ? AND has_docs = 0').run(nowIso(), skuCode);
}

export function getLocationInfo(locationCode: string): {
  location_code: string;
  zone_code: string;
  zone_name: string;
  sellable_flag: number;
  tag_address: string;
  capacity: number;
  sku_limit: number;
  status: string;
  frozen: number;
  frozen_doc_no: string;
} {
  const row = db
    .prepare(`
      SELECT l.location_code, l.zone_code, z.zone_name, z.sellable_flag,
             l.tag_address, l.capacity, l.sku_limit, l.status, l.frozen, l.frozen_doc_no
      FROM location l
      JOIN zone z ON l.zone_code = z.zone_code
      WHERE l.location_code = ?
    `)
    .get(locationCode) as any;

  if (!row) {
    throw new Error(`库位不存在: ${locationCode}`);
  }
  return row;
}

export function assertLocationActiveAndUnfrozen(locationCode: string, allowFrozen = false): void {
  const loc = getLocationInfo(locationCode);
  if (loc.status !== 'ACTIVE') {
    throw new Error(`库位 ${locationCode} 已停用，无法操作`);
  }
  if (!allowFrozen && loc.frozen === 1) {
    throw new Error(`库位 ${locationCode} 正处于盘点冻结状态（盘点单 ${loc.frozen_doc_no}），禁止出入库与移库`);
  }
}

/**
 * 分区受控混放与容量校验：
 * - 拣货区默认 sku_limit = 1（一库位一 SKU，契合后续声光标签亮灯）
 * - 存储区/暂存区允许按库位配置的 sku_limit 和 capacity 受控混放
 */
export function validateLocationCapacity(locationCode: string, skuCode: string, addQty: number): void {
  if (addQty <= 0) return;
  const loc = getLocationInfo(locationCode);
  if (loc.status !== 'ACTIVE') {
    throw new Error(`目标库位 ${locationCode} 已停用`);
  }
  if (loc.frozen === 1) {
    throw new Error(`目标库位 ${locationCode} 正在盘点冻结中（${loc.frozen_doc_no}）`);
  }

  const stat = db
    .prepare(`
      SELECT COALESCE(SUM(qty), 0) AS total_qty,
             COUNT(DISTINCT CASE WHEN qty > 0 THEN sku_code END) AS sku_count,
             SUM(CASE WHEN sku_code = ? AND qty > 0 THEN 1 ELSE 0 END) AS has_this_sku
      FROM inventory_ledger
      WHERE location_code = ?
    `)
    .get(skuCode, locationCode) as { total_qty: number; sku_count: number; has_this_sku: number };

  if (stat.total_qty + addQty > loc.capacity) {
    throw new Error(
      `库位 ${locationCode} 容量不足：当前已放 ${stat.total_qty} 件，本次入 ${addQty} 件，超出上限 ${loc.capacity} 件`
    );
  }

  const alreadyHasSku = (stat.has_this_sku || 0) > 0;
  if (!alreadyHasSku && stat.sku_count + 1 > loc.sku_limit) {
    throw new Error(
      `库位 ${locationCode}（${loc.zone_name}）超出混放限制：当前已有 ${stat.sku_count} 种 SKU，最多允许 ${loc.sku_limit} 种 SKU`
    );
  }
}

/**
 * 唯一台账变动写入口：所有单据动作必须通过此函数变更库存并留痕
 */
export function adjustLedger(input: LedgerAdjustInput): { ledgerId: number; qty: number; lockedQty: number } {
  const batchNo = input.batchNo || 'DEFAULT';
  const lockedDelta = input.lockedDelta || 0;

  return runInTransaction(() => {
    if (!input.skipFrozenCheck) {
      assertLocationActiveAndUnfrozen(input.locationCode);
    }
    if (input.qtyDelta > 0 && !input.skipCapacityCheck) {
      validateLocationCapacity(input.locationCode, input.skuCode, input.qtyDelta);
    }

    const existing = db
      .prepare(`
        SELECT id, qty, locked_qty, version
        FROM inventory_ledger
        WHERE location_code = ? AND sku_code = ? AND batch_no = ? AND status = ?
      `)
      .get(input.locationCode, input.skuCode, batchNo, input.status) as
      | { id: number; qty: number; locked_qty: number; version: number }
      | undefined;

    let ledgerId: number;
    let newQty: number;
    let newLocked: number;

    if (!existing) {
      newQty = input.qtyDelta;
      newLocked = lockedDelta;
      if (newQty < 0 || newLocked < 0 || newLocked > newQty) {
        throw new Error(`库存不足：库位 ${input.locationCode} 的 ${input.skuCode} (${input.status}) 无可用库存`);
      }
      const res = db
        .prepare(`
          INSERT INTO inventory_ledger (location_code, sku_code, batch_no, status, qty, locked_qty, version, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        `)
        .run(input.locationCode, input.skuCode, batchNo, input.status, newQty, newLocked, nowIso());
      ledgerId = Number(res.lastInsertRowid);
    } else {
      newQty = existing.qty + input.qtyDelta;
      newLocked = existing.locked_qty + lockedDelta;
      if (newQty < 0) {
        throw new Error(
          `库存扣减失败：库位 ${input.locationCode} 的 ${input.skuCode} (${input.status}) 仅剩 ${existing.qty}，需要扣减 ${-input.qtyDelta}`
        );
      }
      if (newLocked < 0 || newLocked > newQty) {
        throw new Error(
          `库存锁定校验失败：库位 ${input.locationCode} 的 ${input.skuCode} 可售量 ${existing.qty - existing.locked_qty} 不足`
        );
      }
      const upd = db
        .prepare(`
          UPDATE inventory_ledger
          SET qty = ?, locked_qty = ?, version = version + 1, updated_at = ?
          WHERE id = ? AND version = ?
        `)
        .run(newQty, newLocked, nowIso(), existing.id, existing.version);
      if (upd.changes !== 1) {
        throw new Error(`并发冲突：台账行 ${existing.id} 已被其他事务更新，请重试`);
      }
      ledgerId = existing.id;
    }

    // 写入台账变动流水
    db.prepare(`
      INSERT INTO inventory_log
        (doc_no, doc_type, sku_code, location_from, location_to, qty_delta, status_from, status_to, operator, terminal, remark, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.docNo,
      input.docType,
      input.skuCode,
      input.locationFrom ?? (input.qtyDelta < 0 ? input.locationCode : ''),
      input.locationTo ?? (input.qtyDelta > 0 ? input.locationCode : ''),
      input.qtyDelta,
      input.statusFrom ?? '',
      input.statusTo ?? input.status,
      input.operator,
      input.terminal || 'WEB',
      input.remark || '',
      nowIso()
    );

    markSkuHasDocs(input.skuCode);

    return { ledgerId, qty: newQty, lockedQty: newLocked };
  });
}

/**
 * 移动加权平均法重算 SKU 最新平均成本（在本次入库上架数量增加之前调用）
 */
export function recalculateMovingAvgCost(skuCode: string, incomingQty: number, incomingUnitPrice: number): number {
  if (incomingQty <= 0 || incomingUnitPrice < 0) {
    const s = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(skuCode) as { avg_cost: number } | undefined;
    return s ? s.avg_cost : 0;
  }

  const skuRow = db.prepare('SELECT avg_cost FROM sku WHERE sku_code = ?').get(skuCode) as { avg_cost: number } | undefined;
  const oldCost = skuRow ? Number(skuRow.avg_cost || 0) : 0;

  const qtyRow = db
    .prepare(`
      SELECT COALESCE(SUM(qty), 0) AS total_good_qty
      FROM inventory_ledger
      WHERE sku_code = ? AND status IN ('GOOD', 'SHIP_STAGING', 'IN_TRANSIT')
    `)
    .get(skuCode) as { total_good_qty: number };

  const oldQty = Number(qtyRow.total_good_qty || 0);
  const newCost =
    oldQty + incomingQty > 0
      ? Number(((oldQty * oldCost + incomingQty * incomingUnitPrice) / (oldQty + incomingQty)).toFixed(4))
      : Number(incomingUnitPrice.toFixed(4));

  db.prepare('UPDATE sku SET avg_cost = ?, updated_at = ? WHERE sku_code = ?').run(newCost, nowIso(), skuCode);
  return newCost;
}

/**
 * 查询某 SKU 实时在仓库存（可售量）：
 * 严格遵循用户截图口径：仅计算可售库区(良品存储区/拣货区)中的良品，且已扣除待出库数量！
 */
export function getAvailableQty(skuCode: string): number {
  const row = db
    .prepare(`
      SELECT COALESCE(SUM(il.qty - il.locked_qty), 0) AS available_qty
      FROM inventory_ledger il
      JOIN location l ON il.location_code = l.location_code
      JOIN zone z ON l.zone_code = z.zone_code
      WHERE il.sku_code = ?
        AND il.status = 'GOOD'
        AND z.sellable_flag = 1
        AND l.status = 'ACTIVE'
        AND l.frozen = 0
    `)
    .get(skuCode) as { available_qty: number };
  return Number(row.available_qty || 0);
}

/**
 * 下单/拼多多导入时立刻从「在仓库存」扣减并转入「待出库」（不计入在仓库存）
 * 优先分配拣货区（PICK）库位，其次良品存储区（GOOD_STORE）
 */
export function lockStockForOrder(params: {
  orderNo: string;
  orderLineId: number;
  skuCode: string;
  qty: number;
  operator: string;
  terminal?: string;
}): Array<{ ledgerId: number; locationCode: string; qty: number }> {
  return runInTransaction(() => {
    const candidates = db
      .prepare(`
        SELECT il.id, il.location_code, il.qty, il.locked_qty, il.version,
               (il.qty - il.locked_qty) AS avail,
               CASE WHEN l.zone_code = 'PICK' THEN 0 ELSE 1 END AS zone_priority
        FROM inventory_ledger il
        JOIN location l ON il.location_code = l.location_code
        JOIN zone z ON l.zone_code = z.zone_code
        WHERE il.sku_code = ?
          AND il.status = 'GOOD'
          AND z.sellable_flag = 1
          AND l.status = 'ACTIVE'
          AND l.frozen = 0
          AND (il.qty - il.locked_qty) > 0
        ORDER BY zone_priority ASC, avail DESC, il.id ASC
      `)
      .all(params.skuCode) as Array<{
      id: number;
      location_code: string;
      qty: number;
      locked_qty: number;
      version: number;
      avail: number;
    }>;

    const totalAvail = candidates.reduce((sum, c) => sum + c.avail, 0);
    if (totalAvail < params.qty) {
      throw new Error(`SKU [${params.skuCode}] 在仓库存不足：当前在仓可售 ${totalAvail} 件，下单需求 ${params.qty} 件`);
    }

    let remaining = params.qty;
    const allocations: Array<{ ledgerId: number; locationCode: string; qty: number }> = [];

    for (const c of candidates) {
      if (remaining <= 0) break;
      const take = Math.min(c.avail, remaining);
      const upd = db
        .prepare(`
          UPDATE inventory_ledger
          SET locked_qty = locked_qty + ?, version = version + 1, updated_at = ?
          WHERE id = ? AND version = ? AND (qty - locked_qty) >= ?
        `)
        .run(take, nowIso(), c.id, c.version, take);
      if (upd.changes !== 1) {
        throw new Error(`SKU [${params.skuCode}] 并发锁定冲突，请重试`);
      }

      db.prepare(`
        INSERT INTO order_stock_allocation
          (order_no, order_line_id, ledger_id, location_code, sku_code, qty, released, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?)
      `).run(params.orderNo, params.orderLineId, c.id, c.location_code, params.skuCode, take, nowIso());

      // 记录状态变更日志：在仓良品 -> 待出库（实物尚未离仓，qty_delta = 0，避免重复扣减实物总量）
      db.prepare(`
        INSERT INTO inventory_log
          (doc_no, doc_type, sku_code, location_from, location_to, qty_delta, status_from, status_to, operator, terminal, remark, created_at)
        VALUES (?, 'ORDER_LOCK', ?, ?, ?, 0, 'GOOD', 'PENDING_OUTBOUND', ?, ?, ?, ?)
      `).run(
        params.orderNo,
        params.skuCode,
        c.location_code,
        c.location_code,
        params.operator,
        params.terminal || 'WEB',
        `下单转待出库 ${take} 件（不计入在仓库存）`,
        nowIso()
      );

      markSkuHasDocs(params.skuCode);
      allocations.push({ ledgerId: c.id, locationCode: c.location_code, qty: take });
      remaining -= take;
    }

    return allocations;
  });
}

/**
 * 取消订单时，将「待出库」原路退回「在仓库存」
 */
export function releaseOrderStock(orderNo: string, operator: string, terminal = 'WEB'): number {
  return runInTransaction(() => {
    const allocs = db
      .prepare('SELECT id, ledger_id, location_code, sku_code, qty FROM order_stock_allocation WHERE order_no = ? AND released = 0')
      .all(orderNo) as Array<{ id: number; ledger_id: number; location_code: string; sku_code: string; qty: number }>;

    let totalReleased = 0;
    for (const a of allocs) {
      db.prepare(`
        UPDATE inventory_ledger
        SET locked_qty = CASE WHEN locked_qty >= ? THEN locked_qty - ? ELSE 0 END,
            version = version + 1,
            updated_at = ?
        WHERE id = ?
      `).run(a.qty, a.qty, nowIso(), a.ledger_id);

      db.prepare('UPDATE order_stock_allocation SET released = 1 WHERE id = ?').run(a.id);

      db.prepare(`
        INSERT INTO inventory_log
          (doc_no, doc_type, sku_code, location_from, location_to, qty_delta, status_from, status_to, operator, terminal, remark, created_at)
        VALUES (?, 'ORDER_RELEASE', ?, ?, ?, 0, 'PENDING_OUTBOUND', 'GOOD', ?, ?, ?, ?)
      `).run(
        orderNo,
        a.sku_code,
        a.location_code,
        a.location_code,
        operator,
        terminal,
        `订单取消，释放待出库 ${a.qty} 件回在仓库存`,
        nowIso()
      );
      totalReleased += a.qty;
    }
    return totalReleased;
  });
}

/**
 * 推荐上架库位（按同 SKU 已有库位 > 拣货区空库位 > 良品存储区可用库位）
 */
export function recommendPutawayLocation(skuCode: string, qty: number, preferredZones: string[] = ['PICK', 'GOOD_STORE']): string {
  const placeholders = preferredZones.map(() => '?').join(',');
  const locations = db
    .prepare(`
      SELECT l.location_code, l.zone_code, l.capacity, l.sku_limit,
             COALESCE(SUM(il.qty), 0) AS used_qty,
             COUNT(DISTINCT CASE WHEN il.qty > 0 THEN il.sku_code END) AS sku_count,
             SUM(CASE WHEN il.sku_code = ? AND il.qty > 0 THEN 1 ELSE 0 END) AS has_sku
      FROM location l
      LEFT JOIN inventory_ledger il ON il.location_code = l.location_code
      WHERE l.zone_code IN (${placeholders})
        AND l.status = 'ACTIVE'
        AND l.frozen = 0
      GROUP BY l.location_code
      ORDER BY has_sku DESC,
               CASE WHEN l.zone_code = 'PICK' THEN 0 ELSE 1 END ASC,
               used_qty ASC,
               l.location_code ASC
    `)
    .all(skuCode, ...preferredZones) as Array<{
    location_code: string;
    zone_code: string;
    capacity: number;
    sku_limit: number;
    used_qty: number;
    sku_count: number;
    has_sku: number;
  }>;

  for (const loc of locations) {
    if (loc.used_qty + qty > loc.capacity) continue;
    if (loc.has_sku === 0 && loc.sku_count + 1 > loc.sku_limit) continue;
    return loc.location_code;
  }

  return locations[0]?.location_code || '';
}

/**
 * 全仓 6 状态库存汇总（唯一统一口径，与客户下单端 getAvailableQty 100% 一致）：
 * 1. in_warehouse_qty（可售/在仓库存）：仅可售库区良品、未冻结且启用库位，扣除待出库
 * 2. pending_outbound_qty（待出库）：订单锁定 + 发货暂存，不计入可售
 * 3. frozen_qty（盘点冻结/停用隔离）：可售库区良品但所在库位被盘点冻结或停用（不计入可售！）
 * 4. in_transit_staging_qty（暂存/在途）：收货暂存 + 退货暂存 + 移库在途
 * 5. defective_qty（不良品）：待复检
 * 6. scrap_pending_qty（待销毁）：复检判废待物理销毁
 */
export function getGlobalStockSummary() {
  const row = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND l.frozen = 0 AND l.status = 'ACTIVE' THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS in_warehouse_qty,
        COALESCE(SUM(CASE WHEN il.status = 'GOOD' THEN il.locked_qty WHEN il.status = 'SHIP_STAGING' THEN il.qty ELSE 0 END), 0) AS pending_outbound_qty,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND (l.frozen = 1 OR l.status != 'ACTIVE') THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS frozen_qty,
        COALESCE(SUM(CASE WHEN il.status IN ('RECEIVING','RETURN_STAGING','IN_TRANSIT') THEN il.qty ELSE 0 END), 0) AS in_transit_staging_qty,
        COALESCE(SUM(CASE WHEN il.status = 'DEFECTIVE' THEN il.qty ELSE 0 END), 0) AS defective_qty,
        COALESCE(SUM(CASE WHEN il.status = 'SCRAP_PENDING' THEN il.qty ELSE 0 END), 0) AS scrap_pending_qty,
        COALESCE(SUM(il.qty), 0) AS total_physical_qty,
        COALESCE(ROUND(SUM(il.qty * s.avg_cost), 2), 0) AS total_capital_cost
      FROM inventory_ledger il
      JOIN location l ON il.location_code = l.location_code
      JOIN zone z ON l.zone_code = z.zone_code
      JOIN sku s ON il.sku_code = s.sku_code
      WHERE il.qty > 0
    `)
    .get() as any;

  return row;
}

/**
 * 手机型号 × 颜色库存矩阵（支持按系列筛选，可售数口径与客户下单端 100% 一致）
 */
export function getSkuMatrix(seriesCode?: string) {
  const models = db
    .prepare(`SELECT dict_code, dict_label FROM sku_dict WHERE dict_type = 'MODEL' AND enabled = 1 ORDER BY id ASC`)
    .all() as Array<{ dict_code: string; dict_label: string }>;
  const colors = db
    .prepare(`SELECT dict_code, dict_label FROM sku_dict WHERE dict_type = 'COLOR' AND enabled = 1 ORDER BY id ASC`)
    .all() as Array<{ dict_code: string; dict_label: string }>;

  const board = getStockBoardBySku({ seriesCode: seriesCode || undefined, status: 'ACTIVE' });

  const cellMap = new Map<string, any>();
  for (const item of board) {
    const key = `${item.model_code}__${item.color_code}`;
    const existing = cellMap.get(key);
    if (!existing) {
      cellMap.set(key, {
        model_code: item.model_code,
        color_code: item.color_code,
        in_warehouse_qty: item.in_warehouse_qty,
        pending_outbound_qty: item.pending_outbound_qty,
        frozen_qty: item.frozen_qty,
        safety_stock: item.safety_stock,
        skus: [
          {
            sku_code: item.sku_code,
            cn_name: item.cn_name,
            series_code: item.series_code,
            in_warehouse_qty: item.in_warehouse_qty,
            pending_outbound_qty: item.pending_outbound_qty,
            frozen_qty: item.frozen_qty,
            safety_stock: item.safety_stock
          }
        ]
      });
    } else {
      existing.in_warehouse_qty += item.in_warehouse_qty;
      existing.pending_outbound_qty += item.pending_outbound_qty;
      existing.frozen_qty += item.frozen_qty;
      existing.safety_stock += item.safety_stock;
      existing.skus.push({
        sku_code: item.sku_code,
        cn_name: item.cn_name,
        series_code: item.series_code,
        in_warehouse_qty: item.in_warehouse_qty,
        pending_outbound_qty: item.pending_outbound_qty,
        frozen_qty: item.frozen_qty,
        safety_stock: item.safety_stock
      });
    }
  }

  const rows = models.map((m) => {
    const cells: Record<string, any> = {};
    for (const c of colors) {
      const cell = cellMap.get(`${m.dict_code}__${c.dict_code}`) || null;
      if (cell) {
        const level =
          cell.in_warehouse_qty === 0
            ? 'EMPTY'
            : cell.in_warehouse_qty < cell.safety_stock
            ? 'LOW'
            : 'HEALTHY';
        cells[c.dict_code] = { ...cell, level };
      } else {
        cells[c.dict_code] = null;
      }
    }
    return {
      model_code: m.dict_code,
      model_label: m.dict_label,
      cells
    };
  });

  return { colors, rows };
}

/**
 * 库存看板（修复盘点冻结口径：独立拆出 frozen_qty，确保 in_warehouse_qty 与客户可售 100% 一致）
 */
export function getStockBoardBySku(filters: {
  keyword?: string;
  seriesCode?: string;
  modelCode?: string;
  colorCode?: string;
  status?: string;
  onlyNonZero?: boolean;
}) {
  const conds: string[] = ['1=1'];
  const params: any[] = [];
  if (filters.keyword) {
    conds.push('(s.sku_code LIKE ? OR s.cn_name LIKE ?)');
    params.push(`%${filters.keyword}%`, `%${filters.keyword}%`);
  }
  if (filters.seriesCode) {
    conds.push('s.series_code = ?');
    params.push(filters.seriesCode);
  }
  if (filters.modelCode) {
    conds.push('s.model_code = ?');
    params.push(filters.modelCode);
  }
  if (filters.colorCode) {
    conds.push('s.color_code = ?');
    params.push(filters.colorCode);
  }
  if (filters.status) {
    conds.push('s.status = ?');
    params.push(filters.status);
  }

  const rows = db
    .prepare(`
      SELECT
        s.sku_code,
        s.cn_name,
        s.series_code,
        s.model_code,
        s.color_code,
        s.optional_suffix,
        s.base_price,
        s.avg_cost,
        s.safety_stock,
        s.status AS sku_status,
        s.has_docs,
        s.created_at,
        s.updated_at,
        d1.dict_label AS series_label,
        d2.dict_label AS model_label,
        d3.dict_label AS color_label,
        (SELECT COUNT(*) FROM pdd_sku_mapping pm WHERE pm.sku_code = s.sku_code) AS pdd_mapping_count,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND l.frozen = 0 AND l.status = 'ACTIVE' THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS in_warehouse_qty,
        COALESCE(SUM(CASE WHEN il.status = 'GOOD' THEN il.locked_qty WHEN il.status = 'SHIP_STAGING' THEN il.qty ELSE 0 END), 0) AS pending_outbound_qty,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND (l.frozen = 1 OR l.status != 'ACTIVE') THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS frozen_qty,
        COALESCE(SUM(CASE WHEN il.status IN ('RECEIVING','RETURN_STAGING','IN_TRANSIT') THEN il.qty ELSE 0 END), 0) AS in_transit_staging_qty,
        COALESCE(SUM(CASE WHEN il.status = 'RECEIVING' THEN il.qty ELSE 0 END), 0) AS receiving_qty,
        COALESCE(SUM(CASE WHEN il.status = 'RETURN_STAGING' THEN il.qty ELSE 0 END), 0) AS return_staging_qty,
        COALESCE(SUM(CASE WHEN il.status = 'IN_TRANSIT' THEN il.qty ELSE 0 END), 0) AS in_transit_qty,
        COALESCE(SUM(CASE WHEN il.status = 'DEFECTIVE' THEN il.qty ELSE 0 END), 0) AS defective_qty,
        COALESCE(SUM(CASE WHEN il.status = 'SCRAP_PENDING' THEN il.qty ELSE 0 END), 0) AS scrap_pending_qty,
        COALESCE(SUM(il.qty), 0) AS total_physical_qty,
        COUNT(DISTINCT CASE WHEN il.qty > 0 THEN il.location_code END) AS location_count
      FROM sku s
      LEFT JOIN sku_dict d1 ON d1.dict_type = 'SERIES' AND d1.dict_code = s.series_code
      LEFT JOIN sku_dict d2 ON d2.dict_type = 'MODEL' AND d2.dict_code = s.model_code
      LEFT JOIN sku_dict d3 ON d3.dict_type = 'COLOR' AND d3.dict_code = s.color_code
      LEFT JOIN inventory_ledger il ON il.sku_code = s.sku_code AND il.qty > 0
      LEFT JOIN location l ON il.location_code = l.location_code
      LEFT JOIN zone z ON l.zone_code = z.zone_code
      WHERE ${conds.join(' AND ')}
      GROUP BY s.sku_code
      ORDER BY in_warehouse_qty DESC, pending_outbound_qty DESC, s.sku_code ASC
    `)
    .all(...params) as any[];

  // 附带每个 SKU 在各个库位的多状态分布明细（含盘点冻结量与冻结单号）
  const details = db
    .prepare(`
      SELECT
        il.sku_code,
        il.location_code,
        l.zone_code,
        z.zone_name,
        z.sellable_flag,
        l.frozen,
        l.frozen_doc_no,
        l.tag_address,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND l.frozen = 0 AND l.status = 'ACTIVE' THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS in_warehouse_qty,
        COALESCE(SUM(CASE WHEN il.status = 'GOOD' THEN il.locked_qty WHEN il.status = 'SHIP_STAGING' THEN il.qty ELSE 0 END), 0) AS pending_outbound_qty,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND (l.frozen = 1 OR l.status != 'ACTIVE') THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS frozen_qty,
        COALESCE(SUM(CASE WHEN il.status IN ('RECEIVING','RETURN_STAGING','IN_TRANSIT') THEN il.qty ELSE 0 END), 0) AS in_transit_staging_qty,
        COALESCE(SUM(CASE WHEN il.status = 'DEFECTIVE' THEN il.qty ELSE 0 END), 0) AS defective_qty,
        COALESCE(SUM(CASE WHEN il.status = 'SCRAP_PENDING' THEN il.qty ELSE 0 END), 0) AS scrap_pending_qty,
        COALESCE(SUM(il.qty), 0) AS total_physical_qty
      FROM inventory_ledger il
      JOIN location l ON il.location_code = l.location_code
      JOIN zone z ON l.zone_code = z.zone_code
      WHERE il.qty > 0
      GROUP BY il.sku_code, il.location_code
      ORDER BY il.location_code ASC
    `)
    .all() as any[];

  const detailMap = new Map<string, any[]>();
  for (const d of details) {
    const arr = detailMap.get(d.sku_code) || [];
    arr.push(d);
    detailMap.set(d.sku_code, arr);
  }

  let result = rows.map((r) => ({
    ...r,
    low_stock: r.in_warehouse_qty < r.safety_stock && r.sku_status === 'ACTIVE',
    locations: detailMap.get(r.sku_code) || []
  }));

  if (filters.onlyNonZero) {
    result = result.filter((r) => r.total_physical_qty > 0);
  }

  return result;
}

export function getStockBoardByLocation(filters: {
  keyword?: string;
  zoneCode?: string;
  onlyNonZero?: boolean;
}) {
  const conds: string[] = ['1=1'];
  const params: any[] = [];
  if (filters.keyword) {
    conds.push('(l.location_code LIKE ? OR l.tag_address LIKE ?)');
    params.push(`%${filters.keyword}%`, `%${filters.keyword}%`);
  }
  if (filters.zoneCode) {
    conds.push('l.zone_code = ?');
    params.push(filters.zoneCode);
  }

  const rows = db
    .prepare(`
      SELECT
        l.location_code,
        l.zone_code,
        z.zone_name,
        z.sellable_flag,
        l.tag_address,
        l.capacity,
        l.sku_limit,
        l.status AS location_status,
        l.frozen,
        l.frozen_doc_no,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND l.frozen = 0 AND l.status = 'ACTIVE' THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS in_warehouse_qty,
        COALESCE(SUM(CASE WHEN il.status = 'GOOD' THEN il.locked_qty WHEN il.status = 'SHIP_STAGING' THEN il.qty ELSE 0 END), 0) AS pending_outbound_qty,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND (l.frozen = 1 OR l.status != 'ACTIVE') THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS frozen_qty,
        COALESCE(SUM(CASE WHEN il.status IN ('RECEIVING','RETURN_STAGING','IN_TRANSIT') THEN il.qty ELSE 0 END), 0) AS in_transit_staging_qty,
        COALESCE(SUM(CASE WHEN il.status = 'DEFECTIVE' THEN il.qty ELSE 0 END), 0) AS defective_qty,
        COALESCE(SUM(CASE WHEN il.status = 'SCRAP_PENDING' THEN il.qty ELSE 0 END), 0) AS scrap_pending_qty,
        COALESCE(SUM(il.qty), 0) AS total_physical_qty,
        COUNT(DISTINCT CASE WHEN il.qty > 0 THEN il.sku_code END) AS sku_count
      FROM location l
      JOIN zone z ON l.zone_code = z.zone_code
      LEFT JOIN inventory_ledger il ON il.location_code = l.location_code AND il.qty > 0
      WHERE ${conds.join(' AND ')}
      GROUP BY l.location_code
      ORDER BY z.sort_order ASC, l.location_code ASC
    `)
    .all(...params) as any[];

  const details = db
    .prepare(`
      SELECT
        il.location_code,
        il.sku_code,
        s.cn_name,
        s.series_code,
        s.model_code,
        s.color_code,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND l.frozen = 0 AND l.status = 'ACTIVE' THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS in_warehouse_qty,
        COALESCE(SUM(CASE WHEN il.status = 'GOOD' THEN il.locked_qty WHEN il.status = 'SHIP_STAGING' THEN il.qty ELSE 0 END), 0) AS pending_outbound_qty,
        COALESCE(SUM(CASE WHEN z.sellable_flag = 1 AND il.status = 'GOOD' AND (l.frozen = 1 OR l.status != 'ACTIVE') THEN (il.qty - il.locked_qty) ELSE 0 END), 0) AS frozen_qty,
        COALESCE(SUM(CASE WHEN il.status IN ('RECEIVING','RETURN_STAGING','IN_TRANSIT') THEN il.qty ELSE 0 END), 0) AS in_transit_staging_qty,
        COALESCE(SUM(CASE WHEN il.status = 'DEFECTIVE' THEN il.qty ELSE 0 END), 0) AS defective_qty,
        COALESCE(SUM(CASE WHEN il.status = 'SCRAP_PENDING' THEN il.qty ELSE 0 END), 0) AS scrap_pending_qty,
        COALESCE(SUM(il.qty), 0) AS total_physical_qty
      FROM inventory_ledger il
      JOIN location l ON il.location_code = l.location_code
      JOIN zone z ON l.zone_code = z.zone_code
      JOIN sku s ON il.sku_code = s.sku_code
      WHERE il.qty > 0
      GROUP BY il.location_code, il.sku_code
      ORDER BY il.sku_code ASC
    `)
    .all() as any[];

  const detailMap = new Map<string, any[]>();
  for (const d of details) {
    const arr = detailMap.get(d.location_code) || [];
    arr.push(d);
    detailMap.set(d.location_code, arr);
  }

  let result = rows.map((r) => ({
    ...r,
    usage_rate: r.capacity > 0 ? Math.min(100, Math.round((r.total_physical_qty / r.capacity) * 100)) : 0,
    skus: detailMap.get(r.location_code) || []
  }));

  if (filters.onlyNonZero) {
    result = result.filter((r) => r.total_physical_qty > 0);
  }

  return result;
}
