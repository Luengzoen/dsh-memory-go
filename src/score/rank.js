// 排序分：W.usage·norm(hits + 3·used) + W.recency·recency + W.confidence·confidence
// + W.verified·verified，再乘 KIND_WEIGHT；norm(x) = x/(x+5)，recency = 0.5^(age_days / 半衰期)。
// 只决定排序，不触发任何删除或归档。

import { KIND_WEIGHT, RECENCY_HALF_LIFE_DAYS, W } from '../const.js';

/**
 * 当前时间的 ISO 串。
 * @returns {string}
 */
export function nowIso() {
  return new Date().toISOString();
}

/**
 * @param {string} iso
 * @returns {number} 毫秒时间戳；空串或非法返回 NaN
 */
export function parseIso(iso) {
  if (typeof iso !== 'string' || iso === '') return Number.NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : Number.NaN;
}

/**
 * 两条时间取较晚的一个（都非法时返回 NaN）。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function laterOf(a, b) {
  const ta = parseIso(a);
  const tb = parseIso(b);
  if (Number.isNaN(ta)) return tb;
  if (Number.isNaN(tb)) return ta;
  return Math.max(ta, tb);
}

/**
 * 距今天数（可为小数的负值表示未来时间）。
 *
 * @param {string} iso
 * @param {number} [nowMs]
 * @returns {number}
 */
export function ageDays(iso, nowMs = Date.now()) {
  const t = parseIso(iso);
  if (Number.isNaN(t)) return Number.POSITIVE_INFINITY;
  return (nowMs - t) / 86_400_000;
}

/**
 * 平滑：x / (x + 5)。
 * @param {number} x
 * @returns {number}
 */
export function norm(x) {
  const v = Number.isFinite(x) && x > 0 ? x : 0;
  return v / (v + 5);
}

/**
 * 时间衰减：半衰期 RECENCY_HALF_LIFE_DAYS 天。
 * @param {string} iso
 * @param {number} [nowMs]
 * @returns {number}
 */
export function recency(iso, nowMs = Date.now()) {
  const days = ageDays(iso, nowMs);
  if (!Number.isFinite(days)) return 0;
  const d = Math.max(0, days);
  return 0.5 ** (d / RECENCY_HALF_LIFE_DAYS);
}

/**
 * 一行「事实」形状记录的排序分。
 *
 * @param {{
 *   hits?: number, used?: number, confidence?: number,
 *   created_at?: string, verified_at?: string, last_hit_at?: string,
 *   kind?: string,
 * }} row
 * @param {number} [nowMs]
 * @returns {number}
 */
export function scoreOf(row, nowMs = Date.now()) {
  const usage = norm((Number(row.hits) || 0) + 3 * (Number(row.used) || 0));
  // recency 取 last_hit_at 与 created_at 中较晚者
  const stampMs = laterOf(row.last_hit_at || '', row.created_at || '');
  const rec = Number.isFinite(stampMs)
    ? 0.5 ** (Math.max(0, (nowMs - stampMs) / 86_400_000) / RECENCY_HALF_LIFE_DAYS)
    : 0;
  const conf = Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : 0.6;
  const verified = row.verified_at ? 1 : 0;
  const base =
    W.usage * usage + W.recency * rec + W.confidence * conf + W.verified * verified;
  const kw = KIND_WEIGHT[row.kind] ?? 1;
  return base * kw;
}

/**
 * 按 score 降序排；同分用 created_at 新的在前，再用 id 做稳定兜底。
 *
 * @template T
 * @param {T[]} rows
 * @param {(row: T) => number} [nowMsOrGetter]
 * @param {number} [nowMs]
 * @returns {(T & {score: number, age_days: number})[]}
 */
export function rankRows(rows, nowMs = Date.now()) {
  const scored = rows.map((row) => ({
    ...row,
    score: round3(scoreOf(row, nowMs)),
    age_days: round3(ageDays(row.last_hit_at || row.created_at || '', nowMs)),
  }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ta = parseIso(a.created_at || '');
    const tb = parseIso(b.created_at || '');
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return String(a.id).localeCompare(String(b.id));
  });
  return scored;
}

/**
 * @param {number} n
 * @returns {number}
 */
function round3(n) {
  return Math.round(n * 1000) / 1000;
}
