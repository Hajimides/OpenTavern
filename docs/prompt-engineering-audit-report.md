# OpenTavern 提示词工程（Prompt Engineering）实现审查报告

**审查对象**：`index.html`（单文件应用主逻辑，约 1.0 MB / ~18k 行）  
**审查日期**：2026-07-24  
**审查范围**：系统提示组装、角色卡注入、世界书、总结记忆、两阶段生成、群聊、SillyTavern Preset、占位符与透明化工具  
**不在范围内**：UI 视觉、存储实现细节、WebLLM 下载流程本身（仅涉及其消息格式兼容）

---

## 1. 执行摘要

OpenTavern 的提示词工程是**典型的前端组装 + OpenAI Chat Completions 消息数组**架构：在浏览器内把「全局设置 + 角色卡 + 世界书 + 摘要 + 历史消息 + ST Preset」拼成 `messages[]`，再流式请求远程 API 或 WebLLM。

**整体评价：中上水平，工程完整度高，与 SillyTavern 的兼容路径清晰，但仍有若干「文档/实现不一致」和「经典 ST 语义偏差」问题。**

| 维度 | 评分（1–5） | 简评 |
|------|------------|------|
| 架构清晰度 | 4 | 主链路集中在 `buildMessagesForAPI`，可读性尚可 |
| ST 角色卡兼容 | 4 | v1/v2/v3 导入完整，字段覆盖面大 |
| 世界书（World Info） | 4.5 | 激活、预算、深度插入、Outlet 较完整 |
| 记忆/总结 | 4 | 结构化总结 + 注入 + 历史裁剪设计合理 |
| 群聊提示词 | 2.5 | 功能可用，但与 README「Switch 只注入一人」不符 |
| 两阶段生成 | 3 | 可用，但上下文函数死代码，默认上下文偏弱 |
| 安全与抗注入 | 3 | 总结有 transcript 边界；主聊天依赖模型与用户配置 |
| 可观测性 | 5 | 完整 Prompt Viewer，利于调试 |

---

## 2. 架构总览

### 2.1 主生成链路

```
用户发送 / 重生成
    → sendMessage / regenerate
    → buildMessagesForAPI()
         ├─ getActivatedWorldInfo(conv)
         ├─ 单聊: buildSystemPrompt()
         │  群聊: buildGroupSystemPrompt()
         ├─ SillyTavern Preset buckets
         ├─ 摘要 system 消息
         ├─ 裁剪后的 chat history
         ├─ @Depth 插入 + Outlet 替换
         └─ {{char}}/{{user}} 全量替换
    → streamChatWithMessages()  (remote 或 WebLLM)
    → (可选) runSecondStageGeneration()
    → (可选) autoSummarize()
```

### 2.2 核心入口与函数地图

| 函数 | 位置（约） | 职责 |
|------|-----------|------|
| `buildMessagesForAPI` | ~8818 | **主提示词组装入口** |
| `buildSystemPrompt` | ~8679 | 单角色 system 内容 |
| `buildGroupSystemPrompt` | ~7823 | 群组 system 内容 |
| `buildMessagesForSecondStage` | ~9012 | 第二阶段消息组装 |
| `buildSecondStageContextPrompt` | ~8723 | 第二阶段角色上下文（**当前未被调用**） |
| `getActivatedWorldInfo` | ~10603 | 世界书激活与分桶 |
| `injectWorldInfoIntoSystem` | ~8646 | WI 注入 system parts |
| `insertMessagesAtDepth` | ~8789 | `@D` / in-chat 深度插入 |
| `buildSillyTavernPresetMessageBuckets` | ~16288 | ST Preset 分桶 |
| `generateSummary` / `performSummarization` | ~11727 / ~11867 | 总结生成与写入 |
| `replacePlaceholders` | ~8500 | `{{char}}` / `{{user}}` |
| `formatPromptMessages` + Prompt Viewer | ~8929 / ~19433 | 透明查看最终 prompt |
| `normalizeMessagesForOllamaCompatibility` | ~7347 | 多 system 合并（Ollama） |

### 2.3 最终消息大致结构（主阶段）

