// 按钮预览：把 Btn / Toggle 的真实配色规则在两套主题下并排渲染，
// 用于检查「保存」这类主按钮文字在暗色主题里的可见性。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const THEME = join(
  'D:\\', 'Program Files', 'DeepSeek Harness', 'resources', 'app', 'dsh',
  'node_modules', '@deepseek-ai', 'dsh-client-ui-theme', 'lib', 'client.js',
);

const theme = readFileSync(THEME, 'utf8');
const lightBlock = theme.slice(theme.indexOf('body{--dsw-alias-bg-base:'));
const lightVars = lightBlock.slice(0, lightBlock.indexOf('}') + 1);
const darkStart = theme.indexOf('body[data-ds-dark-theme]{--dsw-alias-bg-base:');
const darkVars = theme.slice(darkStart, theme.indexOf('}', darkStart) + 1);
const statics = theme.slice(0, theme.indexOf('body{--dsw-alias-bg-base:'));

/** @param {string} text @returns {Record<string,string>} */
function vars(text) {
  const out = {};
  for (const m of text.matchAll(/(--dsw-[a-z0-9-]+):([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const base = vars(statics);
const light = { ...base, ...vars(lightVars) };
const dark = { ...base, ...vars(darkVars) };

/**
 * 递归解 var()。
 * @param {string} value
 * @param {Record<string,string>} map
 * @param {number} [d]
 * @returns {string}
 */
function res(value, map, d = 0) {
  if (d > 10 || typeof value !== 'string') return value;
  const m = /^var\((--dsw-[a-z0-9-]+)\)$/.exec(value.trim());
  if (!m) return value;
  const next = map[m[1]];
  return next === undefined ? value : res(next, map, d + 1);
}

/**
 * @param {Record<string,string>} map
 * @param {string} label
 */
function screen(map, label) {
  const g = (n) => res(`var(${n})`, map);
  const fill = g('--dsw-alias-button-primary-fill');
  const onFill = g('--dsw-alias-label-primary-inverted');
  const onColor = g('--dsw-alias-label-on-color');
  const bg = g('--dsw-alias-bg-base');
  const label1 = g('--dsw-alias-label-primary');
  const label2 = g('--dsw-alias-label-secondary');
  const border2 = g('--dsw-alias-border-l2');
  const hover = g('--dsw-alias-interactive-bg-hover');

  return `
  <div style="background:${bg};padding:24px;border-radius:12px;font-family:system-ui,'Segoe UI',sans-serif;width:520px;box-sizing:border-box;color:${label1};">
    <div style="font-size:12px;color:${label2};margin-bottom:16px;">${label}</div>

    <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px;">
      <button style="appearance:none;font:inherit;font-size:12px;height:32px;padding:0 14px;border-radius:8px;border:1px solid ${fill};background:${fill};color:${onFill};cursor:pointer;">保存</button>
      <button style="appearance:none;font:inherit;font-size:12px;height:32px;padding:0 14px;border-radius:8px;border:1px solid ${border2};background:transparent;color:${label1};cursor:pointer;">清空</button>
      <button style="appearance:none;font:inherit;font-size:12px;height:32px;padding:0 14px;border-radius:8px;border:1px solid transparent;background:transparent;color:${label2};cursor:pointer;">恢复旧的</button>
      <span style="display:inline-block;width:36px;height:20px;border-radius:10px;background:${fill};position:relative;">
        <span style="position:absolute;top:2px;left:18px;width:16px;height:16px;border-radius:8px;background:${g('--dsw-alias-switch-thumb')};"></span>
      </span>
      <span style="display:inline-block;width:36px;height:20px;border-radius:10px;background:${g('--dsw-alias-border-l3')};position:relative;">
        <span style="position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:8px;background:${g('--dsw-alias-switch-thumb')};"></span>
      </span>
      <span style="display:inline-block;width:36px;height:20px;border-radius:10px;background:${fill};position:relative;opacity:.45;">
        <span style="position:absolute;top:2px;left:18px;width:16px;height:16px;border-radius:8px;background:${g('--dsw-alias-switch-thumb')};"></span>
      </span>
    </div>

    <div style="display:flex;gap:8px;margin-bottom:20px;">
      <span style="display:inline-flex;height:32px;align-items:center;padding:0 14px;border-radius:8px;background:${hover};color:${label1};font-size:12px;">hover 态</span>
      <span style="display:inline-flex;height:32px;align-items:center;padding:0 14px;border-radius:8px;border:1px solid ${border2};color:${label1};font-size:12px;">outline</span>
    </div>

    <div style="font-size:11px;line-height:1.9;font-family:ui-monospace,monospace;color:${label2};">
      fill        = ${fill}<br>
      label-invert= ${onFill}   ← 实际用的<br>
      label-on-color = ${onColor}  ← 上一版误用（盲区在这里）<br>
      对比判定 = ${contrastNote(fill, onFill)}
    </div>
  </div>`;
}

/**
 * 极简亮度判断：只用于"是否同色系"的粗判。
 * @param {string} a
 * @param {string} b
 * @returns {string}
 */
function contrastNote(a, b) {
  const pa = hex(a);
  const pb = hex(b);
  if (!pa || !pb) return '（无法解析）';
  const la = lum(pa);
  const lb = lum(pb);
  const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  const ok = ratio >= 4.5 ? '通过' : '不足';
  return `对比 ${ratio.toFixed(2)}:1 → ${ok}`;
}

/** @param {string} s */
function hex(s) {
  const m = /^#([0-9a-f]{6})$/i.exec(s.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** @param {number[]} rgb */
function lum(rgb) {
  const f = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}

const html = `<!doctype html><meta charset="utf-8"><title>按钮配色对照</title>
<style>body{margin:0;padding:24px;background:#8a8f98;font-family:system-ui;display:flex;flex-direction:column;gap:20px;align-items:flex-start;}</style>
${screen(light, '亮色主题 —— 深墨填充 + 白字')}
${screen(dark, '暗色主题 —— 近白填充 + 深字（上一版这里白字压白底）')}
`;

const out = join(ROOT, '.tmp', 'buttons.html');
writeFileSync(out, html, 'utf8');
console.log('已生成', out);
