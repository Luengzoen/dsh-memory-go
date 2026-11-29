// 三层树的形状规则与查询：层级校验、环检测、stale 标记、改挂与树视图。
// L1 是分类、L2 是摘要、L3 是事实，三者都是 fact 表里的一行，只是 layer 不同。

import { L1_MAX, STALE_DAYS } from '../const.js';
import { ageDays } from '../score/rank.js';

/**
 * @typedef {object} FactRow
 * @property {string} id
 * @property {string} scope
 * @property {string} kind
 * @property {string} subject
 * @property {string} claim
 * @property {string} evidence
 * @property {string} status
 * @property {string} supersedes
 * @property {number} confidence
 * @property {number} hits
 * @property {number} used
 * @property {string} created_at
 * @property {string} verified_at
 * @property {string} last_hit_at
 * @property {'L1'|'L2'|'L3'} layer
 * @property {string} parent_id
 * @property {number} stale
 */

/**
 * @typedef {object} Rejection
 * @property {false} ok
 * @property {string} code
 * @property {string} message
 * @property {string} hint
 * @property {{id: string, claim: string}} [existing]
 */

/** 各层要求的父层；null 表示该层不许有父。 */
export const PARENT_LAYER_OF = /** @type {const} */ ({
  L1: null,
  L2: 'L1',
  L3: 'L2',
});

/** 每层引用哪一层。 */
export const CHILD_LAYER_OF = /** @type {const} */ ({
  L1: 'L2',
  L2: 'L3',
  L3: null,
});

/**
 * 按 id 取一条（不区分状态）。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id
 * @returns {FactRow | undefined}
 */
export function rowOf(db, id) {
  return /** @type {FactRow|undefined} */ (db.get(`SELECT * FROM fact WHERE id = ?`, id));
}

/**
 * 同 scope 内某层的全部 active 条目。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @param {'L1'|'L2'|'L3'} layer
 * @returns {FactRow[]}
 */
export function activeInLayer(db, scope, layer) {
  return /** @type {FactRow[]} */ (
    db.all(
      `SELECT * FROM fact WHERE scope = ? AND layer = ? AND status = 'active'
       ORDER BY rowid ASC`,
      scope,
      layer,
    )
  );
}

/**
 * 某父节点下 active 的子节点。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} parentId
 * @returns {FactRow[]}
 */
export function childrenOf(db, parentId) {
  if (parentId === '') return [];
  return /** @type {FactRow[]} */ (
    db.all(
      `SELECT * FROM fact WHERE parent_id = ? AND status = 'active' ORDER BY rowid ASC`,
      parentId,
    )
  );
}

/**
 * 「未归类」的 L3：没有父的 active 事实。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @returns {FactRow[]}
 */
export function unclassified(db, scope) {
  return /** @type {FactRow[]} */ (
    db.all(
      `SELECT * FROM fact WHERE scope = ? AND layer = 'L3' AND parent_id = ''
         AND status = 'active' ORDER BY created_at DESC, rowid DESC`,
      scope,
    )
  );
}

/**
 * 同 scope 里同名的 active L1。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @param {string} claim
 * @returns {FactRow | undefined}
 */
export function findActiveL1ByClaim(db, scope, claim) {
  return /** @type {FactRow|undefined} */ (
    db.get(
      `SELECT * FROM fact WHERE scope = ? AND layer = 'L1' AND claim = ? AND status = 'active' LIMIT 1`,
      scope,
      claim,
    )
  );
}

/**
 * 同 scope 内 active L1 的条数。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @returns {number}
 */
export function countActiveL1(db, scope) {
  const row = db.get(
    `SELECT COUNT(*) AS n FROM fact WHERE scope = ? AND layer = 'L1' AND status = 'active'`,
    scope,
  );
  return row ? Number(row.n) || 0 : 0;
}

/**
 * 环检测：从某节点往上走，看会不会回到自己。
 *
 * 深度上限 64 层，超限按成环处理，不会无限循环。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} selfId 即将写入的那条（可能还不存在）
 * @param {string} parentId 它的父
 * @returns {boolean} true = 成环
 */
export function wouldCycle(db, selfId, parentId) {
  let cur = parentId;
  for (let depth = 0; depth < 64; depth += 1) {
    if (cur === '') return false;
    if (cur === selfId) return true;
    const row = db.get(`SELECT parent_id FROM fact WHERE id = ?`, cur);
    if (!row) return false;
    cur = String(row.parent_id ?? '');
  }
  return true;
}

/**
 * 层级形状校验。写入前跑，命中即返回拒绝。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {object} p
 * @param {string} p.scope
 * @param {'L1'|'L2'|'L3'} p.layer
 * @param {string} p.parentId 已 tidy 过的父 id（'' = 无父）
 * @param {string} [p.selfId] 取代场景下「本条要取代掉的那条」的 id
 * @param {string} p.claim
 * @returns {Rejection | {ok: true, parent: FactRow | null}}
 */
