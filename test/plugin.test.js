// 插件接线测试：用一个假的 Cordis ctx 把 plugin/lib/index.js 跑一遍。
// 验证接线，不验证业务逻辑；业务逻辑在别的测试文件里。

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { makeSandbox } from './_sandbox.js';

/** @type {ReturnType<typeof makeSandbox>} */
let box;
/** @type {any} */
let mod;

/**
 * 宿主段位表里本插件用得到的两个锚点（取自 dsh-system-prompt 的 SECTION_ORDERS）。
 *
 * 只抄这两个：测试要验证的是「按锚点反推，而不是写死数字」，
 * 抄整张表反而会把测试绑死在宿主的内部顺序上。
 */
const SECTION_ORDERS = { TOOL_SUBAGENT: 2800, TOOLS_SDK: 5000 };

/**
 * 造一个最小可用的 ctx：effect / on / inject / tools / commands / logger / settings。
 *
 * @param {object} [opts]
 * @returns {any}
 */
function fakeCtx(opts = {}) {
  /** @type {Map<string, Function[]>} */
  const listeners = new Map();
  /** @type {Function[]} */
  const cleanups = [];
  /** @type {Map<string, any>} */
  const tools = new Map();
  /** @type {Map<string, any>} */
  const commands = new Map();
  /** @type {Map<string, Function>} */
  const injections = new Map();
  /** @type {Map<string, any>} */
  const promptSections = new Map();

  const ctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    effect(fn, _label) {
      const out = fn();
      if (typeof out === 'function') cleanups.push(out);
      return out;
    },
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event) ?? [];
        listeners.set(event, cur.filter((f) => f !== handler));
      };
    },
    // 与 @deepseek-ai/dsh-system-prompt 同形：section 返回精确 disposer，
    // 文本为函数时每次装配求值；getSectionOrder 给宿主的段位表。
    systemPrompt: {
      section(def) {
        promptSections.set(def.name, def);
        return () => promptSections.delete(def.name);
      },
      getSectionOrder(name) {
        return Object.hasOwn(SECTION_ORDERS, name) ? SECTION_ORDERS[name] : undefined;
      },
    },
    emit(event, ...args) {
      const list = listeners.get(event) ?? [];
      // waterfall 语义：handler 收到 (payload, next)
      if (event === 'agent/pre-step') {
        const [payload] = args;
        let idx = list.length - 1;
        const next = async () => ({ kind: 'enter', messages: payload.messages ?? [] });
        const run = async (i, nxt) => {
          if (i < 0) return nxt();
          const fn = list[i];
          let called = false;
          const inner = async () => {
            called = true;
            return run(i - 1, nxt);
          };
          return fn(payload, inner);
        };
        void idx;
        void next;
        return run(list.length - 1, next);
      }
      for (const fn of list) fn(...args);
      return Promise.resolve();
    },
    /** 单独触发一个非 waterfall 事件并收集返回值（turn-stopping 是普通 emit）。 */
    async emitAsync(event, ...args) {
      const list = listeners.get(event) ?? [];
      for (const fn of list) await fn(...args);
    },
    inject(names, cb) {
      // 真 cordis：ctx.inject([...], (hostCtx) => ...) —— 服务在就立刻跑，
      // hostCtx 是带这些服务的子上下文。这里只透传夹具里有的那几个服务。
      const host = { ...this };
      for (const n of names) {
        if (n === 'webServer') host.webServer = this.webServer;
        if (n === 'commands') host.commands = this.commands;
        if (n === 'tools') host.tools = this.tools;
      }
      const dispose = cb?.(host);
      if (typeof dispose === 'function') cleanups.push(dispose);
      injections.set(names[0], cb);
      return () => injections.delete(names[0]);
    },
    tools: {
      register(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
    commands: {
      register(def) {
        commands.set(def.name, def);
        return () => commands.delete(def.name);
      },
    },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {
          const i = routes.indexOf(route);
          if (i >= 0) routes.splice(i, 1);
        };
      },
    },
    settings: {
      describe() {
        return opts.settingsDescribe ?? [];
      },
    },
    // 测试用侧信道
    __listeners: listeners,
    __tools: tools,
    __commands: commands,
    __injections: injections,
    __promptSections: promptSections,
    __cleanups: cleanups,
  };
  /** @type {any[]} */
  const routes = [];
  ctx.__routes = routes;
  return ctx;
}

before(async () => {
  box = makeSandbox('plugin');
  mod = await import('../plugin/lib/index.js');
});

after(() => {
  mod?.getService?.()?.close?.();
  box?.cleanup();
});

