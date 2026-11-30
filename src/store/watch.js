// 记忆库变更推送：进程内钩子 + 目录监视兜底，合成一条事件流。
//
// 两层：
//   1. 进程内：MemoryService 的写出口直接 emit，精确到 scope/表/操作，零延迟。
//   2. 跨进程：fs.watch 监视 `.dsh/memory/` 目录（不是 .db-wal —— checkpoint 会
//      截断重建），事件后 debounce，再用 PRAGMA data_version 比对；它只反映其它
//      连接的提交，所以本进程自己的写不会自激。
//
// 只向下游推「有变化」，不推行内容：内容由客户端按需重取，避免两处状态打架。

import { watch } from 'node:fs';
import { join } from 'node:path';

/** 目录事件的合并窗口（ms）：一次事务会连打好几个 fs 事件。 */
const DEBOUNCE_MS = 250;

/** 心跳间隔（ms）：超过这个时间没数据就发一行注释，避免中间层掐断空闲连接。 */
const HEARTBEAT_MS = 25_000;

/**
 * 把 scopes 映射到记忆库文件名。
 *
 * @param {'project'|'local'|'global'} scope
 * @returns {string}
 */
export function dbFileNameOf(scope) {
  return scope === 'local' ? 'local.db' : 'project.db';
}

/**
 * 变更广播：订阅者收到 `{ db, table, op, at }`。
 */
export class ChangeFeed {
  /**
   * @param {{dir: string, dataVersion: (key: string) => Promise<number|null>}} opts
   *   dir: 记忆库目录；dataVersion: 某个库的 data_version 读取器
   */
  constructor({ dir, dataVersion }) {
    this.dir = dir;
    this.dataVersion = dataVersion;
    /** @type {Set<(event: any) => void>} */
    this.listeners = new Set();
    /** @type {Map<string, number>} */
    this.seen = new Map();
    /** @type {ReturnType<typeof watch>|null} */
    this.watcher = null;
    /** @type {NodeJS.Timeout|null} */
    this.timer = null;
    this.disposed = false;
  }

  /** 开始监视目录；目录不存在就静默跳过（下一轮由进程内钩子兜底）。 */
  start() {
    if (this.watcher || this.disposed) return;
    try {
      this.watcher = watch(this.dir, { persistent: false }, () => this.schedule());
      this.watcher.on('error', () => this.stopWatcher());
    } catch {
      // 目录不在或平台不支持：只留进程内钩子
    }
  }

  /**
   * 换项目：关掉旧监视器、清掉旧基线，下一次订阅重新 start。
   *
   * @param {string} dir
   */
  moveTo(dir) {
    if (dir === this.dir) return;
    const wasWatching = this.watcher !== null;
    this.stopWatcher();
    this.dir = dir;
    this.seen.clear();
    if (wasWatching) this.start();
  }

  stopWatcher() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      this.watcher?.close();
    } catch {
      // 已关闭
    }
    this.watcher = null;
  }

  /** 合并窗口内的目录事件只触发一次比对。 */
  schedule() {
    if (this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.compare();
    }, DEBOUNCE_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  /** 逐库比对 data_version，只对外部提交发事件。 */
  async compare() {
    for (const key of ['project.db', 'local.db']) {
      let version = null;
      try {
        version = await this.dataVersion(key);
      } catch {
        continue;
      }
      if (version === null) continue;
      const prev = this.seen.get(key);
      this.seen.set(key, version);
      if (prev === undefined || prev === version) continue;
      this.publish({ db: key, table: '', op: 'external', at: new Date().toISOString() });
    }
  }

  /**
   * 订阅。
   *
   * @param {(event: any) => void} fn
   * @returns {() => void}
   */
  subscribe(fn) {
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) this.stopWatcher();
    };
  }

  /**
   * 广播一条变更；`op` 取 insert / update / delete / external。
   *
   * @param {{db: string, table?: string, op: string, at?: string}} event
   */
  publish(event) {
    if (this.disposed) return;
    const full = { at: new Date().toISOString(), ...event };
    for (const fn of [...this.listeners]) {
      try {
        fn(full);
      } catch {
        // 单个订阅者出错不影响其他订阅者
      }
    }
  }

  /** 关掉计时器和监视器。 */
  dispose() {
    this.disposed = true;
    this.stopWatcher();
    this.listeners.clear();
    this.seen.clear();
  }
}

/** SSE 心跳间隔，供路由层复用。 */
export const SSE_HEARTBEAT_MS = HEARTBEAT_MS;

/**
 * 记忆库目录的绝对路径。
 *
 * @param {string} projectRoot
 * @returns {string}
 */
export function memoryDirOf(projectRoot) {
  return join(projectRoot, '.dsh', 'memory');
}
