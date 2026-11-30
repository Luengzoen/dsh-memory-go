// Client 面加载测试：用伪 __ModuleLoader__ 把 client.js 跑起来。
//
// 验证的是「这个 bundle 能不能被浏览器侧的加载器吃下去」：
//   - 只 require 平台基线模块表里的东西（react 及其子路径）；
//   - 导出的对象带 inject + apply，且 apply 不会抛；
//   - 注册的 slot 形状符合 settings.section 的契约；
//   - 所有可见文案里没有禁用词。

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { PROJECT_ROOT } from './_sandbox.js';

const CLIENT_PATH = join(PROJECT_ROOT, 'plugin', 'client', 'client.js');

/**
 * 定位 DSH 主题包里的 client.js。
 *
 * 顺序：DSH_THEME_PATH 直接给文件 → DSH_CHECKOUT 给 checkout 根 → 仓库祖先及其
 * resources/app/dsh → 各环境变量给出的安装根 → 各盘符下的 Program Files 与
 * 用户程序目录。都找不到返回空串，调用方显式 skip。
 *
 * @returns {string}
 */
function themeClientPath() {
  /** @type {string[]} */
  const candidates = [];
  const direct = process.env.DSH_THEME_PATH;
  if (direct) candidates.push(direct);

  /** @type {string[]} */
  const roots = [];
  if (process.env.DSH_CHECKOUT) roots.push(process.env.DSH_CHECKOUT);
  let dir = PROJECT_ROOT;
  for (let i = 0; i < 8; i += 1) {
    roots.push(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // DSH 装在仓库之外时：从每个祖先再探一层 resources/app/dsh
  for (const root of [...roots]) {
    roots.push(join(root, 'resources', 'app', 'dsh'));
  }

  /** @type {string[]} */
  const bases = [];
  for (const key of ['LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'ProgramFiles', 'ProgramW6432']) {
    const value = process.env[key];
    if (value) bases.push(value);
  }
  // 非系统盘安装：枚举存在的盘符下的常见安装根，不依赖具体盘符
  for (const letter of 'CDEFGHIJ') {
    bases.push(`${letter}:\\Program Files`);
    bases.push(`${letter}:\\Program Files (x86)`);
  }
  for (const base of bases) {
    roots.push(join(base, 'DeepSeek Harness', 'resources', 'app', 'dsh'));
  }

  for (const root of roots) {
    candidates.push(
      join(root, 'node_modules', '@deepseek-ai', 'dsh-client-ui-theme', 'lib', 'client.js'),
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

/**
 * 在伪浏览器环境里加载 client bundle。
 *
 * @returns {{exports: any, requires: string[], slots: any[], locales: any[], effects: number}}
 */
function loadClientBundle() {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  /** @type {string[]} */
  const requires = [];
  /** @type {any[]} */
  const slots = [];
  /** @type {any[]} */
  const locales = [];
  let effects = 0;

  // 极简 React 替身：只要 createElement 能返回可断言的描述对象
  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'anon') : type,
    props: props ?? {},
    children,
  });
  const React = { createElement, Fragment: 'Fragment', useState: (v) => [typeof v === 'function' ? v() : v, () => {}], useEffect() {}, useCallback: (f) => f, useRef: () => ({ current: null }) };

  const SEED = {
    react: React,
    'react/jsx-runtime': { jsx: createElement, jsxs: createElement },
    'react-dom': {},
    'react-dom/client': {},
  };

  /** @type {any} */
  let captured = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(reg) {
          captured = reg;
          const module = { exports: {} };
          const require = (spec) => {
            requires.push(spec);
            if (!(spec in SEED)) {
              throw new Error(`client-modules: require("${spec}") missed the module table`);
            }
            return SEED[spec];
          };
          module.exports = reg.factory(require);
          return module.exports;
        },
      },
    },
    document: { createElement: () => ({ style: {}, dataset: {}, append() {}, remove() {} }), head: { append() {} }, addEventListener() {}, removeEventListener() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    console,
    setTimeout,
    clearTimeout,
  };

  // 在一个把 window/document 暴露成全局的上下文里执行
  const fn = new Function(
    'window',
    'document',
    'fetch',
    'console',
    'setTimeout',
    'clearTimeout',
    `${source}\nreturn window.__ModuleLoader__;`,
  );
  fn(sandbox.window, sandbox.document, sandbox.fetch, console, setTimeout, clearTimeout);

  assert.ok(captured, 'client.js 没有调用 window.__ModuleLoader__.load');

  // 跑一遍 apply
  const ctx = {
    effect(fnIn) {
      effects += 1;
      return fnIn();
    },
    locale: {
      register(ns, dicts) {
        locales.push({ ns, dicts });
        return () => {};
      },
      bind: (ns) => (key, params) => {
        const dict = locales.find((l) => l.ns === ns)?.dicts?.zh ?? {};
        let out = dict[key] ?? key;
        if (params) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
        return out;
      },
    },
    slots: {
      inject(key, cb) {
        const dispose = cb();
        return typeof dispose === 'function' ? dispose : () => {};
      },
      register(options, component) {
        slots.push({ options, component });
        return () => {};
      },
    },
  };

  const plugin = captured.factory((spec) => {
    requires.push(spec);
    if (!(spec in SEED)) throw new Error(`missed module table: ${spec}`);
    return SEED[spec];
  });
  plugin.apply(ctx);

  return { exports: plugin, requires, slots, locales, effects };
}

test('不许有硬编码颜色（暗色主题下会变成深底深字）', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  // 去掉注释再查，注释里举例不算
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  /** @type {string[]} */
  const found = [];

  // #rgb / #rrggbb / #rrggbbaa
  for (const m of code.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) found.push(m[0]);
  // rgb() / rgba() / hsl() 字面量
  for (const m of code.matchAll(/\b(?:rgba?|hsla?)\s*\([^)]*\)/g)) found.push(m[0]);
  // CSS 颜色关键字（在这些位置上出现一律算硬编码）
  for (const m of code.matchAll(/:\s*'(white|black|red|blue|green|gray|grey|silver|#fff|#000)'/gi)) {
    found.push(m[0]);
  }

  assert.deepEqual(found, [], `client.js 里出现硬编码颜色：${found.join(', ')}`);
});

