// 人格 / 记忆 的分路尺子。
//
// 这是防复发的真闸：不是"提示词写得对"，而是"错的东西进不去"。
// 尺子只有两问，按顺序问，和注入协议、persona_write 工具描述里的完全同一套：
//
//   问 1：这条断言被质疑时，我能指到一个仓库位置核对吗？  能 → 库
//   问 2：换一个完全不同的项目，它还该生效吗？            该 → 人格；不该 → 库
//   分不清 → 先问使用者（默认进库：写错库可 supersede，写错人格影响此后所有会话）

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox } from './_sandbox.js';
import { MemoryService } from '../src/memory.js';
import { ensurePersonaFiles, listPersonaEntries, readPersona, writePersonaEntry } from '../src/persona/files.js';
import { PERSONA_FILE_MAX } from '../src/const.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;
/** @type {MemoryService} */
let svc;

before(async () => {
  box = makeSandbox('routing');
  svc = new MemoryService({ dshHome: box.dshHome, projectRoot: box.projectRoot });
  const r = await svc.open();
  assert.equal(r.ok, true, r.error);
});

after(() => {
  svc?.close();
  box?.cleanup();
});

/**
 * 尺子本身落成可执行的分路器。
 * 这是**测试里的参考实现**，用来固化物判据；运行时靠协议与工具描述指引模型。
 *
 * @param {{claim: string, evidence: string}} input
 * @returns {'persona'|'memory'}
 */
function route(input) {
  const evidence = String(input.evidence ?? '').trim();
  // 问 1：能指到仓库位置 → 库
  const pointsToRepo =
    /^[\w./-]+\.(md|js|mjs|json|yml|yaml|ts|tsx)(#L\d+)?$/.test(evidence) ||
    /^(src|test|plugin|docs|scripts|package)\//.test(evidence) ||
    /^(commit|git):/i.test(evidence);
  if (pointsToRepo) return 'memory';

  // 问 2：换项目仍成立 → 人格；否则库
  const evidenceOnlyFromUser = /^用户原话/.test(evidence);
  if (evidenceOnlyFromUser) {
    // 项目事实型：即使来自用户原话，也留在库里
    const projectBound =
      /(这个项目|本项目|这个仓库|这个插件|这个模块|当前版本|这一轮|本次|本仓库)/.test(input.claim);
    return projectBound ? 'memory' : 'persona';
  }
  // 分不清 → 默认进库（写错库的代价更低）
  return 'memory';
}

test('尺子：能指到仓库位置的一律进库', () => {
  const cases = [
    'plugin/lib/index.js#L109',
    'test/client.test.js#L129',
    'notes/design.md#L32',
    'package.json',
    'commit:abc1234',
  ];
  for (const evidence of cases) {
    assert.equal(route({ claim: '任意结论', evidence }), 'memory', `证据 ${evidence} 应进库`);
  }
});

test('尺子：换项目仍成立的进人格', () => {
  const cases = [
    { claim: '称呼为「同僚」', evidence: '用户原话：你可以称呼我为"同僚"' },
    { claim: '版本号只递增 PATCH 段', evidence: '用户原话：代理只允许自增PATCH部分' },
    { claim: '回复默认简体中文', evidence: '用户原话：以后都用中文' },
    { claim: '先做完再解释，别给漂亮的方案', evidence: '用户原话：先做完再解释' },
    { claim: '偏好无渐变的素色界面', evidence: '用户原话：不要渐变' },
  ];
  for (const c of cases) {
    assert.equal(route(c), 'persona', `「${c.claim}」应进人格`);
  }
});

test('尺子：绑定这个项目的事实留在库，即使来自用户原话', () => {
  const cases = [
    { claim: '这个插件目前版本是 0.0.1', evidence: '用户原话：所以这个插件目前版本是0.0.1' },
    { claim: '本项目用 pnpm', evidence: '用户原话：这个项目用 pnpm' },
    { claim: '这一轮先别重启', evidence: '用户原话：先别急着重启' },
  ];
  for (const c of cases) {
    assert.equal(route(c), 'memory', `「${c.claim}」应进库`);
  }
});

test('尺子：分不清的默认进库（写错库可以 supersede，写错人格影响此后所有会话）', () => {
  assert.equal(route({ claim: '某种模糊说法', evidence: '看到的现象' }), 'memory');
  assert.equal(route({ claim: '某种模糊说法', evidence: '' }), 'memory');
});

test('★ 真闸：人格类输入不会产生任何 fact 行', async () => {
  const fresh = new MemoryService({
    dshHome: join(box.dshHome, 'gate-home'),
    projectRoot: join(box.projectRoot, 'gate-proj'),
  });
  await fresh.open();
  const before = fresh.counts();
  const totalBefore = before.project + before.global + before.local;

  // 正确路径：进人格，不进库
  const input = { claim: '称呼为「同僚」', evidence: '用户原话：你可以称呼我为"同僚"' };
  assert.equal(route(input), 'persona');

  const wrote = await writePersonaEntry(fresh.personaDir, 'USER', {
    title: '称呼',
    rule: '称呼为「同僚」。',
    evidence: input.evidence,
  });
  assert.equal(wrote.ok, true, JSON.stringify(wrote));

  const after = fresh.counts();
  const totalAfter = after.project + after.global + after.local;
  assert.equal(totalAfter, totalBefore, '人格写入不该在 fact 表里留下任何行');

  // 人格文件里确实有这条
  const entries = await listPersonaEntries(fresh.personaDir, 'USER');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, '称呼');
  assert.match(entries[0].evidence, /用户原话/);

  fresh.close();
});

