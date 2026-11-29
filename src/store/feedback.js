// 反馈：记录记忆是否被采纳，作为排序分输入，不参与删除决策。

import { nowIso } from '../score/rank.js';

/** @typedef {'confirmed'|'refuted'|'ignored'} Signal */

/** 记一条反馈。
 *  @param {import('./db.js').MemoryDb} db
 *  @param {string} factId
 *  @param {Signal} signal
 *  @param {string} [note]
 *  @returns {boolean} fact 存在并已写入为 true，否则不写入并返回 false */
export function addFeedback(db, factId, signal, note = '') {
  const row = db.get(`SELECT id FROM fact WHERE id = ?`, factId);
  if (!row) return false;
  db.run(
    `INSERT INTO feedback (fact_id, at, signal, note) VALUES (?, ?, ?, ?)`,
    factId,
    nowIso(),
    signal,
    note,
  );
  return true;
}

/** 某个 fact 的反馈计数，未出现过的 signal 计 0。
 *  @param {import('./db.js').MemoryDb} db
 *  @param {string} factId
 *  @returns {{confirmed: number, refuted: number, ignored: number}} */
export function feedbackStats(db, factId) {
  const out = { confirmed: 0, refuted: 0, ignored: 0 };
  const rows = db.all(
    `SELECT signal, COUNT(*) AS n FROM feedback WHERE fact_id = ? GROUP BY signal`,
    factId,
  );
  for (const r of rows) {
    const k = String(r.signal);
    if (k === 'confirmed' || k === 'refuted' || k === 'ignored') out[k] = Number(r.n) || 0;
  }
  return out;
}

/** 带 confirmed 反馈的 global pref，用于人格吸纳建议。
 *  @param {import('./db.js').MemoryDb} db
 *  @param {number} minCount 命中条数下限
 *  @returns {any[]} 每条含 confirmed_n 列；命中条数少于 minCount 时返回空数组 */
export function confirmedPrefs(db, minCount) {
  const rows = db.all(
    `SELECT f.*, COUNT(fb.rowid) AS confirmed_n
       FROM fact f
       JOIN feedback fb ON fb.fact_id = f.id AND fb.signal = 'confirmed'
      WHERE f.status = 'active' AND f.kind = 'pref' AND f.scope = 'global'
      GROUP BY f.id
      HAVING confirmed_n > 0
      ORDER BY f.used DESC, f.rowid DESC`,
  );
  return rows.length >= minCount ? rows : [];
}
