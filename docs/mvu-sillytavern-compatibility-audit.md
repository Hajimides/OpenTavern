# OpenTavern 与 SillyTavern / MVU 社区卡兼容性分析

> 审计日期：2026-08-04  
> OpenTavern 基线：`a819475b70d039704dbe1de138de3145616b50ef`  
> SillyTavern 基线：`1.18.0`，`8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8`  
> TavernHelper 基线：`4.9.1`，`813bb6f56c8091e07ed34af11bc0dc41640a331e`  
> MagVarUpdate 基线：`beta`，`b42817925d0391c15fa242a8238d2bbe28eb6319`

## 1. 结论摘要

OpenTavern 已经具备一个不错的角色扮演聊天底座：V2/V3 基础字段导入、内嵌世界书、SillyTavern 预设、世界书激活、群聊、流式生成、消息版本和本地存储都已存在。它与“只能读角色描述并聊天”的简单前端相比，完成度明显更高。

但如果最终目标是**直接兼容大量带前端美化的社区卡，尤其是 TavernHelper + MVU 卡**，当前差距仍然很大。问题不在视觉样式，而在缺少一整层运行时契约：

1. 角色卡里的 `extensions.regex_scripts` 和 TavernHelper 局部脚本没有被执行；
2. AI 消息不经过 SillyTavern 的 Markdown + 角色正则流水线，普通 HTML/代码块会被转义；
3. 没有 TavernHelper 的 iframe 前端渲染器、全局 API、事件总线和脚本生命周期；
4. 没有 MVU 的逐消息/逐 swipe 变量快照、`[InitVar]` 初始化、更新解析和事件；
5. 没有 MVU 卡常用的宏与 EJS 提示词模板语法；
6. 导出角色卡时会把原有 `extensions` 清空，产生不可逆的数据丢失。

因此，README 中“完全兼容 SillyTavern”的表述目前只适合描述部分基础数据与提示词能力，不适合描述扩展生态或 MVU 兼容性。

### 兼容度估算

以下分数是基于源码契约的工程估算，不是官方兼容认证，也不是对聊天质量的评分。

| 使用场景 | 当前兼容度 | 判断 |
|---|---:|---|
| 普通 V2/V3 文本角色卡 | 65%–75% | 大部分基础字段可导入并聊天，但字段往返、开局 swipe、宏和 PHI 有缺口 |
| 带内嵌世界书的普通卡 | 55%–70% | 支持大量 ST 世界书字段，但激活语义和模板能力并非完全等价 |
| 仅靠 HTML/CSS/正则美化的卡 | 10%–20% | 角色正则未运行，正文 HTML 默认被转义 |
| TavernHelper 前端卡 | 0%–5% | 缺扩展加载器、API、事件、DOM 契约和 iframe 运行时 |
| MVU 卡端到端运行 | 0%–5% | 缺初始化、逐消息变量、更新事件、宏模板和前端数据桥 |
| **面向“大量 MVU 社区卡”的总体就绪度** | **约 19/100** | 现有底座可复用，但关键兼容层基本尚未建立 |

## 2. 审计范围与方法

本报告进行的是静态源码和数据契约审计：

- 阅读 OpenTavern 的单页实现、README、角色卡样本和移动端结构；
- 对照 SillyTavern 1.18.0 的消息格式化、事件、角色正则和扩展加载源码；
- 对照 TavernHelper 4.9.1 的角色脚本、变量 API、事件和 iframe 前端渲染源码；
- 对照 MagVarUpdate beta 的初始化、变量快照、消息事件和公开 `Mvu` API；
- 统计仓库内 197 张 JSON 卡的扩展字段覆盖情况。

仓库内 197 张卡均可解析，其中 85 张包含额外问候语，但没有一张包含 `regex_scripts`、TavernHelper 局部脚本或内嵌 `character_book`。因此现有卡库不能作为 MVU 回归测试集。本次没有拿真实社区 MVU 卡做浏览器端到端运行，百分比分数应理解为“源码契约覆盖度”。不过下文 P0 缺口均可由直接源码证据确认，不依赖运行测试。

