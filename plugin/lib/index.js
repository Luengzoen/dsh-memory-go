/**
 * dsh-memory-go · Host 面：Cordis 接线、五个 memory_* 工具与 /memory 命令、
 * 开场简报注入、compaction 重订阅、设置页 RPC；业务逻辑在 ../../src。
 * 运行时只 import 相对路径与 node:*，不注册 ctx.systemPrompt.section。
 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { MemoryService } from '../../src/memory.js';
import * as log from '../../src/log.js';
import * as personaFiles from '../../src/persona/files.js';
import { pickWorkspaceProject, resolveProjectRoot } from '../../src/paths/resolve.js';
import { readSelection, writeSelection } from '../../src/paths/selection.js';
import { ProjectRegistry } from '../../src/projects.js';
import { CAP, FILE_PUSH_MAX, L1_MAX, LIMIT_MAX } from '../../src/const.js';
import { BrowseHost, EVENTS_PATH } from './browse.js';

/** RPC 路由前缀；Client 面按同一路径请求。 */
export const RPC_PATH = '/dsh-memory-go/rpc';

/** 项目作用域注册表：一个项目根一份服务，会话按 cwd 各归各的库。 */
let registry = null;

/** 「记忆」tab 的巡检 Host（只读连接 + 变更 SSE）；未就绪时为 null。 */
let browseHost = null;

/** 插件的 ctx，RPC 需要它去读工作区（不能在 handleRpc 里凭空拿到）。 */
let pluginCtx = null;

/**
 * 取设置页默认项目的服务实例（巡检 / 状态行 / 无会话上下文时用）。
 *
 * @returns {MemoryService | null} 未初始化时为 null
 */
export function getService() {
  return registry?.peek(registry.defaultRoot) ?? null;
}

/**
 * 仅供测试：按会话取服务实例。
 *
 * @param {string} sessionId
 * @returns {MemoryService | null}
 */
export function __serviceForSession(sessionId) {
  return serviceForSession(sessionId);
}

/**
 * 项目作用域的当前状态（诊断与测试用）。
 *
 * @returns {{defaultRoot: string, reason: string, fixed: boolean,
 *            sessions: Record<string, string>, open: string[]}}
 */
export function getProjectState() {
  if (!registry) return { defaultRoot: '', reason: '', fixed: false, sessions: {}, open: [] };
  return {
    defaultRoot: registry.defaultRoot,
    reason: registry.bound?.reason ?? '',
    fixed: registry.fixed,
    sessions: Object.fromEntries(registry.sessions),
    open: [...registry.instances.keys()],
  };
}

// 默认项目、持久化选择与解析结论挂在 registry 上，随实例一起存亡。

/**
 * 从入参里取会话标识。
 *
 * @param {any} agent
 * @returns {string}
 */
function prependContext(ours, theirs) {
  return [ours, ...(Array.isArray(theirs) ? theirs : [])];
}

/**
 * 从入参里取会话标识。
 *
 * @param {any} agent
 * @returns {string}
 */
function sessionKeyOf(agent) {
  const id = agent?.session?.id ?? agent?.sessionId ?? agent?.id;
  return typeof id === 'string' && id !== '' ? id : 'unknown-session';
}

/**
 * 把一条注入文本包装成 DSH 的 user-role 消息。
 *
 * 形状与 `@deepseek-ai/dsh-llm` 的 `createUserMessage()` 一致：除 content / source
 * 外必须带 role 与 id —— 缺这两项的消息能写盘，但会话存档重新加载时无法解码
 * （`dsh-session` 的 `assertMessageEventShape`）。
 * id 每次新建，不参与去重：`samePayload` 只比较 content 与 source。
 *
 * @param {string} text
 * @param {string} kind 'full' | 'persona'
 * @returns {{role: 'user', id: string, content: Array<{type: 'text', text: string}>, source: object}}
 */
function memoryMessage(text, kind) {
  return {
    role: 'user',
    id: randomUUID(),
    content: [{ type: 'text', text }],
    source: { kind: 'dsh-memory-go', form: 'memory-context', segment: kind },
  };
}

/**
 * 包装一条带 form 的上下文消息（文件推送 / 闭环窗口用）。
 *
 * @param {string} text
 * @param {string} segment 'file-facts' | 'wrap-up'
 * @param {string} summary 一行摘要，notice 形态必填，上限 120 字
 * @returns {{role: 'user', id: string, content: Array<{type: 'text', text: string}>, source: object}}
 */
function contextMessage(text, segment, summary) {
  return {
    role: 'user',
    id: randomUUID(),
    content: [{ type: 'text', text }],
    source: {
      kind: 'dsh-memory-go',
      form: 'notice',
      segment,
      summary: String(summary ?? '').slice(0, 120),
    },
  };
}

/** 参与「文件触碰推送」的工具：只认带 file_path 的读写类工具。 */
const FILE_TOOLS = new Set(['read', 'edit', 'write']);

/** 参与「本轮活动量」统计的工具：实质改动类。 */
const ACTIVITY_TOOLS = new Set(['edit', 'write', 'pwsh', 'bash']);

/** 每个会话每个 turn 的活动量计数，键为 `${sessionId}:${turn}`。 */
const turnActivity = new Map();

/** 每个会话当前的 turn；SessionEvent 上不带 turn，只能从 turn/start 跟。 */
const currentTurnBySession = new Map();

/**
 * 渲染「这个文件挂着哪些记忆」。
 *
 * @param {string} filePath
 * @param {{id: string, kind: string, claim: string}[]} facts
 * @returns {string}
 */
function renderFileFacts(filePath, facts) {
  const lines = facts.slice(0, FILE_PUSH_MAX).map((f) => `- [${f.kind}] ${f.claim} (${f.id})`);
  return [
    '<system-reminder>',
    `记忆里这个文件挂着 ${facts.length} 条结论（${filePath}）：`,
    ...lines,
    '',
    '上面是以前踩过的坑与做过的决定，动手前先对一眼。',
    '如果其中某条正是你这次的依据，用 memory_confirm 记一次采纳；',
    '如果发现它已经过时，用 memory_write 带 supersedes 改写它。',
    '</system-reminder>',
  ].join('\n');
}

/**
 * 渲染「本轮收尾」判断窗口。
 *
 * 输出一段带三分类清单的 system-reminder 文本；activity 为 0 时标题不带次数。
 *
 * @param {string} sessionId
 * @param {number} turn
 * @param {number} activity
 * @returns {string}
 */
function renderNudge(sessionId, turn, activity) {
  const own = serviceForSession(sessionId)?.factsOfSession(sessionId, { limit: 5 });
  const wrote = own?.facts?.length ?? 0;
  const lines = [
    '<system-reminder>',
    `## 本轮收尾（turn ${turn}${activity > 0 ? `，${activity} 次实质操作` : ''}）`,
    '',
    '这一轮结束了。按记忆协议过一遍下面三类，判断有没有值得留下的：',
    '',
    '1. **踩到的坑**：哪条命令/哪个 API 报了错，你最后怎么绕过去的？→ memory_write(kind:"pitfall")',
    '2. **做过的决定**：哪个选择会影响后续工作，为什么这么选？→ memory_write(kind:"decision")',
    '3. **状态变化**：项目进展、版本、结构有实质变化？→ memory_write(kind:"state")',
    '',
    wrote > 0
      ? `本会话已写入 ${wrote} 条；只写新的，重复的不要写。`
      : '本会话还没有写入任何记忆。',
    '',
    '三类都不成立就回一句「本轮无新增记忆」直接结束，不要为了写而写。',
    '</system-reminder>',
  ];
  return lines.join('\n');
}

/**
 * 会话 cwd 解析：把某个会话绑到它自己的项目根，返回该项目的服务实例。
 *
 * 库连接按项目分开，一个进程可同时持有多个项目的库。
 *
 * @param {any} agent
 * @param {any} ctx
 * @param {AbortSignal} [signal]
 * @returns {Promise<MemoryService | null>}
 */
async function serviceForAgent(agent, ctx, signal) {
  if (!registry) return null;
  const sessionId = sessionKeyOf(agent);
  if (registry.fixed) return registry.bindSession(sessionId, '', resolveProjectRoot);

  let cwd = '';
  try {
    // 只走 ctx.get：未 inject 的服务点属性会抛，`a ?? b` 走不到 b
    const wd = ctx?.get?.('workingDirectory');
    if (typeof wd?.ensure === 'function') cwd = await wd.ensure(agent, signal);
  } catch {
    // 服务未挂载或目录不可用（WorkingDirectoryError）：回退到会话 header
  }
  if (!cwd) cwd = agent?.session?.header?.cwd ?? agent?.cwd ?? '';
  return registry.bindSession(sessionId, cwd, resolveProjectRoot);
}

