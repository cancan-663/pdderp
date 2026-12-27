import bcrypt from 'bcryptjs';
import { db, nowIso, runInTransaction } from './connection';
import { adjustLedger, lockStockForOrder, recalculateMovingAvgCost } from '../services/ledger';
import { recordBillEntry, runThreeWayReconcile } from '../services/billing';
import { nextDocNo } from '../services/docNo';
import { writeAuditLog } from '../services/audit';

function seedBaseZonesAndUsers(): void {
  const now = nowIso();
  const pwdHash = bcrypt.hashSync('123456', 8);

  // 系统全局设置
  const settings: Array<[string, string, string]> = [
    ['demo_role_switcher_enabled', 'true', '顶部是否显示多角色快捷切换栏（正式上线可关闭）'],
    ['costing_method', 'MOVING_AVG', '财务成本计价法（已冻结：移动加权平均法）'],
    ['stock_cache_seconds', '5', '下单端实时可售库存刷新间隔（秒）'],
    ['pdd_auto_confirm_default', 'true', '拼多多导入订单默认是否一键自动确认推单']
  ];
  for (const [k, v, desc] of settings) {
    db.prepare(`INSERT OR IGNORE INTO system_settings (setting_key, setting_value, description, updated_at) VALUES (?, ?, ?, ?)`).run(
      k,
      v,
      desc,
      now
    );
  }

  // 7 大标准库区（严格对齐表 3-2）
  const zones: Array<[string, string, number, number, string, number]> = [
    ['RECEIVING', '收货暂存区', 0, 50, '到货待质检、待上架', 1],
    ['PICK', '拣货区（亮灯区）', 1, 1, '声光标签覆盖的高频拣货库位（默认一库位一 SKU）', 2],
    ['GOOD_STORE', '良品存储区', 1, 8, '常规存储与补货（支持按上限受控混放）', 3],
    ['RETURN_STAGING', '退货暂存区', 0, 30, '逆向退货质检分级', 4],
    ['DEFECTIVE', '不良品区', 0, 30, '质检判定/退货产生的不良品，待人工复检判定返良或报废', 5],
    ['SHIP_STAGING', '发货暂存区', 0, 50, '复核打包后待交接', 6],
    ['SCRAP', '销毁待处理区', 0, 30, '复检判定报废并已审批、待物理销毁', 7]
  ];
  for (const z of zones) {
    db.prepare(`
      INSERT OR IGNORE INTO zone (zone_code, zone_name, sellable_flag, default_sku_limit, purpose, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(...z);
  }

  // 7 类内部角色 + 2 个独立客户账号
  const users: Array<[string, string, string, string | null]> = [
    ['admin', '张总（系统管理员）', 'ADMIN', null],
    ['supervisor', '李主管（仓库主管）', 'SUPERVISOR', null],
    ['receiver', '王小二（收货/上架员）', 'RECEIVER', null],
    ['picker', '陈快手（拣货员）', 'PICKER', null],
    ['counter', '赵细心（盘点员）', 'COUNTER', null],
    ['sales', '林客服（客服/订单）', 'SALES_CS', null],
    ['finance', '周会计（财务）', 'FINANCE', null],
    ['cust_sz01', '华强北星辰数码（VIP客户）', 'CUSTOMER', 'C0001'],
    ['cust_pdd01', '拼多多官方旗舰店（批发客户）', 'CUSTOMER', 'C0002']
  ];
  for (const [username, displayName, role, customerCode] of users) {
    db.prepare(`
      INSERT OR IGNORE INTO users (username, password_hash, display_name, role, customer_code, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run(username, pwdHash, displayName, role, customerCode, now);
  }
}

/**
 * 重置为空仓（保留 7 大库区与系统账号，清空所有业务单据/台账/字典/SKU）
 */
export function resetToEmptyWarehouse(operator = 'admin'): void {
  runInTransaction(() => {
    const tablesToClear = [
      'reconcile_diff',
      'reconcile_run',
      'operation_log',
      'idempotency_key',
      'mq_event',
      'ptl_command',
      'device_binding',
      'device',
      'bill_entry',
      'destroy_order',
      'outbound_line',
      'outbound_task',
      'order_stock_allocation',
      'sales_order_line',
      'sales_order',
      'pdd_sku_mapping',
      'price_rule',
      'customer',
      'reinspect_order',
      'count_diff',
      'count_order',
      'move_order',
      'qc_order',
      'inbound_line',
      'inbound_order',
      'inventory_log',
      'inventory_ledger',
      'location',
      'sku',
      'sku_dict',
      'doc_seq'
    ];
    for (const t of tablesToClear) {
      db.exec(`DELETE FROM ${t};`);
    }
    seedBaseZonesAndUsers();

    // 保留每个暂存/不良/销毁区 1 个默认库位，确保开箱即可建单
    const now = nowIso();
    const minLocations: Array<[string, string, string, number, number]> = [
      ['R-01-01-1-01', 'RECEIVING', '', 5000, 50],
      ['A-01-01-1-01', 'PICK', 'PTL-A01-01', 300, 1],
      ['B-01-01-1-01', 'GOOD_STORE', '', 1000, 8],
      ['T-01-01-1-01', 'RETURN_STAGING', '', 2000, 30],
      ['D-01-01-1-01', 'DEFECTIVE', '', 2000, 30],
      ['S-01-01-1-01', 'SHIP_STAGING', '', 5000, 50],
      ['X-01-01-1-01', 'SCRAP', '', 2000, 30]
    ];
    for (const loc of minLocations) {
      db.prepare(`
        INSERT OR IGNORE INTO location (location_code, zone_code, tag_address, capacity, sku_limit, status, frozen, created_at)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', 0, ?)
      `).run(...loc, now);
    }

    // 保留一个默认拼多多导入客户档案，避免空仓状态下无法导入拼多多订单
    db.prepare(`
      INSERT OR IGNORE INTO customer (customer_code, customer_name, contact_name, phone, level, status, created_at)
      VALUES ('PDD_SHOP', '拼多多店铺散客汇总', '拼多多运营', '13800000000', 'STANDARD', 'ACTIVE', ?)
    `).run(now);

    writeAuditLog({
      operator,
      role: 'ADMIN',
      module: '系统管理',
      action: '一键清空业务数据并重置为空仓'
    });
  });
}

/**
 * 初始化全场景手机壳演示数据（严格遵守表 3-1 编码规范，且所有库存均由正规单据写入，保证三方对账 100% 通过）
 */
export function seedDemoData(forceReset = false): void {
  const existingUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  const existingSku = db.prepare('SELECT COUNT(*) AS cnt FROM sku').get() as { cnt: number };

  if (!forceReset && existingUsers.cnt > 0 && existingSku.cnt > 0) {
    return;
  }

  runInTransaction(() => {
    if (forceReset) {
      resetToEmptyWarehouse('SYSTEM');
    } else {
      seedBaseZonesAndUsers();
    }

    const now = nowIso();

    // 1. 表 3-1 SKU 三段式编码字典（严格冻结：SERIES + MODEL + COLOR）
    const dicts: Array<[string, string, string, string]> = [
      // 第 1 段：档口/系列产品名
      ['SERIES', 'XD', '星盾磁吸壳', 'D01-华强北档口'],
      ['SERIES', 'BJ', '冰甲防摔壳', 'D01-华强北档口'],
      ['SERIES', 'QY', '轻羽磨砂壳', 'D02-赛格档口'],
      ['SERIES', 'LS', '流沙亮片壳', 'D02-赛格档口'],
      // 第 2 段：手机型号
      ['MODEL', 'IF18', '苹果18', ''],
      ['MODEL', 'IF17P', '苹果17 Pro', ''],
      ['MODEL', 'IF16PM', '苹果16 Pro Max', ''],
      ['MODEL', 'HW70', '华为Mate 70', ''],
      ['MODEL', 'XM15', '小米15', ''],
      // 第 3 段：颜色
      ['COLOR', 'BLUE', '蓝色', ''],
      ['COLOR', 'BLK', '曜石黑', ''],
      ['COLOR', 'CLR', '高清透', ''],
      ['COLOR', 'PNK', '樱花粉', ''],
      ['COLOR', 'GRN', '远峰绿', '']
    ];
    for (const [type, code, label, stall] of dicts) {
      db.prepare(`
        INSERT OR IGNORE INTO sku_dict (dict_type, dict_code, dict_label, stall_code, enabled, locked_in_use, created_at)
        VALUES (?, ?, ?, ?, 1, 1, ?)
      `).run(type, code, label, stall, now);
    }

    // 2. 生成符合表 3-1 规范的 SKU（严格 ASCII 连字符，含三段式及 1 个可选第 4 段示例）
    const skus: Array<[string, string, string, string, string, string, number, number, number]> = [
      ['XD-IF18-BLUE', 'XD', 'IF18', 'BLUE', '', '星盾磁吸壳 苹果18 蓝色', 16.5, 6.2, 40],
      ['XD-IF18-BLK', 'XD', 'IF18', 'BLK', '', '星盾磁吸壳 苹果18 曜石黑', 16.5, 6.2, 40],
      ['XD-IF17P-CLR', 'XD', 'IF17P', 'CLR', '', '星盾磁吸壳 苹果17 Pro 高清透', 15.0, 5.5, 30],
      ['BJ-IF16PM-BLK', 'BJ', 'IF16PM', 'BLK', '', '冰甲防摔壳 苹果16 Pro Max 曜石黑', 14.0, 5.0, 35],
      ['BJ-HW70-GRN', 'BJ', 'HW70', 'GRN', '', '冰甲防摔壳 华为Mate 70 远峰绿', 14.5, 5.2, 30],
      ['QY-IF18-PNK', 'QY', 'IF18', 'PNK', '', '轻羽磨砂壳 苹果18 樱花粉', 12.0, 4.2, 30],
      ['QY-XM15-BLUE', 'QY', 'XM15', 'BLUE', '', '轻羽磨砂壳 小米15 蓝色', 11.5, 3.8, 25],
      ['LS-IF17P-PNK-M01', 'LS', 'IF17P', 'PNK', 'M01', '流沙亮片壳 苹果17 Pro 樱花粉 亮片版M01', 19.9, 7.5, 20]
    ];
    for (const [code, s, m, c, opt, cnName, basePrice, avgCost, safety] of skus) {
      db.prepare(`
        INSERT OR IGNORE INTO sku
          (sku_code, series_code, model_code, color_code, optional_suffix, cn_name, barcode, base_price, avg_cost, safety_stock, status, has_docs, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?, ?)
      `).run(code, s, m, c, opt, cnName, code, basePrice, avgCost, safety, now, now);
    }

    // 3. 5 段式标准库位（区-巷道-货架-层-位），拣货区默认 sku_limit=1，存储区允许受控混放 sku_limit=8
    const locations: Array<[string, string, string, number, number]> = [
      ['R-01-01-1-01', 'RECEIVING', '', 5000, 50],
      // 拣货区（亮灯区）- 6 个一库位一 SKU 亮灯库位
      ['A-01-01-1-01', 'PICK', 'PTL-A01-01', 300, 1],
      ['A-01-01-1-02', 'PICK', 'PTL-A01-02', 300, 1],
      ['A-01-01-1-03', 'PICK', 'PTL-A01-03', 300, 1],
      ['A-01-01-2-01', 'PICK', 'PTL-A01-04', 300, 1],
      ['A-01-01-2-02', 'PICK', 'PTL-A01-05', 300, 1],
      ['A-01-01-2-03', 'PICK', 'PTL-A01-06', 300, 1],
      // 良品存储区 - 支持受控混放
      ['B-01-01-1-01', 'GOOD_STORE', '', 1200, 8],
      ['B-01-01-1-02', 'GOOD_STORE', '', 1200, 8],
      ['B-01-02-1-01', 'GOOD_STORE', '', 1200, 8],
      // 逆向退货、不良品、发货暂存、销毁待处理
      ['T-01-01-1-01', 'RETURN_STAGING', '', 2000, 30],
      ['D-01-01-1-01', 'DEFECTIVE', '', 2000, 30],
      ['S-01-01-1-01', 'SHIP_STAGING', '', 5000, 50],
      ['X-01-01-1-01', 'SCRAP', '', 2000, 30]
    ];
    for (const loc of locations) {
      db.prepare(`
        INSERT OR IGNORE INTO location (location_code, zone_code, tag_address, capacity, sku_limit, status, frozen, created_at)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', 0, ?)
      `).run(...loc, now);
    }

    // 4. 客户档案与价格体系（基础价 / 等级价 / 客户专属协议价）
    const customers: Array<[string, string, string, string, string]> = [
      ['C0001', '华强北星辰数码批发', '林老板', '13823110001', 'VIP'],
      ['C0002', '拼多多官方旗舰店', '陈运营', '13922880002', 'WHOLESALE'],
      ['C0003', '广州西堤手机配件档口', '黄经理', '13711990003', 'STANDARD'],
      ['PDD_SHOP', '拼多多店铺散客汇总', '拼多多系统', '13800000000', 'STANDARD']
    ];
    for (const c of customers) {
      db.prepare(`
        INSERT OR IGNORE INTO customer (customer_code, customer_name, contact_name, phone, level, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)
      `).run(...c, now);
    }

    // 价格规则：等级价 & 客户专属协议价
    const priceRules: Array<[string, string, string, string, number]> = [
      ['LEVEL', 'XD-IF18-BLUE', 'VIP', '', 14.5],
      ['LEVEL', 'XD-IF18-BLK', 'VIP', '', 14.5],
      ['LEVEL', 'BJ-IF16PM-BLK', 'WHOLESALE', '', 11.8],
      ['CUSTOMER', 'XD-IF18-BLUE', '', 'C0001', 13.8], // 华强北星辰数码专属协议价
      ['CUSTOMER', 'QY-IF18-PNK', '', 'C0001', 9.9]
    ];
    for (const [ruleType, skuCode, lvl, custCode, price] of priceRules) {
      db.prepare(`
        INSERT INTO price_rule (rule_type, sku_code, customer_level, customer_code, price, valid_from, valid_to, status, updated_by, created_at)
        VALUES (?, ?, ?, ?, ?, '2026-01-01', '2027-12-31', 'ACTIVE', 'sales', ?)
      `).run(ruleType, skuCode, lvl, custCode, price, now);
    }

    // 5. 拼多多规格 → 表 3-1 SKU 映射学习表预置
    const pddMaps: Array<[string, string, string, string]> = [
      ['星盾磁吸-苹果18-蓝色', '星盾防摔磁吸手机壳适用iPhone18', '蓝色 / 苹果18', 'XD-IF18-BLUE'],
      ['冰甲-16PM-黑色', '冰甲气囊防摔壳适用16ProMax', '曜石黑 / 苹果16 Pro Max', 'BJ-IF16PM-BLK'],
      ['轻羽磨砂-苹果18-粉', '轻羽超薄磨砂手机壳', '樱花粉 / 苹果18', 'QY-IF18-PNK']
    ];
    for (const [key, gname, spec, skuCode] of pddMaps) {
      db.prepare(`
        INSERT OR IGNORE INTO pdd_sku_mapping (pdd_key, pdd_goods_name, pdd_spec_text, sku_code, updated_by, updated_at)
        VALUES (?, ?, ?, ?, 'sales', ?)
      `).run(key, gname, spec, skuCode, now);
    }

    // 6. 正规单据写入期初采购入库单 RK（完整经过台账 + 移动加权成本 + 入库账单）
    const rkDoc = nextDocNo('RK');
    const initStockPlan: Array<[string, string, number, number]> = [
      ['XD-IF18-BLUE', 'A-01-01-1-01', 150, 6.2],
      ['XD-IF18-BLUE', 'B-01-01-1-01', 120, 6.2],
      ['XD-IF18-BLK', 'A-01-01-1-02', 110, 6.2],
      ['XD-IF17P-CLR', 'A-01-01-1-03', 90, 5.5],
      ['BJ-IF16PM-BLK', 'A-01-01-2-01', 130, 5.0],
      ['BJ-HW70-GRN', 'A-01-01-2-02', 80, 5.2],
      ['QY-IF18-PNK', 'A-01-01-2-03', 75, 4.2],
      ['QY-XM15-BLUE', 'B-01-01-1-01', 60, 3.8],
      ['LS-IF17P-PNK-M01', 'B-01-01-1-02', 50, 7.5]
    ];
    const totalInitQty = initStockPlan.reduce((s, x) => s + x[2], 0);
    db.prepare(`
      INSERT INTO inbound_order (doc_no, doc_type, supplier_code, supplier_name, box_code, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
      VALUES (?, 'RK', 'SUP001', '东莞骏达手机壳注塑厂', 'BOX-2026-INIT', 'COMPLETED', ?, ?, ?, '期初大批量采购入库上架', 'receiver', 'WEB', ?, ?)
    `).run(rkDoc, totalInitQty, totalInitQty, totalInitQty, now, now);

    for (const [skuCode, targetLoc, qty, price] of initStockPlan) {
      db.prepare(`
        INSERT INTO inbound_line (doc_no, sku_code, batch_no, expected_qty, received_qty, putaway_qty, unit_price, staging_location, suggested_location, target_location, status)
        VALUES (?, ?, 'DEFAULT', ?, ?, ?, ?, 'R-01-01-1-01', ?, ?, 'COMPLETED')
      `).run(rkDoc, skuCode, qty, qty, qty, price, targetLoc, targetLoc);

      const newCost = recalculateMovingAvgCost(skuCode, qty, price);
      adjustLedger({
        docNo: rkDoc,
        docType: 'RK',
        skuCode,
        locationCode: targetLoc,
        status: 'GOOD',
        qtyDelta: qty,
        statusFrom: 'RECEIVING',
        statusTo: 'GOOD',
        operator: 'receiver',
        terminal: 'WEB',
        remark: '期初采购大批量上架'
      });
      recordBillEntry({
        billType: 'IN',
        docNo: rkDoc,
        docType: 'RK',
        skuCode,
        qty,
        unitPrice: price,
        costPrice: newCost,
        subject: '采购入库成本',
        partnerCode: 'SUP001',
        partnerName: '东莞骏达手机壳注塑厂',
        zoneCode: targetLoc.startsWith('A-') ? 'PICK' : 'GOOD_STORE'
      });
    }

    // 7. 制造一笔「收货暂存区待上架」的散货入库单 RS（让看板立即可见【在途/暂存】状态）
    const rsDoc = nextDocNo('RS');
    db.prepare(`
      INSERT INTO inbound_order (doc_no, doc_type, supplier_code, supplier_name, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
      VALUES (?, 'RS', 'SUP002', '深圳华强彩印贴膜坊', 'IN_PROGRESS', 45, 45, 0, '零散混款到货，已收货在暂存区待上架', 'receiver', 'WEB', ?, ?)
    `).run(rsDoc, now, now);

    db.prepare(`
      INSERT INTO inbound_line (doc_no, sku_code, expected_qty, received_qty, putaway_qty, unit_price, staging_location, suggested_location, status)
      VALUES (?, 'XD-IF18-BLUE', 30, 30, 0, 6.4, 'R-01-01-1-01', 'A-01-01-1-01', 'RECEIVED'),
             (?, 'QY-IF18-PNK', 15, 15, 0, 4.3, 'R-01-01-1-01', 'A-01-01-2-03', 'RECEIVED')
    `).run(rsDoc, rsDoc);

    adjustLedger({
      docNo: rsDoc,
      docType: 'RS',
      skuCode: 'XD-IF18-BLUE',
      locationCode: 'R-01-01-1-01',
      status: 'RECEIVING',
      qtyDelta: 30,
      statusTo: 'RECEIVING',
      operator: 'receiver',
      remark: '散货到货登记至收货暂存区（未上架不计入在仓库存）'
    });
    adjustLedger({
      docNo: rsDoc,
      docType: 'RS',
      skuCode: 'QY-IF18-PNK',
      locationCode: 'R-01-01-1-01',
      status: 'RECEIVING',
      qtyDelta: 15,
      statusTo: 'RECEIVING',
      operator: 'receiver',
      remark: '散货到货登记至收货暂存区'
    });

    // 8. 制造一笔「逆向退货质检」RT，产生不良品（让看板立即可见【不良品】状态并可在不良品复检体验）
    const rtDoc = nextDocNo('RT');
    db.prepare(`
      INSERT INTO inbound_order (doc_no, doc_type, supplier_code, supplier_name, source_order_no, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
      VALUES (?, 'RT', 'PDD_SHOP', '拼多多退货回仓', 'PDD-261225-99102', 'COMPLETED', 12, 12, 12, '拼多多买家退货：质检 8 件不良品入不良品区待复检，4 件良品返架', 'receiver', 'WEB', ?, ?)
    `).run(rtDoc, now, now);

    const rtLine1 = db
      .prepare(`
        INSERT INTO inbound_line (doc_no, sku_code, expected_qty, received_qty, putaway_qty, unit_price, staging_location, target_location, qc_grade, status)
        VALUES (?, 'XD-IF18-BLUE', 8, 8, 8, 6.2, 'T-01-01-1-01', 'D-01-01-1-01', 'DEFECTIVE', 'COMPLETED')
      `)
      .run(rtDoc);
    const rtLine2 = db
      .prepare(`
        INSERT INTO inbound_line (doc_no, sku_code, expected_qty, received_qty, putaway_qty, unit_price, staging_location, target_location, qc_grade, status)
        VALUES (?, 'BJ-IF16PM-BLK', 4, 4, 4, 5.0, 'T-01-01-1-01', 'A-01-01-2-01', 'GOOD', 'COMPLETED')
      `)
      .run(rtDoc);

    const qc1 = nextDocNo('QC');
    const qc2 = nextDocNo('QC');
    db.prepare(`
      INSERT INTO qc_order (qc_no, rt_doc_no, inbound_line_id, sku_code, grade, qty, inspector, remark, created_at)
      VALUES (?, ?, ?, 'XD-IF18-BLUE', 'DEFECTIVE', 8, 'receiver', '外包装压损或表面微划痕，移入不良品区待人工复检', ?),
             (?, ?, ?, 'BJ-IF16PM-BLK', 'GOOD', 4, 'receiver', '包装完好无拆封，判定良品重新上架', ?)
    `).run(qc1, rtDoc, Number(rtLine1.lastInsertRowid), now, qc2, rtDoc, Number(rtLine2.lastInsertRowid), now);

    adjustLedger({
      docNo: rtDoc,
      docType: 'RT',
      skuCode: 'XD-IF18-BLUE',
      locationCode: 'D-01-01-1-01',
      status: 'DEFECTIVE',
      qtyDelta: 8,
      statusFrom: 'RETURN_STAGING',
      statusTo: 'DEFECTIVE',
      operator: 'receiver',
      remark: '退货质检不良品入不良品区（不计入可售，待人工复检）'
    });
    adjustLedger({
      docNo: rtDoc,
      docType: 'RT',
      skuCode: 'BJ-IF16PM-BLK',
      locationCode: 'A-01-01-2-01',
      status: 'GOOD',
      qtyDelta: 4,
      statusFrom: 'RETURN_STAGING',
      statusTo: 'GOOD',
      operator: 'receiver',
      remark: '退货质检良品上架'
    });
    recordBillEntry({
      billType: 'IN',
      docNo: rtDoc,
      docType: 'RT',
      skuCode: 'BJ-IF16PM-BLK',
      qty: 4,
      unitPrice: 5.0,
      costPrice: 5.0,
      subject: '退货良品入库',
      partnerCode: 'PDD_SHOP',
      partnerName: '拼多多退货回仓',
      zoneCode: 'PICK'
    });

    // 9. 制造一笔「复检判定报废 → 已生成销毁单 XH（待审批）」的数据（让看板立即可见【待销毁】状态）
    const rtScrapDoc = nextDocNo('RT');
    db.prepare(`
      INSERT INTO inbound_order (doc_no, doc_type, supplier_code, supplier_name, status, total_qty, received_qty, putaway_qty, remark, operator, terminal, created_at, updated_at)
      VALUES (?, 'RT', 'PDD_SHOP', '拼多多破损退货', 'COMPLETED', 5, 5, 5, '严重碎裂退货入不良品区', 'receiver', 'WEB', ?, ?)
    `).run(rtScrapDoc, now, now);
    adjustLedger({
      docNo: rtScrapDoc,
      docType: 'RT',
      skuCode: 'XD-IF18-BLK',
      locationCode: 'D-01-01-1-01',
      status: 'DEFECTIVE',
      qtyDelta: 5,
      statusTo: 'DEFECTIVE',
      operator: 'receiver',
      remark: '破损退货入不良品区'
    });

    const fjDoc = nextDocNo('FJ');
    const xhDoc = nextDocNo('XH');
    db.prepare(`
      INSERT INTO reinspect_order (doc_no, sku_code, qty, from_location, target_location, result, reason, inspector, approve_status, approve_by, approve_remark, linked_doc_no, status, created_at, updated_at)
      VALUES (?, 'XD-IF18-BLK', 5, 'D-01-01-1-01', 'X-01-01-1-01', 'SCRAP', '背板断裂无法修复，判定报废销毁', 'receiver', 'APPROVED', 'supervisor', '确认报废，转入销毁审批流程', ?, 'COMPLETED', ?, ?)
    `).run(fjDoc, xhDoc, now, now);

    // 不良品区扣减 -> 销毁待处理区增加
    adjustLedger({
      docNo: fjDoc,
      docType: 'FJ',
      skuCode: 'XD-IF18-BLK',
      locationCode: 'D-01-01-1-01',
      status: 'DEFECTIVE',
      qtyDelta: -5,
      locationFrom: 'D-01-01-1-01',
      locationTo: 'X-01-01-1-01',
      statusFrom: 'DEFECTIVE',
      statusTo: 'SCRAP_PENDING',
      operator: 'supervisor',
      remark: '复检判废，从不良品区移出'
    });
    adjustLedger({
      docNo: fjDoc,
      docType: 'FJ',
      skuCode: 'XD-IF18-BLK',
      locationCode: 'X-01-01-1-01',
      status: 'SCRAP_PENDING',
      qtyDelta: 5,
      locationFrom: 'D-01-01-1-01',
      locationTo: 'X-01-01-1-01',
      statusFrom: 'DEFECTIVE',
      statusTo: 'SCRAP_PENDING',
      operator: 'supervisor',
      remark: '复检判废，移入销毁待处理区待销毁'
    });

    db.prepare(`
      INSERT INTO destroy_order (doc_no, reinspect_doc_no, sku_code, location_code, qty, cost_price, loss_amount, reason, applicant, approve_status, status, created_at)
      VALUES (?, ?, 'XD-IF18-BLK', 'X-01-01-1-01', 5, 6.2, 31.0, '复检确认背板断裂无法修复，申请物理销毁', 'receiver', 'PENDING', 'PENDING_APPROVAL', ?)
    `).run(xhDoc, fjDoc, now);

    // 10. 制造 2 笔真实订单：
    // 订单 1：客户自助下单（已同步到订单管理，处于「待审核」，库存已立刻转「待出库」且不计入在仓库存！）
    const dd1 = nextDocNo('DD');
    db.prepare(`
      INSERT INTO sales_order (order_no, source, customer_code, customer_name, receiver_name, receiver_phone, receiver_address, status, total_qty, total_amount, remark, created_by, created_at, updated_at)
      VALUES (?, 'PORTAL', 'C0001', '华强北星辰数码批发', '林老板', '13823110001', '深圳市福田区华强北赛格广场3楼3A12档', 'PENDING_REVIEW', 30, 375.0, '档口下午自提，请优先备货', 'cust_sz01', ?, ?)
    `).run(dd1, now, now);

    const ol1 = db
      .prepare(`
        INSERT INTO sales_order_line (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
        VALUES (?, 'XD-IF18-BLUE', '星盾磁吸壳', '苹果18', '蓝色', 20, 13.8, 6.2, 276.0)
      `)
      .run(dd1);
    const ol2 = db
      .prepare(`
        INSERT INTO sales_order_line (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
        VALUES (?, 'QY-IF18-PNK', '轻羽磨砂壳', '苹果18', '樱花粉', 10, 9.9, 4.2, 99.0)
      `)
      .run(dd1);

    lockStockForOrder({ orderNo: dd1, orderLineId: Number(ol1.lastInsertRowid), skuCode: 'XD-IF18-BLUE', qty: 20, operator: 'cust_sz01', terminal: 'PORTAL' });
    lockStockForOrder({ orderNo: dd1, orderLineId: Number(ol2.lastInsertRowid), skuCode: 'QY-IF18-PNK', qty: 10, operator: 'cust_sz01', terminal: 'PORTAL' });

    // 订单 2：拼多多已导入并已确认的订单（已推送出库任务 CK，员工未出库前保持在【待出库】状态，可在出库中心直接体验拣货/亮灯拣货！）
    const dd2 = nextDocNo('DD');
    db.prepare(`
      INSERT INTO sales_order (order_no, source, external_order_no, customer_code, customer_name, receiver_name, receiver_phone, receiver_address, status, total_qty, total_amount, remark, created_by, confirmed_by, created_at, updated_at)
      VALUES (?, 'PDD_IMPORT', '261227-884120391', 'PDD_SHOP', '拼多多店铺散客汇总', '陈女士', '13655667788', '浙江省杭州市余杭区文一西路969号', 'CONFIRMED', 15, 224.0, '拼多多导入订单，已确认推送出库中心待拣货', 'sales', 'sales', ?, ?)
    `).run(dd2, now, now);

    const ol3 = db
      .prepare(`
        INSERT INTO sales_order_line (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
        VALUES (?, 'XD-IF18-BLUE', '星盾磁吸壳', '苹果18', '蓝色', 8, 16.5, 6.2, 132.0)
      `)
      .run(dd2);
    const ol4 = db
      .prepare(`
        INSERT INTO sales_order_line (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
        VALUES (?, 'BJ-IF16PM-BLK', '冰甲防摔壳', '苹果16 Pro Max', '曜石黑', 7, 13.14, 5.0, 92.0)
      `)
      .run(dd2);

    const alloc3 = lockStockForOrder({ orderNo: dd2, orderLineId: Number(ol3.lastInsertRowid), skuCode: 'XD-IF18-BLUE', qty: 8, operator: 'sales', terminal: 'WEB' });
    const alloc4 = lockStockForOrder({ orderNo: dd2, orderLineId: Number(ol4.lastInsertRowid), skuCode: 'BJ-IF16PM-BLK', qty: 7, operator: 'sales', terminal: 'WEB' });

    const ck1 = nextDocNo('CK');
    db.prepare(`
      INSERT INTO outbound_task (task_no, source_type, order_no, customer_code, customer_name, purpose, execution_mode, status, total_qty, picked_qty, operator, remark, created_at)
      VALUES (?, 'ORDER', ?, 'PDD_SHOP', '拼多多店铺散客汇总', '拼多多订单发货', 'WEB', 'PENDING', 15, 0, 'sales', '已生成拣货任务，待拣货员执行', ?)
    `).run(ck1, dd2, now);
    for (const a of alloc3) {
      db.prepare(`
        INSERT INTO outbound_line (task_no, sku_code, location_code, ledger_id, qty, picked_qty, unit_price, cost_price)
        VALUES (?, 'XD-IF18-BLUE', ?, ?, ?, 0, 16.5, 6.2)
      `).run(ck1, a.locationCode, a.ledgerId, a.qty);
    }
    for (const a of alloc4) {
      db.prepare(`
        INSERT INTO outbound_line (task_no, sku_code, location_code, ledger_id, qty, picked_qty, unit_price, cost_price)
        VALUES (?, 'BJ-IF16PM-BLK', ?, ?, ?, 0, 13.14, 5.0)
      `).run(ck1, a.locationCode, a.ledgerId, a.qty);
    }

    // 订单 3：一笔已经完成出库的销售订单（让财务【出库账单】和毛利看板立刻有真实数据）
    const dd3 = nextDocNo('DD');
    db.prepare(`
      INSERT INTO sales_order (order_no, source, customer_code, customer_name, receiver_name, receiver_phone, receiver_address, status, total_qty, total_amount, remark, created_by, confirmed_by, created_at, updated_at)
      VALUES (?, 'PORTAL', 'C0002', '拼多多官方旗舰店', '陈运营', '13922880002', '深圳市龙岗区坂田仓发货口', 'COMPLETED', 25, 341.0, '已完成打包交接出库', 'cust_pdd01', 'sales', ?, ?)
    `).run(dd3, now, now);

    const ol5 = db
      .prepare(`
        INSERT INTO sales_order_line (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
        VALUES (?, 'XD-IF17P-CLR', '星盾磁吸壳', '苹果17 Pro', '高清透', 15, 14.8, 5.5, 222.0)
      `)
      .run(dd3);
    const ol6 = db
      .prepare(`
        INSERT INTO sales_order_line (order_no, sku_code, series_label, model_label, color_label, qty, price_snapshot, cost_snapshot, line_amount)
        VALUES (?, 'BJ-IF16PM-BLK', '冰甲防摔壳', '苹果16 Pro Max', '曜石黑', 10, 11.9, 5.0, 119.0)
      `)
      .run(dd3);

    const alloc5 = lockStockForOrder({ orderNo: dd3, orderLineId: Number(ol5.lastInsertRowid), skuCode: 'XD-IF17P-CLR', qty: 15, operator: 'cust_pdd01', terminal: 'PORTAL' });
    const alloc6 = lockStockForOrder({ orderNo: dd3, orderLineId: Number(ol6.lastInsertRowid), skuCode: 'BJ-IF16PM-BLK', qty: 10, operator: 'cust_pdd01', terminal: 'PORTAL' });

    const ck2 = nextDocNo('CK');
    db.prepare(`
      INSERT INTO outbound_task (task_no, source_type, order_no, customer_code, customer_name, purpose, execution_mode, status, total_qty, picked_qty, operator, packer, remark, created_at, completed_at)
      VALUES (?, 'ORDER', ?, 'C0002', '拼多多官方旗舰店', '订单发货', 'WEB', 'COMPLETED', 25, 25, 'picker', 'picker', '已复核打包交接完成', ?, ?)
    `).run(ck2, dd3, now, now);

    for (const a of alloc5) {
      db.prepare(`INSERT INTO outbound_line (task_no, sku_code, location_code, ledger_id, qty, picked_qty, unit_price, cost_price) VALUES (?, 'XD-IF17P-CLR', ?, ?, ?, ?, 14.8, 5.5)`).run(ck2, a.locationCode, a.ledgerId, a.qty, a.qty);
      adjustLedger({
        docNo: ck2,
        docType: 'CK',
        skuCode: 'XD-IF17P-CLR',
        locationCode: a.locationCode,
        status: 'GOOD',
        qtyDelta: -a.qty,
        lockedDelta: -a.qty,
        statusFrom: 'PENDING_OUTBOUND',
        statusTo: 'SHIPPED',
        operator: 'picker',
        remark: `销售订单 ${dd3} 完成出库`
      });
      recordBillEntry({
        billType: 'OUT',
        docNo: ck2,
        docType: 'CK',
        orderNo: dd3,
        skuCode: 'XD-IF17P-CLR',
        qty: a.qty,
        unitPrice: 14.8,
        costPrice: 5.5,
        subject: '销售出库收入',
        partnerCode: 'C0002',
        partnerName: '拼多多官方旗舰店',
        zoneCode: 'PICK'
      });
    }
    for (const a of alloc6) {
      db.prepare(`INSERT INTO outbound_line (task_no, sku_code, location_code, ledger_id, qty, picked_qty, unit_price, cost_price) VALUES (?, 'BJ-IF16PM-BLK', ?, ?, ?, ?, 11.9, 5.0)`).run(ck2, a.locationCode, a.ledgerId, a.qty, a.qty);
      adjustLedger({
        docNo: ck2,
        docType: 'CK',
        skuCode: 'BJ-IF16PM-BLK',
        locationCode: a.locationCode,
        status: 'GOOD',
        qtyDelta: -a.qty,
        lockedDelta: -a.qty,
        statusFrom: 'PENDING_OUTBOUND',
        statusTo: 'SHIPPED',
        operator: 'picker',
        remark: `销售订单 ${dd3} 完成出库`
      });
      recordBillEntry({
        billType: 'OUT',
        docNo: ck2,
        docType: 'CK',
        orderNo: dd3,
        skuCode: 'BJ-IF16PM-BLK',
        qty: a.qty,
        unitPrice: 11.9,
        costPrice: 5.0,
        subject: '销售出库收入',
        partnerCode: 'C0002',
        partnerName: '拼多多官方旗舰店',
        zoneCode: 'PICK'
      });
    }
    db.prepare(`UPDATE order_stock_allocation SET released = 1 WHERE order_no = ?`).run(dd3);

    // 11. 注册默认外设（严格遵循文档：软件阶段默认全部停用，待在「外设接入设置」测试通过后启用）
    const devices: Array<[string, string, string, string, string, string, string]> = [
      ['PTL-CTRL-01', '拣货区A巷道声光标签控制器（虚拟模拟器）', 'PTL_CTRL', 'DPS-Virtual-6CH', 'VIRTUAL', JSON.stringify({ host: '127.0.0.1', port: 9100, channels: 6 }), 'A巷道拣货区'],
      ['PDA-SIM-01', '仓内工业扫码 PDA-01（虚拟模拟器）', 'PDA', 'Honeywell-Sim-EDA52', 'VIRTUAL', JSON.stringify({ wifi: 'WMS-5G', offlineQueue: true }), '收货/移库/盘点流动岗'],
      ['PRINTER-LBL-01', '热敏条码标签打印机（浏览器直打）', 'PRINTER', 'TSC-TTP244-WebPrint', 'VIRTUAL', JSON.stringify({ paperSize: '50x30mm', dpi: 203 }), '收货打包台01']
    ];
    for (const d of devices) {
      db.prepare(`
        INSERT OR IGNORE INTO device (device_code, device_name, device_type, vendor_model, protocol, conn_params, bound_workstation, status, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'UNTESTED', 0, ?, ?)
      `).run(...d, now, now);
    }

    // 预绑定 6 个亮灯拣货库位与标签地址（控制器启用后即可亮灯）
    const ptlBindings: Array<[string, string]> = [
      ['A-01-01-1-01', 'PTL-A01-01'],
      ['A-01-01-1-02', 'PTL-A01-02'],
      ['A-01-01-1-03', 'PTL-A01-03'],
      ['A-01-01-2-01', 'PTL-A01-04'],
      ['A-01-01-2-02', 'PTL-A01-05'],
      ['A-01-01-2-03', 'PTL-A01-06']
    ];
    for (const [loc, tag] of ptlBindings) {
      db.prepare(`
        INSERT OR IGNORE INTO device_binding (device_code, location_code, tag_address, enabled, updated_at)
        VALUES ('PTL-CTRL-01', ?, ?, 1, ?)
      `).run(loc, tag, now);
    }

    writeAuditLog({
      operator: 'SYSTEM',
      role: 'ADMIN',
      module: '系统初始化',
      action: '初始化手机壳全场景演示数据完成'
    });

    // 启动时执行一次基线三方对账，保证进入系统即可看到对账绿灯状态
    runThreeWayReconcile('SYSTEM');
  });
}
