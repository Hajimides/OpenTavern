# OpenTavern `index.html` 对照原版 SillyTavern 缺口分析

> 分析日期：2026-09-11  
> 分析对象：本仓库根目录 `index.html`（单文件前端，HTML 骨架 + 内联脚本）  
> 对照基线：SillyTavern `release` 分支 `public/index.html`（约 8218 行，约 1348 个唯一 DOM id）  
> 对照文档：[SillyTavern 官方文档](https://docs.sillytavern.app/)（Macros、Personas、Group Chats、Slash Commands、Instruct Mode、Regex、Character Design、Context Template）  
> 约束：**本文只做缺口分析，不修改 `index.html`。**

---

## 1. 结论摘要

OpenTavern 已经不是“能导入角色卡然后聊天”的精简壳。对照原版 SillyTavern 的**网页入口**（`public/index.html`）和它背后绑定的核心工作流，当前完成度可以概括为：

| 使用场景 | 页面/功能覆盖 | 判断 |
|---|---|---|
| 日常单角色聊天（OpenAI 兼容接口） | 高 | 发送、流式、编辑、删除、重生成、续写、开场 swipe、查看 Prompt 都有 |
| V2/V3 角色卡导入导出 + 内嵌世界书 | 中高 | 主字段可读写；部分高级字段能导入但不能在编辑器里改 |
| SillyTavern Chat Completion 预设 / Prompt Manager | 中 | 能导入、排序、开关、组装；编辑器缺若干注入字段 |
| 世界书（World Info） | 中 | 条目表单字段很全，全局扫描策略和激活语义仍有简化 |
| 群聊 | 中低 | 能建群、@ 指定发言人；缺少 ST 的策略面板、静音开关、合并卡片等 |
| 人设（Persona） | 中低 | 多套名称+描述；缺头像、注入位置、世界书绑定、锁到角色 |
| 扩展生态（Regex 管理器、Quick Reply、Slash、表情、文生图、向量库等） | 低 | 正则可跑，但几乎没有对应管理界面；其余入口大多不存在 |
| Text Completion / Instruct / Context Template | 极低 | 页面上没有 Advanced Formatting 整块 |

**一句话：**  
OpenTavern 的网页是另一套移动优先的卡片库 + 聊天工作台，已经覆盖 SillyTavern **聊天主路径**的大部分动作；缺口主要不在“能不能聊”，而在 **ST 右侧角色面板、左侧采样器、底部发送栏扩展、Author's Note、Slash/STscript、Instruct 模式、扩展抽屉** 这几整块 UI 还没有对等入口。

不要把“缺口”理解成“必须做成 ST 克隆”。两边产品形态不同：

- SillyTavern：本地安装、多文件、左右抽屉、Power User 面板、扩展热插拔。
- OpenTavern：单 HTML、浏览器本地存储、首页卡片库、设置用 Modal Tab。

下面按**页面入口是否存在**、**数据能否往返**、**运行时语义是否等价**三层写缺口。很多项是“数据能进，界面没有，行为简化”。

---

## 2. 分析范围与方法

### 2.1 做了什么

1. 抽出 OpenTavern `index.html` 的静态 DOM：设置、角色编辑、世界书、卡片库、聊天顶栏、输入栏、消息操作、各类 Modal。
2. 抽出 SillyTavern `public/index.html` 的结构 id：顶栏抽屉、左右导航、`#sheld` 聊天容器、`#send_form`、角色弹窗、世界书面板、扩展面板、Persona、群聊控件。
3. 对照官方文档中的核心概念（Macros、Personas、Group Chats、Slash Commands、Instruct、Regex、Character Design）。
4. 对 OpenTavern 内联脚本做抽样核对，避免把“字段已导入但页面没入口”误判成完全没有。

### 2.2 没做什么

- 没有逐行对比 SillyTavern 的 `script.js` / 扩展源码（那会变成另一份运行时审计）。
- 没有在浏览器里并排点完两边每一个按钮。
- 仓库里更早的 `docs/mvu-sillytavern-compatibility-audit.md`（2026-08-04）已经过期：正则、宏、Markdown、L0–L3 iframe、MVU 适配器后来都补过。本文以**当前 `index.html`**为准。

### 2.3 严重度

| 级 | 含义 |
|---|---|
| **P0** | ST 用户迁移后会立刻找不到的常用入口，或导致角色卡/预设行为明显跑偏 |
| **P1** | 进阶用户常用；没有也能聊，但深度玩法受阻 |
| **P2** | 扩展生态、完整度、Power User 面板 |
| **P3** | ST 架构特有（多 API 后端、Text Completion、服务端能力），不适合单文件网页 1:1 搬 |

---

## 3. 页面骨架对照

SillyTavern `index.html` 是固定三层壳：

```
#top-bar / #top-settings-holder
  ├─ 左抽屉 #left-nav-panel     AI Response Configuration（采样器 + 各 API 预设）
  ├─ WI 抽屉                    World Info 全局设置 + 编辑器
  ├─ User Settings 抽屉         主题、Power User、聊天行为
  ├─ Backgrounds 抽屉
  ├─ Extensions 抽屉            Regex / TTS / SD / QR / Vectors / Expressions / VRM
  ├─ Persona Management 抽屉
  └─ 右抽屉 #right-nav-panel    角色列表 / 创建 / 群聊 / 当前角色
#sheld
  ├─ #chat                      消息列表
  └─ #send_form                 输入框 + 停止/扮演/续写 + 选项菜单 + 附件
各种 popup / template
```

OpenTavern `index.html` 是另一套信息架构：

```
#libraryView                    首页卡片库（我的 / 公共 / 贡献者）
#chatView
  ├─ #chatTopBar                总结、归档、搜索、收藏、设置
  ├─ #messagesContainer         消息
  └─ .ot-composer               @、输入、Comfy、发送/停止
#sidebar                        会话列表、当前卡、世界书快捷入口
大量 Modal                      设置、角色编辑、世界书、导入、群成员、新手引导……
```

### 3.1 结构级缺口

| SillyTavern 入口 | OpenTavern 现状 | 缺口 |
|---|---|---|
| 左抽屉：按 API 切换的完整采样器 | 设置 → 对话 Tab 里 5 个滑条 | 没有 Kobold / Novel / TextGen 专用采样器页 |
| 右抽屉：角色网格 + 标签 + 收藏 + 批量 | 首页卡片库 + 侧边栏会话 | 有卡片浏览，但没有 ST 式角色管理右栏 |
| `#send_form` 选项菜单（新聊天、选聊天、书签、扮演、续写、转群聊、开关 AN/CFG） | 发送/停止 + `@` + Comfy | 底部命令条几乎整块缺失 |
| Author's Note 浮动窗 `#floatingPrompt` | 无对应 DOM | P0 |
| 聊天选择弹窗 `#select_chat_popup`（同一角色多聊天、jsonl 导入） | 侧边栏会话列表，自有 JSON 导入导出 | 不能直接吃 ST 的 `.jsonl` 聊天 |
| Advanced Formatting 抽屉 | 无 | Instruct / Story String / 示例分隔符整块缺失 |
| Extensions 抽屉 | 设置里有 TTS、Comfy、正则开关，但没有扩展管理器 | 没有扩展安装/开关/第三方扩展位 |
| 可拖拽 `#sheld`、背景图库、主题 JSON | 固定布局 + 4 套内置主题 + 单张自定义背景 | 没有 ST 主题市场/自定义 CSS 面板 |

这不是“少几个按钮”，而是 **ST 用户习惯的面板地图在 OT 里换了一套**。迁移时最容易迷路的是：Author's Note、同一角色的多聊天管理、扮演（Impersonate）、Slash 命令、正则管理器。

---

## 4. 已经对齐、不必再当缺口的部分

这些在 OpenTavern 页面上已经有对等或可替代入口，分析时不当作“没有”。

| 能力 | OpenTavern 入口 | 备注 |
|---|---|---|
| V1/V2/V3 JSON + PNG 角色卡导入 | `#importModal` | 含 `chara` / `ccv3` chunk |
| 角色主字段编辑 | `#charEditorModal` | 名称、标签、描述、性格、场景、开场、示例、系统提示、PHI、作者备注 |
| 角色卡导出 | 侧边栏导出按钮 | 会带回 `character_book`、`alternate_greetings` 等已保存字段 |
| 世界书条目编辑 | `#worldBookModal` | 关键字、二级关键字、逻辑、位置、Depth、Outlet、概率、组、定时、递归、角色过滤、触发类型 |
| 世界书 JSON 导入导出、多书、对话绑定 | 世界书 Modal + 侧边栏 WI | 比 ST 更偏“全局书库” |
| 对话级 WI 策略覆盖 | `#wiActivationOverrideDialog` | ST 没有完全相同的一键恒常/全关 |
| Chat Completion 预设导入 | `#stPresetManager` | 列表、开关、拖顺序、导入导出、token 计数 |
| 流式生成 / 停止 | `#sendBtn` / `#stopBtn` | 有 |
| 消息编辑、删除、复制、重生成、续写 | `.msg-actions` | 续写在气泡上，不在发送栏 |
| 开场白 swipe | 问候消息左右箭头 | 对应 ST 的 alternate greetings swipe |
| 回复版本历史 | `#replyHistoryModal` | 类似 swipe 历史，但是 OT 自己的版本模型 |
| 用户人设多套 | 设置里 `#userPersonaSelect` | 名称 + 描述，可增删复制 |
| 群聊创建、@ 指定本轮发言人 | `#newChatPickerModal`、`#groupMentionModal` | MVP |
| TTS | 设置连接 Tab | OpenAI 兼容 + 浏览器 fallback，不是 ST 扩展全家桶 |
| ComfyUI 文生图 | 设置扩展 Tab + `#comfyGenerateBtn` | 本地 workflow，不是 A1111/SD 扩展全套 |
| 查看完整 Prompt | `#promptViewerModal` | ST 也有类似检查器 |
| 自动/手动总结 | `#summaryManagerModal` | 对应 ST Summarize 扩展的一部分 |
| 三语 UI | 顶栏语言按钮 | ST 也有 i18n，但是独立 locale 文件 |
| 正则脚本执行 | 角色编辑开关 + 预设内脚本 | **有运行时，没有管理器 UI** |

OpenTavern 还多出一些 ST `index.html` 没有的页面能力：首页公共卡片库、新手引导、气泡收藏、跨对话搜索、两阶段生成、WebLLM、L0–L3 卡片前端运行时、OPFS 存储指示。这些是**反向差异**，见第 8 节。

---

## 5. 缺口总表

| 模块 | 缺口要点 | 严重度 | 页面有入口？ | 数据能否进来？ | 运行时是否等价 |
|---|---|---|---|---|---|
| Author's Note | 整块浮动提示词不存在 | P0 | 否 | 否 | 否 |
| Impersonate | 发送栏/选项菜单没有“AI 扮用户” | P0 | 否 | 预设字段会读入但不执行 | 否 |
| Slash Commands / STscript | 输入栏不解析 `/` 命令 | P0 | 否 | 否 | 否 |
| 同一角色多聊天 + jsonl | 没有 ST 的选聊天弹窗 | P0 | 部分（自有会话列表） | 不吃 `.jsonl` | 否 |
| 角色卡高级字段 UI | Depth Prompt、备用开场编辑、话痨值、头像上传 | P0 | 缺 | 部分能导入 | 部分 |
| Prompt Manager 编辑器 | 缺 injection trigger / order / forbid overrides | P1 | 部分 | 能导入并参与组装 | 部分 |
| 世界书全局策略 | 缺递归步数、最小激活、budget cap、include names、向量匹配 | P1 | 仅有 token budget | 条目字段大多有 | 简化 |
| 宏引擎 | 缺时间/群组/条件/全局变量/if/outlet 等大量宏 | P1 | 无宏自动完成 | 文本里的未知宏会原样留下 | 子集 |
| Persona | 缺头像、注入位置、深度、世界书、锁角色 | P1 | 部分 | 名称+描述 | 简化 |
| 群聊 | 缺策略面板、静音开关、合并卡片、群世界书、自动轮转 UI | P1 | 部分 | 成员/muted 字段存在 | MVP |
| 正则管理器 | 不能新增/编辑/排序全局正则 | P1 | 仅开关 | 卡内/预设内可导入 | 可执行 |
| 消息操作 | 缺扮演、引用、书签、隐藏、翻译、批量删 | P1 | 有编辑删除续写等 | — | 部分 |
| Instruct / Context Template | Advanced Formatting 整页缺失 | P2 | 否 | 导入预设时若是 instruct 会识别类型但不用 | 否 |
| 采样器 | 缺 top_k / min_p / seed / stop / logit bias 等 | P2 | 5 个滑条 | — | Chat Completions 子集 |
| 扩展抽屉 | QR、Vectors、Expressions、VRM、SD 全套、Translate | P2 | TTS/Comfy 有限 | — | 否 |
| 主题/CSS/背景图库 | 无自定义 CSS、无主题 JSON、无多背景管理 | P2 | 4 主题 + 一张背景 | — | 否 |
| 多 API 后端 | 无 Kobold/Novel/Horde/Claude 原生协议页 | P3 | OpenAI 兼容 + WebLLM | — | 有意收缩 |
| 服务端能力 | 无 Data Bank 磁盘、无扩展安装、无多用户 | P3 | 浏览器存储 | — | 产品边界 |

---

## 6. 分模块详解

### 6.1 聊天主界面与消息操作

SillyTavern `#send_form` 提供的控件（摘自原版 `index.html`）：

- `#send_textarea`、`#send_but`、`#mes_stop`
- `#mes_impersonate`、`#mes_continue`
- `#file_form` / `#embed_file_input`（附件/嵌入文件）
- 选项菜单：`option_regenerate`、`option_impersonate`、`option_continue`、`option_new_bookmark`、`option_select_chat`、`option_start_new_chat`、`option_convert_to_group`、`option_toggle_AN`、`option_toggle_CFG`、`option_delete_mes`、`option_close_chat`
- STscript 继续/暂停/停止：`#stscript_continue` / `#stscript_pause` / `#stscript_stop`

OpenTavern 输入栏只有：`@`、提及气泡、输入框、可选 Comfy 按钮、发送、停止。

**消息气泡已有：** 复制、编辑、删除、重生成、续写、朗读、收藏、回复历史、开场 swipe。

**仍缺（P0–P1）：**

| ST 动作 | 说明 |
|---|---|
| Impersonate | 让模型以用户口吻写下一条。OT 预设里能保存 `impersonation_prompt`，世界书触发类型也有 Impersonate 勾选，但页面没有入口，生成管线也不会走扮演。 |
| Continue 放在发送栏 | OT 续写在气泡上，功能接近；ST 用户习惯点输入栏右侧。 |
| Bookmark / 聊天书签 | 在长对话里打检查点并跳转。OT 没有。 |
| Quote / 引用楼层 | 把某条消息引用进输入框。OT 没有。 |
| 附件、图片内联 | ST 可把文件嵌入上下文。OT 输入栏无附件。 |
| 批量删除消息 | ST 有 `dialogue_del_mes_*`。OT 只能单条删（删用户消息时会连带后面最多 2 条助手消息）。 |
| 隐藏消息、设为系统消息 | 无。 |
| Auto-swipe / Auto-continue | ST User Settings 有。OT 无。 |
| Visual Novel 模式、表情差分 | 无对应 DOM。 |

**部分对齐：**

- ST 的 swipe 是“同一楼层多个候选回复”。OT 对**开场白**做了 swipe；对后续回复用 `responseVersions` + 历史弹窗，交互不同，但能保留多次生成。
- ST `click_to_edit`：OT 有独立编辑按钮，移动端常显操作条，可接受。

### 6.2 角色卡编辑器

SillyTavern 角色弹窗 `#character_popup` 及右栏创建表单包含（原版 HTML）：

- 头像上传 / 预览 / 缩放
- 名称、标签、收藏、导出、更多菜单（复制、转 Persona、删除）
- Description、Personality、Scenario
- First Message + **Alternate Greetings 专用编辑模板**
- Example Messages（`<START>` 分隔的手持编辑概念）
- System Prompt、Post-History Instructions
- **Depth Prompt**（`#depth_prompt_prompt` / depth / role）
- Creator Notes
- **Talkativeness** 滑条（群聊发言意愿）
- 角色绑定世界书 `#character_world`
- 媒体覆盖、外部导入、JSON 原始数据

OpenTavern `#charEditorModal` 有名称、标签、描述、性格、场景、开场、示例、系统提示、PHI、作者备注、正则两个开关。

**页面缺口：**

| 字段/功能 | 严重度 | 现状 |
|---|---|---|
| 备用开场白编辑（增删改排序） | P0 | 导入后可 swipe，保存时原样写回；编辑器只有一个 First Message 框，用户无法在页面上管理 `alternate_greetings` |
| Depth Prompt（角色笔记 @ Depth） | P0 | 世界书“额外匹配源”里有“匹配角色 Depth Prompt”勾选，但角色编辑器没有该字段，匹配永远对空 |
| 头像上传/裁剪 | P1 | 卡片预览图来自 PNG/公共库 URL，编辑器不能换头像 |
| Talkativeness | P1 | 群聊数据模型没有该滑条；ST 群聊发言权重会失效 |
| 角色绑定默认世界书 UI | P1 | 导入内嵌 `character_book` 会自动建书并挂到对话；不能在角色编辑器里选“这张卡默认用哪本世界书” |
| 收藏、复制角色、转 Persona | P1 | 卡片库没有 ST 右键菜单那一套 |
| Creator Notes 多语言 | P2 | 数据可往返，编辑器只有单框 |
| 外部 URL 导入角色 | P2 | 只有本地文件 |

这是**最伤迁移体验**的一块：很多社区卡把真正的开场和玩法写在备用问候、Depth Prompt 里。OT 能“带着数据跑”，用户却改不了。

### 6.3 世界书（World Info）

#### 条目表单：对齐度高

OpenTavern 世界书编辑器已经覆盖 ST 条目常见字段：关键字/二级关键字、selective logic、恒常/关键字、概率、包含组与权重、插入位置（含 @ Depth 与 Outlet）、Sticky/Cooldown/Delay、排除递归/阻止递归/仅递归激活、角色过滤、触发类型、额外匹配源、Scan Depth 覆盖、大小写、全词、忽略预算、Automation ID。

这比很多“精简前端”走得远。footer 写“基于 SillyTavern World Info 规范实现 · 支持完整字段”对**条目表单**基本成立。

#### 全局 WI 面板：缺口明显

SillyTavern WI 抽屉顶部有一组**全局策略**（原版 id）：

- `#world_info_depth` 扫描深度
- `#world_info_budget` / `#world_info_budget_cap`
- `#world_info_min_activations` / `#world_info_min_activations_depth_max`
- `#world_info_max_recursion_steps`
- `#world_info_character_strategy`
- `#world_info_include_names`
- `#world_info_recursive`
- `#world_info_case_sensitive` / `#world_info_match_whole_words`
- `#world_info_use_group_scoring`
- `#world_info_overflow_alert`

OpenTavern 设置里只有 **World Info Token Budget** 开关和上限。扫描深度在激活代码里默认写死为 4，只能靠条目覆盖。

#### 运行时简化（即使 UI 有字段）

对照 `getActivatedWorldInfo()`：

1. **递归只有一层**，且用“已激活条目原文是否包含候选关键字拼接串”做启发式，不是 ST 的扫描-注入-再扫描循环。
2. **`delayUntilRecursion` 有勾选、会存盘，激活循环里没有读取。** 页面上看似支持，行为不等于 ST。
3. **Group Scoring** 用“关键字个数”打分，不是 ST 的实际匹配分。
4. **`vectorized` 只有 i18n 文案和默认字段，表单没有勾选，也没有向量检索。**
5. 没有 **min activations**（预算内强制凑够 N 条）。
6. Author's Note 位置（Top/Bottom of AN）在枚举里有，但 OT 没有 AN，这两个位置等于悬空。
7. 没有角色世界书 vs 全局世界书的 **Character Strategy**（谁覆盖谁）。

**建议理解：** 世界书“能用”，复杂卡（多层递归、仅递归激活、向量条目、最小激活）在 OT 里会少注入或注入错。

### 6.4 Prompt Manager / 预设

SillyTavern 的 Chat Completion Prompt Manager 弹窗有：

- 名称、角色（system/user/assistant）
- injection position / depth / **order**
- **injection trigger**（normal / continue / impersonate / swipe / regenerate / quiet）
- **forbid overrides**
- 来源检查、重置、Inspect 列表

OpenTavern `#stPromptEditor` 只有：Name、Role、Position（before/in/after history）、Depth、Content。

脚本层其实会读 `injection_order`、`injection_trigger`、`forbid_overrides`（导入导出都在），但用户**不能在页面上改**。

其它缺口：

- 没有 “Bind preset to API connection”
- 没有 Main / NSFW / Jailbreak / Impersonation / New Chat 的独立快捷编辑区（ST 左抽屉有 quick edit textarea）
- 上下文长度、max tokens、温度明确不跟 ST 预设走（设置里写了），这是有意设计，但和 ST 用户预期不同
- Instruct / Text Completion 预设导入后只识别类型，没有对应组装器

### 6.5 宏（Macros）

OpenTavern 已实现的宏子集（`resolveSillyTavernMacro`）：

`{{char}}` `{{user}}` `{{persona}}` `{{original}}` `{{newline}}` `{{noop}}` `{{trim}}` `{{charPrompt}}` `{{charJailbreak}}` / `{{charInstruction}}` `{{lastUserMessage}}` `{{lastCharMessage}}` `{{lastMessage}}` `{{lastMessageId}}` `{{getvar}}` `{{setvar}}` `{{addvar}}` `{{incvar}}` `{{decvar}}` `{{random}}` `{{pick}}` `{{//}}`

外加 MVU 相关的 `{{get_message_variable}}` / `getvar` 模板子集。

对照 [ST 宏文档](https://docs.sillytavern.app/usage/core-concepts/macros/)，**页面和引擎都缺**：

| 类别 | 代表宏 | 影响 |
|---|---|---|
| 群组 | `{{group}}` `{{groupNotMuted}}` `{{charIfNotGroup}}` `{{notChar}}` | 群聊提示词 |
| 角色字段 | `{{description}}` `{{personality}}` `{{scenario}}` `{{charDepthPrompt}}` `{{mesExamples}}` `{{charFirstMessage}}` | 很多预设/世界书直接引用 |
| 时间 | `{{time}}` `{{date}}` `{{weekday}}` `{{isotime}}` `{{datetimeformat}}` `{{idleDuration}}` | 常见 |
| 条件/作用域 | `{{if}}` `{{else}}` `{{/if}}`、scoped `{{setvar}}...{{/setvar}}` | 新宏引擎 |
| 变量简写 | `{{.var}}` `{{$global}}` `++` `+=` `==` | 新宏引擎 |
| 全局变量 | `{{getglobalvar}}` 等 | 跨聊天状态 |
| 骰子 | `{{roll}}` | 跑团卡 |
| Outlet | `{{outlet::key}}` | OT 能收集 outlet 条目，但没有这个宏出口 |
| Instruct | 一串 `{{instruct*}}` | 无 Instruct 模式时影响较小 |
| Author's Note | `{{authorsNote}}` | 无 AN |
| 运行时 | `{{model}}` `{{maxPrompt}}` `{{input}}` `{{hasExtension}}` | 较少见 |

未知宏目前会原样保留 `{{...}}` 送进模型，表现为“提示词里出现没展开的花括号”，而不是硬报错。

页面上也没有 ST 的宏自动完成（输入 `{{` 弹出列表）。

### 6.6 Persona

SillyTavern Persona 抽屉：头像网格、搜索排序分页、描述、**注入位置**（Story String / AN 顶底 / 聊天 @ Depth）、深度与角色、**Persona 世界书**、锁到角色、多连接、备份恢复。

OpenTavern：设置里多套 Persona（标题、用户名、描述）。注入方式固定为“作为用户设定写进提示词”，没有位置选项。

缺口：头像、Depth 注入、Persona lorebook、Convert Character to Persona、锁 Persona。

### 6.7 群聊

SillyTavern 群聊块（右栏 `#rm_group_chats_block`）包括：群名、群世界书、标签、头像、**激活策略**、**生成模式**（切换卡片 / 拼接卡片 + 前后缀）、场景覆盖、允许自我回复、自动模式与延迟、隐藏静音角色立绘、当前成员/添加成员、静音按钮。

OpenTavern 数据模型已有 `muted`、`replyStrategy`、`generationMode`、`autoMode`，默认 `list_order` + `switch`。页面上：

- 能多选建群、中途改成员（`#conversationCharactersModal`）
- 能 @ 指定本轮角色
- `@` 面板会显示“已静音”，**但没有把成员静音的开关**
- 没有激活策略（自然/列表/talkativeness/加权）设置项
- 没有“Join character cards”拼接模式
- 没有群世界书下拉
- 没有自动轮转 UI

群聊目前是可用的 MVP，不是 ST 对等实现。

### 6.8 正则与扩展

- **角色卡 / 预设内 `regex_scripts`：** 能跑，placement × phase 已按 ST 枚举对齐（见既有 Phase 1 报告）。Slash 位仍是空枚举，因为没有 Slash 宿主。
- **Regex 扩展管理器：** ST `#regex_container` 可增删改全局脚本。OT 没有任何正则列表 UI，只能靠导入预设或卡内脚本。
- **Quick Reply：** ST `#qr_container`。OT 无。
- **Vectors / Data Bank：** ST `#vectors_container`。OT 世界书 `vectorized` 未实现。
- **Expressions / Sprites / VRM：** 无。
- **Image Generation：** ST 扩展对接 A1111 / Comfy / DALL·E 等。OT 只有 Comfy workflow 子集。
- **Translate、Speech Recognition、OCR：** 无。
- **TTS：** OT 有自己的连接设置，不是 ST 的 TTS 扩展（缺少按角色绑 voice map、点击即读的完整面板，但气泡上已有朗读按钮）。

设置里名为「扩展」的 Tab 实际是：总结 API、存储、背景图、世界书预算、Comfy。和 ST 的扩展抽屉不是同一件事。

### 6.9 Slash Commands

ST 输入 `/help`、`/sendas`、`/impersonate`、`/sys`、`/persona`、`/bg`、`/imagine` 以及完整 STscript。原版发送栏还有 STscript 运行控件。

OpenTavern 输入框没有 Slash 解析。世界书触发类型里的 `quiet` / `impersonate` 因此缺少对应生成类型。社区卡和 Quick Reply 生态大量依赖 Slash，这是 P0 生态缺口。

### 6.10 Instruct Mode 与 Text Completion

ST `index.html` 有完整 Instruct 列（`#instruct_enabled`、sequences、story string prefix/suffix、names behavior 等）和 Context Template。这是本地模型 / Text Completion 的核心。

OpenTavern 只做 Chat Completions 风格组装（system/user/assistant 消息数组）。导入 instruct 预设时能识别文件类型，但没有页面、也没有 Handlebars Story String。

对“只用 DeepSeek/OpenAI 兼容接口”的用户影响有限；对 KoboldCPP / Tabby / 本地 instruct 模型用户是整条产品线缺失（P3，但是要写清楚）。

### 6.11 API 与采样器

ST 左抽屉按连接类型切换：Kobold、NovelAI、OpenAI 系、TextGen、Horde、Claude、Google、OpenRouter、Azure、自定义代理……每种都有专用采样器。

OpenTavern：一个 Endpoint + Key + 模型列表，外加 Ollama 兼容开关、WebLLM。采样器只有 temperature、frequency_penalty、presence_penalty、top_p、max tokens。

缺：top_k、min_p、typical_p、mirostat、seed、stop sequences、logit bias、JSON schema、n（一次多 swipe）、OpenRouter transforms、按连接绑定预设。

对当前目标用户（国内 OpenAI 兼容网关）够用；不能声称“采样器和 ST 一样”。

### 6.12 聊天存储与导入导出

| ST | OT |
|---|---|
| 每角色多聊天，磁盘 `.jsonl` | 浏览器内会话列表，自有 JSON |
| `#select_chat_popup` 搜索、导入 jsonl、按角色归档 | 侧边栏会话 + `opentavern-full-export` |
| Bookmark 分支 | 无 |
| 服务器备份 | OPFS / IndexedDB / 手动导出 |

**P0：** 不能直接导入 SillyTavern 聊天记录 `.jsonl`。用户从 ST 搬家只能迁角色卡和世界书，对话历史要另想办法。

### 6.13 界面、主题、背景

ST：主题 JSON、自定义 CSS（`css/user.css`）、背景图库与文件夹、聊天宽度、字体、气泡样式、是否显示 swipe 编号、是否隐藏头像等大量 Power User 开关。

OT：四套主题（经典玻璃 / 新浅色 / 新深色 / 桃信）、低功耗模式、显示回复头像、自定义**一张**背景。没有自定义 CSS 文本框，没有主题导入。

社区“美化主题 JSON”不能直接用。卡片级消息 CSS 走的是 OT 自己的作用域样式，不是 ST 用户 CSS。

### 6.14 前端美化卡 / TavernHelper / MVU

这不是 `index.html` 里多一个按钮的问题，但和“对照原版网页还缺什么”相关：ST 的扩展抽屉会加载 TavernHelper 等扩展，从而出现脚本、按钮、iframe 前端。

OT 已经用**分级卡片运行时**替代，而不是复刻扩展面板：

- 有：正则、Markdown/安全 HTML、隔离 iframe、有限 TavernHelper API、受限 MVU
- 无：扩展安装 UI、完整事件/slash/按钮 API、任意 EJS、远程脚本

相关实现报告仍在 `docs/phase*.md`。对“打开 ST 就能用的扩展商店”来说，OT 网页仍然没有这个入口。

---

## 7. 按用户路径看缺口（比对照 DOM 更重要）

### 路径 A：从 ST 导入一张普通角色卡开聊

基本可走通。会痛的点：备用开场只能 swipe 不能编辑、Depth Prompt 丢在编辑器外、宏只展开一部分、没有 AN。

### 路径 B：导入带世界书的复杂卡

条目能看见、大部分字段能改。递归/仅递归激活/向量条目/最小激活会对不齐。没有 AN 时，插在 AN 顶/底的条目没有正确锚点。

### 路径 C：导入 ST Chat Completion 预设

能导入并参与组装。用户看不到/改不了 injection trigger 与 forbid overrides。上下文长度仍用 OT 的“气泡数”，不是预设里的 token 上下文。

### 路径 D：群聊

能建、能 @。不能静音、不能改策略、没有 talkativeness、没有群世界书。`{{group}}` 类宏不展开。

### 路径 E：ST 重度用户日常键位

没有 `/` 命令、没有扮演键、没有 AN 开关、没有选聊天弹窗、没有书签、没有正则管理器。这是“网页对照”里体感最大的空洞。

---

## 8. OpenTavern 有而原版 `index.html` 没有的（反向差异）

写缺口时避免只看到 ST 更全：

| OT 能力 | 说明 |
|---|---|
| 首页卡片库 + 公共/贡献者系列 | ST 是右栏角色列表，没有内置公共卡商店 |
| 新手引导四步 | ST 没有同款 onboarding |
| 两阶段生成 | 正文 / 状态栏分离，社区美化卡常用；ST 靠正则+扩展拼 |
| 浏览器本地 WebLLM | ST 走本地 API 后端，不内嵌 WebGPU 模型下载 |
| L0–L3 卡片 iframe 运行时 | ST 扩展模型不同，OT 更强调安全隔离 |
| 气泡收藏夹、跨对话搜索 | ST 有聊天搜索/书签，交互不同 |
| 对话级世界书策略覆盖 | 一键恒常/全关 |
| 回复生成历史弹窗 | 与 ST swipe 不同的版本模型 |
| 单文件 + OPFS | 没有 Node 后端 |

这些不应算“ST 缺口”，但说明 OT 的网页目标不是像素级复刻。

---

## 9. 建议补齐优先级（仍然不改代码，只给方向）

若目标是“ST 用户打开 OT 不迷路”，建议按页面入口而不是按底层引擎排序：

### P0（先补入口，收益最大）

1. **角色编辑器：备用开场白列表 + Depth Prompt**  
   数据已经在卡里，缺的是表单。
2. **Author's Note 面板**（即使做成设置里的一块，而不是 ST 浮动窗）  
   否则 WI 的 AN 位置、Persona 的 AN 注入、大量预设都没有落点。
3. **Impersonate 按钮**  
   预设字段已在，缺生成类型和 UI。
4. **SillyTavern `.jsonl` 聊天导入**  
   搬家刚需。
5. **把 `delayUntilRecursion` 真正接入激活逻辑**  
   UI 已经勾了，属于“假完整字段”。

### P1（进阶玩法）

6. Prompt 编辑器补 injection trigger / order / forbid overrides。  
7. 世界书全局：扫描深度、递归步数、最小激活；递归算法向 ST 靠拢。  
8. 群聊：静音开关、策略下拉、群世界书。  
9. Persona：注入位置 + 可选头像。  
10. 宏：至少补 `{{description}}` `{{personality}}` `{{scenario}}` `{{group}}` `{{time}}` `{{date}}` `{{outlet}}` `{{if}}`。  
11. 全局正则管理器（列表，不必先做完整 Regex 扩展）。  
12. Slash 最小集：`/sys` `/send` `/sendas` `/impersonate` `/persona`。

### P2 / 不必 1:1

- Instruct / Kobold / Novel 采样器：除非明确要做本地 Text Completion。  
- 表情、VRM、向量库、Quick Reply 全套：体积和安全模型与单文件冲突。  
- 自定义 CSS 主题市场：可用“导入一段 CSS”的小面板代替，不必复刻 ST 主题系统。  
- 扩展商店：OT 已用分级运行时替代，不建议在 `index.html` 里做 ST 式扩展抽屉。

---

## 10. 对“网页还有没有缺口”的直接回答

**有，而且不少；但缺口分布不均匀。**

- **聊天主路径（导入卡、发消息、改气泡、世界书条目、ST 预设导入）已经能用**，不能再说 OT 网页只是 ST 的皮。  
- **ST 网页上那些 Power User 整块面板——Author's Note、扮演、Slash、选聊天/jsonl、Instruct、扩展抽屉、完整采样器——在 OT 的 `index.html` 里基本没有对等 DOM。**  
- 还有一类更隐蔽的缺口：**表单勾了、JSON 能存、运行时没做完**（典型：`delayUntilRecursion`、向量匹配、Depth Prompt 匹配源、群聊 muted）。对照页面时必须连脚本一起看，否则会把“有控件”当成“有功能”。

如果下一步要改 `index.html`，建议从第 9 节 P0 五条做，而不是先去复刻左抽屉采样器。

---

## 附录 A：两边主要页面入口对照

| SillyTavern | OpenTavern |
|---|---|
| `#left-nav-panel` AI 配置 | `#settingsModal` 连接/对话 Tab |
| `#right-nav-panel` 角色/群聊 | `#libraryView` + `#sidebar` + `#conversationCharactersModal` |
| `#character_popup` | `#charEditorModal` |
| `#world_popup` / WI 抽屉 | `#worldBookModal` |
| `#completion_prompt_manager_popup` | `#stPresetManager`（塞在设置对话 Tab） |
| `#PersonaManagement` | 设置里的 Persona 下拉，无独立抽屉 |
| `#floatingPrompt` Author's Note | **无** |
| `#select_chat_popup` | 侧边栏会话列表（格式不兼容 jsonl） |
| `#send_form` 选项菜单 | **无对等菜单** |
| `#extensions_settings` | 设置「扩展」Tab（TTS/Comfy/存储，非扩展框架） |
| `#regex_container` | **无管理器**（仅角色开关） |
| Advanced Formatting | **无** |
| Backgrounds 抽屉 | 设置里导入一张图 |
| User Settings 主题/CSS | `#uiTheme` 四套主题 |

## 附录 B：OpenTavern 当前主要 Modal 清单

设置、WebLLM 确认/进度、通用对话框、Prompt 查看器、角色导入、角色编辑、世界书、总结管理、WI 策略覆盖、收藏、消息搜索、免责声明、新手引导、新聊天选卡、快速新聊天、对话角色管理、群组 @、回复历史。

对照 ST 仍缺的高价值弹窗：Author's Note、选聊天/jsonl、正则编辑、备用开场编辑、Prompt Inspect、群聊设置、Persona 全屏管理。

---

*本文只分析、不修改 `index.html`。*