test('apply：打开三个库、注册八个工具、挂上 webServer 路由、不注册斜杠命令', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, {
    enabled: true,
    dshHome: join(box.dshHome, 'plugin-home'),
    projectRoot: join(box.projectRoot, 'plugin-proj'),
  });

  // open() 是异步的，等一轮
  await new Promise((r) => setTimeout(r, 120));

  const svc = mod.getService();
  assert.ok(svc, '服务实例存在');
  assert.equal(svc.ready, true, svc.lastError);

  // 八个工具：写 / 召回 / 采纳 / 快照 / 体检 / 清洗 / 管理 / 作废 + 人格写入
  for (const name of [
    'memory_write',
    'memory_recall',
    'memory_confirm',
    'memory_snapshot',
    'memory_lint',
    'memory_clean',
    'memory_manage',
    'memory_forget',
    'persona_write',
  ]) {
    assert.ok(ctx.__tools.has(name), `缺工具 ${name}`);
  }
  assert.equal(ctx.__tools.size, 9, '不多不少九个');

  // 每个工具都有描述、参数、output.schema、execute
  for (const [name, def] of ctx.__tools) {
    assert.equal(def.name, name);
    assert.ok(def.description.length > 100, `${name} 的描述要写清何时用`);
    assert.equal(typeof def.parameters, 'object');
    assert.equal(typeof def.output.schema, 'object');
    assert.equal(typeof def.output.render, 'function');
    assert.equal(typeof def.execute, 'function');
  }

  // 不注册任何斜杠命令。
  //
  // 命令结果走 CommandRow，但不产生会话节点 → conversationPhase() 恒判 blank
  // → 客户端的 HeroShell（「探索未至之境」）永远不让位，结果被压在底下看不见。
  // 宿主也不支持按会话状态条件显示命令。所以能力全部走工具。
  assert.equal(ctx.__commands.size, 0, '不许注册斜杠命令');

  // webServer 路由：设置页 RPC + 「记忆」tab 的变更流
  assert.equal(ctx.__routes.length, 2);
  assert.equal(ctx.__routes[0].kind, 'exact');
  assert.equal(ctx.__routes[0].path, '/dsh-memory-go/rpc');
  assert.equal(ctx.__routes[1].kind, 'exact');
  assert.equal(ctx.__routes[1].path, '/dsh-memory-go/events');

  // 清理全部跑通，库被关掉
  for (const fn of ctx.__cleanups) fn();
  assert.equal(svc.ready, false, 'cleanup 必须 db.close()');
});

test('工具描述覆盖三层写法与 scope 判定', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'desc-home'), projectRoot: join(box.projectRoot, 'desc-proj') });
  await new Promise((r) => setTimeout(r, 120));

  const write = ctx.__tools.get('memory_write').description;
  // 五类触发场景；state/decision 都按 layer 写出
  for (const kw of ['踩到一个坑', '决定', '项目状态', '技巧', '偏好']) {
    assert.ok(write.includes(kw), `memory_write 描述里缺场景「${kw}」`);
  }
  for (const kw of ['local', 'global', 'project', 'E_SCOPE_KIND', 'supersedes', 'E_NEAR_DUP']) {
    assert.ok(write.includes(kw), `scope 判定里缺「${kw}」`);
  }
  // 三层校验的拒绝码必须点名
  for (const kw of ['E_LAYER_SHAPE', 'E_PARENT_MISSING', 'E_L1_TAKEN', 'E_L1_LIMIT', 'E_LAYER_CYCLE']) {
    assert.ok(write.includes(kw), `描述里缺拒绝码 ${kw}`);
  }
  // subject 是自由标签，描述里必须说清
  assert.match(write, /自由标签|不再唯一/, '描述要说清 subject 已降为自由标签');

  const recall = ctx.__tools.get('memory_recall').description;
  for (const kw of ['开场', 'more', 'scope', 'layer', 'parent', 'tree']) {
    assert.ok(recall.includes(kw), `memory_recall 描述里缺「${kw}」`);
  }

  for (const fn of ctx.__cleanups) fn();
});

test('pre-step：首轮注入一次，第二步不再注入', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'inject-home'), projectRoot: join(box.projectRoot, 'inject-proj') });
  await new Promise((r) => setTimeout(r, 150));

  // 先建一棵最小的树，确保注入有内容
  const svc = mod.getService();
  const l1 = svc.write({ layer: 'L1', claim: '接线', scope: 'project' });
  assert.equal(l1.ok, true, JSON.stringify(l1));
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '接线这一支先跑通再做 UI', scope: 'project' });
  assert.equal(l2.ok, true, JSON.stringify(l2));
  const w = svc.write({
    layer: 'L3',
    parent: l2.id,
    kind: 'pitfall',
    claim: '插件接线先跑通再做 UI',
    evidence: 'notes/design.md#L1258',
    scope: 'project',
  });
  assert.equal(w.ok, true, JSON.stringify(w));

  const agent = { session: { id: 'sess-A' } };
  const userMsg = { role: 'user', content: [{ type: 'text', text: '开始干活' }], source: { kind: 'user' } };

  const first = await ctx.emit('agent/pre-step', { agent, messages: [userMsg], step: 1, turn: 1, signal: { aborted: false } });
  const injected = first.messages.filter((m) => m.source?.kind === 'dsh-memory-go');
  assert.equal(injected.length, 1, '首轮必须注入一次');
  assert.match(injected[0].content[0].text, /插件接线先跑通/);
  assert.match(injected[0].content[0].text, /## 项目脉络/, '注入必须是两级结构');

  // 注入的消息必须是 DSH 认得的 user/message：少了 role 或 id，
  // 运行期不报错，但事件落进 JSONL 后会让整个会话在下次加载时整段读不出来
  // （dsh-session: "session event at seq N lacks an identified message"）。
  assert.equal(injected[0].role, 'user', '注入消息必须带 role: user');
  assert.equal(typeof injected[0].id, 'string', '注入消息必须带稳定 id');
  assert.notEqual(injected[0].id, '', '注入消息的 id 不能为空串');
  assert.equal(injected[0].source.form, 'memory-context');
  // 注入排在用户直说之后
  const userIdx = first.messages.findIndex((m) => m.source?.kind === 'user');
  const injIdx = first.messages.findIndex((m) => m.source?.kind === 'dsh-memory-go');
  assert.ok(injIdx > userIdx, '注入必须排在用户直说之后');

  const second = await ctx.emit('agent/pre-step', { agent, messages: [userMsg], step: 2, turn: 1, signal: { aborted: false } });
  assert.equal(
    second.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length,
    0,
    '第二步不注入（批次是原始消息，本就不该带上一份）',
  );

  const third = await ctx.emit('agent/pre-step', { agent, messages: [userMsg], step: 3, turn: 1, signal: { aborted: false } });
  assert.equal(third.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length, 0);

  for (const fn of ctx.__cleanups) fn();
});

