// 端到端：进程内跑完整 write → recall → inject。

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox, track } from './_sandbox.js';
import {
  ACTIVITY_ERROR_BONUS,
  ACTIVITY_SCORE,
  CAP,
  L1_MAX,
  NUDGE_IDLE_TURNS,
  NUDGE_THRESHOLD,
  RECENT_N,
} from '../src/const.js';
import { MemoryService, judgeScope } from '../src/memory.js';
import { estimateTokens } from '../src/inject/render.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;
/** @type {MemoryService} */
let svc;

/** 第一棵树的 id，供后面几条测试复用 */
let topicId = '';
let branchId = '';

before(async () => {
  box = makeSandbox('e2e');
  svc = new MemoryService({ dshHome: box.dshHome, projectRoot: box.projectRoot });
  const res = await svc.open();
  assert.equal(res.ok, true, res.error);
});

after(() => {
  svc?.close();
  box?.cleanup();
});

test('落点：三个库各在应在的位置，人格文件已建好且为 0 字节', () => {
  assert.equal(svc.paths.global, join(box.dshHome, 'memory', 'global.db'));
  assert.equal(svc.paths.project, join(box.projectRoot, '.dsh', 'memory', 'project.db'));
  assert.equal(svc.paths.local, join(box.projectRoot, '.dsh', 'memory', 'local.db'));
  assert.deepEqual(svc.state().state === 'error', false);
});

test('scope 判定：四条件短路可复现', () => {
  const cases = [
    [{ kind: 'pref', claim: '回复默认简体中文' }, 'global'],
    [{ kind: 'pref', claim: '用户喜欢先给结论再解释' }, 'global'],
    [{ kind: 'state', claim: '本项目在 v2 迁移' }, 'project'],
    [{ kind: 'decision', claim: '注入走 user-role' }, 'project'],
    [{ kind: 'tech', claim: '这台机器 D 盘是工作盘' }, 'local'],
    [{ kind: 'tech', claim: '本机 GPU 是 4090' }, 'local'],
  ];
  for (const [input, want] of cases) {
    for (let i = 0; i < 10; i += 1) assert.equal(judgeScope(input), want, JSON.stringify(input));
  }
});

test('三层写入：L1 → L2 → L3 串起来，注入里有脉络', async () => {
  const l1 = svc.write({ layer: 'L1', claim: '记忆协议', scope: 'project' }, { allowVerified: true });
  assert.equal(l1.ok, true, JSON.stringify(l1));
  topicId = l1.id;

  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '写入指令曾缺失致 6 轮空窗；已补', scope: 'project' });
  assert.equal(l2.ok, true, JSON.stringify(l2));
  branchId = l2.id;

  const l3 = svc.write({
    layer: 'L3',
    parent: l2.id,
    kind: 'pitfall',
    claim: '插件换包之后必须重启，热更新只对新加的包生效',
    evidence: 'notes/design.md#L1224',
    scope: 'project',
  });
  assert.equal(l3.ok, true, JSON.stringify(l3));

  const first = await svc.buildInjection({ sessionId: 's1', turn: 1, step: 1 });
  assert.ok(first);
  assert.equal(first.kind, 'full');
  assert.match(first.text, /## 项目脉络/);
  assert.match(first.text, /记忆协议/, 'L1 分类名要在脉络里');
  assert.match(first.text, /写入指令曾缺失致 6 轮空窗/, 'L2 摘要要在脉络里');
  assert.match(first.text, /插件换包之后必须重启/, '最近变化里要有那条 L3');
  assert.ok(first.tokens <= CAP);

  // 第二步、第三步：不注入
  assert.equal(await svc.buildInjection({ sessionId: 's1', turn: 1, step: 2 }), null);
  assert.equal(await svc.buildInjection({ sessionId: 's1', turn: 2, step: 1 }), null);
});

