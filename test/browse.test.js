// 记忆库巡检：只读连接、表/列白名单、rowid 锚点分页、变更流。
//
// 重点验证三件事：
//   1. 从不写库（连接 readOnly + query_only，且模块不导出写入口）；
//   2. 表名必须命中该库真实表名单，虚表与 FTS 影子表进不来；
//   3. 锚点分页不会因为新插入而位移：用 topAnchor 重取同一窗口，行的 rowid 一模一样。

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox, track } from './_sandbox.js';
import { loadSqlite, openDb } from '../src/store/db.js';
import { write } from '../src/store/fact.js';
import { MemoryBrowser } from '../src/store/browse.js';
import { ChangeFeed } from '../src/store/watch.js';
import { createMemoryService } from '../src/memory.js';
import { BrowseHost, EVENTS_PATH } from '../plugin/lib/browse.js';
import { BROWSE_PAGE_MAX } from '../src/const.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;
/** 记忆库目录 */
let memDir;
/** 本文件开过的巡检连接，收尾统一关（否则 Windows 上删不掉 db） */
const BROWSERS = [];

/** @returns {MemoryBrowser} */
function newBrowser() {
  const browser = new MemoryBrowser({ projectRoot: box.projectRoot });
  BROWSERS.push(browser);
  return browser;
}

/**
 * 造一个有 fact 表的记忆库，填 n 条 L1。
 *
 * @param {string} name
 * @param {number} n
 */
async function seedDb(name, n) {
  const db = track(await openDb(join(memDir, name)));
  for (let i = 1; i <= n; i += 1) {
    const out = write(db, { layer: 'L1', claim: `分类-${i}`, scope: 'project' });
    assert.equal(out.ok, true, JSON.stringify(out));
  }
  db.close();
  return join(memDir, name);
}

before(async () => {
  box = makeSandbox('browse');
  memDir = join(box.projectRoot, '.dsh', 'memory');
  mkdirSync(memDir, { recursive: true });

  await seedDb('project.db', 3);
  await seedDb('local.db', 1);

  // 一个没有 fact 表的 sqlite：走裸连接建，别用 openDb（它会跑迁移把 fact 建出来）
  const { DatabaseSync } = await loadSqlite();
  const stranger = new DatabaseSync(join(memDir, 'stranger.db'));
  stranger.exec('CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT)');
  stranger.close();

  // 一个根本不是 sqlite 的 .db
  writeFileSync(join(memDir, 'broken.db'), 'not a database');
  // 扩展名不对的文件
  writeFileSync(join(memDir, 'readme.txt'), 'not a db');
});

after(() => {
  for (const browser of BROWSERS) {
    try {
      browser.close();
    } catch {
      // 已关
    }
  }
  box?.cleanup();
});

test('库清单：只收通过形状校验的 .db，按 project / local 分组', async () => {
  const browser = newBrowser();
  const out = await browser.databases();
  assert.equal(out.ok, true);
  const keys = out.groups.map((g) => g.key);
  // stranger.db 没有 fact 表、broken.db 不是 sqlite，都不该出现
  assert.deepEqual(keys, ['project', 'local'], `分组应只有 project 与 local，实际 ${keys.join(',')}`);
  assert.equal(out.groups[0].files[0].key, 'project.db');
  assert.equal(out.groups[1].files[0].key, 'local.db');
});

test('表清单：只列真实表，虚表与 FTS 影子表一个都不出现', async () => {
  const browser = newBrowser();
  const out = await browser.tables('project.db');
  assert.equal(out.ok, true);
  const names = out.tables.map((t) => t.name);
  assert.deepEqual(names, ['fact', 'snapshot', 'feedback', 'meta']);
  for (const banned of ['fact_fts', 'fact_tri', 'fact_fts_data', 'fact_tri_idx']) {
    assert.equal(names.includes(banned), false, `${banned} 不该出现在导航里`);
  }
  assert.equal(out.tables[0].rows, 3);
});