test('用到的每个设计令牌都真实存在于 DSH 主题里', (t) => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const themePath = themeClientPath();
  if (themePath === '') {
    t.skip('未找到 DSH 主题包：设置 DSH_THEME_PATH 或 DSH_CHECKOUT 后再跑');
    return;
  }

  let themeSource;
  try {
    themeSource = readFileSync(themePath, 'utf8');
  } catch {
    return;
  }

  const defined = new Set([...themeSource.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]));

  /** @type {Set<string>} */
  const used = new Set();
  for (const m of source.matchAll(/v\('([a-z0-9-]+)'\)/g)) used.add(`--dsw-${m[1]}`);
  for (const m of source.matchAll(/var\(--dsw-([a-z0-9-]+)\)/g)) used.add(`--dsw-${m[1]}`);

  assert.ok(used.size > 20, `只用到 ${used.size} 个令牌，样式层是不是退化了`);
  const missing = [...used].filter((t) => !defined.has(t));
  assert.deepEqual(missing, [], `这些令牌主题里没有：${missing.join(', ')}`);
});

test('每个颜色令牌在亮色与暗色两套主题下都解析得到具体值', (t) => {
  const themePath = themeClientPath();
  if (themePath === '') {
    t.skip('未找到 DSH 主题包：设置 DSH_THEME_PATH 或 DSH_CHECKOUT 后再跑');
    return;
  }
  let txt;
  try {
    txt = readFileSync(themePath, 'utf8');
  } catch {
    return;
  }

  const lightStart = txt.indexOf('body{--dsw-alias-bg-base:');
  const light = txt.slice(lightStart, txt.indexOf('}', lightStart));
  const darkStart = txt.indexOf('body[data-ds-dark-theme]{--dsw-alias-bg-base:');
  const dark = txt.slice(darkStart, txt.indexOf('}', darkStart));

  const source = readFileSync(CLIENT_PATH, 'utf8');
  /** @type {Set<string>} */
  const used = new Set();
  for (const m of source.matchAll(/v\('([a-z0-9-]+)'\)/g)) used.add(`--dsw-${m[1]}`);
  for (const m of source.matchAll(/var\(--dsw-([a-z0-9-]+)\)/g)) used.add(`--dsw-${m[1]}`);

  /** @type {string[]} */
  const unstyled = [];
  for (const tok of used) {
    if (/font-|radius-|shadow-/.test(tok)) continue; // 非颜色令牌
    const hasLight = new RegExp(`${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`).test(light);
    if (!hasLight) unstyled.push(tok);
  }
  assert.deepEqual(unstyled, [], `这些颜色令牌在亮色主题里没有值（会渲染成透明）：${unstyled.join(', ')}`);

  // 暗色可以继承亮色，但 label 系必须有暗色覆盖，否则就是深底深字
  /** @type {string[]} */
  const noDark = [];
  for (const tok of used) {
    if (!/label-|border-l/.test(tok)) continue;
    const has = new RegExp(`${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`).test(dark);
    if (!has) noDark.push(tok);
  }
  assert.deepEqual(noDark, [], `这些文字/边框令牌暗色主题没覆盖，会造成看不清：${noDark.join(', ')}`);
});

