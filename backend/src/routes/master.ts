import { Router } from 'express';
import { db, nowIso } from '../db/connection';
import { authenticate, requireRoles } from '../middleware/auth';
import { writeAuditLog } from '../services/audit';

const router = Router();

const ASCII_CODE_REGEX = /^[A-Z0-9]+$/;

/**
 * ==================== 表 3-1 SKU 编码字典管理 ====================
 * 严禁修改表 3-1 规则：第1段 SERIES + 第2段 MODEL + 第3段 COLOR (+ 可选第4段)
 * 仅允许 ASCII 大写字母/数字，禁止自由文本与中文破折号，前缀启用后不回收、不改义。
 */
router.get('/sku-dicts', authenticate, (req, res) => {
  const { dictType } = req.query;
  const rows = dictType
    ? db.prepare('SELECT * FROM sku_dict WHERE dict_type = ? ORDER BY enabled DESC, dict_code ASC').all(String(dictType))
    : db.prepare('SELECT * FROM sku_dict ORDER BY dict_type ASC, enabled DESC, dict_code ASC').all();
  res.json({ ok: true, data: rows });
});

router.post('/sku-dicts', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const { dictType, dictCode, dictLabel, stallCode } = req.body || {};
  if (!['SERIES', 'MODEL', 'COLOR'].includes(dictType)) {
    res.status(400).json({ ok: false, message: '字典类型仅支持 SERIES（系列）、MODEL（机型）、COLOR（颜色）' });
    return;
  }
  const cleanCode = String(dictCode || '').trim().toUpperCase();
  const cleanLabel = String(dictLabel || '').trim();
  if (!cleanCode || !ASCII_CODE_REGEX.test(cleanCode)) {
    res.status(400).json({ ok: false, message: '段位编码仅允许 ASCII 大写字母或数字（如 XD / IF18 / BLUE），禁止空格与全角符号' });
    return;
  }
  if (!cleanLabel) {
    res.status(400).json({ ok: false, message: '请输入中文名称说明' });
    return;
  }

  try {
    db.prepare(`
      INSERT INTO sku_dict (dict_type, dict_code, dict_label, stall_code, enabled, locked_in_use, created_at)
      VALUES (?, ?, ?, ?, 1, 0, ?)
    `).run(dictType, cleanCode, cleanLabel, String(stallCode || '').trim(), nowIso());

    writeAuditLog({
      operator: req.user!.username,
      role: req.user!.role,
      module: '表3-1字典',
      action: `新增字典 ${dictType}:${cleanCode}`,
      afterValue: { dictType, dictCode: cleanCode, dictLabel: cleanLabel, stallCode }
    });
    res.json({ ok: true, message: '字典项已新增' });
  } catch (err: any) {
    if (String(err.message).includes('UNIQUE')) {
      res.status(409).json({ ok: false, message: `编码 ${cleanCode} 在 ${dictType} 中已全局登记，禁止复用或冲突` });
      return;
    }
    res.status(500).json({ ok: false, message: err.message });
  }
});

router.patch('/sku-dicts/:id/toggle', authenticate, requireRoles('ADMIN'), (req, res) => {
  const row = db.prepare('SELECT * FROM sku_dict WHERE id = ?').get(Number(req.params.id)) as any;
  if (!row) {
    res.status(404).json({ ok: false, message: '字典项不存在' });
    return;
  }
  const nextEnabled = row.enabled === 1 ? 0 : 1;
  db.prepare('UPDATE sku_dict SET enabled = ? WHERE id = ?').run(nextEnabled, row.id);
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '表3-1字典',
    action: nextEnabled ? '启用字典项' : '停用字典项（保留历史不回收）',
    beforeValue: { dict_code: row.dict_code, enabled: row.enabled },
    afterValue: { dict_code: row.dict_code, enabled: nextEnabled }
  });
  res.json({ ok: true, message: nextEnabled ? '已启用' : '已停用（前缀保留不回收）' });
});

