// 记忆巡检 tab 的静态预览：用真实主题令牌 + 真实库数据渲染一份 HTML。
//
// 与设置页的 ui-reference.html 同一用途：改版式前先看，不用起 DSH。
// 用法：node scripts/preview-browse.mjs   → docs/ui-browse.html

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MemoryBrowser } from '../src/store/browse.js';

const ROOT = join(import.meta.dirname, '..');
const THEME = join(
  'D:\\', 'Program Files', 'DeepSeek Harness', 'resources', 'app', 'dsh',
  'node_modules', '@deepseek-ai', 'dsh-client-ui-theme', 'lib', 'client.js',
);
const OUT = join(ROOT, 'docs', 'ui-browse.html');

const theme = readFileSync(THEME, 'utf8');

/**
 * 从某个选择器起，按花括号深度切出整条规则。
 *
 * 不能直接找第一个 `}`：主题里嵌了模板串，串内也有花括号；也不能从选择器
 * 末尾起扫，得先定位真正的 `{`。
 *
 * @param {string} text
 * @param {string} selector 规则的起始文本
 * @returns {string} 含选择器的完整规则
 */
function ruleFrom(text, selector) {
  const start = text.indexOf(selector);
  if (start < 0) throw new Error(`主题里找不到 ${selector}`);
  const open = text.indexOf('{', start);
  if (open < 0) throw new Error(`${selector} 后面没有 {`);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    } else if (ch === '`') {
      // 跳过整段模板串，里面的花括号不算数
      const end = text.indexOf('`', i + 1);
      if (end < 0) break;
      i = end;
    }
  }
  throw new Error(`${selector} 的括号没有闭合`);
}

const statics = theme.slice(0, theme.indexOf('body{--dsw-alias-bg-base:'));
const lightRule = ruleFrom(theme, 'body{--dsw-alias-bg-base:');
const darkRule = ruleFrom(theme, 'body[data-ds-dark-theme]{--dsw-alias-bg-base:');