test('compaction/end → 下一步重发一次', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'compact-home'), projectRoot: join(box.projectRoot, 'compact-proj') });
  await new Promise((r) => setTimeout(r, 150));

  const agent = { session: { id: 'sess-B' } };
  const batch = [{ role: 'user', content: [{ type: 'text', text: '干活' }], source: { kind: 'user' } }];

  await ctx.emit('agent/pre-step', { agent, messages: batch, step: 1, turn: 1, signal: { aborted: false } });
  const quiet = await ctx.emit('agent/pre-step', { agent, messages: batch, step: 2, turn: 1, signal: { aborted: false } });
  assert.equal(quiet.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length, 0);

  ctx.emit('session/event', { id: 'sess-B' }, { type: 'compaction/end' });
  const re = await ctx.emit('agent/pre-step', { agent, messages: batch, step: 3, turn: 1, signal: { aborted: false } });
  assert.equal(re.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length, 1, '压缩后必须重发');

  const again = await ctx.emit('agent/pre-step', { agent, messages: batch, step: 4, turn: 1, signal: { aborted: false } });
  assert.equal(again.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length, 0, '只发一次');

  for (const fn of ctx.__cleanups) fn();
});

test('开关关闭后 pre-step 不注入，但工具仍可调', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'off-home'), projectRoot: join(box.projectRoot, 'off-proj') });
  await new Promise((r) => setTimeout(r, 150));

  const svc = mod.getService();
  svc.setEnabled(false);

  const agent = { session: { id: 'sess-C' } };
  const out = await ctx.emit('agent/pre-step', {
    agent,
    messages: [{ role: 'user', content: [], source: { kind: 'user' } }],
    step: 1,
    turn: 1,
    signal: { aborted: false },
  });
  assert.equal(out.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length, 0);

  // 工具仍可用（execute 返回的是 JSON 字符串，见工具契约）
  const raw = await ctx.__tools.get('memory_write').execute({
    layer: 'L3',
    kind: 'tech',
    claim: '关掉自动注入时工具仍然可以写',
    evidence: 'docs/x.md',
    scope: 'project',
  });
  const res = JSON.parse(raw);
  assert.equal(res.ok, true, raw);

  // 重新打开 → 下一步立即重发
  svc.setEnabled(true);
  const back = await ctx.emit('agent/pre-step', { agent, messages: [], step: 9, turn: 7, signal: { aborted: false } });
  assert.equal(back.messages.filter((m) => m.source?.kind === 'dsh-memory-go').length, 1);

  for (const fn of ctx.__cleanups) fn();
});

test('settings/document-updated 把 enabled 镜像进内存', async () => {
  const ctx = fakeCtx({ settingsDescribe: [{ ns: 'dsh-memory-go', value: { enabled: false } }] });
  mod.apply(ctx, { dshHome: join(box.dshHome, 'set-home'), projectRoot: join(box.projectRoot, 'set-proj') });
  await new Promise((r) => setTimeout(r, 150));

  const svc = mod.getService();
  assert.equal(svc.enabled, true, 'config 初值是开');

  ctx.emit('settings/document-updated', 'other-ns', 1);
  assert.equal(svc.enabled, true, '别的命名空间不影响');

  ctx.emit('settings/document-updated', 'dsh-memory-go', 2);
  assert.equal(svc.enabled, false, '镜像必须生效');

  for (const fn of ctx.__cleanups) fn();
});

test('项目库落点跟着会话 cwd 走，绝不落在插件进程的 profile 目录', async () => {
  const ctx = fakeCtx();
  // 模拟真实 DSH：插件进程 cwd 是 profile 目录，会话 cwd 才是用户项目
  const profileDir = join(box.dshHome, 'fake-profile');
  const projectCwd = join(box.projectRoot, 'real-project');
  mkdirSync(join(projectCwd, '.git'), { recursive: true });
  mod.apply(ctx, { dshHome: join(box.dshHome, 'bind-home'), projectRoot: '' });
  await new Promise((r) => setTimeout(r, 150));

  // 无会话上下文时只有默认项目；会话的项目在第一次 pre-step 时按 cwd 定下来
  ctx.get = (name) => (name === 'workingDirectory' ? { ensure: async () => projectCwd } : undefined);

  const agent = { session: { id: 'sess-bind' } };
  await ctx.emit('agent/pre-step', {
    agent,
    messages: [{ role: 'user', content: [], source: { kind: 'user' } }],
    step: 1,
    turn: 1,
    signal: { aborted: false },
  });

  await new Promise((r) => setTimeout(r, 100));
  const state = mod.getProjectState();
  assert.equal(state.sessions['sess-bind'], projectCwd, '会话必须绑到自己的 cwd 推出来的项目根');
  const svc = mod.__serviceForSession('sess-bind');
  const paths = svc?.paths ?? null;
  assert.ok(paths, '会话所属项目的库应当已打开');
  assert.ok(paths.project.startsWith(projectCwd), `project.db 落在 ${paths.project}`);
  assert.ok(!paths.project.startsWith(profileDir), '不能落在 profile 目录');

  for (const fn of ctx.__cleanups) fn();
});

