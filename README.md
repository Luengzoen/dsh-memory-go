<div align="center">

<img src="plugin/icon.svg" width="64" height="64" alt="">

# dsh-memory-go

**给 DeepSeek Harness 用的项目级跨会话记忆。**

一条记忆 = 一条带证据指针的离散断言。不是文档，不是可以一直往里堆东西的容器。

[![License](https://img.shields.io/badge/license-MIT-0b7285?style=flat-square&labelColor=1a1b1e)](LICENSE)&nbsp;[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-3b5bdb?style=flat-square&labelColor=1a1b1e)](https://nodejs.org)&nbsp;[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.2--rc.5-6741d9?style=flat-square&labelColor=1a1b1e)](https://github.com/deepseek-ai)&nbsp;[![Dependencies](https://img.shields.io/badge/dependencies-0-2f9e44?style=flat-square&labelColor=1a1b1e)](#技术栈)&nbsp;[![Tests](https://img.shields.io/badge/tests-217%20passing-2f9e44?style=flat-square&labelColor=1a1b1e)](#已知限制)&nbsp;[![Size](https://img.shields.io/badge/install-115%20KB-f08c00?style=flat-square&labelColor=1a1b1e)](#技术栈)

[中文](README.md) · [English](README.en.md)

</div>

---

## 为什么是它

对话会压缩，会话会结束，模型会忘。把结论存成聊天记录，下次还得再翻一遍；存成文档，三个月后变成一本没人读的笔记。

这个插件换了一条路：**一条记忆就是一条断言，附一条可核对的证据指针**。

```
「判重收窄到同层同父」  ← claim，60 字以内
「src/store/fact.js#L212」  ← evidence，指向能验证它的地方
```

写的时候就要说清凭什么；取的时候只拿指针，细节现取。库里有四百条还是一万条，开场成本一模一样。

## 核心特性

- **零依赖** — 运行时 0 个第三方包，0 个原生模块，0 次构建。`node:sqlite` 直接吃进 FTS5。
- **恒定注入成本** — 开场只给分类、摘要与最近 5 条，记忆部分封顶 1200 token、人格另算 360。库长到一万条，简报大小不变。
- **中文可检索** — FTS5 trigram 索引，子串匹配，不需要外部分词器，也不需要为 CJK 单独建表。
- **真相不过期** — 不设条数上限、不淘汰、不按时间衰减。旧结论只会被更新的结论**显式取代**，留痕可查。
- **进程内单例** — 随 DSH 一起出生、一起退出。没有守护进程，没有 IPC，没有孤儿。
- **三层树** — 分类 / 摘要 / 事实各管一件事，写入时强制层级校验，结构不会被用歪。
- **先查再动手** — 系统提示里常驻一段「取证顺序」：要拿既有事实作依据时先 `memory_recall`。命中按指针核对真身，没命中照常往下做，不阻塞也不反复捞。

## 架构

```
┌──────────────────────────────────────────────────────────────┐
│  DSH Host（同一进程）                                         │
│                                                              │
│   agent/pre-step ──► inject/render ──► 开场简报（≤1200 tok）  │
│   systemPrompt  ──► inject/policy ──► 取证顺序（固定策略）    │
│   memory_* 工具   ──► recall/query ──► 指针（id+claim+proof）  │
│   memory_manage   ──► store/*      ──► 写入 / 取代 / 作废      │
│   设置页 RPC      ──► tree / lint  ──► 结构与体检              │
└──────────────────────────┬───────────────────────────────────┘
                           │  node:sqlite（同步、进程内）
        ┌──────────────────┼──────────────────┐
        ▼                  ▼                  ▼
   project.db          local.db          global.db
   FTS5 trigram        FTS5 trigram      FTS5 trigram
   本项目              本机              跨项目
```

写入路径上是五道闸：形状 → 层级 → scope 与 kind 匹配 → 近似判重 → 父摘要待更新提示。拒绝码确定性判定，同样的输入永远得到同样的码。

## 性能

10,000 条事实、单进程、笔记本：

| 场景 | 结果 |
|---|---|
| 10,000 条批量写入（单事务） | 848 ms |
| 全库检索，单次召回 | **15.9 ms 平均 / 29.6 ms 最慢** |
| 开场简报 token 数（400 条库 → 10,000 条库） | 恒定，增幅 < 400 tok |

召回走 FTS5 倒排索引取候选，再按 usage / recency / confidence 重排，最后截断。不扫表，不 grep。

## 安装

```sh
dsh plugin --profile <profile> add -w "https://github.com/Luengzoen/dsh-memory-go/releases/latest/download/dsh-memory-go.tgz"
```

装完重启 DSH，设置页出现「记忆系统」分区。

改源码开发时，把 profile 依赖指到仓库里的 `plugin/` 目录：

```jsonc
// ~/.dsh/profiles/<profile>/package.json
{
  "dsh": { "profile": { "bundles": ["dsh-memory-go"] } },
  "dependencies": { "dsh-memory-go": "link:D:/path/to/dsh-memory-go/plugin" }
}
```

**运行环境**

| 项 | 要求 |
|---|---|
| DSH | `>= 0.2.2-rc.5` |
| Node | `>= 22.5` |
| 依赖 | 无 |
| 构建 | 无 |
## 怎么用

装好之后不需要学任何命令。**直接跟模型说话**，它会在合适的时机自己读写记忆。

### 让它记

```
记住：这个项目的发布流程是先跑测试再打 tag
记一下，客户要求所有接口都返回 UTC 时间
把刚才讨论出来的三个结论记下来
```

模型会判断该写成哪一层、放在哪个库，然后调用工具落盘。你会看到一条工具调用和它的结果。

### 让它查

```
上次我们定的发布流程是什么
之前踩过的那个 SQLite 锁问题的结论
这个项目现在有几支记忆，哪支过期了
```

模型先查记忆再回答。查不到它会直接说查不到，不会编。

### 让它整理

```
清理一下记忆，把不作数的清掉
体检一下记忆库，看看有没有失效的引用
把「部署」这一支的摘要更新一下
```

「清理」会做两件事：能机械判定的（断掉的指针、挂空了的孤儿、空摘要）直接处理，而且都可逆；需要读懂内容才能定的（结论是否被推翻、两条是否该合并）只列出来给你看，确认后再让它动手。

### 在设置页里看和改

DSH 设置 →「记忆系统」。四个 tab：灵魂 / 身份 / 关于我 / 记忆。前一栏是人设，最后一栏是库本身——能看分类、摘要、每一条事实，能建分类、改摘要。

右上角有「自动注入」开关。关掉之后：开场不再带记忆简报，工具照常可用，数据一条不删。

### 记忆什么时候出现

新会话开场自动带上：六个以内的分类、每个分类下的现状摘要、最近 5 条变化。这之后模型按需查，不会把整库塞进上下文。

想让它每次都看到某些内容，写进人格文件（灵魂 / 身份 / 关于我），那部分每次开场都注入。

## 快速开始

```js
memory_write({
  layer: "L3",
  kind: "decision",
  claim: "发布前先跑一遍完整测试",
  evidence: "package.json#L8"
})
```

下次开会话，开场自动带上分类、摘要与最近 5 条。其余用 `memory_recall` 现取：

```js
memory_recall({ tree: true, parent: "m-l1a2b3c4" })   // 展开整支
memory_recall({ query: "判重", layer: "L3" })          // 关键词检索
```

## 三层结构

| 层 | 是什么 | 长度 | 必填 |
|---|---|---|---|
| L1 分类 | 领域名 | 16 字 | 不带 parent |
| L2 摘要 | 这一支的现状 | 60 字 | `parent` = L1 |
| L3 事实 | 一条可核对的断言 | 60 字 | `evidence` |

一个 scope 最多 8 个 L1；L3 可以不写 `parent`。

## scope

| scope | 存什么 | 落点 |
|---|---|---|
| `project`（默认） | 本项目的进展、决定、踩坑、技巧 | `<项目>/.dsh/memory/project.db` |
| `global` | 跨项目成立的偏好、踩坑、通用技巧 | `$DSH_HOME/memory/global.db` |
| `local` | 这台机器的事实 | `<项目>/.dsh/memory/local.db` |

`state` 与 `decision` 只收 `project` / `local`。

## 工具

| 工具 | 作用 |
|---|---|
| `memory_write` | 写一条，返回写入结果或拒绝码 |
| `memory_recall` | 按关键词、标签、层级、父节点取回条目 |
| `memory_snapshot` | 记一个阶段锚点：标签 + git head 与 tree hash |
| `memory_lint` | 体检：死链、断掉的 `supersedes`、空枝、单叶枝、待更新摘要、可拆分候选 |
| `memory_clean` | 清洗：机械可判的直接处理（可逆），读懂内容的只列出来 |
| `memory_manage` | 管理动作：`status` / `tree` / `branch` / `doctor` / `verify` / `export` |
| `memory_forget` | 作废一条（转 `archived`，留痕可查） |
| `persona_write` | 写人格文件 `SOUL` / `IDENTITY` / `USER` 的一条规则 |

### `memory_manage` 参数

| `op` | 作用 |
|---|---|
| `status` | 条数、分层计数、注入预算、上次快照 |
| `tree` | 整棵三层树（L1 + L2，不含 L3），带事实条数与「待更新」标记 |
| `branch` | 某一支下的全部 active 事实，需 `id` |
| `doctor` | 环境自检：路径解析、库可写、FTS5 可用 |
| `verify` | 标记为人工确认，需 `id` |
| `export` | 导出 Markdown 视图到 `.dsh/memory/export/` |

### `memory_recall` 参数

| 参数 | 说明 |
|---|---|
| `query` | 关键词 |
| `subject` | 标签，精确命中，优先于 `query` |
| `layer` | `L1` / `L2` / `L3` |
| `parent` | 给 L1 的 id 得到它的 L2；给 L2 的 id 得到它的 L3 |
| `tree` | `true` 展开整支，不受 `limit` 限制 |
| `limit` | 缺省 8，上限 12 |
| `scope` | 缺省 `project`；`all` 为三库合并 |

### 拒绝码

| 码 | 含义 |
|---|---|
| `E_SHAPE` | `layer` 缺省、claim 为空或超长、L3 的 `evidence` 为空、`kind`/`scope` 不在枚举内 |
| `E_LAYER_SHAPE` | L1 带了 `parent` |
| `E_PARENT_MISSING` | L2/L3 的父不存在、非 `active`、或层不对 |
| `E_LAYER_CYCLE` | 父指向自己或形成环 |
| `E_L1_TAKEN` | 同 scope 已有同名 active L1 |
| `E_L1_LIMIT` | L1 已到 8 个 |
| `E_SCOPE_KIND` | `state` / `decision` 写到 `global` |
| `E_NEAR_DUP` | 同层同父下判为重复；确认是新条目就带 `force: true` |

## 配置项

| 项 | 缺省 | 说明 |
|---|---|---|
| `enabled` | `true` | 自动注入开关；关掉后简报与系统提示段都不出现，工具照常可用，数据不删 |
| `projectRoot` | `''` | 固定项目根；留空则每个会话按自己的工作目录归到各自的库 |
| `selectedProject` | `''` | 设置页选中的项目（只影响设置页与无会话上下文的入口） |
| `injectMaxTokens` | `1200` | 记忆部分的 token 上限（协议 + 脉络 + 最近变化） |
| `personaMaxTokens` | `360` | 三份人格的合计上限；超出逐档收紧，只截短不消失 |
| `personaMaxTokensEach` | `200` | 单个人格文件的起始上限 |

同一个 DSH 进程里可以同时开多个项目的会话：每份项目库独立打开，注入、写库、记忆 tab 都按会话自己的工作目录落到对应的项目上，互不串台。同时打开的库最多 6 份，超出按最久未用关掉。

## 设置页

「记忆系统」分区，四个 tab：

- **灵魂 / 身份 / 关于我**：编辑三份人格文件。
- **记忆**：左边分类与摘要，右边选中摘要及其条目。
- 「+ 新分类」建分类；条目挂在既有分类下。
- 状态行右侧是「自动注入」开关。

## 会话里的记忆 tab

任意会话的顶部 tab 条，在「轨迹」之后多一个「记忆」。它直接读 `.dsh/memory/*.db`，**只读**：不写库，也不改任何条目。

看到的是**这个会话所属项目**的库，不是设置页选中的那个：换一个项目的会话，tab 跟着换。`projectRoot` 留空时，项目由会话自己的工作目录决定（就近找 `.git` 边界）。

- 左边是库与表：`project.db`（项目记忆）、`local.db`（本机事实），目录里另有记忆库时归入「其他记忆」。表就是库里的真实表，检索用的虚表不列。
- 右边是选中表的全部字段：表头按列类型取值，列宽可拖，单元格悬停显示全文。
- 每页 100 条，翻页按行号锚定：新写入不会把你正在看的这一页顶走，只在顶部提示「N 处变动」，点一下才回到最新一页。
- 「刷新」回到第一页并重新取数。整张表在一个 DSH 生命周期内只取一次，之后靠刷新或变更提示更新。
- 插件进程内的写入会即时反映；其它进程写的库，靠文件改动触发，最迟几百毫秒。

## 技术栈

| 层 | 选型 | 理由 |
|---|---|---|
| 存储 | SQLite（`node:sqlite`） | 单文件、事务、WAL；不用装服务端 |
| 检索 | FTS5 + trigram | CJK 子串匹配，免分词器 |
| 排序 | BM25 取候选 → 自定义分数重排 | 相关性只排序，不裁决 |
| 运行时 | Node ESM，零编译 | 改完即生效，无构建链 |
| 进程 | DSH 进程内单例 | 无 IPC、无子进程、无孤儿 |

安装包 **115 KB**（tgz），解压后 390 KB，其中代码 364 KB。

## 数据位置

| 内容 | 路径 |
|---|---|
| 项目库 / 本机库 | `<项目>/.dsh/memory/{project,local}.db` |
| 全局库 | `$DSH_HOME/memory/global.db` |
| 人格文件 | `$DSH_HOME/persona/{SOUL,IDENTITY,USER}.md` |
| 导出 | `<项目>/.dsh/memory/export/` |

## 已知限制

- 一条记忆 ≤60 字。
- 一个 scope 最多 8 个 L1。
- `memory_recall` 单次最多返回 12 条。
- 人格单文件 8 KiB。
- 开场注入：记忆部分 1200 token、人格 360 token，两本账分开算。
- `memory_lint` 只检验文件路径形态的 `evidence`。

## 许可

[MIT](LICENSE) © [Luengzoen](https://github.com/Luengzoen)
