# SillyTavern 正则导入与管理计划

日期：2026-10-01  
状态：已按 [审计意见](./SillyTavern正则导入与管理计划-审计.md) 修改，§11 的默认选择已于 2026-10-01 确认，并已在本分支实现。实现时定下的细节见 §12。  
分支：`docs/sillytavern-regex-import`（从最新 `main` 拉出，起点是 `bc6d0b1`，「Load web vendor scripts same-origin so the page styles without a VPN (#13)」）。本地 `main` 还停在 `5922d4b`，开 PR 前先更新。  
对照来源：SillyTavern `release` 分支 `06bde939fb1e9c4c8d8641d810f0a916b5bce127` 的 `public/scripts/extensions/regex/engine.js` 与 `index.js`。

## 1. 现在已经有什么

正则替换已经在跑。缺的是：导入一份正则 JSON 之后，能逐条查看、开关、修改、排序和导出。

已经接到消息上的行为：

- 角色卡 `extensions.regex_scripts`，以及当前预设里的 `regexScripts`。
- 位置枚举与 SillyTavern 相同：`MD_DISPLAY=0`、`USER_INPUT=1`、`AI_OUTPUT=2`、`SLASH_COMMAND=3`、`WORLD_INFO=5`、`REASONING=6`。`markdownOnly` / `promptOnly` 决定一条脚本用于显示还是用于送模。两个都不勾时，显示和送模都跑。
- 用户消息、助手消息、世界书送模文本和推理块，都会经过 `formatMessage` → `applyRegexScripts`。Slash 只有枚举值，没有命令宿主，所以 placement `3` 现在不会被调用。
- 单条脚本自己的 `disabled === true`（或 RP Hub 的 `enabled === false`）会跳过。两个字段只要有一个表示关闭，这条就不跑。
- 另外还有两道总开关。这是 OpenTavern 自己加的确认，不是 SillyTavern 文件里的字段：
  - 角色：`regexScriptsEnabled`（显示）、`regexScriptsPromptEnabled`（送模）。首次打开时要确认。
  - 预设：`regexScriptsEnabled`。导入时询问；取消的话，脚本留下，但整包不启用。
- 查找式支持 `/pattern/flags`，也认 RP Hub 的 `regex` / `find` 加单独的 `flags`。替换式认 `replaceString` / `replacement` / `replace`。`$1`、`$&`、`{{match}}`、`trimStrings`、`minDepth` / `maxDepth`、`runOnEdit` 已经参与执行。
- 替换始终是纯字符串，不 `eval`。查找式超过 10000 字符或编译失败时，跳过这一条。远程 `$('body').load(url)` 不会当脚本执行。
- 预设的所有改动都经过预设草稿：`editableSillyTavernPreset` / `startPresetDraft` 先复制整个预设库，`commitPresetDraft` 负责落盘和重绘。以下三种情况拿不到草稿：正在生成、预设库只读、已有另一份草稿（例如提示词编辑器开着）。
- 流式输出时，`contentNeedsStructuralHtml` 只看当前预设和当前角色的正则开关，据此决定是否按结构化 HTML 渲染。

现在做不到的事：

- 没有全局正则。SillyTavern 的全局列表存在 `extension_settings.regex`，OpenTavern 没有对应字段。
- 没有列表界面。角色编辑器只有上面那两个复选框，预设管理器只显示「N 条正则」。
- 从预设导入按钮丢进一份正则 JSON 时，`importSillyTavernPresetFile` 会把它追加到**当前预设**，不能选「全局」或「当前角色」。
- `normalizeSillyTavernRegexScripts` 会丢掉 `id`、`substituteRegex`、文件里其他未列出的字段，以及没有查找式的对象。再导出时，就回不到 SillyTavern 原来的脚本。
- 查找式里的宏替换（`substituteRegex`：0 不替换 / 1 原文替换 / 2 转义后替换）没有执行。替换式里的 `{{char}}`、`{{user}}` 会走现有的 `replacePlaceholders`。

本计划不改上面「已经在跑」的判断。全局列表默认为空、默认关闭，所以没有导入新正则的聊天，结果与现在相同。

## 2. SillyTavern 的三份列表

SillyTavern 把脚本分成三份，按下表顺序依次替换；同一份内部按数组顺序。上游 `SCRIPT_TYPES` 的插入顺序就是这个顺序，正则调试器也按同样顺序排列。

| 顺序 | 名称 | 存在哪 | OpenTavern 今天 |
|---|---|---|---|
| 1 | Global | 设置里的 `extension_settings.regex` | 无 |
| 2 | Preset | 当前预设扩展字段 `regex_scripts` | 有，挂在当前预设的 `regexScripts` |
| 3 | Scoped | 当前角色 `data.extensions.regex_scripts` | 有，挂在角色 `extensions.regex_scripts` |

导入 JSON 时，SillyTavern 先问放到哪一份。文件可以是单个对象，也可以是对象数组。没有 `scriptName` 的对象会被拒绝；没有查找式的只给警告，照样保存。导入时每条都分配新的 `id`，原来的 `disabled` 保留。角色和预设另外各有一个「允许这份列表生效」的开关，单条脚本还有自己的 `disabled`。全局列表在上游没有总开关。

在上游，挪动脚本就是先从源列表删除，再原样保存到目标列表，`id` 不变。渲染列表时，会给没有 `id` 的条目补一个。

一条脚本的字段：

| 字段 | 含义 |
|---|---|
| `id` | 列表里的稳定标识 |
| `scriptName` | 名称 |
| `findRegex` | 查找式，可写成 `/pattern/flags` |
| `replaceString` | 替换式 |
| `trimStrings` | 从捕获结果里删掉的字符串，一行一条 |
| `placement` | 上面的数字数组，可多选 |
| `disabled` | 本条关闭 |
| `markdownOnly` | 只改显示 |
| `promptOnly` | 只改送模 |
| `runOnEdit` | 编辑已有消息时也跑 |
| `substituteRegex` | 查找式要不要先做宏替换 |
| `minDepth` / `maxDepth` | 只作用于这个深度范围 |

`markdownOnly` 和 `promptOnly` 都为 false 时，两边行为不同：

- **SillyTavern**：只在「既不是显示、也不是送模」的时候跑这条脚本，也就是收到消息时直接改写并保存正文。
- **OpenTavern**：显示时跑一次，送模时再跑一次，不改正文。

两者看到的结果接近，但 OpenTavern 不会把改写结果写进消息。本轮不改这个行为，这里写出来，免得有人照字段表当成完全等价。

SillyTavern 另有一套「正则预设」，记录三份列表里哪些 `id` 开着、顺序如何，用来一键切换。此外还有 `/regex` 命令和正则调试器。这几样都不在本轮范围内。

SillyTavern 只在读入**全局**列表时改写旧数据：

- placement 含 `0`（旧的 MD Display）时，去掉 `0`，并把 `markdownOnly` 和 `promptOnly` 都设为 true。如果原来只有 `0`，就改成除 `0` 以外的全部位置。
- placement `4`（旧的 sendAs）改成 `3`。

预设和角色列表在上游不做这步迁移。上游显示时传的也是 `AI_OUTPUT` 加 `isMarkdown`，不是 `MD_DISPLAY`。所以在两边，只标了 `[0]` 的角色或预设脚本都不会命中。

OpenTavern 本轮也不做迁移。结果是：只标了 `[0]` 的脚本即使放进全局列表，也不会触发；换到 SillyTavern，它会被迁移成全部位置。界面要把这一点说清楚（见 §6 和 §7）。

## 3. 这一轮要做成什么样

用户能做这些事：

1. 导入 SillyTavern 导出的正则 JSON，选择放入全局、当前预设或当前角色。
2. 查看这三份列表：名称、开/关、位置、只显示 / 只送模。
3. 修改一条、上下移动、删除、导出一条，或导出当前这一份。
4. 把一条从某一份挪到另一份。
5. 保存后，打开中的聊天按现有渲染重画一遍。原始消息正文不改，正则仍在显示和送模时现算。

全局列表为空、且用户没有打开全局总开关时，现有角色卡和预设正则的结果不变。

## 4. 这一轮不做

- 不改 `regexScriptMatchesProcessingPhase`、深度判断、`runOnEdit`，也不改世界书和推理的入口。唯一要改的判断是 `contentNeedsStructuralHtml`（见 §5）。
- 不在加载旧存档时迁移 placement `0` 或 `4`。
- 不执行 `substituteRegex`。字段原样保留，导出时还在。界面上若该值不是 `0`，显示一行字：「查找式中的宏替换当前不会执行」。
- 不做 SillyTavern 的正则预设（那套 `id` 快照）、调试器、批量勾选、`/regex` 命令。
- 不新增脚本执行，不放宽 DOMPurify，不改远程 HTML 的现有处理。
- 不把正则结果写进每条历史消息。
- 不改群聊成员副本里的正则（见 §5）。
- 不改 Android 版本号，不手改 `mobile/www/index.html`。

## 5. 数据放哪、怎么写

三份列表继续分开存，不合并成一个带 `type` 的大数组。这样现有预设和角色卡的字段不用搬家。

| 列表 | 字段 | 总开关 | 写入方式 |
|---|---|---|---|
| 全局 | `state.settings.regexScripts` | 新增 `settings.regexScriptsEnabled`、`settings.regexScriptsPrompted`，默认都是 false | 改 `state` 后 `persistState` |
| 预设 | 现有 `preset.regexScripts` | 现有 `regexScriptsEnabled` / `regexScriptsPrompted` | 预设草稿：`editableSillyTavernPreset` → `commitPresetDraft` |
| 角色 | 现有 `character.extensions.regex_scripts` | 现有两个角色开关 | 与 `saveCharacterEdits` 相同的保存步骤 |

### 全局

- `defaultSettings()` 补上一个空数组和两个 false。
- 读入存档时，设置不会自动合并默认值，所以要加一个 `ensureRegexSettings()`：缺字段时补空，不动其他设置。
- 全局脚本跟普通设置一起进入 IndexedDB 快照和完整备份。
- 面板改动立即保存，所以设置弹窗的「放弃本次修改」不撤回全局列表和它的两个开关：这三个字段加入 `SETTINGS_DISCARD_IMMEDIATE_KEYS`，与预设库相同。密钥擦除只认 `apiKey` 这类字段名，不扫描正则正文。正则里如果碰巧有像密钥的文字，会原样留在本地数据里，这和角色卡正文的处理相同。
- 全局列表不设条数上限。导入文件沿用 `rejectOversizedImportFile` 的大小限制。每次持久化都会深拷贝整份设置，大正则包会让保存变慢；本轮接受这个开销。

### 预设

- 当前预设那一份的所有改动（增、删、改、排序、单条开关、总开关、导入、挪入、挪出），都在 `editableSillyTavernPreset` 拿到的草稿上完成，每次保存调用一次 `commitPresetDraft`。
- 拿不到草稿时，这一份只读，并显示原因：正在生成、预设库只读、或者有别的预设编辑没保存完。`getActiveSillyTavernPreset` 总会回落到内置预设，所以不存在「没有预设」这种情况。
- `commitPresetDraft` 返回 `false` 时，面板保留用户刚才的编辑内容，并提示「预设没有保存成功」。不要让界面看起来像已经保存了。
- 保存成功后的重绘由 `commitPresetDraft` 自己完成，面板不再重复重绘。

### 角色

- 写入的目标是当前单聊的 `conv.character`，并写回资料库中的同名条目。步骤与 `saveCharacterEdits` 相同：
  1. 用 `copyMissingCharacterArt` 从资料库补回头像和封面；
  2. 用 `conversationCharacterFromRegistry` 生成对话副本；
  3. 调用 `upsertCharacterInLibrary`；
  4. 调用 `persistState`，并重绘。

  把这几步抽成一个共用函数，面板和编辑器都调用它，不另写一条保存路径。
- 其他旧对话里已经复制出去的角色不动。这和今天修改人设、开场白的影响范围一样。
- **群聊。** 群聊里角色编辑按钮是隐藏的，显示时用的是当前发言成员在 `conv.group.members[].character` 里的副本。在单聊里改角色，也不会同步到群聊。所以本轮群聊中「当前角色」一栏禁用，并说明：「群聊成员的正则本轮不能在这里修改」。全局和预设两份照常可用。
- **从角色编辑器打开面板。** 面板的改动立即保存，不等编辑器点「保存」。回到编辑器时，按保存后的角色刷新两个复选框，并在复选框下方显示一行提示：「正则已单独保存，取消编辑不会撤回」。编辑器保存时以当时的 `conv.character` 为基础，所以会带上面板刚写入的列表。复选框刷新之后，也不会把面板刚打开的总开关改回去。

### 执行顺序

执行顺序改成与 SillyTavern 一致，只是在最前面加一份：

1. 全局，且 `settings.regexScriptsEnabled === true`
2. 当前预设，且该预设的 `regexScriptsEnabled === true`（现有条件）
3. 当前角色。显示看 `regexScriptsEnabled`，送模看 `regexScriptsPromptEnabled`（现有条件）

每一份内部仍按数组顺序，仍跳过被关闭的条目。全局总开关关着时，不读取全局数组，所以默认存档启用的脚本集合与今天相同。

`contentNeedsStructuralHtml` 同步加上一个条件：全局总开关打开、且全局列表不为空。否则只开全局列表时，流式输出过程中会按纯文本显示，要等生成结束才变正确。

### 条目 `id`

旧的预设导入路径和整份预设导入仍会经过 `normalizeSillyTavernRegexScripts`，本轮保留这两条路径，所以预设里会长期有没有 `id` 的条目。部分角色卡里的脚本也没有 `id`。

- 读取和渲染时不改数据。界面暂时用「列表 + 下标」定位缺 `id` 的行。
- 面板第一次写某一份列表时，给这份列表里缺 `id` 的条目补上新 `id`，再保存。
- 给角色补 `id` 会改变角色卡数据，导出的卡里也会带上它。这与上游在渲染时补 `id` 的效果相同。

## 6. 导入

新的导入入口放在正则面板里，不改预设导入按钮的去向。今天从预设导入丢进正则 JSON，仍然追加到当前预设，已经这样用的人不用改习惯。

面板导入接受以下形状（`classifySillyTavernJson` 已经把它们认作 regex）：

- 单个脚本对象
- 脚本对象数组
- `{ regex_scripts: [...] }` 或 `{ scripts: [...] }`
- `{ data: { regex_scripts: [...] } }`

分类结果不是 `regex` 的文件，沿用现在的导入失败提示，不写入任何内容。

### 字段规范化

面板导入时、以及面板保存任何一条时，都按下表把已知别名改成 SillyTavern 的字段名。其余未知字段留在对象上，供以后导出。新的保存路径不再经过会丢字段的 `normalizeSillyTavernRegexScripts`。已经进了预设、被那个函数剥过字段的旧数据，不回溯修复。

| 原字段 | 写成 | 说明 |
|---|---|---|
| `findRegex` | 不变 | 若另有 `flags`，按下一行合并 |
| `regex` / `find` | `findRegex` | 若有单独的 `flags`，写成 `/pattern/flags`，并补上 `g`；原字段删除 |
| `flags` | 并进 `findRegex` | 查找式已经是 `/pattern/flags` 形式时，合并两边的标志；合并后删除 `flags` |
| `replacement` / `replace` | `replaceString` | 原字段删除 |
| `name`（没有 `scriptName` 时） | `scriptName` | 两个都没有时，用「未命名正则」 |
| `enabled: false` | `disabled: true` | 删除 `enabled` |
| `enabled: true` | 删除 `enabled` | `disabled` 保持原值 |

面板上的单条开关只写 `disabled`，并同时删除 `enabled`。这样已经在列表里、仍带着 `enabled: false` 的旧条目，也能正确打开。

### 写入规则

- 追加到用户选择的那一份，不覆盖已有条目。
- 每条导入时都分配新的 `id`，文件里原来的 `id` 不保留。这与 SillyTavern 的导入相同。
- `disabled`、`placement`、`markdownOnly`、`promptOnly`、`runOnEdit`、深度、`trimStrings`、`substituteRegex` 按文件保留。
- 不把 placement `0` 改写成别的位置。
- 没有查找式的对象不写入。导入完成后提示：「导入 N 条，跳过 M 条（没有查找式）」。其中只标了 `[0]` 的条数单独列出：「K 条只标了旧的 Markdown 显示位置，当前不会触发」。
- 总开关的确认按 §8 的表执行。

预设导入按钮那条旧路径，保持今天的确认语义，包括「取消确认会把整包预设正则关掉」。本轮不顺手改它，免得和面板导入混成两套说不清的规则。

## 7. 界面

一个面板，三份列表共用同一套行样式，顶部切换「全局 / 当前预设 / 当前角色」。打开方式：

- 设置里「对话」页的预设区域旁边，放一个「正则」按钮。全局和当前预设从这里管理。
- 角色编辑器里现有两个复选框旁边，放一个「管理角色正则」。打开时直接落在当前角色那一份。两个复选框仍是总开关，不搬到别处。

某一份不可写时，只显示原因，不新建空角色或空预设。不可写的情况有：

- 没有打开的对话：「当前角色」不可写。
- 群聊：「当前角色」不可写。
- 拿不到预设草稿：「当前预设」不可写。

列表每一行显示：

- 名称和开/关。
- 一行小字说明位置：用户输入、AI 输出、世界书、推理、Slash。只标了 `[0]` 的写成「旧的 Markdown 显示（当前不会触发）」。

每行的操作有：编辑、上移、下移、导出、挪到另一份、删除。删除要确认。

编辑项与 SillyTavern 编辑器对齐，且都是现有引擎已经认识的字段：名称、查找式、替换式、位置多选、只改显示、只改送模、编辑时也跑、最小/最大深度、要删掉的字符串。`substituteRegex` 不是 `0` 时只显示说明，不提供一个看起来能用的下拉框。

窄屏沿用世界书面板已有的做法：先看列表，点一条进入编辑，编辑页有返回列表的按钮。桌面可以左右分栏。配色用现有的玻璃面板和琥珀色强调，不另做一套皮肤。

保存之后，全局和角色两份走现有的消息重绘，并清掉 `_lastRenderedVisibleCount`；预设那一份由 `commitPresetDraft` 负责重绘。都不从磁盘重新加载整个存档。

### 导出

- 导出一条：一个 JSON 对象，按 §6 的规范化表输出 SillyTavern 字段名。`flags` 合并进 `findRegex`，其余未知字段照原样输出。
- 导出当前这一份：JSON 数组。SillyTavern 的导入两种格式都接受。

### 挪到另一份

原则是先写目标，写成功后再删源。中途失败时，最多多出一条重复，不会丢失。

每次挪动都分两次保存，不论两边是哪一份：

1. 先把这条追加到目标列表并保存（目标是预设时走 `commitPresetDraft`，否则走 `persistState`）；
2. 目标保存成功后，再从源列表删除并保存。

第 2 步失败时，两边都有这一条，界面会提示删掉多余的那条。

挪动时 `id` 不变（缺 `id` 的先按 §5 补上），目标列表的总开关不会自动打开。挪到角色时，同样只写当前对话里的角色和资料库中的同名条目。

### 文案

所有文案进入现有的简体、繁体、英文字典。以下几处原来写死的中文，也一并改成同一套文案键，避免英文界面里留下中文：

- 角色编辑器里的三句（两个复选框的标签，加一行说明）；
- `requestCharacterRegexConsent` 的确认文案。

## 8. 安全边界与总开关确认

安全边界与现在相同：

- 只做字符串替换；
- 非法正则直接跳过；
- 保留查找式长度上限；
- 消息 HTML 仍经过 DOMPurify；
- 卡片 CSS 仍限制在消息节点内。

导入的替换式如果产出 HTML 或状态栏，走现有渲染流程，不新增「正则可以跑脚本」的路径。

总开关的确认统一按下表执行。确认文案沿用「只做替换、不执行脚本」那一句。

| 入口 | 何时询问 | 同意 | 取消 |
|---|---|---|---|
| 面板导入到某一份 | 这一份的总开关关着时，每次都问（因为有新内容进来） | 打开总开关，`Prompted = true` | 脚本留下，总开关保持关，`Prompted = true` |
| 面板上把总开关从关打开 | `Prompted !== true` 时问；已确认过的，直接打开 | 打开，`Prompted = true` | 保持关，`Prompted = true` |
| 预设导入按钮（旧路径） | 与今天相同 | 与今天相同 | 与今天相同，会把整包预设正则关掉 |
| 完整备份恢复设置 | 备份带来本机没有的全局正则、且本机全局总开关关着时，问一次；本机已开着就不问，新脚本合并后照常生效 | 全局总开关打开，`Prompted = true` | 保持关，`Prompted = true` |
| 角色卡导入 | 与今天相同 | 与今天相同 | 与今天相同 |

补充说明：

- 目标那一份的总开关已经打开时，导入不再询问，也不会把它关掉。
- 角色那一份「打开」的意思是：显示和送模两个开关都打开，与现有的首次确认相同。之后仍遵守「显示关着时，送模也关」。
- 现有的 `requestCharacterRegexConsent` 在 `Prompted === true` 或角色没有脚本时会直接返回，所以不能用于上表前两行。新写一个 `confirmRegexListEnable(kind)`，它总是弹窗，由调用方按上表决定要不要调用。询问放在解析出脚本之后、写入之前，回答和脚本一起保存一次。
- 完整备份恢复时，全局列表比照预设库的处理（L33100–33105）：`assignOwnSafe` 写回设置之后，先换回本机的列表和开关，再合并备份里本机没有的脚本。只有本机原来关着、用户又同意时才打开开关；取消不会关掉本机已经在跑的脚本。备份里的开关值不直接生效。判断「本机没有」：有 `id` 的按 `id`，没有 `id` 的按除 `id` 外的内容，所以同一份备份恢复两次不会重复添加，也不会再问。

## 9. 测试

逻辑放在 `index.html` 的顶层具名函数里，供 `node:vm` 抽出来测试。至少覆盖：

- 四种 JSON 形状和 RP Hub 字段别名都能解析；没有查找式的对象被跳过，并计入跳过条数。
- 规范化：
  - `regex` 加 `flags: 'i'` 写成 `/…/gi`；
  - `enabled: false` 变成 `disabled: true`；
  - 已经被别名替换的字段删除；
  - 未知字段和 `substituteRegex` 保留；
  - 导入时分配新的 `id`。
- 一条 `enabled: false` 的旧条目，用面板开关打开后能真正替换。
- placement 只有 `0` 的脚本导入后仍是 `[0]`，导入提示里单独计数。
- 启用顺序是全局、预设、角色。某一份的总开关关着时，整份跳过；单条关闭时，这一条跳过。
- `settings.regexScripts` 为空或全局总开关关着时，结果与今天只跑预设和角色时一致。
- 只开全局列表时，`contentNeedsStructuralHtml` 返回 true。
- 预设拿不到草稿时，写入被拒绝；`commitPresetDraft` 失败时，从预设挪出的脚本仍在预设里。
- 面板第一次写一份列表时，给缺 `id` 的条目补上 `id`；只读取时不改数据。
- 完整备份恢复：备份里 `regexScriptsEnabled: true`，而用户在确认框点取消时，恢复后全局总开关是关的。

以下现有测试继续通过：

- `tests/community-card-pipeline.test.mjs`
- `tests/sillytavern-preset-compat.test.mjs`
- `tests/phase1-formatting.test.mjs`
- `tests/phase1-safe-protocol.test.mjs`
- `tests/multi-preset-library.test.mjs`
- `tests/full-backup-restore.test.mjs`
- `tests/character-editor-create.test.mjs`
- `tests/preset-status-bar-render.test.mjs`
- `tests/st-local-macros.test.mjs`

浏览器测试用真实点击，桌面宽度和 390 宽各走一遍：

- 导入一份小的正则 JSON，看到新行；关掉这一条后，页面上的替换消失；再打开，替换又出现。
- 从角色编辑器进入角色那一份，导入并同意启用。回到编辑器后，复选框已经勾上；点保存后，仍然是勾上的。
- 导入到预设那一份后，确认写进了当前预设，而不是全局。
- 提示词编辑器开着时，预设那一份显示为只读。
- 群聊里，「当前角色」一栏禁用，并显示原因。

## 10. 实现时的约束

审阅通过后再改代码，仍在本分支上做。

- 只改根目录 `index.html`、对应测试，以及本计划的状态。`index.html` 保持 CRLF。
- 不改 `mobile/www`。Android 资源要等以后专门同步。
- 不把无关的未跟踪文档、图片一并提交。
- 不做版本号和 APK。

## 11. 默认选择（已确认）

以下九条已于 2026-10-01 确认。第 7 到 9 条是按审计补充的。

1. 新增一份默认关闭的全局正则，执行时排在预设和角色之前。
2. 预设导入按钮继续把正则 JSON 追加到当前预设；只有新的面板导入才让人在三份列表之间选择。
3. 不自动改写旧的 placement `0` / `4`，只在界面和导入提示里说明「当前不会触发」。
4. `substituteRegex` 只保存、不执行。
5. 正则预设快照、调试器、Slash 命令不在本轮范围内。
6. 修改角色正则的影响范围与今天保存角色编辑器相同：当前单聊加资料库中的同名角色，不回写其他旧对话。
7. 从角色编辑器打开面板时，面板的改动立即保存，编辑器的复选框随之刷新；编辑器点「取消」不会撤回这些改动。另一个选择是让面板改动跟着编辑器一起保存或取消。那样更符合「取消」的直觉，但要为正则列表单独维护一份草稿，而且从设置打开的面板会是另一套保存方式。
8. 群聊中「当前角色」一栏禁用，本轮不修改群聊成员副本。
9. 完整备份恢复时，如果全局列表不为空，询问一次是否启用；不采用备份里的开关值。

## 12. 实现记录

- 代码在根目录 `index.html`，`mobile/www` 未改。新增测试 `tests/regex-manager.test.mjs`（逻辑）和 `tests/regex-manager-browser.test.mjs`（浏览器，1280 宽和 390 宽）。`tests/full-backup-restore.test.mjs` 加了全局正则的恢复用例；另外三份测试只是把新拆出的共用函数加进抽取清单。
- 主脚本包在一个立即执行函数里，浏览器测试拿不到内部函数，所以测试数据也走界面准备：从卡片库导入两张临时角色卡，用侧栏「管理对话角色」把第二张加进来组成群聊。提示词编辑器开着的只读状态，用预设区的「新增提示词」按钮打开编辑器来触发。
- 挪动统一为「先写目标、再删源」两次保存（§7），比原先按情况合并保存的写法更简单，失败时的结果相同：最多多出一条重复。
- 实现时新发现一处：设置弹窗的「放弃本次修改」会按打开时的快照写回设置，会把面板刚存的全局正则撤掉。已把三个全局正则字段加进立即生效的字段清单，浏览器测试覆盖这一步；把修复临时撤掉时，这一步测试会失败。
- 面板叠在设置弹窗之上，玻璃背景会透出底下的设置页，所以面板改用不透明的 `--ot-panel` 底色。
- PR #14 审计后修正两处：
  1. 恢复备份时，本机全局正则已经开着、又点了取消，原来会把开关关掉。现在本机已开时不再询问，没有 `id` 的脚本按内容去重（见 §8）。
  2. 关掉正则面板时，原来总会用已保存的角色重填编辑器的两个勾，把用户还没保存的改动冲掉。现在只在面板真正写入角色时刷新，只打开再关掉不动编辑器。
  三处都有测试；对照修正前的代码跑过，这些测试都会失败。
