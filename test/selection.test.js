// 项目选择的持久化（自建小文件，不走 settings —— 见 src/paths/selection.js 顶部说明）。

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { readSelection, selectionPath, writeSelection } from '../src/paths/selection.js';
import { makeSandbox } from './_sandbox.js';

/** 每个用例一份沙箱；收尾统一清，别把夹具留在 .tmp 里。 */
/** @type {ReturnType<typeof makeSandbox>[]} */
const BOXES = [];

/**
 * @param {string} tag
 * @returns {string} 该用例的 $DSH_HOME
 */
function home(tag) {
  const box = makeSandbox(tag);
  BOXES.push(box);
  return box.dshHome;
}

after(() => {
  for (const box of BOXES) box.cleanup();
});

test('落点在 $DSH_HOME/memory/selection.json', () => {
  assert.equal(selectionPath('C:\\Users\\x\\.dsh'), join('C:\\Users\\x\\.dsh', 'memory', 'selection.json'));
});

test('没写过 → 空选择（不抛）', async () => {
  const dir = mkdtempSync(join(home('sel1'), 'h-'));
  assert.deepEqual(await readSelection(dir), { id: '', path: '' });
});

test('写 → 读回来一致', async () => {
  const dir = mkdtempSync(join(home('sel2'), 'h-'));
  const r = await writeSelection(dir, { id: 'fa62853b', path: 'D:\\work\\alpha' });
  assert.equal(r.ok, true);
  const back = await readSelection(dir);
  assert.equal(back.id, 'fa62853b');
  assert.equal(back.path, 'D:\\work\\alpha');
});

test('文件损坏 → 当作没选过，不抛', async () => {
  const dir = mkdtempSync(join(home('sel3'), 'h-'));
  await writeSelection(dir, { id: 'x', path: 'D:\\a' });
  writeFileSync(selectionPath(dir), '{ 这不是 JSON', 'utf8');
  assert.deepEqual(await readSelection(dir), { id: '', path: '' });
});

test('字段类型不对 → 逐个降级成空串，不抛', async () => {
  const dir = mkdtempSync(join(home('sel4'), 'h-'));
  // 目录要先存在（正常由 writeSelection 建，这里直接造脏数据）
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, 'memory'), { recursive: true });
  writeFileSync(selectionPath(dir), JSON.stringify({ id: 123, path: null }), 'utf8');
  assert.deepEqual(await readSelection(dir), { id: '', path: '' });
});

test('原子写：不留 .tmp 残留', async () => {
  const dir = mkdtempSync(join(home('sel5'), 'h-'));
  await writeSelection(dir, { id: 'a', path: 'D:\\a' });
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(join(dir, 'memory'));
  assert.equal(files.some((f) => f.endsWith('.tmp')), false, `残留了临时文件：${files.join(', ')}`);
  assert.ok(files.includes('selection.json'));
});

test('覆盖写：后写覆盖前写', async () => {
  const dir = mkdtempSync(join(home('sel6'), 'h-'));
  await writeSelection(dir, { id: 'a', path: 'D:\\one' });
  await writeSelection(dir, { id: 'b', path: 'D:\\two' });
  const back = await readSelection(dir);
  assert.equal(back.id, 'b');
  assert.equal(back.path, 'D:\\two');
});