test('显式配了 projectRoot 就不被会话 cwd 覆盖', async () => {
  const ctx = fakeCtx();
  const fixed = join(box.projectRoot, 'fixed-root');
  mod.apply(ctx, { dshHome: join(box.dshHome, 'fixed-home'), projectRoot: fixed });
  await new Promise((r) => setTimeout(r, 150));

  const svc = mod.getService();
  assert.equal(svc.projectRootFixed, true);
  ctx.get = (name) => (name === 'workingDirectory' ? { ensure: async () => join(box.projectRoot, 'elsewhere') } : undefined);

  const before = svc.projectRoot;
  await ctx.emit('agent/pre-step', {
    agent: { session: { id: 's' } },
    messages: [],
    step: 1,
    turn: 1,
    signal: { aborted: false },
  });
  assert.equal(svc.projectRoot, before, '显式配置必须赢');

  for (const fn of ctx.__cleanups) fn();
});

test('工具契约：parameters 是标准 JSON Schema，output.schema 在受控子集内（DSH 真实校验）', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'contract-home'), projectRoot: join(box.projectRoot, 'contract-proj') });
  await new Promise((r) => setTimeout(r, 150));

  // DSH 的受控 JSON Schema 子集（dsh-tools/src/json-schema.ts）
  const CONSTRAINT = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);
  const ANNOTATION = new Set(['description', 'title', 'default', 'examples']);

  /**
   * 递归校验一个 schema 只用了受控关键字，且属性内不带 required 布尔。
   * @param {any} node
   * @param {string} path
   * @param {string[]} problems
   */
  function auditSchema(node, path, problems) {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      problems.push(`${path} 不是 schema 对象`);
      return;
    }
    for (const key of Object.keys(node)) {
      if (CONSTRAINT.has(key) || ANNOTATION.has(key)) continue;
      problems.push(`${path}.${key} 不在受控子集里`);
    }
    if (Object.hasOwn(node, 'type') && Object.hasOwn(node, 'oneOf')) {
      problems.push(`${path} 不能同时声明 type 与 oneOf`);
    }
    if (node.properties && typeof node.properties === 'object') {
      for (const [k, v] of Object.entries(node.properties)) {
        // 属性内 required: true 是 defineTool DSL 的写法，手写 schema 里是非法关键字
        if (v && typeof v === 'object' && Object.hasOwn(v, 'required')) {
          problems.push(`${path}.properties.${k} 用了属性内 required（应改成根级 required 数组）`);
        }
        auditSchema(v, `${path}.properties.${k}`, problems);
      }
    }
    if (node.items) auditSchema(node.items, `${path}.items`, problems);
    if (Array.isArray(node.oneOf)) {
      node.oneOf.forEach((v, i) => auditSchema(v, `${path}.oneOf[${i}]`, problems));
    }
  }

  for (const [name, def] of ctx.__tools) {
    // ① parameters 用的是标准 JSON Schema
    const problems = [];
    auditSchema(def.parameters, `${name}.parameters`, problems);
    assert.deepEqual(problems, [], `${name} 的参数不是合法 JSON Schema：\n${problems.join('\n')}`);

    // 根级 required 必须是数组
    if (Object.hasOwn(def.parameters, 'required')) {
      assert.ok(Array.isArray(def.parameters.required), `${name} 的 required 必须是数组`);
    }

    // ② output.schema 也必须只用受控关键字
    const outProblems = [];
    auditSchema(def.output.schema, `${name}.output.schema`, outProblems);
    assert.deepEqual(outProblems, [], `${name} 的 output.schema 越界：\n${outProblems.join('\n')}`);

    // ③ output.render 必填且是函数
    assert.equal(typeof def.output.render, 'function', `${name} 缺 output.render`);
  }

  // ④ execute 的返回值必须能无损 JSON 化（且与 output.schema 的类型一致）
  for (const [name, def] of ctx.__tools) {
    const args =
      name === 'memory_write'
        ? { layer: 'L3', kind: 'tech', claim: `契约测试条目 ${name}`, evidence: 'docs/x.md', force: true }
        : name === 'memory_snapshot'
          ? { label: '契约测试' }
          : name === 'memory_forget'
            ? { id: 'm-deadbeef', reason: '测试' }
            : {};
    const raw = await def.execute(args);
    assert.equal(typeof raw, 'string', `${name} 的 execute 应返回字符串（output.schema: string）`);
    const parsed = JSON.parse(raw);
    assert.equal(typeof parsed, 'object');
    assert.equal(parsed === null, false);
  }

  for (const fn of ctx.__cleanups) fn();
});

test('RPC：status / setEnabled / persona.write / facts.list 全通', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'rpc-home'), projectRoot: join(box.projectRoot, 'rpc-proj') });
  await new Promise((r) => setTimeout(r, 150));

  const route = ctx.__routes[0];
  assert.ok(route);

  /**
   * 调一次 RPC。
   * @param {string} method
   * @param {object} [params]
   * @param {Record<string,string>} [headers]
   */
  async function call(method, params, headers = {}) {
    const body = JSON.stringify({ method, params: params ?? {} });
    const req = {
      method: 'POST',
      url: '/dsh-memory-go/rpc',
      headers: { host: '127.0.0.1:1', ...headers },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body);
      },
    };
    const res = {
      status: 0,
      headers: {},
      body: '',
      writeHead(status, h) {
        this.status = status;
        this.headers = h ?? {};
      },
      end(text) {
        this.body = text ?? '';
      },
    };
    await route.handler(req, res);
    return { status: res.status, body: JSON.parse(res.body || '{}') };
  }

  const s = await call('status');
  assert.equal(s.status, 200);
  assert.equal(s.body.ok, true);
  assert.equal(typeof s.body.counts.project, 'number');
  assert.equal(s.body.cap, 1200);

  const off = await call('setEnabled', { enabled: false });
  assert.equal(off.body.enabled, false);

  const on = await call('setEnabled', { enabled: true });
  assert.equal(on.body.enabled, true);

  const wrote = await call('persona.write', { key: 'SOUL', text: '先交付，再说明。' });
  assert.equal(wrote.body.ok, true);
  const read = await call('persona.read');
  assert.equal(read.body.persona.SOUL, '先交付，再说明。');

  const cleared = await call('persona.write', { key: 'SOUL', text: '' });
  assert.equal(cleared.body.cleared, true);

  await call('memory.write.noop').catch(() => {});
  const svc = mod.getService();
  svc.write({ layer: 'L3', kind: 'tech', claim: 'RPC 能列出条目', evidence: 'docs/x.md', scope: 'project' });
  const listed = await call('facts.list', { limit: 10 });
  assert.equal(listed.body.ok, true);
  assert.ok(listed.body.facts.length >= 1);

  // 未知方法 → 404
  const unknown = await call('nope');
  assert.equal(unknown.status, 404);

  // 跨域被拒（Origin 与 host 不一致）
  const cross = await call('status', {}, { origin: 'https://evil.example' });
  assert.equal(cross.status, 403);

  // 非 POST
  const get = {
    method: 'GET',
    headers: { host: 'h' },
    async *[Symbol.asyncIterator]() {},
  };
  const res2 = { writeHead(s2, h) { this.status = s2; }, end(t) { this.body = t; } };
  await route.handler(get, res2);
  assert.equal(res2.status, 405);

  for (const fn of ctx.__cleanups) fn();
});