/**
 * ==================== SKU 主数据与表 6-1 /api/sku/generate ====================
 */
router.get('/skus', authenticate, (req, res) => {
  const { keyword, status, seriesCode, modelCode, colorCode } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];
  if (keyword) {
    conds.push('(s.sku_code LIKE ? OR s.cn_name LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  if (status) {
    conds.push('s.status = ?');
    params.push(String(status));
  }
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
      ORDER BY s.created_at DESC, s.sku_code ASC
    `)
    .all(...params);
  res.json({ ok: true, data: rows });
});

// 表 6-1 契约接口：/api/sku/generate —— 严格按表 3-1 字典组合生成并查重（重复返回已有编码，不新建）
router.post('/sku/generate', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'SALES_CS'), (req, res) => {
  const { seriesCode, modelCode, colorCode, optionalSuffix, cnName, basePrice, avgCost, safetyStock } = req.body || {};

  const sRow = db
    .prepare(`SELECT dict_code, dict_label FROM sku_dict WHERE dict_type = 'SERIES' AND dict_code = ? AND enabled = 1`)
    .get(String(seriesCode || '').trim().toUpperCase()) as any;
  const mRow = db
    .prepare(`SELECT dict_code, dict_label FROM sku_dict WHERE dict_type = 'MODEL' AND dict_code = ? AND enabled = 1`)
    .get(String(modelCode || '').trim().toUpperCase()) as any;
  const cRow = db
    .prepare(`SELECT dict_code, dict_label FROM sku_dict WHERE dict_type = 'COLOR' AND dict_code = ? AND enabled = 1`)
    .get(String(colorCode || '').trim().toUpperCase()) as any;

  if (!sRow || !mRow || !cRow) {
    res.status(400).json({ ok: false, message: '表 3-1 强制约束：系列、机型、颜色必须全部从已启用主数据字典下拉选择，禁止自由文本录入' });
    return;
  }

  const cleanOpt = String(optionalSuffix || '').trim().toUpperCase();
  if (cleanOpt && !ASCII_CODE_REGEX.test(cleanOpt)) {
    res.status(400).json({ ok: false, message: '可选第 4 段（图案/材质/版本）仅允许 ASCII 大写字母或数字（如 M01）' });
    return;
  }

  // 严格 ASCII 连字符组合
  const skuCode = cleanOpt
    ? `${sRow.dict_code}-${mRow.dict_code}-${cRow.dict_code}-${cleanOpt}`
    : `${sRow.dict_code}-${mRow.dict_code}-${cRow.dict_code}`;

  // 生成层查重：已存在则拒绝并返回已有编码
  const existing = db.prepare('SELECT * FROM sku WHERE sku_code = ?').get(skuCode) as any;
  if (existing) {
    res.status(409).json({
      ok: false,
      message: `SKU 编码 [${skuCode}] 已存在，禁止重复新建（一物一码约束）`,
      existingSku: existing
    });
    return;
  }

  const finalName =
    String(cnName || '').trim() ||
    `${sRow.dict_label} ${mRow.dict_label} ${cRow.dict_label}${cleanOpt ? ' ' + cleanOpt : ''}`;
  const priceVal = Number(basePrice || 0);
  const costVal = Number(avgCost || 0);
  const safetyVal = Math.max(0, Number(safetyStock ?? 20));
  const now = nowIso();

  try {
    db.prepare(`
      INSERT INTO sku
        (sku_code, series_code, model_code, color_code, optional_suffix, cn_name, barcode, base_price, avg_cost, safety_stock, status, has_docs, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?, ?)
    `).run(skuCode, sRow.dict_code, mRow.dict_code, cRow.dict_code, cleanOpt, finalName, skuCode, priceVal, costVal, safetyVal, now, now);

    // 锁定字典项（启用后不回收、不改义）
    db.prepare(`UPDATE sku_dict SET locked_in_use = 1 WHERE (dict_type='SERIES' AND dict_code=?) OR (dict_type='MODEL' AND dict_code=?) OR (dict_type='COLOR' AND dict_code=?)`).run(
      sRow.dict_code,
      mRow.dict_code,
      cRow.dict_code
    );

    const created = db.prepare('SELECT * FROM sku WHERE sku_code = ?').get(skuCode);
    writeAuditLog({
      operator: req.user!.username,
      role: req.user!.role,
      module: 'SKU主数据',
      action: '按表3-1生成新SKU',
      docNo: skuCode,
      afterValue: created
    });

    res.json({ ok: true, message: `已按表 3-1 规则生成唯一 SKU：${skuCode}`, data: created });
  } catch (err: any) {
    res.status(409).json({ ok: false, message: `SKU 写入冲突：${err.message}` });
  }
});

// 更新 SKU 基础价/品名/安全库存/停用（严格禁止改码与删除有单据的 SKU）
router.put('/skus/:skuCode', authenticate, requireRoles('ADMIN', 'SUPERVISOR', 'SALES_CS'), (req, res) => {
  const skuCode = String(req.params.skuCode);
  const existing = db.prepare('SELECT * FROM sku WHERE sku_code = ?').get(skuCode) as any;
  if (!existing) {
    res.status(404).json({ ok: false, message: 'SKU 不存在' });
    return;
  }

  const { cnName, basePrice, safetyStock, status } = req.body || {};
  const nextName = cnName !== undefined ? String(cnName).trim() : existing.cn_name;
  const nextPrice = basePrice !== undefined ? Number(basePrice) : existing.base_price;
  const nextSafety = safetyStock !== undefined ? Number(safetyStock) : existing.safety_stock;
  const nextStatus = status && ['ACTIVE', 'DISABLED'].includes(status) ? status : existing.status;

  db.prepare(`
    UPDATE sku SET cn_name = ?, base_price = ?, safety_stock = ?, status = ?, updated_at = ?
    WHERE sku_code = ?
  `).run(nextName, nextPrice, nextSafety, nextStatus, nowIso(), skuCode);

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: 'SKU主数据',
    action: nextStatus !== existing.status ? (nextStatus === 'DISABLED' ? '停用SKU' : '重新启用SKU') : '更新SKU属性',
    docNo: skuCode,
    beforeValue: { cn_name: existing.cn_name, base_price: existing.base_price, safety_stock: existing.safety_stock, status: existing.status },
    afterValue: { cn_name: nextName, base_price: nextPrice, safety_stock: nextSafety, status: nextStatus }
  });

  res.json({ ok: true, message: 'SKU 信息已更新（SKU 编码已冻结不可改码）' });
});

router.delete('/skus/:skuCode', authenticate, requireRoles('ADMIN'), (req, res) => {
  const skuCode = String(req.params.skuCode);
  const existing = db.prepare('SELECT * FROM sku WHERE sku_code = ?').get(skuCode) as any;
  if (!existing) {
    res.status(404).json({ ok: false, message: 'SKU 不存在' });
    return;
  }
  if (existing.has_docs === 1) {
    res.status(400).json({ ok: false, message: `SKU [${skuCode}] 已产生业务单据或台账，按规范不允许删除，仅可停用！` });
    return;
  }
  db.prepare('DELETE FROM sku WHERE sku_code = ?').run(skuCode);
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: 'SKU主数据',
    action: '删除未产生单据的SKU',
    docNo: skuCode,
    beforeValue: existing
  });
  res.json({ ok: true, message: '已删除未使用的 SKU' });
});

// 批量更新安全库存阈值（供库存管理 -> SKU 管理界面使用，写审计日志）
router.post('/skus/batch-safety-stock', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const { skuCodes, safetyStock } = req.body || {};
  const val = Number(safetyStock);
  if (!Array.isArray(skuCodes) || skuCodes.length === 0 || Number.isNaN(val) || val < 0) {
    res.status(400).json({ ok: false, message: '请选择至少一个 SKU 并设置不小于 0 的安全库存阈值' });
    return;
  }
  const now = nowIso();
  const stmt = db.prepare('UPDATE sku SET safety_stock = ?, updated_at = ? WHERE sku_code = ?');
  let updated = 0;
  for (const code of skuCodes) {
    const r = stmt.run(Math.floor(val), now, String(code));
    updated += Number(r.changes || 0);
  }
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '库存SKU管理',
    action: `批量调整 ${updated} 个 SKU 的安全库存阈值为 ${Math.floor(val)}`,
    afterValue: { skuCodes, safetyStock: Math.floor(val) }
  });
  res.json({ ok: true, message: `已批量更新 ${updated} 个 SKU 的安全库存阈值为 ${Math.floor(val)} 件` });
});

/**
 * ==================== 库区与五段式库位管理 ====================
 */
router.get('/zones', authenticate, (_req, res) => {
  const rows = db
    .prepare(`
      SELECT z.*,
             COUNT(l.id) AS location_count
      FROM zone z
      LEFT JOIN location l ON l.zone_code = z.zone_code
      GROUP BY z.zone_code
      ORDER BY z.sort_order ASC
    `)
    .all();
  res.json({ ok: true, data: rows });
});

router.get('/locations', authenticate, (req, res) => {
  const { zoneCode, keyword } = req.query;
  const conds = ['1=1'];
  const params: any[] = [];
  if (zoneCode) {
    conds.push('l.zone_code = ?');
    params.push(String(zoneCode));
  }
  if (keyword) {
    conds.push('(l.location_code LIKE ? OR l.tag_address LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  const rows = db
    .prepare(`
      SELECT l.*, z.zone_name, z.sellable_flag,
             COALESCE(SUM(il.qty), 0) AS used_qty,
             COUNT(DISTINCT CASE WHEN il.qty > 0 THEN il.sku_code END) AS sku_count
      FROM location l
      JOIN zone z ON l.zone_code = z.zone_code
      LEFT JOIN inventory_ledger il ON il.location_code = l.location_code
      WHERE ${conds.join(' AND ')}
      GROUP BY l.location_code
      ORDER BY z.sort_order ASC, l.location_code ASC
    `)
    .all(...params);
  res.json({ ok: true, data: rows });
});

router.post('/locations', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const { locationCode, zoneCode, tagAddress, capacity, skuLimit } = req.body || {};
  const cleanCode = String(locationCode || '').trim().toUpperCase();
  if (!cleanCode || !/^[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+$/.test(cleanCode)) {
    res.status(400).json({ ok: false, message: '库位编码必须符合五段式「区-巷道-货架-层-位」，例如 A-01-03-2-05' });
    return;
  }
  const z = db.prepare('SELECT * FROM zone WHERE zone_code = ?').get(zoneCode) as any;
  if (!z) {
    res.status(400).json({ ok: false, message: '所属库区不存在' });
    return;
  }
  const finalSkuLimit = skuLimit !== undefined ? Math.max(1, Number(skuLimit)) : z.default_sku_limit;
  const finalCap = Math.max(1, Number(capacity || 300));

  try {
    db.prepare(`
      INSERT INTO location (location_code, zone_code, tag_address, capacity, sku_limit, status, frozen, created_at)
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', 0, ?)
    `).run(cleanCode, zoneCode, String(tagAddress || '').trim().toUpperCase(), finalCap, finalSkuLimit, nowIso());

    writeAuditLog({
      operator: req.user!.username,
      role: req.user!.role,
      module: '库位主数据',
      action: '新增五段式库位',
      docNo: cleanCode,
      afterValue: { locationCode: cleanCode, zoneCode, capacity: finalCap, skuLimit: finalSkuLimit }
    });
    res.json({ ok: true, message: `库位 ${cleanCode} 创建成功` });
  } catch (err: any) {
    res.status(409).json({ ok: false, message: `库位编码已存在或写入失败：${err.message}` });
  }
});

router.put('/locations/:locationCode', authenticate, requireRoles('ADMIN', 'SUPERVISOR'), (req, res) => {
  const locationCode = String(req.params.locationCode);
  const existing = db.prepare('SELECT * FROM location WHERE location_code = ?').get(locationCode) as any;
  if (!existing) {
    res.status(404).json({ ok: false, message: '库位不存在' });
    return;
  }
  const { capacity, skuLimit, tagAddress, status } = req.body || {};
  db.prepare(`
    UPDATE location
    SET capacity = ?, sku_limit = ?, tag_address = ?, status = ?
    WHERE location_code = ?
  `).run(
    capacity !== undefined ? Math.max(1, Number(capacity)) : existing.capacity,
    skuLimit !== undefined ? Math.max(1, Number(skuLimit)) : existing.sku_limit,
    tagAddress !== undefined ? String(tagAddress).trim().toUpperCase() : existing.tag_address,
    status && ['ACTIVE', 'DISABLED'].includes(status) ? status : existing.status,
    locationCode
  );
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '库位主数据',
    action: '修改库位容量/混放配置',
    docNo: locationCode,
    beforeValue: { capacity: existing.capacity, sku_limit: existing.sku_limit, status: existing.status },
    afterValue: { capacity, skuLimit, status }
  });
  res.json({ ok: true, message: '库位配置已更新' });
});

/**
 * ==================== 客户档案、多级价格体系与拼多多 SKU 映射 ====================
 */
router.get('/customers', authenticate, (_req, res) => {
  const rows = db.prepare('SELECT * FROM customer ORDER BY id ASC').all();
  res.json({ ok: true, data: rows });
});

router.post('/customers', authenticate, requireRoles('ADMIN', 'SALES_CS', 'SUPERVISOR'), (req, res) => {
  const { customerCode, customerName, contactName, phone, level } = req.body || {};
  const code = String(customerCode || '').trim().toUpperCase();
  if (!code || !customerName) {
    res.status(400).json({ ok: false, message: '请填写客户编码和客户名称' });
    return;
  }
  try {
    db.prepare(`
      INSERT INTO customer (customer_code, customer_name, contact_name, phone, level, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)
    `).run(code, String(customerName).trim(), String(contactName || ''), String(phone || ''), level || 'STANDARD', nowIso());
    writeAuditLog({
      operator: req.user!.username,
      role: req.user!.role,
      module: '客户档案',
      action: '新增客户',
      docNo: code,
      afterValue: { code, customerName, level }
    });
    res.json({ ok: true, message: '客户创建成功' });
  } catch (err: any) {
    res.status(409).json({ ok: false, message: `客户编码已存在：${err.message}` });
  }
});

router.patch('/customers/:customerCode/toggle', authenticate, requireRoles('ADMIN', 'SALES_CS'), (req, res) => {
  const existing = db.prepare('SELECT * FROM customer WHERE customer_code = ?').get(String(req.params.customerCode)) as any;
  if (!existing) {
    res.status(404).json({ ok: false, message: '客户不存在' });
    return;
  }
  const nextStatus = existing.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
  db.prepare('UPDATE customer SET status = ? WHERE customer_code = ?').run(nextStatus, existing.customer_code);
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '客户档案',
    action: nextStatus === 'ACTIVE' ? '启用客户' : '禁用客户（保留历史单据）',
    docNo: existing.customer_code
  });
  res.json({ ok: true, message: nextStatus === 'ACTIVE' ? '已启用客户' : '已禁用客户' });
});

router.get('/price-rules', authenticate, (_req, res) => {
  const rows = db
    .prepare(`
      SELECT pr.*, s.cn_name, c.customer_name
      FROM price_rule pr
      LEFT JOIN sku s ON s.sku_code = pr.sku_code
      LEFT JOIN customer c ON c.customer_code = pr.customer_code
      ORDER BY pr.id DESC
    `)
    .all();
  res.json({ ok: true, data: rows });
});

router.post('/price-rules', authenticate, requireRoles('ADMIN', 'SALES_CS', 'SUPERVISOR'), (req, res) => {
  const { ruleType, skuCode, customerLevel, customerCode, price, validFrom, validTo } = req.body || {};
  if (!['LEVEL', 'CUSTOMER'].includes(ruleType) || !skuCode || Number(price) <= 0) {
    res.status(400).json({ ok: false, message: '请填写完整的价格规则（类型、SKU、大于0的价格）' });
    return;
  }
  db.prepare(`
    INSERT INTO price_rule (rule_type, sku_code, customer_level, customer_code, price, valid_from, valid_to, status, updated_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
  `).run(
    ruleType,
    skuCode,
    ruleType === 'LEVEL' ? customerLevel || 'VIP' : '',
    ruleType === 'CUSTOMER' ? customerCode || '' : '',
    Number(price),
    validFrom || '2026-01-01',
    validTo || '2027-12-31',
    req.user!.username,
    nowIso()
  );
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '价格体系',
    action: '新增价格策略（留痕）',
    docNo: skuCode,
    afterValue: { ruleType, skuCode, customerLevel, customerCode, price, validFrom, validTo }
  });
  res.json({ ok: true, message: '价格策略已生效（不影响历史已下单快照）' });
});

router.delete('/price-rules/:id', authenticate, requireRoles('ADMIN', 'SALES_CS', 'SUPERVISOR'), (req, res) => {
  const existing = db.prepare('SELECT * FROM price_rule WHERE id = ?').get(Number(req.params.id)) as any;
  if (!existing) {
    res.status(404).json({ ok: false, message: '规则不存在' });
    return;
  }
  db.prepare('DELETE FROM price_rule WHERE id = ?').run(existing.id);
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '价格体系',
    action: '删除价格策略',
    docNo: existing.sku_code,
    beforeValue: existing
  });
  res.json({ ok: true, message: '价格规则已移除' });
});

// 拼多多 SKU 映射表管理
router.get('/pdd-mappings', authenticate, (_req, res) => {
  const rows = db
    .prepare(`
      SELECT m.*, s.cn_name, s.status AS sku_status
      FROM pdd_sku_mapping m
      LEFT JOIN sku s ON s.sku_code = m.sku_code
      ORDER BY m.updated_at DESC
    `)
    .all();
  res.json({ ok: true, data: rows });
});

router.post('/pdd-mappings', authenticate, requireRoles('ADMIN', 'SALES_CS', 'SUPERVISOR'), (req, res) => {
  const { pddKey, pddGoodsName, pddSpecText, skuCode } = req.body || {};
  const cleanKey = String(pddKey || '').trim();
  if (!cleanKey || !skuCode) {
    res.status(400).json({ ok: false, message: '请填写拼多多商家编码/规格键及目标系统 SKU' });
    return;
  }
  const skuRow = db.prepare('SELECT sku_code FROM sku WHERE sku_code = ?').get(skuCode);
  if (!skuRow) {
    res.status(400).json({ ok: false, message: `目标系统 SKU [${skuCode}] 不存在` });
    return;
  }
  db.prepare(`
    INSERT INTO pdd_sku_mapping (pdd_key, pdd_goods_name, pdd_spec_text, sku_code, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(pdd_key) DO UPDATE SET
      pdd_goods_name = excluded.pdd_goods_name,
      pdd_spec_text = excluded.pdd_spec_text,
      sku_code = excluded.sku_code,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(cleanKey, String(pddGoodsName || ''), String(pddSpecText || ''), skuCode, req.user!.username, nowIso());

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '拼多多映射',
    action: '维护拼多多SKU映射',
    docNo: skuCode,
    afterValue: { pddKey: cleanKey, skuCode }
  });
  res.json({ ok: true, message: '映射关系已保存' });
});

router.delete('/pdd-mappings/:id', authenticate, requireRoles('ADMIN', 'SALES_CS'), (req, res) => {
  db.prepare('DELETE FROM pdd_sku_mapping WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true, message: '映射已删除' });
});

export default router;
