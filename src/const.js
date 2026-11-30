// 全部对外阈值与枚举集中在本文件。
// 改行为只改这里，不要散落到各模块。

/** 开场注入的 token 硬顶，超出即压缩。 */
export const CAP = 1200;

/** 注入分段预算：四段之和 = CAP。 */
export const SEG = {
  /** 协议头段（从属声明 + Using memory + stats），永不压缩。 */
  protocol: 480,
  /** L1+L2 脉络段，永不整条丢；超预算时压 L2 文字。 */
  tree: 400,
  /** 最近 N 条 L3 段。 */
  recent: 250,
  /** stats 行段。 */
  stats: 70,
};

/** 开场注入里「最近变化」带出的 L3 条数。 */
export const RECENT_N = 5;

/** 三层的枚举值。 */
export const LAYERS = ['L1', 'L2', 'L3'];

/** L1 分类数量硬上限，超出即拒绝。 */
export const L1_MAX = 8;

/** L1 分类名的字数上限。 */
export const L1_CLAIM_MAX = 16;

/** L2 摘要超过这么多天没重写，lint 报「待更新」。 */
export const STALE_DAYS = 30;

/** L3 `state` 类事实的新鲜期（天）；超过即进 lint 的 `aging_state`。 */
export const STATE_SHELF_DAYS = 14;

/** L2 摘要里禁止出现的、会过期的字面量形态。 */
export const VOLATILE_IN_SUMMARY = [
  { re: /\bv?\d+\.\d+\.\d+\b/, what: '版本号' },
  { re: /\d+\s*项测试/, what: '测试条数' },
  { re: /\d+\s*条(事实|结论|记忆)/, what: '条数' },
];

/** L3 集群提升为 L2 的条数门槛；lint 只出候选，不自动执行。 */
export const PROMOTE_MIN = 5;

/** 召回检索阶段的候选集上限。 */
export const CANDIDATES = 50;

/** recall 的 limit 硬上限，超过直接拒绝。 */
export const LIMIT_MAX = 12;

/** recall 的 limit 缺省值。 */
export const LIMIT_DEFAULT = 8;

/** 人格单个文件的注入配额（token），超出截断。 */
export const PERSONA_SEG = 200;

/** 近似去重阈值：trigram 重合率，达到即判重复。 */
export const NEAR_DUP_SIM = 0.68;

/** 包含度阈值：短句被长句覆盖的比例，达到即判「同一结论的详略」。 */
export const COVER_DUP_MIN = 0.72;

/** 可疑阈：同枝内相似度超过它即列入写入结果的 `similar`，只提示不拒绝。 */
export const SUSPECT_SIM = 0.25;

/** 写入结果里最多列几条可疑条目。 */
export const SUSPECT_TOP = 3;

/** claim 的 Unicode 字符数上限；L1 用 L1_CLAIM_MAX。 */
export const CLAIM_MAX = 60;

/** snapshot.summary 的字数上限。 */
export const SUMMARY_MAX = 200;

/** 人格单文件字节上限。 */
export const PERSONA_FILE_MAX = 8 * 1024;

/** token 估算：中英混排的字节/词元比，取保守值。 */
export const BYTES_PER_TOKEN = 3.2;

/** fact.kind 的六种取值。 */
export const KINDS = ['state', 'decision', 'pitfall', 'pref', 'tech', 'topic'];

/** L3 允许的 kind；topic 只给 L1 用。 */
export const FACT_KINDS = ['state', 'decision', 'pitfall', 'pref', 'tech'];

/** L1 分类的 kind 恒为它，不允许模型自选。 */
export const TOPIC_KIND = 'topic';

/** 三个 scope。 */
export const SCOPES = ['global', 'project', 'local'];

/** global 只收这几类 kind；state / decision 写进 global 直接拒绝。 */
export const GLOBAL_KINDS = ['pref', 'pitfall', 'tech', 'topic'];

/** kind 权重微调（乘法）。 */
export const KIND_WEIGHT = {
  decision: 1.15,
  pitfall: 1.15,
  pref: 1.1,
  state: 1.0,
  tech: 0.95,
  topic: 1.0,
};

/** 排序分权重。 */
export const W = {
  usage: 0.4,
  recency: 0.3,
  confidence: 0.2,
  verified: 0.1,
};

/** recency 半衰期（天）。 */
export const RECENCY_HALF_LIFE_DAYS = 21;

/** 记忆条目的状态取值。 */
export const STATUSES = ['active', 'superseded', 'archived'];

/** schema 版本，迁移由它驱动。 */
export const SCHEMA_VERSION = 3;

/** 三份人格文件的文件名与展示名。 */
export const PERSONA_FILES = [
  { key: 'SOUL', file: 'SOUL.md' },
  { key: 'IDENTITY', file: 'IDENTITY.md' },
  { key: 'USER', file: 'USER.md' },
];

/** 状态行「最近取代」的统计窗口（天）。 */
export const SUPERSEDED_WINDOW_DAYS = 7;

/** 人格吸纳建议条的触发门槛：global 的 confirmed pref 条数。 */
export const PERSONA_SUGGEST_MIN = 5;

/** 闭环整理窗口：一个会话最多提醒几次。 */
export const NUDGE_MAX_PER_SESSION = 3;

/** 闭环整理窗口：本 turn 至少发生多少次实质工具调用才提醒。 */
export const NUDGE_MIN_ACTIVITY = 4;

/** 闭环整理窗口：距上次写入多久之内不提醒（毫秒）。 */
export const NUDGE_COOLDOWN_MS = 10 * 60 * 1000;

/** 文件触碰推送：一次最多推几条关联事实。 */
export const FILE_PUSH_MAX = 6;

/** 记忆库巡检：每页条数缺省值与硬上限。 */
export const BROWSE_PAGE = 100;
export const BROWSE_PAGE_MAX = 500;

/** 巡检单元格的取值字符上限，超出截断并标记（tooltip 只拿得到这一段）。 */
export const BROWSE_CELL_MAX = 4000;

/** 导出目录名（相对 .dsh/memory/）。 */
export const EXPORT_DIR = 'export';

/** 项目库与本地库的文件名（相对 .dsh/memory/）。 */
export const DB_FILE = {
  project: 'project.db',
  local: 'local.db',
};

/** 全局库相对 $DSH_HOME 的路径。 */
export const GLOBAL_DB_REL = ['memory', 'global.db'];

/** 人格目录相对 $DSH_HOME 的路径。 */
export const PERSONA_DIR_REL = ['persona'];
