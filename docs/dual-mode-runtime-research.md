# OpenTavern 双模式运行时研究报告

> 研究日期：2026-08-05  
> 修订日期：2026-08-05（安全评审修订）  
> 状态：**设计研究 / 当前版本不宜按旧 L2·L3 定义直接实现**  
> 关联文档：  
> - [mvu-sillytavern-compatibility-audit.md](./mvu-sillytavern-compatibility-audit.md)  
> - [phase3-frontend-runtime-report.md](./phase3-frontend-runtime-report.md)  
> - [phase4-mvu-adapter-report.md](./phase4-mvu-adapter-report.md)  
> - [phase4-l3-networked-report.md](./phase4-l3-networked-report.md)  
> - [phase2-tavernhelper-kernel-report.md](./phase2-tavernhelper-kernel-report.md)  
> 参考样本卡：`32832f29499174b4.png`（周防有希，真实社区 MVU 卡）

## 0. 修订说明

本版根据安全与工程评审修订，相对初稿的关键变化：

| 主题 | 初稿问题 | 本版结论 |
|---|---|---|
| 权限梯度 | L2=远程白名单一键；L3=`same_origin_iframe` | **重画 L0–L4**；删除「给当前 srcdoc iframe 加 allow-same-origin」 |
| 远程依赖 | 域名白名单 + 可选 SRI | **宿主下载、强制 SHA-256 钉死、缓存为本地不可变资源后无网执行**；运行期联网单独成档 |
| 授权键 | 笼统「内容哈希」 | **可执行授权清单**（卡内容 + 依赖摘要 + 权限 + Runtime ABI） |
| 正则 | placement 与 display/prompt 易混 | **sourcePlacement × processingPhase** 矩阵 |
| Safe 现状 | 假设「只读 RPC」 | 承认**文案与能力不一致**，Phase 0 先收紧 |
| 降级/撤销 | 过于乐观 | 副作用后不可假装无痕回退；事务与单一写入者 |
| 模板 | 「受限 EJS」 | 改称**声明式模板子集**，不承诺完整 EJS |
| 验收 | 少量原型卡 ≈ 大量可用 | 拆成三层验证；原型卡只做冒烟 |
| 威胁模型 | 偏重 API Key | **聊天、提示词、角色卡、世界书、生成额度**同为敏感资产 |

**仍保留的不变量：** Safe 协议优先；按卡授权；唯一变量真源；禁止密钥与原生 bridge；不对普通用户提供主页面裸执行。

---

## 1. 研究背景与问题

OpenTavern 已完成阶段 0–4 的兼容地基（V3 无损导出、角色正则与格式化、最小 TavernHelper RPC、安全 iframe、受限 MVU adapter），并通过合成 fixture 测试。对真实社区卡（如「周防有希」）的试跑表明：

- **协议层**可部分工作（InitVar 初始化、prompt 侧剥离、导出保留 extensions）；
- **运行时层**仍大面积失败（正则 placement 语义错误、JSONPatch 更新、远程 MagVarUpdate、状态栏依赖的 lodash/jQuery/`Mvu.events`、完整模板求值等）。

若采用「下载全网社区卡逐张适配」的策略，成本不可扩展，且卡一更新即失效。正确目标是适配**运行时契约（ABI）**，而不是适配单张卡。

在 ABI 策略下，仍存在根本矛盾：

| 需求 | 约束 |
|---|---|
| 社区 MVU/TH 卡常依赖第三方脚本、宽松 DOM、完整全局 API | OpenTavern 前端保存 API Key，并存在 Android WebView / 原生 bridge |
| 用户期望「导入即用」 | 默认同源执行陌生 JS 不可接受 |
| 安全沙箱能挡住多数风险 | 也会挡住大量「本可工作」的状态栏与官方 MVU bundle |
| 读聊天 + 任意/白名单联网 | 构成**合法数据外传通道**，威胁不止 API Key |

因此需要**双模式**：同一产品内提供清晰、可授权、可审计、可终止后续能力的运行时分层，而不是单一模糊的「尽量兼容」。

---

## 2. 研究结论摘要

