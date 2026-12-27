import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(__dirname, '../../data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'erp.sqlite');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 8000;');

let txDepth = 0;

/**
 * 写事务封装：最外层使用 BEGIN IMMEDIATE 抢占 SQLite 写锁，
 * 配合乐观锁 version 校验，彻底消除高并发下单/上架/移库超卖风险。
 * 支持嵌套调用（使用 SAVEPOINT）。
 */
export function runInTransaction<T>(fn: () => T): T {
  const isRoot = txDepth === 0;
  const spName = `sp_${txDepth}`;
  if (isRoot) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT ${spName}`);
  }
  txDepth++;
  try {
    const result = fn();
    txDepth--;
    if (isRoot) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE SAVEPOINT ${spName}`);
    }
    return result;
  } catch (err) {
    txDepth--;
    if (isRoot) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
    } else {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      } catch {
        // ignore savepoint rollback error
      }
    }
    throw err;
  }
}

export function nowIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function todayDateStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayCompactStr(): string {
  return todayDateStr().replace(/-/g, '');
}
