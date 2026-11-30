// 存储层：建库、WAL、迁移、图层约束、supersedes 事务、拒绝码。

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox, track } from './_sandbox.js';
import { openDb } from '../src/store/db.js';
import {
  countByScope,
  charLen,
  factsByEvidenceFile,
  factsBySession,
  forget,
  listFacts,
  nearDupSimilarity,
  parseSupersedes,
  restore,
  trigramSet,
  write,
} from '../src/store/fact.js';
import { L1_MAX, NEAR_DUP_SIM, SCHEMA_VERSION } from '../src/const.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;

before(() => {
  box = makeSandbox('store');
});

after(() => {
  box?.cleanup();
});

/**
 * @param {string} name
 */
async function freshDb(name) {
  return track(await openDb(join(box.dshHome, `${name}.db`)));
}

/**
 * 建一棵最小的树：L1 + 它下面的 L2。返回两个 id。
 *
 * @param {import('../src/store/db.js').MemoryDb} db
 * @param {string} [tag]
 * @param {string} [scope]
 */
function makeBranch(db, tag = '默认', scope = 'project') {
  const l1 = write(db, { layer: 'L1', claim: `领域-${tag}`, scope });
  assert.equal(l1.ok, true, JSON.stringify(l1));
  const l2 = write(db, { layer: 'L2', parent: l1.id, kind: 'state', claim: `这一支-${tag}现在到哪了`, scope });
  assert.equal(l2.ok, true, JSON.stringify(l2));
  return { l1: l1.id, l2: l2.id };
}

test('建库：表、索引、两张 FTS5、三个触发器都在，且 v2 的三个新索引就位', async () => {
  const db = await freshDb('schema');
  const objects = db.all(
    `SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`,
  );
  const byType = (t) => objects.filter((o) => o.type === t).map((o) => o.name);
  assert.ok(byType('table').includes('fact'));
  assert.ok(byType('table').includes('snapshot'));
  assert.ok(byType('table').includes('feedback'));
  assert.ok(byType('table').includes('meta'));
  assert.ok(byType('table').includes('fact_fts'));
  assert.ok(byType('table').includes('fact_tri'));
  assert.deepEqual(byType('trigger').sort(), ['fact_ad', 'fact_ai', 'fact_au']);
  // 三个新索引；ux_fact_subject 已删
  for (const name of ['ix_fact_layer', 'ix_fact_parent', 'ux_fact_l1_title', 'ix_fact_session']) {
    assert.ok(byType('index').includes(name), `缺索引 ${name}`);
  }
  assert.equal(byType('index').includes('ux_fact_subject'), false, 'subject 唯一索引必须已删除');
  // v3：session_id 列就位
  const cols = db.all(`SELECT name FROM pragma_table_xinfo('fact')`).map((c) => String(c.name));
  assert.ok(cols.includes('session_id'), 'v3 要有 session_id 列');
  db.close();
});

test('WAL：journal_mode 是 wal，重启后回放不丢', async () => {
  const path = join(box.dshHome, 'wal.db');
  const db = await openDb(path);
  const mode = db.get(`PRAGMA journal_mode`);
  assert.equal(String(Object.values(mode)[0]).toLowerCase(), 'wal');
  const w = write(db, { layer: 'L3', kind: 'tech', claim: 'WAL 模式下强杀进程也不丢已提交事务', evidence: 'notes/design.md#L237' });
  assert.equal(w.ok, true);
  db.close();
  // -wal 在 close 时被 checkpoint 掉
  assert.equal(existsSync(`${path}-wal`), false, 'close 后不应留 -wal');

  const again = await openDb(path);
  const row = again.get(`SELECT id FROM fact WHERE id = ?`, w.id);
  assert.ok(row, '重开后条目还在');
  again.close();
});

test('迁移：schema_version 前进到当前版本，重复打开幂等', async () => {  const path = join(box.dshHome, 'migrate.db');
  const db = await openDb(path);
  const v = db.get(`SELECT v FROM meta WHERE k = 'schema_version'`);
  assert.equal(v.v, String(SCHEMA_VERSION));
  db.close();
  const again = await openDb(path);
  const v2 = again.get(`SELECT v FROM meta WHERE k = 'schema_version'`);
  assert.equal(v2.v, String(SCHEMA_VERSION));
  again.close();
});

