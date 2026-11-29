// 版本号一致性守卫：三处版本必须相同，且符合 MAJOR.MINOR.PATCH。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { PROJECT_ROOT } from './_sandbox.js';

/**
 * 读一处版本号。
 * @param {string} rel
 * @returns {string}
 */
function versionOf(rel) {
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, rel), 'utf8'));
  return String(pkg.version);
}

/** @param {string} v */
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  assert.ok(m, `版本号 '${v}' 不是 MAJOR.MINOR.PATCH`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

test('三处版本号完全一致', () => {
  const plugin = versionOf('plugin/package.json');
  const root = versionOf('package.json');
  assert.equal(plugin, root, 'plugin/package.json 与 package.json 版本不一致');
});

test('版本号符合 MAJOR.MINOR.PATCH，且各部分为非负整数', () => {
  const { major, minor, patch } = parse(versionOf('plugin/package.json'));
  for (const [name, n] of [['MAJOR', major], ['MINOR', minor], ['PATCH', patch]]) {
    assert.ok(Number.isInteger(n) && n >= 0, `${name} 非法：${n}`);
  }
});
