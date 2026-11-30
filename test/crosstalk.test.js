// 端到端：两个项目的会话各自绑到自己的项目根，巡检读到各自的数据。
//
// 场景：两个项目 A / B 各写一条只有自己该看到的结论；两个会话分别属于 A 与 B，
// 且都没有跑过任何一步（绑定只能从落盘会话头推出），再各取一次巡检页。

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { createMemoryService } from '../src/memory.js';
import { BrowseHost } from '../plugin/lib/browse.js';
import { ProjectRegistry } from '../src/projects.js';
import { resolveProjectRoot } from '../src/paths/resolve.js';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = join(ROOT, '.tmp');

/**
 * 造一个项目目录（自带 .git 边界）。
 *
 * @param {string} base
 * @param {string} name
 * @returns {string}
 */
function project(base, name) {
  const dir = join(base, name);
  mkdirSync(join(dir, '.git'), { recursive: true });
  mkdirSync(join(dir, '.dsh', 'memory'), { recursive: true });
  return dir;
}

test('★ 没有跑过任何一步的两个会话，各看各的项目', async () => {
  mkdirSync(TMP, { recursive: true });
  const base = mkdtempSync(join(TMP, 'crosstalk-'));
  const home = join(base, 'dshhome');
  try {
    const rootA = project(base, 'proj-a');
    const rootB = project(base, 'proj-b');

    // A 与 B 各写一条
    for (const [root, claim] of [
      [rootA, 'A 项目独有的结论'],
      [rootB, 'B 项目独有的结论'],
    ]) {
      const svc = await createMemoryService({ dshHome: home, projectRoot: root });
      const out = svc.write({ layer: 'L1', claim, scope: 'project' });
      assert.equal(out.ok, true, JSON.stringify(out));
      svc.close();
    }

    // 会话从来没有跑过一步：只能从落盘会话头推项目（这里直接模拟那条链）
    const registry = new ProjectRegistry({ dshHome: home });
    const cwdOf = new Map([
      ['sess-a', join(rootA, 'src')],
      ['sess-b', join(rootB, 'src')],
    ]);
    for (const [sid, cwd] of cwdOf) await registry.bindSession(sid, cwd, resolveProjectRoot);

    const host = new BrowseHost({ resolveRoot: (sid) => registry.rootOf(sid) });

    const claimsOf = (page) => {
      const at = page.columns.findIndex((c) => c.name === 'claim') + (page.rowidColumn ? 1 : 0);
      return page.rows.map((r) => r[at]?.v);
    };

    const pageA = await host.rpc('browse.page', { db: 'project.db', table: 'fact', sessionId: 'sess-a' });
    const pageB = await host.rpc('browse.page', { db: 'project.db', table: 'fact', sessionId: 'sess-b' });
    assert.equal(pageA.ok, true, JSON.stringify(pageA));
    assert.equal(pageB.ok, true, JSON.stringify(pageB));

    assert.deepEqual(claimsOf(pageA), ['A 项目独有的结论']);
    assert.deepEqual(claimsOf(pageB), ['B 项目独有的结论'], 'B 会话看到 A 的数据就是串台');

    // 两个项目各开各的连接池
    assert.equal(host.browsers.size, 2);
    host.dispose();
    registry.close();

    // 收摊后句柄必须全放掉，否则 Windows 上删不掉临时目录
    assert.equal(host.browsers.size, 0);
    assert.equal(registry.instances.size, 0);
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
