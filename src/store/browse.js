// 记忆库巡检：只读打开 `.dsh/memory/*.db`，列出表、列、分页取行。
//
// 三条硬约束：
//   1. 绝不复用 openDb()——它会跑 migrate() 与 journal_mode=WAL，都是写操作；
//   2. 连接一律 readOnly + query_only，本模块不提供任何写入口；
//   3. 表名/列名只从当前库的 pragma 结果里取，客户端传进来的名字必须先命中白名单。

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { BROWSE_CELL_MAX, BROWSE_PAGE, BROWSE_PAGE_MAX, DB_FILE } from '../const.js';
import { loadSqlite } from './db.js';

/** 巡检目录（相对项目根）。 */
const MEMORY_DIR = ['.dsh', 'memory'];

/** 形状校验的锚点表：有 fact 表才认作记忆库。 */
const SIGNATURE_TABLE = 'fact';

/** 导航里的固定顺序：事实在前，其余按字母。 */
const TABLE_ORDER = ['fact', 'snapshot', 'feedback', 'meta'];

/**
 * 双引号标识符；调用方必须已经过白名单校验。
 *
 * @param {string} name
 * @returns {string}
 */
function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * 单元格取值：NULL 单独标记，其余转成字符串并按上限截断。
 *
 * @param {unknown} value
 * @returns {{v: string|null, t: boolean}}
 */
function cell(value) {
  if (value === null || value === undefined) return { v: null, t: false };
  let text;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'bigint') text = value.toString();
  else if (value instanceof Uint8Array) text = `<blob ${value.byteLength} B>`;
  else text = String(value);
  if (text.length <= BROWSE_CELL_MAX) return { v: text, t: false };
  return { v: text.slice(0, BROWSE_CELL_MAX), t: true };
}

/**
 * 巡检一个记忆库目录。连接按路径缓存，close() 统一关。
 */
export class MemoryBrowser {
  /** @param {{projectRoot: string}} opts */
  constructor({ projectRoot }) {
    this.projectRoot = projectRoot;
    this.dir = join(projectRoot, ...MEMORY_DIR);
    /** @type {Map<string, import('node:sqlite').DatabaseSync>} */
    this.conns = new Map();
    /** @type {Map<string, string[]>} 每个库的表白名单 */
    this.tableCache = new Map();
  }

  /**
   * 目录变了（换项目）时改根目录并丢掉旧连接。
   *
   * @param {string} projectRoot
   */
  moveTo(projectRoot) {
    if (projectRoot === this.projectRoot) return;
    this.close();
    this.projectRoot = projectRoot;
    this.dir = join(projectRoot, ...MEMORY_DIR);
  }

