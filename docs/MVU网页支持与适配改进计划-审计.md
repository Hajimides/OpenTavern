# 《MVU网页支持与适配改进计划》审计

审计日期：2026-09-29。对象为 [`MVU网页支持与适配改进计划.md`](./MVU网页支持与适配改进计划.md)。对照的本地提交是 `90d412be7a1ba4236dfc63bd97eceea3e3b7101b`，与计划所写基线相同，且就是当时的 `HEAD`。本次只审查方案和源码，没有改产品代码，也没有改计划原文。

## 结论

**建议先改计划，再动手做 A0。** 基线、行号、以及“先把现有适配器做成可验证，再扩大语法”的顺序可以保留。F1、F2、F4、F5、F6、F7、F10 的补丁路径、F11、F12、F13、F14 和开场白手动数据串值，都与当前源码一致；计划点名的四份测试本次重跑通过。

不能按原文直接实施的有两处。F9 把一种上游认可的「值 + 描述」包装，和真正会改坏数据的数组误判写成了同一条缺陷，而 A0 拟定的识别规则修不了它举出的 `tags` 例子。A0 又要求按开场白 swipe 分别保存整份 `mvuManualData`，这提前选中了 §4.3 尚未决定的“整份快照”方案，和 A0 自己“不引入新的结果模型”冲突。

## 审计发现

### P1 — F9 的测量成立，定性与修复规则互相矛盾

