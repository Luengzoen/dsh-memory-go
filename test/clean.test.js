// 记忆清洗：机械可判的部分自动处理，其余作为候选报告。
//
// 判据都放在真实库形状上验：不是「函数返回了数组」就算过，要看它到底动了哪些行。

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox, track } from './_sandbox.js';
import { MemoryService } from '../src/memory.js';
import { openDb } from '../src/store/db.js';
import { clean } from '../src/store/clean.js';
import { write } from '../src/store/fact.js';
import { treeOf } from '../src/store/tree.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;

before(() => {
  box = makeSandbox('clean');
});

after(() => {
  box?.cleanup();
});

/**
 * 造一个库目录，并把 evidence 指向的 `live.md` 真实落盘。
 *
 * 清洗会去磁盘上验指针，所以夹具里「活的 evidence」必须真的有那个文件；
 * 否则每条都报死链，测试就只在测「文件不存在」这一种情形。
 *
 * @param {string} name
 * @returns {string} 项目根
 */
function makeRoot(name) {
  const root = join(box.projectRoot, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'live.md'), '# live\n', 'utf8');
  writeFileSync(join(root, 'a.js'), '// a\n', 'utf8');
  return root;
}

test('空库：什么都不做，报告也是空的', () => {
  const root = makeRoot('empty');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  return svc.open().then((r) => {
    assert.equal(r.ok, true, r.error);
    const out = svc.clean();
    assert.equal(out.ok, true);
    assert.deepEqual(out.report.actions, []);
    assert.deepEqual(out.report.reviews, []);
    assert.deepEqual(out.report.danglingRefs, []);
    assert.deepEqual(out.report.deadBranches, []);
    svc.close();
  });
});

test('悬空的 supersedes 被清掉，条目本身不动', async () => {
  const root = makeRoot('dangling-sup');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  const opened = await svc.open();
  assert.equal(opened.ok, true, opened.error);

  const w = svc.write({
    layer: 'L3',
    kind: 'tech',
    claim: '这条的 supersedes 指向一个不存在的 id',
    evidence: 'live.md',
    scope: 'project',
  });
  assert.equal(w.ok, true, JSON.stringify(w));

  // 手工把 supersedes 写坏，模拟历史数据
  const db = svc.db('project');
  db.run(`UPDATE fact SET supersedes = 'm-deadbeef' WHERE id = ?`, w.id);

  const out = svc.clean();
  assert.equal(out.ok, true);
  assert.equal(out.report.actions.length, 1);
  assert.equal(out.report.actions[0].id, w.id);

  const after = db.get(`SELECT supersedes, status FROM fact WHERE id = ?`, w.id);
  assert.equal(after.supersedes, '', '坏指针被清空');
  assert.equal(after.status, 'active', '条目本身仍是 active');
  svc.close();
});

test('孤儿（父已归档）改挂为未归类，不删除', async () => {
  const root = makeRoot('orphan');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '摘要', scope: 'project' });
  const l3 = svc.write({
    layer: 'L3',
    parent: l2.id,
    kind: 'pitfall',
    claim: '这条会被变成孤儿',
    evidence: 'live.md',
    scope: 'project',
  });
  assert.equal(l3.ok, true, JSON.stringify(l3));

  const db = svc.db('project');
  db.run(`UPDATE fact SET status = 'archived' WHERE id = ?`, l2.id);

  const out = svc.clean();
  const reparent = out.report.actions.find((a) => a.id === l3.id && a.kind === 'reparented');
  assert.ok(reparent, '孤儿必须被改挂');

  const row = db.get(`SELECT parent_id, status FROM fact WHERE id = ?`, l3.id);
  assert.equal(row.parent_id, '', 'parent 清空 → 进「未归类」');
  assert.equal(row.status, 'active', '内容不丢');
  svc.close();
});