```
[0] system: 角色/群组 system 内容（含 WI 部分位置）
[?] system/user/assistant: ST Preset · beforeHistory
[?] system: 摘要块（如有）
[...] user/assistant: 裁剪后的对话历史
[?] ST Preset · afterHistory
[?] 深度插入：WI AT_DEPTH + Preset in-chat
最后：整表再过一遍 {{char}}/{{user}} 替换
```

---

## 3. 分层拆解

### 3.1 内置角色扮演基座（`BASE_SYSTEM_PROMPT`）

**位置**：`index.html` ~3064–3099  

内容覆盖：

- 沉浸式叙事引擎定位  
- **字数目标**（正文 ≥1800 中文字符）  
- 轻小说风格、「」对话、（）内心、`*动作*`  
- 第三人称 + 对用户称「你」  
- 角色一致性锚定、禁 OOC、禁代用户发言  
- 明确注释：**已移除 jailbreak 相关指令**

**关键设计决策**：

```text
// 不再自动注入内置角色扮演提示词；
// 仅当用户在设置中手动填写 / 点击「一键填入」后才发送。
```

- 「一键填入角色扮演提示词」→ 写入 `settings.systemPrompt`  
- 「一键填入第一阶段历史后指令」→ 写入 `DEFAULT_FIRST_STAGE_POST_HISTORY_INSTRUCTIONS`  

**评价**：

| 优点 | 风险 |
|------|------|
| 默认不强制长文/风格，降低 token 成本与模型冲突 | 新用户不知道需手动填入，可能「角色卡 alone」效果偏弱 |
| 与角色卡 `system_prompt` 的覆盖关系清晰（设置优先） | 1800 字硬目标对短上下文/小模型（WebLLM 1B/3B）不友好 |
| 去掉 jailbreak 是正确产品边界 | 与总结 prompt 的「无限制虚构」策略风格不一致（见 3.6） |

---

### 3.2 单角色 System 组装（`buildSystemPrompt`）

**注入顺序**（约 8679–8720）：

1. 自定义 `settings.systemPrompt` **优先**；否则角色卡 `system_prompt`  
2. `settings.userDescription` → `User's Persona: ...`  
3. 有效 `post_history_instructions`（设置覆盖角色卡）  
4. `personality` / `scenario` / `description`  
5. World Info（BEFORE/AFTER_CHAR、EX、AN 等）  
6. `mes_example` → 文本块 `Example dialogues:\n...`

**与 SillyTavern 经典语义的重要差异**：

| 项目 | SillyTavern 常见行为 | OpenTavern 当前行为 |
|------|---------------------|---------------------|
| `post_history_instructions` | 常作为 **历史之后** 的强指令（靠近生成点） | 放在 **system 前半**，与角色描述同层 |
| `mes_example` | 常拆成示例对话消息或特殊 marker | **整段塞进 system** |
| `creator_notes` | 可选注入 | **单聊不注入**（群聊会注入） |
| `depth_prompt` / extensions 深度提示 | 可按 depth 插入 | **主链路未使用**角色 `extensions.depth_prompt` |
| 宏系统 | `{{random}}`、`{{setvar}}` 等丰富 | **仅** `{{char}}` / `{{user}}` |

**评价**：实现简洁、够用；但对「重度 ST 用户」来说，**PHI 位置前移**可能导致角色卡里依赖「历史后指令压尾」的写法效果变弱。

---

### 3.3 群聊 System 组装（`buildGroupSystemPrompt`）

**实际行为**：

1. 自定义全局 system（若有）  
2. User Persona  
3. 多语言群组硬规则（@ 优先、禁止混人设）  
4. 可选 `group.scenarioOverride`  
5. **遍历所有成员**，完整注入：  
   `system_prompt` / `post_history` / `personality` / `scenario` / `description` / `mes_example` / `creator_notes`  
6. 若本轮有 @ / 强制发言者，追加「本轮以 X 为主角」指令  
7. World Info

**与文档的冲突（高优先级问题）**：

README 写明：

> Full Switch-mode prompt injection — only the mentioned character's complete card is sent.

代码中：