/**
 * 按会话取已经绑好的服务；没绑过就退回设置页默认项目。
 *
 * @param {string} [sessionId]
 * @returns {MemoryService | null}
 */
function serviceForSession(sessionId = '') {
  if (!registry) return null;
  const bound = registry.rootOf(sessionId);
  if (bound !== '') return registry.peek(bound);
  return registry.peek(registry.defaultRoot);
}

/**
 * 分派用的服务：显式配了 projectRoot 就一律用它，否则按会话解析。
 *
 * @param {string} [sessionId]
 * @returns {Promise<MemoryService | null>}
 */
async function openServiceFor(sessionId = '') {
  if (!registry) return null;
  if (registry.fixed) return registry.get(registry.fixedRoot);
  const id = String(sessionId ?? '');
  const bound = registry.rootOf(id);
  if (bound !== '') return registry.get(bound);
  // 带会话身份但还没绑过：按它自己的 cwd 解析，别落到默认项目上（那是串台）
  if (id !== '') {
    const root = await resolveSessionRoot(id);
    if (root !== '') return registry.get(root);
  }
  return registry.get(registry.defaultRoot);
}

/**
 * 取一个服务：只走 ctx.get，不点属性。
 *
 * cordis 中未在 inject 声明过的服务，点属性会抛异常而非返回 undefined，
 * 因此 `ctx.x ?? ctx.get('x')` 的右侧不会被求值。
 *
 * @param {string} name
 * @returns {any}
 */
function serviceOf(name) {
  try {
    return pluginCtx?.get?.(name) ?? null;
  } catch {
    return null;
  }
}

/**
 * 诊断：这条链上每个服务在不在、这个会话认不认得。
 *
 * @param {string} sessionId
 * @returns {Promise<any>}
 */
async function diagnoseSession(sessionId) {
  const id = String(sessionId ?? '');
  /** @param {string} n */
  const has = (n) => (serviceOf(n) ? 'yes' : 'no');
  const out = {
    sessionId: id,
    services: {
      sessions: has('sessions'),
      sessionQuery: has('sessionQuery'),
      workingDirectory: has('workingDirectory'),
      agents: has('agents'),
    },
  };
  try {
    const live = serviceOf('sessions')?.get?.(id);
    out.liveFound = Boolean(live);
    out.liveHeaderCwd = live?.header?.cwd ?? null;
  } catch (err) {
    out.liveError = err instanceof Error ? err.message : String(err);
  }
  try {
    const observed = await serviceOf('sessionQuery')?.observeSession?.(id);
    out.observed = observed ? Object.keys(observed) : null;
    out.observedCwd = observed?.header?.cwd ?? null;
  } catch (err) {
    out.observeError = err instanceof Error ? err.message : String(err);
  }
  out.explain = await explainSessionRoot(id);
  return out;
}

/**
 * 诊断：闭环窗口对某个会话的判定结果与会话状态。
 *
 * @param {string} sessionId
 * @param {number} turn
 * @returns {any}
 */
function diagnoseNudge(sessionId, turn) {
  const svc = serviceForSession(sessionId);
  if (!svc) return { ok: false, message: '这个会话没有对应项目库' };
  const activity = turnActivity.get(`${sessionId}:${turn}`) ?? 0;
  const gate = svc.shouldNudge(sessionId, turn, activity);
  const st = svc.sessionState(sessionId);
  return {
    ok: true,
    sessionId,
    turn,
    activity,
    gate,
    state: {
      nudgedTurn: st.nudgedTurn,
      nudgeCount: st.nudgeCount,
      lastWriteAt: st.lastWriteAt,
    },
    activityKeys: [...turnActivity.keys()].filter((k) => k.startsWith(`${sessionId}:`)),
  };
}

/**
 * 某个会话的项目根（巡检与 SSE 用）。
 *
 * 顺序：显式固定的项目 → 已绑定 → 活会话的当前工作目录 → 落盘会话的
 * header.cwd → 默认项目。取到就顺手补一次绑定，后续请求走缓存。
 *
 * @param {string} [sessionId]
 * @returns {Promise<string>}
 */
async function resolveSessionRoot(sessionId = '') {
  return (await explainSessionRoot(sessionId)).root;
}

/**
 * 解析会话的项目根，并保留每一步的结论。
 *
 * 回退到默认项目时同时返回断在哪一步（via / error）。
 *
 * @param {string} [sessionId]
 * @returns {Promise<{root: string, via: string, cwd: string, error: string}>}
 */
