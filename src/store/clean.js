// 记忆清洗：只针对一个项目库，把「已经不作数」的条目清出，其余交给模型判断。
//
// 分工：机械能判的（指向不存在、父已失效、孤儿、重复）在这里自动处理；
// 需要读懂语义的（事实被推翻、实现已换）由调用方拿到候选后自己判断。
// 自动处理全部走可逆动作：archive（可 restore），物理行一条不删。

import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { nearDupScore, parseSupersedes } from './fact.js';
import { SUBS_MERGE_MIN } from '../const.js';
import { evidencePathOf } from '../paths/resolve.js';

/**
 * @typedef {object} CleanAction
 * @property {'archived'|'reparented'|'resummarized'} kind
 * @property {string} id
 * @property {string} [to]
 * @property {string} why
 */

/**
 * @typedef {object} CleanReport
 * @property {CleanAction[]} actions 已自动处理的动作
 * @property {{id: string, claim: string, reason: string, detail: string}[]} reviews 需要模型判断的候选
 * @property {{id: string, claim: string}[]} danglingRefs evidence 里指向已不存在条目的
 * @property {{l2: string, claim: string, root: string}[]} deadBranches L1 下已无活跃 L2 的空分类
 */

/**
 * 从 evidence 里取出「被当作支撑」的条目 id。
 *
 * 排除调用记录：`memory_recall({parent:m-xxx})` / `memory_recall({subject:...})`
 * 这类是「我查过它」的流水账，被查的那支后来被取代，不代表这条记录失效。
 *
 * @param {string} evidence
 * @returns {string[]}
 */
function refsInEvidence(evidence) {
  const out = [];
  for (const m of evidence.matchAll(/\bm-[0-9a-f]{4,16}\b/g)) {
    // 只看 id 前后 40 字，判断它是不是出现在调用记录里
    const from = Math.max(0, m.index - 40);
    const ctx = evidence.slice(from, m.index + m[0].length + 40);
    if (/memory_recall\s*\(/.test(ctx) || /\bparent\s*:/.test(ctx) || /\bsubject\s*:/.test(ctx)) continue;
    out.push(m[0]);
  }
  return out;
}

/**
 * 收集证据指针失效的三类：
 *   - 文件不存在（dead file）
 *   - evidence 里引用的 m-xxxx 已不存在（dangling ref）
 *
 * L2 摘要的 evidence 记的是「由哪几条 L3 支撑」。子条目被 supersede 后
 * 旧 id 会消失，但摘要本身仍然成立——那不是坏引用，是正常的演进痕迹。
 * 所以条目指针只查 L3，L2 的只在**全部**指向都失效时才报。
 *
 * 条目指针可以跨库：project 的 evidence 引用 global 条目是允许的
 * （「判据在 global，证据在本仓」），所以别的库也要算作「存在」。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} projectRoot
 * @param {import('./db.js').MemoryDb[]} [peers] 其它库，只用于判断 id 是否存在
 * @returns {{deadFiles: {id: string, evidence: string, path: string}[], deadRefs: {id: string, claim: string, missing: string[]}[]}}
 */
function findDeadEvidence(db, projectRoot, peers = []) {
  /** @type {{id: string, evidence: string, path: string}[]} */
  const deadFiles = [];
  /** @type {{id: string, claim: string, missing: string[]}[]} */
  const deadRefs = [];
  const existsStmt = db.prepare(`SELECT status FROM fact WHERE id = ?`);
  const peerStmts = peers.map((p) => p.prepare(`SELECT status FROM fact WHERE id = ?`));
  /**
   * 指针指向的条目还在不在。
   *
   * 「存在」不等于「还能当证据用」：被归档/取代的条目行还在表里，
   * 但它已经不作数了，拿它当支撑等于指向一条已经作废的结论。
   *
   * @param {string} id
   * @returns {boolean}
   */
  const alive = (id) => {
    const hit = existsStmt.get(id);
    if (hit && String(hit.status) === 'active') return true;
    return peerStmts.some((s) => {
      const p = s.get(id);
      return p && String(p.status) === 'active';
    });
  };

  for (const row of db.all(`SELECT id, claim, evidence, layer FROM fact WHERE status = 'active'`)) {
    const evidence = String(row.evidence ?? '');
    const layer = String(row.layer ?? 'L3');

    // ① 文件指针：只验「看起来像路径」的，自由文本不算
    const p = evidencePathOf(evidence);
    if (p) {
      const abs = isAbsolute(p) ? p : resolve(projectRoot, p);
      if (!existsSync(abs)) deadFiles.push({ id: String(row.id), evidence, path: abs });
    }

    // ② 条目指针：evidence 里写的 m-xxxx 必须仍然 active
    //
    // 但「调用记录」不算引用：`memory_recall({parent:m-xxx})` 记的是「我查过这一支」，
    // 那一支后来被取代了不代表这条记录失效。只有「靠它支撑」才算引用。
    const refs = refsInEvidence(evidence);
    if (refs.length === 0) continue;
    const missing = refs.filter((id) => !alive(id));
    if (missing.length === 0) continue;
    // L2 摘要：只要还有一条支撑指向活条目，就不算坏
    if (layer !== 'L3' && missing.length < refs.length) continue;
    deadRefs.push({ id: String(row.id), claim: String(row.claim), missing });
  }
  return { deadFiles, deadRefs };
}

/**
 * 找同枝内高度重复的 L3：同一 parent 下两两比，重合率过阈值的成对列出。
 *
 * 只报**不自动删**：谁是「该留的那条」需要读懂语义才知道。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @returns {{keep: string, drop: string, claim: string, score: number}[]}
 */
function findDuplicates(db, scope) {
  /** @type {{keep: string, drop: string, claim: string, score: number}[]} */
  const pairs = [];
  const rows = db.all(
    `SELECT id, claim, parent_id FROM fact
     WHERE scope = ? AND status = 'active' AND layer = 'L3' AND parent_id <> ''
     ORDER BY parent_id, rowid`,
  );
  /** @type {Map<string, {id: string, claim: string}[]>} */
  const byParent = new Map();
  for (const r of rows) {
    const k = String(r.parent_id);
    const list = byParent.get(k) ?? [];
    list.push({ id: String(r.id), claim: String(r.claim) });
    byParent.set(k, list);
  }
  for (const list of byParent.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const { score } = nearDupScore(list[i].claim, list[j].claim);
        if (score >= SUBS_MERGE_MIN) {
          // 保留先写的那条，另一条列为可合并
          pairs.push({ keep: list[i].id, drop: list[j].id, claim: list[j].claim, score });
        }
      }
    }
  }
  return pairs;
}