test('★ memory_manage 六个 op 都有回应，未知 op 报 E_SHAPE', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'cmd-home'), projectRoot: join(box.projectRoot, 'cmd-proj') });
  await new Promise((r) => setTimeout(r, 150));

  const tool = ctx.__tools.get('memory_manage');
  const svc = mod.getService();
  const l1 = svc.write({ layer: 'L1', claim: '管理测试', scope: 'project' });
  svc.write({ layer: 'L3', parent: l1.id, kind: 'state', claim: '管理要能列出状态', evidence: 'docs/x.md', scope: 'project' });

  const run = async (args) => JSON.parse(await tool.execute(args, { agent: { session: { id: 'sess-manage' } } }));

  // status / tree 自带 ok；doctor / export 的返回形状不同，各自断言
  const status = await run({ op: 'status' });
  assert.equal(status.ok, true, JSON.stringify(status).slice(0, 200));
  assert.equal(typeof status.layers, 'object');
  assert.ok(status.nudge === null || typeof status.nudge === 'object', 'status 带窗口遥测');

  const tree = await run({ op: 'tree' });
  assert.equal(tree.ok, true, JSON.stringify(tree).slice(0, 200));
  assert.ok(Array.isArray(tree.branches));

  // doctor 的返回是环境自检报告本体，没有 ok 字段
  const doctor = await run({ op: 'doctor' });
  assert.equal(doctor.ready, true, JSON.stringify(doctor).slice(0, 200));
  assert.equal(doctor.fts5.ok, true);

  const exported = await run({ op: 'export' });
  assert.equal(exported.ok, true, JSON.stringify(exported).slice(0, 200));

  // branch 与 verify 需要 id
  const branch = await run({ op: 'branch', id: l1.id });
  assert.equal(branch.ok, true, JSON.stringify(branch).slice(0, 200));
  assert.ok(Array.isArray(branch.facts));

  const noId = await run({ op: 'branch' });
  assert.equal(noId.ok, false);
  assert.equal(noId.code, 'E_SHAPE');

  // 未知 op 明确报错，不静默
  const bad = await run({ op: 'nonsense' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_SHAPE');
  assert.match(bad.hint, /status/, '要告诉调用方有哪些可选');

  for (const fn of ctx.__cleanups) fn();
});

test('★ 默认项目在启动时就定下来，不等第一条 pre-step', async () => {
  const ctx = fakeCtx();
  const wsList = [
    { id: 'w1', path: join(box.projectRoot, 'ws-first'), title: 'ws-first' },
    { id: 'w2', path: join(box.projectRoot, 'ws-second'), title: 'ws-second' },
  ];
  ctx.workspaceRegistry = { list: () => wsList };

  mod.apply(ctx, { dshHome: join(box.dshHome, 'startup-home'), projectRoot: '' });
  await new Promise((r) => setTimeout(r, 250));

  const state = mod.getProjectState();
  assert.equal(state.defaultRoot, wsList[0].path, `默认项目应是工作区第一个，实际 ${state.defaultRoot}`);
  assert.equal(state.reason, 'initial-default');
  const svc = mod.getService();
  assert.ok(svc, '默认项目的库应当已打开');
  assert.equal(svc.projectRoot, wsList[0].path);

  for (const fn of ctx.__cleanups) fn();
});

test('★ 选中的已不在工作区 → 回退第一个；工作区空 → 空选', async () => {
  const ctx = fakeCtx();
  ctx.workspaceRegistry = {
    list: () => [
      { id: 'w1', path: join(box.projectRoot, 'a'), title: 'a' },
      { id: 'w2', path: join(box.projectRoot, 'b'), title: 'b' },
    ],
  };
  // 选择持久化在 $DSH_HOME/memory/selection.json（不走 settings）
  const home = join(box.dshHome, 'fallback-home');
  const { writeSelection } = await import('../src/paths/selection.js');
  await writeSelection(home, { id: 'gone', path: '' });

  mod.apply(ctx, { dshHome: home, projectRoot: '' });
  await new Promise((r) => setTimeout(r, 400));
  const state = mod.getProjectState();
  assert.equal(state.reason, 'selected-missing');
  assert.equal(state.defaultRoot, join(box.projectRoot, 'a'), '回退到第一个');
  for (const fn of ctx.__cleanups) fn();

  const ctx2 = fakeCtx();
  ctx2.workspaceRegistry = { list: () => [] };
  // 工作区确实为空时，重试会跑满次数；测试里把等待缩到最短
  mod.__setRetryOptionsForTest({ attempts: 2, delayMs: 10 });
  mod.apply(ctx2, { dshHome: join(box.dshHome, 'empty-ws-home'), projectRoot: '' });
  await new Promise((r) => setTimeout(r, 250));
  const state2 = mod.getProjectState();
  assert.equal(state2.reason, 'empty-workspace');
  assert.equal(state2.defaultRoot, '');
  mod.__setRetryOptionsForTest(null);
  for (const fn of ctx2.__cleanups) fn();
});