test('形状：claim 空 / 超长 / L3 无 evidence / kind 非法 / layer 非法 → E_SHAPE', async () => {
  const db = await freshDb('shape');
  const long = '很长的断言'.repeat(20);
  const cases = [
    { layer: 'L3', kind: 'tech', claim: '', evidence: 'x' },
    { layer: 'L3', kind: 'tech', claim: long, evidence: 'x' },
    { layer: 'L3', kind: 'tech', claim: '有结论没证据', evidence: '' },
    { layer: 'L3', kind: 'nope', claim: '有结论', evidence: 'x' },
    { layer: 'L3', kind: 'tech', claim: '有结论', evidence: 'x', scope: 'nope' },
    { layer: 'L3', kind: 'tech', claim: '有结论', evidence: 'x', confidence: 2 },
    { layer: 'L9', kind: 'tech', claim: '有结论', evidence: 'x' },
    { kind: 'tech', claim: '没给 layer', evidence: 'x' },
  ];
  for (const c of cases) {
    const r = write(db, c);
    assert.equal(r.ok, false, JSON.stringify(c).slice(0, 80));
    assert.equal(r.code, 'E_SHAPE', JSON.stringify(c).slice(0, 80));
    assert.ok(r.hint.length > 0, 'hint 非空');
  }
  // claim 正好 60 字可以写
  const sixty = '字'.repeat(60);
  assert.equal(charLen(sixty), 60);
  const ok = write(db, { layer: 'L3', kind: 'tech', claim: sixty, evidence: 'docs/x.md' });
  assert.equal(ok.ok, true);
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM fact`).n, 1);
  db.close();
});

test('L1 的形状：kind 恒为 topic，claim ≤16 字，不许带 parent', async () => {
  const db = await freshDb('l1shape');
  const ok = write(db, { layer: 'L1', claim: '记忆协议', scope: 'project' });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const row = db.get(`SELECT kind, layer, parent_id FROM fact WHERE id = ?`, ok.id);
  assert.equal(row.kind, 'topic', 'L1 的 kind 必须被强制成 topic');
  assert.equal(row.layer, 'L1');
  assert.equal(row.parent_id, '');

  const tooLong = write(db, { layer: 'L1', claim: '这是一个明显超过十六个字的领域分类名称啊啊', scope: 'project' });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'E_SHAPE');
  db.close();
});

test('scope 反约束：state/decision 进 global → E_SCOPE_KIND；topic 放行', async () => {
  const db = await freshDb('scopekind');
  for (const kind of ['state', 'decision']) {
    const r = write(db, { layer: 'L3', scope: 'global', kind, claim: `全局不该收 ${kind}`, evidence: 'x.md' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'E_SCOPE_KIND');
    assert.match(r.hint, /project/);
  }
  for (const kind of ['pref', 'pitfall', 'tech']) {
    const r = write(db, { layer: 'L3', scope: 'global', kind, claim: `global 收 ${kind}`, evidence: 'x.md' });
    assert.equal(r.ok, true, kind);
  }
  // L1 的 kind 是 topic，必须能在 global 建出来，否则 global 永远没有三层树
  const topic = write(db, { layer: 'L1', scope: 'global', claim: '通用偏好' });
  assert.equal(topic.ok, true, JSON.stringify(topic));
  assert.equal(countByScope(db).global, 4);
  db.close();
});

test('层约束：L1 带 parent → E_LAYER_SHAPE；L2/L3 的父层不对 → E_PARENT_MISSING', async () => {
  const db = await freshDb('layers');
  const { l1, l2 } = makeBranch(db, '甲');

  // L1 不许有父
  const l1WithParent = write(db, { layer: 'L1', parent: l1, claim: '带父的分类' });
  assert.equal(l1WithParent.ok, false);
  assert.equal(l1WithParent.code, 'E_LAYER_SHAPE');

  // L2 必须挂在 L1 下；挂到 L2 上不行
  const l2OnL2 = write(db, { layer: 'L2', parent: l2, kind: 'state', claim: 'L2 挂到 L2 上' });
  assert.equal(l2OnL2.ok, false);
  assert.equal(l2OnL2.code, 'E_PARENT_MISSING');
  assert.match(l2OnL2.hint, /L1/);

  // L2 不给 parent 也不行
  const l2Bare = write(db, { layer: 'L2', kind: 'state', claim: '没有父的摘要' });
  assert.equal(l2Bare.ok, false);
  assert.equal(l2Bare.code, 'E_PARENT_MISSING');

  // L3 的 parent 必须指向 L2；指向 L1 不行
  const l3OnL1 = write(db, { layer: 'L3', parent: l1, kind: 'tech', claim: 'L3 挂到 L1 上', evidence: 'x.md' });
  assert.equal(l3OnL1.ok, false);
  assert.equal(l3OnL1.code, 'E_PARENT_MISSING');

  // 父不存在
  const l3Ghost = write(db, { layer: 'L3', parent: 'm-deadbeef', kind: 'tech', claim: 'L3 挂到不存在的父上', evidence: 'x.md' });
  assert.equal(l3Ghost.ok, false);
  assert.equal(l3Ghost.code, 'E_PARENT_MISSING');

  // ★ L3 允许无父 = 未归类
  const orphan = write(db, { layer: 'L3', kind: 'tech', claim: '还没归类的事实', evidence: 'x.md' });
  assert.equal(orphan.ok, true, JSON.stringify(orphan));
  assert.equal(db.get(`SELECT parent_id FROM fact WHERE id = ?`, orphan.id).parent_id, '');

  // 父被作废后不许再挂新节点
  forget(db, l2, '测试：作废旧摘要');
  const l3OnDead = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '挂到已作废的父上', evidence: 'x.md' });
  assert.equal(l3OnDead.ok, false);
  assert.equal(l3OnDead.code, 'E_PARENT_MISSING');
  db.close();
});

test('★ 环检测：自己指自己、A→B→A 都会被拒 E_LAYER_CYCLE', async () => {
  const { wouldCycle } = await import('../src/store/tree.js');
  const db = await freshDb('cycle');
  const { l1, l2 } = makeBranch(db, '环');

  // ① 纯函数：自己指自己
  assert.equal(wouldCycle(db, l2, l2), true, '自己指向自己必须判成环');
  // l1 是 l2 的祖先：让 l1 的父变成 l2 就是 A→B→A
  assert.equal(wouldCycle(db, l1, l2), true, 'l2 的父链回到 l1 时成环');
  // 一个全新的 id 挂到 l2 下不成环
  assert.equal(wouldCycle(db, 'm-ffffffff', l2), false, '新节点挂到既有枝下不该判成环');

  // ② 造一个 A→B→A：把 L1 的 parent 手工塞成 L2
  db.run(`UPDATE fact SET parent_id = ? WHERE id = ?`, l2, l1);
  assert.equal(
    wouldCycle(db, l2, l1),
    true,
    'l1 → l2 → l1 这条链必须判成环（否则改挂时会死循环）',
  );

  // ③ 写入路径的拒绝：L3 的父指向一条层不对的节点 → E_PARENT_MISSING（不是环，但同样不许挂）
  const bad = write(db, { layer: 'L3', parent: l1, kind: 'tech', claim: '往 L1 上挂事实', evidence: 'x.md' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_PARENT_MISSING');

  // ④ 深链不炸：64 层之后一律判成环，绝不无限循环
  let prev = '';
  for (let i = 0; i < 70; i += 1) {
    const id = `m-${i.toString(16).padStart(8, 'c')}`;
    db.run(
      `INSERT INTO fact (id, scope, kind, subject, claim, evidence, status, supersedes,
                         confidence, hits, used, created_at, verified_at, last_hit_at,
                         layer, parent_id, stale)
       VALUES (?, 'project', 'tech', '', ?, 'x.md', 'active', '', 0.6, 0, 0, '2026-01-01T00:00:00.000Z', '', '',
               'L3', ?, 0)`,
      id,
      `深链第 ${i} 条`,
      prev,
    );
    prev = id;
  }
  assert.equal(wouldCycle(db, 'm-zzzzzzzz', prev), true, '超过 64 层的链按环处理，不死循环');
  db.close();
});

test('L1 上限：建到第 9 个 → E_L1_LIMIT；同名 → E_L1_TAKEN', async () => {
  const db = await freshDb('l1limit');
  for (let i = 0; i < L1_MAX; i += 1) {
    const r = write(db, { layer: 'L1', claim: `分类${i}`, scope: 'project' });
    assert.equal(r.ok, true, `第 ${i} 个：${JSON.stringify(r)}`);
  }
  const ninth = write(db, { layer: 'L1', claim: '第九个', scope: 'project' });
  assert.equal(ninth.ok, false);
  assert.equal(ninth.code, 'E_L1_LIMIT');
  assert.match(ninth.hint, /合并|作废/);

  // 同名分类（L1 上限也该先判同名）
  const dup = write(db, { layer: 'L1', claim: '分类0', scope: 'project' });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'E_L1_TAKEN');
  assert.ok(dup.existing.id, '要回带旧 L1 的 id');
  db.close();
});

test('subject 不再是唯一键：同 subject 两条可以并存', async () => {
  const db = await freshDb('subject');
  const first = write(db, {
    layer: 'L3',
    kind: 'decision',
    subject: 'preset-compat',
    claim: 'preset 需要手写兼容层',
    evidence: 'notes/design.md#L742',
  });
  assert.equal(first.ok, true, JSON.stringify(first));

  const second = write(db, {
    layer: 'L3',
    kind: 'decision',
    subject: 'preset-compat',
    claim: 'preset 的 fallback 要单独测一遍才算数',
    evidence: 'src/notes.md#L12',
  });
  assert.equal(second.ok, true, '同 subject 的第二条必须放行（subject 已降为自由标签）');

  // supersedes 仍然有效：旧条转 superseded、留痕不删
  const third = write(db, {
    layer: 'L3',
    kind: 'decision',
    subject: 'preset-compat',
    claim: 'preset 层已内置 fallback，不再需要手写兼容层',
    evidence: 'src/notes.md#L12',
    supersedes: first.id,
  });
  assert.equal(third.ok, true, JSON.stringify(third));
  assert.deepEqual(third.superseded, [first.id]);
  assert.equal(db.get(`SELECT status FROM fact WHERE id = ?`, first.id).status, 'superseded');
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM fact`).n, 3, '留痕：一条都不删');
  db.close();
});