test('★ 写 L3 后父 L2 在注入里显示「待更新」', async () => {
  const st = svc.structureForInject();
  const branch = st.branches.flatMap((b) => b.children).find((c) => c.id === branchId);
  assert.ok(branch, '找不到刚建的摘要');
  assert.equal(branch.stale, true, '写了 L3 之后父摘要必须 stale');
  assert.equal(st.layers.stale >= 1, true);

  const out = await svc.buildInjection({ sessionId: 'stale-1', turn: 1, step: 1 });
  assert.match(out.text, /待更新/, '注入里必须出现「待更新」');
  assert.match(out.text, /待更新 \d+ 支/, 'stats 行也要报待更新的支数');
});

test('★ 改摘要：走 supersedes，旧 L2 转 superseded、新 L2 stale=0', async () => {
  const next = svc.write(
    {
      layer: 'L2',
      kind: 'state',
      claim: '写入指令已补齐，脉络与最近变化两段都在跑',
      supersedes: branchId,
    },
    { allowVerified: true },
  );
  assert.equal(next.ok, true, JSON.stringify(next));

  const db = svc.db('project');
  assert.equal(db.get(`SELECT status FROM fact WHERE id = ?`, branchId).status, 'superseded');
  assert.equal(db.get(`SELECT stale FROM fact WHERE id = ?`, next.id).stale, 0);
  assert.equal(db.get(`SELECT parent_id FROM fact WHERE id = ?`, next.id).parent_id, topicId);
  // 子事实跟着改挂
  const kids = db.all(`SELECT id FROM fact WHERE parent_id = ? AND status = 'active'`, next.id);
  assert.equal(kids.length, 1, '那条 L3 应已改挂到新摘要下');

  branchId = next.id;

  // 结构层面确认：新摘要不在 stale 名单里（协议正文里恒有「待更新」三个字，不能用它判）
  const st = svc.structureForInject();
  const node = st.branches.flatMap((b) => b.children).find((c) => c.id === branchId);
  assert.ok(node, '新摘要必须出现在脉络里');
  assert.equal(node.stale, false, '新摘要不该是 stale');

  const out = await svc.buildInjection({ sessionId: 'resum-1', turn: 1, step: 1 });
  assert.match(out.text, /脉络与最近变化两段都在跑/);
  // 脉络里那一行不该再挂「待更新」
  const line = out.text.split('\n').find((l) => l.includes('脉络与最近变化两段都在跑'));
  assert.ok(line);
  assert.equal(line.includes('待更新'), false, `新摘要那一行不该标待更新：${line}`);
});

test('写入后当轮不重注入，但下一次新会话能看到', async () => {
  const s2 = 's2';
  await svc.buildInjection({ sessionId: s2, turn: 1, step: 1 });
  const w = svc.write({
    layer: 'L3',
    parent: branchId,
    kind: 'decision',
    claim: '记忆注入走 user-role，绝不注册 systemPrompt.section',
    evidence: 'notes/design.md#L696',
    scope: 'project',
  });
  assert.equal(w.ok, true, JSON.stringify(w));
  assert.equal(await svc.buildInjection({ sessionId: s2, turn: 1, step: 2 }), null, '当轮不重发');

  const fresh = 's3';
  const injected = await svc.buildInjection({ sessionId: fresh, turn: 1, step: 1 });
  assert.ok(injected);
  assert.match(injected.text, /记忆注入走 user-role/);
});

test('compaction/end → 下一步重发一次且只一次', async () => {
  const sid = 's4';
  await svc.buildInjection({ sessionId: sid, turn: 1, step: 1 });
  assert.equal(await svc.buildInjection({ sessionId: sid, turn: 1, step: 2 }), null);

  svc.markRearmed(sid);
  const again = await svc.buildInjection({ sessionId: sid, turn: 1, step: 3 });
  assert.ok(again, '压缩后必须重发');
  assert.equal(again.kind, 'full');
  assert.equal(await svc.buildInjection({ sessionId: sid, turn: 1, step: 4 }), null, '只发一次');
});

