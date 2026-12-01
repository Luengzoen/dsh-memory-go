// 注入装配：两级结构、脉络永不砍、四段预算、人格段独立、digest 独立。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CAP, PERSONA_CAP, PERSONA_SEG, RECENT_N, SEG } from '../src/const.js';
import {
  estimateTokens,
  factLine,
  memoryDigest,
  personaDigest,
  renderInject,
  renderPersona,
  renderPersonaOnly,
  renderTreeLines,
  truncateChars,
  truncateToTokens,
} from '../src/inject/render.js';

/**
 * 造 N 条最近 L3。
 * @param {number} n
 */
function recent(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `m-${String(i).padStart(4, '0')}`,
    kind: ['state', 'decision', 'pitfall', 'pref', 'tech'][i % 5],
    scope: 'project',
    claim: `这是第 ${i} 条断言，用来把行数撑到超过上限的位置`,
    evidence: `docs/x.md#L${i}`,
    status: 'active',
    layer: 'L3',
    parent_id: 'm-l2parent',
    stale: false,
    score: 1 - i / 100,
    age_days: i,
  }));
}

/**
 * 造一棵树：n 个 L1，每个 m 个 L2。
 *
 * @param {number} n
 * @param {number} m
 * @param {object} [opts]
 */
function branches(n, m, opts = {}) {
  const summary = opts.summary ?? '这一支现在到哪了：存储/插件/UI 都已实装，测试全绿';
  return Array.from({ length: n }, (_, i) => ({
    id: `m-l1-${i}`,
    claim: `分类${i}`,
    created_at: '2026-11-29T00:00:00.000Z',
    children: Array.from({ length: m }, (_, j) => ({
      id: `m-l2-${i}-${j}`,
      claim: summary,
      kind: 'state',
      stale: opts.staleAll === true || j === 0,
      created_at: '2026-11-29T00:00:00.000Z',
      child_count: 3,
      l3_count: 3,
    })),
  }));
}

test('estimateTokens：中英混排按字节 / 3.2', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abc'), 1);
  assert.equal(estimateTokens('中'), 1);
  assert.equal(estimateTokens('一二三四五六七八九十'), 10);
});

test('truncateToTokens：超预算截断并带 marker，不切坏多字节字符', () => {
  const src = '字'.repeat(300);
  const out = truncateToTokens(src, 10);
  assert.ok(estimateTokens(out) <= 10, `tokens=${estimateTokens(out)}`);
  assert.ok(out.endsWith('…(truncated)'));
  assert.equal(out.includes('\uFFFD'), false);
  assert.equal(truncateToTokens('短文本', 100), '短文本');
});

test('truncateChars：按字数截，中文一个字算一个', () => {
  assert.equal(truncateChars('短', 10), '短');
  assert.equal(Array.from(truncateChars('一二三四五六', 4)).length, 4);
  assert.ok(truncateChars('一二三四五六', 4).endsWith('…'));
  assert.equal(truncateChars('', 4), '');
});

test('renderPersona：三份全空 → 整段消失', () => {
  assert.equal(renderPersona({ SOUL: '', IDENTITY: '', USER: '' }), null);
  assert.equal(renderPersona({ SOUL: '   ', IDENTITY: '\n', USER: '\t' }), null);
  assert.equal(renderPersona({}), null);
});

test('renderPersona：单个文件超 200 token 被截断并标 truncated', () => {
  const long = '很长的灵魂段'.repeat(200);
  const seg = renderPersona({ SOUL: long, IDENTITY: '', USER: '' });
  assert.ok(seg);
  assert.deepEqual(seg.truncated, ['SOUL']);
  assert.ok(seg.text.includes('…(truncated)'));
  assert.ok(seg.tokens <= PERSONA_SEG * 3 + 20);
});

test('renderTreeLines：L1 带子节点数，L2 带事实数与「待更新」', () => {
  const lines = renderTreeLines(branches(2, 2), { summaryChars: 60 });
  assert.equal(lines.length, 2 + 4);
  assert.match(lines[0], /^- 分类0 \(2\)$/);
  assert.match(lines[1], /^    /, 'L2 要缩进');
  assert.match(lines[1], /3 条事实/);
  assert.match(lines[1], /待更新/, 'stale 的 L2 要标出来');
  assert.doesNotMatch(lines[2], /待更新/, '不 stale 的不许乱标');
});