/** @param {string} text @returns {Record<string,string>} */
function vars(text) {
  const out = {};
  for (const m of text.matchAll(/(--dsw-[a-z0-9-]+):([^;`{}]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/**
 * @param {string} selector
 * @param {Record<string,string>} map
 * @returns {string}
 */
function block(selector, map) {
  const decls = Object.entries(map).map(([k, v]) => `${k}:${v}`).join(';');
  return `${selector}{${decls}}`;
}

const base = vars(statics);
const light = { ...base, ...vars(lightRule) };
const dark = { ...base, ...vars(darkRule) };

const browser = new MemoryBrowser({ projectRoot: ROOT });
const files = await browser.databases();
const tables = await browser.tables('project.db');
const page = await browser.page('project.db', 'fact', { limit: 100 });
browser.close();

const groups = files.ok ? files.groups : [];
const rows = page.ok ? page.rows : [];
const columns = page.ok ? page.columns : [];

/** @param {string|null} text */
const esc = (text) =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const head = [
  { name: 'rowid', type: 'int' },
  ...columns.map((c) => ({ name: c.name, type: String(c.type).replace(/\(.*\)/, '').toLowerCase() })),
];

/** 列宽：与 client 的 defaultWidth 同一套规则，预览才可信。 */
const COL_TINY = 88;
const COL_NARROW = 104;
const COL_ID = 144;
const COL_TIME = 168;
const COL_W = 168;
const COL_WIDE = 280;
const COL_LABEL = 200;
const TINY = /^(rowid|pk|stale|used|hits|confidence|n)$/;
const ID = /^(id|fact_id|parent_id|supersedes)$/;
const TIME = /(^at$|_at$)/;
const LABEL = /^(subject|label|note|op|table|db)$/;
const NARROW = /^(scope|kind|status|layer|signal)$/;
const WIDE = /(claim|evidence|summary|body|sql|text|tree_hash|head_sha|hint|message)$/;
const widthOf = (c) => {
  const n = String(c.name).toLowerCase();
  if (TINY.test(n)) return COL_TINY;
  if (ID.test(n)) return COL_ID;
  if (TIME.test(n)) return COL_TIME;
  if (LABEL.test(n)) return COL_LABEL;
  if (NARROW.test(n)) return COL_NARROW;
  if (WIDE.test(n)) return COL_WIDE;
  if (/int|real|num/i.test(String(c.type))) return COL_TINY;
  return COL_W;
};

const rowsHtml = rows
  .slice(0, 24)
  .map(
    (row) => `
        <tr>${row
          .map((cellValue) => {
            const isNull = cellValue.v === null;
            const text = isNull ? 'NULL' : cellValue.v;
            return `<td class="${isNull ? 'muted' : ''}" title="${esc(text)}">${esc(text)}</td>`;
          })
          .join('')}</tr>`,
  )
  .join('');

/** 一级图标：与 client 的 NavGlyph 同一套线条。 */
const GLYPH = {
  project: '<path d="M8 2.5v3"/><path d="M3.5 5.5h9"/><path d="M3.5 5.5v2M8 5.5v2M12.5 5.5v2"/><circle cx="3.5" cy="9" r="1.2"/><circle cx="8" cy="9" r="1.2"/><circle cx="12.5" cy="9" r="1.2"/>',
  local: '<rect x="2" y="3" width="12" height="8.5" rx="1.5"/><path d="M5.5 13.5h5"/>',
  other: '<path d="M2.5 5.5h11v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M4.5 5.5V3.6a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v1.9"/>',
};
const GLYPH_SVG = (kind) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${GLYPH[kind] ?? GLYPH.project}</svg>`;

const labelOf = (key) =>
  key === 'project' ? '项目记忆' : key === 'local' ? '本机事实' : '其他记忆';

const navHtml = groups
  .map((group) => {
    const tablesOfGroup = group.key === 'project' ? tables.tables : [];
    const total = tablesOfGroup.reduce((a, tb) => a + (tb.rows > 0 ? tb.rows : 0), 0);
    const on = group.key === 'project';
    return `
      <div class="group">
        <button class="navRow" aria-expanded="true">
          <span class="navIcon">${GLYPH_SVG(group.key)}</span>
          <span class="navName">${labelOf(group.key)}</span>
          <span class="navCount">${tablesOfGroup.length ? total : ''}</span>
          <span class="navIcon chev"><svg viewBox="0 0 8 8" width="8" height="8"><path d="M1 2l3 4 3-4z" fill="currentColor"/></svg></span>
        </button>
        ${
          on
            ? tablesOfGroup
                .map(
                  (tb) => `
          <button class="subRow ${tb.name === 'fact' ? 'on' : ''}">
            <span class="navName">${esc(tb.name)}</span>
            <span class="navCount">${tb.rows >= 0 ? tb.rows : '—'}</span>
          </button>`,
                )
                .join('')
            : ''
        }
      </div>`;
  })
  .join('');
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>记忆巡检 · 静态预览</title>
<style>
  ${block(':root', light)}
  ${block('html[data-dark]', dark)}
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    background: var(--dsw-alias-bg-base);
    color: var(--dsw-alias-label-primary);
    font-family: var(--dsw-font-family);
    -webkit-font-smoothing: antialiased;
  }
  .frame { display: flex; height: 100vh; min-width: 0; overflow: hidden; }
  /* 侧栏：一级中文名 + 二级表名；自己滚动 */
  .nav {
    flex: 0 0 248px; width: 248px; padding: 12px 8px;
    border-right: 1px solid var(--dsw-alias-border-l1);
    display: flex; flex-direction: column; gap: 2px;
    overflow-y: auto; overflow-x: hidden; box-sizing: border-box;
  }
  .nav::-webkit-scrollbar { width: 10px; height: 10px; }
  .nav::-webkit-scrollbar-track { background: transparent; }
  .nav::-webkit-scrollbar-thumb {
    background-color: color-mix(in srgb, var(--dsw-alias-label-tertiary) 45%, transparent); border-radius: 8px;
    border: 3px solid transparent; background-clip: content-box;
  }
  .group { margin-bottom: 8px; }
  .navRow {
    display: flex; align-items: center; gap: 10px; appearance: none; border: 0;
    background: transparent; font: inherit;
    font-size: var(--dsw-font-xs-13-font-size);
    line-height: var(--dsw-font-xs-13-line-height);
    color: var(--dsw-alias-label-secondary);
    padding: 0 8px; height: 32px; border-radius: var(--dsw-radius-sm);
    cursor: pointer; width: 100%; text-align: left; box-sizing: border-box;
  }
  .navRow { margin-bottom: 2px; }
  .navRow:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .navIcon {
    flex: 0 0 16px; width: 16px; height: 16px;
    display: flex; align-items: center; justify-content: center; opacity: 0.85;
  }
  .navRow.on .navIcon { opacity: 1; }
  .chev { opacity: 0.6; }
  .subRow {
    display: flex; align-items: center; gap: 8px; appearance: none; border: 0;
    background: transparent; font: inherit;
    font-size: var(--dsw-font-xxs-12-font-size);
    line-height: var(--dsw-font-xxs-12-line-height);
    color: var(--dsw-alias-label-secondary);
    padding: 0 8px 0 32px; height: 28px; border-radius: var(--dsw-radius-sm);
    cursor: pointer; width: 100%; text-align: left; box-sizing: border-box;
  }
  .subRow.on { background: color-mix(in srgb, var(--dsw-alias-button-info-fill) 92%, var(--dsw-alias-label-primary)); color: var(--dsw-alias-label-primary-foreground); }
  .subRow:hover:not(.on) { background: var(--dsw-alias-interactive-bg-hover); }
  .navName {
    flex: 1 1 auto; min-width: 0; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap;
  }
  .navCount {
    font-size: var(--dsw-font-xxxs-11-font-size);
    line-height: var(--dsw-font-xxxs-11-line-height);
    font-variant-numeric: tabular-nums;
    opacity: 0.7; flex: 0 0 auto;
  }
  .main {
    flex: 1 1 auto; min-width: 0; min-height: 0; padding: 16px 20px;
    display: flex; flex-direction: column; position: relative; box-sizing: border-box;
  }
  .head { display: flex; align-items: center; gap: 12px; row-gap: 8px; min-height: 28px; margin-bottom: 12px; flex: 0 0 auto; flex-wrap: wrap; }
  .title { font-size: var(--dsw-font-xs-13-font-size); line-height: var(--dsw-font-xs-13-line-height); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 240px; }
  .meta {
    font-size: var(--dsw-font-xxxs-11-font-size);
    color: var(--dsw-alias-label-tertiary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  }
  .actions { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: 0 0 auto; flex-wrap: nowrap; }
  .live { width: 6px; height: 6px; border-radius: 6px; background: var(--dsw-alias-state-success-primary); }
  .ghost {
    appearance: none; border: 1px solid var(--dsw-alias-border-l2); background: transparent;
    color: var(--dsw-alias-label-secondary); font: inherit;
    font-size: var(--dsw-font-xxxs-11-font-size);
    padding: 4px 10px; border-radius: var(--dsw-radius-sm); cursor: pointer;
  }
  .capsule {
    border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-overlay);
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsw-font-xxxs-11-font-size);
    padding: 3px 10px; border-radius: 12px; font: inherit;
    cursor: pointer;
  }
  /* 表格容器：两轴内滚，现代细滚动条 */
  .wrap {
    flex: 1 1 auto; min-height: 0; min-width: 0; overflow: auto;
    border: 1px solid var(--dsw-alias-border-l1);
    border-radius: var(--dsw-radius-md);
    background: var(--dsw-alias-bg-layer-1);
    position: relative; overscroll-behavior: contain;
  }
  .wrap::-webkit-scrollbar { width: 10px; height: 10px; }
  .wrap::-webkit-scrollbar-track { background: transparent; }
  .wrap::-webkit-scrollbar-thumb {
    background-color: color-mix(in srgb, var(--dsw-alias-label-tertiary) 45%, transparent); border-radius: 8px;
    border: 3px solid transparent; background-clip: content-box;
  }
  .wrap::-webkit-scrollbar-thumb:hover { background-color: color-mix(in srgb, var(--dsw-alias-label-tertiary) 72%, transparent); }
  .wrap::-webkit-scrollbar-corner { background: transparent; }
  table {
    border-collapse: separate; border-spacing: 0; table-layout: fixed;
    font-size: var(--dsw-font-xxs-12-font-size);
    line-height: var(--dsw-font-xxs-12-line-height);
  }
  th {
    position: sticky; top: 0; z-index: 1;
    background: var(--dsw-alias-bg-layer-2);
    border-bottom: 1px solid var(--dsw-alias-border-l2);
    padding: 0; text-align: left; font-weight: 500;
    color: var(--dsw-alias-label-tertiary);
  }
  th > div { padding: 0 12px; height: 36px; display: flex; align-items: center; gap: 6px; position: relative; }
  .thName { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .handle { position: absolute; top: 0; right: -4px; width: 9px; height: 100%; cursor: col-resize; }
  td {
    padding: 0 12px; height: 36px; border-bottom: 1px solid var(--dsw-alias-border-l1);
    color: var(--dsw-alias-label-secondary);
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
    transition: background 120ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  td.muted { color: var(--dsw-alias-label-caption); }
  tbody tr:hover td { background: var(--dsw-alias-interactive-bg-hover); }
  .foot {
    display: flex; align-items: center; gap: 12px; min-height: 36px; margin-top: 12px; flex: 0 0 auto;
    font-size: var(--dsw-font-xxxs-11-font-size);
    color: var(--dsw-alias-label-tertiary);
  }
  .footText { font-variant-numeric: tabular-nums; }
  .pager { display: flex; gap: 8px; margin-left: auto; }
  .pager .off { opacity: 0.4; }  .themeSwitch { position: fixed; left: 12px; bottom: 12px; z-index: 9; }
</style>
</head>
<body>
<button class="ghost themeSwitch" onclick="
  const r = document.documentElement;
  if (r.hasAttribute('data-dark')) r.removeAttribute('data-dark');
  else r.setAttribute('data-dark', '');
">切换明暗</button>
<div class="frame">
  <div class="nav">
    ${navHtml}
  </div>
  <div class="main">
    <div class="head">
      <span class="title">${esc(page.ok ? page.table : 'fact')}</span>
      <span class="meta">共 ${page.ok ? page.total : 0} 条</span>
      <span class="actions">
        <button class="capsule">2 处变动</button>
        <span class="live"></span>
        <span class="meta">只读</span>
        <button class="ghost">刷新</button>
      </span>
    </div>
    <div class="wrap">
      <table style="width:${head.reduce((a, c) => a + widthOf(c), 0)}px">
        <colgroup>${head.map((c) => `<col style="width:${widthOf(c)}px">`).join('')}</colgroup>
        <thead>
          <tr>
            ${head
              .map(
                (c) => `<th><div><span class="thName">${esc(c.name)}</span><span class="handle"></span></div></th>`,
              )
              .join('')}
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    <div class="foot">
      <span class="footText">1–${Math.min(24, rows.length)} / ${page.ok ? page.total : 0}</span>
      <span class="pager">
        <button class="ghost off" disabled>上一页</button>
        <button class="ghost">下一页</button>
      </span>
    </div>
  </div>
</div>
</body>
</html>
`;

writeFileSync(OUT, html, 'utf8');
console.log(`wrote ${OUT}  (columns=${head.length}, rows=${Math.min(24, rows.length)}/${page.ok ? page.total : 0})`);