test('supersedes 事务：指向不存在的 id 只给 notice，不整条失败', async () => {
  const db = await freshDb('supermissing');
  const r = write(db, {
    layer: 'L3',
    kind: 'tech',
    claim: 'supersedes 里写错的 id 不该让整条写失败',
    evidence: 'x.md',
    supersedes: 'm-deadbeef',
  });
  assert.equal(r.ok, true);
  assert.equal(r.superseded.length, 0);
  assert.ok(r.notices.some((n) => n.includes('m-deadbeef')));
  db.close();
});

test('近似去重：同层同父下重合率 ≥ 0.68 且 kind 相同 → E_NEAR_DUP；force 可过', async () => {
  const db = await freshDb('neardup');
  const { l2 } = makeBranch(db, '近似');
  const a = 'dsh plugin 换包必须重启，HMR 只对新增 bundle 生效';
  const b = 'dsh plugin 换包必须重启，HMR 只对新增的 bundle 生效';
  assert.ok(nearDupSimilarity(a, b) >= NEAR_DUP_SIM, `sim=${nearDupSimilarity(a, b)}`);

  const first = write(db, { layer: 'L3', parent: l2, kind: 'pitfall', claim: a, evidence: 'x.md' });
  assert.equal(first.ok, true, JSON.stringify(first));

  const dup = write(db, { layer: 'L3', parent: l2, kind: 'pitfall', claim: b, evidence: 'y.md' });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'E_NEAR_DUP');
  assert.equal(dup.existing.id, first.id);

  const forced = write(db, { layer: 'L3', parent: l2, kind: 'pitfall', claim: b, evidence: 'y.md', force: true });
  assert.equal(forced.ok, true);

  // kind 不同也照样拦（见「判重不看 kind」那条）：这里 b 已被 forced 写进去了，
  // 所以换 kind 再写一次同样是重复，必须被拦。
  const other = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: b, evidence: 'z.md' });
  assert.equal(other.ok, false, 'kind 不同不能成为绕过判重的路子');
  assert.equal(other.code, 'E_NEAR_DUP');
  db.close();
});

