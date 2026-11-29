// 项目选择的持久化（自建小文件，不走 settings —— 见 src/paths/selection.js 顶部说明）。

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readSelection, selectionPath, writeSelection } from '../src/paths/selection.js';
import { makeSandbox } from './_sandbox.js';

test('落点在 $DSH_HOME/memory/selection.json', () => {
  assert.equal(selectionPath('C:\\Users\\x\\.dsh'), join('C:\\Users\\x\\.dsh', 'memory', 'selection.json'));
});

test('没写过 → 空选择（不抛）', async () => {
  const home = mkdtempSync(join(makeSandbox('sel1').dshHome, 'h-'));
  assert.deepEqual(await readSelection(home), { id: '', path: '' });
});

test('写 → 读回来一致', async () => {
  const home = mkdtempSync(join(makeSandbox('sel2').dshHome, 'h-'));
  const r = await writeSelection(home, { id: 'fa62853b', path: 'D:\\Desktop\\dsh-memory-go' });
  assert.equal(r.ok, true);
  const back = await readSelection(home);
  assert.equal(back.id, 'fa62853b');
  assert.equal(back.path, 'D:\\Desktop\\dsh-memory-go');
});

test('文件损坏 → 当作没选过，不抛', async () => {
  const home = mkdtempSync(join(makeSandbox('sel3').dshHome, 'h-'));
  await writeSelection(home, { id: 'x', path: 'D:\\a' });
  writeFileSync(selectionPath(home), '{ 这不是 JSON', 'utf8');
  assert.deepEqual(await readSelection(home), { id: '', path: '' });
});

test('字段类型不对 → 逐个降级成空串，不抛', async () => {
  const home = mkdtempSync(join(makeSandbox('sel4').dshHome, 'h-'));
  // 目录要先存在（正常由 writeSelection 建，这里直接造脏数据）
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(home, 'memory'), { recursive: true });
  writeFileSync(selectionPath(home), JSON.stringify({ id: 123, path: null }), 'utf8');
  assert.deepEqual(await readSelection(home), { id: '', path: '' });
});

test('原子写：不留 .tmp 残留', async () => {
  const home = mkdtempSync(join(makeSandbox('sel5').dshHome, 'h-'));
  await writeSelection(home, { id: 'a', path: 'D:\\a' });
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(join(home, 'memory'));
  assert.equal(files.some((f) => f.endsWith('.tmp')), false, `残留了临时文件：${files.join(', ')}`);
  assert.ok(files.includes('selection.json'));
});

test('覆盖写：后写覆盖前写', async () => {
  const home = mkdtempSync(join(makeSandbox('sel6').dshHome, 'h-'));
  await writeSelection(home, { id: 'a', path: 'D:\\one' });
  await writeSelection(home, { id: 'b', path: 'D:\\two' });
  const back = await readSelection(home);
  assert.equal(back.id, 'b');
  assert.equal(back.path, 'D:\\two');
});
