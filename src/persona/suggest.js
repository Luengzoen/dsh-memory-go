// 人格吸纳：global 库的 confirmed pref 达到 PERSONA_SUGGEST_MIN 时生成一条建议条。
// 只产出 UI 数据，不落盘；落盘走 persona/files.js 的 appendPersonaLine，需人工确认。

import { PERSONA_SUGGEST_MIN } from '../const.js';
import { confirmedPrefs } from '../store/feedback.js';

/**
 * 生成建议条。没有足够证据时返回 null。
 *
 * @param {import('../store/db.js').MemoryDb} globalDb
 * @param {object} [opts]
 * @param {number} [opts.min]
 * @returns {{
 *   target: 'IDENTITY'|'USER',
 *   suggestion: string,
 *   evidence: string[],
 *   sources: {id: string, claim: string}[],
 * } | null}
 */
export function buildSuggestion(globalDb, opts = {}) {
  const min = opts.min ?? PERSONA_SUGGEST_MIN;
  if (!globalDb || globalDb.closed) return null;
  let rows = [];
  try {
    rows = confirmedPrefs(globalDb, min);
  } catch {
    return null;
  }
  if (rows.length < min) return null;

  const picked = rows.slice(0, min);
  const claims = picked.map((r) => String(r.claim).replace(/[。.!！；;]+$/u, ''));

  // 说话方式类 → IDENTITY，其余 → USER；命中过半即归 IDENTITY
  const styleRe = /(中文|英文|语言|回复|回答|说话|语气|格式|长度|简洁|简短|详细|标点|代码|命令|单位|字体|排版)/;
  const styleScore = claims.filter((c) => styleRe.test(c)).length;
  const target = styleScore >= Math.ceil(claims.length / 2) ? 'IDENTITY' : 'USER';

  const suggestion = clampLines(claims.join('；'), 3, 120);
  return {
    target,
    suggestion,
    evidence: picked.map((r) => String(r.id)),
    sources: picked.map((r) => ({ id: String(r.id), claim: String(r.claim) })),
  };
}

/**
 * 压到 ≤ maxLines 行、≤ maxChars 字。
 *
 * @param {string} text
 * @param {number} maxLines
 * @param {number} maxChars
 * @returns {string}
 */
function clampLines(text, maxLines, maxChars) {
  const lines = String(text)
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .slice(0, maxLines);
  let out = lines.join('\n');
  const chars = Array.from(out);
  if (chars.length > maxChars) out = `${chars.slice(0, maxChars - 1).join('')}…`;
  return out;
}
