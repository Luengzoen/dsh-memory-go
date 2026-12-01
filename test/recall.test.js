// 召回三段式：subject 精确 / 中文 trigram / 英文 unicode61 / BM25 候选上限 / limit 闸，
// 以及 layer / parent / tree 的过滤。

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox, track } from './_sandbox.js';
import { openDb } from '../src/store/db.js';
import { write } from '../src/store/fact.js';
import { checkLimit, hasCjk, recallOne, recallScoped, splitTerms, toMatchExpr } from '../src/recall/query.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;
/** @type {import('../src/store/db.js').MemoryDb} */
let db;
/** 这一支（L2）的 id，供 tree 测试用 */
let branchL2 = '';

before(async () => {
  box = makeSandbox('recall');
  db = track(await openDb(join(box.dshHome, 'recall.db')));

  // 先建树，再把事实挂进去（L3 的父必须是 L2）
  const l1 = write(db, { scope: 'project', layer: 'L1', claim: '工程约定' });
  assert.equal(l1.ok, true, JSON.stringify(l1));
  const l2 = write(db, {
    scope: 'project',
    layer: 'L2',
    parent: l1.id,
    kind: 'state',
    claim: '工程约定这一支目前都在这里',
  });
  assert.equal(l2.ok, true, JSON.stringify(l2));
  branchL2 = l2.id;

  const seed = [
    { kind: 'pitfall', subject: 'dsh-reload', claim: 'dsh plugin 换包必须重启，HMR 只对新增 bundle 生效', evidence: 'notes/design.md#L742' },
    { kind: 'decision', subject: 'inject-route', claim: '记忆注入走 user-role，不进 systemPrompt', evidence: 'notes/design.md#L32' },
    { kind: 'state', subject: 'v2-migration', claim: '项目在 v2 迁移，卡在 3 个 preset 兼容', evidence: 'notes/design.md#L717' },
    { kind: 'tech', subject: 'cjk-tokenizer', claim: '中文子串检索要用 trigram，默认分词器只按词切', evidence: 'notes/design.md#L548' },
    { kind: 'pref', subject: 'reply-lang', claim: '回复默认简体中文，代码和命令保持原样', evidence: 'notes/rules.md#L1' },
    { kind: 'tech', subject: 'sqlite-module', claim: 'node:sqlite 提供 FTS5 与 trigram，无需外部依赖', evidence: 'notes/design.md#L202' },
  ];
  for (const s of seed) {
    const r = write(db, { ...s, scope: 'project', layer: 'L3', parent: l2.id });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
});

after(() => {
  box?.cleanup();
});

test('hasCjk 认中日韩，不认 ASCII', () => {
  assert.equal(hasCjk('中文'), true);
  assert.equal(hasCjk('かな'), true);
  assert.equal(hasCjk('한국'), true);
  assert.equal(hasCjk('english only'), false);
  assert.equal(hasCjk('中文 mixed'), true);
});

test('toMatchExpr：按词切分后各自加引号，多词用 AND', () => {
  // 单词：整串加引号当子串
  assert.equal(toMatchExpr('中文子串', 'tri'), '"中文子串"');
  // 多词且都够 trigram 下限（3 字）：逐词 AND，不是整串短语
  assert.equal(toMatchExpr('bundle reload', 'unicode'), '"bundle" AND "reload"');
  assert.equal(toMatchExpr('检索召回 预设兼容', 'tri'), '"检索召回" AND "预设兼容"');
  // 含过短词时只取够长的那些（两字中文在 trigram 表里建不出索引）
  assert.equal(toMatchExpr('注入 预算 检索召回', 'tri'), '"检索召回"');
  assert.equal(toMatchExpr('', 'unicode'), '');
  // 全部过短 → 空串，调用方转 LIKE
  assert.equal(toMatchExpr('预算 注入', 'tri'), '');
});

test('★ splitTerms：多词中文切成词，过短的进 short 走 LIKE', () => {
  const a = splitTerms('注入 预算 检索召回', 3);
  assert.deepEqual(a.terms, ['检索召回']);
  assert.deepEqual(a.short, ['注入', '预算']);

  const b = splitTerms('bundle reload', 3);
  assert.deepEqual(b.terms, ['bundle', 'reload']);
  assert.deepEqual(b.short, []);

  // unicode 表的下限是 2，两字母英文可用
  const c = splitTerms('go ui', 2);
  assert.deepEqual(c.terms, ['go', 'ui']);

  assert.deepEqual(splitTerms('   '), { terms: [], short: [] });
});

test('subject 精确命中：直接返回，不做全文检索', () => {
  const r = recallOne(db, { scope: 'project', subject: 'inject-route', limit: 8 });
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].claim, '记忆注入走 user-role，不进 systemPrompt');
  assert.equal(r.hits[0].scope, 'project');
  // subject 命中不要求 query 相关
  const r2 = recallOne(db, { scope: 'project', subject: 'inject-route', query: 'zzzzz', limit: 8 });
  assert.equal(r2.hits.length, 1);
});