/**
 * 打捞孤儿：父已非 active 的 L2/L3、以及父已被归档的。
 *
 * 孤儿**不删**，只把 parent_id 清空变成「未归类」，让它在注入的未归类栏里露头。
 * 这样既不丢内容，也把"看不见的悬挂"变成"看得见的待办"。
 *
 * @param {import('./db.js').MemoryDb} db
 * @returns {CleanAction[]}
 */
function rescueOrphans(db) {
  /** @type {CleanAction[]} */
  const actions = [];
  const orphans = db.all(
    `SELECT f.id, f.claim FROM fact f
     WHERE f.status = 'active' AND f.layer IN ('L2','L3') AND f.parent_id <> ''
       AND NOT EXISTS (SELECT 1 FROM fact p WHERE p.id = f.parent_id AND p.status = 'active')`,
  );
  for (const o of orphans) {
    db.run(`UPDATE fact SET parent_id = '' WHERE id = ?`, o.id);
    actions.push({ kind: 'reparented', id: String(o.id), why: '父已非 active，改为未归类' });
  }
  return actions;
}

/**
 * 归档空枝的 L2：没有任何 active L3 挂着的摘要。
 *
 * 空摘要留着只会占注入的脉络位；归档后可以 restore。
 * 但**只有当它不是 L1 下唯一一支**时才动——唯一一支归档掉，L1 就成了空分类。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @returns {CleanAction[]}
 */
function archiveEmptyL2(db, scope) {
  /** @type {CleanAction[]} */
  const actions = [];
  const l2s = db.all(
    `SELECT id, claim, parent_id FROM fact
     WHERE scope = ? AND status = 'active' AND layer = 'L2' ORDER BY rowid`,
    scope,
  );
  /** @type {Map<string, number>} */
  const siblings = new Map();
  for (const x of l2s) {
    const k = String(x.parent_id);
    siblings.set(k, (siblings.get(k) ?? 0) + 1);
  }
  for (const row of l2s) {
    const n = db.get(
      `SELECT COUNT(*) AS n FROM fact WHERE parent_id = ? AND status = 'active'`,
      row.id,
    );
    if ((Number(n?.n) || 0) > 0) continue;
    // 唯一一支不动：归档后 L1 会变空分类，反而制造新问题
    if ((siblings.get(String(row.parent_id)) ?? 0) <= 1) continue;
    db.run(`UPDATE fact SET status = 'archived' WHERE id = ?`, row.id);
    db.run(
      `INSERT INTO feedback (fact_id, at, signal, note) VALUES (?, ?, 'refuted', ?)`,
      String(row.id),
      new Date().toISOString(),
      'clean: 空摘要',
    );
    actions.push({ kind: 'archived', id: String(row.id), why: '空摘要（无 active 事实）' });
  }
  return actions;
}