test('表名白名单：虚表、系统表、注入串、路径穿越一律拒绝', async () => {
  const browser = newBrowser();
  for (const table of ['fact_fts', 'sqlite_master', 'fact; DROP TABLE fact', '']) {
    const out = await browser.page('project.db', table, {});
    assert.equal(out.ok, false, `${JSON.stringify(table)} 不该被放行`);
  }
  for (const db of ['../project.db', 'nope.db', 'project.db/../x.db', 'stranger.db']) {
    const out = await browser.page(db, 'fact', {});
    assert.equal(out.ok, false, `${JSON.stringify(db)} 不该被放行`);
  }
});

test('只读：连接拒绝写', async () => {
  const browser = newBrowser();
  const out = await browser.page('project.db', 'fact', {});
  assert.equal(out.ok, true);
  const conn = await browser.open(join(memDir, 'project.db'));
  assert.throws(() => conn.exec('DELETE FROM fact'), /readonly|read-only|attempt to write/i);
});

test('分页：首页取最新一页，锚点往下翻不重叠，到底了停下', async () => {
  const browser = newBrowser();
  const first = await browser.page('project.db', 'fact', { limit: 2 });
  assert.equal(first.ok, true);
  assert.equal(first.mode, 'rowid');
  assert.equal(first.rowidColumn, true);
  assert.equal(first.rows.length, 2);
  assert.equal(first.total, 3);
  assert.equal(first.hasOlder, true);

  const second = await browser.page('project.db', 'fact', { limit: 2, anchor: first.nextAnchor });
  assert.equal(second.ok, true);
  assert.equal(second.rows.length, 1, '第二页应只剩 1 行');
  assert.equal(second.hasOlder, false, '到底了');
  const a = new Set(first.rows.map((r) => r[0].v));
  for (const row of second.rows) assert.equal(a.has(row[0].v), false, '两页的 rowid 重叠了');
});

test('锚点窗口不被新写入顶动：topAnchor 重取，行一模一样', async () => {
  const browser = newBrowser();
  const page1 = await browser.page('project.db', 'fact', { limit: 2 });
  const keep = page1.rows.map((r) => r[0].v);
  assert.ok(page1.topAnchor !== null, '首页应给出顶行 rowid');

  // 往里插两条
  const db = track(await openDb(join(memDir, 'project.db')));
  write(db, { layer: 'L1', claim: '新增-甲', scope: 'project' });
  write(db, { layer: 'L1', claim: '新增-乙', scope: 'project' });
  db.close();

  // 用原窗口的顶行 rowid 重取：位置不动
  const again = await browser.page('project.db', 'fact', { limit: 2, anchor: page1.topAnchor });
  assert.deepEqual(again.rows.map((r) => r[0].v), keep, '锚点模式下的这一页必须与之前完全相同');
  assert.equal(again.newer, 2, '应报告窗口之上多了 2 行');
  assert.equal(again.total, 5, '总数要如实反映');

  // 回到首页（不带锚点）就该看到新数据
  const fresh = await browser.page('project.db', 'fact', { limit: 2 });
  assert.notDeepEqual(fresh.rows.map((r) => r[0].v), keep, '首页应看到新数据');
});

test('limit 有上限，超了按上限收', async () => {
  const browser = newBrowser();
  const out = await browser.page('project.db', 'fact', { limit: 100000 });
  assert.equal(out.ok, true);
  assert.equal(out.limit, BROWSE_PAGE_MAX);
});

test('data_version 读得到，且外部提交后会变', async () => {
  const browser = newBrowser();
  const before = await browser.dataVersion('project.db');
  assert.equal(typeof before, 'number');

  const db = track(await openDb(join(memDir, 'project.db')));
  write(db, { layer: 'L1', claim: '外部写入', scope: 'project' });
  db.close();

  const after1 = await browser.dataVersion('project.db');
  assert.notEqual(after1, before, '别的连接提交后 data_version 必须变');
});

test('变更流：publish 立刻到订阅者，退订后不再收', () => {
  const feed = new ChangeFeed({ dir: memDir, dataVersion: async () => null });
  /** @type {any[]} */
  const seen = [];
  const off = feed.subscribe((e) => seen.push(e));
  feed.publish({ db: 'project.db', table: 'fact', op: 'insert' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].table, 'fact');
  assert.equal(typeof seen[0].at, 'string');
  off();
  feed.publish({ db: 'project.db', table: 'fact', op: 'insert' });
  assert.equal(seen.length, 1, '退订后不该再收到');
  feed.dispose();
});