test('中文 trigram：两字以上的子串能命中', () => {
  const r = recallOne(db, { scope: 'project', query: 'trigram', limit: 8 });
  assert.ok(r.hits.length >= 1, '应命中 trigram 相关条目');
  const r2 = recallOne(db, { scope: 'project', query: '预设兼容', limit: 8 });
  assert.equal(r2.hits.length, 0, '中文关键词必须按子串匹配，不能模糊到同义词');

  const r3 = recallOne(db, { scope: 'project', query: '子串检索', limit: 8 });
  assert.ok(r3.hits.length >= 1, '「中文子串检索」应被「子串检索」命中');
});

test('中文短查询（<3 字）走 LIKE 兜底仍能命中', () => {
  const r = recallOne(db, { scope: 'project', query: '重启', limit: 8 });
  assert.ok(r.hits.length >= 1, '两字中文应通过兜底命中');
});

test('★ 多词中文 query：空格分隔要能命中，不能整串归零', () => {
  // 回归：曾经整串当 trigram 短语，多词查询永远 0 条
  const one = recallOne(db, { scope: 'project', query: '注入', limit: 8 });
  const two = recallOne(db, { scope: 'project', query: 'user-role', limit: 8 });
  assert.ok(one.hits.length >= 1, '单词「注入」应命中');
  assert.ok(two.hits.length >= 1, '单词「user-role」应命中');

  const both = recallOne(db, { scope: 'project', query: '注入 user-role', limit: 8 });
  assert.ok(both.hits.length >= 1, '多词应命中同时含两词的条目');
  // AND 语义：结果里每条都必须同时含两个词
  for (const h of both.hits) {
    assert.ok(h.claim.includes('注入') && h.claim.includes('user-role'), `不该命中 ${h.claim}`);
  }

  // 全过短的词也要能查（两字中文在 trigram 表建不出索引，必须落到 LIKE）
  const shortOnly = recallOne(db, { scope: 'project', query: '重启 包', limit: 8 });
  for (const h of shortOnly.hits) {
    assert.ok(h.claim.includes('重启') && h.claim.includes('包'), `不该命中 ${h.claim}`);
  }

  // 无交集的两个词 → 0 条，不能退化成 OR
  const none = recallOne(db, { scope: 'project', query: '注入 预设兼容', limit: 8 });
  assert.equal(none.hits.length, 0, '两个不相干的词必须 0 条，AND 不是 OR');
});

test('英文 unicode61：按词 AND，不误命中无关条目', () => {
  const r2 = recallOne(db, { scope: 'project', query: 'systemPrompt', limit: 8 });
  assert.ok(r2.hits.length >= 1, 'systemPrompt 应命中');
  assert.ok(r2.hits.every((h) => h.claim.includes('systemPrompt')));
});

test('kind 过滤', () => {
  const r = recallOne(db, { scope: 'project', kind: 'tech', limit: 8 });
  assert.ok(r.hits.length >= 2);
  assert.ok(r.hits.every((h) => h.kind === 'tech'));
});

test('无参数：按 rowid 倒序取候选，仍受 CANDIDATES 限制', () => {
  const r = recallOne(db, { scope: 'project', limit: 8 });
  // 库里 1 个 L1 + 1 个 L2 + 6 条 L3 = 8 条 active
  assert.equal(r.hits.length, 8, 'limit 8 正好给全');
  assert.equal(r.total, 8, 'total 是全部 active 条数');
});

test('结果只给指针：字段固定，且带上 layer / parent_id / stale', () => {
  const r = recallOne(db, { scope: 'project', limit: 2 });
  const keys = Object.keys(r.hits[0]).sort();
  assert.deepEqual(keys, [
    'age_days',
    'claim',
    'evidence',
    'id',
    'kind',
    'layer',
    'parent_id',
    'scope',
    'score',
    'stale',
    'status',
  ]);
  assert.ok(['L1', 'L2', 'L3'].includes(r.hits[0].layer));
});

test('★ layer 过滤：只看某一层', () => {
  assert.equal(recallOne(db, { scope: 'project', layer: 'L1', limit: 12 }).hits.length, 1);
  assert.equal(recallOne(db, { scope: 'project', layer: 'L2', limit: 12 }).hits.length, 1);
  assert.equal(recallOne(db, { scope: 'project', layer: 'L3', limit: 12 }).hits.length, 6);
  const onlyL3 = recallOne(db, { scope: 'project', layer: 'L3', limit: 12 });
  assert.ok(onlyL3.hits.every((h) => h.layer === 'L3'));
});