1. **不要逐卡适配**；应做「协议兼容层 + 分级运行时 + 缺能力上报」。
2. **双模式方向成立**，但**当前版本不宜直接进入 L2/L3 实现**，尤其不能按初稿「远程白名单一键 / same-origin iframe」定义开放。
3. **优先做满 Safe（L0）协议与权限诚实性**（placement 矩阵、JSONPatch、capability、文案），再谈 Bundled（L1）与钉死第三方（L2）。
4. **兼容不是全局开关**，而是「按卡 + 可执行授权清单 + 可组合权限」。
5. **产品默认最大一键**：L1（应用内固定 shim、无网络）。  
   **经明确知情后的实用顶格**：L2（钉死第三方、仍无运行期网络）。  
   **联网卡应用**：L3（独立 origin + 明文外传风险），不得与「加载依赖」捆绑。  
   **L4 在正式产品中不存在。**
6. **绝对禁区**（任何档位）：API Key / 代理密钥、未门面化主机状态、Capacitor/原生 bridge、静默提权、主页面裸 eval 角色脚本。
7. 当前代码**仅实现了 Safe 前端雏形**，且存在「只读」文案与实际写能力不一致的问题。

---

## 3. 安全不变量（先于「最大兼容」）

在讨论权限梯度之前，先固定威胁模型与硬约束。任何「接近 ST+TH」的方案若违反下列条目，视为设计不合格。

### 3.1 敏感资产（不仅是 API Key）

| 资产 | 为何敏感 | 当前相关面 |
|---|---|---|
| API Key / endpoint / 代理凭证 | 直接资金与账号风险 | `state.settings`；**永不进卡运行时** |
| 聊天记录与生成正文 | 隐私、可被外传 | `getChatMessages` / `getContext` 已暴露给已信任前端 |
| 系统提示 / 自定义 PHI / 用户设定 | 提示词与人设泄露 | 组装进 prompt 的链路 |
| 角色卡与世界书 | 创作资产与剧情结构 | 导入对象、世界书 RPC（未来） |
| MVU 变量与 schema | 剧情状态与可操纵数值 | `getVariables` / 写变量 RPC |
| 生成额度与自动化生成 | 费用与滥用 | `generate_control` 类权限 |
| 原生 bridge / 文件 / 设备 | 移动端沦陷 | Capacitor 路径；**永不进卡** |

### 3.2 硬不变量

1. **默认 Safe**：无运行期网络；脚本不能读密钥与原生 bridge。  
2. **按卡授权**：禁止「一次开启、全库生效」作为默认；授权可撤销。  
3. **唯一变量真源**：主机侧 `conversation.mvu`（及消息快照）；第三方 bundle 只能经适配层读写该真源。  
4. **单消息单一变量写入者**（同一时刻）：要么主机 MVU 管线，要么已授权的脚本路径，禁止无协调双写。  
5. **卡侧只见门面 API**，不见 `state`、全局 storage、OPFS 根、未包装的 host 对象。  
6. **撤销只保证终止后续能力**；不能承诺撤回已外传数据；历史写入是否回滚由独立策略决定。  
7. **当前 `srcdoc` iframe 架构下，不得提供 `allow-same-origin` 权限位**（见 §6.3）。  
8. **高权限授权键必须是可执行清单的密码学摘要**，不是 32-bit 内容指纹。

---

## 4. 为什么单模式不够

社区 MVU 美化卡依赖大致分三层：

```text
协议层     InitVar / UpdateVariable / 正则 / 宏 / 声明式模板
沙箱前端   HTML 状态栏 + 有限 API（eventOn、getVariables、Mvu…）
第三方代码 tavern_helper 远程 bundle、lodash/jQuery、宽 DOM、fetch
```

| 层级 | Safe（L0）能否做好 | 更高档角色 |
|---|---|---|
| 协议层 | **必须做满**（不逼用户升档） | 共用同一变量真源 |
| 沙箱前端 | 主场；L1 可注入应用内固定库 | L2 可钉死第三方 UI 依赖 |
| 第三方 / 联网 | 默认禁止 | L2 钉死离线执行；L3 才谈运行期网络 |