test('空摘要被归档，但唯一一支不动（否则 L1 会变空分类）', async () => {
  const root = makeRoot('empty-l2');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  // 兄弟两支：一支空，一支有事实
  const keep = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '有事实的摘要', scope: 'project' });
  svc.write({
    layer: 'L3',
    parent: keep.id,
    kind: 'tech',
    claim: '一条事实',
    evidence: 'live.md',
    scope: 'project',
  });
  const empty = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '空摘要', scope: 'project' });

  const out = svc.clean();
  const db = svc.db('project');
  const emptyRow = db.get(`SELECT status FROM fact WHERE id = ?`, empty.id);
  assert.equal(emptyRow.status, 'archived', '有兄弟时，空摘要该归档');
  assert.ok(out.report.actions.some((a) => a.id === empty.id), '必须出现在报告里');

  const keepRow = db.get(`SELECT status FROM fact WHERE id = ?`, keep.id);
  assert.equal(keepRow.status, 'active', '有事实的摘要不许动');

  // 唯一一支的情形：单独造一个 L1
  const lonely = svc.write({ layer: 'L1', claim: '孤儿分类', scope: 'project' });
  const only = svc.write({ layer: 'L2', parent: lonely.id, kind: 'state', claim: '唯一一支', scope: 'project' });
  const out2 = svc.clean();
  const onlyRow = svc.db('project').get(`SELECT status FROM fact WHERE id = ?`, only.id);
  assert.equal(onlyRow.status, 'active', '唯一一支不许归档，否则 L1 变空分类');
  assert.equal(out2.report.actions.some((a) => a.id === only.id), false);
  svc.close();
});

test('★ 死文件指针进报告，不自动删条目', async () => {
  const root = makeRoot('dead-file');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '摘要', scope: 'project' });
  const live = svc.write({
    layer: 'L3', parent: l2.id, kind: 'tech',
    claim: '指向真实文件', evidence: 'a.js#L1', scope: 'project',
  });
  const dead = svc.write({
    layer: 'L3', parent: l2.id, kind: 'tech',
    claim: '指向已删文件', evidence: 'gone/zzz.js#L9', scope: 'project',
  });
  assert.equal(live.ok, true, JSON.stringify(live));
  assert.equal(dead.ok, true, JSON.stringify(dead));

  const out = svc.clean();
  const review = out.report.reviews.find((r) => r.id === dead.id);
  assert.ok(review, '死指针必须进待判断');
  assert.equal(review.reason, 'dead-evidence');
  assert.equal(out.report.reviews.some((r) => r.id === live.id), false, '活的指针不许误报');

  // 关键：条目本身不许被自动归档
  const row = svc.db('project').get(`SELECT status FROM fact WHERE id = ?`, dead.id);
  assert.equal(row.status, 'active', '指针坏了不等于结论错了，不许自动删');
  svc.close();
});

test('★ 跨库引用不算坏：project 引用 global 的 id 是合法的', async () => {
  const root = makeRoot('cross-lib');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  // 在 global 写一条
  const g = svc.write({
    layer: 'L3', kind: 'tech', claim: 'global 的判据', evidence: 'live.md', scope: 'global',
  });
  assert.equal(g.ok, true, JSON.stringify(g));

  // project 一条引用它
  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '摘要', scope: 'project' });
  const ref = svc.write({
    layer: 'L3', parent: l2.id, kind: 'decision',
    claim: '判据在 global，证据在本仓', evidence: `global ${g.id} 与 project 并存`, scope: 'project',
  });
  assert.equal(ref.ok, true, JSON.stringify(ref));

  const out = svc.clean();
  assert.equal(
    out.report.danglingRefs.some((d) => d.id === ref.id),
    false,
    '跨库引用必须被认作存在，不许报悬空',
  );
  svc.close();
});