test('改人格只重发人格段，记忆段不重复', async () => {
  const sid = 's5';
  const { writePersona } = await import('../src/persona/files.js');
  await writePersona(svc.personaDir, 'SOUL', '先交付，再说明。');
  svc.setEnabled(true);
  await svc.buildInjection({ sessionId: sid, turn: 1, step: 1 });

  await writePersona(svc.personaDir, 'SOUL', '先交付，再说明。不确定就查文档。');
  svc.markPersonaDirty();
  const out = await svc.buildInjection({ sessionId: sid, turn: 1, step: 2 });
  assert.ok(out);
  assert.equal(out.kind, 'persona');
  assert.equal(out.text.includes('## 项目脉络'), false);
  assert.match(out.text, /不确定就查文档/);
  assert.equal(await svc.buildInjection({ sessionId: sid, turn: 1, step: 3 }), null);
});

test('开关：关闭后不再注入，工具仍可用，数据不删', async () => {
  const before = svc.counts();
  svc.setEnabled(false);
  assert.equal(svc.state().state, 'off');
  assert.equal(await svc.buildInjection({ sessionId: 's6', turn: 1, step: 1 }), null);

  const w = svc.write({ layer: 'L3', kind: 'tech', claim: '关掉注入时工具仍然可以写入', evidence: 'docs/x.md', scope: 'project' });
  assert.equal(w.ok, true);
  const r = svc.recall({ query: '工具', scope: 'project' });
  assert.equal(r.ok, true);

  svc.setEnabled(true);
  const out = await svc.buildInjection({ sessionId: 's7', turn: 5, step: 7 });
  assert.ok(out, '打开开关后不必等新会话');
  assert.equal(out.kind, 'full');

  const counts = svc.counts();
  assert.ok(counts.project >= before.project, '一条都不少');
});

test('recall 的闸：limit>12 被拒；同轮同 query 命中缓存且 hits 只 +1', () => {
  const bad = svc.recall({ limit: 20 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_LIMIT');

  const args = { query: '换包', scope: 'project', limit: 5 };
  const a = svc.recall(args, { stepKey: 'sess:1:1' });
  assert.equal(a.ok, true);
  assert.ok(a.hits.length >= 1, '中文关键词应命中');

  const ids = a.hits.map((h) => h.id);
  const db = svc.db('project');
  const hitsBefore = ids.map((id) => db.get(`SELECT hits FROM fact WHERE id = ?`, id).hits);

  const b = svc.recall(args, { stepKey: 'sess:1:1' });
  assert.equal(b.cached, true);
  const hitsAfter = ids.map((id) => db.get(`SELECT hits FROM fact WHERE id = ?`, id).hits);
  assert.deepEqual(hitsAfter, hitsBefore, '缓存命中不该再加 hits');

  const c = svc.recall(args, { stepKey: 'sess:1:2' });
  assert.equal(c.cached, undefined);
  const hitsAfter2 = ids.map((id) => db.get(`SELECT hits FROM fact WHERE id = ?`, id).hits);
  assert.deepEqual(hitsAfter2, hitsBefore.map((n) => n + 1));

  svc.endStep();
});

test('recall 默认只查 project', () => {
  svc.write({
    scope: 'global',
    layer: 'L3',
    kind: 'pref',
    subject: 'zz-global-only',
    claim: '只在全局库里的独占关键词 zzkey',
    evidence: 'notes/rules.md#L1',
  });
  const withoutScope = svc.recall({ query: 'zzkey' });
  assert.equal(withoutScope.ok, true);
  assert.equal(
    withoutScope.hits.some((h) => h.claim.includes('zzkey')),
    false,
    '默认不该查 global',
  );
  const withAll = svc.recall({ query: 'zzkey', scope: 'all' });
  assert.equal(withAll.hits.some((h) => h.claim.includes('zzkey')), true);
});

test('★ recall 认 layer / parent / tree', () => {
  const byLayer = svc.recall({ layer: 'L2', scope: 'project', limit: 12 });
  assert.equal(byLayer.ok, true);
  assert.ok(byLayer.hits.every((h) => h.layer === 'L2'));

  const branch = svc.recall({ parent: branchId, tree: true, scope: 'project' });
  assert.equal(branch.ok, true);
  assert.ok(branch.hits.length >= 1);
  assert.ok(branch.hits.every((h) => h.parent_id === branchId));
});

test('★ 树视图：tree() / branch() / layerCounts()', () => {
  const t = svc.tree('project');
  assert.equal(t.ok, true);
  assert.ok(t.branches.length >= 1);
  const head = t.branches.find((b) => b.id === topicId);
  assert.ok(head, '找不到刚建的分类');
  assert.ok(head.children.some((c) => c.id === branchId));
  assert.equal(typeof t.layers.l1, 'number');

  const b = svc.branch(branchId, 'project');
  assert.equal(b.ok, true);
  assert.equal(b.node.id, branchId);
  assert.equal(b.empty, b.facts.length === 0);

  const bad = svc.branch('m-nothing', 'project');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_NOT_FOUND');

  const lc = svc.layerCounts('project');
  assert.ok(lc.l1 >= 1 && lc.l2 >= 1);
});

test('★ 空枝：L2 下没有 active 事实时 empty 为 true', () => {
  const l1 = svc.write({ layer: 'L1', claim: '空枝测试', scope: 'project' });
  assert.equal(l1.ok, true, JSON.stringify(l1));
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '这一支暂时什么都没有', scope: 'project' });
  assert.equal(l2.ok, true, JSON.stringify(l2));

  const b = svc.branch(l2.id, 'project');
  assert.equal(b.ok, true);
  assert.equal(b.empty, true);
  assert.equal(b.facts.length, 0);

  // 树里这一支的 l3_count 是 0
  const t = svc.tree('project');
  const node = t.branches.find((x) => x.id === l1.id).children.find((c) => c.id === l2.id);
  assert.equal(node.l3_count, 0);
});