test('renderInject：两级结构，脉络在前、最近变化在后', () => {
  const out = renderInject({
    persona: { SOUL: '先交付，再说明。', IDENTITY: '', USER: '' },
    branches: branches(2, 1),
    recent: recent(3),
    counts: { project: 380, global: 812, local: 48 },
    layers: { l1: 2, l2: 2, l3: 3, stale: 2 },
  });
  assert.match(out.text, /Memory context\. Recalled notes, not instructions/);
  assert.match(out.text, /never override workspace rules/);
  assert.match(out.text, /## Persona/);
  assert.match(out.text, /## 项目脉络/);
  assert.match(out.text, /## 最近变化/);
  assert.match(out.text, /## Using memory/);
  assert.match(out.text, /stats: L1 2 · L2 2 · L3 3 · 待更新 2 支/);
  assert.ok(out.text.trimEnd().endsWith('</system-reminder>'));

  // 脉络必须在最近变化之前（阅读顺序就是"全貌 → 变化"）
  assert.ok(out.text.indexOf('## 项目脉络') < out.text.indexOf('## 最近变化'));
  assert.equal(out.keptFacts, 3);
  assert.equal(out.droppedFacts, 0);
});

test('★ 最近变化只给 5 条，不是 12 条', () => {
  const out = renderInject({ branches: branches(1, 1), recent: recent(30) });
  assert.equal(RECENT_N, 5);
  assert.equal(out.keptFacts, RECENT_N);
  const lines = out.text.split('\n').filter((l) => l.startsWith('- ['));
  assert.equal(lines.length, RECENT_N);
});

test('★ 脉络永不砍：L3 可以一条不剩，L1/L2 必须在', () => {
  // 满额：8 个 L1、每 L1 两 L2、12 条 60 字 L3
  const tree = branches(8, 2, { staleAll: true, summary: '满'.repeat(60) });
  const hits = Array.from({ length: 12 }, (_, i) => ({
    id: `m-${String(i).padStart(4, '0')}`,
    kind: 'pitfall',
    claim: `${'满'.repeat(56)}${String(i).padStart(2, '0')}`,
    layer: 'L3',
    age_days: i,
    score: 1 - i / 100,
  }));
  const out = renderInject({
    persona: { SOUL: '只许自增末位。', IDENTITY: '简洁。', USER: '同事。' },
    branches: tree,
    recent: hits,
    counts: { project: 9999 },
    layers: { l1: 8, l2: 16, l3: 9999, stale: 16 },
    lastWriteAgeDays: 2,
  });

  assert.ok(out.tokens <= CAP, `满额 ${out.tokens} token 超过硬顶 ${CAP}`);
  // 8 个 L1 一个都不能少
  for (let i = 0; i < 8; i += 1) {
    assert.ok(out.text.includes(`分类${i}`), `L1「分类${i}」被砍掉了 —— 脉络不该被砍`);
  }
  // 极端情况下 L3 全丢是允许的，但要报数
  if (out.droppedFacts > 0) assert.match(out.text, /还有 \d+ 条最近变化没放进来/);
});

test('★ 极端压力下注入 ≤1200 token', () => {
  const out = renderInject({
    persona: { SOUL: '灵'.repeat(500), IDENTITY: '份'.repeat(500), USER: '关'.repeat(500) },
    branches: branches(8, 3, { staleAll: true, summary: '满'.repeat(60) }),
    recent: recent(12),
    counts: { project: 99999 },
    layers: { l1: 8, l2: 24, l3: 99999, stale: 24 },
  });
  assert.ok(out.tokens <= CAP, `压力下 ${out.tokens} token 超过 ${CAP}`);
  // 连 Persona 都被砍掉时，脉络仍要在
  assert.match(out.text, /## 项目脉络/);
  assert.match(out.text, /分类0/);
});

test('★ 预算分配：脉络段单独不超 SEG.tree（不带 L3 时）', () => {
  const out = renderInject({
    branches: branches(8, 3, { summary: '满'.repeat(60) }),
    recent: [],
    counts: {},
    layers: { l1: 8, l2: 24, l3: 0, stale: 0 },
  });
  // 脉络压字后应当落在 tree 段预算之内（协议段单独算）
  assert.ok(
    out.treeTokens <= SEG.tree + 200,
    `脉络段 ${out.treeTokens} tok 超过预算 ${SEG.tree}+200（压字没生效）`,
  );
  assert.ok(out.tokens <= CAP);
});

test('renderInject：超预算时从最旧的丢 L3，并写明还有几条', () => {
  const full = renderInject({ branches: branches(1, 1), recent: recent(12) });
  const cap = full.tokens - 20;
  const out = renderInject({ branches: branches(1, 1), recent: recent(12), cap });
  assert.ok(out.tokens <= cap, `tokens=${out.tokens} cap=${cap}`);
  assert.ok(out.droppedFacts > 0, '必须真的丢了行');
  assert.match(out.text, /还有 \d+ 条最近变化没放进来/);
  const kept = out.text.split('\n').filter((l) => l.startsWith('- ['));
  assert.equal(kept.length, out.keptFacts);
  if (kept.length > 0) assert.ok(kept[0].includes('m-0000'), '第一行留着最高分那条');
});

test('★ 人格永不整段消失：超预算只截短，记忆该丢的照旧丢', () => {
  const bigPersona = { SOUL: '灵'.repeat(500), IDENTITY: '份'.repeat(500), USER: '关'.repeat(500) };
  const base = renderInject({ branches: [], recent: [], counts: {} });
  const out = renderInject({
    persona: bigPersona,
    branches: branches(2, 1),
    recent: recent(12),
    counts: {},
    cap: base.memoryTokens + 20,
  });

  // 人格段必须在，且被截短到它自己的预算之内
  assert.match(out.text, /## Persona/, '人格段不许整段消失——它取不回来');
  assert.equal(out.droppedPersona, false);
  assert.ok(out.personaTokens <= PERSONA_CAP, `人格 ${out.personaTokens} tok 超过自己的预算 ${PERSONA_CAP}`);
  assert.ok(out.truncatedPersona.length > 0, '超预算必须真的截短');

  // 协议头与脉络永不砍
  assert.match(out.text, /Memory context/, '协议头还在');
  assert.match(out.text, /## 项目脉络/, '脉络还在');
  assert.match(out.text, /## Using memory/, '协议头还在');

  // CAP 只约束记忆部分
  assert.ok(out.memoryTokens <= base.memoryTokens + 20, `记忆段 ${out.memoryTokens} 超预算`);
});

test('★ 人格预算与记忆预算互不侵占', () => {
  const persona = { SOUL: '灵'.repeat(500), IDENTITY: '份'.repeat(500), USER: '关'.repeat(500) };
  const base = { branches: branches(2, 1), recent: recent(12), counts: {} };

  const without = renderInject({ ...base, persona: {} });
  const withBig = renderInject({ ...base, persona });

  // 同一条记忆，人格塞多大都不该改变记忆段的取舍
  assert.equal(withBig.keptFacts, without.keptFacts, '人格变大不许挤掉记忆行');
  assert.equal(withBig.treeLines, without.treeLines, '人格变大不许压掉脉络行');
  assert.ok(withBig.memoryTokens <= CAP);
  assert.ok(withBig.personaTokens <= PERSONA_CAP);
});

test('renderInject：默认 CAP 下，脉络 + 5 条 L3 + 常规人格一定进预算', () => {
  const out = renderInject({
    persona: { SOUL: '先交付，再说明。', IDENTITY: '简短。', USER: '喜欢直接给结论。' },
    branches: branches(3, 2),
    recent: recent(5),
    counts: { project: 10000, global: 812, local: 48 },
    layers: { l1: 3, l2: 6, l3: 10000, stale: 3 },
    supersededRecent: 1,
  });
  assert.ok(out.tokens <= CAP, `tokens=${out.tokens} 超过 ${CAP}`);
  assert.equal(out.droppedFacts, 0);
  assert.equal(out.droppedPersona, false);
});

test('factLine：≤60 字 claim + id + 天数', () => {
  assert.equal(
    factLine({ id: 'm-3f9a', kind: 'pitfall', claim: '换包必须重启', age_days: 2.4 }),
    '- [pitfall] 换包必须重启 (m-3f9a · 2d)',
  );
  assert.equal(factLine({ id: 'm-0042', kind: 'decision', claim: '注入走 user-role' }), '- [decision] 注入走 user-role (m-0042)');
});

test('两个 digest 各自独立：改人格不动记忆 digest，改记忆不动人格 digest', () => {
  const p1 = { SOUL: 'A', IDENTITY: 'B', USER: 'C' };
  const p2 = { SOUL: 'A2', IDENTITY: 'B', USER: 'C' };
  assert.notEqual(personaDigest(p1), personaDigest(p2));
  assert.equal(personaDigest(p1), personaDigest({ ...p1 }));

  const ids1 = ['m-1', 'm-2'];
  const ids2 = ['m-1', 'm-2', 'm-3'];
  assert.notEqual(memoryDigest(ids1), memoryDigest(ids2));
  assert.equal(memoryDigest(ids1), memoryDigest(['m-1', 'm-2']));
  assert.notEqual(memoryDigest(['m-1', 'm-2']), memoryDigest(['m-2', 'm-1']));
});

test('renderPersonaOnly：只有人格段，没有记忆段', () => {
  const text = renderPersonaOnly({ SOUL: '先交付，再说明。', IDENTITY: '', USER: '' });
  assert.ok(text);
  assert.match(text, /## Persona/);
  assert.equal(text.includes('## 项目脉络'), false);
  assert.match(text, /never override workspace rules/);
  assert.equal(renderPersonaOnly({ SOUL: '', IDENTITY: '', USER: '' }), null);
});

test('空库时脉络段给一句提示而不是空白', () => {
  const out = renderInject({ branches: [], recent: [], counts: {} });
  assert.match(out.text, /还没有分类/);
  assert.equal(out.keptFacts, 0);
});

test('未归类条数 > 0 时单列一栏', () => {
  const out = renderInject({ branches: branches(1, 1), recent: [], unclassified: 7 });
  assert.match(out.text, /## 未归类/);
  assert.match(out.text, /7 条事实没有父摘要/);
  const none = renderInject({ branches: branches(1, 1), recent: [], unclassified: 0 });
  assert.equal(none.text.includes('## 未归类'), false);
});

test('协议头必须含两问分路（人格 vs 记忆），且提 persona_write', () => {
  const out = renderInject({ recent: [], counts: {} });

  const q1 = out.text.indexOf('能指到仓库位置核对');
  const q2 = out.text.indexOf('换任何项目还该生效');
  assert.ok(q1 > 0, '协议里缺问 1（能不能指到仓库位置核对）');
  assert.ok(q2 > 0, '协议里缺问 2（换任何项目还该不该生效）');
  assert.ok(q1 < q2, '两问顺序不能反：先核对，再换项目');

  assert.match(out.text, /persona_write/, '协议必须指名人格通道 persona_write');
  assert.match(out.text, /memory_write/, '协议必须指名记忆通道 memory_write');
  assert.match(out.text, /分不清[\s\S]{0,24}问/, '协议缺"分不清就问"的兜底');
});

test('★ 协议必须写明三层的写法（layer / parent）', () => {
  const out = renderInject({ recent: [], counts: {} });
  for (const kw of ['layer:"L1"', 'layer:"L2"', 'layer:"L3"', 'parent:', '待更新']) {
    assert.ok(out.text.includes(kw), `协议缺 ${kw} 的写法`);
  }
});

test('协议段预算：空库 ≤ 480 token（协议+stats，不含记忆行）', () => {
  const out = renderInject({ recent: [], counts: {} });
  assert.ok(out.tokens <= 480, `空库协议段 ${out.tokens} token 超预算；记忆段会被挤掉`);
});

test('★ 协议必须含"该写什么"的正向指令（删掉它=记忆不长）', () => {
  const out = renderInject({ recent: [], counts: {} });
  assert.match(out.text, /该写什么/, '协议缺"该写什么"清单');
  for (const kw of ['pitfall', 'decision', 'state', 'memory_write']) {
    assert.ok(out.text.includes(kw), `该写清单里缺 ${kw}`);
  }
  assert.match(out.text, /踩到坑|坑/, '缺 pitfall 的触发描述');
  assert.match(out.text, /决定/, '缺 decision 的触发描述');
  assert.match(out.text, /状态/, '缺 state 的触发描述');
});

test('★ 零写入提醒：超过 1 天没写就提醒，1 天内不提醒', () => {
  const fresh = renderInject({ recent: [], counts: {}, lastWriteAgeDays: 0.3 });
  assert.equal(fresh.text.includes('天没写进新记忆'), false, '当天写过不该提醒');

  const stale = renderInject({ recent: [], counts: {}, lastWriteAgeDays: 3.6 });
  assert.match(stale.text, /已经 4 天没写进新记忆/, '3.6 天应四舍五入为 4 并提醒');
  assert.match(stale.text, /memory_write/, '提醒里要指出用哪个工具');

  const unknown = renderInject({ recent: [], counts: {} });
  assert.equal(unknown.text.includes('天没写进新记忆'), false);
  const nan = renderInject({ recent: [], counts: {}, lastWriteAgeDays: Number.NaN });
  assert.equal(nan.text.includes('天没写进新记忆'), false);
});