test('persona_write：四道形状闸都拒，且不写坏文件', async () => {
  const dir = mkdtempSync(join(box.projectRoot, 'shape-'));
  await ensurePersonaFiles(dir);
  const before = (await readPersona(dir)).SOUL;

  const bad = [
    [{ title: '', rule: 'x', evidence: 'y' }, 'E_PERSONA_SHAPE'],
    [{ title: '好标题', rule: '', evidence: 'y' }, 'E_PERSONA_SHAPE'],
    [{ title: '好标题', rule: 'x', evidence: '' }, 'E_PERSONA_NO_EVIDENCE'],
    [{ title: '好标题', rule: 'x'.repeat(201), evidence: 'y' }, 'E_PERSONA_SHAPE'],
    [{ title: '好标题', rule: 'a\nb\nc\nd', evidence: 'y' }, 'E_PERSONA_SHAPE'],
    [{ title: '好标题', rule: 'x' }, 'E_PERSONA_NO_EVIDENCE'],
  ];
  for (const [input, code] of bad) {
    const r = await writePersonaEntry(dir, 'SOUL', input);
    assert.equal(r.ok, false, JSON.stringify(input).slice(0, 60));
    assert.equal(r.code, code, JSON.stringify(r));
    assert.ok(r.hint, '拒绝必须带 hint');
  }
  // 全部被拒后文件没变
  assert.equal((await readPersona(dir)).SOUL, before);

  // 非法 key
  const badKey = await writePersonaEntry(dir, 'NOPE', { title: 't', rule: 'r', evidence: 'e' });
  assert.equal(badKey.ok, false);
  assert.equal(badKey.code, 'E_PERSONA_KEY');
});

test('persona_write：同 evidence 再写是修订，不新增段落', async () => {
  const dir = mkdtempSync(join(box.projectRoot, 'revise-'));
  await ensurePersonaFiles(dir);
  const ev = '用户原话：代理只允许自增PATCH部分';

  const a = await writePersonaEntry(dir, 'SOUL', { title: '版本纪律', rule: '只许自增 PATCH。', evidence: ev });
  assert.equal(a.action, 'added');
  const b = await writePersonaEntry(dir, 'SOUL', { title: '版本纪律', rule: '版本号只递增 PATCH 段。', evidence: ev });
  assert.equal(b.action, 'revised');

  const entries = await listPersonaEntries(dir, 'SOUL');
  assert.equal(entries.length, 1, '同一个 evidence 只该有一条');
  assert.match(entries[0].body, /只递增 PATCH 段/, '正文应被替换成新的');

  // 换一个 evidence 才是新增
  const c = await writePersonaEntry(dir, 'SOUL', { title: '交付标准', rule: '宁可交能跑的小东西。', evidence: '用户原话：不做漂亮方案' });
  assert.equal(c.action, 'added');
  assert.equal((await listPersonaEntries(dir, 'SOUL')).length, 2);
});