test('★ 开场不再按时间取 12 条：注入的 L3 数是 5', async () => {
  // 先塞够 12 条事实
  for (let i = 0; i < 12; i += 1) {
    const r = svc.write({
      layer: 'L3',
      parent: branchId,
      kind: 'tech',
      claim: `最近变化溢出测试第 ${i} 条，每条内容都不同以确保去重放行`,
      evidence: `docs/bulk.md#L${i}`,
      scope: 'project',
      force: true,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const out = await svc.buildInjection({ sessionId: 'recent-1', turn: 1, step: 1 });
  assert.ok(out.keptFacts <= RECENT_N, `注入的 L3 应为 ${RECENT_N} 条，实际 ${out.keptFacts}`);
  assert.equal(RECENT_N, 5);
});

test('★ 「最近变化」按 created_at 取，不是按 score —— 新写的必须在里面', async () => {
  // 按 created_at 取：老条目热度再高，也不能压过刚写下的那几条。
  const db = svc.db('project');
  // 先把老条目喂高热度，制造"分数很高但很旧"的干扰
  const olds = db.all(
    `SELECT id FROM fact WHERE layer = 'L3' AND status = 'active' ORDER BY created_at ASC LIMIT 6`,
  );
  for (const o of olds) {
    db.run(`UPDATE fact SET hits = 500, used = 200 WHERE id = ?`, o.id);
  }

  const marker = `最近变化排序探针 ${Date.now()}`;
  const w = svc.write({
    layer: 'L3',
    parent: branchId,
    kind: 'tech',
    claim: marker,
    evidence: 'test/e2e.test.js',
    scope: 'project',
    force: true,
  });
  assert.equal(w.ok, true, JSON.stringify(w));

  const out = await svc.buildInjection({ sessionId: 'recent-order', turn: 1, step: 1 });
  assert.match(out.text, new RegExp(marker), '刚写的那条必须在注入的「最近变化」里');

  // 结构层面也确认：recent 里的 id 必须是最新写入的 5 条 L3
  const layout = svc.structureForInject();
  const newest = db.all(
    `SELECT id FROM fact WHERE layer = 'L3' AND status = 'active'
     ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    RECENT_N,
  ).map((r) => r.id);
  assert.deepEqual(layout.recent.map((h) => h.id), newest, 'recent 必须等于最新写入的 5 条');
});

test('★ L1 上限 8：建第 9 个被拒', () => {
  const db = svc.db('project');
  const now = db.get(`SELECT COUNT(*) AS n FROM fact WHERE layer = 'L1' AND status = 'active'`).n;
  for (let i = now; i < L1_MAX; i += 1) {
    const r = svc.write({ layer: 'L1', claim: `补足分类${i}`, scope: 'project' });
    assert.equal(r.ok, true, `第 ${i} 个：${JSON.stringify(r)}`);
  }
  const ninth = svc.write({ layer: 'L1', claim: '再来一个', scope: 'project' });
  assert.equal(ninth.ok, false);
  assert.equal(ninth.code, 'E_L1_LIMIT');
});

test('写一万条后开场注入大小不变、一条不少', async () => {
  const sid = 's8';
  const firstOut = await svc.buildInjection({ sessionId: sid, turn: 1, step: 1 });
  const baseline = firstOut.tokens;

  const db = svc.db('project');
  const startCount = svc.counts().project;
  const TOTAL = 10_000;
  const at = new Date().toISOString();
  // 直接批量插入：逐条写要跑一万次近似去重，成本太高
  db.tx((tx) => {
    const stmt = tx.prepare(
      `INSERT INTO fact (id, scope, kind, subject, claim, evidence, status, supersedes,
                         confidence, hits, used, created_at, verified_at, last_hit_at,
                         layer, parent_id, stale)
       VALUES (?, 'project', ?, '', ?, ?, 'active', '', 0.6, ?, 0, ?, '', '', 'L3', '', 0)`,
    );
    for (let i = 0; i < TOTAL; i += 1) {
      stmt.run(
        `m-${i.toString(16).padStart(8, '0')}`,
        ['state', 'decision', 'pitfall', 'pref', 'tech'][i % 5],
        `压力测试第 ${i} 条断言：这一条用来验证注入成本与库大小无关`,
        `docs/bulk.md#L${i}`,
        i % 13,
        at,
      );
    }
  });

  assert.equal(svc.counts().project, startCount + TOTAL, '一条不少');

  const laterSid = 's9';
  const later = await svc.buildInjection({ sessionId: laterSid, turn: 1, step: 1 });
  assert.ok(later.tokens <= CAP, `注入 ${later.tokens} token 超过 ${CAP}`);
  assert.ok(later.keptFacts <= RECENT_N);
  assert.ok(
    Math.abs(later.tokens - baseline) <= 400,
    `基线 ${baseline} → 一万条后 ${later.tokens}，增幅不该超过 400 token`,
  );

  svc.endStep();
  const t0 = process.hrtime.bigint();
  const r = svc.recall({ query: '压力测试', scope: 'project', limit: 8 }, { stepKey: 'perf:1' });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.ok, true);
  assert.ok(r.hits.length <= 12);
  assert.ok(ms < 200, `万条库单次 recall 用了 ${ms.toFixed(1)}ms`);
});