test('L2 摘要的子条目全被取代时才算悬空；还有活的就不报', async () => {
  const root = makeRoot('l2-evidence');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '摘要', scope: 'project' });
  const a = svc.write({
    layer: 'L3', parent: l2.id, kind: 'tech', claim: '事实甲', evidence: 'live.md', scope: 'project',
  });
  const b = svc.write({
    layer: 'L3', parent: l2.id, kind: 'tech', claim: '事实乙', evidence: 'live.md', scope: 'project',
  });
  const db = svc.db('project');

  // 摘要只引活着的 a → 不报
  db.run(`UPDATE fact SET evidence = ? WHERE id = ?`, a.id, l2.id);
  assert.equal(svc.clean().report.danglingRefs.some((d) => d.id === l2.id), false);

  // 引 a（活）与 b（已归档）→ 仍有活的支撑，不报
  db.run(`UPDATE fact SET status = 'archived' WHERE id = ?`, b.id);
  db.run(`UPDATE fact SET evidence = ? WHERE id = ?`, `${a.id} ${b.id}`, l2.id);
  assert.equal(svc.clean().report.danglingRefs.some((d) => d.id === l2.id), false, '还有活支撑就不算坏');

  // 只引已归档的 b → 报
  db.run(`UPDATE fact SET evidence = ? WHERE id = ?`, b.id, l2.id);
  assert.equal(svc.clean().report.danglingRefs.some((d) => d.id === l2.id), true, '全部指向失效时必须报');
  svc.close();
});

test('同枝 state 多条：旧的进「待判断」，不自动删', async () => {
  const root = makeRoot('multi-state');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '摘要', scope: 'project' });
  const oldOne = svc.write({
    layer: 'L3', parent: l2.id, kind: 'state', claim: '旧状态：卡在 3 个问题', evidence: 'live.md', scope: 'project',
  });
  const newOne = svc.write({
    layer: 'L3', parent: l2.id, kind: 'state', claim: '新状态：全部跑通', evidence: 'live.md', scope: 'project',
  });

  const out = svc.clean();
  const hit = out.report.reviews.find((r) => r.id === oldOne.id && r.reason === 'superseded-state');
  assert.ok(hit, '旧的 state 必须进待判断');
  assert.equal(hit.detail.includes(newOne.id), true, '要指出更新的是哪一条');

  const row = svc.db('project').get(`SELECT status FROM fact WHERE id = ?`, oldOne.id);
  assert.equal(row.status, 'active', 'state 是否过时得读懂内容才知道，不许自动删');
  svc.close();
});

test('报告结构完整：四类字段都有', async () => {
  const root = makeRoot('shape');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();
  const out = svc.clean();
  assert.equal(out.ok, true);
  for (const k of ['actions', 'reviews', 'danglingRefs', 'deadBranches']) {
    assert.ok(Array.isArray(out.report[k]), `缺 ${k}`);
  }
  svc.close();
});

test('★ 调用记录不算引用：memory_recall 里提到的 id 失效了也不报', async () => {
  const root = makeRoot('call-record');
  const svc = new MemoryService({ projectRoot: root, dshHome: box.dshHome });
  await svc.open();

  const l1 = svc.write({ layer: 'L1', claim: '分类', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '摘要', scope: 'project' });
  // evidence 记的是「我查过哪一支」，不是「靠哪一条支撑」
  const w = svc.write({
    layer: 'L3', parent: l2.id, kind: 'pitfall',
    claim: '翻这一支时发现的问题',
    evidence: `memory_recall({parent:${l2.id}, query:"x"}) total=3 returned=0`,
    scope: 'project',
  });
  assert.equal(w.ok, true, JSON.stringify(w));

  // 让那个 L2 失效
  svc.db('project').run(`UPDATE fact SET status = 'archived' WHERE id = ?`, l2.id);

  const out = svc.clean();
  assert.equal(
    out.report.danglingRefs.some((d) => d.id === w.id),
    false,
    '调用记录里的 id 失效了不代表这条结论失效',
  );
  svc.close();
});
