// 事实写入与判定：形状校验、层级校验、scope/kind 约束、近似去重、可疑条目提示，
// 以及取代留痕与父 L2 的 stale 标记。一次写入在一个事务里完成。

import { randomBytes } from 'node:crypto';

import {
  CLAIM_MAX,
  COVER_DUP_MIN,
  FACT_KINDS,
  GLOBAL_KINDS,
  L1_CLAIM_MAX,
  LAYERS,
  NEAR_DUP_SIM,
  SCOPES,
  SUMMARY_MAX,
  SUSPECT_SIM,
  SUSPECT_TOP,
  TOPIC_KIND,
  VOLATILE_IN_SUMMARY,
} from '../const.js';
import { nowIso } from '../score/rank.js';
import { checkLayerShape, markParentStale, reparentChildren, rowOf } from './tree.js';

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
 * @property {string} session_id
 */

/**
 * @typedef {object} Rejection
 * @property {false} ok
 * @property {'E_SHAPE'|'E_LAYER_SHAPE'|'E_PARENT_MISSING'|'E_LAYER_CYCLE'|'E_L1_TAKEN'|'E_L1_LIMIT'|'E_NEAR_DUP'|'E_SCOPE_KIND'} code
 * @property {string} message
 * @property {string} hint
 * @property {{id: string, claim: string}} [existing]
 */

/** @returns {string} `m-` + 8 位 hex */
export function newFactId() {
  return `m-${randomBytes(4).toString('hex')}`;
}

/** @returns {string} `s-` + 8 位 hex */
export function newSnapshotId() {
  return `s-${randomBytes(4).toString('hex')}`;
}

/**
 * Unicode 字符数（不是 UTF-16 码元数）。
 *
 * @param {string} s
 * @returns {number}
 */
export function charLen(s) {
  return Array.from(String(s)).length;
}

/**
 * 归一化 claim：去首尾空白、内部连续空白压成一个空格。
 *
 * @param {unknown} s
 * @returns {string}
 */