export function checkLayerShape(db, p) {
  const wantParentLayer = PARENT_LAYER_OF[p.layer];

  // ① L1 不许有父
  if (wantParentLayer === null) {
    if (p.parentId !== '') {
      return {
        ok: false,
        code: 'E_LAYER_SHAPE',
        message: `L1 不许有父（收到 parent=${p.parentId}）`,
        hint: 'L1 是顶层分类，parent 必须留空；要把几条事实归到一起，先建 L2',
      };
    }
  }

  // ② L2 / L3 的 parent 校验
  let parent = null;
  if (wantParentLayer !== null && p.parentId !== '') {
    const found = rowOf(db, p.parentId);
    if (!found) {
      return {
        ok: false,
        code: 'E_PARENT_MISSING',
        message: `parent ${p.parentId} 不存在`,
        hint:
          p.layer === 'L2'
            ? '先建一条 L1（layer:"L1"），再把 L2 的 parent 指过去'
            : '先建一条 L2（layer:"L2", parent:<L1 id>），再把 L3 的 parent 指过去',
      };
    }
    if (found.status !== 'active') {
      return {
        ok: false,
        code: 'E_PARENT_MISSING',
        message: `parent ${p.parentId} 当前是 ${found.status}，不能挂新节点`,
        hint: `换一个 active 的 ${wantParentLayer}，或者先恢复/重建它`,
      };
    }
    if (found.layer !== wantParentLayer) {
      return {
        ok: false,
        code: 'E_PARENT_MISSING',
        message: `parent ${p.parentId} 是 ${found.layer}，但 ${p.layer} 的父必须是 ${wantParentLayer}`,
        hint:
          p.layer === 'L2'
            ? `${p.parentId} 不是 L1；L2 只能挂在 L1 下`
            : `${p.parentId} 不是 L2；L3 只能挂在 L2 下（要不就不带 parent，表示未归类）`,
      };
    }
    if (found.scope !== p.scope) {
      return {
        ok: false,
        code: 'E_PARENT_MISSING',
        message: `parent ${p.parentId} 在 ${found.scope}，与本次 scope=${p.scope} 不同`,
        hint: '父子必须同 scope；跨库不构成树',
      };
    }
    if (wouldCycle(db, p.selfId ?? '', p.parentId)) {
      return {
        ok: false,
        code: 'E_LAYER_CYCLE',
        message: `parent ${p.parentId} 会让 ${p.parentId} 与 ${p.selfId || '(本条)'} 互指`,
        hint: '父节点不能是自己，也不能是自己下面的某一层',
      };
    }
    parent = found;
  }

  // ③ L3 允许无父（= 未归类），L2 必须挂在 L1 下
  if (p.layer === 'L2' && p.parentId === '') {
    return {
      ok: false,
      code: 'E_PARENT_MISSING',
      message: 'L2 缺 parent',
      hint: '摘要必须属于某个分类：先 memory_write(layer:"L1") 或取一个已有 L1 的 id',
    };
  }

  // ④ L1 同名唯一 + 条数上限
  //
  // selfId 在这里是「本条要取代掉的那条」：同名 L1 取代不算冲突，条数也要扣掉它。
  if (p.layer === 'L1') {
    const replacing = p.selfId ?? '';
    const clash = findActiveL1ByClaim(db, p.scope, p.claim);
    if (clash && clash.id !== replacing) {
      return {
        ok: false,
        code: 'E_L1_TAKEN',
        message: `${p.scope} 已有同名分类「${p.claim}」（${clash.id}）`,
        hint: `直接用它作 parent（${clash.id}），不要新建同名分类`,
        existing: { id: clash.id, claim: clash.claim },
      };
    }
    const n = countActiveL1(db, p.scope);
    const effective = replacing !== '' ? Math.max(0, n - 1) : n;
    if (effective >= L1_MAX) {
      return {
        ok: false,
        code: 'E_L1_LIMIT',
        message: `${p.scope} 已有 ${n} 个分类，达到上限 ${L1_MAX}`,
        hint: '先合并或作废一个（memory_forget），再建新的；超过八个就不是分类是清单了',
      };
    }
  }

  return { ok: true, parent: parent ?? null };
}

// ────────────────────────────────────────────────────────────────────────────
// stale：L2 摘要的「待更新」标记
// ────────────────────────────────────────────────────────────────────────────

/**
 * 某 L3 的写入 / 取代 / 作废使其父 L2 标 stale=1。
 *
 * 只对 L2 生效；父为空时是空操作。调用方应在同一事务里调它。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} parentId
 * @returns {boolean} 真的标了才 true
 */
export function markParentStale(db, parentId) {
  if (parentId === '') return false;
  const row = db.get(`SELECT layer, stale FROM fact WHERE id = ?`, parentId);
  if (!row) return false;
  if (String(row.layer) !== 'L2') return false;
  if (Number(row.stale) === 1) return false;
  db.run(`UPDATE fact SET stale = 1 WHERE id = ?`, parentId);
  return true;
}

/**
 * 摘要被重写后清掉 stale 标记。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id
 * @returns {boolean}
 */
