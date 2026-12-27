import { db } from './connection';

export function initSchema(): void {
  db.exec(`
    -- 1. 用户与角色（7 类内部岗位 + 独立客户账号）
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL, -- ADMIN, SUPERVISOR, RECEIVER, PICKER, COUNTER, SALES_CS, FINANCE, CUSTOMER
      customer_code TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    -- 2. 系统配置参数
    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      description TEXT,
      updated_at TEXT NOT NULL
    );

    -- 3. 表 3-1 SKU 编码段位字典（SERIES / MODEL / COLOR）
    CREATE TABLE IF NOT EXISTS sku_dict (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dict_type TEXT NOT NULL CHECK(dict_type IN ('SERIES','MODEL','COLOR')),
      dict_code TEXT NOT NULL,
      dict_label TEXT NOT NULL,
      stall_code TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      locked_in_use INTEGER NOT NULL DEFAULT 0, -- 前缀/字典启用后不回收、不改义
      created_at TEXT NOT NULL,
      UNIQUE(dict_type, dict_code)
    );

    -- 4. 表 3-1 SKU 主数据（三段式 + 可选第 4 段，ASCII 连字符，全局唯一）
    CREATE TABLE IF NOT EXISTS sku (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku_code TEXT NOT NULL UNIQUE,
      series_code TEXT NOT NULL,
      model_code TEXT NOT NULL,
      color_code TEXT NOT NULL,
      optional_suffix TEXT NOT NULL DEFAULT '',
      cn_name TEXT NOT NULL,
      barcode TEXT NOT NULL UNIQUE,
      base_price REAL NOT NULL DEFAULT 0,
      avg_cost REAL NOT NULL DEFAULT 0,
      safety_stock INTEGER NOT NULL DEFAULT 20,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
      has_docs INTEGER NOT NULL DEFAULT 0, -- 一旦产生单据，禁止删除改码，只能停用
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 5. 表 3-2 库区字典（7 大标准库区）
    CREATE TABLE IF NOT EXISTS zone (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      zone_code TEXT NOT NULL UNIQUE,
      zone_name TEXT NOT NULL,
      sellable_flag INTEGER NOT NULL DEFAULT 0, -- 1=计入在仓库存（扣除待出库）
      default_sku_limit INTEGER NOT NULL DEFAULT 10,
      purpose TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    -- 6. 五段式库位主数据（区-巷道-货架-层-位）
    CREATE TABLE IF NOT EXISTS location (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_code TEXT NOT NULL UNIQUE,
      zone_code TEXT NOT NULL,
      tag_address TEXT DEFAULT '',
      capacity INTEGER NOT NULL DEFAULT 200,
      sku_limit INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
      frozen INTEGER NOT NULL DEFAULT 0,
      frozen_doc_no TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (zone_code) REFERENCES zone(zone_code)
    );

    -- 7. 库存台账（唯一真相源，粒度：库位 x SKU x 批次 x 状态）
    CREATE TABLE IF NOT EXISTS inventory_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_code TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      batch_no TEXT NOT NULL DEFAULT 'DEFAULT',
      status TEXT NOT NULL CHECK(status IN ('GOOD','DEFECTIVE','RECEIVING','RETURN_STAGING','IN_TRANSIT','SHIP_STAGING','SCRAP_PENDING')),
      qty INTEGER NOT NULL DEFAULT 0 CHECK(qty >= 0),
      locked_qty INTEGER NOT NULL DEFAULT 0 CHECK(locked_qty >= 0 AND locked_qty <= qty),
      version INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(location_code, sku_code, batch_no, status),
      FOREIGN KEY (location_code) REFERENCES location(location_code),
      FOREIGN KEY (sku_code) REFERENCES sku(sku_code)
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_sku_status_loc ON inventory_ledger(sku_code, status, location_code);
    CREATE INDEX IF NOT EXISTS idx_ledger_loc ON inventory_ledger(location_code);

    -- 8. 台账变动流水（动作即单据，可追溯每一笔变动）
    CREATE TABLE IF NOT EXISTS inventory_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      location_from TEXT DEFAULT '',
      location_to TEXT DEFAULT '',
      qty_delta INTEGER NOT NULL,
      status_from TEXT DEFAULT '',
      status_to TEXT DEFAULT '',
      operator TEXT NOT NULL,
      terminal TEXT NOT NULL DEFAULT 'WEB',
      remark TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inv_log_doc ON inventory_log(doc_no);
    CREATE INDEX IF NOT EXISTS idx_inv_log_sku ON inventory_log(sku_code, created_at);

    -- 9. 入库单与行（RK 正向大批量 / RS 散货 / RT 逆向退货）
    CREATE TABLE IF NOT EXISTS inbound_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL UNIQUE,
      doc_type TEXT NOT NULL CHECK(doc_type IN ('RK','RS','RT')),
      supplier_code TEXT DEFAULT '',
      supplier_name TEXT DEFAULT '',
      source_order_no TEXT DEFAULT '',
      box_code TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','IN_PROGRESS','PARTIAL','COMPLETED','CANCELLED')),
      total_qty INTEGER NOT NULL DEFAULT 0,
      received_qty INTEGER NOT NULL DEFAULT 0,
      putaway_qty INTEGER NOT NULL DEFAULT 0,
      remark TEXT DEFAULT '',
      operator TEXT NOT NULL,
      terminal TEXT NOT NULL DEFAULT 'WEB',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inbound_line (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      batch_no TEXT NOT NULL DEFAULT 'DEFAULT',
      expected_qty INTEGER NOT NULL,
      received_qty INTEGER NOT NULL DEFAULT 0,
      putaway_qty INTEGER NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      staging_location TEXT DEFAULT '',
      suggested_location TEXT DEFAULT '',
      target_location TEXT DEFAULT '',
      override_reason TEXT DEFAULT '',
      qc_grade TEXT DEFAULT '', -- 仅 RT 使用: GOOD / DEFECTIVE / SCRAP_PENDING
      status TEXT NOT NULL DEFAULT 'PENDING',
      FOREIGN KEY (doc_no) REFERENCES inbound_order(doc_no)
    );

    -- 10. 退货质检分级单（QC）
    CREATE TABLE IF NOT EXISTS qc_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      qc_no TEXT NOT NULL UNIQUE,
      rt_doc_no TEXT NOT NULL,
      inbound_line_id INTEGER NOT NULL,
      sku_code TEXT NOT NULL,
      grade TEXT NOT NULL CHECK(grade IN ('GOOD','DEFECTIVE','SCRAP_PENDING')),
      qty INTEGER NOT NULL,
      inspector TEXT NOT NULL,
      remark TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- 11. 移库单（YK）
    CREATE TABLE IF NOT EXISTS move_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL UNIQUE,
      sku_code TEXT NOT NULL,
      batch_no TEXT NOT NULL DEFAULT 'DEFAULT',
      qty INTEGER NOT NULL,
      from_location TEXT NOT NULL,
      to_location TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK(status IN ('IN_PROGRESS','COMPLETED','CANCELLED')),
      operator TEXT NOT NULL,
      terminal TEXT NOT NULL DEFAULT 'WEB',
      remark TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      completed_at TEXT DEFAULT ''
    );

    -- 12. 盘点单与盈亏差异（PD，支持盲盘与冻结）
    CREATE TABLE IF NOT EXISTS count_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL CHECK(scope IN ('FULL','ZONE','CYCLE')),
      target_zones TEXT DEFAULT '',
      freeze_flag INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK(status IN ('IN_PROGRESS','PENDING_APPROVAL','COMPLETED','REJECTED','CANCELLED')),
      operator TEXT NOT NULL,
      approver TEXT DEFAULT '',
      approve_remark TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      completed_at TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS count_diff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL,
      location_code TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      ledger_status TEXT NOT NULL DEFAULT 'GOOD',
      book_qty INTEGER NOT NULL,
      actual_qty INTEGER,
      diff_qty INTEGER DEFAULT 0,
      reason TEXT DEFAULT '',
      approve_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(approve_status IN ('PENDING','APPROVED','REJECTED')),
      FOREIGN KEY (doc_no) REFERENCES count_order(doc_no)
    );

    -- 13. 不良品复检单（FJ，人工判定返良上架或报废销毁）
    CREATE TABLE IF NOT EXISTS reinspect_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL UNIQUE,
      sku_code TEXT NOT NULL,
      qty INTEGER NOT NULL,
      from_location TEXT NOT NULL,
      target_location TEXT DEFAULT '',
      result TEXT NOT NULL CHECK(result IN ('RETURN_GOOD','SCRAP')),
      reason TEXT NOT NULL,
      inspector TEXT NOT NULL,
      approve_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(approve_status IN ('PENDING','APPROVED','REJECTED')),
      approve_by TEXT DEFAULT '',
      approve_remark TEXT DEFAULT '',
      linked_doc_no TEXT DEFAULT '', -- 返良上架单号 FL-... 或 销毁单号 XH-...
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK(status IN ('PENDING_APPROVAL','COMPLETED','REJECTED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 14. 客户档案与多级价格体系
    CREATE TABLE IF NOT EXISTS customer (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_code TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      contact_name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      level TEXT NOT NULL DEFAULT 'STANDARD' CHECK(level IN ('STANDARD','VIP','WHOLESALE')),
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS price_rule (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_type TEXT NOT NULL CHECK(rule_type IN ('LEVEL','CUSTOMER')),
      sku_code TEXT NOT NULL,
      customer_level TEXT DEFAULT '',
      customer_code TEXT DEFAULT '',
      price REAL NOT NULL,
      valid_from TEXT NOT NULL,
      valid_to TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
      updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 15. 拼多多商品规格 / 商家编码 → 表 3-1 SKU 映射学习表
    CREATE TABLE IF NOT EXISTS pdd_sku_mapping (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pdd_key TEXT NOT NULL UNIQUE, -- 拼多多商家编码 或 标准化规格文本
      pdd_goods_name TEXT DEFAULT '',
      pdd_spec_text TEXT DEFAULT '',
      sku_code TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (sku_code) REFERENCES sku(sku_code)
    );

    -- 16. 销售订单、订单行与待出库库存锁定明细
    CREATE TABLE IF NOT EXISTS sales_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL DEFAULT 'PORTAL' CHECK(source IN ('PORTAL','PDD_IMPORT','MANUAL')),
      external_order_no TEXT DEFAULT '',
      customer_code TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      receiver_name TEXT DEFAULT '',
      receiver_phone TEXT DEFAULT '',
      receiver_address TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(status IN ('PENDING_REVIEW','CONFIRMED','PICKING','SHIPPED','COMPLETED','CANCELLED')),
      total_qty INTEGER NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      remark TEXT DEFAULT '',
      created_by TEXT NOT NULL,
      confirmed_by TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales_order_line (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      series_label TEXT NOT NULL,
      model_label TEXT NOT NULL,
      color_label TEXT NOT NULL,
      qty INTEGER NOT NULL,
      price_snapshot REAL NOT NULL,
      cost_snapshot REAL NOT NULL,
      line_amount REAL NOT NULL,
      FOREIGN KEY (order_no) REFERENCES sales_order(order_no)
    );

    CREATE TABLE IF NOT EXISTS order_stock_allocation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT NOT NULL,
      order_line_id INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL,
      location_code TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      qty INTEGER NOT NULL,
      released INTEGER NOT NULL DEFAULT 0, -- 0=待出库占用中, 1=已实扣出库或取消释放
      created_at TEXT NOT NULL,
      FOREIGN KEY (order_no) REFERENCES sales_order(order_no)
    );

    -- 17. 出库任务与行（CK 订单出库 / SC 手动出库）
    CREATE TABLE IF NOT EXISTS outbound_task (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_no TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL CHECK(source_type IN ('ORDER','MANUAL_OUT')),
      order_no TEXT DEFAULT '',
      customer_code TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      purpose TEXT DEFAULT '订单发货',
      execution_mode TEXT NOT NULL DEFAULT 'WEB' CHECK(execution_mode IN ('WEB','PTL','PDA')),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PICKING','PACKING','COMPLETED','CANCELLED')),
      total_qty INTEGER NOT NULL DEFAULT 0,
      picked_qty INTEGER NOT NULL DEFAULT 0,
      operator TEXT DEFAULT '',
      packer TEXT DEFAULT '',
      remark TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      completed_at TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS outbound_line (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_no TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      location_code TEXT NOT NULL,
      ledger_id INTEGER DEFAULT 0,
      qty INTEGER NOT NULL,
      picked_qty INTEGER NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      cost_price REAL NOT NULL DEFAULT 0,
      ptl_tag_address TEXT DEFAULT '',
      ptl_status TEXT NOT NULL DEFAULT 'IDLE', -- IDLE / LIT / CONFIRMED / ALARM / FALLBACK_WEB
      FOREIGN KEY (task_no) REFERENCES outbound_task(task_no)
    );

    -- 18. 销毁单（XH：独立菜单、严格审批 + 双人复核 + 影像留证）
    CREATE TABLE IF NOT EXISTS destroy_order (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL UNIQUE,
      reinspect_doc_no TEXT DEFAULT '',
      sku_code TEXT NOT NULL,
      location_code TEXT NOT NULL,
      qty INTEGER NOT NULL,
      cost_price REAL NOT NULL DEFAULT 0,
      loss_amount REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      applicant TEXT NOT NULL,
      approve_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(approve_status IN ('PENDING','APPROVED','REJECTED')),
      approver TEXT DEFAULT '',
      approved_at TEXT DEFAULT '',
      approve_remark TEXT DEFAULT '',
      taken_off_by TEXT DEFAULT '',
      taken_off_at TEXT DEFAULT '',
      reviewer TEXT DEFAULT '',
      reviewed_at TEXT DEFAULT '',
      evidence_urls TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK(status IN ('PENDING_APPROVAL','APPROVED','TAKEN_OFF','REVIEWED','COMPLETED','REJECTED','CANCELLED')),
      destroyed_at TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- 19. 财务账单流水（三类账单共用，禁止手动录入，仅由已完成单据派生）
    CREATE TABLE IF NOT EXISTS bill_entry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_type TEXT NOT NULL CHECK(bill_type IN ('IN','OUT','LOSS')),
      doc_no TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      order_no TEXT DEFAULT '',
      sku_code TEXT NOT NULL,
      qty INTEGER NOT NULL,
      unit_price REAL NOT NULL DEFAULT 0,
      cost_price REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      cost_amount REAL NOT NULL DEFAULT 0,
      gross_profit REAL NOT NULL DEFAULT 0,
      subject TEXT NOT NULL,
      partner_code TEXT DEFAULT '',
      partner_name TEXT DEFAULT '',
      zone_code TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      approver TEXT DEFAULT '',
      audit_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(audit_status IN ('PENDING','AUDITED')),
      audited_by TEXT DEFAULT '',
      audited_at TEXT DEFAULT '',
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bill_type_time ON bill_entry(bill_type, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_bill_doc ON bill_entry(doc_no);

    -- 20. 外设接入注册与库位绑定
    CREATE TABLE IF NOT EXISTS device (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_code TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      device_type TEXT NOT NULL CHECK(device_type IN ('PRINTER','PDA','PTL_CTRL')),
      vendor_model TEXT NOT NULL,
      protocol TEXT NOT NULL CHECK(protocol IN ('TCP','MQTT','VIRTUAL','PROPRIETARY')),
      conn_params TEXT NOT NULL DEFAULT '{}',
      bound_workstation TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'UNTESTED' CHECK(status IN ('UNTESTED','TEST_PASSED','ONLINE','OFFLINE','ERROR')),
      enabled INTEGER NOT NULL DEFAULT 0,
      last_tested_at TEXT DEFAULT '',
      last_error TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_binding (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_code TEXT NOT NULL,
      location_code TEXT NOT NULL UNIQUE,
      tag_address TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (device_code) REFERENCES device(device_code),
      FOREIGN KEY (location_code) REFERENCES location(location_code)
    );

    -- 21. 声光标签指令日志
    CREATE TABLE IF NOT EXISTS ptl_command (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id TEXT NOT NULL UNIQUE,
      task_no TEXT NOT NULL,
      outbound_line_id INTEGER NOT NULL,
      device_code TEXT NOT NULL,
      tag_address TEXT NOT NULL,
      location_code TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      cmd_type TEXT NOT NULL, -- LIGHT_ON / LIGHT_OFF / ALARM
      sound TEXT DEFAULT 'short_beep',
      status TEXT NOT NULL DEFAULT 'SENT' CHECK(status IN ('SENT','CONFIRMED','ALARM','TIMEOUT','FALLBACK_WEB')),
      payload TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      confirmed_at TEXT DEFAULT ''
    );

    -- 22. MQ 异步通知与死信队列（ADR-004）
    CREATE TABLE IF NOT EXISTS mq_event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      biz_key TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSED','DLQ')),
      retry_count INTEGER NOT NULL DEFAULT 0,
      error_msg TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      processed_at TEXT DEFAULT ''
    );

    -- 23. 写接口幂等去重表
    CREATE TABLE IF NOT EXISTS idempotency_key (
      idem_key TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 24. 操作审计日志与每日三方对账
    CREATE TABLE IF NOT EXISTS operation_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operator TEXT NOT NULL,
      role TEXT NOT NULL,
      terminal TEXT NOT NULL DEFAULT 'WEB',
      module TEXT NOT NULL,
      action TEXT NOT NULL,
      doc_no TEXT DEFAULT '',
      before_value TEXT DEFAULT '',
      after_value TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_oplog_time ON operation_log(created_at);

    CREATE TABLE IF NOT EXISTS reconcile_run (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      biz_date TEXT NOT NULL,
      total_checks INTEGER NOT NULL,
      diff_count INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PASS','WARN')),
      summary TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reconcile_diff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      biz_date TEXT NOT NULL,
      check_type TEXT NOT NULL,
      diff_detail TEXT NOT NULL,
      handled INTEGER NOT NULL DEFAULT 0,
      handled_by TEXT DEFAULT '',
      handled_note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES reconcile_run(id)
    );

    -- 单据序号计数器表
    CREATE TABLE IF NOT EXISTS doc_seq (
      seq_key TEXT PRIMARY KEY,
      current_val INTEGER NOT NULL DEFAULT 0
    );
  `);
}
