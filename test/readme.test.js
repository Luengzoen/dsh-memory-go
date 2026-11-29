// 公开文档守卫：README 只讲使用者需要的事，不写自指、不自曝、不解释内部。
//
// 判据全部可机检，避免再出现「面向使用者的说明」这类自指句。

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { PROJECT_ROOT } from './_sandbox.js';

const READMES = [
  { file: 'README.md', label: '根中文' },
  { file: 'README.en.md', label: '根英文' },
  { file: 'plugin/README.zh.md', label: '包中文' },
  { file: 'plugin/README.md', label: '包英文' },
];

/** 读一份 README。 */
function read(rel) {
  return readFileSync(join(PROJECT_ROOT, rel), 'utf8');
}

/** 去掉徽章与 HTML 行，只查正文文案。 */
function body(text) {
  return text
    .split('\n')
    .filter((l) => !l.includes('img.shields.io') && !l.trim().startsWith('<'))
    .join('\n');
}

test('README 里没有自指式元描述', () => {
  const banned = [
    /面向.{0,8}使用者/,
    /给使用者(看|的)?/,
    /本文档/,
    /本文件/,
    /这份文件/,
    /只给.{0,8}看/,
    /不随包发布/,
    /for (end )?users/i,
    /this (document|file) (describes|explains|covers)/i,
  ];
  for (const { file, label } of READMES) {
    const text = body(read(file));
    for (const re of banned) {
      assert.equal(re.test(text), false, `${label} README 出现自指式描述 ${re}`);
    }
  }
});

test('README 里没有自曝式弱化表述', () => {
  const banned = [
    /仅供参考/,
    /说白了/,
    /其实就是/,
    /只不过/,
    /仅此而已/,
    /凑合/,
    /简陋/,
    /暂时(没有|用)/,
    /目前还(不能|不支持)/,
    /不完善/,
    /for (now|reference) only/i,
    /not (yet )?(perfect|ideal|polished)/i,
  ];
  for (const { file, label } of READMES) {
    const text = body(read(file));
    for (const re of banned) {
      assert.equal(re.test(text), false, `${label} README 出现自曝式表述 ${re}`);
    }
  }
});

test('README 不解释内部实现与设计取舍', () => {
  const banned = [
    /实现细节/,
    /设计取舍/,
    /技术债/,
    /踩坑记录/,
    /排障记录/,
    /隐患/,
    /待修复/,
    /未验证/,
    /内部讨论/,
    /internal (design|discussion|trade)/i,
    /technical debt/i,
    /known issue with our/i,
  ];
  for (const { file, label } of READMES) {
    const text = body(read(file));
    for (const re of banned) {
      assert.equal(re.test(text), false, `${label} README 泄露内部信息 ${re}`);
    }
  }
});

test('README 覆盖使用者要的板块', () => {
  const zh = read('README.md');
  for (const heading of ['安装', '快速开始', '工具', '配置项', '设置页', '数据位置', '已知限制', '许可']) {
    assert.match(zh, new RegExp(`^## .*${heading}`, 'm'), `缺「${heading}」一节`);
  }

  const en = read('README.en.md');
  for (const heading of ['Install', 'Quick start', 'Tools', 'Configuration', 'Settings page', 'Where the data lives', 'Known limits', 'Licence']) {
    assert.match(en, new RegExp(`^## ${heading}`, 'm'), `missing "${heading}"`);
  }
});

test('README 的快速开始是可跑的示例，不是占位符', () => {
  for (const { file, label } of READMES) {
    const text = read(file);
    assert.match(text, /memory_write\(\{/, `${label} README 的示例要给出可运行的调用`);
    assert.doesNotMatch(text, /\[X\]|<YOUR|TODO|占位/, `${label} README 里不许留占位符`);
  }
});

test('徽章横排：同一行内多个，且不出现 <br> 换行', () => {
  for (const { file, label } of READMES) {
    const text = read(file);
    const total = (text.match(/img\.shields\.io/g) ?? []).length;
    assert.ok(total >= 4, `${label} README 的徽章太少（至少 4 枚，当前 ${total}）`);

    // 竖排的特征：徽章之间用 <br> 强行换行
    assert.doesNotMatch(text, /img\.shields\.io[^\n]*<br\s*\/?>/i, `${label} README 用 <br> 把徽章竖排了`);

    // 横排的特征：全部徽章落在同一行
    const badgeLines = text.split('\n').filter((l) => l.includes('img.shields.io'));
    assert.equal(
      badgeLines.length,
      1,
      `${label} README 的 ${total} 枚徽章分布在 ${badgeLines.length} 行里，要求同一行横排`,
    );
    const inLine = (badgeLines[0].match(/img\.shields\.io/g) ?? []).length;
    assert.equal(inLine, total, `${label} README 有徽章不在统一行内`);
  }
});

test('署名统一为 Luengzoen，许可为 MIT', () => {
  for (const { file, label } of READMES) {
    const text = read(file);
    assert.match(text, /Luengzoen/, `${label} README 缺署名`);
    assert.match(text, /MIT/i, `${label} README 缺许可声明`);
  }

  const pkg = JSON.parse(read('plugin/package.json'));
  assert.equal(pkg.license, 'MIT', 'plugin/package.json 的 license 必须是 MIT');
  assert.equal(pkg.author, 'Luengzoen', 'plugin/package.json 的 author 必须是 Luengzoen');
  assert.ok(pkg.files.includes('LICENSE'), 'plugin/package.json 的 files 要带上 LICENSE');

  const license = read('LICENSE');
  assert.match(license, /^MIT License/, 'LICENSE 必须是 MIT 全文');
  assert.match(license, /Luengzoen/, 'LICENSE 里要有署名');
});

test('README 引用的本地路径都真实存在', () => {
  for (const { file, label } of READMES) {
    const text = read(file);
    const base = file.includes('/') ? join(PROJECT_ROOT, file, '..') : PROJECT_ROOT;
    const refs = [...text.matchAll(/(?:src="|\]\()((?!https?:|#)[^)"]+)/g)].map((m) => m[1]);
    for (const rel of refs) {
      assert.ok(existsSync(join(base, rel)), `${label} README 引用了不存在的路径 ${rel}`);
    }
  }
});