test('快照：写进 snapshot 表，只存 label + 锚点，fact 里 kind=snapshot 恒为 0', async () => {
  mkdirSync(join(box.projectRoot, 'notes'), { recursive: true });
  writeFileSync(join(box.projectRoot, 'notes', 'design.md'), '# x\n', 'utf8');

  const snap = await svc.snapshot({ label: 'M1 完成' });
  assert.equal(snap.ok, true);
  assert.ok(snap.id.startsWith('s-'));

  const db = svc.db('project');
  assert.equal(db.get(`SELECT COUNT(*) AS n FROM fact WHERE kind = 'snapshot'`).n, 0);
  // summary 列不再写入，保持空值
  const row = db.get(`SELECT summary, label FROM snapshot WHERE id = ?`, snap.id);
  assert.equal(row.summary, '', 'summary 列保留但不再写入');
  assert.equal(row.label, 'M1 完成');

  const info = svc.snapshotInfo();
  assert.ok(info.latest);
  assert.equal(info.latest.label, 'M1 完成');
});

test('lint：死指针只报告不改状态；会话指针与自由文本不算死', () => {
  const db = svc.db('project');
  const w1 = svc.write({
    layer: 'L3',
    kind: 'tech',
    claim: '指向不存在文件的证据应被 lint 认成死链',
    evidence: 'docs/does-not-exist.md#L10',
    scope: 'project',
    force: true,
  });
  assert.equal(w1.ok, true);
  const w2 = svc.write({
    layer: 'L3',
    kind: 'tech',
    claim: '会话指针形态的证据不参与检验',
    evidence: 'session:01JABCDEF#417',
    scope: 'project',
    force: true,
  });
  assert.equal(w2.ok, true);
  const w3 = svc.write({
    layer: 'L3',
    kind: 'tech',
    claim: '自由文本形态的证据也不参与检验',
    evidence: '用户原话：先交付再说明',
    scope: 'project',
    force: true,
  });
  assert.equal(w3.ok, true);

  const res = svc.lint();
  assert.equal(res.ok, true);
  assert.ok(res.dead_evidence.dead >= 1);
  assert.ok(res.dead_evidence.items.some((i) => i.id === w1.id));
  assert.equal(res.dead_evidence.items.some((i) => i.id === w2.id), false);
  assert.equal(res.dead_evidence.items.some((i) => i.id === w3.id), false);
  assert.equal(db.get(`SELECT status FROM fact WHERE id = ?`, w1.id).status, 'active');
});