test('★ 没跑过步的会话：巡检按它的落盘 cwd 归项目，不落回默认项目', async () => {
  const ctx = fakeCtx();
  // 默认项目是别的目录（模拟设置页/工作区默认选中的那个）
  const otherRoot = join(box.projectRoot, 'default-other');
  const sessionRoot = join(box.projectRoot, 'from-header');
  mkdirSync(join(sessionRoot, '.git'), { recursive: true });
  ctx.workspaceRegistry = { list: () => [{ id: 'w1', path: otherRoot, title: 'other' }] };
  mod.apply(ctx, { dshHome: join(box.dshHome, 'header-home'), projectRoot: '' });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(mod.getProjectState().defaultRoot, otherRoot, '默认项目先落在工作区第一个');

  // 会话是停着的：只能从落盘会话头取 cwd，不唤醒它。
  // 真实 cordis 里服务只经 ctx.get 取（未 inject 时点属性会抛），夹具也照这个来。
  ctx.get = (name) => {
    if (name !== 'sessionQuery') return undefined;
    return {
      async observeSession(id) {
        if (id === 'sess-never-ran') return { header: { id, cwd: join(sessionRoot, 'sub') } };
        throw new Error(`unknown session ${id}`);
      },
    };
  };

  const route = ctx.__routes[0];
  const call = async (method, params) => {
    const body = JSON.stringify({ method, params: params ?? {} });
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body);
      },
    };
    const res = { writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    await route.handler(req, res);
    return JSON.parse(res.body || '{}');
  };

  const out = await call('browse.databases', { sessionId: 'sess-never-ran' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.root, sessionRoot, `巡检必须按会话的项目走，实际 ${out.root}`);
  assert.equal(
    mod.getProjectState().sessions['sess-never-ran'],
    sessionRoot,
    '解析完要记住，后续请求不再查落盘',
  );

  for (const fn of ctx.__cleanups) fn();
});

test('★ 未 inject 的服务经 ctx.get 取得，解析链不被属性访问中断', async () => {
  const ctx = fakeCtx();
  const sessionRoot = join(box.projectRoot, 'strict-svc');
  mkdirSync(join(sessionRoot, '.git'), { recursive: true });

  // 与 cordis 语义一致：未 inject 的服务点属性抛异常，只有 ctx.get 能取到
  const SERVICES = {
    sessions: {
      get: (id) => (id === 'sess-strict' ? { id, header: { cwd: join(sessionRoot, 'sub') } } : undefined),
    },
    workingDirectory: { get: () => join(sessionRoot, 'sub') },
    sessionQuery: { observeSession: async () => ({ header: { cwd: sessionRoot } }) },
  };
  for (const name of Object.keys(SERVICES)) {
    Object.defineProperty(ctx, name, {
      configurable: true,
      get() {
        throw new Error(`cannot get property "${name}" without inject`);
      },
    });
  }
  ctx.get = (name) => SERVICES[name];

  mod.apply(ctx, { dshHome: join(box.dshHome, 'strict-home'), projectRoot: '' });
  await new Promise((r) => setTimeout(r, 200));

  const route = ctx.__routes[0];
  const call = async (method, params) => {
    const body = JSON.stringify({ method, params: params ?? {} });
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body);
      },
    };
    const res = { writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    await route.handler(req, res);
    return JSON.parse(res.body || '{}');
  };

  const out = await call('session.diagnose', { sessionId: 'sess-strict' });
  assert.equal(out.services.sessions, 'yes', '服务必须经 ctx.get 取到，而不是被异常吞掉');
  assert.equal(out.services.sessionQuery, 'yes');

  const resolved = await call('browse.databases', { sessionId: 'sess-strict' });
  assert.equal(resolved.root, sessionRoot, `解析链被异常中断会落回默认项目，实际 ${resolved.root}`);

  for (const fn of ctx.__cleanups) fn();
});

