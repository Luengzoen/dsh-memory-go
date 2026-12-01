// 记忆服务门面：把三个库 + 人格 + 注入状态收成一个对象。
//
// 对外提供 MemoryService / createMemoryService；插件层只负责宿主接线。

import { isAbsolute, relative, resolve } from 'node:path';

import {
  CAP,
  LAYERS,
  LIMIT_MAX,
  PERSONA_CAP,
  PERSONA_SEG,
  RECENT_N,
  NUDGE_IDLE_TURNS,
  NUDGE_THRESHOLD,
  SUPERSEDED_WINDOW_DAYS,
} from './const.js';
import * as log from './log.js';
import { memoryDigest, personaDigest, renderInject, renderPersonaOnly, estimateTokens } from './inject/render.js';
import * as personaFiles from './persona/files.js';
import { buildSuggestion } from './persona/suggest.js';
import {
  findProjectRoot,
  resolveDbPaths,
  resolveDshHome,
  resolvePersonaDir,
  resolveProjectRoot,
} from './paths/resolve.js';
import { checkLimit, recallScoped } from './recall/query.js';
import { ageDays, nowIso } from './score/rank.js';
import { openDb, probeFts5 } from './store/db.js';
import { clean as cleanDb } from './store/clean.js';
import { exportFacts } from './store/export.js';
import { dbFileNameOf } from './store/watch.js';
import {
  clampSummary,
  countByScope,
  confirmUsage,
  factsByEvidenceFile,
  factsBySession,
  findActiveBySubject,
  forget as forgetRow,
  latestSupersedePair,
  listFacts,
  markVerified,
  recentlySuperseded,
  restore as restoreRow,
  write as writeRow,
} from './store/fact.js';
import { addFeedback } from './store/feedback.js';
import { lint as lintDb, promotionCandidates, promote } from './store/lint.js';
import { latestSnapshot, listSnapshots, writeSnapshot } from './store/snapshot.js';
import {
  clearStale as clearStaleFlag,
  expandBranch,
  leafCount,
  rowOf,
  treeOf,
  unclassified,
} from './store/tree.js';

/**
 * 把文件路径归一化成相对项目根、正斜杠的形式。
 *
 * 不在项目内时返回空串（不推别的项目的事实）。
 *
 * @param {string} projectRoot
 * @param {string} filePath
 * @returns {string}
 */