test('布局：行内文本不会被压成 0 宽，footer 不会被裁掉', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // claim 必须是可收缩的（flex 1 1 0% + minWidth 0），否则长 claim 会把右侧按钮挤没
  assert.match(source, /claim:\s*\{[\s\S]{0,200}?flex:\s*'1 1 0%'/, 'claim 缺少 flex: 1 1 0%');
  assert.match(source, /claim:\s*\{[\s\S]{0,200}?minWidth:\s*0/, 'claim 缺少 minWidth: 0');

  // 右侧三列必须是定宽 + 不收缩
  assert.match(source, /kindTag:\s*\{[\s\S]{0,260}?flex:\s*'0 0 68px'/, 'kindTag 未定宽');
  assert.match(source, /when:\s*\{[\s\S]{0,260}?flex:\s*'0 0 52px'/, 'when 未定宽');
  assert.match(source, /forgetBtn:\s*\{[\s\S]{0,400}?flex:\s*'0 0 auto'/, 'forgetBtn 会被压缩');

  // footer 的动作组不能被文字挤掉
  assert.match(source, /footerActions:\s*\{[^}]*flex:\s*'0 0 auto'/, 'footerActions 缺少 flex: 0 0 auto');

  // root 必须允许收缩，否则窄面板下整个内容溢出到卡片外
  assert.match(source, /root:\s*\{[\s\S]{0,220}?minWidth:\s*0/, 'root 缺少 minWidth: 0');
  assert.match(source, /root:\s*\{[\s\S]{0,220}?minHeight:\s*0/, 'root 缺少 minHeight: 0');
});

test('布局：行内元素都排得下（按最小可用宽度算）', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  // 从样式里取定宽值，验证三者之和 + gap 不会吃掉整个面板
  const kindW = Number(/kindTag:\s*\{[\s\S]{0,260}?width:\s*(\d+)/.exec(source)?.[1]);
  const whenW = Number(/when:\s*\{[\s\S]{0,260}?width:\s*(\d+)/.exec(source)?.[1]);
  assert.ok(Number.isFinite(kindW) && kindW > 0, '取不到 kindTag 宽度');
  assert.ok(Number.isFinite(whenW) && whenW > 0, '取不到 when 宽度');

  const gapTotal = 12 * 3; // row 里三个 gap
  const forgetMin = 48; // 「忘掉」按钮的最小可读宽度
  const NARROW = 420; // 设置面板在窄窗口下的可用宽度
  const claimMin = 80; // claim 至少留这么多给结论文字
  const used = kindW + whenW + forgetMin + gapTotal + claimMin;
  assert.ok(
    used <= NARROW,
    `窄面板 ${NARROW}px 下排不下：定宽 ${kindW}+${whenW}+按钮 ${forgetMin}+间距 ${gapTotal}+结论 ${claimMin} = ${used}px`,
  );
});

test('★ 主按钮文字必须用会翻转的令牌，不能用恒白的 label-on-color', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 选色依据：暗色下 button-primary-fill = brand-primary = bluish-50（#f9fafb，近白），
  // label-on-color 两套主题恒为 #fff；label-primary-inverted 会翻转（亮 #fff / 暗 #353638）。
  const btnBlock = /function Btn\(\{[\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(btnBlock, '找不到 Btn 组件');

  assert.match(
    btnBlock,
    /color:\s*v\('alias-label-primary-inverted'\)|color:\s*'var\(--dsw-alias-label-primary-inverted\)'/,
    '主按钮的文字色必须是 label-primary-inverted',
  );
  assert.doesNotMatch(
    btnBlock,
    /color:\s*v\('alias-label-on-color'\)|color:\s*'var\(--dsw-alias-label-on-color\)'/,
    '主按钮不许用 label-on-color：它恒为白，暗色下会被近白填充吞掉',
  );
});

test('★ 主按钮在暗色主题下确实达到 4.5:1 对比（用真实主题值算）', (t) => {
  const themePath = themeClientPath();
  if (themePath === '') {
    t.skip('未找到 DSH 主题包：设置 DSH_THEME_PATH 或 DSH_CHECKOUT 后再跑');
    return;
  }
  let txt;
  try {
    txt = readFileSync(themePath, 'utf8');
  } catch {
    return;
  }

  const statics = txt.slice(0, txt.indexOf('body{--dsw-alias-bg-base:'));
  const lightBlock = txt.slice(txt.indexOf('body{--dsw-alias-bg-base:'));
  const light = lightBlock.slice(0, lightBlock.indexOf('}') + 1);
  const darkStart = txt.indexOf('body[data-ds-dark-theme]{--dsw-alias-bg-base:');
  const dark = txt.slice(darkStart, txt.indexOf('}', darkStart) + 1);

  /** @param {string} text */
  const vars = (text) => {
    /** @type {Record<string,string>} */
    const out = {};
    for (const m of text.matchAll(/(--dsw-[a-z0-9-]+):([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  };
  const base = vars(statics);
  const lightMap = { ...base, ...vars(light) };
  const darkMap = { ...base, ...vars(dark) };

  /**
   * @param {string} v
   * @param {Record<string,string>} map
   * @param {number} [d]
   * @returns {string}
   */
  const resolve = (v2, map, d = 0) => {
    if (d > 10) return v2;
    const m = /^var\((--dsw-[a-z0-9-]+)\)$/.exec(String(v2).trim());
    if (!m) return v2;
    return map[m[1]] === undefined ? v2 : resolve(map[m[1]], map, d + 1);
  };

  /** @param {string} s */
  const rgb = (s) => {
    const t = String(s).trim();
    // 支持 #fff / #ffffff
    const m3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(t);
    if (m3) return [parseInt(m3[1] + m3[1], 16), parseInt(m3[2] + m3[2], 16), parseInt(m3[3] + m3[3], 16)];
    const m6 = /^#([0-9a-f]{6})$/i.exec(t);
    if (!m6) return null;
    const n = parseInt(m6[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  /** @param {number[]} c */
  const lum = (c) => {
    const f = (x) => {
      const v = x / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };

  /** @param {Record<string,string>} map @param {string} name */
  const pair = (map, name) => [resolve(`var(${name})`, map), name];

  for (const [label, map] of [
    ['亮色', lightMap],
    ['暗色', darkMap],
  ]) {
    const fill = resolve('var(--dsw-alias-button-primary-fill)', map);
    const ink = resolve('var(--dsw-alias-label-primary-inverted)', map);
    const a = rgb(fill);
    const b = rgb(ink);
    assert.ok(a, `${label}：填充分辨不出色值 ${fill}`);
    assert.ok(b, `${label}：文字分辨不出色值 ${ink}`);
    const la = lum(/** @type {number[]} */ (a));
    const lb = lum(/** @type {number[]} */ (b));
    const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    assert.ok(
      ratio >= 4.5,
      `${label}主题下主按钮对比只有 ${ratio.toFixed(2)}:1（填充 ${fill} / 文字 ${ink}），低于 4.5`,
    );
  }
});

test('★ 首帧未加载时不许画成「0 条 / 空列表」', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 状态行必须区分 loading 与空
  const statusBlock = /function StatusRow\([\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(statusBlock, '找不到 StatusRow');
  assert.match(statusBlock, /loading/, 'StatusRow 必须接 loading 参数');
  assert.match(
    statusBlock,
    /state === 'loading'[\s\S]{0,80}t\('loading'\)/,
    "StatusRow 在 loading 态必须显示 t('loading')，不能掉进「还没有记忆」",
  );
  // 关键：loading 判定必须排在 error/off/empty 之前
  const loadingIdx = statusBlock.indexOf("state === 'loading'");
  const emptyIdx = statusBlock.indexOf("total === 0");
  assert.ok(loadingIdx > 0 && emptyIdx > 0, '找不到关键分支');
  assert.ok(loadingIdx < emptyIdx, 'loading 分支必须排在 total === 0 之前，否则首帧会先判空');

  // 记忆页（三层树）：抽屉计数与左树都要有 loading 分支
  const memBlock = /function MemoryTab\([\s\S]*?h\(\s*'div',\s*\{\s*style: S\.footer/.exec(source)?.[0];
  assert.ok(memBlock, '找不到 MemoryTab');
  assert.match(memBlock, /treeLoading/, 'MemoryTab 必须接 treeLoading 参数');
  assert.match(memBlock, /showCount\s*=/, '计数必须经 showCount，不能在 loading 时直接写 0');
  assert.match(
    memBlock,
    /showCount[\s\S]{0,200}?loading \|\| treeLoading \? t\('loadingShort'\)/,
    'showCount 在 loading 时必须给占位符，不能画 0',
  );
  // 左树：loading 优先于"树是空的"
  assert.match(
    memBlock,
    /treeLoading[\s\S]{0,80}\? h\('div', \{ style: S\.treeEmpty \}, t\('loading'\)\)[\s\S]{0,120}: branches\.length === 0/,
    '左树结构应是：treeLoading ? 加载中 : (branches.length === 0 ? 空态 : 树)',
  );
  // 右侧：branchLoading 优先于"这一支是空的"
  assert.match(
    memBlock,
    /branchLoading[\s\S]{0,80}\? h\('div', \{ style: S\.treeEmpty \}, t\('loading'\)\)/,
    '右侧在 branchLoading 时必须先判 loading',
  );
});

test('★ 真有数据时不会被误判成 loading', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  // loading 只在 data 缺失或显式 loading 时成立，data 到手后必须落到真实态
  const statusBlock = /function StatusRow\([\s\S]*?\n    \}/.exec(source)?.[0];
  assert.match(
    statusBlock,
    /loading\s*\?\s*'loading'\s*:\s*\(data\?\.state \?\? 'error'\)/,
    'state 必须由 loading 优先决定，其余情况回落到 data.state',
  );
});

test('★ 界面文案克制：不解释、不复述、不堆辅助说明', () => {
  const { locales } = loadClientBundle();
  const dict = locales.find((l) => l.ns === 'settings.memory').dicts.zh;

  // 规则：让布局承担传达，别用文字解释"这一页在干什么"。
  // 判据是可机检的：一句话里出现两个以上分句 + 解释性连接词，就是辅助说明。
  const explainy = [
    /，.*[。！]/,
    /(每次会话|值得留的|随时可以|会自动|管用|不必|记得|意思是)/,
    /^(这|那)(一|个)(页|块|里)/,
  ];

  /** @type {string[]} */
  const offenders = [];
  // 只查"说明性"字段，标签与动作保持简短是另一条（下面单独断言）
  const hintKeys = Object.keys(dict).filter((k) => /hint|noCap|pausedHint|listEmpty|empty|meterEmpty/i.test(k));
  for (const k of hintKeys) {
    const v = String(dict[k] ?? '');
    if (v === '') continue;
    for (const re of explainy) {
      if (re.test(v)) {
        offenders.push(`${k} = ${JSON.stringify(v)}（命中 ${re}）`);
        break;
      }
    }
  }
  assert.deepEqual(offenders, [], `这些文案在解释而不是传达：\n${offenders.join('\n')}`);

  // 字典里不该有 noCap 与 pausedHint
  assert.equal(Object.hasOwn(dict, 'noCap'), false, 'noCap 那段解释已删除，不要加回来');
  assert.equal(Object.hasOwn(dict, 'pausedHint'), false, 'pausedHint 与状态行重复，不要加回来');
});

test('★ 按钮与标签必须短：≤ 8 个字，且不带句号', () => {
  const { locales } = loadClientBundle();
  const dict = locales.find((l) => l.ns === 'settings.memory').dicts.zh;

  const labelKeys = ['clear', 'save', 'forget', 'forgotten', 'exportText', 'snapshot', 'keepNew', 'restoreOld', 'retry', 'toggle', 'projectLabel', 'debug'];
  for (const k of labelKeys) {
    const v = String(dict[k] ?? '');
    assert.ok(v.length > 0, `${k} 不该为空`);
    assert.ok([...v].length <= 8, `${k} = "${v}" 有 ${[...v].length} 字，按钮标签要更短`);
    assert.doesNotMatch(v, /[。！？]$/, `${k} = "${v}" 结尾不要标点`);
  }

  // tab 名也要短
  for (const k of ['tabSoul', 'tabIdentity', 'tabUser', 'tabMemory']) {
    const v = String(dict[k] ?? '');
    assert.ok([...v].length <= 4, `${k} = "${v}" 太长`);
  }
});

test('bundle 只 require 平台基线模块表里的东西', () => {  const { requires } = loadClientBundle();
  const ALLOWED = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']);
  for (const spec of requires) {
    assert.ok(ALLOWED.has(spec), `require("${spec}") 不在基线模块表里（会运行时抛错）`);
  }
  // 官方作者指南劝阻跨包 require @deepseek-ai/*，这里断言它一个都没有
  assert.equal(requires.some((s) => s.startsWith('@deepseek-ai/')), false, '不许 require @deepseek-ai/*');
});

test('导出形态：带 inject 与 apply，apply 不抛', () => {
  const { exports } = loadClientBundle();
  assert.equal(typeof exports.apply, 'function');
  assert.ok(Array.isArray(exports.inject));
  assert.ok(exports.inject.includes('slots'));
  assert.ok(exports.inject.includes('locale'));
});

test('注册了 settings.section，id / order / locale / label 齐全', () => {
  const { slots } = loadClientBundle();
  const section = slots.find((s) => s.options?.name === 'settings.section');
  assert.ok(section, '没有注册 settings.section');
  assert.equal(section.options.id, 'memory-system');
  assert.equal(section.options.order, 55);
  assert.equal(section.options.locale, 'settings.memory');
  assert.equal(typeof section.options.label, 'function');
  assert.equal(section.options.label(), '记忆系统');
  assert.equal(typeof section.component, 'function', '组件缺失');
  // inject 给的 t 能取到词条
  const injected = section.options.inject();
  assert.equal(typeof injected.t, 'function');
  assert.equal(injected.t('nav'), '记忆系统');
});

test('导航图标与 section 同 id（配对要求）', () => {
  const { slots } = loadClientBundle();
  const icon = slots.find((s) => s.options?.name === 'settings.section.icon');
  if (!icon) return; // 没有这个 slot 时允许缺
  assert.equal(icon.options.id, 'memory-system', 'icon 的 id 必须与 section 一致');
});

test('locale 字典经 ctx.locale.register 注册，含 zh 与 en', () => {
  const { locales } = loadClientBundle();
  const reg = locales.find((l) => l.ns === 'settings.memory');
  assert.ok(reg, '没有注册 settings.memory 字典');
  assert.ok(reg.dicts.zh, '缺 zh');
  assert.ok(reg.dicts.en, '缺 en');
  // 关键文案都在
  for (const key of ['nav', 'toggle', 'tabSoul', 'tabIdentity', 'tabUser', 'tabMemory', 'forget', 'save', 'clear']) {
    assert.equal(typeof reg.dicts.zh[key], 'string', `zh 缺 ${key}`);
    assert.equal(typeof reg.dicts.en[key], 'string', `en 缺 ${key}`);
  }
});

test('可见文案里没有禁用词', () => {
  const { locales } = loadClientBundle();
  const dict = locales.find((l) => l.ns === 'settings.memory').dicts.zh;
  const values = Object.values(dict).filter((v) => typeof v === 'string').join('\n');
  // 禁用词只针对面向用户的文案；navigator/context 这类单词不算
  const banned = [
    /\bscope\b/i, /\bglobal\b/i, /\blocal\b/i, /\bproject\b/i, /\btoken\b/i,
    /\bsupersedes\b/i, /\bdisputed\b/i, /\bactive\b/i, /\bstale\b/i, /\bhits\b/i,
    /待裁决/, /注入预算/, /\bepisode\b/i,
  ];
  for (const re of banned) {
    assert.equal(re.test(values), false, `文案里出现了禁用词 ${re}`);
  }
});

test('★ 主界面不出现底层指标与内部报错（只在调试开关下出现）', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 状态行只给一句人话，不带 reason 原文
  assert.doesNotMatch(
    source,
    /format\(t\('unavailable'\),\s*\{\s*reason/,
    "unavailable 不该拼接底层 reason：主界面只报「不可用」",
  );

  // 原始异常信息只进调试视图
  const mainCallSites = source.match(/setError\(err instanceof Error \? err\.message[^)]*\)/g) ?? [];
  assert.ok(mainCallSites.length > 0, '错误应被收进 setError');
  assert.match(source, /t\('opFailed'\)/, '主界面的失败提示要用人话');
  assert.match(source, /function DebugPanel/, '调试视图组件缺失');
  assert.match(source, /debug\s*\?\s*h\(DebugPanel/, '调试视图必须挂在 debug 开关下');
  assert.match(source, /error && !debug/, '主界面的报错行在调试模式下要让位给调试视图');
});

test('★ 没有兜底式小字说明与 tooltip 技术解释', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { locales } = loadClientBundle();
  const dict = locales.find((l) => l.ns === 'settings.memory').dicts.zh;
  const values = Object.values(dict).filter((v) => typeof v === 'string').join('\n');

  // 空态与页脚不再复述同一条信息
  assert.equal(Object.hasOwn(dict, 'meter'), false, 'meter 那段底层计量文案不该回到主界面');
  assert.equal(Object.hasOwn(dict, 'overLimit'), false, 'overLimit 是在解释实现限制');
  assert.equal(Object.hasOwn(dict, 'hint'), false, 'hint 是兜底式说明');

  // 文案里不解释实现原因
  assert.doesNotMatch(values, /因为|原因是|由于|会导致|否则会/, '界面文案不许解释技术原因');
  assert.doesNotMatch(values, /\btoken\b|\bL1\b|\bL2\b|\bL3\b/, '界面不许出现层级与计价术语');

  // 主界面不渲染 meterBar / meterFill 这类底层计量可视化
  assert.doesNotMatch(source, /meterBar|meterFill/, '底层计量条不属于用户界面');
});

test('roster：组件渲染不抛（用替身 React 走一遍四个 tab）', () => {
  const { slots } = loadClientBundle();
  const section = slots.find((s) => s.options?.name === 'settings.section');
  const Component = section.component;
  const injected = section.options.inject();

  // 替身 React 的 useState 不触发重渲染，只验证首次渲染不抛
  const tree = Component({ ...injected });
  assert.ok(tree, '组件返回空');
  assert.equal(typeof tree, 'object');
});

test('★ 注册了 conversation.view「记忆」，落在轨迹之后', () => {
  const { slots, locales } = loadClientBundle();
  const view = slots.find((s) => s.options?.name === 'conversation.view');
  assert.ok(view, '没有注册 conversation.view（会话顶部不会出现「记忆」tab）');
  assert.equal(view.options.id, 'memory-browse');
  // chat=0 / trajectory=10 / 我们 20 / stats=40，order 必须卡在轨迹之后
  assert.equal(view.options.order, 20, 'order 决定 tab 位置，必须大于轨迹的 10');
  assert.equal(view.options.locale, 'settings.memory');
  assert.equal(typeof view.options.label, 'function');
  assert.equal(view.options.label(), '记忆');
  assert.equal(typeof view.component, 'function');

  // 用同一份字典断言，避免与 label 脱钩
  const dict = locales.find((l) => l.ns === 'settings.memory').dicts.zh;
  assert.equal(dict.browseTab, '记忆');
});

test('★ 巡检首帧不预取数据：只拉库清单，且按会话要项目', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(block, '找不到 BrowseTab');

  // 进页只发一个 browse.databases；表清单要点开库才拉，行要点表才拉
  const firstEffect = /React\.useEffect\(\(\) => \{[\s\S]*?\}, \[sessionId\]\);/.exec(block)?.[0];
  assert.ok(firstEffect, '找不到首次挂载的 effect');
  assert.match(firstEffect, /rpc\('browse\.databases'/, '首次挂载必须拉库清单');
  assert.match(firstEffect, /sessionId/, '库清单请求必须带会话身份，否则会读到默认项目的库');
  assert.doesNotMatch(firstEffect, /browse\.page/, '首次挂载不许预取任何行');
  assert.doesNotMatch(firstEffect, /browse\.tables/, '首次挂载不许预取表清单');

  // 表清单只在缓存里没有时才拉（每库一次）
  assert.match(block, /!browseCache\.tables\.has\(db\)/, '表清单必须查缓存');

  // 行只在选中表且缓存为空时拉
  assert.match(block, /if \(slot\.data\) \{[\s\S]{0,300}?return;/, '已有缓存时选表不许重新取数');
});

test('★ 巡检的每个请求都带会话身份（串台防线）', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(block, '找不到 BrowseTab');

  // 三个 browse RPC 都必须带 sessionId
  for (const method of ['browse.databases', 'browse.tables', 'browse.page']) {
    const call = new RegExp(`rpc\\('${method.replace('.', '\\.')}', \\{([\\s\\S]{0,400}?)\\}\\)`).exec(block);
    assert.ok(call, `找不到 ${method} 调用`);
    assert.match(call[1], /sessionId/, `${method} 必须带 sessionId`);
  }

  // SSE 也必须按会话订阅，否则变更会串到别的项目
  assert.match(block, /subscribeChanges\(\{\s*\n?\s*sessionId/, '变更流必须按会话订阅');
  const sub = /const url = sid === '' \? EVENTS : `\$\{EVENTS\}\?session=\$\{encodeURIComponent\(sid\)\}`;/.exec(source);
  assert.ok(sub, 'SSE 地址必须带 session 查询串');
});

test('★ 只读：客户端没有任何写方法', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  for (const method of ['facts.write', 'facts.forget', 'facts.restore', 'tree.create', 'tree.updateSummary']) {
    // 设置页里存在是允许的，但 BrowseTab 里不许出现
    const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];
    assert.doesNotMatch(block, new RegExp(method.replace('.', '\\.')), `巡检 tab 出现写方法 ${method}`);
  }
  const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];
  const calls = [...block.matchAll(/rpc\('([^']+)'/g)].map((m) => m[1]);
  assert.ok(calls.length >= 3, '至少要有 databases / tables / page 三个调用');
  for (const name of calls) {
    assert.ok(name.startsWith('browse.'), `巡检 tab 只能调 browse.* ，出现了 ${name}`);
  }
});

test('★ 刷新按钮同时做两件事：回第一页 + 重取', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const block = /const onRefresh = \(\) => \{[\s\S]*?\n      \};/.exec(source)?.[0];
  assert.ok(block, '找不到 onRefresh');
  assert.match(block, /slot\.stack = \[null\]/, '刷新必须把锚点栈清回第一页');
  assert.match(block, /fetchPage\(db, table, null\)/, '刷新必须重取首页');
});

test('★ 新写入不顶动窗口：胶囊计数 + 顶行锚点重取', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];

  // 插入/删除只加计数，不重取
  assert.match(block, /event\.op === 'insert'[\s\S]{0,120}?setPending\(/, '插入必须只进胶囊计数');
  // 更新才重取，且用 topAnchor 而不是当前栈顶
  assert.match(block, /const top = slot\.data\?\.topAnchor/, '更新重取必须用窗口顶行锚点');
  // 胶囊点击 = 刷新
  assert.match(block, /style: S\.bCapsule[\s\S]{0,200}?onClick: onRefresh/, '胶囊点一下要回到第一页');
});

test('★ 表格：表头吸顶、列宽可拖、单元格带 title', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  assert.match(source, /bTh:\s*\{[\s\S]{0,220}?position:\s*'sticky'/, '表头必须吸顶');
  assert.match(source, /bTh:\s*\{[\s\S]{0,260}?top:\s*0/, '表头必须在 top:0');
  assert.match(source, /function ColHandle/, '缺列宽拖拽手柄');
  assert.match(source, /cursor:\s*'col-resize'/, '拖拽手柄要有 col-resize 光标');
  assert.match(source, /title:\s*isNull \? '' : text/, '单元格必须带原生 title');
  assert.match(source, /colgroup/, '列宽必须走 colgroup');
});

test('★ 表格两轴内滚：容器占满剩余高度，滚动不落到页面', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 表格容器自己是滚动口，两轴都是 auto
  const wrap = /bTableWrap:\s*\{[\s\S]*?\n      \},/.exec(source)?.[0];
  assert.ok(wrap, '找不到 bTableWrap');
  assert.match(wrap, /overflow:\s*'auto'/, '表格容器必须两轴内滚');
  assert.match(wrap, /flex:\s*'1 1 auto'/, '容器要吃掉剩余高度');
  assert.match(wrap, /minHeight:\s*0/, 'minHeight: 0 才允许内部收缩');

  // 根容器：撑满、裁切、并把输入框高度让出来
  const root = /bRoot:\s*\{[\s\S]*?\n      \},/.exec(source)?.[0];
  assert.ok(root, '找不到 bRoot');
  assert.match(root, /overflow:\s*'hidden'/, '根容器不该整页滚动');
  assert.match(root, /height:\s*'100%'/);
  assert.match(
    root,
    /paddingBottom:\s*'calc\(var\(--dsh-composer-height/,
    '底部要让出浮动输入框的高度，否则最后几行被盖住',
  );

  // 视图必须声明 composer overlay，宿主才会给它一条定高轨道
  assert.match(
    source,
    /'data-conversation-composer-overlay': ''/,
    '没有这个属性，外层是 min-height: auto，内滚动得不到高度',
  );
});

test('★ 滚动条：非原生样式，细滑块、无箭头、颜色走令牌', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  assert.match(source, /function installScrollbarStyle/, '缺滚动条样式注入');
  assert.match(source, /::-webkit-scrollbar-thumb/, '缺滑块样式');
  assert.match(source, /::-webkit-scrollbar-button[\s\S]{0,80}display:\s*none/, '箭头要去掉');
  assert.match(source, /::-webkit-scrollbar\s*\{[\s\S]{0,80}width:\s*10px/, '滚动条要细');

  // 关键：不能同时写 scrollbar-width，否则 Chrome 会忽略 webkit 伪元素
  const css = /const SCROLLBAR_CSS = `([\s\S]*?)`;/.exec(source)?.[1];
  assert.ok(css, '找不到滚动条样式字符串');
  assert.doesNotMatch(css, /scrollbar-width\s*:/, '写了 scrollbar-width 会让 webkit 伪元素失效');
  assert.doesNotMatch(css, /scrollbar-color\s*:/, '同上，标准属性会压掉自定义样式');

  // 滑块颜色来自令牌，不能写字面量
  assert.match(css, /background-color:\s*\$\{T\./, '滑块颜色必须经令牌');
  // 注入的 style 带 data-plugin，卸载时按属性摘除
  assert.match(source, /data-plugin'?,?\s*'dsh-memory-go'/, '注入的样式要能按插件归属摘除');
});

test('★ 一级导航是中文名，不暴露 .db 文件名', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(block, '找不到 BrowseTab');

  // 导航里出现 file.name 就是把 .db 暴露出来了
  assert.doesNotMatch(block, /file\.name/, '一级导航不许渲染库文件名');
  // 一级用 groupLabel，二级才是表名
  assert.match(block, /groupLabel\(t, group\.key\)/, '一级导航必须走中文名映射');
  assert.match(block, /label:\s*tb\.name/, '二级导航才是表名');

  // 映射函数本身
  const fn = /function groupLabel\(t, key\) \{[\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(fn, '找不到 groupLabel');
  assert.match(fn, /groupProject/);
  assert.match(fn, /groupLocal/);
  assert.match(fn, /groupOther/);
});

test('★ 二级选中态：蓝色填充 + 前景色文字，对比够', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const sub = /bSubRow:[\s\S]*?\}\),/.exec(source)?.[0];
  assert.ok(sub, '找不到 bSubRow');
  assert.match(sub, /background:\s*active \? T\.selectFill/, '选中要实心填充');
  assert.match(sub, /color:\s*active \? T\.onSelect/, '选中文字要用前景令牌');
  // 不能再用中性 brand（暗色下和 hover 分不开）
  assert.doesNotMatch(sub, /T\.brand/, '选中态不许用中性 brand');
  // 配方与 DSH 的 ForgeTab 一致
  assert.match(source, /selectFill:\s*'color-mix\(in srgb, var\(--dsw-alias-button-info-fill\) 92%/);
  assert.match(source, /onSelect:\s*'var\(--dsw-alias-label-primary-foreground\)'/);
});

test('★ 导航行有 hover 态，一级与二级都有', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  for (const name of ['bNavRow', 'bSubRow']) {
    const block = new RegExp(`${name}:.*?\\}\\),`, 's').exec(source)?.[0];
    assert.ok(block, `找不到 ${name}`);
    assert.match(block, /hover \? T\.hover/, `${name} 缺 hover 底色`);
  }
  assert.match(source, /function NavRow/, '一级导航行组件缺失');
  assert.match(source, /function SubNavRow/, '二级导航行组件缺失');
});

test('★ 表头只显示列名，不塞类型后缀', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  // 类型后缀会把 rowid 挤成 ro…，一律不显示
  assert.doesNotMatch(source, /bThType/, '表头不该再有类型槽位');
  const th = /h\(\s*'th',[\s\S]{0,700}?ColHandle/.exec(source)?.[0];
  assert.ok(th, '找不到表头渲染');
  assert.doesNotMatch(th, /\.type/, '表头渲染不许引用类型');
});

test('★ 标题行窄了换行，但内部控件各守一行', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const head = /bHead:\s*\{[\s\S]*?\n      \},/.exec(source)?.[0];
  assert.ok(head, '找不到 bHead');
  assert.match(head, /flexWrap:\s*'wrap'/, '窄宽度下整行必须能换行');
  const actions = /bHeadActions:\s*\{[\s\S]*?\n      \},/.exec(source)?.[0];
  assert.ok(actions, '找不到 bHeadActions');
  assert.match(actions, /flexWrap:\s*'nowrap'/, '动作组内部不许拆开');
  assert.match(actions, /flex:\s*'0 0 auto'/, '动作组不许被压缩');
  // 标题与计数各自 nowrap，否则会出现「共 78 / 条」这种断字
  const title = /bTitle:\s*\{[\s\S]*?\n      \},/.exec(source)?.[0];
  assert.match(title, /whiteSpace:\s*'nowrap'/);
  const meta = /bMeta:\s*\{[\s\S]*?\n      \},/.exec(source)?.[0];
  assert.match(meta, /whiteSpace:\s*'nowrap'/);
});

test('★ 一级导航按组合并，点一下展开该组的库', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const nav = /\/\/ 左导航：一级是中文名[\s\S]*?\/\/ 右侧表格/.exec(source)?.[0];
  assert.ok(nav, '找不到导航渲染块');
  // 分组为单元，组内第一个库作为展开目标
  assert.match(nav, /const open = group\.files\.some/, '展开态要从组内任一库推出');
  assert.match(nav, /const target = group\.files\[0\]/, '点一级要落到组内的库上');
  assert.match(nav, /toggleDb\(target\.key\)/, '点一级就是展开/收起那个库');
});

test('★ 迟到的响应不许画到别的表上', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const block = /function BrowseTab\([\s\S]*?\n    \}/.exec(source)?.[0];
  assert.ok(block, '找不到 BrowseTab');
  // fetchPage 里必须有「回包时当前选中的仍是这张表」的判定，且排在 setPage 之前
  const guardIdx = block.indexOf('stillMine');
  const setIdx = block.indexOf('setPage({ ...out })');
  assert.ok(guardIdx > 0, '缺少迟到响应的归属判定');
  assert.ok(setIdx > guardIdx, '归属判定必须在 setPage 之前');
  assert.match(block, /if \(!stillMine\) return;/, '不属于当前表就丢弃');
});

test('★ 巡检宽度与行高都在 4px 网格上', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  // 侧栏 248、一级行 32、二级行 28、表头 36、单元格 36
  assert.match(source, /bNav:\s*\{[\s\S]{0,200}?width:\s*248/);
  const topRow = /bNavRow:[\s\S]*?\}\),/.exec(source)?.[0];
  assert.ok(topRow, '找不到 bNavRow 样式');
  assert.match(topRow, /height:\s*32/, '一级导航行高必须 32');
  const subRow = /bSubRow:[\s\S]*?\}\),/.exec(source)?.[0];
  assert.ok(subRow, '找不到 bSubRow 样式');
  assert.match(subRow, /height:\s*28/, '二级导航行高必须 28');
  assert.match(subRow, /padding:\s*'0 8px 0 32px'/, '二级要缩进到一级标签列，才看得出层级');
  assert.match(source, /bThInner:\s*\{[\s\S]{0,260}?height:\s*36/);
  assert.match(source, /bTd:[\s\S]{0,400}?height:\s*36/);
  // 列宽常量必须是整数，不是随手写的
  assert.match(source, /const COL_W = 168;/);
  assert.match(source, /const COL_MIN = 64;/);
});
