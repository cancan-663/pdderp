import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { db } from '../db/connection';

export const JWT_SECRET = process.env.ERP_JWT_SECRET || 'pdd-phonecase-erp-secret-2026';

export type UserRole =
  | 'ADMIN'
  | 'SUPERVISOR'
  | 'RECEIVER'
  | 'PICKER'
  | 'COUNTER'
  | 'SALES_CS'
  | 'FINANCE'
  | 'CUSTOMER';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  customerCode: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      terminal?: string;
    }
  }
}

export function signToken(user: AuthUser): string {
  return jwt.sign(user, JWT_SECRET, { expiresIn: '24h' });
}

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  req.terminal = (req.headers['x-terminal'] as string) || 'WEB';

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ ok: false, message: '未登录或登录已过期，请先登录' });
    return;
  }

  const token = authHeader.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthUser;
    const row = db
      .prepare('SELECT id, username, display_name, role, customer_code, enabled FROM users WHERE id = ?')
      .get(decoded.id) as
      | { id: number; username: string; display_name: string; role: UserRole; customer_code: string | null; enabled: number }
      | undefined;

    if (!row || row.enabled !== 1) {
      res.status(401).json({ ok: false, message: '账号不存在或已被禁用' });
      return;
    }

    req.user = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      customerCode: row.customer_code
    };
    next();
  } catch {
    res.status(401).json({ ok: false, message: '令牌无效或已过期，请重新登录' });
  }
}

export function requireRoles(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ ok: false, message: '未认证' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        ok: false,
        message: `当前岗位 [${ROLE_LABELS[req.user.role] || req.user.role}] 无权执行此操作`
      });
      return;
    }
    next();
  };
}

export const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: '系统管理员',
  SUPERVISOR: '仓库主管',
  RECEIVER: '收货/上架员',
  PICKER: '拣货员',
  COUNTER: '盘点员',
  SALES_CS: '客服/订单',
  FINANCE: '财务',
  CUSTOMER: '下单客户'
};