计划 [§3.1 F9](./MVU网页支持与适配改进计划.md#L61) 把下面三件事都称为数据损坏：`_.set('coords',[1,2],[3,4])` 被跳过，`_.set('tags',['a','b'],'c')` 得到 `['c','b']`，对 `[1,2]` 做 `delta +5` 得到 `[6,2]`。用当前 `index.html` 抽取函数重跑，三个输出都属实。同一段代码里，`[7,"hp"]` 的 `delta +5` 得到 `[12,"hp"]`；`[1,2,3]` 的 `delta +5` 得到 `[6,2]`，第三项被丢掉。计划没有写后一种截断。

A0 第 2 项要求只在“恰好两个元素且第二项为字符串”时识别包装。这与本次查看的上游 `beta` 分支 [`variable_def.ts`](https://github.com/MagicalAstrogy/MagVarUpdate/blob/beta/src/variable_def.ts) 中 `isValueWithDescription` 一致，该文件仍是可变分支，不能代替计划要求的固定提交。按这个谓词：

- `['a','b']` 是合法的值描述包装。把值改成 `'c'` 并保留描述 `'b'`，正是该文件对 `stat_data` 的更新说明。A0 的规则会保留 `['c','b']`，所以它不能当作这条缺陷的失败用例。
- `[1,2]`、`[1,2,3]` 第二项不是字符串，或长度不是 2。当前 [`isMvuTypeCompatible`](../index.html#L18946) 用 `length > 1` 就拆开首元素；[`applyMvuContent`](../index.html#L19009) 的 `_.set` 同样只要求 `length > 1`；[`applyMvuJsonPatchOperations`](../index.html#L18846) 的 `delta` 还只要求首元素是数字。这三处才是相对该谓词的误判。

`delta` 对普通数组“按普通值处理”也还没写清结果。不拆包之后，`[1,2]` 不是数字，现有 `delta` 会拒绝这次操作，而不会把整个数组换成别的值。验收要写成明确输出：非包装数组的 `_.set` 整组替换；对非数字做 `delta` 时拒绝并给出诊断，同时保留 `[7,"hp"]` 这种包装的首元素加法。

F9 还写着先用样本确认上游规则，A0 标题又写可与 M0 并行、不等样本矩阵。[§5 M0](./MVU网页支持与适配改进计划.md#L132) 才负责在固定提交上确认这条规则。F3、F10、F12、F14 可以和 M0 并行；F9 的测试 oracle 要等这条规则固定之后再锁。

### P1 — 开场白串值属实，但 A0 的修法提前决定了存储形状

`mvuManualData` 挂在消息上。[`switchGreetingSwipe`](../index.html#L15445) 用 `initializeMvuConversation(conv, true)` 按当前 swipe 重建初值，[`calculateMvuSnapshotAt`](../index.html#L19356) 随后仍用这份手动数据覆盖整段状态。抽取函数复现：开场白 A 的手动数据 `{hp:50, note:'from A'}` 在切到含 `<initvar>{"hp":9}` 的开场白 B 后仍然是当前状态。

A0 第 6 项要求按 swipe 分别保存和恢复整份 `mvuManualData`。这就是 §4.3 第 1 项里“保留整份快照”的实现，而该项尚未决定；计划自己推荐的是新写入改为差异、旧整份快照保持锁定。A0 开头又要求不引入新的结果模型，以免和这三项决定冲突。按 swipe 存整份快照会制造一份稍后还要迁移的数据。

建议：A0 先用失败测试锁住“B 不得读到 A 的手动数据”。跨 swipe 停止套用可以做；新的持久字段等 §4.3 第 1 项选定后再加。无法判断归属的旧数据继续留在原消息上，并在界面说明它只属于切换前的那一条开场白。

### P1 — “256 次 × 约 1MB”不是模型更新路径的上限

[`applyMvuJsonPatchOperations`](../index.html#L18825) 确实每个操作都 `cloneJsonData` 一次，解析和执行都先 `slice(0, 256)`。`MVU_MAX_DATA_BYTES` 只在 [`replaceMvuDataForMessage`](../index.html#L19447) 里用 `JSON.stringify(value).length` 比较。模型输出走 `applyMvuContent`，没有这个上限。F4 写的是模型路径没有大小检查，§3.2 却把同一次克隆的上界写成约 1MB。两处应改成同一句话：手动替换有字符长度上限，模型路径没有；256 是操作条数上限，不是数据体积上限。

另一次抽取确认了 F5 的静默丢弃：前 256 条都是未知操作时，后面的有效 `delta` 解析结果长度为 0，且没有错误记录。A0 第 5 项只要求未知操作进入错误并使用原始序号；超过 256 条的诊断仍在 M1。计划应在 A0 验收里写明这一点，避免把 F5 整段当成 A0 已完成。

用户发送会全量重放，这一点成立：[`sendMessage`](../index.html#L39592) 在已有 `conv.mvu` 时调用 `rebuildMvuSnapshots`。助手消息追加不是同一条路径。[`updateMvuForAppendedMessage`](../index.html#L19369) 只把新消息应用到 `conv.mvu.current`，然后再清空缓存。清空之后，下一次按历史位置读取才会从初值重放。§3.2 宜把“追加当时就全量重放”限定为 `rebuildMvuSnapshots` 的调用点。

### P1 — 宿主 `replaceMvuData(value)` 并不必然走“找不到消息”

[`replaceMvuDataForMessage`](../index.html#L19447) 在找不到消息时仍会 `rebuildMvuSnapshots`、调用 `persistState`、发出空命令的开始/结束事件并返回 `true`。消息都有 `id` 时，`replaceMvuData(value)` 的 `messageRef` 为 `undefined`，确实写不进去。抽取结果是返回 `true`，目标消息没有 `mvuManualData`，`persistState` 被调用一次。

消息可以没有 `id`。查找条件是 `item.id === messageRef`。`messageRef` 为 `undefined` 时，会命中第一条没有 `id` 的消息并写入。抽取结果是返回 `true`，且该消息的 `mvuManualData.stat_data` 变为 `{hp:4}`。F3 应改成这两种结果，A0 测试两种都要有。

A0 把宿主缺省目标留成“最后一条 assistant，或直接拒绝”。两条都会改变现在的返回值。缺省应拒绝：猜一条消息就会在那条消息上放下整份快照，随后截断更早历史，和 F10 是同一类后果。iframe 路径已经要求当前 assistant 消息。

### P2 — F10 宜拆开补丁和合并写入

[`patchMvuData`](../index.html#L37295) 不看 `patchResult.errors`，失败时仍把整份当前状态交给 `replaceFrontendCurrentMessageVariables`。全部失败也会留下 `mvuManualData`。这与计划一致。

[`updateVariablesWith`](../index.html#L37282) 没有逐条操作失败这回事。它每次都深合并并写入整份状态。截断历史的原因是整份快照本身，§4.3 第 1 项已经覆盖。F10 的“全部失败仍写入”只留给 `patchMvuData`，避免 A0 到合并函数里找不存在的失败列表。

### P2 — 把字符长度改成 UTF-8 字节会拒绝现在能保存的中文数据

F4 的测量属实：`{"x":"一二三四五六七八九十"}` 的 `JSON.stringify` 长度为 18，UTF-8 为 38 字节。M1 要求所有写入改用 UTF-8 字节，并继续使用现在的 1,048,576 上限。对汉字来说，同样的数字比现在的字符上限更紧，今天能写入的数据会开始失败。计划应写明过渡：已存在的手动数据继续按当时的规则读出；收紧只作用于新写入，或者把字节上限调到与当前字符上限相当的容量，并在发布说明里写清。

### P2 — 事件事实成立，A0 还对不上上游参数

[`emitMvuEventsForContent`](../index.html#L19040) 用 `collectMvuUpdateCommands` 的解析结果发事件。被类型检查跳过的 `_.set('coords',[1,2],[3,4])` 仍在解析结果里。继续生成在 [`index.html` 第 38326–38334 行](../index.html#L38326) 把 `prefix + 新内容` 整段交给这个函数。`Mvu.patch` 经 `replaceMvuDataForMessage` 只发空 `commands` 的开始和结束事件。F12、F13 与全库检索一致：`mag_command_parsed` 和 `mag_before_message_update` 只出现在 iframe 常量字符串里。

上游同一文件把 `mag_variable_updated` 标为弃用，回调参数是 `stat_data`、路径、旧值、新值；`COMMAND_PARSED` 和 `VARIABLE_UPDATE_ENDED` 的示例会修改传入的命令或变量。A0 若只把现有单对象事件限制为“实际应用成功的命令”，解决的是重复和误报。参数列表、可变钩子和那两个从未发出的常量仍属于 M4，不要在 A0 的发布说明里写成契约对齐。

### P2 — 旧的 `mvuSnapshot` 已在加载时删除

[`stripDerivedMvuData`](../index.html#L9947) 会删除消息和回答版本上的 `mvuSnapshot`、`mvuSwipeSnapshots`，加载路径在 [第 11629 行](../index.html#L11629) 调用它。阶段 4 报告仍描述这些字段，这个判断正确；当前测试也断言运行期不再生成它们。计划应把现状写成“加载时删除这些派生字段，再按消息重算”，再决定旧聊天里只存在于这些字段中的状态是否需要保留。这和 `mvuManualData` 将来用快照还是差异，是两件迁移。

[`persistState`](../index.html#L16021) 在不传 `immediate` 时只登记 450ms 后的保存，并返回已经解决的 Promise。`replaceMvuDataForMessage` 调用的就是这个默认形式。调用点“没有等待落盘”已经能从源码确定；保存失败后能否重试，仍要沿 IndexedDB 路径核对。§3.2 可以把这两句分开。

### P2 — 待确认清单的编号，以及 M0 矩阵应直接列出的上游差异

[§9](./MVU网页支持与适配改进计划.md#L286) 的条目顺序是 1、2、3、6、4、5。第 6 条是进入 A 批次前必须定下的三项决定，应排回第 4 条的位置，或改成独立段落。

同一次上游阅读已经能放进 M0 矩阵、而不必提前实现的差异还有：

- 文本命令除 `_.set` 外还有 `insert`、`delete`、`add`、`move`。当前解析只查找 `_.set`。
- 上游说明数字字段会把字符串新值转成数字。当前类型检查会跳过字符串对数字的 `_.set`。
- 上游 `initialized_lorebooks` 的类型是记录到数组；当前 [`mergeParsedMvuInit`](../index.html#L19054) 存的是字符串标签。
- 回答版本快照除跳过 `_` 前缀外，还跳过 `responseVersions` 和 `activeResponseVersion`。[`createResponseMessageSnapshot`](../index.html#L14613) 仍会复制 `mvuManualData`。计划关于回答版本未见串值的静态结论可以保留。

## 建议改计划的地方

1. F9 改写成：测量保留；`['a','b'] → ['c','b']` 在上述谓词下是包装更新。A0 修复 `length > 1` 的三处误判，测试包括 `[1,2]`、`[1,2,3]`、`[7,"hp"]`，并写明 `delta` 对非数字的拒绝结果。oracle 跟随 M0 固定的上游提交。
2. 开场白串值留在 A0 的失败测试里。停止跨 swipe 套用；不要在 §4.3 第 1 项决定前新增按 swipe 保存的整份快照。
3. 更正 256 与 1MB 的关系，以及助手追加和全量重放的关系。A0 验收写明“超过 256 条”仍由 M1 报告。
4. F3 补上“没有 `id` 的消息会被写入”。宿主缺省 `messageRef` 采用拒绝。
5. F10 只把“全部失败仍写入手动快照”放在 `patchMvuData`。UTF-8 字节上限写明对现有中文数据的收紧和过渡。
6. 修正 §9 编号。M0 矩阵列入上一节的四条上游差异。

## 已做验证

- 对照 `90d412b` 的 `index.html` 核对了计划中的函数位置、F1–F14 的代码路径、开场白切换、回答版本快照、发送和继续生成。
- 用与 `tests/phase4-mvu-adapter.test.mjs` 相同的抽取方式在 Node 中重跑了 F2、F3、F4、F5、F9、F14 和开场白串值。输出与上文一致。
- 重跑并通过：`node tests/phase4-mvu-adapter.test.mjs`、`node tests/phase1-safe-protocol.test.mjs`、`node tests/phase2-tavernhelper-kernel.test.mjs`、`node tests/sgw-frontend-compat.test.mjs`。
- 阅读了审计当日上游 `beta` 分支的 `src/variable_def.ts`。该分支未固定提交，只用来核对计划已经引用的类型和谓词。
- 未运行全量核心测试、浏览器测试、真机 Safari、社区卡端到端或性能基准。
