# 《SillyTavern 正则导入与管理计划》审计

审计日期：2026-10-01。审计对象是 [`SillyTavern正则导入与管理计划.md`](./SillyTavern正则导入与管理计划.md)。本地 `HEAD` 为 `586c1fb`，只比 `bc6d0b1` 多出这份计划；`git diff bc6d0b1 HEAD -- index.html` 为空，所以下面引用的 `index.html` 行号与计划基线一致。上游源码取自 SillyTavern `release` 分支，提交为 `06bde939fb1e9c4c8d8641d810f0a916b5bce127`，文件是 `public/scripts/extensions/regex/engine.js` 和 `index.js`。本次没有改产品代码，也没有改计划原文。

> 后续：计划已按本审计修改，三个待回答问题在计划 §11 第 7–9 条给出了默认选择，已于 2026-10-01 确认。

## 结论

**建议先改计划，再动代码。** 大方向可以保留：三份列表分开存放，全局列表默认关闭，旧的预设导入按钮不改去向，`substituteRegex` 只保存不执行。计划对上游的描述大多属实。计划里「现在已经有什么」一节，与当前源码也对得上。

有四处要先写清楚，否则实现时要么做不成，要么结果与计划写的不同：

1. 预设列表的写入必须经过现有的预设草稿事务，计划没有提到它。
2. 「当前角色」在群聊中没有明确的写入目标。从角色编辑器打开面板时，编辑器保存也会覆盖面板刚改的开关。
3. 完整备份恢复会把全局列表连同总开关一起写回，绕过了预设恢复时仍会弹出的确认。
4. 「保留原对象」加上「单条开关」，对 RP Hub 格式的脚本会失效：界面显示已打开，脚本仍然不跑。

## 已核实无误的部分

