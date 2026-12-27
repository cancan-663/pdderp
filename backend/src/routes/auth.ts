import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, nowIso } from '../db/connection';
import { authenticate, requireRoles, signToken, ROLE_LABELS, UserRole } from '../middleware/auth';
import { writeAuditLog } from '../services/audit';
import { resetToEmptyWarehouse, seedDemoData } from '../db/seed';

const router = Router();

// 获取系统基础信息与是否开启演示切号开关（无需登录，供登录页与顶栏使用）
router.get('/meta', (_req, res) => {
  const switcher = db.prepare(`SELECT setting_value FROM system_settings WHERE setting_key = 'demo_role_switcher_enabled'`).get() as
    | { setting_value: string }
    | undefined;
  const users = db
    .prepare('SELECT id, username, display_name, role, customer_code FROM users WHERE enabled = 1 ORDER BY id ASC')
    .all() as any[];

  res.json({
    ok: true,
    data: {
      demoRoleSwitcherEnabled: switcher?.setting_value !== 'false',
      roleLabels: ROLE_LABELS,
      demoAccounts: users.map((u) => ({
        username: u.username,
        displayName: u.display_name,
        role: u.role,
        roleLabel: ROLE_LABELS[u.role as UserRole] || u.role,
        customerCode: u.customer_code
      }))
    }
  });
});

// 账号密码登录
router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    res.status(400).json({ ok: false, message: '请输入用户名和密码' });
    return;
  }

  const row = db
    .prepare('SELECT id, username, password_hash, display_name, role, customer_code, enabled FROM users WHERE username = ?')
    .get(String(username).trim()) as any;

  if (!row || row.enabled !== 1) {
    res.status(401).json({ ok: false, message: '账号不存在或已被禁用' });
    return;
  }

  if (!bcrypt.compareSync(String(password), row.password_hash)) {
    res.status(401).json({ ok: false, message: '密码错误' });
    return;
  }

  const user = {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role as UserRole,
    customerCode: row.customer_code
  };
  const token = signToken(user);

  writeAuditLog({
    operator: user.username,
    role: user.role,
    terminal: (req.headers['x-terminal'] as string) || 'WEB',
    module: '认证登录',
    action: '账号密码登录'
  });

  res.json({ ok: true, data: { token, user, roleLabel: ROLE_LABELS[user.role] } });
});

// 获取当前登录信息
router.get('/me', authenticate, (req, res) => {
  const switcher = db.prepare(`SELECT setting_value FROM system_settings WHERE setting_key = 'demo_role_switcher_enabled'`).get() as
    | { setting_value: string }
    | undefined;
  res.json({
    ok: true,
    data: {
      user: req.user,
      roleLabel: ROLE_LABELS[req.user!.role],
      demoRoleSwitcherEnabled: switcher?.setting_value !== 'false'
    }
  });
});

// 开发/演示快捷切号（受系统配置 demo_role_switcher_enabled 控制，正式上线可一键关闭）
router.post('/switch-role', authenticate, (req, res) => {
  const switcher = db.prepare(`SELECT setting_value FROM system_settings WHERE setting_key = 'demo_role_switcher_enabled'`).get() as
    | { setting_value: string }
    | undefined;
  if (switcher?.setting_value === 'false') {
    res.status(403).json({ ok: false, message: '快捷切换角色功能已在系统设置中关闭，请手动登出后切换账号' });
    return;
  }

  const { username } = req.body || {};
  const target = db
    .prepare('SELECT id, username, display_name, role, customer_code, enabled FROM users WHERE username = ? AND enabled = 1')
    .get(String(username || '').trim()) as any;
  if (!target) {
    res.status(404).json({ ok: false, message: '目标测试账号不存在' });
    return;
  }

  const nextUser = {
    id: target.id,
    username: target.username,
    displayName: target.display_name,
    role: target.role as UserRole,
    customerCode: target.customer_code
  };
  const token = signToken(nextUser);

  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '认证登录',
    action: '演示快捷切换角色',
    beforeValue: req.user!.username,
    afterValue: nextUser.username
  });

  res.json({ ok: true, data: { token, user: nextUser, roleLabel: ROLE_LABELS[nextUser.role] } });
});

// 获取与更新系统设置（仅系统管理员）
router.get('/settings', authenticate, (_req, res) => {
  const rows = db.prepare('SELECT setting_key, setting_value, description, updated_at FROM system_settings ORDER BY setting_key').all();
  res.json({ ok: true, data: rows });
});

router.put('/settings/:key', authenticate, requireRoles('ADMIN'), (req, res) => {
  const key = String(req.params.key);
  const { value } = req.body || {};
  if (key === 'costing_method') {
    res.status(400).json({ ok: false, message: '财务成本计价法（移动加权平均）已在开发前冻结，禁止运行期变更' });
    return;
  }
  const existing = db.prepare('SELECT setting_value FROM system_settings WHERE setting_key = ?').get(key) as any;
  if (!existing) {
    res.status(404).json({ ok: false, message: '配置项不存在' });
    return;
  }
  db.prepare('UPDATE system_settings SET setting_value = ?, updated_at = ? WHERE setting_key = ?').run(String(value), nowIso(), key);
  writeAuditLog({
    operator: req.user!.username,
    role: req.user!.role,
    module: '系统设置',
    action: `修改参数 ${key}`,
    beforeValue: existing.setting_value,
    afterValue: String(value)
  });
  res.json({ ok: true, message: '系统参数已更新' });
});

// 一键清空业务数据（重置为空仓）或重新载入演示数据（仅系统管理员）
router.post('/reset-warehouse', authenticate, requireRoles('ADMIN'), (req, res) => {
  const { mode } = req.body || {};
  if (mode === 'DEMO') {
    seedDemoData(true);
    res.json({ ok: true, message: '已重置并载入手机壳全场景演示数据' });
  } else {
    resetToEmptyWarehouse(req.user!.username);
    res.json({ ok: true, message: '已清空所有演示业务数据并重置为空仓（保留 7 大库区与账号）' });
  }
});

export default router;