「周防有希」同时踩中三层：JSONPatch MVU、状态栏 HTML、远程 MagVarUpdate + Zod schema。仅有残缺 Safe 时，最多「能聊 + 部分变量」；完整官方路径需要 L2 钉死 bundle（或 100% 复刻 MagVarUpdate），而不是给 iframe 加 `allow-same-origin`。

---

## 5. 双模式定义

### 5.1 总原则

> **默认安全，兼容按卡；兼容可组合、可审计、可终止后续。**  
> 兼容 = 门面更宽或允许钉死的第三方字节，**不是**把内核、密钥或原生 bridge 交给卡片。

产品叙事上仍可称「安全模式 / 兼容模式」，但实现上应按 **L0–L3 能力档** 配置，而不是两个模糊布尔值。

### 5.2 Safe 模式（L0，默认）

**目标：** 可预览、可聊天、风险可控；用自研协议尽可能跑标准 MVU/正则卡。

**应具备（协议与显示，优先落地）：**

- V3 无损导入导出；
- 角色正则的 **sourcePlacement × processingPhase** 语义（见 §8）；
- Markdown/HTML 清洗与消息作用域样式；
- 自研 MVU adapter：InitVar、消息/swipe 快照、重算；
- `_.set` **与** `JSONPatch` 更新解析；
- **声明式模板子集**与常用宏（见 §9），不承诺完整 EJS；
- iframe：`sandbox="allow-scripts"`，**不**授予 `allow-same-origin`；当前实现使用 `srcdoc`；
- postMessage RPC：**经 capability 声明的**读消息、读变量、**有限且明示的**当前消息变量写入、事件订阅（事件名白名单）。

**默认禁止：**

- 任何运行期网络（`fetch` / 远程 `import` / 开放 `connect-src`）；
- 读 API Key、全局 localStorage、OPFS、任意父 DOM；
- 真实 `window.parent` 对象；
- 执行 `tavern_helper.scripts` 原文；
- `eval` / 任意 `Function`、任意名 `document` 事件注入。

### 5.3 兼容模式（L1–L3，按卡授权）

在 L0 之上**增量**授权。每一档必须：

- 写入可执行授权清单；
- UI 明示敏感资产影响；
- 支持撤销（切断后续；不假装撤回已外传数据）。

---

## 6. 权限梯度（修订版 L0–L4）

### 6.1 梯度总表

| 级别 | 名称 | 能力概要 | 网络 | 产品建议 |
|---|---|---|---|---|
| **L0** | Safe | 自研协议；无第三方脚本；**明确的**当前消息变量写入；sandbox 无 same-origin | 无 | **默认** |
| **L1** | Bundled Compat | 应用内**固定版本**的 lodash/jQuery/MVU·TH shim；仍走 RPC 门面 | 无 | **默认可推荐的一键兼容** |
| **L2** | Pinned Third-party | 宿主下载第三方代码，**强制 SHA-256 钉死**并缓存为本地不可变资源后执行；RPC **逐项**授权 | **无运行期网络** | 知情后实用顶格；**不是**「URL 白名单在线跑」 |
| **L3** | Networked Card App | **独立 origin** 执行环境；允许运行期访问**用户确认过的**站点；明文提示可发送当前聊天等数据；配额与审计 | 有，强约束 | 高级、默认折叠；桌面优先 |
| **L4** | — | 主页面执行、真实 parent、原生 bridge | — | **正式产品中不存在** |

### 6.2 与初稿对照（避免实现误读）

| 初稿 | 本版 |
|---|---|
| L1 = 注入库 + 事件别名 | **L1 = 仅应用内固定字节的 shim**，无网 |
| L2 = 远程脚本 + 域名白名单（一键推荐） | **L2 = 钉死离线第三方**；加载依赖 ≠ 运行期联网 |
| L3 = `same_origin_iframe` 等 | **L3 = 独立 origin 的联网卡应用**；删除「当前 iframe + allow-same-origin」 |
| L4 = 实验室主页面 | **产品中不存在**（与初稿「不对普通用户」一致，措辞更硬） |

### 6.3 为何删除 `same_origin_iframe` 权限位

当前前端挂载（`index.html`）使用：