async function explainSessionRoot(sessionId = '') {
  const fallback = (via, cwd = '', error = '') => ({
    root: registry?.defaultRoot ?? '',
    via,
    cwd,
    error,
  });
  if (!registry) return { root: '', via: 'no-registry', cwd: '', error: '' };
  if (registry.fixed) return { root: registry.fixedRoot, via: 'fixed', cwd: '', error: '' };

  const id = String(sessionId ?? '');
  if (id === '') return fallback('no-session');

  const bound = registry.rootOf(id);
  if (bound !== '') return { root: bound, via: 'bound', cwd: '', error: '' };

  /** @type {string} */
  let cwd = '';
  /** @type {string[]} */
  const tried = [];

  // ① 活会话：直接读它当前的工作目录（可能已被 cd 改过）
  try {
    const sessions = serviceOf('sessions');
    tried.push(`sessions=${sessions ? 'yes' : 'no'}`);
    const live = sessions?.get?.(id);
    tried.push(`live=${live ? 'yes' : 'no'}`);
    if (live) {
      const wd = serviceOf('workingDirectory');
      tried.push(`wd=${wd ? 'yes' : 'no'}`);
      cwd = (wd?.get?.(live) ?? live.header?.cwd ?? '') || '';
    }
  } catch (err) {
    tried.push(`live-threw=${err instanceof Error ? err.message : String(err)}`);
  }

  // ② 停着的会话：从落盘会话头里取 cwd，不把它唤醒
  if (cwd === '') {
    try {
      const query = serviceOf('sessionQuery');
      tried.push(`query=${query ? 'yes' : 'no'}`);
      const observed = await query?.observeSession?.(id);
      tried.push(`header=${observed?.header ? 'yes' : 'no'}`);
      cwd = observed?.header?.cwd ?? '';
    } catch (err) {
      tried.push(`query-threw=${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (typeof cwd !== 'string' || cwd === '') {
    const out = fallback('no-cwd');
    out.error = tried.join('; ');
    return out;
  }

  const root = resolveProjectRoot(cwd);
  if (root === '') {
    const out = fallback('no-root', cwd);
    out.error = tried.join('; ');
    return out;
  }
  await registry.bindSession(id, cwd, resolveProjectRoot);
  return { root, via: 'cwd', cwd, error: '' };
}

/**
 * 注入去重：只比较 content 与 source（isDeepStrictEqual，与键顺序无关）。
 */
function samePayload(a, b) {
  return isDeepStrictEqual(a?.content, b?.content) && isDeepStrictEqual(a?.source, b?.source);
}

/**
 * 六个工具的 JSON Schema 参数定义。
 *
 * 返回值原样交给 `ctx.tools.register` 的 `parameters`，并成为模型的 `input_schema`，
 * 因此必须是标准 JSON Schema：根级 `required: [...]` 数组，属性内不带 `required` 布尔。
 *
 * @returns {any[]}
 */
function toolDefinitions() {
  const KIND_ENUM = ['state', 'decision', 'pitfall', 'pref', 'tech'];
  const SCOPE_ENUM = ['global', 'project', 'local'];
  const LAYER_ENUM = ['L1', 'L2', 'L3'];

  return [
    {
      name: 'memory_write',
      description: [
        '往三层树里写一条：L1 是分类、L2 是摘要、L3 是可核对的事实。',
        '',
        '**三层各写什么：**',
        `- L1（layer:"L1"）：这个领域叫什么，≤16 字，kind 恒为 topic，不带 parent。一个 scope 最多 ${L1_MAX} 个。`,
        '- L2（layer:"L2"）：这一支现在到哪了，≤60 字，parent 必须指向一条 L1。它的 claim 就是摘要。',
        '- L3（layer:"L3"）：一条断言（≤60 字）+ 一条证据指针，parent 指向一条 L2；',
        '  未归类就省略 parent，留空表示待归。',
        '',
        '什么时候该写：① 踩到一个坑并找到了原因；② 做了一个会影响后续工作的决定；',
        '③ 项目状态有了实质变化；④ 发现了一条可复用的技巧；⑤ 用户明确表达了偏好或纠正。',
        '什么时候别写：一次性的中间步骤、能从代码直接读出的东西、尚未验证的猜测。',
        '',
        '**写之前先分路：** L3 的 parent 不存在时，必须先建 L2；L2 的 parent 不存在时，先建 L1。',
        '层级校验在写入时强制（E_LAYER_SHAPE / E_PARENT_MISSING / E_LAYER_CYCLE / E_L1_TAKEN / E_L1_LIMIT）。',
        '',
        'scope 判定（命中即停）：① 与这台机器的路径/盘符/GPU/已装软件/网络有关 → local；',
        '② 关于用户本人的偏好、语言、审美、工作习惯，换任何项目都成立 → global；',
        '③ 与被记项目无关的通用工具/语言/平台知识 → global；④ 其余 → project（缺省）。',
        'global 只收 pref / pitfall / tech（外加 L1 的 topic）；state 与 decision 进 global 会被拒（E_SCOPE_KIND）。',
        '',
        'subject 是**自由标签**：不参与写入拒绝，层级由 parent 决定。',
        '',
        '**同一结论不要写两遍。** 判重是机械的，分两种形态（都按「同一 L1 枝内」比，跨分类不误杀）：',
        '  · 改写：trigram 重合率 ≥0.68 → E_NEAR_DUP',
        '  · 详略：短句整句被长句覆盖（包含度 ≥0.72）→ E_NEAR_DUP',
        '返回 E_NEAR_DUP 时 hint 里会给出该条 id：要么带 supersedes 重写它，要么把内容并进那一条。',
        '除此之外，写入结果里还有一个 `similar` 字段——同枝里有几条"有点像"的（分数 ≥0.25）。',
        '**它不拒绝，是给你看的**：先看一眼，是同一件事就 supersedes 掉旧的，是另一件事就别管它。',
        '确认要新增一条确实不同的才带 force:true；force 只跳过判重，不跳过层级校验。',
        'verified 只由人确认，模型传 verified:true 不生效。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['layer', 'claim'],
        properties: {
          layer: {
            type: 'string',
            enum: LAYER_ENUM,
            description: '必填。L1=分类（≤16 字，kind 恒为 topic）/ L2=摘要（≤60 字，必须有 parent=L1）/ L3=事实（≤60 字，建议有 parent=L2）。',
          },
          parent: {
            type: 'string',
            description: 'L2 必填：指向一条 active 的 L1。L3 可选：指向一条 active 的 L2，留空表示未归类。L1 不许带。',
          },
          claim: {
            type: 'string',
            description: 'L1 ≤16 字 / L2、L3 ≤60 字。写成一句能独立读懂的话，不要写「见上」。L2 的 claim 就是摘要。',
          },
          kind: {
            type: 'string',
            enum: KIND_ENUM,
            description: 'L3 用：state=项目进展 / decision=做过的决定 / pitfall=踩过的坑 / pref=偏好 / tech=技巧。L2 多数是 state。L1 忽略此字段（恒为 topic）。',
          },
          evidence: {
            type: 'string',
            description: 'L3 必填：证据指针（docs/x.md#L12 / 命令输出摘要 / 用户原话）。L2 可填「由哪几条 L3 支撑」（m-xxxx,m-yyyy）。',
          },
          subject: {
            type: 'string',
            description: '自由标签（可选）。只用于 memory_recall({subject}) 的跨层精确命中，不参与任何写入拒绝。',
          },
          scope: {
            type: 'string',
            enum: SCOPE_ENUM,
            description: '缺省 project。要改 scope 就新写一条并 forget 旧的。',
          },
          supersedes: {
            type: 'string',
            description: '被本条取代的旧条目 id（m-xxxxxxxx）。重写 L2 摘要时必带旧 L2 的 id，子事实会自动改挂到新摘要下。',
          },
          confidence: {
            type: 'number',
            description: '0..1，缺省 0.6。多可信。',
          },
          verified: {
            type: 'boolean',
            description: '这是给人确认用的：模型传 true 不生效，只有用户在设置页或 /memory verify 确认才置位。',
          },
          force: {
            type: 'boolean',
            description:
              '跳过判重（E_NEAR_DUP）。只在你确认这是另一件事时用；它不跳过层级校验。',
          },
        },
      },
    },
    {
      name: 'memory_recall',
      description: [
        '按需取回指针（id + claim + evidence），用来找以前的结论。',
        '',
        '**开场不要调它**：开场注入里已经有「项目脉络」（L1+L2 全量）与最近 5 条 L3。',
        '开局想知道某一支的全貌 → memory_recall({tree:true, parent:<L1 或 L2 id>})。',
        '',
        '什么时候用：准备做一件事、并且怀疑以前记过相关结论时，用 subject 精确命中或 query 收窄。',
        '什么时候不要用：① 会话开场——上面已经是全部；② 同一轮里用相同参数重复查（会直接返回上次结果）；③ 想 dump 全库。',
        '',
        '可选收窄：layer（只看 L1/L2/L3 某一层）/ parent（只看某一支）/ query（关键词）/ subject（自由标签）/ kind。',
        'limit 缺省 8，硬上限 12，超过直接拒绝；tree:true 时不受 limit 限制（展开整支）。',
        '结果带 more: N 告诉你还有多少条没给。',
        '一次查够就停；查一次不够就收窄条件再查一次，不要连环查。',
        '缺省 scope=project；只有确定这个问题与当前项目无关时才用 scope:"all"（三库合并）。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '关键词。含中文走 trigram 子串匹配，纯英文按词匹配。' },
          subject: { type: 'string', description: '精确命中自由标签。有 subject 时优先于 query，直接返回不做全文检索。' },
          layer: {
            type: 'string',
            enum: LAYER_ENUM,
            description: '只看某一层：L1 分类 / L2 摘要 / L3 事实。缺省不限层。',
          },
          parent: {
            type: 'string',
            description: '只看某一支：给 L1 的 id 得到它的全部 L2，给 L2 的 id 得到它下面的 L3。',
          },
          tree: {
            type: 'boolean',
            description: '展开整支：返回该 parent 下的全部 active 事实，不受 limit 限制。新会话"深入某一支"的唯一入口。',
          },
          kind: { type: 'string', enum: KIND_ENUM, description: '只看某一类事实。' },
          scope: {
            type: 'string',
            enum: [...SCOPE_ENUM, 'all'],
            description: '缺省 project；all = 三库合并后按分数排。',
          },
          limit: {
            type: 'integer',
            description: `返回条数，缺省 8，上限 ${LIMIT_MAX}。超过 ${LIMIT_MAX} 会被拒绝（tree:true 时不生效）。`,
          },
          includeSuperseded: { type: 'boolean', description: '连被取代的旧条目一起看（留痕、可查）。' },
          includeArchived: { type: 'boolean', description: '连被手动作废的条目一起看。' },
        },
      },
    },
    {
      name: 'memory_snapshot',
      description: [
        '给当前阶段留一个存档锚点：一个短标签 + 自动抓的 git head 与 tree hash。',
        '什么时候用：一轮大改结束、里程碑完成、或者接下来要换方向时。',
        '它不复制文件内容，也不存摘要 —— 「这一支现在到哪了」归 L2 的 claim，别再往快照里写。',
        '成本极低；频繁使用不会膨胀库。',
        '',
        '★ 状态类的旧条目不会自己消失：写完新的 state 之后，记得 supersedes 掉已经不做数的那几条',
        '（写入结果里会提示「同一支里还有 N 条更老的 state」）。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['label'],
        properties: {
          label: { type: 'string', description: '这阶段的短名字，例如「M1 完成」。' },
          scope: { type: 'string', enum: SCOPE_ENUM, description: '缺省 project。' },
        },
      },
    },
    {
      name: 'memory_confirm',
      description: [
        '把「这条记忆真的被用上了」记下来：used +1，并写一条 confirmed 反馈。',
        '',
        '**与 hits 的区别：** hits 是「被召回/被注入过」（系统自动记，你不用管）；',
        'used 是「被采纳进结论」。只有你明确拿它当依据时才算。',
        '',
        '什么时候用：',
        '  · 你按某条 pitfall 避开了坑 → confirm 它；',
        '  · 你按某条 decision 的结论做事 → confirm 它；',
        '  · 你在回复里引用了某条记忆的结论 → confirm 它。',
        '什么时候不要用：只是读了一遍、觉得有点关系，但没有真的依据它做事。',
        '',
        '也可以在 memory_write 的 evidence 里直接写 m-xxxxxxxx，系统会自动 confirm 那条。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: '被采纳的条目 id（m-xxxxxxxx）。' },
          note: { type: 'string', description: '一句话说明怎么用上的，可选。' },
        },
      },
    },
    {
      name: 'memory_lint',
      description: [
        '体检：失效引用（evidence 指向的文件已经不在了）、断掉的 supersedes 指针、各库条数，',
        '以及三层树的三类报告：空枝（L2 下没有事实）、单叶枝（只有 1 条且 30 天没被用到）、',
        '待更新摘要（stale=1 或太久没重写），外加「可拆分」候选。',
        '只报告，不改任何状态——文件被临时改名也会 stat 失败，自动处理会误杀。',
        '看到死链后自己决定：补 evidence 还是 memory_forget；看到「待更新」就重写那个 L2。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: { type: 'string', enum: SCOPE_ENUM, description: '只查某一个库；缺省三库都查。' },
        },
      },
    },
    {
      name: 'memory_forget',
      description: [
        '显式作废一条记忆（转 archived，留痕可查，不物理删除）。',
        '什么时候用：结论已经确定错了、或者被写到了错误的 scope 且你已在新 scope 重写了一条。',
        '必须给 reason——作废是有发起人和理由的动作。',
        '作废 L3 会把它的父 L2 标成「待更新」；作废 L2 会让它下面的事实变成未归类。',
        '如果只是「有了更新的说法」，用 memory_write 带 supersedes，不要用这个。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'reason'],
        properties: {
          id: { type: 'string', description: '要作废的条目 id（m-xxxxxxxx）。' },
          reason: { type: 'string', description: '为什么作废，一句话。' },
        },
      },
    },
    {
      name: 'persona_write',
      description: [
        '把一条规则写进人格文件（SOUL / IDENTITY / USER）。人格每次会话开头全量注入，',
        '写错会污染此后所有判断，所以门槛比记忆高。',
        '',
        '★ 先过这两问，再决定写到哪：',
        '问 1：这条断言一旦被质疑，我能指到一个仓库位置来核对吗（代码行 / 配置 / 命令输出 / 提交）？',
        '      能 → 用 memory_write，不要用这个。',
        '问 2：换一个完全不同的项目，它还该生效吗？',
        '      该 → 写人格（本工具）；不该 → memory_write（evidence 写「用户原话：…」）。',
        '两问都拿不准时，先问使用者「这条要进人格，还是只记这个项目的库」。',
        '',
        '三份文件分别承载：底线、表达方式、关于使用者本人的稳定事实。',
        '不要往 SOUL 写项目事实，不要往 USER 写项目决策 —— 那些是库的活。',
        '',
        '同一条规则要改，用同一个 evidence 再写一次即可原地修订，不要新增重复段落。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'title', 'rule', 'evidence'],
        properties: {
          key: {
            type: 'string',
            enum: ['SOUL', 'IDENTITY', 'USER'],
            description: '写哪一份。判定见工具描述里的三分工。',
          },
          title: {
            type: 'string',
            description: '这一条的小标题，≤24 字，例如「称呼」「版本纪律」。同一主题用同一个标题。',
          },
          rule: {
            type: 'string',
            description: '规则本身，≤200 字、1–3 行。写成"以后该怎么做"，不要写"曾经聊过什么"。',
          },
          evidence: {
            type: 'string',
            description: '来源，必填：用户原话（推荐原样引用）或具体观察依据。同一个 evidence 再写一次 = 修订。',
          },
        },
      },
    },
  ];
}

/**
 * 统一输出渲染：把工具返回值序列化成 JSON 文本。
 *
 * 配合 `output.schema: { type: 'string' }` 使用，无需为每个工具各写一套结构化 schema。
 *
 * @param {unknown} value
 * @returns {{type: 'text', text: string}[]}
 */
function renderJsonText(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return [{ type: 'text', text: text.slice(0, 12000) }];
}

/**
 * 注册五个工具。
 *
 * `@deepseek-ai/dsh-tools` 的校验要求：
 *   - `output` 必须同时有 `schema` 与 `render`，缺一个抛 TypeError；
 *   - `output.schema` 只接受受控子集：type / oneOf / properties / required /
 *     additionalProperties / items / enum / const，注解仅 description / title / default / examples；
 *   - `execute` 的返回值必须是无损 JSON（undefined / Date / Map / BigInt 会被拒绝）。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
function registerTools(ctx) {
  for (const def of toolDefinitions()) {
    ctx.effect(
      () =>
        ctx.tools.register({
          name: def.name,
          description: def.description,
          parameters: def.parameters,
          output: {
            schema: { type: 'string' },
            render: (_args, value) => renderJsonText(value),
          },
          async execute(args, exec) {
            const result = await runTool(def.name, args ?? {}, sessionKeyOf(exec?.agent));
            // execute 只返回无损 JSON；这里统一序列化成字符串，符合 output.schema
            return JSON.stringify(result ?? { ok: false, message: '没有返回值' });
          },
        }),
      `dsh-memory-go: ${def.name}`,
    );
  }
}

/**
 * 工具实现分派。
 *
 * @param {string} name
 * @param {Record<string, any>} args
 * @param {string} [sessionId] 调用方会话：决定用哪个项目的库，并落进 fact.session_id
 * @returns {Promise<any>}
 */
async function runTool(name, args, sessionId = '') {
  const service = serviceForSession(sessionId);
  if (!service || !service.ready) {
    return {
      ok: false,
      code: 'E_NOT_READY',
      message: service?.lastError || '记忆库没打开',
      hint: '看设置里「记忆系统」的状态行；/memory doctor 可看详情',
    };
  }
  switch (name) {
    case 'memory_write':
      // supersedes 后的改挂与「待更新」标记都在 write() 事务内完成，此处无需回调。
      return service.write(args, { sessionId });
    case 'memory_recall':
      return service.recall(args, { stepKey: recallStepKey(sessionId) });
    case 'memory_confirm':
      return service.confirm(String(args.id ?? ''), String(args.note ?? 'explicit'));
    case 'memory_snapshot':
      // 入参只取 label；缺失时回退 summary 与默认名
      return service.snapshot({ label: String(args.label ?? args.summary ?? '阶段存档'), scope: args.scope });
    case 'memory_lint':
      return service.lint();
    case 'memory_forget':
      return service.forget(args.id, args.reason);
    case 'persona_write':
      return personaFiles.writePersonaEntry(service.personaDir, String(args.key ?? ''), {
        title: args.title,
        rule: args.rule,
        evidence: args.evidence,
      }).then((r) => {
        // 人格变更后，下一步只重发人格段
        if (r.ok) service.markPersonaDirty();
        return r;
      });
    default:
      return { ok: false, code: 'E_UNKNOWN', message: `没有工具 ${name}`, hint: '' };
  }
}

/** 当前步骤标识，用于同轮同参召回去重。按会话分开，避免多会话互相污染。 */
const stepKeyBySession = new Map();

/**
 * @param {string} [sessionId]
 * @returns {string}
 */
function recallStepKey(sessionId = '') {
  return stepKeyBySession.get(sessionId) ?? '';
}

/**
 * 解析 /memory 子命令。
 *
 * @param {string} raw
 * @returns {{cmd: string, rest: string}}
 */
function parseCommand(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return { cmd: 'status', rest: '' };
  const m = /^(\S+)\s*([\s\S]*)$/.exec(text);
  return { cmd: (m?.[1] ?? 'status').toLowerCase(), rest: (m?.[2] ?? '').trim() };
}

/** /memory 命令定义：handler 解析子命令并返回 { kind, text }。 */
function commandDefinition() {
  return {
    name: 'memory',
    description: '记忆系统：status / tree / recall <q> / branch <id> / snapshot [label] / lint / imprint <主题> / export / doctor / verify <id>',
    async handler(invocation) {
      const { cmd, rest } = parseCommand(invocation?.rawInput);
      const sessionId = sessionKeyOf(invocation?.agent);
      // 命令属于发起它的那个会话：项目库按会话解析，不按进程
      if (invocation?.agent) await serviceForAgent(invocation.agent, pluginCtx);
      const service = serviceForSession(sessionId);
      if (!service) {
        return { kind: 'error', text: '记忆系统还没起来（插件未激活或库打不开）。' };
      }
      try {
        switch (cmd) {
          case 'status': {
            const s = await service.statusSnapshot();
            const counts = s.counts;
            const total = (counts.project ?? 0) + (counts.global ?? 0) + (counts.local ?? 0);
            const layers = s.layers ?? { l1: 0, l2: 0, l3: 0, stale: 0 };
            const lines = [
              `${s.state === 'error' ? `不可用：${s.reason}` : total === 0 ? '还没有记忆' : `${total} 条记忆`}`,
              `这个项目 ${counts.project ?? 0} · 所有项目 ${counts.global ?? 0} · 这台电脑 ${counts.local ?? 0}`,
              `L1 ${layers.l1} · L2 ${layers.l2} · L3 ${layers.l3}${
                layers.stale ? ` · 待更新 ${layers.stale} 支` : ''
              }${s.unclassified ? ` · 未归类 ${s.unclassified}` : ''}`,
              `注入 ${s.inject.tokens} / ${s.cap} tok${
                s.snapshot ? ` · 上次存档 ${formatAge(s.snapshot.ageDays)}` : ' · 从未快照'
              }`,
              `自动注入 ${s.enabled ? '开' : '关'}`,
            ];
            return { kind: 'success', text: lines.join('\n') };
          }
          case 'tree': {
            const t = service.tree('project');
            if (!t.ok) return { kind: 'error', text: t.message ?? '读不到树' };
            if (t.branches.length === 0) {
              return {
                kind: 'success',
                text: '还没有分类。用 memory_write(layer:"L1") 建一个领域，再往下挂 L2/L3。',
              };
            }
            /** @type {string[]} */
            const lines = [];
            for (const b of t.branches) {
              lines.push(`${b.claim}（${b.id}）· ${b.children.length} 支`);
              for (const c of b.children) {
                lines.push(
                  `  ${c.stale ? '⚠ ' : '  '}${c.claim}（${c.id}）· ${c.l3_count} 条事实`,
                );
              }
            }
            lines.push('', `L1 ${t.layers.l1} · L2 ${t.layers.l2} · L3 ${t.layers.l3} · 待更新 ${t.layers.stale}`);
            if (t.unclassified) lines.push(`未归类 ${t.unclassified} 条`);
            return { kind: 'success', text: lines.join('\n') };
          }
          case 'branch': {
            if (rest === '') return { kind: 'error', text: '用法：/memory branch <L1 或 L2 的 id>' };
            const b = service.branch(rest, 'project');
            if (!b.ok) return { kind: 'error', text: b.message ?? '读不到这一支' };
            const head = b.node
              ? `${b.node.layer === 'L2' ? '⚠ ' : ''}${b.node.claim}（${b.node.id}）`
              : String(rest);
            if (b.empty) return { kind: 'success', text: `${head}\n暂无事实` };
            const lines = [head];
            for (const f of b.facts) {
              lines.push(`· [${f.kind}] ${f.claim}\n  ${f.id} · ${f.age_days}d · ${f.evidence}`);
            }
            return { kind: 'success', text: lines.join('\n') };
          }
          case 'recall': {
            if (rest === '') return { kind: 'error', text: '用法：/memory recall <关键词>' };
            const r = service.recall({ query: rest, scope: 'all', limit: LIMIT_MAX }, { stepKey: `cmd:${Date.now()}` });
            if (!r.ok) return { kind: 'error', text: r.message ?? '查询失败' };
            if (r.hits.length === 0) return { kind: 'success', text: `没有匹配「${rest}」的条目。` };
            const lines = r.hits.map(
              (h) => `· [${h.layer}/${h.kind}] ${h.claim}\n  ${h.id} · ${h.scope} · ${h.evidence}`,
            );
            lines.push('', `共 ${r.total} 条，这里 ${r.returned} 条。`);
            return { kind: 'success', text: lines.join('\n') };
          }
          case 'snapshot': {
            const label = rest || '手动快照';
            const r = await service.snapshot({ label });
            if (!r.ok) return { kind: 'error', text: r.message ?? '快照失败' };
            return {
              kind: 'success',
              text: `已存档 ${r.id}${r.head_sha ? ` · ${r.head_sha.slice(0, 8)}` : '（不是 git 仓库，没抓到 head）'}`,
            };
          }
          case 'lint': {
            const r = service.lint();
            const dead = r.dead_evidence;
            const lines = [
              `指针检验 ${dead.checked} 条 · 死链 ${dead.dead} 条 · 未检 ${dead.unchecked} 条`,
            ];
            for (const item of dead.items.slice(0, 10)) {
              lines.push(`· ${item.id}: ${item.evidence}`);
            }
            if (r.dangling_supersedes.length > 0) {
              lines.push(`断掉的 supersedes 指针 ${r.dangling_supersedes.length} 处`);
            }
            // 树体检：三类报告 + 可拆分候选
            for (const s of r.stale_summaries) {
              lines.push(
                `⚠ 待更新 ${s.id}「${s.claim}」${s.reason === 'stale' ? '（子事实变过）' : `（${s.age_days} 天没重写）`}`,
              );
            }
            for (const b of r.empty_branches) lines.push(`空枝 ${b.id}「${b.claim}」下面没有事实`);
            for (const s of r.single_leaf) {
              lines.push(`单叶枝 ${s.id}「${s.claim}」只有 1 条事实（${s.leaf?.age_days ?? '?'} 天没用到）`);
            }
            for (const c of r.promote_candidates) {
              lines.push(`可拆分 ${c.parent_id} 下有 ${c.count} 条同类 ${c.kind}`);
            }
            for (const v of r.volatile_summaries) {
              lines.push(`⚠ 摘要会过期 ${v.id} 里写了${v.what}「${v.hit}」，下次升级就成假话`);
            }
            for (const a of r.aging_state) {
              lines.push(`⚠ 状态过期 ${a.id} 已 ${a.age_days} 天：「${a.claim}」还作数吗`);
            }
            const clean =
              dead.dead === 0 &&
              r.dangling_supersedes.length === 0 &&
              r.stale_summaries.length === 0 &&
              r.empty_branches.length === 0 &&
              r.volatile_summaries.length === 0 &&
              r.aging_state.length === 0;
            if (clean) lines.push('没发现问题。');
            return { kind: 'success', text: lines.join('\n') };
          }
          case 'imprint': {
            if (rest === '') return { kind: 'error', text: '用法：/memory imprint <主题>' };
            return {
              kind: 'success',
              text: [
                `「${rest}」的吸收需要读会话记录并提炼成断言——这一步要模型参与。`,
                '请在对话里直接说「把刚才关于 ' + rest + ' 的结论记下来」，我会用 memory_write 写进去；',
                '或者直接让我提炼（原文留在 session log 里，库里只存断言）。',
              ].join('\n'),
            };
          }
          case 'export': {
            const r = await service.exportView();
            if (!r.ok) return { kind: 'error', text: r.message ?? '导出失败' };
            return { kind: 'success', text: `已导出到 ${r.dir}\n${r.files.join('、')}` };
          }
          case 'doctor': {
            const d = await service.doctor();
            const lines = [
              `node ${d.node} · 库${d.ready ? '就绪' : '未就绪'}`,
              `FTS5 ${d.fts5.ok ? '可用' : `不可用：${d.fts5.reason}`}`,
              `可写性 ${Object.entries(d.writable).map(([k, v]) => `${k}=${v}`).join(' ')}`,
              `项目根 ${d.projectRoot}`,
              `人格目录 ${d.personaDir}`,
            ];
            return { kind: 'success', text: lines.join('\n') };
          }
          case 'verify': {
            if (rest === '') return { kind: 'error', text: '用法：/memory verify <id>' };
            const r = service.verify(rest);
            return r.ok ? { kind: 'success', text: `${rest} 已标记为人工确认。` } : { kind: 'error', text: r.message };
          }
          default:
            return {
              kind: 'error',
              text: `未知子命令 ${cmd}。可用：status / tree / branch / recall / snapshot / lint / imprint / export / doctor / verify`,
            };
        }
      } catch (err) {
        return { kind: 'error', text: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

/**
 * 从 DSH 工作区解析「默认项目」并开好它的库。
 *
 * 这只决定**设置页与无会话上下文**时的落点；会话自己按 cwd 归到各自项目，
 * 不在这里定。取值顺序：① 已持久化且仍在工作区内的选择 → 用它；② 未选过或
 * 已移出工作区 → 工作区第一项；③ 工作区为空 → 空选。
 *
 * @param {any} ctx
 * @returns {Promise<{root: string, reason: string, workspace: any, workspaces: any[], diag: string}>}
 */
async function resolveDefaultProject(ctx, reg) {
  if (!reg || reg.closed) return { root: '', reason: 'closed', workspace: null, workspaces: [], diag: 'closed' };
  // 配置里写死了项目：不查工作区，直接用它
  if (reg.fixed) {
    const root = reg.fixedRoot;
    reg.defaultRoot = root;
    await reg.get(root);
    reg.bound = { root, reason: 'fixed' };
    return { root, reason: 'fixed', workspace: null, workspaces: [], diag: 'fixed' };
  }

  /** @type {{id?: string, path: string, title?: string}[]} */
  let workspaces = [];
  /** @type {string} */
  let diag = 'ok';
  try {
    const reg = ctx?.workspaceRegistry ?? ctx?.get?.('workspaceRegistry');
    if (!reg) {
      // 服务缺失记为独立诊断值，与「工作区为空」区分
      diag = 'no-workspace-registry';
      log.warn('取不到 ctx.workspaceRegistry —— 检查 cordis.patch.yml 的 inject 与插件加载顺序');
    } else if (typeof reg.list !== 'function') {
      diag = 'registry-without-list';
      log.warn('workspaceRegistry 没有 list()：%o', Object.keys(reg));
    } else {
      const raw = reg.list();
      workspaces = (Array.isArray(raw) ? raw : []).map((w) => ({ id: w.id, path: w.path, title: w.title }));
      if (workspaces.length === 0) {
        // list() 是同步投影，注册表可能尚未从 storage 载入；记录可用方法以便诊断。
        diag = 'registry-empty';
        try {
          const keys = Object.getOwnPropertyNames(Object.getPrototypeOf(reg)).filter(
            (k) => k !== 'constructor' && !k.startsWith('_'),
          );
          log.warn('workspaceRegistry.list() 返回空。可用方法：%s', keys.join(', '));
          diag = `registry-empty;methods=${keys.slice(0, 12).join('|')}`;
        } catch {
          // 方法名枚举失败时忽略，不影响后续解析
        }
      }
    }
  } catch (err) {
    diag = 'registry-threw';
    log.warn('读工作区列表失败：%o', err);
  }

  const selected = reg.selected ?? { id: '', path: '' };
  const picked = pickWorkspaceProject(workspaces, selected);
  reg.defaultRoot = picked.root;
  if (picked.root !== '') {
    await reg.get(picked.root);
  }
  // 首次/回退时把结论记成"当前选中"，让设置页的下拉立刻有值
  if (picked.root !== '') {
    reg.selected = { id: picked.workspace?.id ?? '', path: picked.root };
  }
  return { root: picked.root, reason: picked.reason, workspace: picked.workspace ?? null, workspaces, diag };
}

/**
 * 把「选了哪个项目」持久化到 `$DSH_HOME/memory/selection.json`。
 *
 * 该文件只承载缓存性状态：丢失时按「未选过」处理，写入失败只记日志、不阻断。
 *
 * @param {string} dshHome
 * @param {{id?: string, path: string}} hit
 * @returns {Promise<{ok: boolean, path?: string, message?: string}>}
 */
async function persistSelection(dshHome, hit) {
  const r = await writeSelection(dshHome, { id: hit.id ?? '', path: hit.path });
  if (!r.ok) log.warn('持久化项目选择失败（本次仍生效）：%s', r.message);
  return r;
}

/** 重试参数；测试里可以缩短，生产用默认值。 */
let retryOptions = { attempts: 60, delayMs: 500 };

/**
 * 仅供测试：覆盖/恢复重试参数（传 null 恢复默认）。
 * @param {{attempts: number, delayMs: number} | null} opts
 */
export function __setRetryOptionsForTest(opts) {
  retryOptions = opts ?? { attempts: 60, delayMs: 500 };
}

/**
 * 反复尝试按工作区定默认项目，直到工作区列表非空或用尽次数。
 *
 * `workspaceRegistry.list()` 读的是它从 storage 载入的内存投影，插件 apply 时
 * 这份投影可能尚未就绪（返回空数组或抛错），单次查询结果不能当作最终结论。
 *
 * @param {any} ctx
 * @param {object} [opts]
 * @param {number} [opts.attempts]
 * @param {number} [opts.delayMs]
 * @returns {Promise<any>}
 */
async function resolveDefaultWithRetry(ctx, reg, opts = {}) {
  const attempts = opts.attempts ?? retryOptions.attempts;
  const delayMs = opts.delayMs ?? retryOptions.delayMs;
  /** @type {any} */
  let last = null;
  for (let i = 0; i < attempts; i += 1) {
    if (!reg || reg.closed) return last ?? { root: '', reason: 'closed', workspaces: [], diag: 'closed' };
    last = await resolveDefaultProject(ctx, reg);
    if (last.workspaces.length > 0) {
      reg.bound = { root: last.root, reason: last.reason };
      if (i > 0) log.info('工作区第 %d 次尝试后可用（共 %d 个）', i + 1, last.workspaces.length);
      return last;
    }
    if (i === 0) log.info('工作区尚未就绪，每 %dms 重试（最多 %d 次）', delayMs, attempts);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  reg.bound = { root: last?.root ?? '', reason: last?.reason ?? 'empty-workspace' };
  log.warn('重试 %d 次后工作区仍为空：%s', attempts, last?.diag ?? 'unknown');
  return last;
}

/**
 * @param {number|null} days
 * @returns {string}
 */
function formatAge(days) {
  if (days === null || !Number.isFinite(days)) return '—';
  if (days < 1 / 24) return '刚刚';
  if (days < 1) return `${Math.round(days * 24)} 小时`;
  return `${Math.round(days)} 天`;
}

/**
 * 读 settings 里 dsh-memory-go 命名空间的 enabled。
 *
 * @param {any} ctx
 * @returns {boolean | undefined}
 */
function readEnabledFromSettings(ctx) {
  try {
    const list = ctx.settings?.describe?.() ?? [];
    const hit = list.find((d) => d.ns === 'dsh-memory-go');
    const v = hit?.value;
    if (v && typeof v.enabled === 'boolean') return v.enabled;
  } catch {
    // settings 服务尚未就绪：沿用 config 初值
  }
  return undefined;
}

/** RPC 入口：校验方法、同源与体积后转给 rpcDispatch。 */
async function handleRpc(req, res) {
  const send = (status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(text),
      'cache-control': 'no-store',
    });
    res.end(text);
  };

  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, message: '只接受 POST' }));
    return;
  }

  // 同源检查：带 Origin 的请求，其 host 必须与 Host 头一致
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin !== '') {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      send(403, { ok: false, message: 'Origin 不合法' });
      return;
    }
    if (host !== req.headers.host) {
      send(403, { ok: false, message: '跨域请求被拒' });
      return;
    }
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) {
      send(413, { ok: false, message: '请求体过大' });
      return;
    }
    chunks.push(chunk);
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    send(400, { ok: false, message: 'JSON 解析失败' });
    return;
  }

  if (!registry) {
    send(503, { ok: false, message: '记忆系统未就绪' });
    return;
  }

  const method = String(payload?.method ?? '');
  const params = payload?.params ?? {};

  // 巡检方法是只读查询，走独立的连接池；项目由 params.sessionId 决定。
  if (method.startsWith('browse.') && browseHost !== null) {
    try {
      const out = await browseHost.rpc(method, params);
      send(out.ok === false ? 400 : 200, { id: payload?.id ?? null, ...out });
    } catch (err) {
      log.error('巡检失败：%o', err);
      send(500, { ok: false, message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  // 设置页的写方法也带会话身份时，落到那个会话的项目上
  const scoped = await openServiceFor(String(params.sessionId ?? ''));
  if (!scoped) {
    send(503, { ok: false, message: '记忆系统未就绪' });
    return;
  }

  try {
    const out = await rpcDispatch(payload, scoped, pluginCtx);
    send(out.status ?? 200, out.body);
  } catch (err) {
    log.error('rpc 失败：%o', err);
    send(500, { ok: false, message: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * RPC 方法分派。
 *
 * @param {{method?: string, params?: any, id?: any}} payload
 * @param {MemoryService} svc
 * @returns {Promise<{status?: number, body: any}>}
 */
async function rpcDispatch(payload, svc, rpcCtx = null) {
  const method = String(payload?.method ?? '');
  const params = payload?.params ?? {};
  const id = payload?.id ?? null;
  const wrap = (body) => ({ body: { id, ...body } });

  switch (method) {
    case 'status': {
      // 工作区可能晚于插件就绪：查状态时补一次默认项目，拿不到则保持现状
      if (!svc.projectRootFixed && registry.bound?.reason !== 'selected') {
        try {
          const info = await resolveDefaultProject(pluginCtx, registry);
          if (info.workspaces.length > 0) {
            registry.bound = { root: info.root, reason: info.reason };
            const fresh = registry?.peek(info.root);
            if (fresh) svc = fresh;
          }
        } catch {
          // 工作区读取失败不影响状态查询返回
        }
      }
      return wrap(await svc.statusSnapshot());
    }
    case 'setEnabled': {
      const next = params.enabled === true;
      // 内存态即时生效；持久化由 settings 文档侧负责
      const before = svc.enabled;
      svc.setEnabled(next);
      return wrap({ ok: true, enabled: svc.enabled, previous: before });
    }
    case 'persona.read': {
      const text = await personaFiles.readPersona(svc.personaDir);
      return wrap({ ok: true, persona: text });
    }
    case 'persona.write': {
      const key = String(params.key ?? 'SOUL');
      if (params.text === '') {
        const r = await personaFiles.clearPersona(svc.personaDir, key);
        svc.markPersonaDirty();
        return wrap({ ok: true, cleared: true, ...r });
      }
      const r = await personaFiles.writePersona(svc.personaDir, key, String(params.text ?? ''));
      svc.markPersonaDirty();
      return wrap({ ok: true, ...r });
    }
    case 'persona.suggestion': {
      return wrap({ ok: true, suggestion: svc.suggestion() });
    }
    case 'persona.adopt': {
      const r = await svc.adoptSuggestion(params.suggestion);
      return wrap(r);
    }
    case 'facts.list': {
      const kind = params.kind ? String(params.kind) : undefined;
      return wrap({
        ok: true,
        facts: svc.list(kind, params.status ? String(params.status) : 'active', Number(params.limit) || 50),
        counts: svc.counts(),
        layers: svc.layerCounts('project'),
      });
    }
    case 'facts.recall': {
      // 设置页搜索：与 memory_recall 共用同一条召回路径
      const r = svc.recall(
        {
          query: params.query,
          subject: params.subject,
          kind: params.kind,
          layer: params.layer,
          parent: params.parent,
          tree: params.tree === true,
          scope: params.scope || 'project',
          limit: params.limit ?? 12,
        },
        { stepKey: `ui:${Date.now()}` },
      );
      return wrap(r);
    }
    case 'facts.write': {
      // 与 memory_write 同一条写入路径与校验；经 UI 写入允许置 verified
      return wrap(svc.write(params, { allowVerified: true }));
    }
    case 'facts.forget': {
      return wrap(svc.forget(String(params.id ?? ''), String(params.reason ?? '手动忘掉')));
    }
    case 'facts.restore': {
      return wrap(svc.restore(String(params.id ?? '')));
    }

    // ── 树结构 RPC ─────────────────────────────────────────────────────────────
    case 'tree.list': {
      // 整棵树（L1 → L2），不含 L3
      return wrap(svc.tree(String(params.scope ?? 'project')));
    }
    case 'tree.branch': {
      // 某个节点下的全部 L3；给 L1 会把它下面所有 L2 的 L3 一起展开
      return wrap(svc.branch(String(params.id ?? ''), String(params.scope ?? 'project')));
    }
    case 'tree.create': {
      // 建 L1/L2/L3，走与 memory_write 完全相同的写入路径
      const r = svc.createNode({
        layer: params.layer,
        parent: params.parent,
        claim: params.claim,
        kind: params.kind,
        evidence: params.evidence,
        subject: params.subject,
        scope: params.scope || 'project',
        confidence: params.confidence,
        force: params.force,
        verified: params.verified,
        supersedes: params.supersedes,
      });
      return wrap(r);
    }
    case 'tree.updateSummary': {
      // 改 L2 摘要 = 以 supersedes 重写一条新 L2
      const id = String(params.id ?? '');
      const head = svc.describe(id);
      if (!head.ok) return wrap({ ok: false, code: 'E_NOT_FOUND', message: `没有 ${id}` });
      if (head.fact.layer !== 'L2') {
        return wrap({
          ok: false,
          code: 'E_LAYER_SHAPE',
          message: `${id} 是 ${head.fact.layer}，只有 L2 有摘要`,
          hint: '摘要只挂在 L2 上；改 L1 的名字请新建一条 L1 并 supersedes 旧的',
        });
      }
      const r = svc.createNode({
        layer: 'L2',
        parent: params.parent ?? head.fact.parent_id,
        claim: params.claim,
        // kind 从旧 L2 继承：调用方只给 id + claim，少一次出错机会
        kind: params.kind ?? head.fact.kind,
        evidence: params.evidence ?? head.fact.evidence,
        scope: head.scope,
        supersedes: id,
        force: params.force === true,
      });
      return wrap(r);
    }
    case 'tree.stale': {
      // 手工标 / 清某个 L2 的「待更新」
      const id = String(params.id ?? '');
      if (params.clear === true) return wrap(svc.clearStale(id));
      return wrap(svc.markParentStale(id));
    }

    case 'supersede.latest': {
      const pair = svc.supersedePair();
      return wrap({ ok: true, pair });
    }
    case 'lint': {
      return wrap({ ok: true, ...svc.lint() });
    }
    case 'snapshot.now': {
      // 只收 label
      const r = await svc.snapshot({ label: String(params.label ?? '手动快照') });
      return wrap(r);
    }
    case 'export': {
      return wrap(await svc.exportView());
    }
    case 'doctor': {
      return wrap({ ok: true, ...(await svc.doctor()) });
    }
    case 'project.list': {
      // 设置页的「这个项目」下拉：列出工作区，标明默认落点是哪一个
      const info = await resolveDefaultProject(pluginCtx, registry);
      return wrap({
        ok: true,
        current: registry.defaultRoot,
        reason: info.reason,
        diag: info.diag ?? 'ok',
        workspaces: info.workspaces.map((w) => ({
          id: w.id,
          path: w.path,
          title: w.title || w.path.split(/[\\/]/).filter(Boolean).pop() || w.path,
          current: w.path === registry.defaultRoot,
        })),
      });
    }
    case 'project.select': {
      // 手动选默认项目：持久化选择并开好它的库。会话自己的项目不因此改变。
      const info = await resolveDefaultProject(pluginCtx, registry);
      const wanted = String(params.id ?? params.path ?? '');
      const hit = info.workspaces.find((w) => w.id === wanted || w.path === wanted);
      if (!hit) {
        return wrap({ ok: false, code: 'E_PROJECT_UNKNOWN', message: `工作区里没有 ${wanted}` });
      }
      registry.selected = { id: hit.id, path: hit.path };
      registry.defaultRoot = hit.path;
      await registry?.get(hit.path);
      const persisted = await persistSelection(registry?.dshHome ?? '', hit);
      return wrap({ ok: true, current: registry.defaultRoot, selected: { id: hit.id, path: hit.path }, persisted });
    }
      case 'promote.candidates': {
        const db = svc.db('project');
        const list = db ? svc.promotionCandidatesOf([{ projectRoot: svc.projectRoot, db }]) : [];
        return wrap({ ok: true, candidates: list });
      }
      case 'session.diagnose': {
        // 诊断：会话 → 项目这条链上每一步的实况
        return wrap(await diagnoseSession(String(params.sessionId ?? '')));
      }
      case 'nudge.diagnose': {
        // 诊断：闭环窗口对某个会话现在会怎么判
        return wrap(diagnoseNudge(String(params.sessionId ?? ''), Number(params.turn ?? 0)));
      }
    default:
      return { status: 404, body: { id, ok: false, message: `未知方法 ${method}` } };
  }
}

/**
 * 插件入口。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config
 */
export function apply(ctx, config = {}) {
  log.setLogger(ctx.logger ?? null);
  pluginCtx = ctx;

  const initialEnabled = config.enabled !== false;
  // 同一进程内重复 apply 时，先关掉上一份注册表持有的库连接
  registry?.close();
  const owned = new ProjectRegistry({
    dshHome: config.dshHome,
    fixedRoot: config.projectRoot || '',
    enabled: initialEnabled,
    injectMaxTokens: config.injectMaxTokens || CAP,
    personaMaxTokensEach: config.personaMaxTokensEach,
  });
  registry = owned;
  // 打开人格目录与默认项目的库：失败不抛，由状态行显示 error 态
  ctx.effect(
    () => {
      let disposed = false;
      (async () => {
        // 启动即按工作区定默认项目，不等第一条 pre-step：设置页首屏就可读
        owned.selected = await readSelection(owned.dshHome);
        try {
          // 重试到工作区就绪：storage 载入是异步的，单次查询不可作为结论
          const info = await resolveDefaultWithRetry(ctx, owned);
          log.info('默认项目：%s（%s）', info?.root || '（工作区为空）', info?.reason ?? 'unknown');
        } catch (err) {
          log.warn('解析工作区失败：%o', err);
        }
        if (disposed) return;
        const svc = owned.peek(owned.defaultRoot);
        if (svc?.ready) log.info('记忆库就绪：%s', svc.paths.project);
      })().catch((err) => log.error('打开记忆库异常：%o', err));
      return () => {
        disposed = true;
        // 只关本实例持有的连接；registry 已被后续 apply 替换时不动它
        owned.close();
        if (registry === owned) registry = null;
      };
    },
    'dsh-memory-go: 项目作用域库 + 人格文件',
  );

  // 工具与命令
  ctx.effect(() => registerTools(ctx), 'dsh-memory-go: tools');
  if (ctx.commands) {
    ctx.effect(
      () =>
        ctx.commands.register({
          name: 'memory',
          description: '记忆系统：status / tree / branch / recall / snapshot / lint / imprint / export / doctor / verify <id>',
          handler: commandDefinition().handler,
        }),
      'dsh-memory-go: /memory 命令',
    );
  }

  // settings 镜像：enabled 以 settings 文档为准，落到每一份项目库上
  ctx.effect(
    () =>
      ctx.on('settings/document-updated', (ns) => {
        if (ns !== 'dsh-memory-go') return;
        const next = readEnabledFromSettings(ctx);
        if (typeof next !== 'boolean') return;
        let changed = false;
        for (const each of registry?.instances.values() ?? []) {
          if (each.enabled !== next) {
            each.setEnabled(next);
            changed = true;
          }
        }
        if (changed) log.info('自动注入已切换为 %s', next ? '开' : '关');
      }),
    'dsh-memory-go: enabled 镜像',
  );

  // 开场注入：只在会话首轮与 compaction 之后各组装一次
  ctx.effect(
    () =>
      ctx.on('agent/pre-step', async ({ agent, messages, step, turn, signal }, next) => {
        const decision = await next();
        if (decision.kind === 'reject' || signal?.aborted) return decision;

        // 先把这个会话绑到它自己的项目上，再谈开关：库都没开就没有 enabled 可判
        const svc = await serviceForAgent(agent, ctx, signal);
        if (!svc || !svc.ready || !svc.enabled) return decision;

        const sessionId = sessionKeyOf(agent);
        stepKeyBySession.set(sessionId, `${sessionId}:${turn ?? 1}:${step ?? 1}`);
        svc.endStep();

        let injected;
        try {
          injected = await svc.buildInjection({ sessionId, turn: turn ?? 1, step: step ?? 1 });
        } catch (err) {
          log.warn('组装注入失败：%o', err);
          return decision;
        }
        if (!injected) return decision;

        const desired = memoryMessage(injected.text, injected.kind);
        // 与本步已 claim 的批次做深比较，compaction 后也不会重复注入
        const batch = Array.isArray(messages) ? messages : decision.messages;
        if (Array.isArray(batch) && batch.some((m) => samePayload(m, desired))) return decision;
        if (decision.messages.some((m) => samePayload(m, desired))) return decision;

        // 插到本步最后一条 user 消息之后：用户请求在前，注入紧随其后
        const claimed = Array.isArray(decision.messages) ? decision.messages : [];
        const lastClaimedIndex = claimed.findLastIndex((m) => m?.role === 'user');
        const insertAt = lastClaimedIndex >= 0 ? lastClaimedIndex + 1 : claimed.length;
        const entered = claimed.toSpliced(insertAt, 0, desired);
        log.debug('注入 %s（%d tok，%d 条）', injected.kind, injected.tokens, injected.keptFacts ?? 0);
        return { ...decision, messages: entered };
      }),
    'dsh-memory-go: pre-step 注入',
  );

  // compaction/end → 置 rearmed，下个 pre-step 重发
  ctx.effect(
    () =>
      ctx.on('session/event', (session, event) => {
        if (event?.type !== 'compaction/end') return;
        const sessionId = session?.id ?? session?.sessionId;
        if (typeof sessionId === 'string') {
          serviceForSession(sessionId)?.markRearmed(sessionId);
          log.debug('会话 %s 压缩结束，下一步重发注入', sessionId);
        }
      }),
    'dsh-memory-go: compaction rearmed',
  );

  // 文件触碰 → 推送该文件挂着的记忆事实。
  //
  // 触发点是工具的 file_path 参数；同一会话里同一个文件只推一次，
  // 单次最多 FILE_PUSH_MAX 条。
  ctx.effect(
    () =>
      ctx.on('tools/post-execute', async (exec, _result, next) => {
        const downstream = await next();
        try {
          if (downstream.kind !== 'accept') return downstream;

          const name = String(exec?.name ?? '');
          if (!FILE_TOOLS.has(name)) return downstream;

          const args = exec?.arguments ?? {};
          const filePath = typeof args.file_path === 'string' ? args.file_path : '';
          if (filePath === '') return downstream;

          const sessionId = sessionKeyOf(exec?.agent);
          // 文件推送必须按该会话自己的项目算：别的项目的同名文件不算命中
          const svc = serviceForSession(sessionId);
          if (!svc || !svc.ready || !svc.enabled) return downstream;

          const hit = svc.factsForFile(filePath, sessionId);
          if (!hit.fresh || hit.facts.length === 0) return downstream;

          const text = renderFileFacts(filePath, hit.facts);
          const msg = contextMessage(text, 'file-facts', `${hit.facts.length} 条关联记忆`);
          log.debug('文件推送 %s（%d 条）', filePath, hit.facts.length);
          return { ...downstream, additionalContexts: prependContext(msg, downstream.additionalContexts) };
        } catch (err) {
          log.warn('文件触碰推送失败：%o', err);
          return downstream;
        }
      }),
    'dsh-memory-go: 文件触碰推送',
  );

  // 闭环窗口：每轮结束给模型一个「整理 + 记」的判断机会。
  //
  // 不是催它写，是让它自己判断该记还是跳过；所以唯一守卫是「同 turn 不重复」。
  ctx.effect(
    () =>
      ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
        try {
          if (signal?.aborted) return;

          const sessionId = sessionKeyOf(agent);
          const svc = serviceForSession(sessionId);
          if (!svc || !svc.ready || !svc.enabled) return;

          const activity = turnActivity.get(`${sessionId}:${turn ?? 0}`) ?? 0;
          const gate = svc.shouldNudge(sessionId, turn ?? 0, activity);
          if (!gate.nudge) {
            log.debug('闭环窗口跳过：%s', gate.reason);
            return;
          }

          const text = renderNudge(sessionId, turn ?? 0, activity);
          if (text === '') return;
          svc.markNudged(sessionId, turn ?? 0);
          agent.steer(contextMessage(text, 'wrap-up', '本轮收尾'));
          log.debug('闭环窗口已推送（turn=%d, activity=%d）', turn ?? 0, activity);
        } catch (err) {
          log.warn('闭环窗口推送失败：%o', err);
        }
      }),
    'dsh-memory-go: 闭环整理窗口',
  );

  // 活动量计数：turn 里的实质写操作次数。
  //
  // SessionEvent 的形状是 {type, seq, time, data}：工具名在 data.name，
  // turn 需要从最近的 turn/start 跟出来。
  ctx.effect(
    () =>
      ctx.on('session/event', (session, event) => {
        const sessionId = session?.id ?? session?.sessionId;
        if (typeof sessionId !== 'string') return;

        if (event?.type === 'turn/start') {
          const turn = Number(event?.data?.turn);
          if (Number.isFinite(turn)) {
            currentTurnBySession.set(sessionId, turn);
            turnActivity.delete(`${sessionId}:${turn}`);
          }
          return;
        }

        if (event?.type !== 'tool/call') return;
        const name = String(event?.data?.name ?? '');
        if (!ACTIVITY_TOOLS.has(name)) return;

        const turn = currentTurnBySession.get(sessionId) ?? 0;
        const key = `${sessionId}:${turn}`;
        turnActivity.set(key, (turnActivity.get(key) ?? 0) + 1);
        // 只留最近若干个 turn，避免长会话无限增长
        if (turnActivity.size > 64) {
          const keep = [...turnActivity.keys()].slice(-32);
          for (const k of [...turnActivity.keys()]) if (!keep.includes(k)) turnActivity.delete(k);
        }
      }),
    'dsh-memory-go: 活动量计数',
  );

  // 设置页 RPC 路由
  ctx.inject(['webServer'], (hostCtx) => {
    hostCtx.effect(
      () =>
        hostCtx.webServer.register({
          kind: 'exact',
          path: RPC_PATH,
          handler: handleRpc,
        }),
      'dsh-memory-go: rpc route',
    );
  });

  // 「记忆」tab 的变更流：一条 SSE 长连接，心跳与监视器都按需起。
  //
  // 巡检按会话的项目走：Client 请求与 SSE 都带 session，没带就落默认项目。
  ctx.inject(['webServer'], (hostCtx) => {
    browseHost = new BrowseHost({
      resolveRoot: (sessionId) => resolveSessionRoot(sessionId),
      explainRoot: (sessionId) => explainSessionRoot(sessionId),
      logger: ctx.logger ?? null,
    });
    if (registry) registry.onChange = (event) => browseHost?.publish(event);
    hostCtx.effect(
      () =>
        hostCtx.webServer.register({
          kind: 'exact',
          path: EVENTS_PATH,
          handler: (req, res) => browseHost.handler(req, res),
        }),
      'dsh-memory-go: browse events route',
    );
    ctx.effect(
      () => () => {
        if (registry) registry.onChange = null;
        browseHost?.dispose();
        browseHost = null;
      },
      'dsh-memory-go: browse host',
    );
  });
}

/** Cordis 插件名。 */
export const name = 'dsh-memory-go';

/**
 * 只声明必需服务；webServer 走 ctx.inject 探测。
 *
 * `workspaceRegistry` 必须在此声明：apply 阶段就要拿到工作区列表，
 * 未声明时 ctx.get() 返回 undefined，工作区会被判为空、项目空绑。
 */
export const inject = ['tools', 'commands', 'workspaceRegistry'];