function tidy(s) {
  return String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 字符 3 字滑窗集合（trigram），先做轻量归一：小写、去标点与空白。
 * 中英文都按字符切，不按词。
 *
 * @param {string} text
 * @returns {Set<string>}
 */
export function trigramSet(text) {
  const norm = String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
  const chars = Array.from(norm);
  /** @type {Set<string>} */
  const set = new Set();
  if (chars.length === 0) return set;
  if (chars.length < 3) {
    set.add(chars.join(''));
    return set;
  }
  for (let i = 0; i + 3 <= chars.length; i += 1) {
    set.add(chars.slice(i, i + 3).join(''));
  }
  return set;
}

/**
 * trigram 重合率：|交集| / max(|A|, |B|)。
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} 0..1
 */
export function nearDupSimilarity(a, b) {
  const A = trigramSet(a);
  const B = trigramSet(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / Math.max(A.size, B.size);
}

/**
 * 包含度：短的那句有多少比例的 trigram 出现在长句里（= |交集| / min）。
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} 0..1
 */
export function nearDupCoverage(a, b) {
  const A = trigramSet(a);
  const B = trigramSet(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / Math.min(A.size, B.size);
}

/**
 * 判重打分：重合率与包含度取大者，并给出是哪一种。
 *
 * @param {string} a
 * @param {string} b
 * @returns {{score: number, sim: number, cover: number, why: 'sim'|'cover'}}
 */
export function nearDupScore(a, b) {
  const sim = nearDupSimilarity(a, b);
  const cover = nearDupCoverage(a, b);
  const coverHit = cover >= COVER_DUP_MIN ? cover : 0;
  return sim >= coverHit
    ? { score: sim, sim, cover, why: 'sim' }
    : { score: coverHit, sim, cover, why: 'cover' };
}

/**
 * 归一化标识符：去掉标点、空白与大小写差异。
 *
 * @param {string} s
 * @returns {string}
 */
export function identKey(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 同一结论的判据：改写（重合率）或详略（包含度）任一命中即视为同一条。
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function isSameClaim(a, b) {
  if (identKey(a) === identKey(b)) return true;
  const { score } = nearDupScore(a, b);
  return score >= NEAR_DUP_SIM;
}

/**
 * 形状校验。
 *
 * L1 是领域名（≤16 字，kind 恒为 topic）；L2 是摘要（≤60 字，evidence 可为空）；
 * L3 是断言（≤60 字，evidence 必填）。
 *
 * @param {Record<string, unknown>} input
 * @returns {Rejection | {ok: true, value: {scope: string, layer: 'L1'|'L2'|'L3', kind: string, subject: string, claim: string, evidence: string, confidence: number, parentId: string}}}
 */
export function checkShape(input) {
  const rawLayer = tidy(input.layer);
  const layer = rawLayer.toUpperCase();
  const claim = tidy(input.claim);
  const evidence = tidy(input.evidence);
  const scope = tidy(input.scope ?? 'project') || 'project';
  const parentId = tidy(input.parent ?? input.parent_id);
  const subject = tidy(input.subject);
  const confidenceRaw = input.confidence === undefined ? 0.6 : Number(input.confidence);
  const len = charLen(claim);

  // L1 的 kind 恒为 topic；L2 是「这一支现在到哪了」，本来就是状态摘要，缺省 state；
  // L3 必须自己说清是哪一类，不替它猜。
  const kind = layer === 'L1' ? TOPIC_KIND : layer === 'L2' ? (tidy(input.kind) || 'state') : tidy(input.kind);
  const claimMax = layer === 'L1' ? L1_CLAIM_MAX : CLAIM_MAX;

  /** @type {string[]} */
  const problems = [];
  if (!LAYERS.includes(layer)) {
    problems.push(`layer=${JSON.stringify(rawLayer)} 不在 ${LAYERS.join('/')} 里（必填）`);
  }
  if (len === 0) problems.push('claim 是空的');
  if (len > claimMax) {
    problems.push(
      layer === 'L1'
        ? `claim 有 ${len} 字，超过 L1 的 ${claimMax} 字上限（分类名要短）`
        : `claim 有 ${len} 字，超过 ${claimMax} 字上限`,
    );
  }
  // evidence：L3 必填；L2 取自哪些 L3，可为空；L1 可为空
  if (layer === 'L3' && evidence === '') {
    problems.push('evidence 是空的（L3 必须给指针：路径:行 / 命令输出 / 用户原话）');
  }
  // L2 摘要不许写会随时间过期的字面量（版本号 / 测试数 / 条数）
  if (layer === 'L2') {
    for (const rule of VOLATILE_IN_SUMMARY) {
      const m = rule.re.exec(claim);
      if (m) {
        problems.push(
          `摘要里写了${rule.what}「${m[0]}」——一升级就成假话；改成不含时间点的说法，版本号放进一条 state L3`,
        );
        break;
      }
    }
  }
  if (layer !== 'L1' && !FACT_KINDS.includes(kind)) {
    problems.push(`kind=${JSON.stringify(kind)} 不在 ${FACT_KINDS.join('/')} 里`);
  }
  if (!SCOPES.includes(scope)) problems.push(`scope=${JSON.stringify(scope)} 不在 ${SCOPES.join('/')} 里`);
  if (!Number.isFinite(confidenceRaw) || confidenceRaw < 0 || confidenceRaw > 1) {
    problems.push('confidence 必须是 0..1 的数字');
  }

  if (problems.length > 0) {
    return {
      ok: false,
      code: 'E_SHAPE',
      message: problems.join('；'),
      hint:
        'layer 必填（L1/L2/L3）；L1 claim ≤ 16 字且 kind 恒为 topic；' +
        `L2/L3 claim ≤ ${CLAIM_MAX} 字；L3 的 evidence 必填；` +
        `kind ∈ ${FACT_KINDS.join('/')}；scope ∈ ${SCOPES.join('/')}；confidence ∈ [0,1]`,
    };
  }

  return {
    ok: true,
    value: {
      scope,
      layer: /** @type {'L1'|'L2'|'L3'} */ (layer),
      kind,
      subject,
      claim,
      evidence,
      confidence: Math.min(1, Math.max(0, confidenceRaw)),
      parentId,
    },
  };
}

/**
 * global 只收 pref / pitfall / tech（外加 L1 用的 topic）。
 *
 * @param {string} scope
 * @param {string} kind
 * @returns {Rejection | {ok: true}}
 */
export function checkScopeKind(scope, kind) {
  if (scope !== 'global') return { ok: true };
  if (GLOBAL_KINDS.includes(kind)) return { ok: true };
  return {
    ok: false,
    code: 'E_SCOPE_KIND',
    message: `global 不接受 kind=${kind}`,
    hint: '这条属于某个项目，请用 project（global 只收 pref / pitfall / tech，外加 L1 的 topic）',
  };
}

/**
 * 找同 scope 同 subject 的 active 条目。
 *
 * 服务于 memory_recall({subject}) 与 UI 预检，不参与写入拒绝。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} scope
 * @param {string} subject
 * @returns {FactRow | undefined}
 */
export function findActiveBySubject(db, scope, subject) {
  if (subject === '') return undefined;
  return /** @type {FactRow|undefined} */ (
    db.get(
      `SELECT * FROM fact WHERE scope = ? AND subject = ? AND status = 'active' LIMIT 1`,
      scope,
      subject,
    )
  );
}

/**
 * 求一个节点的「根」（L1 的 id）。L1 自己返回自己；没有父的返回 ''。
 *
 * 判重按根分组，不按直接父。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id
 * @returns {string}
 */
export function rootOf(db, id) {
  if (id === '') return '';
  let cur = id;
  for (let depth = 0; depth < 8; depth += 1) {
    const row = db.get(`SELECT layer, parent_id FROM fact WHERE id = ?`, cur);
    if (!row) return cur;
    if (String(row.layer) === 'L1') return cur;
    const up = String(row.parent_id ?? '');
    if (up === '') return cur;
    cur = up;
  }
  return cur;
}

/**
 * 近似去重。
 *
 * 比较范围：同 scope、同 layer、同一 L1 枝内；L1 之间互比。
 * 判定：改写看重合率，详略看包含度（见 isSameClaim）。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {{scope: string, kind: string, claim: string, layer?: string, parentId?: string, rootId?: string, excludeId?: string}} cand
 * @returns {{row: FactRow, sim: number, why: 'sim'|'cover'} | null}
 */
export function findNearDup(db, cand) {
  const layer = cand.layer ?? 'L3';
  const rootId = cand.rootId ?? (cand.parentId ? rootOf(db, cand.parentId) : '');
  /** @type {FactRow[]} */
  const rows = [];
  // trigram MATCH 至少需要 3 个字符，短 claim 走 LIKE 兜底
  const chars = Array.from(String(cand.claim));
  if (chars.length >= 3) {
    for (let i = 0; i + 3 <= chars.length && rows.length < 400; i += 3) {
      const probe = chars.slice(i, i + 3).join('');
      try {
        const hits = db.all(
          `SELECT f.* FROM fact_tri t JOIN fact f ON f.rowid = t.rowid
           WHERE fact_tri MATCH ? AND f.scope = ? AND f.status = 'active'
             AND f.layer = ? LIMIT 120`,
          `"${probe.replace(/"/g, '""')}"`,
          cand.scope,
          layer,
        );
        for (const h of hits) if (!rows.some((r) => r.id === h.id)) rows.push(/** @type {FactRow} */ (h));
      } catch {
        // 单个探针串解析失败不影响整体
      }
    }
  }
  if (rows.length === 0) {
    const like = `%${cand.claim.slice(0, 12)}%`;
    rows.push(
      ...db.all(
        `SELECT * FROM fact WHERE scope = ? AND status = 'active'
           AND layer = ? AND claim LIKE ? LIMIT 120`,
        cand.scope,
        layer,
        like,
      ),
    );
  }

  /** 只有与候选同根才比较；根现算。 */
  const sameRoot = (row) => {
    if (layer === 'L1') return true;
    const r = String(row.parent_id ?? '');
    if (r === '') return rootId === '';
    return rootOf(db, r) === rootId;
  };

  let best = null;
  for (const row of rows) {
    // 判重不看 kind
    if (cand.excludeId && row.id === cand.excludeId) continue;
    if (!sameRoot(row)) continue;
    const scored = nearDupScore(row.claim, cand.claim);
    if (scored.score < NEAR_DUP_SIM) continue;
    if (!best || scored.score > best.sim) best = { row, sim: scored.score, why: scored.why };
  }
  return best;
}

/**
 * 可疑条目：同枝内相似度落在 [SUSPECT_SIM, NEAR_DUP_SIM) 之间的，不拒绝，
 * 随写入结果返回。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {{scope: string, kind: string, claim: string, layer?: string, parentId?: string, excludeId?: string}} cand
 * @returns {{id: string, claim: string, score: number}[]}
 */
export function findSimilar(db, cand) {
  const layer = cand.layer ?? 'L3';
  // L1 同名由唯一索引兜住
  if (layer === 'L1') return [];
  const rootId = cand.parentId ? rootOf(db, cand.parentId) : '';
  // 不按 kind 过滤，同 findNearDup
  /** @type {FactRow[]} */
  const rows = db.all(
    `SELECT * FROM fact WHERE scope = ? AND status = 'active' AND layer = ?`,
    cand.scope,
    layer,
  );
  /** @type {{id: string, claim: string, score: number}[]} */
  const out = [];
  for (const row of rows) {
    if (cand.excludeId && row.id === cand.excludeId) continue;
    const r = String(row.parent_id ?? '');
    const sameRoot = r === '' ? rootId === '' : rootOf(db, r) === rootId;
    if (!sameRoot) continue;
    const scored = nearDupScore(row.claim, cand.claim);
    if (scored.score < SUSPECT_SIM) continue;
    if (scored.score >= NEAR_DUP_SIM) continue; // 已达判重阈值的在写入时已被拒绝
    out.push({ id: String(row.id), claim: String(row.claim), score: Number(scored.score.toFixed(2)) });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, SUSPECT_TOP);
}

/**
 * 解析 supersedes 入参：接受单个 id、逗号串、数组。
 *
 * @param {unknown} v
 * @returns {string[]}
 */
export function parseSupersedes(v) {
  if (v === undefined || v === null || v === '') return [];
  const list = Array.isArray(v) ? v : String(v).split(/[,;\s]+/);
  return list.map((s) => String(s).trim()).filter((s) => s !== '');
}

/**
 * 写一条记忆。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {Record<string, any>} input
 * @param {object} [opts]
 * @param {boolean} [opts.allowVerified] 只有人发起的路径能置 verified_at
 * @returns {{ok: true, id: string, superseded: string[], counts: Record<string, number>, notices: string[]} | Rejection}
 */
export function write(db, input, opts = {}) {
  // 省略 kind 时从被取代的旧条继承
  let prepared = input;
  const wantLayer = String(input?.layer ?? '').trim().toUpperCase();
  const kindMissing = String(input?.kind ?? '').trim() === '';
  if (kindMissing && wantLayer !== '' && wantLayer !== 'L1') {
    for (const targetId of parseSupersedes(input?.supersedes)) {
      const old = rowOf(db, targetId);
      if (old && old.kind) {
        prepared = { ...input, kind: old.kind };
        break;
      }
    }
  }

  const shape = checkShape(prepared);
  if (!shape.ok) return shape;
  const { scope, layer, kind, subject, claim, evidence, confidence, parentId } = shape.value;

  const scopeKind = checkScopeKind(scope, kind);
  if (!scopeKind.ok) return scopeKind;

  const supersedes = parseSupersedes(prepared.supersedes);
  const force = prepared.force === true;
  const notices = [];

  // 写入来源会话；缺省空串表示来源不明
  const sessionId = tidy(prepared.session_id ?? prepared.sessionId);

  /** @type {string[]} */
  const superseded = [];
  /** @type {string} */
  let newId = '';
  /** @type {string} */
  let parentIdResolvedForSimilar = '';

  try {
    db.tx((tx) => {
      // L2 改摘要时允许省略 parent，从被取代的旧 L2 继承
      let parentResolved = parentId;
      if (layer === 'L2' && parentResolved === '') {
        for (const targetId of supersedes) {
          const t = rowOf(tx, targetId);
          if (t && t.layer === 'L2' && t.parent_id !== '') {
            parentResolved = t.parent_id;
            break;
          }
        }
      }

      // selfId 传要取代的那一条：L1 同名与条数上限都允许「自己取代自己」
      const layerCheck = checkLayerShape(tx, {
        scope,
        layer,
        parentId: parentResolved,
        claim,
        selfId: layer === 'L1' ? (supersedes[0] ?? '') : '',
      });
      if (!layerCheck.ok) throw new RejectionError(layerCheck);
      const parentRow = layerCheck.parent;

      // 被取代的那条此刻仍是 active，须从判重候选里排除
      if (!force) {
        const dup = findNearDup(tx, {
          scope,
          kind,
          claim,
          layer,
          parentId: parentResolved,
          excludeId: supersedes[0],
        });
        if (dup) {
          throw new RejectionError({
            ok: false,
            code: 'E_NEAR_DUP',
            message:
              dup.why === 'cover'
                ? `与 ${dup.row.id} 详略重复（短句整句被覆盖，包含度 ${dup.sim.toFixed(2)}）`
                : `与 ${dup.row.id} 近似（重合率 ${dup.sim.toFixed(2)} ≥ ${NEAR_DUP_SIM}）`,
            hint: `同一结论不要写两遍：要么 supersedes:${dup.row.id} 重写它，要么合并进那一条；确认是另一件事就带 force:true`,
            existing: { id: dup.row.id, claim: dup.row.claim },
          });
        }
      }

      let verifiedAt = '';
      if (prepared.verified === true) {
        if (opts.allowVerified) verifiedAt = nowIso();
        else notices.push('verified:true 未生效——verified_at 只由人确认（设置页或 /memory verify）写入');
      }

      // 被取代者转为 superseded（留痕、不删）
      const replaceTargets = [];
      for (const targetId of supersedes) {
        const target = /** @type {FactRow|undefined} */ (
          tx.get(`SELECT * FROM fact WHERE id = ?`, targetId)
        );
        if (!target) {
          notices.push(`supersedes 里 ${targetId} 不存在，已忽略`);
          continue;
        }
        if (target.status !== 'active') {
          notices.push(`supersedes 里 ${targetId} 当前是 ${target.status}，未重复处理`);
          continue;
        }
        replaceTargets.push(target);
      }

      const id = newFactId();
      newId = id;

      const effectiveParent = parentRow ? parentRow.id : '';
      // 事务外要用它做可疑条目检查
      parentIdResolvedForSimilar = effectiveParent;
      for (const target of replaceTargets) {
        tx.run(`UPDATE fact SET status = 'superseded' WHERE id = ?`, target.id);
        superseded.push(target.id);
      }

      // L2 被取代时，其下的子 L3 跟随新摘要
      for (const target of replaceTargets) {
        if (target.layer !== 'L2') continue;
        const moved = reparentChildren(tx, target.id, newId);
        if (moved > 0) notices.push(`旧摘要 ${target.id} 下的 ${moved} 条事实已改挂到 ${newId}`);
      }

      const at = nowIso();
      tx.run(
        `INSERT INTO fact
           (id, scope, kind, subject, claim, evidence, status, supersedes,
            confidence, hits, used, created_at, verified_at, last_hit_at,
            layer, parent_id, stale, session_id)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, 0, 0, ?, ?, '', ?, ?, 0, ?)`,
        id,
        scope,
        kind,
        subject,
        claim,
        evidence,
        supersedes.join(','),
        confidence,
        at,
        verifiedAt,
        layer,
        effectiveParent,
        sessionId,
      );

      if (layer === 'L3' && markParentStale(tx, effectiveParent)) {
        notices.push(
          `父摘要 ${effectiveParent} 已标记「待更新」——写完这条顺手重写它（layer:"L2", parent:<L1>, supersedes:${effectiveParent}）`,
        );
      }
      // L1 只是分类名，不标 stale
    });
  } catch (err) {
    if (err instanceof RejectionError) return err.rejection;
    throw err;
  }

  // evidence 里引用到的 m-xxxx 记一次 confirmed
  for (const refId of evidenceRefs(evidence)) {
    confirmUsage(db, refId, 'evidence-ref');
  }

  // 可疑条目随结果返回，不拒绝；只对 L3 做
  /** @type {{id: string, claim: string, score: number}[]} */
  let similar = [];
  if (layer === 'L3') {
    try {
      similar = findSimilar(db, {
        scope,
        kind,
        claim,
        layer,
        parentId: parentIdResolvedForSimilar,
        excludeId: newId,
      });
    } catch {
      // 提示失败不影响写入结果
    }
  }

  // 新写入 state 时提示同枝里更老的 state
  if (layer === 'L3' && kind === 'state') {
    const agg = db.get(
      `SELECT COUNT(*) AS n FROM fact
       WHERE scope = ? AND status = 'active' AND layer = 'L3' AND kind = 'state'
         AND id <> ? AND parent_id = ?`,
      scope,
      newId,
      parentIdResolvedForSimilar,
    );
    const n = agg ? Number(agg.n) || 0 : 0;
    if (n > 0) {
      notices.push(
        `同一支里还有 ${n} 条更老的 state——这条新状态是不是该 supersedes 掉其中已经不做数的那几条？`,
      );
    }
  }

  return {
    ok: true,
    id: newId,
    layer,
    superseded,
    counts: countByScope(db),
    notices,
    similar,
  };
}

class RejectionError extends Error {
  /** @param {Rejection} rejection */
  constructor(rejection) {
    super(rejection.message);
    this.name = 'RejectionError';
    this.rejection = rejection;
  }
}

/**
 * 从 evidence 文本里抽 `m-xxxxxxxx` 引用。
 *
 * @param {string} evidence
 * @returns {string[]}
 */
export function evidenceRefs(evidence) {
  const out = new Set();
  const re = /\bm-[0-9a-f]{4,16}\b/g;
  let m;
  while ((m = re.exec(String(evidence))) !== null) out.add(m[0]);
  return [...out];
}

/**
 * 记一次「被真正引用」：used+1，并写 feedback.confirmed。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} factId
 * @param {string} [note]
 * @returns {boolean} 该条目存在则为 true
 */
export function confirmUsage(db, factId, note = '') {
  const row = db.get(`SELECT id, used FROM fact WHERE id = ?`, factId);
  if (!row) return false;
  db.run(`UPDATE fact SET used = used + 1 WHERE id = ?`, factId);
  db.run(`INSERT INTO feedback (fact_id, at, signal, note) VALUES (?, ?, 'confirmed', ?)`, factId, nowIso(), note);
  return true;
}

/**
 * 人显式作废（→ archived，不物理删）。
 *
 * 作废后父 L2 标 stale；作废 L2 时其下 L3 变为未归类。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id
 * @param {string} reason
 * @returns {{ok: true, id: string, status: string, layer: string, orphaned: number} | {ok: false, code: string, message: string, hint: string}}
 */
export function forget(db, id, reason) {
  const row = /** @type {FactRow|undefined} */ (db.get(`SELECT * FROM fact WHERE id = ?`, id));
  if (!row) {
    return { ok: false, code: 'E_NOT_FOUND', message: `没有 ${id}`, hint: '先用 memory_recall 确认 id' };
  }
  const why = tidy(reason);
  let orphaned = 0;
  db.tx((tx) => {
    tx.run(`UPDATE fact SET status = 'archived' WHERE id = ?`, id);
    tx.run(
      `INSERT INTO feedback (fact_id, at, signal, note) VALUES (?, ?, 'refuted', ?)`,
      id,
      nowIso(),
      why || 'memory_forget',
    );
    // 作废后父 L2 标「待更新」
    markParentStale(tx, row.parent_id);
    if (row.layer === 'L2') {
      const kids = tx.get(
        `SELECT COUNT(*) AS n FROM fact WHERE parent_id = ? AND status = 'active'`,
        id,
      );
      orphaned = kids ? Number(kids.n) || 0 : 0;
      // L2 内的 L3 归为未归类（parent_id=''）
      tx.run(`UPDATE fact SET parent_id = '' WHERE parent_id = ? AND status = 'active'`, id);
    }
  });
  return { ok: true, id, status: 'archived', layer: row.layer, orphaned };
}

/**
 * 恢复一条被作废 / 取代的条目（人工发起）。
 *
 * 恢复前校验层级：父必须还活着，L2 必须有父。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id
 * @returns {{ok: boolean, message?: string}}
 */
export function restore(db, id) {
  const row = /** @type {FactRow|undefined} */ (db.get(`SELECT * FROM fact WHERE id = ?`, id));
  if (!row) return { ok: false, message: `没有 ${id}` };
  const check = checkLayerShape(db, {
    scope: row.scope,
    layer: /** @type {'L1'|'L2'|'L3'} */ (row.layer),
    parentId: row.parent_id,
    claim: row.claim,
    selfId: row.layer === 'L1' ? id : '',
  });
  if (!check.ok) return { ok: false, message: `${check.code}: ${check.message}` };
  db.run(`UPDATE fact SET status = 'active' WHERE id = ?`, id);
  return { ok: true };
}

/**
 * 人确认过的结论（verified_at）。只在人发起的路径上调用。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} id
 * @returns {boolean}
 */
export function markVerified(db, id) {
  const row = db.get(`SELECT id FROM fact WHERE id = ?`, id);
  if (!row) return false;
  db.run(`UPDATE fact SET verified_at = ? WHERE id = ?`, nowIso(), id);
  return true;
}

/**
 * 各 scope 的 active 条数。
 *
 * @param {import('./db.js').MemoryDb} db
 * @returns {Record<string, number>}
 */
export function countByScope(db) {
  /** @type {Record<string, number>} */
  const out = { global: 0, project: 0, local: 0 };
  const rows = db.all(
    `SELECT scope, COUNT(*) AS n FROM fact WHERE status = 'active' GROUP BY scope`,
  );
  for (const r of rows) out[String(r.scope)] = Number(r.n) || 0;
  return out;
}

/**
 * 最近 N 天内被取代的条数。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {number} days
 * @returns {number}
 */
export function recentlySuperseded(db, days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const row = db.get(
    `SELECT COUNT(*) AS n FROM fact WHERE status = 'superseded' AND created_at >= ?`,
    since,
  );
  return row ? Number(row.n) || 0 : 0;
}

/**
 * 按条件列条目（UI 记忆 tab / tree.branch 用）。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {{kind?: string, status?: string, layer?: string, parent?: string, limit?: number, offset?: number}} q
 * @returns {FactRow[]}
 */
export function listFacts(db, q = {}) {
  const where = [];
  /** @type {any[]} */
  const params = [];
  if (q.kind) {
    where.push('kind = ?');
    params.push(q.kind);
  }
  if (q.layer) {
    where.push('layer = ?');
    params.push(q.layer);
  }
  if (q.parent !== undefined) {
    where.push('parent_id = ?');
    params.push(q.parent);
  }
  where.push('status = ?');
  params.push(q.status || 'active');
  const limit = Math.max(1, Math.min(500, Number(q.limit) || 50));
  const offset = Math.max(0, Number(q.offset) || 0);
  return db.all(
    `SELECT * FROM fact ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY rowid DESC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );
}

/**
 * 某个会话写入的条目（按 created_at 倒序）。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} sessionId
 * @param {{limit?: number, status?: string}} [opts]
 * @returns {FactRow[]}
 */
export function factsBySession(db, sessionId, opts = {}) {
  const id = String(sessionId ?? '').trim();
  if (id === '') return [];
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 50));
  const status = String(opts.status ?? 'active');
  return db.all(
    `SELECT * FROM fact WHERE session_id = ? AND status = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    id,
    status,
    limit,
  );
}

/**
 * 按 evidence 里的文件指针找关联事实。
 *
 * evidence 形态为「路径」或「路径#L12」，按前缀匹配。
 *
 * @param {import('./db.js').MemoryDb} db
 * @param {string} filePath 已规范化的文件路径（正斜杠）
 * @param {{limit?: number}} [opts]
 * @returns {FactRow[]}
 */
export function factsByEvidenceFile(db, filePath, opts = {}) {
  const p = String(filePath ?? '').trim();
  if (p === '') return [];
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 8));
  return db.all(
    `SELECT * FROM fact
      WHERE status = 'active'
        AND (evidence = ? OR evidence LIKE ? OR evidence LIKE ?)
      ORDER BY rowid DESC LIMIT ?`,
    p,
    `${p}#%`,
    `${p} %`,
    limit,
  );
}

/**
 * 最近被取代的一对（旧 → 新）。
 *
 * @param {import('./db.js').MemoryDb} db
 * @returns {{old: FactRow, by: FactRow}|null}
 */
export function latestSupersedePair(db) {
  const newer = db.all(
    `SELECT * FROM fact WHERE status = 'active' AND supersedes <> '' ORDER BY rowid DESC LIMIT 20`,
  );
  for (const row of newer) {
    const list = parseSupersedes(row.supersedes);
    for (const oldId of list) {
      const old = /** @type {FactRow|undefined} */ (
        db.get(`SELECT * FROM fact WHERE id = ? AND status = 'superseded'`, oldId)
      );
      if (old) return { old, by: /** @type {FactRow} */ (row) };
    }
  }
  return null;
}

/**
 * 把 summary 截断到 SUMMARY_MAX 字符。
 *
 * @param {string} summary
 * @returns {string} 截断后的 summary
 */
export function clampSummary(summary) {
  const s = tidy(summary);
  return charLen(s) > SUMMARY_MAX ? Array.from(s).slice(0, SUMMARY_MAX).join('') : s;
}