- `iframe.srcdoc = buildFrontendFrameDocument(...)`  
- `sandbox="allow-scripts"`（无 `allow-same-origin`）

在此架构下，若同时允许 `allow-scripts` + `allow-same-origin`，**srcdoc 文档与父页同源**，卡片可按同源规则访问 `parent`，隔离边界基本消失——**名义 L3 实际接近 L4**。

**结论：**

- **删除**「给当前 srcdoc iframe 增加 allow-same-origin」作为可开关权限。  
- 若未来需要更强 DOM/脚本兼容，应把执行环境部署在 **独立 origin**（例如专用子域、独立 HTTPS 源、或明确隔离的 worker 方案），而不是放宽主应用 iframe 的 same-origin sandbox。

### 6.4 为何「域名白名单 + 可选 SRI」不能作为一键 L2

1. 只要脚本能 **读聊天** 且能 **向某域发网**，白名单只决定发往何处，**不能阻止外传**。  
2. **可选 SRI** 无法可靠约束动态 `import` 的传递依赖，也无法在「URL 不变、字节已变」时强制失效授权。  
3. 更稳妥路径：  
   - 宿主下载脚本与声明的依赖；  
   - 计算并展示 **SHA-256**；  
   - 用户确认后**固定版本**，缓存为本地不可变资源；  
   - 在 **无运行期网络** 的运行时中执行（L2）。  
4. **运行期联网**必须是另一档（L3），单独授权、单独文案、单独审计，不得与「加载依赖」捆绑，更不应一键默认推荐。

### 6.5 推荐预设（修订）

| 预设 | 档位 | 说明 |
|---|---|---|
| 仅安全模式 | L0 | 默认、陌生卡、移动端谨慎场景 |
| 标准前端兼容 | L1 | 状态栏缺 lodash/jQuery/事件别名时推荐 |
| 钉死第三方运行时 | L2 | 官方 MagVarUpdate 等；展示哈希清单后确认 |
| 联网卡应用 | L3 | 明确「可能向指定站点发送当前聊天等数据」；默认不推荐 |

---

## 7. 可执行授权清单

### 7.1 问题：当前哈希不适合高权限

当前 `hashFrontendText` 为 **32-bit FNV 风格**指纹，用于前端源码信任提示，存在：

- 碰撞空间过小，不适合持久化高权限授权；  
- 仅覆盖前端 HTML/脚本字符串，**不覆盖**远程依赖字节；  
- 卡片 JSON 不变时，CDN 上 bundle 仍可被替换。

### 7.2 授权键（高权限必选）

高权限（L1 持久化若需要、L2/L3 必须）授权记录至少绑定：

```text
authKey = SHA-256(
  canonical(executableCardArtifacts)
  || dependencyDigests[]          // 每个依赖的 SHA-256，强制，不可选
  || sorted(permissionSet)
  || runtimeAbiVersion
)
```

其中：

- **executableCardArtifacts**：参与执行的卡侧内容（如 `tavern_helper.scripts`、将挂载的前端文档、相关扩展字段的规范序列化）；  
- **dependencyDigests**：宿主下载并钉死的所有字节（含传递依赖闭包，按加载器解析结果）；  
- **permissionSet**：本次授予的 capability 列表；  
- **runtimeAbiVersion**：门面 API / 事件语义版本；ABI 变更必须使旧授权失效。

**规则：**

- 任一依赖摘要变化 → **必须重新授权**；  
- 权限集合扩大 → 必须重新授权；  
- SRI/哈希在 L2 **不是可选项**；  
- L0 会话内「点一次运行前端」仍可用短指纹做 UX，但**不得**复用为 L2/L3 持久授权键。

### 7.3 信任粒度

- 按角色卡（或卡身份 ID）+ 上述 authKey；  
- 仅本地存储（建议不云同步）；  
- 撤销：删除授权、卸载脚本、禁止后续 RPC/网络；**不**声称撤回已外传数据。

---

## 8. 角色正则：两维矩阵（非「2 = display」）

### 8.1 正确语义

SillyTavern 中应区分：

