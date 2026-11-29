// 召回：subject 精确命中优先，否则走 FTS5 MATCH 取候选，再按 score 重排、截断。
// 候选上限 CANDIDATES 条；tree:true 时按整支返回，候选上限不变。

import { CANDIDATES, LAYERS, LIMIT_DEFAULT, LIMIT_MAX } from '../const.js';
import { rankRows } from '../score/rank.js';

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

/**
 * @param {string} s
 * @returns {boolean}
 */
export function hasCjk(s) {
  return CJK_RE.test(String(s ?? ''));
}

/**
 * 把 query 转成 FTS5 的 MATCH 串。
 * 含 CJK 时整串作短语（trigram 子串命中）；纯英文按词 AND。
 *
 * @param {string} query
 * @param {'tri'|'unicode'} which
 * @returns {string}
 */
export function toMatchExpr(query, which) {
  const text = String(query ?? '').trim();
  if (text === '') return '';
  if (which === 'tri') {
    // trigram 不接受裸分隔符：整串加引号，内部双引号翻倍
    return `"${text.replace(/"/g, '""')}"`;
  }
  const terms = text
    .split(/[^\p{L}\p{N}_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 1);
  if (terms.length === 0) return '';
  return terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
}

/**
 * @typedef {object} RecallHit
 * @property {string} id
 * @property {string} kind
 * @property {string} scope
 * @property {string} claim
 * @property {string} evidence
 * @property {string} status
 * @property {'L1'|'L2'|'L3'} layer
 * @property {string} parent_id
 * @property {boolean} stale
 * @property {number} score
 * @property {number} age_days
 */

/**
 * 单库召回。tree:true 时不按 limit 截断，候选上限仍为 CANDIDATES。
 *
 * @param {import('../store/db.js').MemoryDb} db
 * @param {object} q
 * @param {string} q.scope 本库对应的 scope（global/project/local）
 * @param {string} [q.query]
 * @param {string} [q.subject]
 * @param {string} [q.kind]
 * @param {string} [q.layer]
 * @param {string} [q.parent]
 * @param {boolean} [q.tree]
 * @param {number} [q.limit]
 * @param {boolean} [q.includeArchived]
 * @param {boolean} [q.includeSuperseded]
 * @param {number} [q.nowMs]
 * @returns {{hits: RecallHit[], total: number, db: import('../store/db.js').MemoryDb}}
 */
export function recallOne(db, q) {
  const nowMs = q.nowMs ?? Date.now();
  const scope = q.scope;
  /** @type {string[]} */
  const statuses = ['active'];
  if (q.includeSuperseded) statuses.push('superseded');
  if (q.includeArchived) statuses.push('archived');
  const statusSql = `f.status IN (${statuses.map(() => '?').join(',')})`;
  /** @type {any[]} */
  const statusParams = [...statuses];

  const layer = typeof q.layer === 'string' && LAYERS.includes(q.layer) ? q.layer : '';
  const parent = typeof q.parent === 'string' ? q.parent.trim() : '';
  const layerSql = layer ? ' AND f.layer = ?' : '';
  const parentSql = parent !== '' ? ' AND f.parent_id = ?' : '';
  /** @type {any[]} */
  const layerParams = layer ? [layer] : [];
  /** @type {any[]} */
  const parentParams = parent !== '' ? [parent] : [];

  const cap = q.tree ? CANDIDATES : (q.limit ?? LIMIT_DEFAULT);

  /**
   * @param {Record<string, unknown>[]} rows
   */
  const finish = (rows) => {
    const ranked = rankRows(rows, nowMs).slice(0, cap);
    return {
      hits: ranked.map((r) => ({
        id: String(r.id),
        kind: String(r.kind),
        scope,
        claim: String(r.claim),
        evidence: String(r.evidence),
        status: String(r.status),
        layer: /** @type {'L1'|'L2'|'L3'} */ (String(r.layer ?? 'L3')),
        parent_id: String(r.parent_id ?? ''),
        stale: Number(r.stale) === 1,
        score: r.score,
        age_days: Number.isFinite(r.age_days) && r.age_days > 0 ? r.age_days : 0,
      })),
      total: countTotal(db, q, statuses),
      db,
    };
  };

  const subject = String(q.subject ?? '').trim();
  if (subject !== '') {
    const rows = db.all(
      `SELECT f.* FROM fact f
       WHERE f.subject = ? AND ${statusSql}${layerSql}${parentSql}
       ORDER BY f.rowid DESC LIMIT ?`,
      subject,
      ...statusParams,
      ...layerParams,
      ...parentParams,
      CANDIDATES,
    );
    return finish(rows);
  }

  const query = String(q.query ?? '').trim();

  if (query === '') {
    const kindSql = q.kind ? ' AND f.kind = ?' : '';
    /** @type {any[]} */
    const params = [...statusParams, ...layerParams, ...parentParams];
    if (q.kind) params.push(q.kind);
    const rows = db.all(
      `SELECT f.* FROM fact f WHERE ${statusSql}${layerSql}${parentSql}${kindSql}
       ORDER BY f.rowid DESC LIMIT ?`,
      ...params,
      CANDIDATES,
    );
    return finish(rows);
  }

  const useTri = hasCjk(query) || Array.from(query).length >= 3;
  const table = useTri ? 'fact_tri' : 'fact_fts';
  const expr = toMatchExpr(query, useTri ? 'tri' : 'unicode');

  if (expr !== '') {
    const kindSql = q.kind ? ' AND f.kind = ?' : '';
    /** @type {any[]} */
    const params = [expr, ...statusParams, ...layerParams, ...parentParams];
    if (q.kind) params.push(q.kind);
    try {
      const rows = db.all(
        `SELECT f.*, bm25(${table}) AS bm FROM ${table} t
         JOIN fact f ON f.rowid = t.rowid
         WHERE ${table} MATCH ? AND ${statusSql}${layerSql}${parentSql}${kindSql}
         ORDER BY bm25(${table}) ASC LIMIT ?`,
        ...params,
        CANDIDATES,
      );
      if (rows.length > 0) return finish(rows);
    } catch {
    }
  }

  const kindSql = q.kind ? ' AND f.kind = ?' : '';
  /** @type {any[]} */
  const likeParams = [`%${query}%`, ...statusParams, ...layerParams, ...parentParams];
  if (q.kind) likeParams.push(q.kind);
  const rows = db.all(
    `SELECT f.* FROM fact f
     WHERE f.claim LIKE ? AND ${statusSql}${layerSql}${parentSql}${kindSql}
     ORDER BY f.rowid DESC LIMIT ?`,
    ...likeParams,
    CANDIDATES,
  );
  return finish(rows);
}

/**
 * 该条件下的总条数（用于 `more: N`）。
 *
 * @param {import('../store/db.js').MemoryDb} db
 * @param {object} q
 * @param {string[]} statuses
 * @returns {number}
 */
function countTotal(db, q, statuses) {
  const statusSql = `status IN (${statuses.map(() => '?').join(',')})`;
  const where = [statusSql];
  /** @type {any[]} */
  const params = [...statuses];
  if (q.kind) {
    where.push('kind = ?');
    params.push(q.kind);
  }
  if (typeof q.layer === 'string' && LAYERS.includes(q.layer)) {
    where.push('layer = ?');
    params.push(q.layer);
  }
  const parent = typeof q.parent === 'string' ? q.parent.trim() : '';
  if (parent !== '') {
    where.push('parent_id = ?');
    params.push(parent);
  }
  const row = db.get(`SELECT COUNT(*) AS n FROM fact WHERE ${where.join(' AND ')}`, ...params);
  return row ? Number(row.n) || 0 : 0;
}

/**
 * 校验 limit：缺省 LIMIT_DEFAULT，上限 LIMIT_MAX，超出返回 E_LIMIT。
 *
 * @param {unknown} limit
 * @returns {{ok: true, value: number} | {ok: false, code: 'E_LIMIT', message: string, hint: string}}
 */
export function checkLimit(limit) {
  if (limit === undefined || limit === null || limit === '') {
    return { ok: true, value: LIMIT_DEFAULT };
  }
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 1) {
    return {
      ok: false,
      code: 'E_LIMIT',
      message: `limit=${JSON.stringify(limit)} 不是正整数`,
      hint: `limit 取 1..${LIMIT_MAX}，缺省 ${LIMIT_DEFAULT}`,
    };
  }
  if (n > LIMIT_MAX) {
    return {
      ok: false,
      code: 'E_LIMIT',
      message: `limit=${n} 超过上限 ${LIMIT_MAX}`,
      hint: `这是防 dump 全库的硬闸；请用 query / subject 收窄，limit 最多 ${LIMIT_MAX}`,
    };
  }
  return { ok: true, value: n };
}