  /**
   * 只读打开一个库；已开过就复用。
   *
   * @param {string} path
   * @returns {Promise<import('node:sqlite').DatabaseSync>}
   */
  async open(path) {
    const hit = this.conns.get(path);
    if (hit) return hit;
    const { DatabaseSync } = await loadSqlite();
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
      raw.exec('PRAGMA busy_timeout = 3000');
      // 双保险：即使某条语句写错了，这个连接也拒绝任何写。
      raw.exec('PRAGMA query_only = ON');
    } catch {
      // PRAGMA 失败不影响读取，继续用
    }
    this.conns.set(path, raw);
    return raw;
  }

  /** 关掉全部连接。 */
  close() {
    for (const conn of this.conns.values()) {
      try {
        conn.close();
      } catch {
        // 连接已失效
      }
    }
    this.conns.clear();
    this.tableCache.clear();
  }

  /**
   * 目录里的记忆库清单，分组给左导航。
   *
   * 组：project（project.db）、local（local.db）、other（其余通过形状校验的 .db）。
   * 一般只有前两组；other 非空说明这个目录里还有别的记忆库。
   *
   * @returns {Promise<{ok: true, dir: string, groups: {key: string, files: {key: string, name: string}[]}[]}
   *   | {ok: false, message: string}>}
   */
  async databases() {
    if (!existsSync(this.dir)) return { ok: true, dir: this.dir, groups: [] };

    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }

    /** @type {{key: string, name: string}[]} */
    const found = [];
    for (const name of names.slice().sort()) {
      if (!name.endsWith('.db')) continue;
      const abs = join(this.dir, name);
      let stat;
      try {
        stat = statSync(abs);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      if (!(await this.isMemoryDb(abs))) continue;
      found.push({ key: name, name });
    }

    /** @type {{key: string, files: {key: string, name: string}[]}[]} */
    const groups = [];
    const byName = (n) => found.find((f) => f.name === n) ?? null;
    const project = byName(DB_FILE.project);
    const local = byName(DB_FILE.local);
    const rest = found.filter((f) => f !== project && f !== local);

    if (project) groups.push({ key: 'project', files: [project] });
    if (local) groups.push({ key: 'local', files: [local] });
    if (rest.length > 0) groups.push({ key: 'other', files: rest });

    return { ok: true, dir: this.dir, groups };
  }

  /**
   * 形状校验：有 fact 表且能查 sqlite_master，才算记忆库。
   *
   * @param {string} path
   * @returns {Promise<boolean>}
   */
  async isMemoryDb(path) {
    try {
      const conn = await this.open(path);
      const row = conn
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(SIGNATURE_TABLE);
      return row !== undefined;
    } catch {
      this.conns.delete(path);
      return false;
    }
  }

  /**
   * 解析 db 键到绝对路径；只认巡检目录里的 `.db` 文件名。
   *
   * @param {string} key 文件名，例如 'project.db'
   * @returns {string|null}
   */
  resolve(key) {
    const name = String(key ?? '');
    if (name === '' || name.includes('/') || name.includes('\\') || name.includes('..')) return null;
    if (!name.endsWith('.db')) return null;
    const abs = join(this.dir, name);
    return existsSync(abs) ? abs : null;
  }

  /**
   * 库里的真实表（不含虚表与 FTS 影子表）。
   *
   * @param {string} key
   * @returns {Promise<{ok: true, tables: {name: string, rows: number}[]} | {ok: false, message: string}>}
   */
  async tables(key) {
    const path = this.resolve(key);
    if (!path) return { ok: false, message: `没有这个库：${key}` };
    try {
      const conn = await this.open(path);
      // pragma_table_list 的 type：table / view / virtual / shadow；只收 table。
      const rows = conn
        .prepare(
          `SELECT name FROM pragma_table_list
            WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
            ORDER BY name`,
        )
        .all();
      const names = rows.map((r) => String(r.name));
      this.tableCache.set(path, names);

      const rank = (n) => {
        const i = TABLE_ORDER.indexOf(n);
        return i === -1 ? TABLE_ORDER.length : i;
      };
      const ordered = names.slice().sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

      const tables = ordered.map((name) => {
        let count = 0;
        try {
          count = Number(conn.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(name)}`).get()?.n) || 0;
        } catch {
          count = -1;
        }
        return { name, rows: count };
      });
      return { ok: true, tables };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * 表结构 + 分页取行。
   *
   * 分页用 rowid 锚点：首页 anchor=null 取最新 limit 行；翻旧页把上一页末行的
   * rowid 当 anchor，窗口只会往老走，新写入的行永远留在锚点之上。WITHOUT ROWID
   * 的表没有稳定锚点，退化成 OFFSET（mode='offset'）。
   *
   * @param {string} key
   * @param {string} table
   * @param {{limit?: number, anchor?: number|string|null, offset?: number}} [opts]
   * @returns {Promise<any>}
   */
  async page(key, table, opts = {}) {
    const path = this.resolve(key);
    if (!path) return { ok: false, message: `没有这个库：${key}` };
    const want = String(table ?? '');

    const limit = Math.min(
      BROWSE_PAGE_MAX,
      Math.max(1, Number.parseInt(String(opts.limit ?? BROWSE_PAGE), 10) || BROWSE_PAGE),
    );
    const offset = Math.max(0, Number.parseInt(String(opts.offset ?? 0), 10) || 0);
    const anchorRaw = opts.anchor;
    const anchor =
      anchorRaw === null || anchorRaw === undefined || anchorRaw === ''
        ? null
        : Number.parseInt(String(anchorRaw), 10);
    const useAnchor = anchor !== null && Number.isFinite(anchor);

    try {
      const conn = await this.open(path);
      // 白名单：表名必须是这个库里真实存在的表
      let names = this.tableCache.get(path);
      if (!names) {
        const listed = await this.tables(key);
        names = listed.ok ? listed.tables.map((t) => t.name) : [];
      }
      if (!names.includes(want)) return { ok: false, message: `没有这张表：${want}` };

      const quoted = quoteIdent(want);
      const info = conn.prepare(`SELECT * FROM pragma_table_xinfo(?)`).all(want);
      const columns = info.map((c) => ({
        name: String(c.name),
        type: String(c.type ?? ''),
        pk: Number(c.pk) || 0,
      }));

      const meta = conn
        .prepare(`SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?`)
        .get(want);
      const withoutRowid = Number(meta?.wr) === 1;

      const total = Number(conn.prepare(`SELECT COUNT(*) AS n FROM ${quoted}`).get()?.n) || 0;

      /** @type {any[]} */
      let rows = [];
      const mode = withoutRowid ? 'offset' : 'rowid';
      let nextAnchor = null;
      let prevAnchor = null;
      let topAnchor = null;
      let newer = 0;
      let hasOlder = false;

      if (mode === 'rowid') {
        const select = `SELECT rowid AS "__rowid", * FROM ${quoted}`;
        rows = useAnchor
          ? conn.prepare(`${select} WHERE rowid <= ? ORDER BY rowid DESC LIMIT ?`).all(anchor, limit)
          : conn.prepare(`${select} ORDER BY rowid DESC LIMIT ?`).all(limit);

        if (rows.length > 0) {
          const first = Number(rows[0].__rowid);
          const last = Number(rows[rows.length - 1].__rowid);
          // 本页顶行的 rowid：重取同一窗口就用它当锚点，位置一格不动。
          topAnchor = first;
          const below = conn
            .prepare(`SELECT rowid AS r FROM ${quoted} WHERE rowid < ? ORDER BY rowid DESC LIMIT 1`)
            .get(last);
          hasOlder = below !== undefined;
          nextAnchor = hasOlder ? Number(below.r) : null;
          const above = conn
            .prepare(`SELECT rowid AS r FROM ${quoted} WHERE rowid > ? ORDER BY rowid ASC LIMIT 1`)
            .get(first);
          prevAnchor = above === undefined ? null : Number(above.r);
          // 窗口之上有多少行：第 1 页就是「新增了几条」，后面几页是同口径的变动数。
          newer = Number(conn.prepare(`SELECT COUNT(*) AS n FROM ${quoted} WHERE rowid > ?`).get(first)?.n) || 0;
        }
      } else {
        // WITHOUT ROWID：没有稳定锚点，退化成 OFFSET，按全部列排序。
        const order = columns.map((c) => quoteIdent(c.name)).join(', ');
        rows = conn
          .prepare(`SELECT * FROM ${quoted} ORDER BY ${order} LIMIT ? OFFSET ?`)
          .all(limit, offset);
        hasOlder = offset + rows.length < total;
      }

      const cells = rows.map((row) => {
        const out = [];
        if (mode === 'rowid') out.push(cell(row.__rowid));
        for (const c of columns) out.push(cell(row[c.name]));
        return out;
      });

      return {
        ok: true,
        db: key,
        table: want,
        mode,
        columns,
        rowidColumn: mode === 'rowid',
        rows: cells,
        total,
        limit,
        anchor: useAnchor ? anchor : null,
        topAnchor,
        nextAnchor,
        prevAnchor,
        newer,
        hasOlder,
        offset,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * 跨进程变更探针：只反映其它连接的提交，不会因本连接自己的读而变。
   *
   * @param {string} key
   * @returns {Promise<number|null>}
   */
  async dataVersion(key) {
    const path = this.resolve(key);
    if (!path) return null;
    try {
      const conn = await this.open(path);
      const row = conn.prepare('PRAGMA data_version').get();
      const value = Number(Object.values(row ?? {})[0]);
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }
}