export function normalizeToProject(projectRoot, filePath) {
  const raw = String(filePath ?? '').trim();
  if (raw === '') return '';
  const abs = isAbsolute(raw) ? raw : resolve(projectRoot, raw);
  const rel = relative(projectRoot, abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return '';
  return rel.replace(/\\/g, '/');
}

/**
 * 按 kind 与 claim 内容判定写入 scope，缺省 project。
 *
 * @param {{kind: string, claim: string}} p
 * @returns {'global'|'project'|'local'}
 */
export function judgeScope({ kind, claim }) {
  const text = String(claim ?? '');
  // 本机路径、盘符、硬件、网络相关 → local
  if (
    /(这台机器|本机|本地机器|盘符|[A-Za-z]:\\|C:\\|D:\\|显卡|GPU|网卡|本机端口|hosts|环境变量)/.test(text)
  ) {
    return 'local';
  }
  // 个人偏好 / 语言 / 审美 / 习惯 → global
  if (kind === 'pref' && /(用户|我|回复|回答|语言|中文|英文|语气|简洁|排版|习惯|审美|讨厌|喜欢)/.test(text)) {
    return 'global';
  }
  // 跨项目通用技术 → global
  if (kind === 'tech' && /(通用|任何项目|不论项目|跨项目)/.test(text)) return 'global';
  // 其余 → project
  return 'project';
}

export class MemoryService {
  /**
   * @param {object} opts
   * @param {string} [opts.dshHome]
   * @param {string} [opts.projectRoot]
   * @param {boolean} [opts.enabled]
   * @param {number} [opts.cap]
   * @param {number} [opts.injectMaxTokens]
   * @param {number} [opts.personaMaxTokens]
   * @param {number} [opts.personaMaxTokensEach]
   */
  constructor(opts = {}) {
    this.dshHome = opts.dshHome || resolveDshHome();
    /** 显式配置的 projectRoot 不会被会话 cwd 覆盖 */
    this.projectRootFixed = typeof opts.projectRoot === 'string' && opts.projectRoot.trim() !== '';
    this.projectRoot = this.projectRootFixed
      ? resolve(opts.projectRoot.trim())
      : findProjectRoot(opts.cwd || process.cwd());
    this.paths = resolveDbPaths({ dshHome: this.dshHome, projectRoot: this.projectRoot });
    this.personaDir = resolvePersonaDir(this.dshHome);
    this.enabled = opts.enabled !== false;
    this.cap = opts.injectMaxTokens || opts.cap || CAP;
    // 人格单独记账：它取不回来，不该和记忆争同一个额度
    this.personaCap = opts.personaMaxTokens || opts.personaCap || PERSONA_CAP;
    this.personaMaxEach = opts.personaMaxTokensEach || PERSONA_SEG;

    /** @type {{global: import('./store/db.js').MemoryDb|null, project: import('./store/db.js').MemoryDb|null, local: import('./store/db.js').MemoryDb|null}} */
    this.dbs = { global: null, project: null, local: null };

    /** 会话级注入状态，键为 sessionId */
    this.sessions = new Map();

    /** 同轮同参召回缓存 */
    this.recallCache = new Map();

    this.ready = false;
    /** @type {string} */
    this.lastError = '';

    /** 全局重发标记：置位后任何会话的下一次组装都会消费它 */
    this.pendingGlobalRearm = false;

    /** 项目绑定的来源与结论 */
    this.projectBound = null;
    /** 持久化的项目选择 { id, path }，由插件从 settings 读入 */
    this.selectedProject = { id: '', path: '' };

    /**
     * 变更出口：插件挂进来后，「记忆」tab 收到实时事件；未挂时为 null。
     *
     * @type {((event: {db: string, table: string, op: string}) => void) | null}
     */
    this.changeSink = null;
  }

  /**
   * 通知「记忆」tab：某个库的某张表变了。
   *
   * @param {'project'|'local'|'global'|'all'} scope
   * @param {string} table
   * @param {'insert'|'update'|'delete'} op
   */
  notify(scope, table, op) {
    if (!this.changeSink) return;
    if (scope === 'global') return; // 全局库不在巡视范围
    const db = dbFileNameOf(/** @type {any} */ (scope === 'all' ? 'project' : scope));
    this.changeSink({ db, table, op });
  }

  /**
   * 把服务绑到一个已解析好的项目根上。
   *
   * 落点与当前一致时是空操作。
   *
   * @param {string} root 项目根绝对路径；空串表示没有项目可选
   * @returns {Promise<boolean>} 是否真的换了落点
   */
  async bindProject(root) {
    if (this.projectRootFixed) return false;
    const nextRoot = typeof root === 'string' ? root.trim() : '';
    if (nextRoot === '') {
      this.projectRoot = '';
      this.projectBound = { root: '', reason: 'empty-workspace' };
      return false;
    }
    const abs = resolve(nextRoot);
    if (abs === this.projectRoot && this.dbs.project && !this.dbs.project.closed) return false;

    this.dbs.project?.close();
    this.dbs.local?.close();
    this.dbs.project = null;
    this.dbs.local = null;
    this.ready = false;

    this.projectRoot = abs;
    this.paths = resolveDbPaths({ dshHome: this.dshHome, projectRoot: abs });

    try {
      this.dbs.project = await openDb(this.paths.project);
      this.dbs.local = await openDb(this.paths.local);
      this.ready = Boolean(this.dbs.global);
      this.lastError = '';
      log.info('项目库落点绑到 %s', abs);
      return true;
    } catch (err) {
      this.ready = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      log.error('绑定项目库失败：%o', err);
      return false;
    }
  }

  /**
   * 由会话 cwd 反推 project / local 两个库的落点。
   *
   * 显式绑定过项目时不会生效。
   *
   * @param {string} cwd
   * @param {object} [opts]
   * @param {boolean} [opts.force] 即使显式配置过也改（测试用）
   * @returns {Promise<boolean>} 是否真的换了落点
   */
  async rebindProjectRoot(cwd, opts = {}) {
    if (typeof cwd !== 'string' || cwd.trim() === '') return false;
    if (this.projectRootFixed && !opts.force) return false;
    const nextRoot = resolveProjectRoot(cwd);
    if (nextRoot === this.projectRoot) return false;

    this.dbs.project?.close();
    this.dbs.local?.close();
    this.dbs.project = null;
    this.dbs.local = null;
    this.ready = false;

    this.projectRoot = nextRoot;
    this.paths = resolveDbPaths({ dshHome: this.dshHome, projectRoot: nextRoot });

    try {
      this.dbs.project = await openDb(this.paths.project);
      this.dbs.local = await openDb(this.paths.local);
      this.ready = Boolean(this.dbs.global);
      this.lastError = '';
      log.info('项目库落点切到 %s', nextRoot);
      return true;
    } catch (err) {
      this.ready = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      log.error('重定向项目库失败：%o', err);
      return false;
    }
  }

  /**
   * 打开三个库 + 人格文件。
   *
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async open() {
    try {
      const { global, project, local } = this.paths;
      this.dbs.global = await openDb(global);
      this.dbs.project = await openDb(project);
      this.dbs.local = await openDb(local);
      await personaFiles.ensurePersonaFiles(this.personaDir);
      this.ready = true;
      this.lastError = '';
      return { ok: true };
    } catch (err) {
      this.ready = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      return { ok: false, error: this.lastError };
    }
  }

  /** 关闭三个库。 */
  close() {
    for (const db of Object.values(this.dbs)) db?.close();
    this.ready = false;
  }

  /**
   * @param {'global'|'project'|'local'} scope
   * @returns {import('./store/db.js').MemoryDb|null}
   */
  db(scope) {
    return this.dbs[scope] ?? null;
  }

  /** 状态行的四态：on / idle / off / error */
  state() {
    if (!this.ready || this.lastError) {
      return { state: 'error', reason: this.lastError || '库没打开' };
    }
    if (!this.enabled) return { state: 'off' };
    const counts = this.counts();
    const total = (counts.project ?? 0) + (counts.global ?? 0) + (counts.local ?? 0);
    return { state: total > 0 ? 'on' : 'idle', counts };
  }

  /** 三库 active 条数。 */
  counts() {
    /** @type {Record<string, number>} */
    const out = { global: 0, project: 0, local: 0 };
    for (const scope of /** @type {const} */ (['global', 'project', 'local'])) {
      const db = this.dbs[scope];
      if (!db || db.closed) continue;
      const c = countByScope(db);
      out[scope] = c[scope] ?? 0;
    }
    return out;
  }

  /**
   * 写一条记忆；scope 缺省时由 judgeScope 判定。
   *
   * @param {Record<string, any>} input
   * @param {{allowVerified?: boolean, sessionId?: string}} [opts]
   * @returns {any}
   */
  write(input, opts = {}) {
    const scope = input?.scope || judgeScope({ kind: input?.kind, claim: input?.claim });
    const db = this.db(scope);
    if (!db) return { ok: false, code: 'E_NO_DB', message: `scope=${scope} 的库没打开`, hint: '检查设置页状态行' };
    const sessionId = typeof opts.sessionId === 'string' ? opts.sessionId : '';
    const result = writeRow(db, { ...input, scope, session_id: sessionId }, opts);
    if (result.ok) {
      this.bumpSessionForWrite();
      this.notify(/** @type {any} */ (scope), 'fact', 'insert');
      if (sessionId !== '') {
        // 本会话最近一次写入的时刻，供诊断读取
        this.sessionState(sessionId).lastWriteAt = Date.now();
      }
    }
    return result;
  }

  /**
   * 召回。缺省 scope='project'；scope:'all' 才三库合并。
   *
   * tree:true 时返回该支下全部 active L3，不受 limit 限制。
   *
   * @param {Record<string, any>} input
   * @param {{sessionId?: string, stepKey?: string}} [ctx]
   * @returns {any}
   */
  recall(input = {}, ctx = {}) {
    const limit = checkLimit(input.limit);
    if (!limit.ok) return limit;
    const scope = input.scope || 'project';

    const layer = typeof input.layer === 'string' ? input.layer.trim().toUpperCase() : '';
    if (layer !== '' && !LAYERS.includes(layer)) {
      return {
        ok: false,
        code: 'E_LAYER_SHAPE',
        message: `layer=${JSON.stringify(input.layer)} 不认识`,
        hint: `layer ∈ ${LAYERS.join('/')}，缺省不限层`,
      };
    }

    // 同轮同参去重：直接返回上次结果，不重复计 hits
    const key = ctx.stepKey ? `${ctx.stepKey}|${JSON.stringify({ ...input, limit: limit.value })}` : '';
    if (key && this.recallCache.has(key)) {
      return { ...this.recallCache.get(key), cached: true };
    }

    if (scope !== 'all' && scope !== 'project' && scope !== 'global' && scope !== 'local') {
      return {
        ok: false,
        code: 'E_SHAPE',
        message: `scope=${JSON.stringify(scope)} 不认识`,
        hint: 'scope ∈ project/global/local/all；缺省 project',
      };
    }

    const q = {
      query: input.query,
      subject: input.subject,
      kind: input.kind,
      layer: layer || undefined,
      parent: typeof input.parent === 'string' ? input.parent : undefined,
      tree: input.tree === true,
      scope,
      limit: limit.value,
      includeArchived: input.includeArchived === true,
      includeSuperseded: input.includeSuperseded === true,
    };

    const { hits, total } = recallScoped(this.dbs, q);
    const more = Math.max(0, total - hits.length);

    // 副作用：hits +1、last_hit_at、feedback 'ignored' 一并写入
    const stamp = nowIso();
    /** @type {Set<'global'|'project'|'local'>} */
    const touched = new Set();
    for (const h of hits) {
      const db = this.db(/** @type {any} */ (h.scope));
      if (!db || db.closed) continue;
      db.run(`UPDATE fact SET hits = hits + 1, last_hit_at = ? WHERE id = ?`, stamp, h.id);
      addFeedback(db, h.id, 'ignored', 'recall');
      touched.add(/** @type {any} */ (h.scope));
    }
    for (const scope of touched) {
      this.notify(scope, 'fact', 'update');
      this.notify(scope, 'feedback', 'insert');
    }

    const out = {
      ok: true,
      hits: hits.map((h) => ({
        id: h.id,
        kind: h.kind,
        scope: h.scope,
        layer: h.layer,
        parent_id: h.parent_id,
        stale: h.stale,
        claim: h.claim,
        evidence: h.evidence,
        status: h.status,
        score: h.score,
        age_days: h.age_days,
      })),
      total,
      returned: hits.length,
      more,
      hint:
        q.tree
          ? `已展开这一支的全部事实（${hits.length} 条）`
          : more > 0
            ? `还有 ${more} 条；用 query/subject/layer/parent 收窄，不要 dump 全库`
            : '没有更多了',
    };

    if (key) {
      this.recallCache.set(key, out);
    }
    return out;
  }

  /**
   * 清空同轮召回缓存；插件在每步开始时调用。
   */
  endStep() {
    this.recallCache.clear();
  }

  /**
   * 记忆清洗：只动本项目库。
   *
   * 机械判定能定的部分直接处理（全部可逆：归档、改挂、修悬挂指针），
   * 需要读懂语义的部分作为候选返回，由调用方（模型或人）决定。
   *
   * @returns {{ok: boolean, report?: import('./store/clean.js').CleanReport, message?: string}}
   */
  clean() {
    if (!this.ready) return { ok: false, message: this.lastError || '库没打开' };
    const db = this.db('project');
    if (!db || db.closed) return { ok: false, message: 'project 库没打开' };
    // 别的库只用来判断「evidence 引用的 m-xxxx 是否真的存在」：
    // project 条目引用 global 判据是允许的，不能当成坏引用。
    const peers = ['global', 'local']
      .map((s) => this.db(/** @type {any} */ (s)))
      .filter((p) => p && !p.closed);
    const report = cleanDb(db, { scope: 'project', projectRoot: this.projectRoot, peers });
    if (report.actions.length > 0) {
      this.notify('project', 'fact', 'update');
      this.recallCache.clear();
    }
    return { ok: true, report };
  }

  /** 显式作废（→ archived）。 */
  forget(id, reason) {
    for (const scope of /** @type {const} */ (['project', 'global', 'local'])) {
      const db = this.db(scope);
      if (!db || db.closed) continue;
      const row = db.get(`SELECT id FROM fact WHERE id = ?`, id);
      if (row) {
        const out = forgetRow(db, id, reason);
        if (out.ok) this.notify(scope, 'fact', 'update');
        return out;
      }
    }
    return { ok: false, code: 'E_NOT_FOUND', message: `没有 ${id}`, hint: '先用 memory_recall 确认 id' };
  }

  /** 恢复被作废/取代的条目（UI「恢复旧的」）。 */
  restore(id) {
    for (const scope of /** @type {const} */ (['project', 'global', 'local'])) {
      const db = this.db(scope);
      if (!db || db.closed) continue;
      const row = db.get(`SELECT id FROM fact WHERE id = ?`, id);
      if (row) {
        const out = restoreRow(db, id);
        if (out.ok) this.notify(scope, 'fact', 'update');
        return out;
      }
    }
    return { ok: false, message: `没有 ${id}` };
  }

  /** 人确认一条结论（置 verified_at）。 */
  verify(id) {
    for (const scope of /** @type {const} */ (['project', 'global', 'local'])) {
      const db = this.db(scope);
      if (!db || db.closed) continue;
      if (markVerified(db, id)) {
        this.notify(scope, 'fact', 'update');
        return { ok: true, id };
      }
    }
    return { ok: false, message: `没有 ${id}` };
  }

  /**
   * 写快照，只收 label。
   *
   * @param {{label: string, scope?: string}} p
   */
  async snapshot(p) {
    const scope = /** @type {any} */ (p.scope || 'project');
    const db = this.db(scope) || this.db('project');
    if (!db) return { ok: false, message: 'project 库没打开' };
    const out = writeSnapshot(db, { ...p, projectRoot: this.projectRoot });
    if (out.ok) this.notify(scope, 'snapshot', 'insert');
    return out;
  }

  /** 最近快照 + 多久以前。 */
  snapshotInfo() {
    const db = this.db('project');
    if (!db || db.closed) return { latest: null, ageDays: null };
    const latest = latestSnapshot(db);
    return {
      latest: latest ?? null,
      ageDays: latest ? ageDays(latest.at) : null,
    };
  }

  /** 体检：三库各跑一次。 */
  lint() {
    /** @type {any[]} */
    const results = [];
    for (const scope of /** @type {const} */ (['project', 'global', 'local'])) {
      const db = this.db(scope);
      if (!db || db.closed) continue;
      results.push(lintDb(db, { scope, projectRoot: this.projectRoot }));
    }
    return {
      ok: true,
      results,
      dangling_supersedes: results.flatMap((r) => r.dangling_supersedes),
      dead_evidence: {
        checked: results.reduce((n, r) => n + r.dead_evidence.checked, 0),
        dead: results.reduce((n, r) => n + r.dead_evidence.dead, 0),
        unchecked: results.reduce((n, r) => n + r.dead_evidence.unchecked, 0),
        items: results.flatMap((r) => r.dead_evidence.items),
      },
      empty_branches: results.flatMap((r) => r.empty_branches ?? []),
      single_leaf: results.flatMap((r) => r.single_leaf ?? []),
      stale_summaries: results.flatMap((r) => r.stale_summaries ?? []),
      volatile_summaries: results.flatMap((r) => r.volatile_summaries ?? []),
      aging_state: results.flatMap((r) => r.aging_state ?? []),
      promote_candidates: results.flatMap((r) => r.promote_candidates ?? []),
      counts: this.counts(),
    };
  }

  /** 导出 md 视图。 */
  async exportView() {
    const db = this.db('project');
    if (!db) return { ok: false, message: 'project 库没打开' };
    return exportFacts(db, { projectRoot: this.projectRoot });
  }

  /** 人格吸纳建议条（只出 UI）。 */
  suggestion() {
    return buildSuggestion(this.db('global'));
  }

  /** 采纳建议条：写入人格文件，并把被提炼的 pref 作废 */
  async adoptSuggestion(suggestion) {
    if (!suggestion || !suggestion.target) return { ok: false, message: '没有可采纳的建议' };
    const res = await personaFiles.appendPersonaLine(
      this.personaDir,
      suggestion.target,
      suggestion.suggestion,
    );
    if (!res.ok) return res;
    const db = this.db('global');
    /** @type {string[]} */
    const archived = [];
    if (db) {
      for (const id of suggestion.evidence ?? []) {
        const out = forgetRow(db, id, `提炼进 ${suggestion.target}.md`);
        if (out.ok) archived.push(id);
      }
    }
    // 人格变了 → 该会话下一步重发人格段
    this.markPersonaDirty();
    return { ok: true, target: suggestion.target, archived };
  }

  /** 跨项目同键候选；多项目需要外部传入各 project 库 */
  promotionCandidatesOf(projects) {
    return promotionCandidates(projects);
  }

  /** 晋升落库（人确认后）。 */
  promoteToGlobal({ globalDb, sources }) {
    return promote({
      globalDb: globalDb ?? this.db('global'),
      sources,
      write: (db, input) => writeRow(db, input),
      forget: (db, id, reason) => forgetRow(db, id, reason),
    });
  }

  /** 某个 kind / 某层的列表（UI 记忆 tab 的兜底路径）。 */
  list(kind, status = 'active', limit = 50) {
    const db = this.db('project');
    if (!db) return [];
    return listFacts(db, { kind, status, limit });
  }

  /** 分层统计（状态行与抽屉条数用） */
  layerCounts(scope = 'project') {
    const db = this.db(/** @type {any} */ (scope));
    if (!db || db.closed) return { l1: 0, l2: 0, l3: 0, stale: 0 };
    /** @type {Record<string, number>} */
    const row = {};
    for (const r of db.all(
      `SELECT layer, COUNT(*) AS n FROM fact WHERE scope = ? AND status = 'active' GROUP BY layer`,
      scope,
    )) {
      row[String(r.layer)] = Number(r.n) || 0;
    }
    const staleRow = db.get(
      `SELECT COUNT(*) AS n FROM fact WHERE scope = ? AND layer = 'L2' AND status = 'active' AND stale = 1`,
      scope,
    );
    return {
      l1: row.L1 ?? 0,
      l2: row.L2 ?? 0,
      l3: row.L3 ?? 0,
      stale: staleRow ? Number(staleRow.n) || 0 : 0,
    };
  }

  /** 最近一对「旧 → 新」取代。 */
  supersedePair() {
    const db = this.db('project');
    return db ? latestSupersedePair(db) : null;
  }

  /** 最近 7 天被取代的条数。 */
  supersededRecent() {
    const db = this.db('project');
    return db ? recentlySuperseded(db, SUPERSEDED_WINDOW_DAYS) : 0;
  }

  /**
   * 这个项目最近一次写入距今多少天（用于「零写入提醒」）。
   *
   * 空库返回 NaN。
   *
   * @returns {number}
   */
  lastWriteAgeDays() {
    const db = this.db('project');
    if (!db || db.closed) return Number.NaN;
    const row = db.get(`SELECT MAX(created_at) AS latest FROM fact WHERE status <> 'archived'`);
    const latest = row?.latest;
    if (typeof latest !== 'string' || latest === '') return Number.NaN;
    return ageDays(latest);
  }

  /**
   * 组装开场注入。
   *
   * 注入内容不依赖 query：全部 active L1、其下 active L2、最近 RECENT_N 条 active L3。
   *
   * @param {object} p
   * @param {string} p.sessionId
   * @param {number} [p.turn]
   * @param {number} [p.step]
   * @returns {Promise<{kind: 'full'|'persona', text: string, tokens: number, memoryDigest: string, personaDigest: string} | null>}
   */
  async buildInjection({ sessionId, turn = 1, step = 1 }) {
    if (!this.enabled) return null;
    if (!this.ready) return null;

    const st = this.sessionState(sessionId);
    const isOpening = turn === 1 && step === 1;
    // 全局重发标记对任何会话的第一次组装都生效
    const rearmed = st.rearmed || this.pendingGlobalRearm;
    const personaDirty = st.personaDirty;

    if (!isOpening && !rearmed && !personaDirty) return null;

    const persona = await personaFiles.readPersona(this.personaDir);
    const pDigest = personaDigest(persona);

    // 只重发人格段：人格文件变了但不需要整段重注入时走这里
    if (!isOpening && !rearmed && personaDirty) {
      const text = renderPersonaOnly(persona, { maxTokensEach: this.personaMaxEach });
      st.personaDirty = false;
      st.personaSegDigest = pDigest;
      if (!text) return null;
      return { kind: 'persona', text, tokens: estimateTokens(text), memoryDigest: st.memorySegDigest, personaDigest: pDigest };
    }

    const layout = this.structureForInject();
    const rendered = renderInject({
      persona,
      branches: layout.branches,
      recent: layout.recent,
      unclassified: layout.unclassified,
      counts: this.counts(),
      layers: layout.layers,
      supersededRecent: this.supersededRecent(),
      cap: this.cap,
      personaCap: this.personaCap,
      recentN: RECENT_N,
      personaMaxEach: this.personaMaxEach,
      lastWriteAgeDays: this.lastWriteAgeDays(),
    });

    st.rearmed = false;
    this.pendingGlobalRearm = false;
    st.personaDirty = false;
    st.injectedFull = (st.injectedFull ?? 0) + 1;
    st.memorySegDigest = memoryDigest([
      ...layout.branches.flatMap((b) => [b.id, ...b.children.map((c) => c.id)]),
      ...layout.recent.map((h) => h.id),
    ]);
    st.personaSegDigest = pDigest;

    // 注入带出的条目同样计 hits，与 recall 一致
    const stamp = nowIso();
    const db = this.db('project');
    const touched = [...layout.recent.map((h) => h.id), ...layout.branches.map((b) => b.id)];
    if (db && touched.length > 0) {
      for (const id of touched) {
        db.run(`UPDATE fact SET hits = hits + 1, last_hit_at = ? WHERE id = ?`, stamp, id);
      }
    }

    return {
      kind: 'full',
      text: rendered.text,
      tokens: rendered.tokens,
      memoryTokens: rendered.memoryTokens,
      personaTokens: rendered.personaTokens,
      keptFacts: rendered.keptFacts,
      droppedFacts: rendered.droppedFacts,
      thin: rendered.thin,
      totalActive: layout.totalActive,
      memoryDigest: st.memorySegDigest,
      personaDigest: pDigest,
    };
  }

  /**
   * 注入用的三段数据，一次取齐。
   *
   * @returns {{
   *   branches: import('./store/tree.js').TreeNode[] extends never ? never : any[],
   *   recent: any[],
   *   unclassified: number,
   *   layers: {l1: number, l2: number, l3: number, stale: number},
   *   totalActive: number,
   * }}
   */
  structureForInject() {
    const db = this.db('project');
    if (!db || db.closed) {
      return { branches: [], recent: [], unclassified: 0, layers: { l1: 0, l2: 0, l3: 0, stale: 0 }, totalActive: 0 };
    }

    const tree = treeOf(db, 'project');

    // 「最近变化」按 created_at 取；score 只用于召回排序
    const recent = db.all(
      `SELECT * FROM fact
       WHERE scope = 'project' AND layer = 'L3' AND status = 'active'
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      RECENT_N,
    );
    const nowMs = Date.now();
    const hits = recent.map((r, i) => ({
      id: String(r.id),
      kind: String(r.kind),
      scope: 'project',
      claim: String(r.claim),
      evidence: String(r.evidence),
      status: String(r.status),
      layer: /** @type {'L3'} */ ('L3'),
      parent_id: String(r.parent_id ?? ''),
      stale: Number(r.stale) === 1,
      score: 0,
      age_days: Math.max(0, Math.round(ageDays(String(r.created_at), nowMs)) || 0),
      // 写入顺序，同刻写入时用于稳定排序
      _order: i,
    }));

    const l1 = tree.branches.length;
    const l2 = tree.branches.reduce((n, b) => n + b.children.length, 0);
    const stale = tree.branches.reduce(
      (n, b) => n + b.children.filter((c) => c.stale).length,
      0,
    );
    const l3Row = db.get(
      `SELECT COUNT(*) AS n FROM fact WHERE scope = 'project' AND layer = 'L3' AND status = 'active'`,
    );

    return {
      branches: tree.branches,
      recent: hits,
      unclassified: unclassified(db, 'project').length,
      layers: { l1, l2, l3: l3Row ? Number(l3Row.n) || 0 : 0, stale },
      totalActive: this.counts().project ?? 0,
    };
  }

  /**
   * 把某个 L2 标成「待更新」。
   *
   * 正常路径由 write() 自动完成；这个方法供 RPC / 测试与手工改库后的对齐用。
   *
   * @param {string} id L2 的 id
   * @returns {{ok: boolean, message?: string}}
   */
  markParentStale(id) {
    const db = this.db('project');
    if (!db || db.closed) return { ok: false, message: 'project 库没打开' };
    const row = rowOf(db, id);
    if (!row) return { ok: false, message: `没有 ${id}` };
    if (row.layer !== 'L2') return { ok: false, message: `${id} 是 ${row.layer}，只有 L2 有 stale 语义` };
    db.run(`UPDATE fact SET stale = 1 WHERE id = ?`, id);
    return { ok: true };
  }

  /**
   * 清掉某个 L2 的「待更新」。
   *
   * 正常路径由取代写入自动达成；这个方法给内容未变、只确认过一遍的场景。
   *
   * @param {string} id
   * @returns {{ok: boolean, message?: string}}
   */
  clearStale(id) {
    const db = this.db('project');
    if (!db || db.closed) return { ok: false, message: 'project 库没打开' };
    const row = rowOf(db, id);
    if (!row) return { ok: false, message: `没有 ${id}` };
    return clearStaleFlag(db, id) ? { ok: true } : { ok: true, message: '本来就不是待更新' };
  }

  /**
   * 整棵树（UI 左栏用）。
   *
   * @param {string} [scope]
   */
  tree(scope = 'project') {
    const db = this.db(/** @type {any} */ (scope));
    if (!db || db.closed) return { ok: false, message: `${scope} 库没打开` };
    const t = treeOf(db, scope);
    const l3Row = db.get(
      `SELECT COUNT(*) AS n FROM fact WHERE scope = ? AND layer = 'L3' AND status = 'active'`,
      scope,
    );
    const stale = t.branches.reduce((n, b) => n + b.children.filter((c) => c.stale).length, 0);
    return {
      ok: true,
      scope,
      branches: t.branches,
      unclassified: t.unclassified,
      layers: {
        l1: t.branches.length,
        l2: t.branches.reduce((n, b) => n + b.children.length, 0),
        l3: l3Row ? Number(l3Row.n) || 0 : 0,
        stale,
      },
    };
  }

  /**
   * 某一支下的全部 L3（UI 右栏用）。
   *
   * @param {string} id L1 或 L2 的 id
   * @param {string} [scope]
   */
  branch(id, scope = 'project') {
    const db = this.db(/** @type {any} */ (scope));
    if (!db || db.closed) return { ok: false, message: `${scope} 库没打开` };
    const r = expandBranch(db, String(id ?? ''));
    if (!r.ok) return r;
    return {
      ok: true,
      scope,
      node: r.node,
      parent: r.parent,
      facts: r.facts.map((f) => ({
        id: f.id,
        kind: f.kind,
        claim: f.claim,
        evidence: f.evidence,
        layer: f.layer,
        parent_id: f.parent_id,
        stale: Number(f.stale) === 1,
        created_at: f.created_at,
        verified_at: f.verified_at,
        age_days: Math.round(ageDays(f.created_at)) || 0,
      })),
      empty: r.facts.length === 0,
      leaf_count: r.node ? leafCount(db, /** @type {any} */ (r.node.id)) : 0,
    };
  }

  /**
   * 建一个节点（UI 的「+ 新分类」与「改摘要」都走这条写入路径）。
   *
   * 写入时允许置 verified。
   *
   * @param {Record<string, any>} input
   * @returns {any}
   */
  createNode(input) {
    return this.write(input, { allowVerified: true });
  }

  /**
   * 会话状态；compaction / end 后由 markRearmed 置位。
   *
   * @param {string} sessionId
   * @returns {{rearmed: boolean, personaDirty: boolean, injectedFull: number, memorySegDigest: string, personaSegDigest: string}}
   */
  sessionState(sessionId) {
    let st = this.sessions.get(sessionId);
    if (!st) {
      st = {
        rearmed: false,
        personaDirty: false,
        injectedFull: 0,
        memorySegDigest: '',
        personaSegDigest: '',
        /** 本会话最近一次写入的时刻（ms）；0 表示还没写过 */
        lastWriteAt: 0,
        /** 本会话已给出过的窗口次数 */
        nudgeCount: 0,
        /** 跳过的次数，按 reason 分组；用于看门槛是否过严 */
        nudgeSkipped: /** @type {Record<string, number>} */ ({}),
        /** 上次窗口发生在哪个 turn；同 turn 不重复给 */
        nudgedTurn: 0,
        /** 已推送过关联事实的文件路径，避免同一文件重复推 */
        pushedFiles: new Set(),
      };
      this.sessions.set(sessionId, st);
    }
    return st;
  }

  /** 压缩结束，下一步重发一次注入 */
  markRearmed(sessionId) {
    this.sessionState(sessionId).rearmed = true;
  }

  /** 人格文件被改 → 下一步只重发人格段。 */
  markPersonaDirty() {
    for (const st of this.sessions.values()) st.personaDirty = true;
  }

  /** 写入后不重注入，只清同轮召回缓存 */
  bumpSessionForWrite() {
    this.recallCache.clear();
  }

  /** 开关：只改内存布尔，下一步生效；打开时置 rearmed */
  setEnabled(next) {
    const before = this.enabled;
    this.enabled = !!next;
    if (!before && this.enabled) {
      // 新会话由全局标记兜住
      for (const st of this.sessions.values()) st.rearmed = true;
      this.pendingGlobalRearm = true;
    }
    return this.enabled;
  }

  /** 设置页需要的全部读数（一次 RPC 拿全）。 */
  async statusSnapshot() {
    const st = this.state();
    const persona = await personaFiles.personaStats(this.personaDir).catch(() => ({}));
    const personaText = await personaFiles.readPersona(this.personaDir).catch(() => ({ SOUL: '', IDENTITY: '', USER: '' }));
    const layout = this.structureForInject();
    let injectPreview = { tokens: 0, personaTokens: 0, memoryTokens: 0, text: '' };
    try {
      const rendered = renderInject({
        persona: /** @type {any} */ (personaText),
        branches: layout.branches,
        recent: layout.recent,
        unclassified: layout.unclassified,
        counts: this.counts(),
        layers: layout.layers,
        supersededRecent: this.supersededRecent(),
        cap: this.cap,
        personaCap: this.personaCap,
        recentN: RECENT_N,
        personaMaxEach: this.personaMaxEach,
      });
      injectPreview = {
        tokens: rendered.tokens,
        personaTokens: rendered.personaTokens,
        memoryTokens: rendered.memoryTokens,
        text: rendered.text,
        keptFacts: rendered.keptFacts,
        droppedFacts: rendered.droppedFacts,
        thin: rendered.thin,
        personaEach: rendered.personaEach,
        truncatedPersona: rendered.truncatedPersona,
      };
    } catch {
      // 渲染失败时 injectPreview 保持零值
    }
    const snap = this.snapshotInfo();
    return {
      ok: this.ready,
      state: st.state,
      reason: st.reason ?? '',
      enabled: this.enabled,
      counts: this.counts(),
      layers: layout.layers,
      unclassified: layout.unclassified,
      supersededRecent: this.supersededRecent(),
      persona,
      personaText,
      inject: injectPreview,
      cap: this.cap,
      personaCap: this.personaCap,
      recentN: RECENT_N,
      limitMax: LIMIT_MAX,
      snapshot: snap.latest
        ? { at: snap.latest.at, label: snap.latest.label, ageDays: snap.ageDays }
        : null,
      projectRoot: this.projectRoot,
      projectBound: this.projectBound ?? null,
      selectedProject: this.selectedProject ?? null,
      dshHome: this.dshHome,
    };
  }

  /** doctor：环境自检（路径解析、DB 可写、FTS5 探测） */
  async doctor() {
    const fts = await probeFts5();
    const writable = {};
    for (const scope of /** @type {const} */ (['global', 'project', 'local'])) {
      const db = this.db(scope);
      if (!db) {
        writable[scope] = '未打开';
        continue;
      }
      try {
        db.run(`INSERT INTO meta (k, v) VALUES ('__probe', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, nowIso());
        writable[scope] = 'ok';
      } catch (err) {
        writable[scope] = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      node: process.versions.node,
      ready: this.ready,
      error: this.lastError,
      fts5: fts,
      writable,
      paths: this.paths,
      personaDir: this.personaDir,
      projectRoot: this.projectRoot,
      dshHome: this.dshHome,
      counts: this.counts(),
    };
  }

  /** 一条记忆的完整行（UI 详情用）。 */
  describe(id) {
    for (const scope of /** @type {const} */ (['project', 'global', 'local'])) {
      const db = this.db(scope);
      if (!db || db.closed) continue;
      const row = db.get(`SELECT * FROM fact WHERE id = ?`, id);
      if (row) return { ok: true, fact: row, scope };
    }
    return { ok: false, message: `没有 ${id}` };
  }

  /** 直接引用某条记忆（模型在 evidence 里写了 id 时）。 */
  confirmLegacy(id) {
    return this.confirm(id, 'explicit');
  }

  /** 某个字段是否已被同 subject 占用（UI 写入前的预检）。 */
  subjectTaken(scope, subject) {
    const db = this.db(/** @type {any} */ (scope));
    if (!db) return null;
    return findActiveBySubject(db, scope, subject) ?? null;
  }

  /**
   * 某个会话写入的条目。
   *
   * @param {string} sessionId
   * @param {{scope?: 'project'|'global'|'local', limit?: number}} [opts]
   * @returns {{ok: boolean, session_id: string, facts: any[], message?: string}}
   */
  factsOfSession(sessionId, opts = {}) {
    const scope = opts.scope ?? 'project';
    const db = this.db(scope);
    if (!db || db.closed) return { ok: false, session_id: sessionId, facts: [], message: `${scope} 库没打开` };
    const rows = factsBySession(db, sessionId, { limit: opts.limit });
    return {
      ok: true,
      session_id: String(sessionId ?? ''),
      facts: rows.map((r) => ({
        id: String(r.id),
        layer: String(r.layer),
        kind: String(r.kind),
        claim: String(r.claim),
        evidence: String(r.evidence),
        parent_id: String(r.parent_id ?? ''),
        created_at: String(r.created_at),
      })),
    };
  }

  /**
   * 某个文件在记忆里挂了哪些事实。
   *
   * 路径先相对项目根归一化，再按 evidence 前缀匹配；同一会话里同一个文件只推一次。
   *
   * @param {string} filePath 绝对路径或相对项目根的路径
   * @param {string} sessionId
   * @returns {{facts: {id: string, kind: string, claim: string, evidence: string}[], fresh: boolean}}
   */
  factsForFile(filePath, sessionId) {
    const db = this.db('project');
    if (!db || db.closed) return { facts: [], fresh: false };

    const rel = normalizeToProject(this.projectRoot, filePath);
    if (rel === '') return { facts: [], fresh: false };

    const st = sessionId === '' ? null : this.sessionState(sessionId);
    if (st && st.pushedFiles.has(rel)) return { facts: [], fresh: false };

    let rows = [];
    try {
      rows = factsByEvidenceFile(db, rel, { limit: 8 });
      // 早期条目可能记的是绝对路径
      if (rows.length === 0 && rel !== filePath) {
        rows = factsByEvidenceFile(db, String(filePath).replace(/\\/g, '/'), { limit: 8 });
      }
    } catch {
      return { facts: [], fresh: false };
    }
    if (rows.length === 0) return { facts: [], fresh: false };

    if (st) st.pushedFiles.add(rel);
    return {
      facts: rows.map((r) => ({
        id: String(r.id),
        kind: String(r.kind),
        claim: String(r.claim),
        evidence: String(r.evidence),
      })),
      fresh: true,
    };
  }

  /**
   * 闭环窗口：这个 turn 要不要派发一次「整理 + 记」的判断窗口。
   *
   * 四道判定，全部要过才给窗口：
   *   1. 同一 turn 只派发一次（turn-stopping 可能被重试触发两次）
   *   2. 本轮已经 memory_write 过 → 不推（写过了不用再提醒）
   *   3. 活动分 ≥ {@link NUDGE_THRESHOLD} → 推
   *   4. 距上次写入 ≥ {@link NUDGE_IDLE_TURNS} 轮 → 推（保底，防长期静默）
   *
   * 第 3 条是**按事实筛**，不是按时间压：零工具调用的纯对话轮本来就没东西可记，
   * 跳过它是纠正。不要和已经删掉的会话上限 / 写入冷却归为一类——那几个按时间
   * 压制窗口，与「该记就记」的语义相反，删得对。
   *
   * @param {string} sessionId
   * @param {number} turn
   * @param {number} [activity] 本 turn 的活动分（整数）
   * @param {{wroteThisTurn?: boolean, lastWriteTurn?: number}} [ctx] 由插件侧传入
   * @returns {{nudge: boolean, reason: string}}
   */
  shouldNudge(sessionId, turn, activity = 0, ctx = {}) {
    if (!this.enabled || !this.ready) return { nudge: false, reason: 'disabled' };
    const st = this.sessionState(sessionId);
    if (st.nudgedTurn === turn) return { nudge: false, reason: 'already-nudged-this-turn' };
    if (ctx.wroteThisTurn === true) return { nudge: false, reason: 'wrote-this-turn' };

    if (activity >= NUDGE_THRESHOLD) return { nudge: true, reason: 'activity' };

    // 保底：多久没写过了。没写过（0）也按「一直没写」算。
    if (NUDGE_IDLE_TURNS > 0) {
      const last = Number.isFinite(ctx.lastWriteTurn) ? ctx.lastWriteTurn : 0;
      const idle = turn - last;
      if (last === 0 ? turn >= NUDGE_IDLE_TURNS : idle >= NUDGE_IDLE_TURNS) {
        return { nudge: true, reason: 'idle' };
      }
    }

    return { nudge: false, reason: 'low-activity' };
  }

  /**
   * 记一次窗口已给出。
   *
   * @param {string} sessionId
   * @param {number} turn
   */
  markNudged(sessionId, turn) {
    const st = this.sessionState(sessionId);
    st.nudgeCount += 1;
    st.nudgedTurn = turn;
  }

  /**
   * 记一次窗口被跳过及原因，供遥测看门槛是否过严。
   *
   * @param {string} sessionId
   * @param {string} reason
   */
  markNudgeSkipped(sessionId, reason) {
    const st = this.sessionState(sessionId);
    const key = String(reason ?? 'unknown');
    st.nudgeSkipped[key] = (st.nudgeSkipped[key] ?? 0) + 1;
  }

  /**
   * 记一次「被真正引用」：used +1。
   *
   * @param {string} id
   * @param {string} [note]
   * @returns {{ok: boolean, id?: string, message?: string}}
   */
  confirm(id, note = '') {
    for (const scope of /** @type {const} */ (['project', 'global', 'local'])) {
      const db = this.db(scope);
      if (!db || db.closed) continue;
      if (confirmUsage(db, id, note || 'explicit')) {
        this.notify(scope, 'fact', 'update');
        this.notify(scope, 'feedback', 'insert');
        return { ok: true, id };
      }
    }
    return { ok: false, message: `没有 ${id}` };
  }
}

/**
 * 构造并打开服务实例；打开失败时抛出。
 *
 * @param {object} [opts]
 * @returns {Promise<MemoryService>}
 */
export async function createMemoryService(opts = {}) {
  const svc = new MemoryService(opts);
  const res = await svc.open();
  if (!res.ok) throw new Error(`记忆库打不开：${res.error}`);
  return svc;
}

export { clampSummary, estimateTokens, listSnapshots };