/**
 * 三库合并召回：各自查 → 按 id 去重 → 统一按 score 排 → 截 limit。
 * tree:true 时不截断，但每库仍只取 CANDIDATES 条候选。
 *
 * @param {{global?: import('../store/db.js').MemoryDb, project?: import('../store/db.js').MemoryDb, local?: import('../store/db.js').MemoryDb}} dbs
 * @param {object} q
 * @returns {{hits: RecallHit[], total: number}}
 */
export function recallScoped(dbs, q) {
  const wantAll = q.scope === 'all';
  /** @type {RecallHit[]} */
  const hits = [];
  let total = 0;
  /** @type {[string, import('../store/db.js').MemoryDb|undefined][]} */
  const order = wantAll
    ? [['project', dbs.project], ['global', dbs.global], ['local', dbs.local]]
    : [[q.scope || 'project', dbs[q.scope || 'project']]];

  for (const [scopeName, db] of order) {
    if (!db || db.closed) continue;
    const one = recallOne(db, { ...q, scope: scopeName, limit: CANDIDATES });
    total += one.total;
    hits.push(...one.hits);
  }

  /** @type {Map<string, RecallHit>} */
  const seen = new Map();
  for (const h of hits) if (!seen.has(h.id)) seen.set(h.id, h);
  const merged = [...seen.values()].sort((a, b) => b.score - a.score);
  const cap = q.tree ? merged.length : (q.limit ?? LIMIT_DEFAULT);
  return { hits: merged.slice(0, cap), total };
}