export function clearStale(db, id) {
  const row = db.get(`SELECT stale FROM fact WHERE id = ?`, id);
  if (!row || Number(row.stale) === 0) return false;
  db.run(`UPDATE fact SET stale = 0 WHERE id = ?`, id);
  return true;
}

/**
 * 把某节点的子节点整体改挂到另一个节点下。
 *
 * 只改 parent_id，不动 status / claim；调用方负责先把新父建好。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} fromId
 * @param {string} toId
 * @returns {number} 改了几条
 */
export function reparentChildren(db, fromId, toId) {
  const res = db.run(`UPDATE fact SET parent_id = ? WHERE parent_id = ?`, toId, fromId);
  return Number(res?.changes) || 0;
}

// ────────────────────────────────────────────────────────────────────────────
// 树查询（UI 与注入共用）
// ────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {object} TreeNode
 * @property {string} id
 * @property {string} claim
 * @property {string} kind
 * @property {boolean} stale
 * @property {string} created_at
 * @property {number} child_count
 * @property {number} l3_count
 */

/**
 * 整棵树：L1 → L2（不含 L3），带每个 L2 下的 active L3 条数。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @returns {{branches: {id: string, claim: string, created_at: string, children: TreeNode[]}[], unclassified: number}}
 */
export function treeOf(db, scope) {
  const l1 = activeInLayer(db, scope, 'L1');
  const l2 = activeInLayer(db, scope, 'L2');

  /** 每个 L2 下的 active L3 条数 */
  const counts = new Map();
  for (const row of db.all(
    `SELECT parent_id, COUNT(*) AS n FROM fact
     WHERE scope = ? AND layer = 'L3' AND status = 'active' AND parent_id <> ''
     GROUP BY parent_id`,
    scope,
  )) {
    counts.set(String(row.parent_id), Number(row.n) || 0);
  }

  /** @type {Map<string, TreeNode[]>} */
  const byParent = new Map();
  for (const row of l2) {
    const node = {
      id: String(row.id),
      claim: String(row.claim),
      kind: String(row.kind),
      stale: Number(row.stale) === 1,
      created_at: String(row.created_at),
      child_count: counts.get(String(row.id)) ?? 0,
      l3_count: counts.get(String(row.id)) ?? 0,
    };
    const list = byParent.get(String(row.parent_id)) ?? [];
    list.push(node);
    byParent.set(String(row.parent_id), list);
  }

  const branches = l1.map((row) => {
    const children = byParent.get(String(row.id)) ?? [];
    return {
      id: String(row.id),
      claim: String(row.claim),
      created_at: String(row.created_at),
      children,
    };
  });

  const orphanL2 = byParent.get('') ?? [];

  return {
    branches,
    // 没有 L1 可挂的 L2 与没有父的 L3 都算「未归类」
    unclassified: unclassified(db, scope).length + orphanL2.reduce((n, x) => n + x.l3_count, 0),
  };
}

/**
 * 展开某一支（L2）及其下全部 active L3；对 L1 展开则取其下所有 L3。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id L2 的 id
 * @returns {{ok: true, parent: FactRow | null, node: FactRow | null, facts: FactRow[]} | Rejection}
 */
export function expandBranch(db, id) {
  const node = rowOf(db, id);
  if (!node) {
    return {
      ok: false,
      code: 'E_NOT_FOUND',
      message: `没有 ${id}`,
      hint: '先用 memory_recall({layer:"L2"}) 或设置页的树取一个 id',
    };
  }
  if (node.status !== 'active') {
    return {
      ok: false,
      code: 'E_NOT_FOUND',
      message: `${id} 当前是 ${node.status}`,
      hint: '它已被取代或作废；用 includeSuperseded / includeArchived 看历史',
    };
  }
  const parent = node.parent_id === '' ? null : (rowOf(db, node.parent_id) ?? null);
  if (node.layer === 'L1') {
    // L1 展开 = 其下所有 L2 再往下所有 L3
    const facts = [];
    for (const l2 of childrenOf(db, node.id)) {
      facts.push(...childrenOf(db, l2.id));
    }
    return { ok: true, parent, node, facts };
  }
  return { ok: true, parent, node, facts: childrenOf(db, node.id) };
}

/**
 * 摘要「是否过期」：stale 标记，或 L2 的 created_at 距今超过 STALE_DAYS。
 *
 * @param {FactRow} row
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isStaleSummary(row, nowMs = Date.now()) {
  if (row.layer !== 'L2') return false;
  if (Number(row.stale) === 1) return true;
  const days = ageDays(row.created_at, nowMs);
  return Number.isFinite(days) && days > STALE_DAYS;
}

/**
 * 某 L2 下 active L3 的条数。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} l2id
 * @returns {number}
 */
export function leafCount(db, l2id) {
  const row = db.get(
    `SELECT COUNT(*) AS n FROM fact WHERE parent_id = ? AND layer = 'L3' AND status = 'active'`,
    l2id,
  );
  return row ? Number(row.n) || 0 : 0;
}