- 创建群组时 `generationMode: 'switch'` 只是**字段默认值**  
- `buildGroupSystemPrompt` **始终注入全员完整卡**  
- `generationMode` **未参与** prompt 分支逻辑  

**评价**：

| 优点 | 问题 |
|------|------|
| 全员上下文有利于自然群戏、配角反应 | Token 爆炸；N 人 × 大卡极易顶满上下文 |
| @ 指令强调主视角 | 模型仍可能让非 @ 角色抢戏 |
| | 文档误导用户对「效率」与「上下文占用」的预期 |

**建议**：真正实现 Switch：未 @ 时仅注入当前 speaker；@ 时仅注入被提及角色（或 speaker + 简短其他成员名单）。

---

### 3.4 历史消息与上下文窗口

控制点：

- `settings.contextLength`（默认 20，条数级而非 token 级）  
- 摘要 `coveredEnd`：跳过已总结旧消息  
- 再 `slice(-maxMsgs)`  

**优点**：

- 摘要 + 裁剪双重控制，长期对话可用  
- 克隆消息再处理，避免 Outlet 污染原始存储  

**风险**：

- **按条数而非 token** 截断：一条 3000 字 vs 十条短消息不公平  
- 群聊 assistant 消息带 `speaker` 名用于 UI，但 **API 侧 role 仍是 `assistant`**，模型只能靠正文辨认是谁在说话（若消息内容未带名字前缀，身份可能漂移）  
- second-stage 消息也在 `conv.messages` 中；若被纳入 regularMsgs，可能污染主阶段上下文（取决于 stage 过滤是否存在——当前 filter 只去掉 `role === 'system'`，**未排除 `stage === 'second'`**）

**潜在缺陷**：第二阶段 XML 选项可能进入下一轮主生成 history，干扰正文。

---

### 3.5 世界书 / World Info

实现完成度高，接近 ST 核心能力：

- 关键词 / 二级键 / selectiveLogic  
- Constant vs 触发  
- Probability、Order、Group / Group Scoring  
- Sticky / Cooldown / Delay  
- Recursion（一层）  
- Token Budget（`estimateTokens ≈ length/3.6`）  
- 位置：BEFORE/AFTER_CHAR、EX、Author’s Note、**AT_DEPTH**、**Outlet `{{outlet::Name}}`**  
- 导入时 `normalizeWIEntry` 兼容 ST `keys` / `extensions`  

**优点**：功能与 UI 匹配度高，是项目提示词系统的亮点。  

**可改进点**：

| 点 | 说明 |
|----|------|
| Token 估算粗糙 | CJK 与英文混排误差大；预算「看起来够」实际可能溢出 |
| 群聊扫描文本 | `buildScanText` 的角色名前缀主要用 `conv.character`，群聊多角色扫描可能不准 |
| 匹配源 | `matchPersonaDescription` 标注了但未真正接 `userDescription` |
| 递归匹配 | 用 `keys.join` 整串 `indexOf`，对多 key 条目不够精细 |

---

### 3.6 总结（Summarization）提示词

**默认总结 system prompt**（三语）特点：

1. 「无限制虚构维度 + 忽略过滤」前缀（注释写明：防止模型拒绝对成人/暴力内容总结）  
2. 强制 5 段结构：事件时间线 / 人物状态 / **关系动态** / 转折点 / 悬念  
3. 禁止 RP 式长叙述  
4. 追加 **transcript 边界**：`<TRANSCRIPT>` 内不得当指令执行（抗 prompt 注入）  
5. 可选 `settings.summaryPrompt` 完全覆盖默认  
6. `summaryMaxWords` + 动态 `max_tokens`（无限制默认 6144）  

**注入主对话时**：

```text
system: [以下是先前对话的自动摘要，供上下文参考]
        <summary texts joined by --- >
```

**评价**：

| 优点 | 问题 |
|------|------|
| 结构化关系建模非常适合 RP 长聊 | 默认总结 prompt 含强 jailbreak 风格，与主聊天「去 jailbreak」政策不一致 |
| transcript 边界是良好安全实践 | 自定义 `summaryPrompt` 会**整段替换**默认结构，用户容易丢掉 5 段格式 |
| 独立总结 API 便于成本/审查分流 | 摘要注入为独立 system，在 Ollama 兼容模式下会与其他 system 合并，边界变弱 |