## 3. MVU 卡实际依赖的链路

典型 MVU 卡不是一个静态 HTML 文件，而是一条跨模块流水线：

```mermaid
flowchart LR
    A["V3 角色卡\nextensions + character_book + greetings"] --> B["SillyTavern 卡与世界书模型"]
    B --> C["角色正则\n显示/提示词/深度/编辑语义"]
    B --> D["TavernHelper 局部脚本运行时"]
    D --> E["加载 MagVarUpdate"]
    E --> F["扫描 InitVar\n建立逐消息与逐 swipe 变量"]
    F --> G["监听发送、生成、接收、编辑、切换聊天事件"]
    C --> H["把状态栏模板变成 HTML 代码块"]
    G --> H
    H --> I["TavernHelper iframe 渲染"]
    I --> J["前端调用 getChatMessages / getVariables / Mvu"]
```

OpenTavern 当前主要覆盖了 A 的一部分和 B 的大部分。从 C 开始的关键链路基本不存在，所以“卡能成功导入”不等于“MVU 卡兼容”。

## 4. 分层评分

| 层 | 权重 | 当前得分 | 主要依据 |
|---|---:|---:|---|
| V3 数据导入与无损往返 | 15 | 7 | 能导入常见字段和 `extensions`，但导出清空扩展，V3 字段不完整 |
| 世界书与提示词组装 | 15 | 9 | 功能较多，但 PHI、递归、模板和 ST 精确语义有偏差 |
| 宏与提示词模板 | 10 | 1 | 仅替换 `{{char}}` / `{{user}}` |
| Markdown / HTML 消息显示 | 10 | 2 | 仅支持特定 `details` 状态块和 `<options>`，不支持通用 Markdown/HTML |
| 角色正则流水线 | 10 | 0 | 未消费 `extensions.regex_scripts` |
| 扩展加载与事件总线 | 15 | 0 | 无 manifest 加载、事件源和扩展生命周期 |
| TavernHelper API / iframe | 15 | 0 | 无兼容 API、DOM 契约和前端 iframe 渲染 |
| MVU 变量与生命周期 | 10 | 0 | 无 InitVar、逐消息变量、swipe 变量和 MVU 事件 |
| **合计** | **100** | **19** | 适合继续建设，不适合宣称 MVU 兼容 |

## 5. 已经具备且值得保留的能力

### 5.1 角色卡和世界书底座

