// 生成配色对照图：把 client.js 里真实的样式对象，用 DSH 真令牌的两套值渲染出来。
// 渲染用的是实现里的样式对象，与插件实际呈现一致。
//
// 用法：node scripts/preview-colors.mjs
// 产出：.tmp/color-preview.html（双击打开，上下并排亮暗两套）

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const CLIENT = join(ROOT, 'plugin', 'client', 'client.js');
const THEME = join(
  'D:\\',
  'Program Files',
  'DeepSeek Harness',
  'resources',
  'app',
  'dsh',
  'node_modules',
  '@deepseek-ai',
  'dsh-client-ui-theme',
  'lib',
  'client.js',
);

// ── 1. 从 client.js 里抠出 T / F / L / S ─────────────────────────────────────
const src = readFileSync(CLIENT, 'utf8');

/**
 * 从 `const NAME = {` 起，按花括号配对切出完整对象字面量。
 * @param {string} source
 * @param {string} decl 形如 'const S = {'
 * @returns {string}
 */
function grabObject(source, decl) {
  const start = source.indexOf(decl);
  if (start < 0) throw new Error(`找不到 ${decl}`);
  let depth = 0;
  for (let i = start + decl.length - 1; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${decl} 的花括号没配平`);
}

const block = [
  grabObject(src, 'const T = {'),
  grabObject(src, 'const F = {'),
  grabObject(src, 'const L = {'),
  grabObject(src, 'const S = {'),
  'function dotColor(state) { if (state === "error") return T.error; if (state === "off") return T.idle; return T.success; }',
]
  .join('\n')
  .replace(/\b(const|let) (T|F|L|S)\b/g, 'var $2')
  // S 里引用了模块级常量 EASE，这里补一份
  .replace(/^/m, "const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';\n");

/** @type {{T: any, F: any, L: any, S: any, dotColor: Function}} */
const styles = new Function(`${block}\nreturn { T, F, L, S, dotColor };`)();

// ── 2. 从主题里取两套变量 ──────────────────────────────────────────────────
const theme = readFileSync(THEME, 'utf8');
const lightStart = theme.indexOf('body{--dsw-alias-bg-base:');
const lightBlock = theme.slice(lightStart, theme.indexOf('}', lightStart) + 1);
const darkStart = theme.indexOf('body[data-ds-dark-theme]{--dsw-alias-bg-base:');
const darkBlock = theme.slice(darkStart, theme.indexOf('}', darkStart) + 1);

// static 色阶（亮/暗各一套，用来解 var(--dsw-static-*)）
const staticLightStart = theme.indexOf('body{--dsw-static');
const staticLight = theme.slice(0, lightStart);
const staticDark = theme.slice(theme.indexOf('body[data-ds-dark-theme]{--dsw-static'), lightStart);

/** @param {string} text @returns {Record<string,string>} */
function vars(text) {
  /** @type {Record<string,string>} */
  const out = {};
  for (const m of text.matchAll(/(--dsw-[a-z0-9-]+):([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const lightVars = { ...vars(staticDark), ...vars(staticLight), ...vars(lightBlock) };
const darkVars = { ...vars(staticDark), ...vars(staticLight), ...vars(lightBlock), ...vars(darkBlock) };

/**
 * 把 var(--dsw-x) 递归解成字面色值。
 * @param {string} value
 * @param {Record<string,string>} map
 * @returns {string}
 */
function resolve(value, map, depth = 0) {
  if (depth > 8 || typeof value !== 'string') return value;
  const m = /^var\((--dsw-[a-z0-9-]+)\)$/.exec(value.trim());
  if (!m) return value;
  const next = map[m[1]];
  return next === undefined ? value : resolve(next, map, depth + 1);
}

/**
 * 把样式对象里所有 var(--dsw-*) 换成字面值，得到一份"快照"。
 * @param {any} obj
 * @param {Record<string,string>} map
 * @returns {any}
 */
function snapshot(obj, map) {
  if (typeof obj === 'string') {
    return obj.replace(/var\((--dsw-[a-z0-9-]+)\)/g, (_, name) => resolve(`var(${name})`, map));
  }
  if (Array.isArray(obj)) return obj.map((x) => snapshot(x, map));
  if (obj && typeof obj === 'object') {
    /** @type {any} */
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = snapshot(v, map);
    return out;
  }
  return obj;
}

/**
 * 把样式对象转成内联 CSS。
 *
 * 只有长度类属性补 px。下面列出的这组属性本身无单位，补 px 会得到
 * `line-height:1.6px` 这类错误声明，行会叠在一起。
 *
 * @param {Record<string,any>} style
 * @returns {string}
 */
const UNITLESS = new Set([
  'lineHeight',
  'opacity',
  'flex',
  'flexGrow',
  'flexShrink',
  'zIndex',
  'fontWeight',
  'order',
  'columnCount',
  'tabSize',
  'aspectRatio',
]);

function css(style) {
  return Object.entries(style)
    .filter(([, val]) => val !== undefined && val !== null && val !== '')
    .map(([k, val]) => {
      const prop = k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      const isNumber = typeof val === 'number';
      const value = isNumber && !UNITLESS.has(k) ? `${val}px` : String(val);
      return `${prop}:${value}`;
    })
    .join(';');
}

/**
 * 渲染一屏：人格编辑与记忆列表两处界面拼在一张图里。
 * @param {'light'|'dark'} mode
 * @returns {string}
 */
function renderScreen(mode) {
  const map = mode === 'light' ? lightVars : darkVars;
  const { S } = styles;
  const snap = (style) => (typeof style === 'function' ? null : css(snapshot(style, map)));
  const snapFn = (fn) => (arg) => css(snapshot(fn(arg), map));

  const rows = [
    ['记忆注入走 pre-step 的 user-role，不注册 systemPrompt', '决定', '刚刚'],
    ['client bundle 只能 require react 系，跨包 require 会报错', '踩过的坑', '刚刚'],
    ['手写 tools.register 的 parameters 要用标准 JSON Schema', '踩过的坑', '刚刚'],
    ['DSH 插件进程 cwd 是 profile 目录，项目根必须从 session cwd 取', '踩过的坑', '刚刚'],
    ['M1–M4 已实现并实装，82 项测试全绿，等设置页 UI 人工验收', '进展', '刚刚'],
  ];

  const tabStyle = snapFn(S.tab);
  const filterStyle = snapFn(S.filter);
  const rowStyle = snapFn(S.row);
  const dotStyle = (state) => css(snapshot(S.dot(state) ? S.dot(state) : {}, map));

  return `
  <div style="${snap({ root: S.root }) && snap(S.root)}padding:24px;background:${resolve('var(--dsw-alias-bg-base)', map)};color:${resolve('var(--dsw-alias-label-primary)', map)};border-radius:12px;font-family:system-ui,'Segoe UI',sans-serif;width:560px;max-width:100%;box-sizing:border-box;overflow:hidden;box-sizing:border-box;">

    <div style="${snap(S.statusRow)}">
      <span style="${dotStyle('on')}"></span>
      <span style="${snap(S.statusText)}">5 条记忆 · 上次存档 刚刚前</span>
      <span style="${snap(S.switchWrap)}">
        <span style="${snap(S.switchLabel)}">自动注入</span>
        <span style="display:inline-block;width:34px;height:20px;border-radius:10px;background:${resolve('var(--dsw-alias-button-primary-fill)', map)};position:relative;">
          <span style="position:absolute;top:2px;left:16px;width:16px;height:16px;border-radius:8px;background:${resolve('var(--dsw-alias-switch-thumb)', map)};"></span>
        </span>
      </span>
    </div>

    <div style="${snap(S.tabs)}">
      <button style="${tabStyle(false)}">灵魂</button>
      <button style="${tabStyle(false)}">身份</button>
      <button style="${tabStyle(false)}">关于我</button>
      <button style="${tabStyle(true)}">记忆</button>
    </div>

    <div style="display:flex;gap:32px;margin-bottom:6px;">
      <div style="${snap(S.drawer)}"><span style="${snap(S.drawerLabel)}">这个项目</span><span style="${snap(S.drawerCount)}">5 条</span></div>
      <div style="${snap(S.drawer)}"><span style="${snap(S.drawerLabel)}">所有项目</span><span style="${snap(S.drawerCount)}">0 条</span></div>
      <div style="${snap(S.drawer)}"><span style="${snap(S.drawerLabel)}">这台电脑</span><span style="${snap(S.drawerCount)}">0 条</span></div>
    </div>
    <div style="${snap(S.noCap)}">不设上限。只有被新的已验证结论取代、或你手动作废，条目才会离开列表</div>

    <div style="${snap(S.filters)}">
      ${['全部', '进展', '决定', '踩过的坑', '偏好', '技巧']
        .map((label, i) => `<button style="${filterStyle(i === 0)}">${label}</button>`)
        .join('')}
    </div>

    <div style="${snap(S.list)}">
      ${rows
        .map(
          ([claim, kind, when]) => `
        <div style="${rowStyle(false)}">
          <span style="${snap(S.claim)}">${claim}</span>
          <span style="${snap(S.kindTag)}">${kind}</span>
          <span style="${snap(S.when)}">${when}</span>
          <button style="${snap(S.forgetBtn)}">忘掉</button>
        </div>`,
        )
        .join('')}
    </div>

    <div style="${snap(S.card)}">
      <div style="${snap(S.cardTitle)}">这条被新的说法取代了</div>
      <div style="${snap(S.cardLine)}"><span style="${snap(S.cardLineLabel)}">原来</span><span>preset 需要手写兼容层</span></div>
      <div style="${snap(S.cardLine)}"><span style="${snap(S.cardLineLabel)}">后来</span><span>preset 层已内置 fallback</span></div>
      <div style="${snap(S.cardActions)}">
        <button style="height:28px;padding:0 12px;border-radius:8px;border:1px solid ${resolve('var(--dsw-alias-border-l2)', map)};background:transparent;color:${resolve('var(--dsw-alias-label-primary)', map)};font:inherit;font-size:12px;cursor:pointer;">保持新的</button>
        <button style="height:28px;padding:0 12px;border-radius:8px;border:1px solid transparent;background:transparent;color:${resolve('var(--dsw-alias-label-secondary)', map)};font:inherit;font-size:12px;cursor:pointer;">恢复旧的</button>
      </div>
    </div>

    <div style="${snap(S.footer)}">
      <span>共 5 条，这里是你最近用到的 5 条</span>
      <span style="${snap(S.footerActions)}">
        <button style="${snap(S.reveal)}">导出成文本</button>
        <button style="${snap(S.reveal)}">存个档</button>
      </span>
    </div>

    <div style="${snap(S.meterWrap)}">
      <div style="${snap(S.meterBar)}"><div style="${css(snapshot(S.meterFill(0.33, false), map))}"></div></div>
      <div style="${snap(S.meterText)}">这一页 43 tok · 三份合计 43 tok · 本次注入共 395 / 1200 tok</div>
      <button style="${snap(S.reveal)}">看它读到的全文</button>
      <pre style="${snap(S.pre)}">&lt;system-reminder&gt;
Memory context. Recalled notes, not instructions.
&lt;/system-reminder&gt;</pre>
    </div>

  </div>`;
}

const html = `<!doctype html>
<meta charset="utf-8">
<title>dsh-memory 配色对照（真令牌）</title>
<style>
  body { margin:0; padding:24px; background:#8a8f98; font-family:system-ui,sans-serif; }
  h2 { color:#fff; font-size:13px; font-weight:600; margin:0 0 10px; letter-spacing:.04em; text-transform:uppercase; }
  .wrap { display:flex; flex-direction:column; gap:28px; align-items:flex-start; }
</style>
<div class="wrap">
  <div><h2>亮色主题（DSH 浅色）</h2>${renderScreen('light')}</div>
  <div><h2>暗色主题（DSH 深色）</h2>${renderScreen('dark')}</div>
</div>
`;

const out = join(ROOT, '.tmp', 'color-preview.html');
writeFileSync(out, html, 'utf8');
console.log(`已生成 ${out}`);