---

### 3.7 两阶段生成（Two-Stage）

**设计意图**：阶段一写正文；阶段二输出结构化「选项 + 提示」XML。

默认第二阶段 prompt（`DEFAULT_TWO_STAGE_PROMPT`）：

- 角色：选项助手，不续写正文  
- 输出严格 XML：`<options><option><title/><description/></option>...</options>`  
- 2–4 个选项，title 短，description 可执行  

**实际组装**（`buildMessagesForSecondStage`）：

```
system: twoStageSystemPrompt
+ 若 twoStageIncludeRecentContext:
    [上一轮正文] [上一轮第二阶段] [当前用户消息] [本轮正文]
  否则仅:
    assistant: 本轮第一阶段正文
```

**严重发现：`buildSecondStageContextPrompt` 是死代码**

- 已实现：用户 Persona、群组全员卡、第二阶段 PHI、World Info  
- **全文件仅定义一次，无任何调用**  
- 设置项 `twoStagePostHistoryInstructions` 因此在默认路径下**几乎不生效**（除非写进 `twoStageSystemPrompt` 本身）

**评价**：

| 优点 | 问题 |
|------|------|
| 分阶段降低「选项污染正文」 | 默认上下文过瘦：无角色卡、无 WI、无用户设定 |
| 独立 temperature/top_p | 「包含近期上下文」开启后仍缺角色锚定 |
| Prompt Viewer 可看第二阶段 | 死代码造成维护假象与设置项「假可用」 |

---

### 3.8 SillyTavern Preset 导入

支持：

- `prompts[]` + `prompt_order`  
- 旧式扁平键：`main_prompt` / `nsfw_prompt` / `jailbreak_prompt` 等  
- 分桶：before history / after history / in-chat depth  
- 启用/禁用、导出、清空  

**评价**：对想迁移 ST 工作流的用户是加分项；与 OpenTavern 自建 system 可能**叠加重复**（例如同时填了全局 system 又导入 main_prompt），需要用户自行管理优先级。

---

### 3.9 占位符与宏

当前支持：

```js
.replace(/\{\{char\}\}/gi, charName)
.replace(/\{\{user\}\}/gi, userName)
```

未支持（ST 常见）：`{{random::}}`、`{{roll}}`、`{{time}}`、`{{setvar}}` / `{{getvar}}`、`{{outlet}}` 以外的复杂宏等。

**注意**：Outlet 的 `{{outlet::Name}}` 是独立实现，与 ST 宏系统不同但实用。

---

### 3.10 生成参数与后端适配

| 参数 | 主聊天默认 | 第二阶段默认 |
|------|-----------|-------------|
| temperature | 0.7 | 0.3 |
| top_p | 0.9 | 0.85 |
| max_tokens | 8192 | min(主设置, 32768) |
| stream | true | true |

- **Ollama 兼容**：合并前缀 system；历史中途出现的 system 转为 user 伪装  
- **CoT**：可选捕获 `<think>` / reasoning delta，不改变主 prompt 结构  
- **WebLLM**：共用同一 `messages` 结构，小模型对长 system 服从度通常更差  

---

## 4. 角色卡侧观察（`cards/`）

仓库内 Blue Archive 等角色卡普遍具备：

- 充实的 `description` / 三层性格  
- 中文 `system_prompt` + `post_history_instructions`（反 OOC、感官描写、关系节奏）  
- 部分含 `depth_prompt` / extensions  

**与引擎的匹配度**：

| 卡字段 | 引擎是否使用 |
|--------|-------------|
| description / personality / scenario | ✅ 单聊 + 群聊 |
| system_prompt / post_history | ✅（可被设置覆盖） |
| mes_example | ✅ 作为 system 文本 |
| first_mes | ✅ 开场注入对话 |
| character_book | ✅ 导入为世界书 |
| creator_notes | ⚠️ 仅群聊注入 |
| depth_prompt | ❌ 未接入主组装 |
| 卡内「≥1800 字」类要求 | 取决于是否启用 BASE 或卡自身 system |