| 维度 | 含义 | 典型取值 |
|---|---|---|
| **sourcePlacement** | 文本来源 / 作用位置 | USER_INPUT、AI_OUTPUT、WORLD_INFO、SLASH、REASONING 等（数值如 1/2/… 是枚举，不是 display/prompt） |
| **processingPhase** | 处理阶段 | **display**（展示流水线）与 **prompt**（送模型前） |

`markdownOnly` / `promptOnly`（及二者皆假时的双向行为）决定 **processingPhase**，**不能**用 placement 的 `1`/`2` 代替。

### 8.2 当前实现缺陷

`regexScriptHasPlacement` 将：

- display 别名包含 `1`；  
- prompt 别名包含 `2`；  

并把 placement 与 display/prompt 混用。这与 ST 语义不符，并导致真实卡（placement `[2]` = AI_OUTPUT 的状态栏正则）在 **display 阶段不运行**。

### 8.3 目标模型

调用 `applyRegexScripts` 时必须传入完整上下文，例如：

```text
{
  sourcePlacement: 'AI_OUTPUT' | 'USER_INPUT' | 'WORLD_INFO' | ...,
  processingPhase: 'display' | 'prompt',
  depth, isEdit, character, ...
}
```

过滤顺序建议：

1. 脚本 disabled / 卡级开关；  
2. sourcePlacement 是否命中脚本 placement 枚举；  
3. processingPhase 是否与 markdownOnly/promptOnly 相容；  
4. depth / runOnEdit 等。

### 8.4 测试要求

至少覆盖：

- AI_OUTPUT + display：状态栏类 markdownOnly 脚本运行；  
- AI_OUTPUT + prompt：promptOnly 剥离/隐藏脚本运行；  
- USER_INPUT 与 AI_OUTPUT 互不误伤；  
- placement 与 phase 的组合矩阵（表驱动单测）。

**禁止**将修复表述为「只把 2 映射成 AI display」——那会继续混淆两维。

---

## 9. 声明式模板子集（不称 EJS 兼容）

完整 EJS 可执行任意 JavaScript，与 Safe 目标冲突。

| 项目 | 要求 |
|---|---|
| 对外命名 | **声明式模板子集**（Declarative template subset） |
| 允许 | 明确列出的插值与有限条件/循环形态（若实现）；`getvar`/`get_message_variable` 等白名单函数 |
| 禁止 | 任意表达式、任意函数、`eval`、未列出的全局 |
| 复杂度 | 节点数/深度/输出长度上限 |
| 未知语法 | **诊断为 unsupported**，原样拒绝或安全跳过，不暗示「逐步完整 EJS」 |

世界书中的 `<%_ if ... %>` 等，仅在子集覆盖范围内求值；否则导入诊断标明「需更高能力或卡侧改写」，而不是静默当 EJS 引擎。

---

## 10. 当前 Safe 实现与文档/文案缺口（Phase 0）

下列问题在升高 L1/L2 之前必须处理，否则会放大隐式权限。

### 10.1 授权文案与实际 RPC 不一致

授权框声称安全模式为 **「只读 RPC」**，但 `handleFrontendRpc` 已包含：

| 方法 | 实际能力 |
|---|---|
| `getChatMessages` / `getVariables` / `getContext` 等 | 读聊天与变量（已触及敏感资产） |
| `replaceMvuData` / `replaceVariables` / `updateVariablesWith` | **写**当前消息 MVU 数据 |
| `eventEmit` | 经 `emitTavernEvent` 向宿主 **document 派发事件**（名称规范化后仍过宽），并广播至订阅 iframe |
| `refreshOneMessage` | 触发宿主重渲染 |
| `formatAsDisplayedMessage` | 走宿主格式化流水线 |

**Phase 0 要求：**

1. 修正 UI 文案：如实描述「可读聊天片段；可写当前消息变量」等，禁止「只读」；  
2. **限制 `eventEmit`**：事件名白名单，或默认仅 iframe 内总线、不得任意打宿主 document；  
3. **统一 capability 检查器**：所有 RPC 入口先查权限，再执行；为 L1/L2 逐项授权打基础；  
4. 评估写变量是否应在首次信任时单独勾选。

### 10.2 降级、失败与撤销语义

