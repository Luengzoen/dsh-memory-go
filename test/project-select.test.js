// 项目选择的规则：有选择用选择，否则用工作区第一个，都没有则为空。
//
//  1. 有持久化选择且仍在工作区 → 用它
//  2. 没选过 / 选中的已被移出工作区 → 工作区第一个
//  3. 工作区整个是空 → 空选
//
// 「移出工作区」= 列表里没有这个 id，或路径已不在列表里。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pickWorkspaceProject } from '../src/paths/resolve.js';

const WS = [
  { id: 'w1', path: 'D:\\Desktop\\dsh-memory-go', title: 'dsh-memory-go' },
  { id: 'w2', path: 'D:\\Desktop\\models', title: 'models' },
  { id: 'w3', path: 'D:\\Desktop\\MagicTower', title: 'MagicTower' },
];

test('首次安装（没选过）→ 默认选中工作区第一个', () => {
  const r = pickWorkspaceProject(WS, { id: '', path: '' });
  assert.equal(r.root, 'D:\\Desktop\\dsh-memory-go');
  assert.equal(r.reason, 'initial-default');
  assert.equal(r.workspace.id, 'w1');
});

test('没传 selected 也走默认第一个', () => {
  const r = pickWorkspaceProject(WS);
  assert.equal(r.reason, 'initial-default');
  assert.equal(r.workspace.id, 'w1');
});

test('有持久化选择且仍在工作区 → 用它（按 id）', () => {
  const r = pickWorkspaceProject(WS, { id: 'w2', path: '' });
  assert.equal(r.root, 'D:\\Desktop\\models');
  assert.equal(r.reason, 'selected');
});

test('有持久化选择 → 也能按路径命中', () => {
  const r = pickWorkspaceProject(WS, { id: '', path: 'D:\\Desktop\\MagicTower' });
  assert.equal(r.workspace.id, 'w3');
  assert.equal(r.reason, 'selected');
});

test('选中的被移出工作区（id 不在列表）→ 回退到第一个', () => {
  const r = pickWorkspaceProject(WS, { id: 'gone', path: '' });
  assert.equal(r.workspace.id, 'w1');
  assert.equal(r.reason, 'selected-missing');
});

test('选中的路径已不在工作区 → 回退到第一个', () => {
  const r = pickWorkspaceProject(WS, { id: '', path: 'D:\\Desktop\\deleted-project' });
  assert.equal(r.workspace.id, 'w1');
  assert.equal(r.reason, 'selected-missing');
});

test('id 命不中但路径命中 → 仍算选中（避免 id 变更导致误回退）', () => {
  const r = pickWorkspaceProject(WS, { id: 'stale-id', path: 'D:\\Desktop\\models' });
  assert.equal(r.workspace.id, 'w2');
  assert.equal(r.reason, 'selected');
});

test('工作区整个是空 → 空选，不瞎指', () => {
  const r = pickWorkspaceProject([], { id: 'w1', path: 'D:\\x' });
  assert.equal(r.root, '');
  assert.equal(r.workspace, null);
  assert.equal(r.reason, 'empty-workspace');
});

test('工作区里有脏数据（没有 path 的）被过滤掉', () => {
  const dirty = [{ id: 'bad' }, { id: 'w9', path: '' }, ...WS];
  const r = pickWorkspaceProject(dirty, { id: '', path: '' });
  assert.equal(r.workspace.id, 'w1', '第一个合法工作区应被选中');
});

test('路径归一化：大小写/斜杠差异不影响命中', () => {
  const r = pickWorkspaceProject(WS, { id: '', path: 'd:\\desktop\\models\\' });
  assert.equal(r.workspace.id, 'w2');
});

test('顺序变化时，选中项仍被正确识别（不靠位置）', () => {
  const reordered = [WS[2], WS[0], WS[1]];
  const r = pickWorkspaceProject(reordered, { id: 'w3', path: '' });
  assert.equal(r.workspace.id, 'w3');
  assert.equal(r.reason, 'selected');

  // 但"没有选择"时，第一个是重排后的第一个
  const d = pickWorkspaceProject(reordered, { id: '', path: '' });
  assert.equal(d.workspace.id, 'w3', '默认应跟着工作区顺序走');
});