test('★ 近似去重收窄到同一 L1 枝内：跨 L2 的相似 claim 也算重复', async () => {
  // 判重按「根（L1）」分组：同 L1 下不同 L2 会比较，跨 L1 才放行。
  const db = await freshDb('neardup-scope');
  const a = makeBranch(db, '甲');   // L1-甲 / L2-a
  const b = makeBranch(db, '乙');   // L1-乙 / L2-b
  // 同一个 L1 下再开一支
  const sameL1 = write(db, { layer: 'L2', parent: a.l1, kind: 'state', claim: '甲这一支的第二个摘要', scope: 'project' });
  assert.equal(sameL1.ok, true, JSON.stringify(sameL1));

  const claim = '命名要统一，别在同一份文件里混用两种写法';
  const one = write(db, { layer: 'L3', parent: a.l2, kind: 'tech', claim, evidence: 'x.md' });
  assert.equal(one.ok, true, JSON.stringify(one));

  // ① 同一 L1、不同 L2 → 必须拦
  const sibling = write(db, { layer: 'L3', parent: sameL1.id, kind: 'tech', claim, evidence: 'y.md' });
  assert.equal(sibling.ok, false, '同一 L1 下的另一支也必须判重');
  assert.equal(sibling.code, 'E_NEAR_DUP');
  assert.equal(sibling.existing.id, one.id);
  assert.match(sibling.hint, new RegExp(one.id), 'hint 里要给出该取代的 id');

  // ② 跨 L1 → 必须放行（不能误杀）
  const other = write(db, { layer: 'L3', parent: b.l2, kind: 'tech', claim, evidence: 'z.md' });
  assert.equal(other.ok, true, `跨分类不该判重：${JSON.stringify(other)}`);

  db.close();
});

test('★ 详略判重：短句整句被长句覆盖也算重复（包含度）', async () => {
  const db = await freshDb('coverdup');
  const { l2 } = makeBranch(db, '详略');

  // 长句先写
  const long = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'pitfall',
    claim: 'client bundle 只能 require react 系，跨包 require 必在运行时抛错',
    evidence: 'a.md',
  });
  assert.equal(long.ok, true, JSON.stringify(long));

  // 短句是它的子集：重合率只有 0.64，必须靠包含度抓到
  const short = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'pitfall',
    claim: 'client bundle 只能 require react 系，跨包会抛错',
    evidence: 'b.md',
  });
  assert.equal(short.ok, false, '短句整句被覆盖必须判重');
  assert.equal(short.code, 'E_NEAR_DUP');

  // 反过来：先短后长，也要拦
  const dir = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '取最近 5 条 L3', evidence: 'c.md' });
  assert.equal(dir.ok, true);
  const expand = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'tech',
    claim: '取最近 5 条 L3 按 created_at 倒序，不是按分数',
    evidence: 'd.md',
  });
  assert.equal(expand.ok, false, '先短后长也必须判重（包含度 1.0）');
  assert.equal(expand.code, 'E_NEAR_DUP');
  assert.match(expand.message, /详略/, 'message 要说清是哪一种形态');

  // ★ 但「删太多」就不算详略了：包含度掉到 0.375，必须放行
  const { l2: l2b } = makeBranch(db, '删太多');
  const full = write(db, {
    layer: 'L3',
    parent: l2b,
    kind: 'pitfall',
    claim: '-go 与 Go 语言无关，纯粹是为了在插件生态里避免重名',
    evidence: 'e.md',
  });
  assert.equal(full.ok, true);
  const stub = write(db, { layer: 'L3', parent: l2b, kind: 'pitfall', claim: '-go 与 Go 无关，为去重', evidence: 'f.md' });
  assert.equal(stub.ok, true, '砍掉太多词的缩写已经不算同一句完整断言了');
  db.close();
});

