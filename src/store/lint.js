// 体检：悬空 supersedes、指向不存在文件的 evidence、三层树的结构报告、状态条目保鲜、升级候选。
// 所有报告都只产出候选，不改任何条目状态。

import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { PROMOTE_MIN, STATE_SHELF_DAYS, STALE_DAYS, VOLATILE_IN_SUMMARY } from '../const.js';
import { evidencePathOf } from '../paths/resolve.js';
import { ageDays } from '../score/rank.js';
import { parseSupersedes } from './fact.js';
import { isStaleSummary, leafCount } from './tree.js';

/**
 * @typedef {object} LintResult
 * @property {{fact_id: string, missing: string[]}[]} dangling_supersedes
 * @property {{checked: number, dead: number, unchecked: number, items: {id: string, evidence: string, path: string}[]}} dead_evidence
 * @property {{id: string, claim: string, parent_id: string}[]} empty_branches
 * @property {{id: string, claim: string, parent_id: string, leaf: {id: string, claim: string, age_days: number} | null}[]} single_leaf
 * @property {{id: string, claim: string, parent_id: string, reason: 'stale'|'age', age_days: number}[]} stale_summaries
 * @property {{id: string, claim: string, parent_id: string, hit: string, what: string}[]} volatile_summaries
 * @property {{id: string, claim: string, parent_id: string, age_days: number}[]} aging_state
 * @property {{parent_id: string, kind: string, count: number, ids: string[]}[]} promote_candidates
 * @property {Record<string, number>} counts
 * @property {{unnamed_subject: number, empty_scope_rows: number, unclassified_l3: number, orphan_parents: number}} hygiene
 */

/**
 * @param {import('./db.js').MemoryDb} db
 * @param {object} p
 * @param {string} p.scope
 * @param {string} p.projectRoot
 * @returns {LintResult}
 */