/**
 * 修悬挂的 supersedes：指向的 id 不存在时清空该字段。
 *
 * 不影响条目本身——它仍然是有效的 active 事实，只是「取代了谁」这个记录坏了。
 *
 * @param {import('./db.js').MemoryDb} db
 * @returns {CleanAction[]}
 */
function repairDanglingSupersedes(db) {
  /** @type {CleanAction[]} */
  const actions = [];
  const existsStmt = db.prepare(`SELECT 1 AS ok FROM fact WHERE id = ?`);
  for (const row of db.all(`SELECT id, supersedes FROM fact WHERE supersedes <> ''`)) {
    const ids = parseSupersedes(row.supersedes);
    const alive = ids.filter((id) => existsStmt.get(id));
    if (alive.length === ids.length) continue;
    db.run(`UPDATE fact SET supersedes = ? WHERE id = ?`, alive.join(','), String(row.id));
    actions.push({
      kind: 'reparented',
      id: String(row.id),
      why: `supersedes 指向不存在的 ${ids.filter((id) => !alive.includes(id)).join(',')}，已清掉`,
    });
  }
  return actions;
}

/**
 * 清洗一个库。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {object} p
 * @param {string} p.scope
 * @param {string} p.projectRoot
 * @param {import('./db.js').MemoryDb[]} [p.peers] 其它库，只用于判断条目指针是否跨库有效
 * @returns {CleanReport}
 */
export function clean(db, { scope, projectRoot, peers = [] }) {
  /** @type {CleanAction[]} */
  const actions = [];

  // ── 自动处理：全部可逆，全部有据可查 ──────────────────────────────────────
  actions.push(...repairDanglingSupersedes(db));
  actions.push(...rescueOrphans(db));
  actions.push(...archiveEmptyL2(db, scope));

  // ── 收集证据失效 ──────────────────────────────────────────────────────────
  const { deadFiles, deadRefs } = findDeadEvidence(db, projectRoot, peers);

  // ── 报告：需要模型读语义才能判断的 ────────────────────────────────────────
  /** @type {CleanReport['reviews']} */
  const reviews = [];

  // ① 证据指向已失效的文件：内容可能已被推翻，但指针坏了不等于结论错了
  for (const d of deadFiles) {
    const row = db.get(`SELECT claim FROM fact WHERE id = ?`, d.id);
    reviews.push({
      id: d.id,
      claim: String(row?.claim ?? ''),
      reason: 'dead-evidence',
      detail: `指向的文件不存在：${d.evidence}`,
    });
  }

  // ② 同枝重复：可能是「同一结论写了两遍」，该合并
  for (const p of findDuplicates(db, scope)) {
    reviews.push({
      id: p.drop,
      claim: p.claim,
      reason: 'duplicate',
      detail: `与 ${p.keep} 高度重合（${p.score.toFixed(2)}），考虑合并或删除本条`,
    });
  }

  // ③ 同枝同 kind 的多条 state：旧的可能已被新的实现覆盖
  for (const g of db.all(
    `SELECT parent_id, COUNT(*) AS n FROM fact
     WHERE scope = ? AND status = 'active' AND layer = 'L3' AND kind = 'state' AND parent_id <> ''
     GROUP BY parent_id HAVING n >= 2`,
    scope,
  )) {
    const rows = db.all(
      `SELECT id, claim, created_at FROM fact
       WHERE parent_id = ? AND status = 'active' AND kind = 'state'
       ORDER BY created_at DESC`,
      g.parent_id,
    );
    for (const stale of rows.slice(1)) {
      reviews.push({
        id: String(stale.id),
        claim: String(stale.claim),
        reason: 'superseded-state',
        detail: `同枝里已有更新的 state（${String(rows[0].id)}），这条描述的可能已不是现状`,
      });
    }
  }

  // ④ 空分类：L1 下一条活跃 L2 都没有
  /** @type {CleanReport['deadBranches']} */
  const deadBranches = [];
  for (const l1 of db.all(
    `SELECT id, claim FROM fact WHERE scope = ? AND status = 'active' AND layer = 'L1' ORDER BY rowid`,
    scope,
  )) {
    const n = db.get(
      `SELECT COUNT(*) AS n FROM fact WHERE parent_id = ? AND status = 'active'`,
      l1.id,
    );
    if ((Number(n?.n) || 0) === 0) {
      deadBranches.push({ l2: String(l1.id), claim: String(l1.claim), root: String(l1.id) });
    }
  }

  return { actions, reviews, danglingRefs: deadRefs, deadBranches };
}