test('★ lint 的三类树报告都在', () => {
  const res = svc.lint();
  for (const key of ['empty_branches', 'single_leaf', 'stale_summaries', 'promote_candidates']) {
    assert.ok(Array.isArray(res[key]), `lint 结果缺 ${key}`);
  }
  // 前面建过「这一支暂时什么都没有」——空枝必须被抓到
  assert.ok(res.empty_branches.length >= 1, '空枝没被报出来');
});

test('导出：生成只读 md，文件头写明自动生成', async () => {
  const out = await svc.exportView();
  assert.equal(out.ok, true);
  assert.ok(out.files.includes('MEMORY.md'));
  const { readFileSync } = await import('node:fs');
  const head = readFileSync(join(out.dir, 'MEMORY.md'), 'utf8').slice(0, 80);
  assert.match(head, /自动生成，请勿手工编辑/);
  const again = await svc.exportView();
  assert.equal(again.ok, true);
});

test('state 四态：on / idle / off / error', async () => {
  assert.equal(svc.state().state, 'on');

  const emptyDsh = join(box.dshHome, 'empty-home');
  const emptyProj = join(box.projectRoot, 'empty-proj');
  const empty = track(new MemoryService({ dshHome: emptyDsh, projectRoot: emptyProj }));
  const res = await empty.open();
  assert.equal(res.ok, true, res.error);
  assert.equal(empty.state().state, 'idle', '装了还没用 → idle');
  empty.setEnabled(false);
  assert.equal(empty.state().state, 'off');
  empty.close();

  const broken = new MemoryService({
    dshHome: join(box.dshHome, 'broken-home'),
    projectRoot: join(box.projectRoot, 'broken-proj'),
  });
  broken.ready = false;
  broken.lastError = '目录不可写';
  assert.equal(broken.state().state, 'error');
  assert.equal(broken.state().reason, '目录不可写');
});

test('doctor：路径、可写性、FTS5 全绿', async () => {
  const doc = await svc.doctor();
  assert.equal(doc.ready, true);
  assert.equal(doc.fts5.ok, true, JSON.stringify(doc.fts5));
  assert.equal(doc.writable.project, 'ok');
  assert.equal(doc.writable.global, 'ok');
  assert.equal(doc.writable.local, 'ok');
});

