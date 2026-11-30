// 「记忆」tab 的 Host 侧：只读巡检 RPC + 变更 SSE。
//
// 与设置页共用同一个 RPC 端点（同源校验与体积上限已在 handleRpc 里做过），
// 这里只负责方法分派和一条长连接。巡检连接一律 readOnly + query_only，
// 不接受任何写操作。

import { MemoryBrowser } from '../../src/store/browse.js';
import { ChangeFeed, memoryDirOf, SSE_HEARTBEAT_MS } from '../../src/store/watch.js';

/** SSE 端点；Client 面按同一路径订阅。 */
export const EVENTS_PATH = '/dsh-memory-go/events';

/**
 * 巡检 Host：浏览器面与变更流共用一份连接池。
 */
export class BrowseHost {
  /**
   * @param {{svc: import('../../src/memory.js').MemoryService,
   *          logger?: {warn: Function, error: Function}}} p
   */
  constructor({ svc, logger }) {
    this.svc = svc;
    this.logger = logger ?? { warn() {}, error() {} };
    /** @type {MemoryBrowser|null} */
    this.browser = null;
    /** @type {ChangeFeed|null} */
    this.feed = null;
    /** @type {Set<(line: string) => void>} */
    this.clients = new Set();
    /** @type {NodeJS.Timeout|null} */
    this.heartbeat = null;
  }

  /** 惰性建巡检连接：项目根可能晚于插件就绪才定下来。 */
  ensure() {
    const root = this.svc.projectRoot;
    if (this.browser === null) {
      this.browser = new MemoryBrowser({ projectRoot: root });
    } else {
      this.browser.moveTo(root);
    }
    if (this.feed === null) {
      this.feed = new ChangeFeed({
        dir: memoryDirOf(root),
        dataVersion: (key) => this.versionOf(key),
      });
      this.feed.subscribe((event) => this.broadcast(event));
      // 进程内写出口也汇到同一条流：精确到表，零延迟。
      this.svc.changeSink = (event) => this.feed?.publish(event);
    } else {
      this.feed.moveTo(memoryDirOf(root));
    }
    return this.browser;
  }

  /**
   * 读某个库的 data_version；只反映其它连接的提交。
   *
   * @param {string} key
   * @returns {Promise<number|null>}
   */
  async versionOf(key) {
    const browser = this.browser;
    if (!browser) return null;
    return browser.dataVersion(key);
  }

  /**
   * 巡检 RPC 分派。只读：没有写方法，也不接受 SQL。
   *
   * @param {string} method
   * @param {Record<string, any>} params
   * @returns {Promise<{ok: boolean, [k: string]: any}>}
   */
  async rpc(method, params) {
    const browser = this.ensure();
    switch (method) {
      case 'browse.databases':
        return browser.databases();
      case 'browse.tables':
        return browser.tables(String(params.db ?? ''));
      case 'browse.page':
        return browser.page(String(params.db ?? ''), String(params.table ?? ''), {
          limit: params.limit,
          anchor: params.anchor ?? null,
          offset: params.offset,
        });
      default:
        return { ok: false, message: `未知巡检方法 ${method}` };
    }
  }

  /**
   * SSE handler：挂住响应，推变更事件。
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  handler(req, res) {
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');

    /** @type {(line: string) => void} */
    const send = (line) => {
      try {
        res.write(line);
      } catch {
        // 客户端已经走了
      }
    };
    this.clients.add(send);
    this.ensure();
    this.startHeartbeat();

    // 连上先给一次「可能已有外部改动」的基线，避免首帧空窗期漏掉
    void this.versionOf('project.db').then((v) => {
      if (v !== null) send(`event: hello\ndata: ${JSON.stringify({ db: 'project.db', version: v })}\n\n`);
    });

    const close = () => {
      this.clients.delete(send);
      try {
        res.end();
      } catch {
        // 已断开
      }
    };
    req.on('close', close);
    req.on('error', close);
  }

  /** 把一条变更推给所有在线客户端。 */
  broadcast(event) {
    const payload = `event: change\ndata: ${JSON.stringify(event)}\n\n`;
    for (const send of this.clients) send(payload);
  }

  /** 心跳：空闲长连接会被中间层掐断。 */
  startHeartbeat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const send of this.clients) send(': ping\n\n');
    }, SSE_HEARTBEAT_MS);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  /** 收摊：关连接、关监视器、清心跳。 */
  dispose() {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const send of this.clients) send(': bye\n\n');
    this.clients.clear();
    this.svc.changeSink = null;
    this.feed?.dispose();
    this.feed = null;
    this.browser?.close();
    this.browser = null;
  }
}