test('BrowseHost：巡检 RPC 只读分派，写事件从服务流进 SSE', async () => {
  const projectRoot = join(box.projectRoot, 'host-proj');
  mkdirSync(join(projectRoot, '.dsh', 'memory'), { recursive: true });
  const svc = await createMemoryService({ dshHome: join(box.dshHome, 'host-home'), projectRoot });
  const host = new BrowseHost({ svc });

  // 库 / 表 / 页三个方法都通
  const dbs = await host.rpc('browse.databases', {});
  assert.equal(dbs.ok, true);
  assert.deepEqual(dbs.groups.map((g) => g.key), ['project', 'local']);

  const tables = await host.rpc('browse.tables', { db: 'project.db' });
  assert.equal(tables.ok, true);
  assert.deepEqual(tables.tables.map((t) => t.name), ['fact', 'snapshot', 'feedback', 'meta']);

  // 未知方法与越权表名都被挡住
  assert.equal((await host.rpc('browse.write', {})).ok, false);
  assert.equal((await host.rpc('browse.page', { db: 'project.db', table: 'fact_fts' })).ok, false);
  assert.equal((await host.rpc('browse.page', { db: '../../etc/passwd', table: 'fact' })).ok, false);

  // 挂一个假 SSE 客户端，收货
  /** @type {string[]} */
  const frames = [];
  const req = { method: 'GET', on() {} };
  const res = {
    writeHead() {},
    write(chunk) {
      frames.push(String(chunk));
      return true;
    },
    end() {},
  };
  host.handler(req, res);
  assert.ok(frames.some((f) => f.startsWith(': connected')), '连上要先发一行注释');

  // 进程内写 → MemoryService.notify → feed → SSE
  svc.write({ layer: 'L1', claim: '从服务写入', scope: 'project' });
  assert.ok(
    frames.some((f) => f.includes('event: change') && f.includes('"table":"fact"')),
    `写事件没到 SSE：${frames.join('').slice(0, 200)}`,
  );

  // 只读：巡检连接写库会抛
  const conn = await host.browser.open(join(projectRoot, '.dsh', 'memory', 'project.db'));
  assert.throws(() => conn.exec('DELETE FROM fact'), /readonly|read-only|attempt to write/i);

  host.dispose();
  svc.close();
  assert.equal(svc.changeSink, null, 'dispose 要把服务的出口摘掉');
});

test('变更流端点路径固定，Client 面按同一常量订阅', () => {
  assert.equal(EVENTS_PATH, '/dsh-memory-go/events');
  const client = readFileSync(join(import.meta.dirname, '..', 'plugin', 'client', 'client.js'), 'utf8');
  assert.ok(client.includes(`'${EVENTS_PATH}'`), 'client 里的 EVENTS 常量必须与 Host 一致');
});

test('换项目：巡检连接与监视线一起搬走，旧基线清空', async () => {
  const rootA = join(box.projectRoot, 'move-a');
  const rootB = join(box.projectRoot, 'move-b');
  mkdirSync(join(rootA, '.dsh', 'memory'), { recursive: true });
  mkdirSync(join(rootB, '.dsh', 'memory'), { recursive: true });

  const svc = await createMemoryService({ dshHome: join(box.dshHome, 'move-home'), projectRoot: rootA });
  const host = new BrowseHost({ svc });
  const a = await host.rpc('browse.databases', {});
  assert.equal(a.dir, join(rootA, '.dsh', 'memory'));

  const feed = host.feed;
  const seenBefore = feed.seen;
  feed.seen.set('project.db', 42);

  svc.projectRoot = rootB;
  const b = await host.rpc('browse.databases', {});
  assert.equal(b.dir, join(rootB, '.dsh', 'memory'), '巡检目录要跟着项目走');
  assert.equal(host.feed, feed, '换项目不该换掉同一个监视器对象');
  assert.equal(feed.dir, join(rootB, '.dsh', 'memory'), '监视线目录要跟着项目走');
  assert.equal(feed.seen.size, 0, '旧项目的 data_version 基线必须清空，否则新项目首帧会误判');

  host.dispose();
  svc.close();
});
