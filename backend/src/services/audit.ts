import { db, nowIso } from '../db/connection';

export interface AuditEntry {
  operator: string;
  role: string;
  terminal?: string;
  module: string;
  action: string;
  docNo?: string;
  beforeValue?: unknown;
  afterValue?: unknown;
}

export function writeAuditLog(entry: AuditEntry): void {
  const serialize = (val: unknown): string => {
    if (val === undefined || val === null) return '';
    if (typeof val === 'string') return val;
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  };

  db.prepare(`
    INSERT INTO operation_log (operator, role, terminal, module, action, doc_no, before_value, after_value, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.operator,
    entry.role,
    entry.terminal || 'WEB',
    entry.module,
    entry.action,
    entry.docNo || '',
    serialize(entry.beforeValue),
    serialize(entry.afterValue),
    nowIso()
  );
}