test('★ L2 摘要里不许写会过期的字面量（版本号 / 测试数 / 条数）', async () => {
  // 摘要里写死的版本号、测试条数会随代码变化而失真，一律拒收。
  const db = await freshDb('volatile');
  const { l1 } = makeBranch(db, '易过期');

  const bad = [
    ['三层树 v0.0.10 实装完毕', /版本号/],
    ['memory 已跑到 162 项测试全绿', /测试条数/],
    ['这一支已归位 36 条事实', /条数/],
    ['v0.0.11', /版本号/],
  ];
  for (const [claim, want] of bad) {
    const r = write(db, { layer: 'L2', parent: l1, kind: 'state', claim, force: true });
    assert.equal(r.ok, false, `「${claim}」该被拒，实际放行了`);
    assert.equal(r.code, 'E_SHAPE');
    assert.match(r.message, want, `错误信息里要指出是哪一类：${r.message}`);
  }

  // 不含时间点的说法全部放行
  for (const claim of [
    '三层树已实装，设计结论已归位',
    '配色全走真令牌、文案已收敛',
    '版本纪律与称呼已进人格',
  ]) {
    const r = write(db, { layer: 'L2', parent: l1, kind: 'state', claim, force: true });
    assert.equal(r.ok, true, `「${claim}」不该被拒：${r.message ?? ''}`);
  }
  db.close();
});

test('★ 写新 state 时点名同枝里更老的 state（最容易忘的一步）', async () => {
  const db = await freshDb('aging');
  const { l2 } = makeBranch(db, '状态替换');

  const old = write(db, {
    layer: 'L3', parent: l2, kind: 'state',
    claim: 'v0.0.10：三层树实装完毕，测试全绿', evidence: 'package.json#L4',
  });
  assert.equal(old.ok, true, JSON.stringify(old));
  // 第一条 state 之前没有更老的，不该提醒
  assert.equal(old.notices.some((n) => n.includes('更老的 state')), false);

  const fresh = write(db, {
    layer: 'L3', parent: l2, kind: 'state',
    claim: 'v0.0.11：判重改成同 L1 枝内', evidence: 'package.json#L4', force: true,
  });
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  assert.ok(
    fresh.notices.some((n) => n.includes('更老的 state')),
    `写新状态时必须提醒旧状态可能不做数了；实际 notices=${JSON.stringify(fresh.notices)}`,
  );

  // 不是 state 的写入不该触发这条提醒
  const pit = write(db, {
    layer: 'L3', parent: l2, kind: 'pitfall',
    claim: '判重要按根分组，不能只比同父', evidence: 'x.md',
  });
  assert.equal(pit.ok, true);
  assert.equal(pit.notices.some((n) => n.includes('更老的 state')), false);
  db.close();
});

test('★ 可疑条目：不拒绝，随 similar 返回给人看（宁可多报不可漏报）', async () => {
  const db = await freshDb('suspect');
  const { l2 } = makeBranch(db, '可疑');

  const a = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '取最近 5 条 L3 按 created_at', evidence: 'a.md' });
  assert.equal(a.ok, true);
  assert.deepEqual(a.similar, [], '库里只有一条时不该有可疑项');

  // 同一主题的另一条结论：术语重叠高，但说的是不同的事（一个说数量一个说排序）
  const b = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '取最近 5 条 L3 不是 12 条', evidence: 'b.md' });
  assert.equal(b.ok, true, '相似度不到 0.68，必须放行');
  assert.ok(b.similar.length >= 1, '必须把候选列出来');
  assert.equal(b.similar[0].id, a.id);
  assert.ok(b.similar[0].score >= 0.25);

  // 完全不相关的不该出现在 similar 里（噪音控制）
  const c = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: 'WAL 模式强杀进程不丢已提交事务', evidence: 'c.md' });
  assert.equal(c.ok, true);
  assert.equal(c.similar.some((x) => x.id === a.id), false, '不相关的条目不许进 similar');

  // kind 不同也提示（similar 不看 kind）：宁可多报一行字。
  // 注意不能拿 b 的原文换 kind 重写 —— 那是同一句话，会被判重拦下（见下一条测试）。
  const d = write(db, { layer: 'L3', parent: l2, kind: 'pref', claim: '最近变化按时间排，不按热度', evidence: 'd.md' });
  assert.equal(d.ok, true, `similar 段只提示不拒绝，这条应放行；实际 ${d.code ?? ''}`);
  db.close();
});