test('★ 闭环窗口：按活动分放行，标题不带分值', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'nudge-home'), projectRoot: join(box.projectRoot, 'nudge-proj') });
  await new Promise((r) => setTimeout(r, 200));

  const svc = mod.getService();
  assert.ok(svc?.ready, '服务应当就绪');

  const steered = [];
  const agent = { session: { id: 'sess-nudge' }, steer: (m) => steered.push(m) };

  // 真实的 SessionEvent 形状：{type, seq, time, data}；tool/call 不带 turn
  const ev = (type, data) => ({ type, seq: 1, time: Date.now(), data });

  // ── turn 1：4 次 edit = 4×100 分，过门槛 ──────────────────────────────────
  ctx.emit('session/event', agent.session, ev('turn/start', { turn: 1 }));
  for (let i = 0; i < 4; i += 1) {
    ctx.emit('session/event', agent.session, ev('tool/call', { name: 'edit', callId: `c${i}` }));
  }
  await ctx.emitAsync('agent/turn-stopping', { agent, turn: 1, signal: { aborted: false } });

  assert.equal(steered.length, 1, '有实质操作就要给窗口');
  assert.equal(steered[0].source.segment, 'wrap-up');
  assert.match(steered[0].content[0].text, /本轮收尾/);
  // 分值不能漏进人类可读文案：写一次 = 100 分，写成「100 次实质操作」是假话
  assert.doesNotMatch(steered[0].content[0].text, /次实质操作/);
  assert.match(steered[0].content[0].text, /turn 1/);

  // ── 同一个 turn 不重复给 ──────────────────────────────────────────────────
  await ctx.emitAsync('agent/turn-stopping', { agent, turn: 1, signal: { aborted: false } });
  assert.equal(steered.length, 1, '同一个 turn 不许重复给窗口');

  // ── turn 2：只有 1 次 read = 25 分，没过门槛，也没到保底轮次 → 静默 ──────
  ctx.emit('session/event', agent.session, ev('turn/start', { turn: 2 }));
  ctx.emit('session/event', agent.session, ev('tool/call', { name: 'read', callId: 'r1' }));
  await ctx.emitAsync('agent/turn-stopping', { agent, turn: 2, signal: { aborted: false } });
  assert.equal(steered.length, 1, '低活动轮次不该打扰');

  // ── turn 3：一次失败的命令 = 100 + 100 = 200 分 → 过门槛 ─────────────────
  ctx.emit('session/event', agent.session, ev('turn/start', { turn: 3 }));
  ctx.emit('session/event', agent.session, ev('tool/call', { name: 'pwsh', callId: 'p1' }));
  ctx.emit('session/event', agent.session, ev('tool/result', {
    turn: 3,
    message: { isError: true, source: { kind: 'tool', callId: 'p1' } },
  }));
  await ctx.emitAsync('agent/turn-stopping', { agent, turn: 3, signal: { aborted: false } });
  assert.equal(steered.length, 2, '踩到坑本身就值得记，活动分不够也要放行');

  // ── turn 4：读了 4 次 = 100 分，正好到门槛 ───────────────────────────────
  ctx.emit('session/event', agent.session, ev('turn/start', { turn: 4 }));
  for (let i = 0; i < 4; i += 1) {
    ctx.emit('session/event', agent.session, ev('tool/call', { name: 'read', callId: `rr${i}` }));
  }
  await ctx.emitAsync('agent/turn-stopping', { agent, turn: 4, signal: { aborted: false } });
  assert.equal(steered.length, 3, '读四次折算成一件实事，够门槛');

  for (const fn of ctx.__cleanups) fn();
});

test('RPC：project.list / project.select', async () => {
  const ctx = fakeCtx();
  const ws = [
    { id: 'w1', path: join(box.projectRoot, 'p1'), title: 'p1' },
    { id: 'w2', path: join(box.projectRoot, 'p2'), title: 'p2' },
  ];
  ctx.workspaceRegistry = { list: () => ws };
  ctx.settings = { describe: () => [], update: async () => {} };
  mod.apply(ctx, { dshHome: join(box.dshHome, 'rpcproj-home'), projectRoot: '' });
  await new Promise((r) => setTimeout(r, 250));

  const route = ctx.__routes[0];
  const call = async (method, params) => {
    const body = JSON.stringify({ method, params: params ?? {} });
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body);
      },
    };
    const res = { writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    await route.handler(req, res);
    return JSON.parse(res.body || '{}');
  };

  const list = await call('project.list');
  assert.equal(list.ok, true);
  assert.equal(list.workspaces.length, 2);
  assert.equal(list.current, ws[0].path, '默认第一个');
  // 首次解析把结论回写进 selectedProject 是刻意行为（否则每次都要重新推），
  // 所以第二次起 reason 会是 'selected'。这里只断言"选中的是第一个"。
  assert.ok(['initial-default', 'selected'].includes(list.reason), `reason=${list.reason}`);

  const sel = await call('project.select', { path: ws[1].path });
  assert.equal(sel.ok, true, JSON.stringify(sel));
  assert.equal(sel.current, ws[1].path);

  const list2 = await call('project.list');
  assert.equal(list2.current, ws[1].path, '切换后应记住');

  const bad = await call('project.select', { path: 'D:/nope' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_PROJECT_UNKNOWN');

  for (const fn of ctx.__cleanups) fn();
});

