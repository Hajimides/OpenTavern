# SillyTavern 正则导入与管理计划

日期：2026-10-01  
状态：待审阅。本文件只定做法，不改 `index.html`。  
分支：`docs/sillytavern-regex-import`（从最新 `main` 拉出，起点是 `bc6d0b1`，「Load web vendor scripts same-origin so the page styles without a VPN (#13)」）。  
对照来源：SillyTavern `release` 分支的 `public/scripts/extensions/regex/engine.js` 与 `index.js`。

## 1. 现在已经有什么

正则替换已经在跑，缺的是「导入一份正则 JSON，然后逐条查看、开关、改、排序、导出」。

已经接到消息上的行为：

- 角色卡 `extensions.regex_scripts`，以及当前预设里的 `regexScripts`。
- 位置枚举与 SillyTavern 相同：`MD_DISPLAY=0`、`USER_INPUT=1`、`AI_OUTPUT=2`、`SLASH_COMMAND=3`、`WORLD_INFO=5`、`REASONING=6`。`markdownOnly` / `promptOnly` 只决定这一条走显示还是送模。
- 用户消息、助手消息、世界书送模文本、推理块都会走 `formatMessage` → `applyRegexScripts`。Slash 只有枚举，没有命令宿主，所以 placement `3` 现在不会被调用。
- 单条脚本自己的 `disabled === true`（或 RP Hub 的 `enabled === false`）会跳过。
- 另外还有两道总开关，这是 OpenTavern 自己的确认，不是 SillyTavern 文件里的字段：
  - 角色：`regexScriptsEnabled`（显示）、`regexScriptsPromptEnabled`（送模）。首次打开要确认。
  - 预设：`regexScriptsEnabled`。导入时询问，取消则脚本留下但整包不启用。
- 查找式支持 `/pattern/flags`，也认 RP Hub 的 `regex` / `find` 加单独 `flags`。替换式认 `replaceString` / `replacement` / `replace`。`$1`、`$&`、`{{match}}`、`trimStrings`、`minDepth` / `maxDepth`、`runOnEdit` 已参与执行。
- 替换仍是纯字符串。不 `eval`。查找式超过 10000 字符或编译失败就跳过这一条。远程 `$('body').load(url)` 不会当脚本跑。

现在做不到的事：

- 没有全局正则。SillyTavern 的全局列表在 `extension_settings.regex`。OpenTavern 没有对应字段。
- 没有列表界面。角色编辑器只有上面那两个复选框。预设管理器只显示「N 条正则」。
- 从预设导入按钮丢进一份正则 JSON 时，`importSillyTavernPresetFile` 会把它追加到**当前预设**，不能选「全局」或「当前角色」。
- `normalizeSillyTavernRegexScripts` 会丢掉 `id`、`substituteRegex`，以及文件里其余未列出的字段。再导出就回不到 SillyTavern 原来的脚本。
- 查找式里的宏替换（`substituteRegex`：0 不替换 / 1 原文替换 / 2 转义后替换）没有执行。替换式里的 `{{char}}`、`{{user}}` 会走现有的 `replacePlaceholders`。

本计划不改上面「已经在跑」的判断。全局列表默认空、默认关，所以没导入新正则的聊天，结果与现在相同。

## 2. SillyTavern 的三份列表

SillyTavern 把脚本分成三份，按这个顺序依次替换（同一份里按数组顺序）：

| 顺序 | 名称 | 存在哪 | OpenTavern 今天 |
|---|---|---|---|
| 1 | Global | 设置里的 `extension_settings.regex` | 无 |
| 2 | Preset | 当前预设扩展字段 `regex_scripts` | 有，挂在当前预设的 `regexScripts` |
| 3 | Scoped | 当前角色 `data.extensions.regex_scripts` | 有，挂在角色 `extensions.regex_scripts` |

导入一个 JSON 时，SillyTavern 先问放到哪一份。文件可以是单条对象，或对象数组。导入时给每条新的 `id`，原 `disabled` 保留。角色和预设另外各有一个「允许这份列表生效」的开关；单条还有自己的 `disabled`。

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

SillyTavern 另有一套「正则预设」：记住三份列表里哪些 `id` 开着、顺序如何，用来一键切换。还有 `/regex` 命令和正则调试器。这两样都不在本轮。

SillyTavern 会在读入全局列表时改写旧数据：placement 含 `0`（旧的 MD Display）就去掉 `0`，并把 `markdownOnly` 与 `promptOnly` 都设为 true；若原来只有 `0`，则改成除 `0` 以外的全部位置。placement `4`（旧的 sendAs）改成 `3`。OpenTavern 的 Phase 1 没有做这步迁移，placement `0` 仍是一个独立位置，而显示路径传的是 `AI_OUTPUT`，不是 `MD_DISPLAY`。因此只标了 `0` 的旧脚本，在当前网页上不会命中用户/助手/世界书/推理文本。本轮保持这个行为，不在读档时自动改写。

## 3. 这一轮要做成什么样

用户能做这些事：

1. 导入 SillyTavern 导出的正则 JSON，并选择放入全局、当前预设或当前角色。
2. 看见这三份列表：名称、开/关、位置、只显示 / 只送模。
3. 改一条、上下移动、删除、导出一条或导出当前这一份。
4. 把一条从某一份挪到另一份。
5. 保存后，打开中的聊天按现有渲染再画一遍。原始消息正文不改，正则仍是显示和送模时现算。

空的全局列表、且用户没有新开总开关时，现有角色卡和预设正则的结果不变。

## 4. 这一轮不做

- 不改 `regexScriptMatchesProcessingPhase`、深度、`runOnEdit`、世界书和推理的入口。
- 不在加载旧存档时迁移 placement `0` 或 `4`。
- 不执行 `substituteRegex`。字段原样留下，导出时还在。界面上若该值不是 `0`，用一行字说明「查找式中的宏替换当前不会执行」。
- 不做 SillyTavern 的正则预设（那套 id 快照）、调试器、批量勾选、`/regex` 命令。
- 不新增脚本执行、不放宽 DOMPurify、不改远程 HTML 的现有处理。
- 不把正则写进每条历史消息。
- 不改 Android 版本号，不手改 `mobile/www/index.html`。

## 5. 数据放哪

三份列表继续分开存，不合成一个带 `type` 的大数组。这样现有预设和角色卡字段不用搬家。

| 列表 | 字段 | 总开关 |
|---|---|---|
| 全局 | `state.settings.regexScripts` | 新增 `settings.regexScriptsEnabled`、`settings.regexScriptsPrompted`，默认都是 false |
| 预设 | 现有 `preset.regexScripts` | 现有 `regexScriptsEnabled` / `regexScriptsPrompted` |
| 角色 | 现有 `character.extensions.regex_scripts` | 现有两个角色开关 |

`defaultSettings()` 补上全局的空数组和两个 false。旧存档没有这些字段时，读入时补空，不改其他设置。全局脚本跟普通设置一起进 IndexedDB 快照和完整备份。密钥擦除只认 `apiKey` 这类字段名，不扫描正则正文；正则里若碰巧有密钥样式的文字，会照原样留在本地数据里，与角色卡正文相同。

执行顺序改成与 SillyTavern 一致，只加在最前面：

1. 全局，且 `settings.regexScriptsEnabled === true`
2. 当前预设，且该预设的 `regexScriptsEnabled === true`（现有条件）
3. 当前角色。显示看 `regexScriptsEnabled`，送模看 `regexScriptsPromptEnabled`（现有条件）

每一份内部仍按数组顺序，仍跳过 `disabled`。全局总开关关掉时，不读取全局数组。因此默认存档的启用集合与今天相同。

角色正则的写入跟着现有角色编辑器：改的是当前对话里的角色副本，并写回资料库里同名角色。其他旧对话里已经复制出去的角色不动。这和今天改人设、开场白的范围一样。群聊没有单独的一份正则；要改某个成员，就编辑那个角色。

## 6. 导入

新的导入入口在正则面板里，不改预设导入按钮的去向。今天从预设导入丢进正则 JSON，仍然追加到当前预设。已经这样用的人不用改习惯。

正则面板的导入接受这些形状（`classifySillyTavernJson` 已经把它们认成 regex）：

- 单条脚本对象
- 脚本对象数组
- `{ regex_scripts: [...] }` 或 `{ scripts: [...] }`
- `{ data: { regex_scripts: [...] } }`

查找式和替换式继续用现有的字段别名（`findRegex` / `regex` / `find`，`replaceString` / `replacement` / `replace`）。认不出脚本的文件沿用现在的导入失败提示，不写入。

写入规则：

- 追加到用户选的那一份，不覆盖已有条目。
- 每条导入时新分配 `id`（避免和已有条目撞车）。文件里原来的 `id` 不保留。这与 SillyTavern 的导入相同。
- `disabled`、`placement`、`markdownOnly`、`promptOnly`、`runOnEdit`、深度、`trimStrings`、`substituteRegex`、`flags` 按文件保留。
- 不把 placement `0` 改写成别的位置。
- 未知字段留在对象上，供以后导出。新的保存路径不再走会丢字段的 `normalizeSillyTavernRegexScripts`。已经进预设、被那个函数剥过的旧数据不回溯修复。
- 目标那一份的总开关若已经开着，导入不再弹确认，也不把它关掉。
- 目标那一份还没开过：用现有的「只做替换、不执行脚本」确认。同意才打开总开关；取消则脚本留下、总开关保持关。角色的两个开关仍遵守「显示关着时，送模也关」。

预设导入按钮那条旧路径保持今天的确认语义，包括「取消确认会把整包预设正则关掉」。不在本轮顺手改掉，避免和面板导入混成两套说不清的规则。

## 7. 界面

一个面板，三份列表用同一套行，顶部切换「全局 / 当前预设 / 当前角色」。打开方式：

- 设置里「对话」页、预设区域旁，一个「正则」按钮。全局和当前预设从这里管。
- 角色编辑器里现有两个复选框旁边，一个「管理角色正则」。打开时直接落在当前角色那一份。两个复选框仍是总开关，不搬去别处。

列表每一行：名称、开/关、一行小字说明位置（用户输入、AI 输出、世界书、推理、旧的 Markdown 显示、Slash）。操作为编辑、上移、下移、导出、删除。删除要确认。

编辑项与 SillyTavern 编辑器对齐，且都是现有引擎已经认识的字段：名称、查找式、替换式、位置多选、只改显示、只改送模、编辑时也跑、最小/最大深度、要删掉的字符串。`substituteRegex` 不是 `0` 时只显示说明，不提供一个「看起来能用」的下拉。

当前角色没有打开对话、或当前没有预设可写时，对应那一份只显示原因，不新建空角色或空预设。

窄屏沿用世界书面板已有的做法：先看列表，点一条再进编辑，有返回列表。桌面可以左右分栏。配色用现有玻璃面板和琥珀色重点，不新做一套皮肤。

保存之后，若聊天开着，走现有的消息重绘。不重新从磁盘加载整个存档。

导出：

- 一条：一个 JSON 对象，字段用 SillyTavern 的名字（`scriptName`、`findRegex`、`replaceString` 等）。
- 当前这一份：JSON 数组。SillyTavern 的导入两者都接受。

从一份挪到另一份：从源列表剪切，追加到目标列表末尾，`id` 不变，总开关不自动打开。挪到角色时同样只写当前对话角色和资料库同名条目。

文案进现有的简体、繁体、英文字典。角色编辑器里那两句还写死在 HTML 上的说明，顺手改成同一套文案键，避免英文界面留下中文。

## 8. 安全边界

与现在相同：只做字符串替换；非法正则跳过；查找式长度上限保留；消息 HTML 仍经 DOMPurify；卡片 CSS 仍限制在消息节点内。导入的替换式如果变成 HTML 或状态栏，走现有渲染，不新增一条「正则可以跑脚本」的路。

总开关的首次确认保留。面板里把某一份从关到开，若这份额还没确认过，弹出同一句确认。

## 9. 测试

逻辑放在 `index.html` 顶层具名函数里，供 `node:vm` 抽出来测。至少覆盖：

- 三种 JSON 形状和 RP Hub 字段别名能解析；没有查找式的对象被丢弃。
- 导入保留 `substituteRegex` 和未知字段，并分配新 `id`。
- placement 只有 `0` 的脚本导入后仍是 `[0]`，不会被改成「全部位置」。
- 启用顺序是全局、预设、角色；某一份总开关关闭时整份跳过；单条 `disabled` 跳过。
- `settings.regexScripts` 为空或总开关关闭时，与今天只跑预设加角色的结果一致。
- 现有 `tests/community-card-pipeline.test.mjs`、`tests/sillytavern-preset-compat.test.mjs` 继续通过。

浏览器测试走真实点击：导入一份小的正则 JSON，看到新行，关掉这一条后页面上的替换消失，再打开又出现。桌面宽度和 390 宽各走一遍。角色那一份从角色编辑器进入，预设那一份确认写进当前预设而不是全局。

## 10. 实现时的约束

审阅通过后再改代码，仍在本分支上做。

- 只改根目录 `index.html`、对应测试，以及本计划的状态。`index.html` 保持 CRLF。
- 不改 `mobile/www`。Android 资源要等以后专门同步。
- 不把无关的未跟踪文档、图片一并提交。
- 不做版本号和 APK。

## 11. 待你拍板的默认选择

下面是写计划时定下的做法。有要改的直接说，改完再动代码。

1. 新增一份默认关闭的全局正则，执行时排在预设和角色之前。
2. 预设导入按钮继续把正则 JSON 追加到当前预设；新的面板导入才让人选三份列表。
3. 不自动改写旧的 placement `0` / `4`。
4. `substituteRegex` 只保存、不执行。
5. 正则预设快照、调试器、Slash 命令不在本轮。
6. 改角色正则的影响范围与今天保存角色编辑器相同：当前对话加资料库同名角色，不回写其他旧对话。