test('★ 判重不看 kind：同一句话换个 kind 也拦', async () => {
  // kind 只表示这条属于哪一类，不表示它是不是另一件事。
  // kind 是"这条属于哪一类"，不是"它是不是另一件事"。
  const db = await freshDb('kindbypass');
  const { l2 } = makeBranch(db, '换kind');
  const claim = '包名/entry id/settings ns/client id/路由必须是同一个字符串';

  const a = write(db, { layer: 'L3', parent: l2, kind: 'decision', claim, evidence: 'a.md' });
  assert.equal(a.ok, true, JSON.stringify(a));

  for (const kind of ['tech', 'pitfall', 'state', 'pref']) {
    const r = write(db, { layer: 'L3', parent: l2, kind, claim, evidence: 'b.md' });
    assert.equal(r.ok, false, `换 kind=${kind} 也必须在闸 3 被拦下`);
    assert.equal(r.code, 'E_NEAR_DUP');
    assert.equal(r.existing.id, a.id);
  }
  db.close();
});

test('★ 近似去重不会误杀：同枝不同结论必须全部放行', async () => {
  const db = await freshDb('nofalsepos');
  const { l2 } = makeBranch(db, '误杀检查');
  // 这批都是「共享术语但断言不同」，任何一条被判重都是误杀
  const distinct = [
    ['tech', 'L2 摘要不自动重写'],
    ['tech', 'L2 摘要超 30 天没重写就在 lint 里报'],
    ['decision', '版本号三处必须一致'],
    ['decision', '版本只许自增 PATCH'],
    ['tech', '近似去重收窄到同层同父'],
    ['tech', '近似去重阈值从 0.72 降到 0.68'],
    ['decision', 'L1 上限 8 个'],
    ['decision', 'L1 同名唯一'],
    ['tech', 'parent 允许为空表示未归类'],
    ['tech', 'parent 必须指向 active 的上一层'],
    ['tech', '树只到 L2 两层，L3 不进树'],
    ['tech', 'L3 在右侧列表按 created_at 倒序'],
    ['tech', '旧 L2 被取代时子 L3 自动改挂'],
    ['tech', '旧 L2 作废时子 L3 抬成未归类'],
    ['pitfall', '注入消息缺 role 或 id 会让会话读不出来'],
    ['pitfall', '注入消息要排在用户直说之后'],
  ];
  for (const [kind, claim] of distinct) {
    const r = write(db, { layer: 'L3', parent: l2, kind, claim, evidence: 'x.md' });
    assert.equal(r.ok, true, `被误杀：「${claim}」→ ${r.code} ${r.message ?? ''}`);
  }
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM fact WHERE status='active' AND layer='L3'`).n, distinct.length);
  db.close();
});

test('★ 写 L3 后父 L2 标 stale，并回带 notice', async () => {
  const db = await freshDb('stale');
  const { l2 } = makeBranch(db, '待更新');
  assert.equal(db.get(`SELECT stale FROM fact WHERE id = ?`, l2).stale, 0, '刚建的摘要不该是 stale');

  const r = write(db, { layer: 'L3', parent: l2, kind: 'state', claim: '这一支有实质变化了', evidence: 'x.md' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.get(`SELECT stale FROM fact WHERE id = ?`, l2).stale, 1, '父摘要必须被标 stale');
  assert.ok(r.notices.some((n) => n.includes('待更新')), `notice 里要说清：${r.notices}`);

  // 未归类的 L3 不影响任何 L2
  const orphan = write(db, { layer: 'L3', kind: 'state', claim: '没有父的事实不该去标谁', evidence: 'x.md' });
  assert.equal(orphan.ok, true);
  assert.equal(orphan.notices.some((n) => n.includes('待更新')), false);
  db.close();
});

test('★ 改摘要：旧 L2 转 superseded、子事实改挂新摘要、新摘要 stale=0', async () => {
  const db = await freshDb('resummarize');
  const { l1, l2 } = makeBranch(db, '改摘要');
  const f1 = write(db, { layer: 'L3', parent: l2, kind: 'state', claim: '第一条事实', evidence: 'a.md' });
  const f2 = write(db, { layer: 'L3', parent: l2, kind: 'state', claim: '第二条事实', evidence: 'b.md' });
  assert.equal(f1.ok && f2.ok, true);
  assert.equal(db.get(`SELECT stale FROM fact WHERE id = ?`, l2).stale, 1);

  // 重写摘要：不带 parent（从旧 L2 继承）
  const next = write(db, {
    layer: 'L2',
    kind: 'state',
    claim: '这一支现在两条事实都齐了',
    supersedes: l2,
  });
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(db.get(`SELECT status FROM fact WHERE id = ?`, l2).status, 'superseded');
  assert.equal(db.get(`SELECT stale FROM fact WHERE id = ?`, next.id).stale, 0, '新摘要不该是 stale');
  assert.equal(db.get(`SELECT parent_id FROM fact WHERE id = ?`, next.id).parent_id, l1, 'parent 从旧 L2 继承');

  // 子事实已改挂
  for (const id of [f1.id, f2.id]) {
    assert.equal(db.get(`SELECT parent_id FROM fact WHERE id = ?`, id).parent_id, next.id, `${id} 应改挂到新摘要`);
  }

  // 旧摘要作废后不再挡住父链
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM fact WHERE parent_id = ? AND status = 'active'`, l2).n, 0);
  db.close();
});