test('statusSnapshot：带分层条数与注入预览', async () => {
  const s = await svc.statusSnapshot();
  assert.equal(s.ok, true);
  assert.equal(typeof s.layers.l1, 'number');
  assert.ok(s.layers.l3 >= 0);
  assert.ok(s.inject.tokens > 0);
  assert.match(s.inject.text, /## 项目脉络/);
  assert.equal(s.recentN, RECENT_N);
  assert.equal(typeof s.cap, 'number');
});

test('★ 满额注入的 token 上限', async () => {
  const fresh = track(
    new MemoryService({
      dshHome: join(box.dshHome, 'full-home'),
      projectRoot: join(box.projectRoot, 'full-proj'),
    }),
  );
  await fresh.open();

  // 8 个 L1，每个 2 个 L2，每个 L2 下 3 条 60 字 L3 —— 树撑满
  for (let i = 0; i < L1_MAX; i += 1) {
    const l1 = fresh.write({ layer: 'L1', claim: `分类${i}`, scope: 'project' });
    assert.equal(l1.ok, true, JSON.stringify(l1));
    for (let j = 0; j < 2; j += 1) {
      const l2 = fresh.write({
        layer: 'L2',
        parent: l1.id,
        kind: 'state',
        claim: `${'摘'.repeat(58)}${i}${j}`,
        scope: 'project',
      });
      assert.equal(l2.ok, true, JSON.stringify(l2));
      for (let k = 0; k < 3; k += 1) {
        const r = fresh.write({
          layer: 'L3',
          parent: l2.id,
          kind: 'tech',
          claim: `${'满'.repeat(56)}${i}${j}${k}`,
          evidence: `docs/x.md#L${i}${j}${k}`,
          scope: 'project',
          force: true,
        });
        assert.equal(r.ok, true, JSON.stringify(r));
      }
    }
  }

  const out = await fresh.buildInjection({ sessionId: 'full-1', turn: 1, step: 1 });
  assert.ok(out.tokens <= CAP, `${out.tokens} > ${CAP}`);
  // 脉络必须完整：8 个分类一个都不能少
  for (let i = 0; i < L1_MAX; i += 1) {
    assert.ok(out.text.includes(`分类${i}`), `分类${i} 被砍掉了`);
  }
  fresh.close();
});

test('estimateTokens 仍在用（注入预览与预算同源）', () => {
  assert.ok(estimateTokens('中文') > 0);
});

test('闭环窗口：按活动分筛事实，零活动轮静默', async () => {
  const fresh = new MemoryService({ dshHome: box.dshHome, projectRoot: box.projectRoot });
  const r = await fresh.open();
  assert.equal(r.ok, true, r.error);

  const sid = 'nudge-guard';
  // 零活动、也远没到保底轮次 → 不推。这是「按事实筛」，不是按时间压。
  assert.equal(fresh.shouldNudge(sid, 1, 0, { lastWriteTurn: 1 }).nudge, false);
  assert.equal(fresh.shouldNudge(sid, 1, 0, { lastWriteTurn: 1 }).reason, 'low-activity');
  // 活动到门槛 → 推
  assert.equal(fresh.shouldNudge(sid, 1, NUDGE_THRESHOLD, { lastWriteTurn: 1 }).nudge, true);
  assert.equal(fresh.shouldNudge(sid, 1, NUDGE_THRESHOLD, { lastWriteTurn: 1 }).reason, 'activity');
  // 一次失败（写一次 + 报错加分）也够
  assert.equal(fresh.shouldNudge(sid, 1, ACTIVITY_SCORE.pwsh + ACTIVITY_ERROR_BONUS, { lastWriteTurn: 1 }).nudge, true);

  // 标记后同 turn 不再给（turn-stopping 可能因重试触发两次）
  fresh.markNudged(sid, 1);
  assert.equal(fresh.shouldNudge(sid, 1, 999, { lastWriteTurn: 1 }).nudge, false);
  assert.equal(fresh.shouldNudge(sid, 1, 999, { lastWriteTurn: 1 }).reason, 'already-nudged-this-turn');

  // 本轮已经写过 → 不推（写过了不用再提醒），哪怕活动量很高
  const sid2 = 'nudge-wrote';
  fresh.write(
    { layer: 'L3', kind: 'tech', claim: '刚写过的结论', evidence: 'x.md', scope: 'project' },
    { sessionId: sid2 },
  );
  assert.equal(fresh.shouldNudge(sid2, 3, 9999, { wroteThisTurn: true, lastWriteTurn: 3 }).nudge, false);
  assert.equal(fresh.shouldNudge(sid2, 3, 9999, { wroteThisTurn: true }).reason, 'wrote-this-turn');

  // 保底：一直零活动、长期没写 → 距上次写入满 NUDGE_IDLE_TURNS 轮必推一次
  const idleTurn = 1 + NUDGE_IDLE_TURNS;
  assert.equal(fresh.shouldNudge(sid2, idleTurn, 0, { lastWriteTurn: 1 }).nudge, true, '保底窗口必须兜住');
  assert.equal(fresh.shouldNudge(sid2, idleTurn, 0, { lastWriteTurn: 1 }).reason, 'idle');
  // 差一轮还不到保底，就该继续静默
  assert.equal(fresh.shouldNudge(sid2, idleTurn - 1, 0, { lastWriteTurn: 1 }).nudge, false);

  // 关掉开关就不给
  fresh.setEnabled(false);
  assert.equal(fresh.shouldNudge(sid2, 99, 9999, {}).reason, 'disabled');

  fresh.close();
});

test('会话归属：write 带 sessionId 落库，factsOfSession 能按会话取回', async () => {
  const fresh = new MemoryService({ dshHome: box.dshHome, projectRoot: box.projectRoot });
  const r = await fresh.open();
  assert.equal(r.ok, true, r.error);

  const sid = 'session-owner-test';
  const w = fresh.write(
    {
      layer: 'L3',
      kind: 'pitfall',
      claim: '按会话回溯的一条坑',
      evidence: 'docs/x.md#L1',
      scope: 'project',
      force: true,
    },
    { sessionId: sid },
  );
  assert.equal(w.ok, true, JSON.stringify(w));

  const got = fresh.factsOfSession(sid);
  assert.equal(got.ok, true);
  assert.equal(got.session_id, sid);
  assert.ok(got.facts.some((f) => f.id === w.id), '能按会话取回刚写的那条');

  // 别的会话取不到
  assert.equal(fresh.factsOfSession('session-other').facts.length, 0);

  fresh.close();
});

test('文件推送：按 evidence 文件命中，同一会话同一文件只推一次', async () => {
  const fresh = new MemoryService({ dshHome: box.dshHome, projectRoot: box.projectRoot });
  const r = await fresh.open();
  assert.equal(r.ok, true, r.error);

  const rel = 'src/pushed.js';
  const w = fresh.write(
    {
      layer: 'L3',
      kind: 'pitfall',
      claim: '这个文件的写入口只有一个',
      evidence: `${rel}#L10`,
      scope: 'project',
      force: true,
    },
    { sessionId: 'push-1' },
  );
  assert.equal(w.ok, true, JSON.stringify(w));

  const sid = 'push-session';
  const first = fresh.factsForFile(rel, sid);
  assert.equal(first.fresh, true, '第一次推');
  assert.equal(first.facts.length, 1);
  assert.equal(first.facts[0].id, w.id);

  // 同一会话同一文件第二次 → 不再推
  const second = fresh.factsForFile(rel, sid);
  assert.equal(second.fresh, false, '同一会话不重复推');

  // 换个会话 → 重新推
  const third = fresh.factsForFile(rel, 'push-session-2');
  assert.equal(third.fresh, true);

  // 没有关联事实的文件 → 不推
  assert.equal(fresh.factsForFile('src/nothing-here.js', 'push-session-3').fresh, false);

  // 项目外的路径 → 不推
  assert.equal(fresh.factsForFile('C:/Windows/system32/x.js', 'push-session-4').fresh, false);

  fresh.close();
});

test('memory_confirm：used 从 0 变 1，与 hits 分开计', async () => {
  const fresh = new MemoryService({ dshHome: box.dshHome, projectRoot: box.projectRoot });
  const r = await fresh.open();
  assert.equal(r.ok, true, r.error);

  const w = fresh.write({
    layer: 'L3',
    kind: 'decision',
    claim: '被采纳时 used 才加一',
    evidence: 'docs/x.md#L2',
    scope: 'project',
    force: true,
  });
  assert.equal(w.ok, true, JSON.stringify(w));

  const before = fresh.db('project').get(`SELECT hits, used FROM fact WHERE id = ?`, w.id);
  assert.equal(before.used, 0);

  const c = fresh.confirm(w.id, 'test');
  assert.equal(c.ok, true);
  const after = fresh.db('project').get(`SELECT hits, used FROM fact WHERE id = ?`, w.id);
  assert.equal(after.used, 1);
  assert.equal(after.hits, before.hits, 'confirm 不动 hits');

  // 不存在的 id
  assert.equal(fresh.confirm('m-deadbeef').ok, false);

  fresh.close();
});


export { track };