| 场景 | 错误预期 | 正确语义 |
|---|---|---|
| 远程/第三方 bundle「失败后回退自研 adapter」 | 总是安全无痕 | **仅当尚未产生副作用**时可选回退；已改变量/消息/网络后只能停止后续并提示 |
| 撤销权限 | 一切恢复如初 | **终止后续** RPC/脚本/网络；历史写入是否回滚 = 独立产品策略（默认可不回滚，但须说明） |
| 双写 | 主机与脚本同时改 mvu | **单消息单一变量写入者**；初始化用暂存事务，成功后一次提交 |

---

## 11. 架构要点

```text
                 ┌──────────────────────────┐
  消息/变量/事件  │  Host (OpenTavern)       │
                 │  自研 MVU adapter         │
                 │  regex 矩阵 / 模板子集    │
                 │  唯一变量真源 + 事务边界  │
                 │  capability 检查器        │
                 └────────────┬─────────────┘
                              │ 门面 API
               ┌──────────────┼──────────────────────────┐
               ▼              ▼                          ▼
            L0 Safe        L1 Bundled              L2 Pinned
            srcdoc         同左 + 应用内固定库      钉死字节注入/专用加载
            无网            无网                     无运行期网
            基础 RPC        扩展 shim 别名           逐项 RPC
                              │
                              ▼
                           L3 Networked
                           独立 origin
                           用户确认的出站
                           审计与配额
```

1. 卡侧只看见 `TavernHelper` / `Mvu` / `eventOn` 等门面。  
2. L2 第三方代码经适配层访问同一 mvu 真源。  
3. L3 不得通过给主应用 `srcdoc` iframe 加 `allow-same-origin` 实现。

---

## 12. 与「不逐卡适配」及验收策略

### 12.1 策略

| 层次 | 谁受益 | 维护方式 |
|---|---|---|
| L0 协议做满 | 大量标准 MVU/正则卡 | ABI + 契约测试 |
| L1 Bundled | 缺库/事件别名的状态栏 | 应用内固定版本升级说明 |
| L2 Pinned | 官方 bundle 类卡 | 钉死摘要 + 适配层 |
| L3 Networked | 必须出站的卡应用 | 强提示 + 审计 |
| 诊断与 unsupported 上报 | 未知新卡 | 频率驱动补 ABI |

### 12.2 三层验证（修订）

**少量原型卡只适合冒烟，不能证明「大量社区卡可用」。**

| 层 | 内容 | 作用 |
|---|---|---|
| **A. ABI 单元契约** | placement×phase、JSONPatch、capability 拒绝、哈希清单格式 | 防回归 |
| **B. 版本化上游兼容 fixture** | 固定字节的合成卡/截取的脚本与状态栏（许可证允许） | 无网可复现 |
| **C. 经许可的代表性真实卡** | 如周防有希类 JSONPatch+钉死 MVU；恶意权限卡 | 抽样真实行为 |

已补真实浏览器隔离测试：L1、L2 以及双 origin L3 合成 fixture 均验证 opaque card origin、父 DOM/Native 隔离、网络允许/拒绝与审计。后续仍需持续扩大恶意 fixture 与多浏览器覆盖。

宣称「大量社区卡可用」前，至少具备 A+B 的系统覆盖，以及 C 的多原型抽样，而不是仅 6 个 Node 契约测试通过。

---

## 13. 样本卡路径映射（周防有希）

| 卡依赖 | 建议落点 |
|---|---|
| V3 PNG / extensions / 世界书 | L0 |
| placement AI_OUTPUT 状态栏/美化正则 | L0（**矩阵修复**，非「2=display」） |
| InitVar（含 disabled） | L0（已有基础） |
| `<JSONPatch>` 更新 | L0（Phase 1 已实现） |
| 状态栏 `_.get` / `$` / `Mvu.events` | **L1** Bundled shim |
| 远程 MagVarUpdate + mvu_zod | **L2** 宿主下载并钉死哈希后离线执行 |
| 运行期再访问 CDN | **L3**（应避免；优先 L2 钉死） |
| 世界书条件模板 | L0 声明式子集；超出则 unsupported |
| 真 parent / 主页面 eval | **不提供（L4 不存在）** |