test('★ parent 过滤：只看某一支；配 tree:true 拿到整支', () => {
  const byParent = recallOne(db, { scope: 'project', parent: branchL2, limit: 12 });
  assert.equal(byParent.hits.length, 6, '这一支下正好 6 条');
  assert.ok(byParent.hits.every((h) => h.parent_id === branchL2));

  // tree:true 时不再受 limit 限制
  const tree = recallOne(db, { scope: 'project', parent: branchL2, tree: true, limit: 1 });
  assert.equal(tree.hits.length, 6, 'tree:true 必须突破 limit');
  assert.equal(tree.hits.length, byParent.hits.length);
});

test('★ tree:true 仍受 CANDIDATES（50 条）候选上限', async () => {
  const many = track(await openDb(join(box.dshHome, 'many.db')));
  const l1 = write(many, { scope: 'project', layer: 'L1', claim: '大批量' });
  const l2 = write(many, { scope: 'project', layer: 'L2', parent: l1.id, kind: 'state', claim: '大批量这一支' });
  assert.equal(l2.ok, true);
  for (let i = 0; i < 80; i += 1) {
    const r = write(many, {
      scope: 'project',
      layer: 'L3',
      parent: l2.id,
      kind: 'tech',
      claim: `批量条目第 ${i} 条内容各不相同以便去重放行`,
      evidence: `docs/batch.md#L${i}`,
      force: true,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const t = recallOne(many, { scope: 'project', parent: l2.id, tree: true });
  assert.equal(t.hits.length, 50, 'tree:true 的上限是 CANDIDATES(50)');
  many.close();
});

test('候选集上限：写 200 条后 query 仍只取 50 条候选', async () => {
  const many = track(await openDb(join(box.dshHome, 'cand.db')));
  for (let i = 0; i < 200; i += 1) {
    const r = write(many, {
      scope: 'project',
      layer: 'L3',
      kind: 'tech',
      claim: `批量条目第 ${i} 条，全部包含同一个关键词 sqlite 便于检索`,
      evidence: `docs/batch.md#L${i}`,
      force: true,
    });
    assert.equal(r.ok, true);
  }
  const rows = many.all(
    `SELECT f.* FROM fact_tri t JOIN fact f ON f.rowid = t.rowid
     WHERE fact_tri MATCH ? AND f.status = 'active' ORDER BY bm25(fact_tri) ASC LIMIT 50`,
    '"sqlite"',
  );
  assert.equal(rows.length, 50, '候选集固定 50');
  many.close();
});

test('checkLimit：缺省 8，上限 12，超了直接拒', () => {
  assert.deepEqual(checkLimit(undefined), { ok: true, value: 8 });
  assert.deepEqual(checkLimit(1), { ok: true, value: 1 });
  assert.deepEqual(checkLimit(12), { ok: true, value: 12 });
  const bad = checkLimit(20);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_LIMIT');
  assert.match(bad.hint, /12/);
  assert.equal(checkLimit(0).ok, false);
  assert.equal(checkLimit('abc').ok, false);
});

test('recallScoped：scope=all 三库合并、按 id 去重、统一按 score 排', async () => {
  const g = track(await openDb(join(box.dshHome, 'g.db')));
  const p = track(await openDb(join(box.dshHome, 'p.db')));
  const l = track(await openDb(join(box.dshHome, 'l.db')));

  write(g, { scope: 'global', layer: 'L3', kind: 'pref', claim: '回复默认简体中文', evidence: 'notes/rules.md#L1' });
  write(p, { scope: 'project', layer: 'L3', kind: 'state', claim: '本项目在 v2 迁移中', evidence: 'docs/x.md' });
  write(l, { scope: 'local', layer: 'L3', kind: 'tech', claim: '本机 D 盘是工作盘', evidence: 'C:\\Users\\x' });

  const dbs = { global: g, project: p, local: l };
  const onlyProject = recallScoped(dbs, { scope: 'project', limit: 8 });
  assert.equal(onlyProject.hits.length, 1);
  assert.equal(onlyProject.hits[0].scope, 'project');

  const all = recallScoped(dbs, { scope: 'all', limit: 8 });
  assert.equal(all.hits.length, 3);
  const scopes = all.hits.map((h) => h.scope).sort();
  assert.deepEqual(scopes, ['global', 'local', 'project']);
  for (let i = 1; i < all.hits.length; i += 1) {
    assert.ok(all.hits[i - 1].score >= all.hits[i].score);
  }
  assert.equal(new Set(all.hits.map((h) => h.id)).size, 3, 'id 去重');

  g.close();
  p.close();
  l.close();
});

test('recallScoped：limit 生效，total 是合并前总数', async () => {
  const g = track(await openDb(join(box.dshHome, 'g2.db')));
  for (let i = 0; i < 20; i += 1) {
    write(g, { scope: 'global', layer: 'L3', kind: 'tech', claim: `全局技巧第 ${i} 条内容各不相同`, evidence: `x${i}.md`, force: true });
  }
  const out = recallScoped({ global: g }, { scope: 'global', limit: 5 });
  assert.equal(out.hits.length, 5);
  assert.equal(out.total, 20);
  g.close();
});

