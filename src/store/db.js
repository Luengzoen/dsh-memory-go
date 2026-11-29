// DB 打开 / PRAGMA / 迁移 / close；SQLite 调用集中在本文件。

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { SCHEMA_VERSION } from '../const.js';
import { MIGRATIONS } from './schema.js';

/** @param {boolean} [filtered] @returns {{filtered: boolean}} */
function withSqliteImportedWarning(filtered = true) {
  return { filtered };
}

let sqliteModulePromise = null;

/** @returns {Promise<typeof import('node:sqlite')>} @throws {Error} Node 未提供 node:sqlite 时抛出 */
export async function loadSqlite() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import('node:sqlite').catch((err) => {
      sqliteModulePromise = null;
      throw new Error(
        `当前 Node ${process.versions.node} 不提供 node:sqlite（需要 ≥ 22.5）：${err.message}`,
      );
    });
  }
  return sqliteModulePromise;
}

/** 打开库并跑完迁移。
 *  @param {string} path SQLite 文件路径（`file:` 或 `:memory:` 也可）
 *  @param {object} [opts]
 *  @param {(db: import('node:sqlite').DatabaseSync) => void} [opts.afterOpen] 迁移后收到原始连接
 *  @returns {Promise<MemoryDb>} */
export async function openDb(path, opts = {}) {
  const { DatabaseSync } = await loadSqlite();
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

  const raw = new DatabaseSync(path);
  raw.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous  = NORMAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;
  `);

  const db = new MemoryDb(path, raw);
  migrate(db);
  if (typeof opts.afterOpen === 'function') opts.afterOpen(raw);
  return db;
}

/** 连接包装：固定 exec / prepare / 事务 / close 的用法。 */
export class MemoryDb {
  constructor(path, raw) {
    this.path = path;
    this.raw = raw;
    this.closed = false;
    this.warningFiltered = withSqliteImportedWarning();
  }

  /** @param {string} sql */
  exec(sql) {
    this.raw.exec(sql);
  }

  /** @param {string} sql @returns {import('node:sqlite').StatementSync} */
  prepare(sql) {
    return this.raw.prepare(sql);
  }

  /**
   * BEGIN IMMEDIATE … COMMIT，异常回滚。
   *
   * @template T
   * @param {(db: MemoryDb) => T} fn
   * @returns {T} fn 的返回值
   * @throws 原样抛出 fn 的错误
   */
  tx(fn) {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const out = fn(this);
      this.raw.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // 回滚失败不改变抛出的错误
      }
      throw err;
    }
  }

  /** 只读游标：`all()` 返回普通对象数组（非 null prototype）。 */
  all(sql, ...params) {
    const rows = this.prepare(sql).all(...params);
    return rows.map((r) => ({ ...r }));
  }

  /** 单行或 undefined。 */
  get(sql, ...params) {
    const row = this.prepare(sql).get(...params);
    return row === undefined ? undefined : { ...row };
  }

  /** 写一行，返回 {changes, lastInsertRowid}。 */
  run(sql, ...params) {
    return this.prepare(sql).run(...params);
  }

  /** 幂等：已关闭或连接不可用时直接返回，不抛错。 */
  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.raw.close();
    } catch {
      // 连接已失效
    }
  }
}

/** 逐版本执行 MIGRATIONS，每步一个事务，失败则 meta.schema_version 不前进。
 *  @param {MemoryDb} db
 *  @returns {number} 迁移后的 schema 版本 */
export function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  const row = db.get(`SELECT v FROM meta WHERE k = 'schema_version'`);
  const current = row ? Number.parseInt(String(row.v), 10) || 0 : 0;
  if (current >= SCHEMA_VERSION) return current;

  for (const step of MIGRATIONS) {
    if (step.version <= current) continue;
    db.tx((tx) => {
      step.up(tx);
      tx.run(
        `INSERT INTO meta (k, v) VALUES ('schema_version', ?)
         ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
        String(step.version),
      );
    });
  }
  return SCHEMA_VERSION;
}

/** 探测 FTS5 + trigram 子串检索是否可用，供 doctor 与状态行判红。
 *  @returns {Promise<{ok: boolean, reason?: string}>} 不可用时 reason 说明原因 */
export async function probeFts5() {
  let db = null;
  try {
    db = await openDb(':memory:');
    db.exec(`CREATE VIRTUAL TABLE probe USING fts5(body, tokenize="trigram")`);
    db.run(`INSERT INTO probe (body) VALUES (?)`, '中文子串检索');
    const hit = db.get(`SELECT rowid FROM probe WHERE probe MATCH ?`, '子串检');
    return hit ? { ok: true } : { ok: false, reason: 'trigram 索引建起来了但查不到子串' };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    db?.close();
  }
}