- `importCharacterCard()` 识别 V1/V2/V3，并保存基础字段、额外问候语和 `data.extensions`（[`index.html`](../index.html#L9794)）。
- `importCharacterBookFromCard()` 能导入 V2/V3 的 `character_book`（[`index.html`](../index.html#L9855)）。
- 世界书标准化覆盖位置、深度、角色过滤、概率、递归、分组、sticky/cooldown/delay、outlet 等大量字段（[`index.html`](../index.html#L9991)）。
- 已有 SillyTavern prompt preset 的导入、排序、marker 和 depth 注入（[`index.html`](../index.html#L18135)）。

### 5.2 对话与持久化底座

- 消息编辑、删除、重新生成、继续生成和回答版本已经存在；
- 对话、角色库、世界书和设置有统一持久化；
- OPFS / IndexedDB / localStorage 的兼容和迁移工作较完整；
- 群聊、流式输出和移动端外壳已经形成产品能力。

这些能力意味着不需要重写聊天产品本身。真正需要新增的是一个独立的“ST 扩展兼容内核”。

## 6. 关键缺口

### P0-1：角色卡导出会破坏扩展数据

导入时 `extensions: data.extensions || {}` 会保留扩展对象，但导出时硬编码为 `extensions: {}`（[`index.html`](../index.html#L19726)），之后只可能重新写入 `extensions.world`。

直接后果：

- `extensions.regex_scripts` 丢失；
- `TavernHelper_scripts` 或 TavernHelper 新版嵌套设置丢失；
- `depth_prompt`、talkativeness、第三方扩展私有字段丢失；
- 一张可在 SillyTavern 中工作的卡，经 OpenTavern 导出后可能永久失去前端和变量能力。

应先建立“原始 V3 数据为真源”的无损模型。未知字段必须原样保留，编辑时只覆盖用户实际修改的字段。没有这一层，后续任何兼容工作都会被导入/导出链路反复破坏。

### P0-2：消息正文没有 SillyTavern 的格式化流水线

OpenTavern 的 `renderAssistantContent()` 最终主要调用 `escapeHtml()`；只有命中特定文本的 `<details>` 状态块和 `<options>` XML 会生成 HTML。允许标签也被限制为 `details/summary/div/br/span/b/strong`，并禁止 `style`、`class`、`id`（[`index.html`](../index.html#L19954)）。

SillyTavern 则按以下顺序处理消息：

1. 执行角色正则；
2. 用 Showdown 转为 Markdown HTML；
3. DOMPurify 清洗；
4. 对 `<style>` 做消息作用域处理。

证据见 SillyTavern [`messageFormatting()`](https://github.com/SillyTavern/SillyTavern/blob/8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8/public/script.js#L1753)：角色正则在 L1809，Markdown 在 L1880，DOMPurify 在 L1908。

直接后果：Markdown 表格、折叠块、复杂状态栏、内联样式、代码块前端和大多数社区美化都会显示为原始文本或被剥离。

### P0-3：角色正则完全没有运行

SillyTavern 会从 `characters[this_chid].data.extensions.regex_scripts` 读取角色局部正则，并区分 AI 输出、用户输入、世界书、slash command、reasoning，以及 `markdownOnly`、`promptOnly`、`runOnEdit`、深度区间等语义。证据见 [regex engine](https://github.com/SillyTavern/SillyTavern/blob/8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8/public/scripts/extensions/regex/engine.js#L108) 和 [`getRegexedString()`](https://github.com/SillyTavern/SillyTavern/blob/8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8/public/scripts/extensions/regex/engine.js#L334)。

OpenTavern 虽保存了 `character.extensions`，但没有任何代码消费 `extensions.regex_scripts`。这会同时破坏两件事：

- 用于显示的正则不能把占位符/代码转成状态栏；
- 用于提示词的正则不能从发给模型的内容中移除 `<UpdateVariable>` 等内部块。

对 MVU 来说，这是端到端链路中的第一个硬阻断点。

### P0-4：没有 TavernHelper 兼容运行时

TavernHelper 当前暴露的不只是几个工具函数，而是一套较大的运行时：`getChatMessages`、`setChatMessages`、变量读写、世界书读写、生成、宏、slash、脚本按钮、正则和事件等，集中在 [`getTavernHelper()`](https://github.com/N0VI028/JS-Slash-Runner/blob/813bb6f56c8091e07ed34af11bc0dc41640a331e/src/function/index.ts#L210)。

它还依赖 SillyTavern DOM：`#chat > .mes`、`.mes_text` 和 `mesid`，并在角色消息渲染、消息更新、swipe 等事件后重新扫描前端代码块（[message runtime](https://github.com/N0VI028/JS-Slash-Runner/blob/813bb6f56c8091e07ed34af11bc0dc41640a331e/src/store/iframe_runtimes/message.ts#L8)）。

OpenTavern 当前 DOM 是 `.msg-enter` / `.msg-bubble`，没有 `.mes`、`.mes_text`、`mesid`，也没有兼容事件。因此不能把 TavernHelper 的 bundle 简单插入页面；即使脚本加载成功，它仍会找不到聊天 DOM 和数据 API。

### P0-5：没有前端代码块到 iframe 的渲染器

TavernHelper 会识别包含 `html>`、`<head>` 或 `<body` 的消息代码块，把它包装为 `TH-render`，再通过 `srcdoc` 或 Blob URL 创建 iframe。iframe 中注入 lodash、TavernHelper、SillyTavern context、jQuery、Vue、YAML 等环境，并自动调整高度。证据见：

- [前端识别](https://github.com/N0VI028/JS-Slash-Runner/blob/813bb6f56c8091e07ed34af11bc0dc41640a331e/src/util/is_frontend.ts#L1)
- [iframe 文档生成](https://github.com/N0VI028/JS-Slash-Runner/blob/813bb6f56c8091e07ed34af11bc0dc41640a331e/src/panel/render/iframe.ts#L78)
- [iframe 挂载](https://github.com/N0VI028/JS-Slash-Runner/blob/813bb6f56c8091e07ed34af11bc0dc41640a331e/src/panel/render/Iframe.vue#L2)
- [父页面 API 注入](https://github.com/N0VI028/JS-Slash-Runner/blob/813bb6f56c8091e07ed34af11bc0dc41640a331e/src/iframe/predefine.js#L1)

OpenTavern 没有 `iframe`、`srcdoc`、`postMessage` 或等价的前端挂载逻辑。因此所有依赖 `getChatMessages(getCurrentMessageId())` 的状态栏都会失败。

### P0-6：没有 MVU 的变量状态机

MagVarUpdate 不是一次字符串替换。它至少依赖以下状态：

- 每个消息和每个 swipe 的变量快照；
- `stat_data`、schema、初始化世界书记录；
- 从 `[InitVar]` 世界书和开场白 `<initvar>` 加载初值；
- 在 MESSAGE_SENT、MESSAGE_RECEIVED、GENERATION_STARTED、CHAT_CHANGED 等事件中维护状态；
- 在编辑、删除、重生成和切换 swipe 后恢复正确快照；
- 暴露 `Mvu.getMvuData()`、`replaceMvuData()` 和变量更新事件。

证据见 MVU 的 [初始化流程](https://github.com/MagicalAstrogy/MagVarUpdate/blob/b42817925d0391c15fa242a8238d2bbe28eb6319/src/function/initvar/variable_init.ts#L21)、[消息监听](https://github.com/MagicalAstrogy/MagVarUpdate/blob/b42817925d0391c15fa242a8238d2bbe28eb6319/src/function/update/index.ts#L7)、[全局 API](https://github.com/MagicalAstrogy/MagVarUpdate/blob/b42817925d0391c15fa242a8238d2bbe28eb6319/src/function/global/index.ts#L28) 和 [事件定义](https://github.com/MagicalAstrogy/MagVarUpdate/blob/b42817925d0391c15fa242a8238d2bbe28eb6319/src/variable_def.ts#L177)。

OpenTavern 现有 response versions 可以作为 swipe/版本模型的部分基础，但没有逐版本变量数据，也没有兼容读写 API。仅在模型输出中识别 `_.set()` 而不做快照和回滚，会在重新生成、编辑和删除消息时迅速造成变量错位。

### P0-7：宏与 EJS 模板不兼容

OpenTavern 的 `replacePlaceholders()` 只处理 `{{char}}` 和 `{{user}}`（[`index.html`](../index.html#L9938)）。典型 MVU 卡还会使用：

- `{{get_message_variable::stat_data}}`；
- `getvar("stat_data")`；
- `<% if (...) { %>` / `<%- ... %>`；
- TavernHelper 宏、消息 ID、脚本变量和世界书变量。

MVU 官方教程明确依赖这些语法来把当前变量注入提示词和生成状态栏。即使未来加入变量存储，如果模板阶段仍不执行，模型也看不到当前状态，前端也读不到正确变量。

### P1-1：额外问候语已导入，但用户无法选择

OpenTavern 会保存 `alternate_greetings`，但新建聊天和导入卡后始终只把 `first_mes` 放入消息（[`index.html`](../index.html#L14445)）。SillyTavern 会把首条消息和额外问候语建成 swipes（[source](https://github.com/SillyTavern/SillyTavern/blob/8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8/public/script.js#L7660)）。

这对 MVU 不是纯 UI 差异：不同开局经常在 greeting 中携带不同 `<initvar>` 或 `<UpdateVariable>`。仓库已有 85 张卡包含额外问候语，所以该缺口也影响现有普通卡。

### P1-2：卡片 PHI 被显式忽略

代码注释明确说明角色卡 `post_history_instructions` 被忽略，只注入用户设置中的自定义 PHI（[`index.html`](../index.html#L9958)）。这与 SillyTavern 角色卡语义不等价，也会改变部分社区卡的提示词行为。

### P1-3：V3 数据模型不是无损模型

当前内部角色对象只提取少量字段。`creator`、`character_version`、`nickname`、`group_only_greetings`、`creator_notes_multilingual`、`assets`、`source` 和未知 V3/扩展字段没有形成统一的可往返模型。

建议保存：

```text
character.rawCard       原始完整 V3 data
character.editOverlay   OpenTavern 编辑器实际修改的字段
character.runtime       对话期派生信息、预览图和注册表信息
```

导出时用结构化合并生成结果，而不是重新手写一个字段子集。

### P1-4：世界书“功能很多”不等于 ST 精确等价

现有世界书实现值得保留，但仍有以下偏差风险：

- 递归只做一层，且通过拼接全部 key 后做一次包含判断，和逐 key 匹配不等价；
- group scoring 是简化启发式；
- token 估算固定按字符数 `/3.6`；
- 概率、缓存、递归和 timed effects 的交互未与 ST 做 golden test；
- disabled 的 `[InitVar]` 条目在 MVU 中仍会被初始化扫描，而普通世界书过滤逻辑不会这样做；
- 没有模板渲染后的二次语义。

这些问题不应阻塞最早的 UI 兼容原型，但会影响“同一张卡在两边行为一致”的目标。

## 7. 推荐实现路线

### 阶段 0：先消除数据损坏

目标：任何卡进入 OpenTavern 再导出，不丢未知字段。

1. 建立完整 V3 raw-card 模型和 schema 校验；
2. 导入/编辑/导出改成结构化合并；
3. 支持 greeting swipes 和 `group_only_greetings`；
4. 为 `regex_scripts`、TavernHelper scripts、assets 和未知扩展建立往返测试；
5. 把 README 的兼容声明改为可验证的能力范围。

这一阶段不能让 MVU 跑起来，但能防止用户的社区卡被 OpenTavern 破坏。

### 阶段 1：实现“无脚本美化卡”兼容

目标：先覆盖角色正则 + Markdown/HTML 状态栏。

1. 建立统一 `formatMessage(message, context)` 流水线；
2. 实现 ST regex placements、display/prompt 分流、min/max depth、runOnEdit；
3. 接入成熟 Markdown 解析器和 DOMPurify；
4. 对 `<style>` 做消息容器作用域改写；
5. 给角色正则增加首次启用确认和单卡开关；
6. 在 DOM 上提供 `.mes`、`.mes_text`、`mesid` 的兼容标记，或做显式适配层。

完成后，纯正则/HTML 美化卡的覆盖率可从约 10%–20% 提升到约 50%–65%，但 MVU 仍不会工作。

### 阶段 2：建立最小 TavernHelper 兼容内核

不要尝试一次复刻 TavernHelper 全部 API。先根据真实卡片调用频率实现最小子集：

```text
事件：eventOn / eventOnce / eventEmit + tavern_events
消息：getChatMessages / setChatMessages / getCurrentMessageId / getLastMessageId
变量：getVariables / replaceVariables / updateVariablesWith
世界书：getLorebookEntries / getCharWorldbooks
宏：substitudeMacros（保留社区拼写）
显示：formatAsDisplayedMessage / refreshOneMessage
全局：window.TavernHelper / window.SillyTavern.getContext()
```

同时把内部消息模型升级为：消息 ID、swipes、当前 swipe、每个 swipe 的 metadata/data、reasoning、隐藏状态和兼容角色名。

### 阶段 3：安全的前端 iframe 运行时

推荐默认使用隔离 iframe：

- `sandbox="allow-scripts"`，不加 `allow-same-origin`；
- 父子页面只通过 `postMessage` RPC 传递允许的能力；
- 每张卡首次执行脚本前显示来源、哈希、网络域名和权限；
- 远程 `import` 默认禁用，用户信任后按卡授权；
- API key、OPFS、localStorage、任意 fetch 和父 DOM 不直接暴露；
- 自动高度、主题变量、头像 URL 和消息变量通过 RPC 提供。

为了兼容依赖 `window.parent` 的旧卡，可额外提供“完全兼容模式”，但必须明确标记为高风险、按卡授权，不能作为默认模式。

### 阶段 4：实现 MVU adapter

建议在 OpenTavern 内实现 MVU 协议适配器，而不是直接把当前 MVU bundle 无条件注入主页面：

1. 扫描启用世界书中名称含 `[InitVar]` 的条目，包括 disabled 条目；
2. 解析 greeting 的 `<initvar>` / `<UpdateVariable>`；
3. 为每个 message swipe 保存完整变量快照；
4. 实现 `_.set` 等更新命令和 schema 约束；
5. 在编辑、删除、重新生成、swipe 切换时恢复/重算变量；
6. 提供 `window.Mvu` 最小 API 与事件；
7. 支持 `{{get_message_variable::...}}`、`getvar()` 和所需 EJS 子集；
8. 最后再接额外模型解析、function calling 和高级请求过滤。

### 阶段 5：扩大 TavernHelper API 覆盖

使用真实卡片测试结果驱动补齐按钮、slash、prompt inject、worldbook 写入、generate、音频等低频 API。不要把“完整复刻 TavernHelper”作为第一个里程碑，否则范围会失控。

## 8. 推荐架构边界

当前 `index.html` 约 22,667 行、约 1.2 MB。继续把扩展兼容代码直接加入单文件，会使事件顺序、消息回滚和安全审计难以测试。建议至少拆出以下边界，即使最终仍打包回单文件：

```text
compat/card-v3             V3 原始数据、校验、无损导入导出
compat/st-regex            ST 正则读取、权限、display/prompt 流水线
compat/st-events           事件常量、顺序和异步派发
compat/message-adapter     内部消息 <-> ST/TavernHelper 消息模型
compat/macro-runtime       宏和受限模板执行
compat/tavernhelper        最小全局 API 与 RPC handler
compat/frontend-runtime    隔离 iframe、主题、自动高度、资源策略
compat/mvu                 InitVar、快照、命令和 Mvu API
```

核心原则是：内部数据模型可以与 SillyTavern 不同，但边界行为必须有明确 adapter 和 golden tests。

## 9. 验收测试矩阵

在宣称 MVU beta 兼容前，至少需要以下自动化用例：

| 编号 | 用例 | 通过标准 |
|---|---|---|
| C1 | V3 未知扩展往返 | 导入再导出后未知字段深度相等 |
| C2 | `regex_scripts` 往返 | 脚本内容、顺序、placement 和 flags 不变 |
| C3 | greeting swipes | 首条和所有额外问候可选择，变量互相独立 |
| C4 | display/prompt 正则分流 | 同一脚本在 UI 和发给模型的文本上符合 ST 语义 |
| C5 | Markdown/HTML/CSS | 表格、details、style 和 code block 安全且正确显示 |
| C6 | 前端 iframe | 状态栏加载、自动高度、移动端不溢出、主题可读 |
| C7 | TavernHelper 消息 API | 读写当前层、负数 depth、refresh 行为正确 |
| C8 | 事件顺序 | send → generation start → receive → render → end 可重复验证 |
| C9 | MVU InitVar | disabled `[InitVar]`、开局覆盖和多世界书合并正确 |
| C10 | MVU 更新 | `_.set` 后 stat/schema/显示数据和消息快照一致 |
| C11 | swipe / regenerate | 切换回答版本后变量恢复到对应快照 |
| C12 | edit / delete | 修改历史消息后后续变量按策略重算或明确失效 |
| C13 | 安全权限 | 未信任卡不能执行远程脚本或读取敏感存储 |
| C14 | Android WebView | iframe、Blob URL、网络策略和返回键行为一致 |

建议测试集至少包含：一张纯文本 V3 卡、一张角色正则美化卡、一张 TavernHelper 静态前端卡、一张经典 MVU 卡、一张新版 beta MVU 卡和一张恶意权限测试卡。

## 10. 安全风险

实现 MVU 兼容等价于允许角色卡运行 JavaScript。角色卡脚本可能：

- 读取聊天记录、角色卡、世界书、API 配置和本地存储；
- 向外部域名上传数据；
- 修改或删除消息；
- 无限生成、发起网络请求或占用 CPU；
- 在 Android WebView 中接触原生 bridge 暴露的能力。

TavernHelper 当前 iframe 为兼容性直接注入父页面对象，且 iframe 没有 sandbox。这种做法兼容面广，但不适合在 OpenTavern 中无提示复制，因为 OpenTavern 还保存 API 设置并提供移动端 bridge。

推荐提供两种清晰模式：

| 模式 | 默认 | 能力 | 兼容性 | 风险 |
|---|---|---|---|---|
| 安全模式 | 是 | sandbox + RPC allowlist + 域名授权 | 中高，旧卡可能需适配 | 可控 |
| 完全兼容模式 | 否 | 更接近 TavernHelper 的父页面访问 | 最高 | 高，必须按卡信任 |

“为了兼容而直接 `eval` 角色卡脚本”不是可接受的默认实现。

## 11. 工作量判断

这不是一个“增加 HTML 白名单”级别的改动。以一名熟悉当前代码的高级前端工程师估算：

- 选定少量已知 MVU 卡，做出可演示的兼容原型：约 3–5 工程周；
- 做到大量社区卡可用、包含无损导入导出、swipe 变量、权限和 Android 回归：约 8–12 工程周；
- 追求 TavernHelper 大部分公开 API 和 SillyTavern 行为级兼容：应按持续维护的兼容项目看待，而不是一次性功能。

最大的不确定性不是 MVU 命令解析，而是社区卡使用了多少未文档化的 TavernHelper API、父页面 DOM 和远程脚本。

## 12. 最终判断

OpenTavern 与 SillyTavern 在“聊天产品能力”上的差距没有表面看起来那么大；已有的提示词、世界书、存储和消息版本代码有复用价值。

但在“扩展生态 ABI”上，两者目前不是同一层级。对普通文本卡，OpenTavern 已可用；对前端美化卡和 MVU 卡，当前基本属于**能保存部分数据，但不能运行其预期行为**。

最合理的目标不是短期宣称“完整 SillyTavern 兼容”，而是按以下可验证层级推进：

1. V3 无损兼容；
2. ST 角色正则 + Markdown/HTML 兼容；
3. TavernHelper 最小 API + 安全 iframe；
4. MVU 变量快照和事件兼容；
5. 依据真实卡片逐步扩大 API 覆盖。

完成第 1–2 层后，可覆盖大量静态美化卡；完成第 3–4 层并通过上述回归矩阵后，才适合对外称为“MVU beta 兼容”。

## 参考源码

- [SillyTavern 1.18.0](https://github.com/SillyTavern/SillyTavern/tree/8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8)
- [TavernHelper 4.9.1](https://github.com/N0VI028/JS-Slash-Runner/tree/813bb6f56c8091e07ed34af11bc0dc41640a331e)
- [MagVarUpdate beta](https://github.com/MagicalAstrogy/MagVarUpdate/tree/b42817925d0391c15fa242a8238d2bbe28eb6319)
- [MVU 教程](https://github.com/MagicalAstrogy/MagVarUpdate/blob/b42817925d0391c15fa242a8238d2bbe28eb6319/doc/tutorial.md)