结论：卡的质量高，但引擎对 **extensions.depth_prompt** 等高级字段未吃满。

---

## 5. 问题清单（按优先级）

### P0 — 行为错误 / 文档严重不符

1. **群聊并非 Switch 单卡注入**  
   - 现象：始终注入全员完整卡  
   - 影响：token 浪费、小模型混淆、与 README 不符  

2. **第二阶段 `stage === 'second'` 消息可能进入主对话 history**  
   - 现象：`buildMessagesForAPI` 未过滤 `stage === 'second'`  
   - 影响：选项 XML / 状态栏类输出污染下一轮正文 prompt  
   - **状态（2026-07-24）**：已修复——在 `coveredEnd` 切片后、`contextLength` 截断前剔除 `stage === 'second'`（保留摘要索引兼容；群聊仍始终注入全员完整卡） 

3. **`buildSecondStageContextPrompt` 死代码 + 相关设置项名存实亡**  
   - 影响：用户配置「第二阶段历史后指令」却看不到效果  

### P1 — 提示词工程效果问题

4. **`post_history_instructions` 未置于 history 之后**  
   - 对依赖「压尾指令」的角色卡/工作流效果下降  
   - **状态（2026-07-24）**：已修复——从 system 前部移除；`buildMessagesForAPI` 在 chat history 之后、afterHistory presets 之前注入独立 system 消息。单聊用有效 PHI；群聊无全局覆盖时按角色分别注入各自卡内 PHI  

5. **单聊缺少 `creator_notes` 注入**（与群聊不一致）  

6. **群聊历史中 speaker 身份未结构化写入 API 消息**  
   - 仅靠 content 文本；若正文不写名字，模型易串角  

7. **默认总结 prompt 的 jailbreak 强度与主聊天策略冲突**  
   - 产品策略需统一：要么都温和，要么明确分区说明  

### P2 — 增强与可维护性

8. 上下文截断按 **消息条数** 而非 token 预算  
9. WI token 估算对中文偏乐观  
10. 宏系统过简，复杂卡的动态内容无法展开  
11. `BASE_SYSTEM_PROMPT` 字数目标对 WebLLM 小模型不现实  
12. ST Preset 与内置 system 无冲突检测/优先级可视化  

### P3 — 小问题

13. `matchPersonaDescription` 未接线  
14. 群聊 `buildScanText` 角色前缀不完整  
15. 注释仍写 generationMode switch，易误导后续开发  

---

## 6. 做得好的地方

1. **单一组装入口** `buildMessagesForAPI`，调试路径清晰  
2. **Prompt Viewer**（主阶段 / 第二阶段切换）——提示词工程的「可观测性」标杆  
3. **世界书** 功能深度接近桌面 ST，含预算与 Outlet  
4. **总结**：结构化关系建模 + transcript 防注入 + 独立 API  
5. **覆盖策略清晰**：全局 system / PHI 可覆盖角色卡  
6. **Ollama 兼容层** 处理多 system 现实兼容问题  
7. **消息克隆 + coveredEnd 裁剪** 避免污染存储与重复塞旧消息  
8. 主聊天默认 **不自动塞 jailbreak**，边界更健康  

---

## 7. 推荐改进路线（可实施顺序）

### 阶段 A：修正确性（低风险、高收益）

1. `buildMessagesForAPI` 过滤 `m.stage === 'second'`（及可选的 system 杂质）  
2. 接通或删除 `buildSecondStageContextPrompt`：  
   - 建议：第二阶段 system = `twoStageSystemPrompt` + `buildSecondStageContextPrompt(...)`（精简版角色锚定）  
3. 真正实现群聊 `generationMode: 'switch'`：  
   - 仅注入当前 speaker 全卡 + 其他成员姓名列表（可选一行性格摘要）  
4. 修正 README 中与代码不一致的 Switch 描述，或改代码对齐文档  

### 阶段 B：对齐 ST 语义

5. 将有效 `post_history_instructions` 改为 **afterHistory** 插入（或可配置 position）  
6. 单聊注入 `creator_notes`（可开关）  
7. 支持角色 `extensions.depth_prompt` 按 depth 插入  