- **执行顺序：全局 → 预设 → 角色。** 上游 `SCRIPT_TYPES` 按插入顺序写成 `GLOBAL: 0, PRESET: 2, SCOPED: 1`，并注明 “ORDER MATTERS”。`getRegexScripts` 用 `Object.values(SCRIPT_TYPES)` 拼接，正则调试器也按 `[...global, ...preset, ...scoped]` 排列。计划 §2 和 §5 的顺序正确。
- **导入。** 上游 `onRegexImportFileChange` 接受单个对象或对象数组。`onRegexImportObjectChange` 给每条分配新的 `uuidv4()`，其余字段原样保留，包括 `disabled`。没有 `scriptName` 的对象会被拒绝。
- **移动。** 上游 `moveRegexScript` 先从源列表删除，再用原对象保存到目标列表，`id` 不变。计划 §7 的做法与此一致。
- **迁移。** 上游 `migrateSettings` 只遍历 `extension_settings.regex`，也就是全局列表。placement `0` 和 `4` 的改写规则与计划 §2 所写相同。预设和角色列表在上游同样不做迁移。
- **显示路径的 placement。** 上游显示时同样传 `AI_OUTPUT` 并加 `isMarkdown`，不传 `MD_DISPLAY`。因此只标了 `[0]` 的角色或预设脚本，在上游也不会命中。计划说保持这一行为，与上游一致。
- **`substituteRegex` 取值。** `NONE: 0`、`RAW: 1`、`ESCAPED: 2`，与计划相同。
- **OpenTavern 现状。**
  - [`getEnabledRegexScripts`](../index.html#L18388) 目前只拼接预设和角色两份。
  - [`applyRegexScripts`](../index.html#L18408) 会跳过 `disabled === true` 或 `enabled === false` 的脚本。
  - [`buildRegexScriptPattern`](../index.html#L18168) 有 10000 字符上限。
  - [`normalizeSillyTavernRegexScripts`](../index.html#L32329) 会丢掉 `id`、`substituteRegex` 和其他未列出的字段，也会丢掉没有查找式的对象。
  - [`classifySillyTavernJson`](../index.html#L32303) 能认出计划列出的四种文件形状。
  - [`importSillyTavernPresetFile`](../index.html#L33226) 的正则分支会把脚本追加到当前预设。用户取消确认时，这一整份预设的正则会被关掉（L33256–33257）。
  - 世界书送模文本（L21135）和推理块（L39410）都经过 `formatMessage`。
  - 三套语言字典都有 `settings_st_preset_regex_confirm`（L7047、L8055、L9036）。
- **现有测试。** `community-card-pipeline`、`sillytavern-preset-compat`、`phase1-formatting`、`multi-preset-library` 四份测试本次重跑全部通过。

## 审计发现

### P1：预设列表的写入必须经过预设草稿，计划没有写

现在所有预设改动都走一套草稿事务：

- [`editableSillyTavernPreset`](../index.html#L32080) 和 [`startPresetDraft`](../index.html#L32071) 先把整个预设库深拷贝成草稿。
- 以下三种情况会直接返回 `null`：正在生成（`state.isGenerating`）、预设库只读（`presetLibraryIsReadOnly()`）、已有另一份草稿（例如提示词编辑器开着）。
- 写入由 [`commitPresetDraft`](../index.html#L16867) 完成。它等持久化队列清空，再整库替换 `state.settings.sillyTavernPresetLibrary`，最后自己重绘消息。
- 旧的正则导入路径也走这一套：先 `resolvePresetEditorBeforeSwitch`，再 `mergeSillyTavernRegexPack`，最后 `commitPresetDraft`。

计划 §5 和 §7 只写了「写进当前预设」，以及「当前没有预设可写时显示原因」。实际上 [`getActiveSillyTavernPreset`](../index.html#L32065) 总会回落到 `builtin`，所以「没有预设」这种情况不会出现。真正会让写入失败的，是上面那三种情况，外加提交失败（`commitPresetDraft` 返回 `false`）。

这对「从一份挪到另一份」影响最大。全局列表和角色列表改的是 `state`，走 `persistState`；预设列表改的是草稿，要单独提交。计划写的「剪切再追加」如果先删源、后写目标，而预设那一侧提交失败，这条脚本就会丢失。

建议在计划中补上以下几点：

- 预设那一份的所有改动（增、删、改、排序、开关、导入、挪入、挪出）都通过 `editableSillyTavernPreset` 加 `commitPresetDraft` 完成。提交失败时保留面板上的内容，并提示用户。
- 「不可写」的判定改成上述三种情况，面板显示对应原因。不再写「没有预设」。
- 跨列表移动时，先写目标，确认写入成功后再删除源。失败时最多留下一条重复，不会丢失。验收要包含「预设提交失败时，脚本仍在原列表」。

### P1：「当前角色」的写入目标在群聊和编辑器内都没有定清楚

**群聊。** 群聊时 [`renderCharacterCard`](../index.html#L35438) 会隐藏编辑按钮，所以编辑器根本打不开。显示时用的是 [`getCurrentSpeakerCharacter`](../index.html#L15960)，也就是当前发言成员在 `conv.group.members[].character` 里的副本。计划 §5 写的是「要改某个成员，就编辑那个角色」。但在单聊里保存编辑器，只会写该单聊的 `conv.character` 和资料库条目（[`saveCharacterEdits`](../index.html#L35929)），不会写到群聊里的成员副本。只有导入角色卡走 [`registerImportedCharacter`](../index.html#L15026) 时，才会同步到各个群聊。所以照计划的说法操作，改动不会出现在群聊里。

**从编辑器打开面板。** [`buildCharacterFromEditorForm`](../index.html#L35783) 在保存时从复选框的 DOM 状态读取 `regexScriptsEnabled` 和 `regexScriptsPromptEnabled`。假设用户在面板里导入脚本并同意启用，面板打开了总开关；回到编辑器后，复选框仍是打开面板前的状态；用户点保存，总开关就被改回去了。反过来，如果面板改动立即落盘，用户随后在编辑器里点「取消」，这些改动也不会撤回。

**写资料库。** [`upsertCharacterInLibrary`](../index.html#L35810) 用对话里的副本整条覆盖资料库条目。对话副本里没有 `data:` 头像，编辑器是先调用 `copyMissingCharacterArt`（L35950）补回头像才写入的。面板如果自己另写一条保存路径，就要重复这一步，否则会把资料库里的头像和封面冲掉。

建议：

- 群聊中「当前角色」一栏只读或禁用，并说明原因。删掉计划 §5 里「编辑那个角色」这句，或者改成「群聊里的成员副本本轮不改」。
- 从编辑器打开面板时，二选一并写进计划：
  - 面板改的是编辑器草稿，随编辑器的「保存 / 取消」一起生效；或者
  - 面板立即保存，保存后刷新编辑器的两个复选框，并在编辑器里提示「正则已单独保存」。
- 角色这一侧的保存复用 `saveCharacterEdits` 用到的那几步（补头像、`conversationCharacterFromRegistry`、`upsertCharacterInLibrary`、重绘），不另写一条保存路径。

### P1：完整备份恢复会绕过全局总开关的确认

恢复设置时（[L34599](../index.html#L34599)），`assignOwnSafe(next, plan.settings)` 会把备份里的整份设置写回。预设库被特意排除在外，改走自己的导入流程，而那个流程在 [L33100–33105](../index.html#L33100) 会对含正则的预设重新询问一次，并按回答设置 `regexScriptsEnabled`。

计划把全局列表和两个开关放进 `state.settings`（§5），又说「总开关的首次确认保留」（§8）。按现有恢复逻辑，只要备份里 `regexScriptsEnabled: true`，恢复后全局正则就直接生效，不会弹确认。备份可能来自另一台设备，也可能是别人给的文件。

建议：恢复设置时，把 `regexScripts` 按预设库的方式处理。有脚本时询问一次；不询问时，一律写成 `regexScriptsEnabled: false`、`regexScriptsPrompted: false`。在 `full-backup-restore` 测试里加一条对应用例。

### P1：保留原对象之后，RP Hub 格式脚本的单条开关无效

计划 §6 要求「未知字段留在对象上」，新路径不再经过 `normalizeSillyTavernRegexScripts`。§7 要求每行有开/关，导出时用 SillyTavern 的字段名。

[`applyRegexScripts`](../index.html#L18429) 在 `disabled === true` 或 `enabled === false` 时都会跳过。用抽取出的函数实测：对象 `{regex:'cat', flags:'i', replacement:'DOG', enabled:false, placement:[2]}` 被设成 `disabled:false` 之后，输入 `Cat` 仍然输出 `Cat`，替换没有发生。也就是界面显示「开」，脚本并不执行。

导出同样有问题。RP Hub 把 `flags` 单独存放，而上游只读 `findRegex`，不认 `flags`。如果只把 `regex` 改名成 `findRegex`，SillyTavern 导入后会丢掉 `i` 这类标志。

建议在计划中定一张字段规范化表，在面板导入和面板写入时执行：

- `regex` / `find` 改成 `findRegex`。如果有单独的 `flags`，合并成 `/pattern/flags` 形式，并把 `g` 补上。
- `replacement` / `replace` 改成 `replaceString`。
- `enabled: false` 改成 `disabled: true`，然后删除 `enabled`。
- 已经换成标准字段的别名键删除；其他未知字段保留。
- 单条开关写 `disabled` 时，同时删除 `enabled`。这样已经在列表里的旧数据也能正确切换。

### P2：没有 `id` 的旧条目要有处理办法

旧的预设导入路径 [`mergeSillyTavernRegexPack`](../index.html#L32979) 和整份预设导入（L32578）仍会调用 `normalizeSillyTavernRegexScripts`，计划也保留了这两条路径。所以预设列表里会长期存在没有 `id` 的条目。部分角色卡里的脚本也没有 `id`。

计划 §7 写「挪动时 `id` 不变」，但行操作和移动都需要一个稳定的标识。上游的做法是在渲染时给缺 `id` 的条目补一个（`index.js` 中的 `renderScript`，以及 `saveRegexScript` 里的 `if (!regexScript.id)`）。

建议写明：面板第一次写某一份列表时，给缺 `id` 的条目补上 `id`，读取时不改数据。给角色补 `id` 会改变角色卡数据，导出的卡里也会带上它；这一点要说明。

### P2：流式渲染的判断函数也要认全局列表

[`contentNeedsStructuralHtml`](../index.html#L26307) 在流式输出时（L26482）决定是否按结构化 HTML 渲染。它只看 [`presetHasEnabledRegexScripts`](../index.html#L26302) 和当前角色。

全局列表开启后，如果不改这里，全局正则产出的 HTML 在流式过程中会按纯文本渲染，生成结束后才变正确。计划 §4 说「不改入口」，但这个函数必须改。建议把它加入改动清单，并在测试中覆盖「只开全局列表时，流式输出走结构化渲染」。

### P2：确认弹窗的触发条件前后不一致，现有函数也不能直接复用

- §6 写的是：目标列表「还没开过」就弹确认。§8 写的是：从关到开、并且「还没确认过」才弹确认。对 `Prompted: true, Enabled: false` 的列表，按这两条规则得到的结果不同。
- [`requestCharacterRegexConsent`](../index.html#L18535) 在两种情况下直接返回、不弹窗：`regexScriptsPrompted === true`，或者角色当前没有脚本。如果按 §6 在写入前调用它，一个原本没有正则的角色永远不会弹出确认，总开关也就打不开。

建议用一张表把三份列表 × 三种入口（面板导入、面板开关、旧路径导入）的弹窗条件和结果写清楚。角色这一侧改为写入后再判断，或者新写一个不依赖 `Prompted` 提前返回的确认函数。

### P2：测试清单要补

§9 只列了两份回归测试。以下几份也会碰到正则相关代码：`phase1-formatting`、`phase1-safe-protocol`、`multi-preset-library`、`full-backup-restore`、`character-editor-create`、`preset-status-bar-render`、`st-local-macros`。

另外建议加上与上面各条发现对应的用例：

- 预设草稿被占用或提交失败时，移动不丢脚本；
- 群聊里「当前角色」一栏不可写；
- 在编辑器内用面板导入后再保存编辑器，总开关不被复原；
- 备份恢复不会自动开启全局列表；
- RP Hub 格式的脚本关掉再打开后能生效，导出的 `findRegex` 带上原来的 flags；
- 只开全局列表时的流式渲染。

### P3：小问题

- **`markdownOnly` / `promptOnly` 都为 false 时，与上游行为不同。** 上游只在 `!isMarkdown && !isPrompt` 时运行这类脚本，也就是收到消息时直接改写并保存正文。OpenTavern 的 [`regexScriptMatchesProcessingPhase`](../index.html#L18136) 让它在显示和送模时各跑一次，不改正文。本轮不改这一点是对的，但 §2 的字段表容易让人以为语义完全一样。建议加一句说明这个差异。
- **只标了 `[0]` 的脚本放进全局列表。** 在上游，这类脚本下次加载时会被迁移成「全部位置」。在 OpenTavern 里它永远不会触发。行内说明不要只写「旧的 Markdown 显示」，应写明「当前不会触发」，导入结果里也报告这类脚本的数量。
- **没有查找式的对象。** 上游导入只要求有 `scriptName`，没有查找式也会保存（只给警告）。OpenTavern 会丢掉这类对象。导入提示里应报告丢了几条，免得用户以为全部导入成功。
- **写死的文案不止「两句」。** 角色编辑器里有三句写死在 HTML 上（[L4533–4541](../index.html#L4533)，两个复选框标签加一行说明）。`requestCharacterRegexConsent` 的确认文案（L18538）也是写死的中文。如果要改成文案键，应一并处理。
- **保存开销。** 全局列表放在 `state.settings` 里，[`getSafeSettingsForPersist`](../index.html#L13426) 每次持久化都会深拷贝整份设置。几 MB 的正则包会让每次保存都变慢。`rejectOversizedImportFile` 只在导入时拦截。建议在计划中写明一个条数或体积上限，或者说明接受这个开销。
- **本地 `main` 比远端旧。** 本地 `main` 停在 `5922d4b`，`origin/main` 是 `bc6d0b1`。计划写的基线以远端为准，是正确的。开 PR 前先更新本地 `main`，避免比较基线出错。

## 需要作者回答的问题

1. 从角色编辑器打开面板时，面板的改动是随编辑器一起保存，还是立即单独保存？
2. 群聊中，「当前角色」一栏是只读，还是整栏隐藏？
3. 恢复备份时遇到全局正则：询问一次，还是一律关闭？