无需为单卡写特判：协议归 L0，库归 L1，官方 bundle 归 L2。

---

## 14. 当前实现对照

| 要素 | 状态（2026-08-05） |
|---|---|
| 安全 iframe + CSP + 会话内按卡信任 | 已实现；写变量在同一信任框中独立勾选 |
| 最小 TH RPC / 事件 / 宏子集 | 已有（阶段 2） |
| 自研 MVU `_.set` + 快照 | 已有（阶段 4） |
| JSONPatch | **Phase 1 已实现**；六类受限操作、逐操作事务、与 `_.set` 顺序共存 |
| sourcePlacement × processingPhase | **Phase 1 已实现**；消息、世界书、reasoning 已接真实入口，Slash 枚举保留待宿主命令管线使用 |
| 声明式模板子集 | **Phase 1 已实现**；白名单插值与有限条件，未知表达式保持原文并诊断 |
| 授权文案「只读」vs 写变量 / eventEmit | **Phase 0 已修正** |
| 统一 capability 检查器 | **Phase 0 已实现**；未知 RPC 默认拒绝 |
| 可执行授权清单（SHA-256 依赖闭包） | **Phase 2 已实现**；绑定卡片前端 SHA-256、runtime level/ABI、固定依赖哈希与 capability 集合；授权键为规范化清单 SHA-256，仅存页面内存 |
| L1 应用内固定 shim | **Phase 2 已实现**；lodash 4.17.21、jQuery 3.7.1 与 MVU/TH 事件别名，宿主读取固定同源字节并验哈希后内联，iframe 仍无网络 |
| L2 钉死第三方加载器 | **Phase 3 已实现**；宿主解析静态 ESM 闭包、限制 HTTPS/公共主机形式与资源预算、逐字节 SHA-256、二次清单确认、IndexedDB 内容寻址缓存、无网 blob module 执行与逐项 capability |
| L3 独立 origin 联网运行时 | **Phase 4 已实现（Web/desktop）**；独立 broker origin + opaque 子 frame、站点/能力逐项授权、固定配额与本机审计；需单独部署 `l3-runtime/` 后配置 URL |
| `allow-same-origin` 开关 | **不得实现**（见 §6.3） |
| 浏览器隔离/逃逸测试 | 已有 L1/L2/L3 Chromium 合成冒烟；仍需更多浏览器与恶意样本 |
| 导入诊断 / unsupported 上报 | **Phase 1 已实现**；导入时静态展示脚本、URL、InitVar、JSONPatch、未知宏/模板 |

---

## 15. 建议落地顺序

### Phase 0 — 安全诚实性（先于新功能）

1. 修正前端授权文案，删除虚假「只读」。  
2. 收紧 `eventEmit` 与宿主 document 事件面。  
3. 引入统一 **capability 检查器**（现有 RPC 全部挂上）。  
4. 明确写变量范围与单消息写入者约定。

### Phase 1 — Safe 协议做满（L0）

1. 正则 **sourcePlacement × processingPhase** 矩阵 + 表驱动测试。  
2. JSONPatch（及与 `_.set` 共存规则）。  
3. 声明式模板子集 + 常用宏；未知语法 → unsupported 诊断。  
4. 导入诊断面板（脚本、URL、InitVar、JSONPatch、未知宏/模板）。

### Phase 2 — L1 Bundled Compat

1. 应用内固定版本 lodash/jQuery（或最小 `_`/`$` 子集）与 Mvu/TH 别名。  
2. 接到同一 mvu 真源与事件名映射。  
3. 仍无网络；浏览器级冒烟。

### Phase 3 — L2 Pinned Third-party（设计与实现均可后置）

1. 宿主下载 → SHA-256 展示 → 用户确认 → 本地不可变缓存。  
2. 无运行期网络的执行舱。  
3. 依赖闭包进授权清单；RPC 逐项授权。  
4. 失败策略：未提交副作用前可放弃；已提交则停止后续并提示。

### Phase 4 — L3 Networked（已实现，Web/desktop 可选）

1. **独立 origin** 运行时。  
2. 出站目标用户确认；文案明确「可发送当前聊天等数据」。  
3. 配额、审计日志；默认不推荐一键。