test('trigram 集合与重合率是纯函数，边界稳定', () => {
  assert.equal(trigramSet('').size, 0);
  assert.deepEqual([...trigramSet('ab')], ['ab'], '短于 3 字保留整体');
  assert.equal(trigramSet('中文子串检索').size, 4);
  assert.equal(nearDupSimilarity('完全一样的一句话', '完全一样的一句话'), 1);
  assert.equal(nearDupSimilarity('完全不一样', '毫无关系的内容'), 0);
  assert.equal(nearDupSimilarity('', 'x'), 0);
});

test('verified：模型自标不生效，人发起的路径才写 verified_at', async () => {
  const db = await freshDb('verified');
  const model = write(db, { layer: 'L3', kind: 'tech', claim: '模型自标 verified 不该生效', evidence: 'x.md', verified: true });
  assert.equal(model.ok, true);
  assert.ok(model.notices.some((n) => n.includes('verified')));
  const row = db.get(`SELECT verified_at FROM fact WHERE id = ?`, model.id);
  assert.equal(row.verified_at, '');

  const human = write(db, { layer: 'L3', kind: 'tech', claim: '人确认过的结论才写 verified_at', evidence: 'x.md', verified: true }, { allowVerified: true });
  assert.equal(human.ok, true);
  const row2 = db.get(`SELECT verified_at FROM fact WHERE id = ?`, human.id);
  assert.notEqual(row2.verified_at, '');
  db.close();
});

