import { db, todayCompactStr } from '../db/connection';

/**
 * 统一单据编号规则（文档 3.3）：类型前缀 + YYYYMMDD + 4 位自增序号
 * 例如：RK-20261227-0001, CK-20261227-0001, XH-20261227-0001, PD-..., YK-..., FJ-..., DD-...
 */
export function nextDocNo(prefix: string): string {
  const datePart = todayCompactStr();
  const seqKey = `${prefix}-${datePart}`;
  const row = db.prepare('SELECT current_val FROM doc_seq WHERE seq_key = ?').get(seqKey) as { current_val: number } | undefined;
  let nextVal = 1;
  if (!row) {
    db.prepare('INSERT INTO doc_seq (seq_key, current_val) VALUES (?, ?)').run(seqKey, 1);
  } else {
    nextVal = row.current_val + 1;
    db.prepare('UPDATE doc_seq SET current_val = ? WHERE seq_key = ?').run(nextVal, seqKey);
  }
  return `${prefix}-${datePart}-${String(nextVal).padStart(4, '0')}`;
}
