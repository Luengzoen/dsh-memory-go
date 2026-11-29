// 排序分：纯函数，输入输出可断言。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { norm, recency, scoreOf, ageDays, rankRows } from '../src/score/rank.js';

const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const DAY = 86_400_000;

/** @param {number} daysAgo */
function iso(daysAgo) {
  return new Date(NOW - daysAgo * DAY).toISOString();
}

test('norm：x/(x+5)，0 → 0，正数单调', () => {
  assert.equal(norm(0), 0);
  assert.equal(norm(5), 0.5);
  assert.equal(norm(-3), 0);
  assert.ok(norm(100) > norm(50));
  assert.ok(norm(1e6) < 1);
});

test('recency：21 天半衰期', () => {
  assert.equal(recency(iso(0), NOW), 1);
  assert.ok(Math.abs(recency(iso(21), NOW) - 0.5) < 1e-12);
  assert.ok(Math.abs(recency(iso(42), NOW) - 0.25) < 1e-12);
  assert.equal(recency('', NOW), 0);
  assert.equal(recency('不是时间', NOW), 0);
});

test('ageDays：未来时间是负数（不吞掉）', () => {
  assert.equal(ageDays(iso(2), NOW), 2);
  assert.equal(ageDays('', NOW), Number.POSITIVE_INFINITY);
});

test('score 的四个分项各自生效', () => {
  const base = {
    kind: 'tech',
    hits: 0,
    used: 0,
    confidence: 0.6,
    created_at: iso(0),
    verified_at: '',
    last_hit_at: '',
  };
  const s0 = scoreOf(base, NOW);

  // hits 增加 → 分升高
  assert.ok(scoreOf({ ...base, hits: 10 }, NOW) > s0);
  // used 权重是 hits 的三倍
  assert.ok(scoreOf({ ...base, used: 1 }, NOW) > scoreOf({ ...base, hits: 1 }, NOW));
  // confidence 升高 → 分升高
  assert.ok(scoreOf({ ...base, confidence: 1 }, NOW) > scoreOf({ ...base, confidence: 0.1 }, NOW));
  // verified 有值 → 分升高
  assert.ok(scoreOf({ ...base, verified_at: iso(10) }, NOW) > s0);
  // 越老越低
  assert.ok(scoreOf({ ...base, created_at: iso(60) }, NOW) < s0);
});

test('kind 权重：decision/pitfall ×1.15，tech ×0.95', () => {
  const row = {
    hits: 0,
    used: 0,
    confidence: 0.6,
    created_at: iso(0),
    verified_at: '',
    last_hit_at: '',
  };
  const tech = scoreOf({ ...row, kind: 'tech' }, NOW);
  const state = scoreOf({ ...row, kind: 'state' }, NOW);
  const decision = scoreOf({ ...row, kind: 'decision' }, NOW);
  const pitfall = scoreOf({ ...row, kind: 'pitfall' }, NOW);
  assert.ok(Math.abs(state - tech / 0.95) < 1e-9, 'state 是基准');
  assert.ok(decision > state);
  assert.ok(pitfall > state);
  assert.ok(tech < state);
});

test('rankRows：按分降序，同分用 created_at 新的在前，再按 id 稳定', () => {
  const rows = [
    { id: 'm-aaaa', kind: 'tech', hits: 0, used: 0, confidence: 0.6, created_at: iso(10), verified_at: '', last_hit_at: '' },
    { id: 'm-bbbb', kind: 'tech', hits: 9, used: 2, confidence: 0.6, created_at: iso(10), verified_at: '', last_hit_at: '' },
    { id: 'm-cccc', kind: 'tech', hits: 0, used: 0, confidence: 0.6, created_at: iso(1), verified_at: '', last_hit_at: '' },
  ];
  const ranked = rankRows(rows, NOW);
  assert.equal(ranked[0].id, 'm-bbbb');
  // m-cccc 比 m-aaaa 新，所以排在前面
  assert.equal(ranked[1].id, 'm-cccc');
  assert.equal(ranked[2].id, 'm-aaaa');
  // 每行都带 score 与 age_days
  for (const r of ranked) {
    assert.equal(typeof r.score, 'number');
    assert.equal(typeof r.age_days, 'number');
  }
});

test('rankRows 不修改输入、不丢行（只排序不裁决）', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({
    id: `m-${String(i).padStart(4, '0')}`,
    kind: 'tech',
    hits: i % 7,
    used: i % 3,
    confidence: 0.5,
    created_at: iso(i),
    verified_at: '',
    last_hit_at: '',
  }));
  const copy = JSON.parse(JSON.stringify(rows));
  const ranked = rankRows(rows, NOW);
  assert.equal(ranked.length, 40, '一条都不许被淘汰');
  assert.deepEqual(rows, copy, '输入未被就地修改');
  const ids = new Set(ranked.map((r) => r.id));
  assert.equal(ids.size, 40);
});

test('高频条目不会永久霸榜：1000 次命中后 norm 仍 < 1', () => {
  assert.ok(norm(1000) < 1);
  assert.ok(norm(1000) < norm(100000));
  // 但差距被压平了：1000 和 100000 的差小于 0.01
  assert.ok(norm(100000) - norm(1000) < 0.01);
});