test('forget → archived（不物理删）；restore 回 active；作废 L3 会标父摘要', async () => {
  const db = await freshDb('forget');
  const { l2 } = makeBranch(db, '作废');
  const w = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '作废是留痕的，不是删除', evidence: 'x.md' });
  // 先把 stale 清掉，才能看出作废带来的变化
  db.run(`UPDATE fact SET stale = 0 WHERE id = ?`, l2);

  const f = forget(db, w.id, '过时了');
  assert.equal(f.ok, true);
  assert.equal(f.status, 'archived');
  assert.equal(f.layer, 'L3');
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM fact`).n, 3, '行还在');
  assert.equal(db.get(`SELECT stale FROM fact WHERE id = ?`, l2).stale, 1, '作废也要标父摘要');

  const fb = db.all(`SELECT signal, note FROM feedback WHERE fact_id = ?`, w.id);
  assert.equal(fb.length, 1);
  assert.equal(fb[0].signal, 'refuted');
  assert.equal(fb[0].note, '过时了');

  const r = restore(db, w.id);
  assert.equal(r.ok, true);
  assert.equal(db.get(`SELECT status FROM fact WHERE id = ?`, w.id).status, 'active');
  db.close();
});

test('★ 作废 L2：它下面的 L3 变未归类（parent_id 抬成空），条数报在 orphaned 里', async () => {
  const db = await freshDb('forget-l2');
  const { l2 } = makeBranch(db, '作废摘要');
  const f1 = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '第一条子事实', evidence: 'a.md' });
  const f2 = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '第二条子事实', evidence: 'b.md' });
  assert.equal(f1.ok && f2.ok, true);

  const f = forget(db, l2, '这一支不要了');
  assert.equal(f.ok, true);
  assert.equal(f.layer, 'L2');
  assert.equal(f.orphaned, 2);
  for (const id of [f1.id, f2.id]) {
    const row = db.get(`SELECT parent_id, status FROM fact WHERE id = ?`, id);
    assert.equal(row.parent_id, '', `${id} 应变未归类`);
    assert.equal(row.status, 'active', '子事实本身不该被作废');
  }
  db.close();
});

test('parseSupersedes 接受单 id / 逗号串 / 数组', () => {
  assert.deepEqual(parseSupersedes('m-1'), ['m-1']);
  assert.deepEqual(parseSupersedes('m-1, m-2'), ['m-1', 'm-2']);
  assert.deepEqual(parseSupersedes(['m-1', ' m-2 ']), ['m-1', 'm-2']);
  assert.deepEqual(parseSupersedes(''), []);
  assert.deepEqual(parseSupersedes(undefined), []);
});

test('status 只有三种取值：全域没有 disputed / stale 这些伪状态', async () => {
  const db = await freshDb('statuses');
  const w = write(db, { layer: 'L3', kind: 'tech', claim: '状态只可能是三种之一', evidence: 'x.md' });
  assert.equal(w.ok, true);
  const statuses = db.all(`SELECT DISTINCT status FROM fact`).map((r) => r.status);
  assert.deepEqual(statuses, ['active']);
  for (const banned of ['disputed', 'stale']) {
    const n = db.get(`SELECT COUNT(*) AS n FROM fact WHERE status = ?`, banned).n;
    assert.equal(n, 0);
  }
  db.close();
});

test('listFacts：可按 layer / parent / kind 过滤', async () => {
  const db = await freshDb('listfacts');
  const { l1, l2 } = makeBranch(db, '列表');
  const a = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '列表里的事实甲', evidence: 'a.md' });
  const b = write(db, { layer: 'L3', parent: l2, kind: 'pitfall', claim: '列表里的另一件事乙', evidence: 'b.md' });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));

  assert.equal(listFacts(db, { layer: 'L1' }).length, 1);
  assert.equal(listFacts(db, { layer: 'L2' }).length, 1);
  assert.equal(listFacts(db, { layer: 'L3' }).length, 2);
  assert.equal(listFacts(db, { layer: 'L3', parent: l2 }).length, 2);
  assert.equal(listFacts(db, { layer: 'L3', parent: l1 }).length, 0);
  assert.equal(listFacts(db, { layer: 'L3', kind: 'pitfall' }).length, 1);
  db.close();
});

test('session_id：写入时落库，按会话可回溯，缺省为空串', async () => {
  const db = await freshDb('sessionid');
  const { l2 } = makeBranch(db, '会话');

  // 不带 session_id：空串，表示来源不明（v3 之前的行也是这个形态）
  const plain = write(db, { layer: 'L3', parent: l2, kind: 'tech', claim: '没有会话来源的结论甲', evidence: 'a.md' });
  assert.equal(plain.ok, true, JSON.stringify(plain));

  // 带 session_id
  const tagged = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'pitfall',
    claim: '带会话来源的结论乙',
    evidence: 'b.md',
    session_id: 'session-aaa',
  });
  assert.equal(tagged.ok, true, JSON.stringify(tagged));

  const other = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'decision',
    claim: '另一个会话写下的结论丙',
    evidence: 'c.md',
    session_id: 'session-bbb',
  });
  assert.equal(other.ok, true, JSON.stringify(other));

  assert.equal(db.get(`SELECT session_id FROM fact WHERE id = ?`, plain.id).session_id, '');
  assert.equal(db.get(`SELECT session_id FROM fact WHERE id = ?`, tagged.id).session_id, 'session-aaa');

  const a = factsBySession(db, 'session-aaa');
  assert.equal(a.length, 1);
  assert.equal(a[0].id, tagged.id);

  const b = factsBySession(db, 'session-bbb');
  assert.equal(b.length, 1);
  assert.equal(b[0].id, other.id);

  // 不存在的会话、空串都返回空数组
  assert.deepEqual(factsBySession(db, 'session-ccc'), []);
  assert.deepEqual(factsBySession(db, ''), []);
  db.close();
});

test('factsByEvidenceFile：按 evidence 前缀命中，带 #L 后缀也能匹配', async () => {
  const db = await freshDb('evidencefile');
  const { l2 } = makeBranch(db, '文件');

  const a = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'pitfall',
    claim: '改这个文件前先看这条坑',
    evidence: 'plugin/lib/index.js#L42',
  });
  const b = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'decision',
    claim: '这个文件的写入口只有一个',
    evidence: 'plugin/lib/index.js',
  });
  const c = write(db, {
    layer: 'L3',
    parent: l2,
    kind: 'tech',
    claim: '另一个文件的技术结论',
    evidence: 'src/other.js#L1',
  });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(c.ok, true, JSON.stringify(c));

  const hit = factsByEvidenceFile(db, 'plugin/lib/index.js');
  assert.equal(hit.length, 2, '两条都挂在这个文件上');
  assert.deepEqual(hit.map((r) => r.id).sort(), [a.id, b.id].sort());

  assert.equal(factsByEvidenceFile(db, 'src/other.js').length, 1);
  assert.equal(factsByEvidenceFile(db, 'src/nowhere.js').length, 0);
  assert.equal(factsByEvidenceFile(db, '').length, 0);
  db.close();
});

test('落盘：库文件在传入路径上，不往别处写', async () => {
  const db = await freshDb('landing');
  write(db, { layer: 'L3', kind: 'state', claim: '写库只落在指定文件上', evidence: 'x.md' });
  db.close();
  assert.ok(existsSync(join(box.dshHome, 'landing.db')));
  const head = readFileSync(join(box.dshHome, 'landing.db')).subarray(0, 15).toString('ascii');
  assert.equal(head, 'SQLite format 3');
});
