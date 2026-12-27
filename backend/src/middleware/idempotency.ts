import { Request, Response, NextFunction } from 'express';
import { db, nowIso } from '../db/connection';

/**
 * 写接口幂等去重中间件（文档 6.1 统一约定）：
 * 客户端通过请求头 x-idempotency-key 或 body.idemKey 携带业务唯一键，
 * 服务端去重表命中时直接返回原响应，杜绝网络抖动或 PDA 补传导致的重复入库/出库。
 */
export function idempotencyGuard(req: Request, res: Response, next: NextFunction): void {
  const key = (req.headers['x-idempotency-key'] as string) || (req.body && req.body.idemKey);
  if (!key || typeof key !== 'string' || !key.trim()) {
    next();
    return;
  }

  const normalizedKey = `${req.method}:${req.baseUrl}${req.path}:${key.trim()}`;
  const existing = db
    .prepare('SELECT response_json FROM idempotency_key WHERE idem_key = ?')
    .get(normalizedKey) as { response_json: string } | undefined;

  if (existing) {
    try {
      const cached = JSON.parse(existing.response_json);
      res.setHeader('X-Idempotent-Replayed', 'true');
      res.status(200).json({ ...cached, idempotentReplay: true });
      return;
    } catch {
      // fall through
    }
  }

  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      try {
        db.prepare(
          'INSERT OR IGNORE INTO idempotency_key (idem_key, endpoint, response_json, created_at) VALUES (?, ?, ?, ?)'
        ).run(normalizedKey, `${req.method} ${req.originalUrl}`, JSON.stringify(body), nowIso());
      } catch {
        // ignore duplicate race
      }
    }
    return origJson(body);
  }) as typeof res.json;

  next();
}
