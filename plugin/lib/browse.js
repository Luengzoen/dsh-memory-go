// 「记忆」tab 的 Host 侧：只读巡检 RPC + 变更 SSE。
//
// 与设置页共用同一个 RPC 端点（同源校验与体积上限已在 handleRpc 里做过），
// 这里只负责方法分派和一条长连接。巡检连接一律 readOnly + query_only，
// 不接受任何写操作。
//
// 巡检按会话的项目走；请求未带 sessionId 时退回默认项目。

import { MemoryBrowser } from '../../src/store/browse.js';
import { ChangeFeed, memoryDirOf, SSE_HEARTBEAT_MS } from '../../src/store/watch.js';

/** SSE 端点；Client 面按同一路径订阅，查询串带 session。 */
export const EVENTS_PATH = '/dsh-memory-go/events';

/** 巡检 Host：每个项目根一份只读连接池与一条变更流。 */
export class BrowseHost {
  /**
   * @param {{resolveRoot: (sessionId: string) => string | Promise<string>,
   *          explainRoot?: (sessionId: string) => Promise<{root: string, via: string, cwd: string, error: string}>,
   *          logger?: {warn: Function, error: Function}}} p
   *   resolveRoot: 会话 → 项目根（可以是异步的：未跑过步的会话要查落盘头）；
   *   会话未知时返回默认根
   *   explainRoot: 同一条解析链的带诊断版本，供 `browse.resolve` 用
   */
  constructor({ resolveRoot, explainRoot, logger }) {
    this.resolveRoot = resolveRoot;
    this.explainRoot = explainRoot ?? (async (id) => ({ root: await this.resolveRoot(id), via: '', cwd: '', error: '' }));
    this.logger = logger ?? { warn() {}, error() {} };
    /** @type {Map<string, MemoryBrowser>} root → 巡检池 */
    this.browsers = new Map();
    /** @type {Map<string, ChangeFeed>} root → 变更流 */
    this.feeds = new Map();
    /** @type {Set<{send: (line: string) => void, root: string}>} */
    this.clients = new Set();
    /** @type {NodeJS.Timeout|null} */
    this.heartbeat = null;
  }

  /**
   * 某个根上的巡检池；首次用到才建。
   *
   * @param {string} root
   * @returns {MemoryBrowser}
   */
  browserFor(root) {
    let hit = this.browsers.get(root);
    if (!hit) {
      hit = new MemoryBrowser({ projectRoot: root });
      this.browsers.set(root, hit);
    }
    return hit;
  }

  /**
   * 某个根上的变更流；首次用到才建。
   *
   * @param {string} root
   * @returns {ChangeFeed}
   */
  feedFor(root) {
    let hit = this.feeds.get(root);
    if (hit) return hit;
    hit = new ChangeFeed({
      dir: memoryDirOf(root),
      dataVersion: (key) => this.versionOf(root, key),
    });
    hit.subscribe((event) => this.broadcast(root, event));
    this.feeds.set(root, hit);
    return hit;
  }

  /**
   * 读某个库的 data_version；只反映其它连接的提交。
   *
   * @param {string} root
   * @param {string} key
   * @returns {Promise<number|null>}
   */
  async versionOf(root, key) {
    const browser = this.browsers.get(root);
    if (!browser) return null;
    return browser.dataVersion(key);
  }

  /**
   * 巡检 RPC 分派。只读：没有写方法，也不接受 SQL。
   *
   * 项目由 params.sessionId 决定；缺省退回默认项目，不会退回「上次打开的项目」。
   *
   * @param {string} method
   * @param {Record<string, any>} params
   * @returns {Promise<{ok: boolean, [k: string]: any}>}
   */
  async rpc(method, params) {
    const root = await this.resolveRoot(String(params?.sessionId ?? ''));
    if (root === '') {
      return { ok: false, code: 'E_NO_PROJECT', message: '没有可用的项目' };
    }
    const browser = this.browserFor(root);
    this.feedFor(root);

    switch (method) {
      case 'browse.databases':
        return { ...(await browser.databases()), root };
      case 'browse.tables':
        return { ...(await browser.tables(String(params.db ?? ''))), root };
      case 'browse.page':
        return {
          ...(await browser.page(String(params.db ?? ''), String(params.table ?? ''), {
            limit: params.limit,
            anchor: params.anchor ?? null,
            offset: params.offset,
          })),
          root,
        };
      // 诊断：返回项目根的解析路径
      case 'browse.resolve':
        return { ok: true, root, ...(await this.explainRoot(String(params.sessionId ?? ''))) };
      default:
        return { ok: false, message: `未知巡检方法 ${method}` };
    }
  }

  /**
   * SSE handler：挂住响应，按该会话所属项目推变更事件。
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
    const url = new URL(String(req.url ?? EVENTS_PATH), 'http://127.0.0.1');
    void this.openStream(url.searchParams.get('session') ?? '', req, res);
  }

  /**
   * 解析项目后挂上长连接；解析失败就明确回一个状态，不挂一个空流。
   *
   * @param {string} sessionId
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  async openStream(sessionId, req, res) {
    let root = '';
    try {
      root = await this.resolveRoot(sessionId);
    } catch (err) {
      this.logger.warn('巡检变更流解析项目失败：%o', err);
    }
    if (root === '') {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('no project');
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
    const entry = { send, root };
    this.clients.add(entry);
    this.feedFor(root);
    this.startHeartbeat();

    // 连上先给一次「可能已有外部改动」的基线，避免首帧空窗期漏掉
    void this.versionOf(root, 'project.db').then((v) => {
      if (v !== null) send(`event: hello\ndata: ${JSON.stringify({ db: 'project.db', version: v })}\n\n`);
    });

    const close = () => {
      this.clients.delete(entry);
      try {
        res.end();
      } catch {
        // 已断开
      }
    };
    req.on('close', close);
    req.on('error', close);
  }

  /** 把一条变更推给同项目的在线客户端。 */
  broadcast(root, event) {
    const payload = `event: change\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      if (client.root === root) client.send(payload);
    }
  }

  /**
   * 进程内写出口：带 root 的事件按 root 派发。
   *
   * @param {{root?: string, db: string, table?: string, op: string}} event
   */
  publish(event) {
    const root = String(event?.root ?? '');
    if (root === '') return;
    this.feedFor(root).publish({ db: event.db, table: event.table, op: event.op });
  }

  /** 心跳：空闲长连接会被中间层掐断。 */
  startHeartbeat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) client.send(': ping\n\n');
    }, SSE_HEARTBEAT_MS);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  /** 收摊：关连接、关监视器、清心跳。 */
  dispose() {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const client of this.clients) client.send(': bye\n\n');
    this.clients.clear();
    for (const feed of this.feeds.values()) feed.dispose();
    this.feeds.clear();
    for (const browser of this.browsers.values()) browser.close();
    this.browsers.clear();
  }
}