test('persona_write：人在设置页手写的自由段落不被写坏', async () => {
  const dir = mkdtempSync(join(box.projectRoot, 'raw-'));
  await ensurePersonaFiles(dir);
  const handmade = '先做完，再解释。\n不确定就查文档，不猜。';
  await (await import('../src/persona/files.js')).writePersona(dir, 'SOUL', handmade);

  const r = await writePersonaEntry(dir, 'SOUL', {
    title: '版本纪律',
    rule: '只许自增 PATCH。',
    evidence: '用户原话：只许自增PATCH',
  });
  assert.equal(r.ok, true);

  const text = (await readPersona(dir)).SOUL;
  assert.ok(text.includes(handmade), '原来的手写内容必须原样保留');
  assert.match(text, /## 版本纪律/);
});

test('persona_write：超过 8 KiB 直接拒，并提示该进库', async () => {
  const dir = mkdtempSync(join(box.projectRoot, 'big-'));
  await ensurePersonaFiles(dir);
  // 塞到刚好在 8192 字节以内、但再加一条就顶出去
  // 「很长的内容」6 字 × 3 字节 = 18 字节；2726 字 → 8178 字节，再加一条必顶过 8192
  const filler = '很长的内容'.repeat(600).slice(0, 2726);
  await (await import('../src/persona/files.js')).writePersona(dir, 'USER', filler);
  const sizeBefore = Buffer.byteLength((await readPersona(dir)).USER, 'utf8');
  assert.ok(sizeBefore > PERSONA_FILE_MAX - 200, `前置条件：应已接近上限，实际 ${sizeBefore}`);
  assert.ok(sizeBefore <= PERSONA_FILE_MAX, `前置条件：写进去的内容本身不能超限，实际 ${sizeBefore}`);

  const r = await writePersonaEntry(dir, 'USER', {
    title: '再来一条',
    rule: '这条会把文件顶过 8 KiB。',
    evidence: '测试',
  });
  assert.equal(r.ok, false, `实际 ${sizeBefore} 字节 + 新增，应超上限`);
  assert.equal(r.code, 'E_PERSONA_TOO_LARGE');
  assert.match(r.hint, /memory_write/, 'hint 要指出该进库');
});

test('三份文件各装什么：把这次的三条按尺子分派到正确位置', async () => {
  const dir = mkdtempSync(join(box.projectRoot, 'split-'));
  await ensurePersonaFiles(dir);

  // 一段原话拆成三条，各自归宿不同
  const fromUtterance = [
    { claim: '版本只许自增 PATCH', evidence: '用户原话：代理只允许自增PATCH部分', key: 'SOUL', title: '版本纪律', rule: '版本号只递增 PATCH 段。' },
    { claim: '称呼为「同僚」', evidence: '用户原话：你可以称呼我为"同僚"', key: 'USER', title: '称呼', rule: '称呼为「同僚」。' },
    { claim: '这个插件目前版本是 0.0.1', evidence: '用户原话：所以这个插件目前版本是0.0.1', key: null, title: null, rule: null },
  ];

  for (const item of fromUtterance) {
    const target = route(item);
    if (target === 'persona') {
      const r = await writePersonaEntry(dir, item.key, { title: item.title, rule: item.rule, evidence: item.evidence });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
  }

  const soul = await listPersonaEntries(dir, 'SOUL');
  const user = await listPersonaEntries(dir, 'USER');
  const ident = await listPersonaEntries(dir, 'IDENTITY');

  assert.equal(soul.length, 1, 'SOUL 只该有版本纪律一条');
  assert.equal(soul[0].title, '版本纪律');
  assert.equal(user.length, 1, 'USER 只该有称呼一条');
  assert.equal(user[0].title, '称呼');
  assert.equal(ident.length, 0, 'IDENTITY 这次没有内容');

  // 项目事实那条不该出现在任何人格文件里
  const all = JSON.stringify([soul, user, ident]);
  assert.equal(all.includes('0.0.1'), false, '项目版本号是事实，不许进人格');
});