export function lint(db, { scope, projectRoot }) {
  // ① dangling supersedes：supersedes 里指向的 id 不存在
  /** @type {{fact_id: string, missing: string[]}[]} */
  const dangling = [];
  const withSupersedes = db.all(`SELECT id, supersedes FROM fact WHERE supersedes <> ''`);
  const existsStmt = db.prepare(`SELECT 1 AS ok FROM fact WHERE id = ?`);
  for (const row of withSupersedes) {
    const missing = [];
    for (const id of parseSupersedes(row.supersedes)) {
      if (!existsStmt.get(id)) missing.push(id);
    }
    if (missing.length > 0) dangling.push({ fact_id: String(row.id), missing });
  }

  // ② dead evidence：只验文件指针形态
  let checked = 0;
  let dead = 0;
  let unchecked = 0;
  /** @type {{id: string, evidence: string, path: string}[]} */
  const items = [];
  const all = db.all(`SELECT id, evidence FROM fact WHERE status IN ('active','superseded')`);
  for (const row of all) {
    const p = evidencePathOf(String(row.evidence));
    if (!p) {
      unchecked += 1;
      continue;
    }
    checked += 1;
    const abs = isAbsolute(p) ? p : resolve(projectRoot, p);
    if (!existsSync(abs)) {
      dead += 1;
      items.push({ id: String(row.id), evidence: String(row.evidence), path: abs });
    }
  }

  // ③ counts（只报 active）
  const counts = {};
  for (const r of db.all(
    `SELECT scope, COUNT(*) AS n FROM fact WHERE status = 'active' GROUP BY scope`,
  )) {
    counts[String(r.scope)] = Number(r.n) || 0;
  }

  // ④ 卫生：没写 subject 的条目、scope 空值、未归类 L3、父层对不上的孤儿
  const unnamed = db.get(
    `SELECT COUNT(*) AS n FROM fact WHERE status = 'active' AND subject = ''`,
  );
  const emptyScope = db.get(`SELECT COUNT(*) AS n FROM fact WHERE scope = ''`);
  const unclassifiedL3 = db.get(
    `SELECT COUNT(*) AS n FROM fact WHERE status = 'active' AND layer = 'L3' AND parent_id = ''`,
  );
  // 孤儿：parent_id 指向不存在或非 active 的节点
  const orphanRow = db.get(
    `SELECT COUNT(*) AS n FROM fact f
     WHERE f.status = 'active' AND f.layer IN ('L2','L3') AND f.parent_id <> ''
       AND NOT EXISTS (SELECT 1 FROM fact p WHERE p.id = f.parent_id AND p.status = 'active')`,
  );

  // ⑤ 三层树的结构报告
  const nowMs = Date.now();
  const l2Rows = db.all(
    `SELECT * FROM fact WHERE scope = ? AND layer = 'L2' AND status = 'active'
     ORDER BY rowid ASC`,
    scope,
  );

  /** @type {LintResult['empty_branches']} */
  const emptyBranches = [];
  /** @type {LintResult['single_leaf']} */
  const singleLeaf = [];
  /** @type {LintResult['stale_summaries']} */
  const staleSummaries = [];
  /** @type {LintResult['volatile_summaries']} */
  const volatileSummaries = [];

  for (const row of l2Rows) {
    const id = String(row.id);
    const n = leafCount(db, id);
    if (n === 0) {
      emptyBranches.push({ id, claim: String(row.claim), parent_id: String(row.parent_id) });
    }
    if (n === 1) {
      const leaf = db.get(
        `SELECT id, claim, last_hit_at, created_at FROM fact
         WHERE parent_id = ? AND layer = 'L3' AND status = 'active' LIMIT 1`,
        id,
      );
      const stamp = String(leaf?.last_hit_at ?? '') || String(leaf?.created_at ?? '');
      const age = ageDays(stamp, nowMs);
      // 超过 STALE_DAYS 没被 recall 才报
      if (Number.isFinite(age) && age > STALE_DAYS) {
        singleLeaf.push({
          id,
          claim: String(row.claim),
          parent_id: String(row.parent_id),
          leaf: leaf
            ? { id: String(leaf.id), claim: String(leaf.claim), age_days: Math.round(age) }
            : null,
        });
      }
    }
    if (Number(row.stale) === 1 || isStaleSummary(/** @type {any} */ (row), nowMs)) {
      staleSummaries.push({
        id,
        claim: String(row.claim),
        parent_id: String(row.parent_id),
        reason: Number(row.stale) === 1 ? 'stale' : 'age',
        age_days: Math.round(ageDays(String(row.created_at), nowMs)) || 0,
      });
      continue;
    }
    // L2 摘要里写了会随时间失真的字面量（版本号 / 测试数 / 条数）
    for (const rule of VOLATILE_IN_SUMMARY) {
      const m = rule.re.exec(String(row.claim));
      if (!m) continue;
      volatileSummaries.push({
        id,
        claim: String(row.claim),
        parent_id: String(row.parent_id),
        hit: m[0],
        what: rule.what,
      });
      break;
    }
  }

  // ⑥ 状态类 L3 的保鲜期：只有 state 描述「现在到哪一步」，超期即可能失真
  /** @type {LintResult['aging_state']} */
  const agingState = [];
  for (const row of db.all(
    `SELECT id, claim, created_at, last_hit_at, parent_id FROM fact
     WHERE scope = ? AND layer = 'L3' AND status = 'active' AND kind = 'state'
     ORDER BY created_at ASC`,
    scope,
  )) {
    const days = ageDays(String(row.created_at), nowMs);
    if (!Number.isFinite(days) || days <= STATE_SHELF_DAYS) continue;
    agingState.push({
      id: String(row.id),
      claim: String(row.claim),
      parent_id: String(row.parent_id),
      age_days: Math.round(days),
    });
  }

  // ⑦ 升级候选：同一 L2 下同 kind 的 active L3 ≥ PROMOTE_MIN
  /** @type {LintResult['promote_candidates']} */
  const promoteCandidates = [];
  for (const r of db.all(
    `SELECT parent_id, kind, COUNT(*) AS n, GROUP_CONCAT(id) AS ids FROM fact
     WHERE status = 'active' AND layer = 'L3' AND parent_id <> ''
     GROUP BY parent_id, kind HAVING n >= ?`,
    PROMOTE_MIN,
  )) {
    promoteCandidates.push({
      parent_id: String(r.parent_id),
      kind: String(r.kind),
      count: Number(r.n) || 0,
      ids: String(r.ids ?? '').split(',').filter((x) => x !== ''),
    });
  }

  return {
    scope,
    dangling_supersedes: dangling,
    dead_evidence: { checked, dead, unchecked, items },
    empty_branches: emptyBranches,
    single_leaf: singleLeaf,
    stale_summaries: staleSummaries,
    volatile_summaries: volatileSummaries,
    aging_state: agingState,
    promote_candidates: promoteCandidates,
    counts,
    hygiene: {
      unnamed_subject: unnamed ? Number(unnamed.n) || 0 : 0,
      empty_scope_rows: emptyScope ? Number(emptyScope.n) || 0 : 0,
      unclassified_l3: unclassifiedL3 ? Number(unclassifiedL3.n) || 0 : 0,
      orphan_parents: orphanRow ? Number(orphanRow.n) || 0 : 0,
    },
  };
}

/**
 * 归一化 claim，用作「同一条结论」的键：去标点、数字替换为 #、小写、压空白。
 *
 * @param {string} claim
 * @returns {string}
 */