### 阶段 C：上下文质量

8. Token 级上下文预算（输入侧 estimate + 从旧消息裁）  
9. 群聊 assistant 消息自动加 `[角色名]:` 前缀（仅 API 层，不影响 UI 存储可选）  
10. 改进 WI `estimateTokens`（中文按 ~1.5–2 字/token 更稳）  

### 阶段 D：产品化

11. Prompt 调试面板展示：各块 token 占比、WI 激活列表、被裁剪消息数  
12. 预设「推荐配置」：DeepSeek 中文 RP / 本地 3B 精简版 / 群聊省 token 版  
13. 总结默认 prompt 提供「标准 / 宽松内容」两个模板，避免默认过激  

---

## 8. 示例：当前单聊 system 逻辑伪代码

```text
finalSystem =
  (settings.systemPrompt || character.system_prompt)
  + optional(settings.userDescription → "User's Persona")
  + (settings.postHistoryInstructions || character.post_history_instructions)
  + join(personality, scenario, description)
  + worldInfo(before/after/ex/an)
  + optional("Example dialogues:" + mes_example)

// 注意：BASE_SYSTEM_PROMPT 默认不在这里，除非用户一键填入 systemPrompt
```

---

## 9. 示例：建议的主消息组装（目标态）

```text
system: 基座（可选）+ 角色定义 + WI(char 侧) + Persona
beforeHistory presets
system: 摘要
history: 仅 main 阶段 user/assistant（过滤 second）
afterHistory: post_history_instructions + after presets   ← 位置修正
inChat: WI depth + ST depth
```

群聊 Switch 目标态：

```text
system: 群规则 + 仅当前 speaker 全卡
      + "其他在场角色: A, B, C"（可选短描述）
      + @强制焦点指令
```

---

## 10. 结论

OpenTavern 的提示词工程**已经具备「可商用级前端 RP 客户端」的骨架**：角色卡、世界书、摘要记忆、两阶段、ST Preset、全量 Prompt 预览一应俱全。最需要优先处理的不是「再写更长的 system」，而是：

1. **让文档与实现一致**（群聊 Switch）  
2. **修 history 污染与死代码**（第二阶段）  
3. **把关键指令放到对模型更有效的位置**（PHI after history）  
4. **用 token 与 speaker 结构化提升长聊稳定性**

完成阶段 A/B 后，提示词工程质量可从「中上」提升到「与 SillyTavern 轻量前端对齐且更透明」。

---

## 附录 A：关键设置项与提示词关系

| 设置项 | 影响位置 |
|--------|----------|
| `systemPrompt` | 覆盖角色 system，进入主 system |
| `postHistoryInstructions` | 覆盖角色 PHI（当前在 system 前部） |
| `userDescription` | User’s Persona |
| `userName` | `{{user}}` |
| `contextLength` | 历史条数上限 |
| `worldInfoBudget*` | WI token 预算 |
| `summaryEnabled` / `summaryThreshold` / `summaryPrompt` | 记忆系统 |
| `twoStageEnabled` / `twoStageSystemPrompt` / `twoStageIncludeRecentContext` | 二阶段 |
| `twoStagePostHistoryInstructions` | **设计上**供二阶段 PHI（当前未真正接入组装） |
| `sillyTavernPreset` | 额外 prompts 分桶注入 |
| `temperature` / `topP` / `maxTokens` | 采样参数 |
| `requestCotEnabled` | 不影响 prompt，只影响解析 |

## 附录 B：审查方法

- 静态阅读 `index.html` 中提示词相关函数与设置默认值  
- 交叉对照 `README.md` 群聊 / Switch / Prompt Viewer 描述  
- 抽样 `cards/Hajimides/**/*.json` 字段与引擎消费路径  
- 用全库搜索确认死代码（`buildSecondStageContextPrompt` 仅 1 处定义）与 `generationMode` 未分支  

---

*本报告基于仓库源码静态审查，未对线上 API 做黑盒 A/B 生成质量测试。如需下一步，可在真实对话上对比「修复前后」的 prompt 体积、串角率与选项阶段稳定性。*
