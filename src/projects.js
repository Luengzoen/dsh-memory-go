// 项目作用域注册表：一个项目根一份 MemoryService，库连接按 root 缓存，
// 会话记自己属于哪个 root。

import { resolve } from 'node:path';

import * as log from './log.js';
import { MemoryService } from './memory.js';

/** 同时保持打开的库上限；超了按最久未用淘汰。 */
export const MAX_ROOTS = 6;

/**
 * 把 root 归一化成可比较的键。
 *
 * @param {string} root
 * @returns {string}
 */
function keyOf(root) {
  return resolve(String(root ?? ''));
}

/** 项目根 → 同一个 MemoryService 实例的注册表。 */
export class ProjectRegistry {
  /**
   * @param {{dshHome?: string, fixedRoot?: string, enabled?: boolean,
   *          injectMaxTokens?: number, personaMaxTokens?: number,
   *          personaMaxTokensEach?: number}} [opts]
   *   fixedRoot 非空 = 配置里写死了项目：所有会话都用它，不再按 cwd 解析
   */
  constructor(opts = {}) {
    this.dshHome = opts.dshHome;
    this.fixedRoot =
      typeof opts.fixedRoot === 'string' && opts.fixedRoot.trim() !== ''
        ? resolve(opts.fixedRoot.trim())
        : '';
    /** 每份项目库共用的构造参数（开关与预算取自同一份配置） */
    this.serviceOptions = {
      enabled: opts.enabled,
      injectMaxTokens: opts.injectMaxTokens,
      personaMaxTokens: opts.personaMaxTokens,
      personaMaxTokensEach: opts.personaMaxTokensEach,
    };
    /** 设置页默认项目根；「无会话上下文」的请求落在这里 */
    this.defaultRoot = '';
    /** 持久化的项目选择（selection.json 的内容） */
    this.selected = { id: '', path: '' };
    /** 本次启动解析默认项目的结论 { root, reason } */
    this.bound = null;
    /** 关掉之后，迟到的异步回调不许再改状态 */
    this.closed = false;
    /** @type {Map<string, MemoryService>} root → 实例（插入序即打开序） */
    this.instances = new Map();
    /** @type {Map<string, string>} sessionId → root */
    this.sessions = new Map();
    /** @type {Map<string, Promise<MemoryService>>} root → 正在打开的实例 */
    this.opening = new Map();
    /** 变更出口：root + 事件；由插件挂到「记忆」tab 的 SSE 上 */
    this.onChange = null;
  }

  /** 配置写死了项目时，会话解析一律服从它。 */
  get fixed() {
    return this.fixedRoot !== '';
  }

  /**
   * 某个会话绑到了哪个 root；没绑过返回空串。
   *
   * @param {string} sessionId
   * @returns {string}
   */
  rootOf(sessionId) {
    return this.sessions.get(String(sessionId ?? '')) ?? '';
  }

  /**
   * 最近使用时间刷新：Map 的插入序当 LRU 用。
   *
   * @param {string} root
   */
  touch(root) {
    const hit = this.instances.get(root);
    if (!hit) return;
    this.instances.delete(root);
    this.instances.set(root, hit);
  }

  /**
   * 取已经打开的实例，不开新的（同步路径用：RPC 分派、命令）。
   *
   * @param {string} root
   * @returns {MemoryService|null}
   */
  peek(root) {
    const target = this.fixedRoot || (typeof root === 'string' ? root : '');
    if (target === '') return null;
    return this.instances.get(keyOf(target)) ?? null;
  }

  /**
   * 取某个 root 的实例；没开过就开一份。
   *
   * @param {string} root 项目根绝对路径
   * @returns {Promise<MemoryService|null>} root 为空时返回 null
   */
  async get(root) {
    if (this.closed) return null;
    const target = this.fixedRoot || (typeof root === 'string' && root.trim() !== '' ? keyOf(root) : '');
    if (target === '') return null;

    const hit = this.instances.get(target);
    if (hit) {
      this.touch(target);
      return hit;
    }

    const pending = this.opening.get(target);
    if (pending) return pending;

    const task = (async () => {
      const svc = new MemoryService({
        dshHome: this.dshHome,
        projectRoot: target,
        ...this.serviceOptions,
      });
      svc.changeSink = (event) => this.onChange?.({ ...event, root: target });
      const opened = await svc.open();
      if (!opened.ok) {
        log.error('项目库打不开（%s）：%s', target, opened.error);
      }
      this.instances.set(target, svc);
      this.evict();
      return svc;
    })().finally(() => this.opening.delete(target));

    this.opening.set(target, task);
    return task;
  }

  /**
   * 把一个会话绑到 cwd 推出来的项目根上。
   *
   * @param {string} sessionId
   * @param {string} cwd 会话的工作目录
   * @param {(cwd: string) => string} toRoot cwd → 项目根
   * @returns {Promise<MemoryService|null>}
   */
  async bindSession(sessionId, cwd, toRoot) {
    if (this.fixed) {
      const root = this.fixedRoot;
      this.sessions.set(String(sessionId ?? ''), root);
      return this.get(root);
    }
    const id = String(sessionId ?? '');
    if (typeof cwd !== 'string' || cwd.trim() === '') {
      const known = this.rootOf(id);
      return known === '' ? null : this.get(known);
    }
    const root = toRoot(cwd);
    if (typeof root !== 'string' || root === '') return null;
    if (id !== '') {
      const prev = this.sessions.get(id);
      if (prev !== undefined && prev !== root) log.info('会话 %s 换项目：%s → %s', id, prev, root);
      this.sessions.set(id, root);
    }
    return this.get(root);
  }

  /**
   * 按会话取实例；没绑过返回 null（调用方自己决定回退到哪个项目）。
   *
   * @param {string} sessionId
   * @returns {Promise<MemoryService|null>}
   */
  async forSession(sessionId) {
    const root = this.rootOf(sessionId);
    if (root === '') return null;
    return this.get(root);
  }

  /** 超过上限时，从最久未用的开始关；仍被会话引用的跳过。 */
  evict() {
    if (this.instances.size <= MAX_ROOTS) return;
    /** @type {Set<string>} */
    const pinned = new Set(this.sessions.values());
    for (const root of [...this.instances.keys()]) {
      if (this.instances.size <= MAX_ROOTS) break;
      if (pinned.has(root)) continue;
      const svc = this.instances.get(root);
      this.instances.delete(root);
      try {
        svc?.close();
      } catch {
        // 已经关了
      }
      log.debug('项目库连接超上限，关掉 %s', root);
    }
  }

  /** 收起全部连接。 */
  close() {
    this.closed = true;
    for (const svc of this.instances.values()) {
      try {
        svc.close();
      } catch {
        // 已经关了
      }
    }
    this.instances.clear();
    this.sessions.clear();
    this.opening.clear();
    this.onChange = null;
  }
}