export function normalizeClaimKey(claim) {
  return String(claim ?? '')
    .toLowerCase()
    .replace(/[0-9]+/g, '#')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

/**
 * 跨项目同键候选扫描：同一归一键在两个及以上 project 库出现 → 候选。
 * 只产出候选，不写 global。
 *
 * @param {{projectRoot: string, db: import('./db.js').MemoryDb}[]} projects
 * @returns {{key: string, claims: {projectRoot: string, id: string, claim: string, kind: string}[]}[]}
 */
export function promotionCandidates(projects) {
  /** @type {Map<string, {projectRoot: string, id: string, claim: string, kind: string}[]>} */
  const map = new Map();
  for (const { projectRoot, db } of projects) {
    if (!db || db.closed) continue;
    const rows = db.all(`SELECT id, claim, kind FROM fact WHERE status = 'active'`);
    for (const row of rows) {
      const key = normalizeClaimKey(String(row.claim));
      if (key === '') continue;
      const list = map.get(key) ?? [];
      // 同一个库里同名结论只取一条
      if (!list.some((x) => x.projectRoot === projectRoot)) {
        list.push({
          projectRoot,
          id: String(row.id),
          claim: String(row.claim),
          kind: String(row.kind),
        });
      }
      map.set(key, list);
    }
  }
  const out = [];
  for (const [key, list] of map) {
    const distinctProjects = new Set(list.map((x) => x.projectRoot));
    if (distinctProjects.size >= 2) out.push({ key, claims: list });
  }
  return out;
}

/**
 * 晋升落库（人确认后才调）：写 global，再对各来源条目 forget 一次。
 *
 * @param {object} p
 * @param {import('./db.js').MemoryDb} p.globalDb
 * @param {{projectRoot: string, db: import('./db.js').MemoryDb, id: string}[]} p.sources
 * @param {(db: import('./db.js').MemoryDb, input: Record<string, unknown>) => any} p.write
 * @param {(db: import('./db.js').MemoryDb, id: string, reason: string) => any} p.forget
 * @returns {{ok: boolean, id?: string, archived?: string[], message?: string}}
 */
export function promote(p) {
  const first = p.sources[0];
  if (!first) return { ok: false, message: '没有可晋升的源条目' };
  const srcRow = first.db.get(`SELECT * FROM fact WHERE id = ?`, first.id);
  if (!srcRow) return { ok: false, message: `源条目 ${first.id} 不存在` };
  const written = p.write(p.globalDb, {
    scope: 'global',
    layer: 'L3',
    kind: srcRow.kind,
    claim: srcRow.claim,
    evidence: `promoted from ${first.projectRoot} ${first.id}`,
    confidence: srcRow.confidence,
  });
  if (!written.ok) return { ok: false, message: written.message };
  /** @type {string[]} */
  const archived = [];
  for (const s of p.sources) {
    const res = p.forget(s.db, s.id, `promoted to global ${written.id}`);
    if (res.ok) archived.push(`${s.projectRoot}:${s.id}`);
  }
  return { ok: true, id: written.id, archived };
}

/**
 * 按 UI 需要拼一个可读的体检摘要（/memory lint 用）。
 *
 * 顺序：指针检验与死链 → 待更新 / 空枝 / 单叶枝 → 摘要与状态过期 → 候选。
 *
 * @param {LintResult[]} results
 * @returns {string}
 */
export function formatLint(results) {
  /** @type {string[]} */
  const lines = [];
  for (const r of results) {
    const dead = r.dead_evidence;
    lines.push(
      `[${r.scope}] 指针检验 ${dead.checked} 条 · 死链 ${dead.dead} 条 · 未检 ${dead.unchecked} 条`,
    );
    for (const item of dead.items.slice(0, 10)) {
      lines.push(`  - ${item.id}: ${item.evidence} （找不到 ${item.path}）`);
    }
    if (dead.items.length > 10) lines.push(`  … 还有 ${dead.items.length - 10} 条`);
    if (r.dangling_supersedes.length > 0) {
      for (const d of r.dangling_supersedes) {
        lines.push(`  - ${d.fact_id} 的 supersedes 指向不存在的 ${d.missing.join(', ')}`);
      }
    }
    for (const s of r.stale_summaries ?? []) {
      lines.push(`  - 待更新 ${s.id}「${s.claim}」${s.reason === 'stale' ? '（子事实变过）' : `（${s.age_days} 天没重写）`}`);
    }
    for (const b of r.empty_branches ?? []) {
      lines.push(`  - 空枝 ${b.id}「${b.claim}」下面没有事实`);
    }
    for (const s of r.single_leaf ?? []) {
      lines.push(`  - 单叶枝 ${s.id}「${s.claim}」只有 1 条事实，且 ${s.leaf?.age_days ?? '?'} 天没被用到`);
    }
    for (const v of r.volatile_summaries ?? []) {
      lines.push(`  - 摘要会过期 ${v.id} 里写了${v.what}「${v.hit}」，下次升级就成假话`);
    }
    for (const a of r.aging_state ?? []) {
      lines.push(`  - 状态过期 ${a.id} 已 ${a.age_days} 天：「${a.claim}」还作数吗`);
    }
    for (const c of r.promote_candidates ?? []) {
      lines.push(`  - 可拆分 ${c.parent_id} 下有 ${c.count} 条同类 ${c.kind}，考虑拆成一个新 L2`);
    }
    if ((r.hygiene?.unclassified_l3 ?? 0) > 0) {
      lines.push(`  - 未归类 ${r.hygiene.unclassified_l3} 条 L3（没有父摘要）`);
    }
  }
  return lines.join('\n');
}

/**
 * 把 projectRoot 相对化，报告里不出现绝对路径。
 *
 * @param {string} abs
 * @param {string} root
 * @returns {string}
 */
export function relPath(abs, root) {
  const r = join(root);
  return abs.startsWith(r) ? abs.slice(r.length).replace(/^[\\/]/, '') : abs;
}
