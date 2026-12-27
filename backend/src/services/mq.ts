import crypto from 'crypto';
import { db, nowIso } from '../db/connection';

/**
 * 轻量持久化 MQ 事件与死信告警（对应文档 ADR-004：订单通知出库走消息队列 + 幂等 + 失败进死信队列）
 */
export function publishEvent(params: {
  eventType: string;
  bizKey: string;
  payload: unknown;
  consumer: () => void;
}): { eventId: string; status: 'PROCESSED' | 'DLQ'; duplicated?: boolean; error?: string } {
  const existing = db
    .prepare('SELECT event_id, status FROM mq_event WHERE event_type = ? AND biz_key = ?')
    .get(params.eventType, params.bizKey) as { event_id: string; status: string } | undefined;

  if (existing && existing.status === 'PROCESSED') {
    return { eventId: existing.event_id, status: 'PROCESSED', duplicated: true };
  }

  const eventId = existing ? existing.event_id : `EVT-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const payloadStr = JSON.stringify(params.payload);

  if (!existing) {
    db.prepare(`
      INSERT INTO mq_event (event_id, event_type, biz_key, payload, status, retry_count, created_at)
      VALUES (?, ?, ?, ?, 'PENDING', 0, ?)
    `).run(eventId, params.eventType, params.bizKey, payloadStr, nowIso());
  }

  const maxRetries = 3;
  let lastError = '';
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      params.consumer();
      db.prepare(`
        UPDATE mq_event SET status = 'PROCESSED', retry_count = ?, error_msg = '', processed_at = ?
        WHERE event_id = ?
      `).run(attempt - 1, nowIso(), eventId);
      return { eventId, status: 'PROCESSED' };
    } catch (err: any) {
      lastError = err?.message || String(err);
      db.prepare('UPDATE mq_event SET retry_count = ?, error_msg = ? WHERE event_id = ?').run(attempt, lastError, eventId);
    }
  }

  // 超过重试次数进入死信队列（DLQ）告警，绝不静默丢弃
  db.prepare(`UPDATE mq_event SET status = 'DLQ', error_msg = ?, processed_at = ? WHERE event_id = ?`).run(
    lastError,
    nowIso(),
    eventId
  );
  return { eventId, status: 'DLQ', error: lastError };
}