当前实现保留 L2 的依赖钉死，不允许联网替换可执行代码；网络仅通过独立 broker 的 `fetch` 门面访问明确勾选的 origin。Android/WebView 由平台门禁与未打包 broker 双重封顶 L2。

### 明确不做

- 正式产品 L4（主页面执行 / 真 parent / 原生 bridge）。  
- 当前 srcdoc iframe 的 `allow-same-origin` 权限位。  
- 「域名白名单在线执行 + 可选 SRI」作为推荐一键 L2。

---

## 16. 产品决策（已确认）

1. **Android/WebView 最高只允许 L2**；L3 不进入 Android/WebView。L2 仍须执行钉死依赖、无运行期网络、逐卡授权与主 frame 原生桥隔离。  
2. `variables.write.current` 在 L0 信任对话框中以**默认不选的独立复选框**授权；不得与“允许运行”隐式绑定。  
3. 撤销权限仅终止后续能力，**默认不回滚**最近或历史脚本写入；授权文案必须明示。  
4. 信任记录仅保存在本机，**不云同步**。  
5. 对外统一使用“安全默认；兼容按卡分级”，不宣称 “Full SillyTavern Compatibility”。  
6. L1 内置库必须在引入前完成许可证核对并记录压缩后体积；无明确许可证或超出当期体积预算的依赖不得打包。

---

## 17. 风险摘要

| 风险 | 主要档位 | 缓解 |
|---|---|---|
| 聊天/提示词/世界书外传 | 读 RPC + **L3 联网**；错误的「白名单 L2」 | 读能力明示；L2 无网；L3 独立 origin + 明文警告 + 审计 |
| 供应链（URL 不变字节变） | 在线执行第三方 | **L2 强制钉死哈希**；禁止可选 SRI 当唯一保障 |
| 变量/消息被脚本篡改 | 写 RPC、L2 脚本 | 单一写入者、事务提交、撤销终止后续 |
| srcdoc + same-origin 逃逸 | 错误 L3 设计 | **删除该权限**；改独立 origin |
| 宿主事件面被任意 eventEmit | 当前 Safe | Phase 0 白名单 |
| 移动端原生沦陷 | 任何宽权限 + bridge 泄漏 | bridge 永不进卡 |
| 用户以为兼容=无风险 | UX | 分级文案、徽章、授权清单、可撤销 |
| 测试虚假安全感 | 仅 Node 字符串断言 | 浏览器隔离测试 + 三层验收 |

---

## 18. 最终判断

双模式仍是 OpenTavern 在「社区卡兼容」与「前端密钥 + 移动端 + 聊天等敏感资产」约束下的合理结构，但必须按**修订后的梯度**理解：

| 概念 | 含义 |
|---|---|
| **Safe / L0** | 默认可测的协议兼容层；先做满 |
| **L1 Bundled** | 无网、应用内固定 shim；默认可推荐的兼容一键 |
| **L2 Pinned** | 钉死第三方字节、无运行期网；知情后的实用顶格 |
| **L3 Networked** | 独立 origin + 明示外传风险的联网卡应用 |
| **L4** | 正式产品中不存在 |

**正确顺序：** Phase 0 诚实权限 → L0 协议矩阵与 JSONPatch → L1 →（可选）L2 →（可选）L3。  

在 Safe 协议与 capability 未收紧之前，按初稿开放「远程白名单一键」或「same-origin iframe」会同时放大风险与技术债。

---

## 参考

- 仓库内审计与阶段报告：`docs/mvu-sillytavern-compatibility-audit.md`，`docs/phase2-*.md` … `phase4-*.md`  
- 真实卡试跑产物：`tmp/trial-card-32832.mjs`，`tmp/card-32832-trial-result.json`，`tmp/card-32832.json`  
- 实现锚点：`index.html` 中 `hashFrontendText`、`regexScriptHasPlacement`、`handleFrontendRpc`、`mountFrontendFrames`、`requestFrontendNetworkedApproval`；独立 broker 见 `l3-runtime/`  
- SillyTavern / TavernHelper / MagVarUpdate 行为基线见兼容性审计文档  