test('★ RPC：tree.list / tree.branch / tree.create / tree.updateSummary', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'tree-home'), projectRoot: join(box.projectRoot, 'tree-proj') });
  await new Promise((r) => setTimeout(r, 250));

  const route = ctx.__routes[0];
  const call = async (method, params) => {
    const body = JSON.stringify({ method, params: params ?? {} });
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body);
      },
    };
    const res = { writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    await route.handler(req, res);
    return JSON.parse(res.body || '{}');
  };

  // tree.create：建 L1
  const l1 = await call('tree.create', { layer: 'L1', claim: '记忆协议' });
  assert.equal(l1.ok, true, JSON.stringify(l1));

  // 同名再来一次 → E_L1_TAKEN，且回带旧 id
  const again = await call('tree.create', { layer: 'L1', claim: '记忆协议' });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'E_L1_TAKEN');
  assert.equal(again.existing.id, l1.id);

  // tree.create：建 L2、L3
  const l2 = await call('tree.create', {
    layer: 'L2',
    parent: l1.id,
    kind: 'state',
    claim: '这一支现在在跑三层改造',
  });
  assert.equal(l2.ok, true, JSON.stringify(l2));

  const l3 = await call('tree.create', {
    layer: 'L3',
    parent: l2.id,
    kind: 'pitfall',
    claim: 'RPC 走同一条写入路径',
    evidence: 'notes/plan.md#L420',
  });
  assert.equal(l3.ok, true, JSON.stringify(l3));

  // tree.list：整棵树，不含 L3
  const tree = await call('tree.list');
  assert.equal(tree.ok, true);
  assert.equal(tree.branches.length, 1);
  assert.equal(tree.branches[0].children.length, 1);
  assert.equal(tree.branches[0].children[0].l3_count, 1);
  // 写了 L3 → 摘要待更新
  assert.equal(tree.branches[0].children[0].stale, true);
  assert.equal(tree.layers.l1, 1);
  assert.equal(tree.layers.l2, 1);
  assert.equal(tree.layers.l3, 1);
  assert.equal(tree.layers.stale, 1);

  // tree.branch：某支下的全部 L3
  const branch = await call('tree.branch', { id: l2.id });
  assert.equal(branch.ok, true);
  assert.equal(branch.facts.length, 1);
  assert.equal(branch.facts[0].claim, 'RPC 走同一条写入路径');
  assert.equal(branch.empty, false);

  const missing = await call('tree.branch', { id: 'm-nothing' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'E_NOT_FOUND');

  // tree.updateSummary：改摘要 = supersedes 重写
  const upd = await call('tree.updateSummary', {
    id: l2.id,
    claim: '这一支的三层改造已经跑通',
  });
  assert.equal(upd.ok, true, JSON.stringify(upd));
  assert.notEqual(upd.id, l2.id, '改摘要必须产生新条');
  assert.deepEqual(upd.superseded, [l2.id]);

  const tree2 = await call('tree.list');
  assert.equal(tree2.branches[0].children[0].id, upd.id);
  assert.equal(tree2.branches[0].children[0].stale, false, '新摘要不该 stale');
  assert.equal(tree2.branches[0].children[0].claim, '这一支的三层改造已经跑通');

  // 子事实已改挂
  const branch2 = await call('tree.branch', { id: upd.id });
  assert.equal(branch2.facts.length, 1);

  // 非 L2 不许改摘要
  const notL2 = await call('tree.updateSummary', { id: l3.id, claim: '不许' });
  assert.equal(notL2.ok, false);
  assert.equal(notL2.code, 'E_LAYER_SHAPE');

  // 不存在的 id
  const ghost = await call('tree.updateSummary', { id: 'm-nothing', claim: '不许' });
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, 'E_NOT_FOUND');

  for (const fn of ctx.__cleanups) fn();
});

test('★ 系统提示：只注册一段取证顺序，文本不含任何记忆条目', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'policy-home'), projectRoot: join(box.projectRoot, 'policy-proj') });
  await new Promise((r) => setTimeout(r, 150));

  // 不多不少一段：段数一旦变多，就是记忆内容漏进了系统提示
  assert.equal(ctx.__promptSections.size, 1, '只许注册一段');
  const [name, def] = [...ctx.__promptSections][0];
  assert.equal(name, 'dsh-memory-go:evidence-first');
  assert.equal(typeof def.text, 'function', '文本要按装配求值，开关才能即时生效');

  const text = def.text({});
  assert.match(text, /memory_recall/, '必须点名工具');
  assert.match(text, /没命中|未命中/, '必须写明捞不到也往下走');

  // order 按宿主锚点反推（TOOLS_SDK - 50），不是写死的数字
  assert.equal(def.order, SECTION_ORDERS.TOOLS_SDK - 50);

  // 写一条记忆后，段落文本不得跟着变——条目内容永不进系统提示
  const svc = mod.getService();
  const l1 = svc.write({ layer: 'L1', claim: '取证', scope: 'project' });
  const l2 = svc.write({ layer: 'L2', parent: l1.id, kind: 'state', claim: '先查再动手', scope: 'project' });
  svc.write({
    layer: 'L3', parent: l2.id, kind: 'decision',
    claim: '这句绝不该出现在系统提示里', evidence: 'x.md', scope: 'project',
  });
  assert.equal(def.text({}), text, '系统提示段必须与库内容无关');
  assert.equal(text.includes('这句绝不该出现在系统提示里'), false);

  for (const fn of ctx.__cleanups) fn();
});

test('★ 系统提示：关掉自动注入后段文本为空，重开即恢复', async () => {
  const ctx = fakeCtx();
  mod.apply(ctx, { dshHome: join(box.dshHome, 'policy-off-home'), projectRoot: join(box.projectRoot, 'policy-off-proj') });
  await new Promise((r) => setTimeout(r, 150));

  const def = ctx.__promptSections.get('dsh-memory-go:evidence-first');
  assert.ok(def.text({}).length > 0, '默认开，段文本非空');

  mod.getService().setEnabled(false);
  assert.equal(def.text({}), '', '关掉后必须整段消失');

  mod.getService().setEnabled(true);
  assert.ok(def.text({}).length > 0, '重开必须立刻恢复');

  for (const fn of ctx.__cleanups) fn();
});

test('★ 系统提示：宿主没提供 TOOLS_SDK 锚点时退回常量段位', async () => {
  const ctx = fakeCtx();
  ctx.systemPrompt.getSectionOrder = () => undefined;
  mod.apply(ctx, { dshHome: join(box.dshHome, 'policy-fallback-home'), projectRoot: join(box.projectRoot, 'policy-fallback-proj') });

  const def = ctx.__promptSections.get('dsh-memory-go:evidence-first');
  assert.ok(Number.isFinite(def.order), 'order 必须是有限数，否则宿主 section() 直接抛');
  assert.ok(def.order > SECTION_ORDERS.TOOL_SUBAGENT, '退回值仍要落在工具段之后');

  for (const fn of ctx.__cleanups) fn();
});
