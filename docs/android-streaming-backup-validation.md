# 大存档流式备份：本地验证记录

日期：2026-10-22。本文区分解析器诊断、页面流程和设备证据；所有尚未执行的项目仍是验收缺口。

## 1. 逐层读取器的单个大对话诊断

环境：macOS，本机 Node v26.8.1，`--max-old-space-size=2048`；不是 Android/WebView 测量。

复现命令：

```sh
node --expose-gc --max-old-space-size=2048 tests/helpers/measure-backup-reader.mjs --mib 300
```

样本增量生成，不在仓库保存大文件。它包含一个对话、4,794 条带中文、emoji、转义字符和回复版本的消息，总长度 314,606,386 字节。每个标量小于 256 MiB，但整个对话大于该值。

脚本逐条验证恢复后的消息及回复版本，再流式重导出并与输入计算出的 SHA-256 比较。三次均一致：

`7630af51364a1aaf7db0ed85062003be891e92ec1087c05b418c4ad4b43baef8`

| 次数 | 解析用时（ms） | 重导出用时（ms） | 初始 RSS（字节） | 采样峰值 RSS（字节） | 采样峰值 JS 堆（字节） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 849.75 | 672.19 | 54,771,712 | 552,075,264 | 558,188,624 |
| 2 | 775.79 | 606.00 | 54,034,432 | 592,248,832 | 561,177,416 |
| 3 | 719.43 | 598.58 | 54,345,728 | 681,787,392 | 558,055,808 |

解析中位数为 775.79 ms，范围 719.43–849.75 ms。这是读取器诊断，未包含磁盘读取、归一化、合并、持久化或重启；不用于承诺导入总耗时。内存按消息推入时采样，不代表精确进程高水位，且完整恢复对象仍占用大量内存。

对照：将 `efb441d` 的 `index.html` 导出到临时文件，通过脚本的 `--html` 参数读取同一样本，旧读取器抛出 `BACKUP_ENTRY_TOO_LARGE`，预算 268,435,456 字节，路径 `conversations[0]`。

## 2. 本批回归

- `npm run test:core`：69 项通过，0 失败。
- `node tests/full-backup-restore-browser.test.mjs`：通过。覆盖已有设置/草稿确认、恢复后刷新选择及保留未发送输入等页面行为，不包含 300 MiB 浏览器样本。
- `npm run build:check`：通过。
- `git -c core.whitespace=cr-at-eol diff --check`：通过；`index.html` 保持 CRLF，无裸 LF。

## 3. 尚缺的证据

- 真实 APK 从完整备份按钮导出大于 512 MiB 的存档。
- Android 空库及已有大库的恢复、持久化和重启比对。
- 目标机型、4 GB 级别真机及更高内存真机的资源测量。
- 取消、空间不足、复制/发布中断和覆盖安装的设备级检查。
- 记录化存储、直接写目标、压缩等后续阶段的条件判断及实施验收。

这些缺口不因本批解析测试通过而视为完成。

## 4. P2 Android 原生实际大文件写盘（2026-10-23）

使用 `Pixel_7_Android_15` AVD，以 `-read-only -no-snapshot -no-window -no-audio` 启动，不保存对原 AVD 的修改。测试包通过 `-PbackupInstrumentation=true` 使用独立的 `com.hajimides.opentavern.backuptest` applicationId，隔离日常应用及导出日志。

新增 `StreamingExportInstrumentedTest`，直接调用真实 `OtAndroidBridge`，执行 Base64 解码、临时文件写入、日志封存、MediaStore Downloads 复制与发布；没有模拟文件长度或写入计数。

复现步骤（从 `mobile/android` 构建，安装命令中的路径相对于仓库根目录）：

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew -PbackupInstrumentation=true :app:assembleDebug :app:assembleDebugAndroidTest
adb -s emulator-5554 install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 install -r mobile/android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell am instrument -w -r -e class com.hajimides.opentavern.StreamingExportInstrumentedTest com.hajimides.opentavern.backuptest.test/androidx.test.runner.AndroidJUnitRunner
```

初次编译发现 PSS 返回值应使用 `long`，已修正。Gradle 的 connected-test 调度未进入安装阶段，停止该任务后改为安装已生成 APK 并直接调用 AndroidJUnitRunner；以下为该执行结果，不宣称 Gradle connected-test 成功。

- AndroidJUnitRunner：3 项通过，总计 5.951 秒。
- 实际保存并读回 **545,341,527 字节**，超过 512 MiB；每次追加均检查实际 ACK 偏移，最终字节数与文件长度相等。
- SHA-256（Base64）：`XW+A8TzN/pFFY1sV3SkJbG3IGduwQ9sHiDor6KeD2ZQ=`，独立增量生成与 Downloads 读回一致。
- 传输 4,621 ms，封存及保存 756 ms；每块采样的进程 PSS 峰值 239,597 KiB。数字包括测试进程开销，只是本机模拟器的单次诊断，不能作为用户设备性能承诺。
- 保存前日志没有 `expected` 且未封存，完成后新日志读取器确认 `sealed=true` 及精确最终大小；Downloads 条目已发布，临时文件已删除。
- 取消未封存流、错误最终大小各一项通过，均检查终态及临时文件删除；成功输出由测试按本次创建的 URI 删除，未扫描删除其他文件。

此样本是原生传输测试用合成 JSON。没有经过页面按钮、MainActivity 的 WebView 消息分发或完整存档恢复，不替代 P3、P4 验收，也未覆盖 SAF、磁盘耗尽或进程被杀后的恢复。

## 5. P2 未封存会话的跨进程恢复（2026-10-23）

新增 `StreamingRecoveryInstrumentedTest`，在同一隔离包、Android 15 / API 35 / arm64-v8a 模拟器上分两次 instrumentation 执行。显式阶段参数防止普通测试运行意外留下未完成会话。

```sh
adb -s emulator-5554 shell am instrument -w -r -e class com.hajimides.opentavern.StreamingRecoveryInstrumentedTest -e backupRecoveryPhase seed com.hajimides.opentavern.backuptest.test/androidx.test.runner.AndroidJUnitRunner
adb -s emulator-5554 shell am force-stop com.hajimides.opentavern.backuptest
adb -s emulator-5554 shell am instrument -w -r -e class com.hajimides.opentavern.StreamingRecoveryInstrumentedTest -e backupRecoveryPhase verify com.hajimides.opentavern.backuptest.test/androidx.test.runner.AndroidJUnitRunner
```

- seed 阶段通过真实 begin/append 写入 13 块，总计 3,194,880 字节，检查磁盘文件和持久日志；不调用 finish/cancel。ADB 在强停前确认 `.part` 文件存在。
- seed PID 6750，verify PID 6829；测试显式检查新旧 PID 不同。新进程通过真实 `recoverAfterRestart()` 读取旧日志，返回 `failed / EXPORT_INTERRUPTED`。
- verify 同时检查磁盘日志仍未封存、没有目标，以及遗留临时文件已删除；测试用阶段记录随后清理。
- 两个阶段各 1 项通过（0.133 秒、0.064 秒），构建通过。尚未测试封存后复制中断、发布与终态之间中断、SAF 或磁盘耗尽；不能将未封存案例扩大为全部中断路径已验收。

## 6. 一致性快照资源诊断与归一化优化（2026-10-23）

检查现有 `preparePersistableSnapshot()`：它递归复制容器并复用不可变字符串，不等同于 `structuredClone` 的资源行为。增加 `measure-backup-snapshot.mjs`，分别使用大量文本与大量容器测量，不将这个持久化复制函数直接接入导出。

```sh
node --expose-gc --max-old-space-size=3072 tests/helpers/measure-backup-snapshot.mjs --shape text --mib 600
node --expose-gc --max-old-space-size=3072 tests/helpers/measure-backup-snapshot.mjs --shape dense --messages 200000
```

Node v26.8.1 单次诊断：

| 数据形状 | JSON 字节 | 消息数 | 同步捕获 ms | 捕获前堆字节 | 捕获后 GC 保留堆字节 | 新增保留堆字节 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 大文本 | 630,624,136 | 9,600 | 10.04 | 637,877,208 | 644,758,768 | 6,881,560 |
| 多容器／短消息 | 33,400,136 | 200,000 | 222.49 | 85,499,736 | 228,362,776 | 142,863,040 |

两组都在捕获后修改原数据的文本、嵌套数组、变量、设置和集合，再异步导出，SHA-256 与修改前一致。每条源消息独立 JSON.parse，避免共享同一个源对象虚减内存。堆值是进程采样值，非精确分配统计，且没有 Android/WebView 证明。

结论：大文本样本表现好不能推导至对象密集样本。该结果不足以批准整库容器复制替代原定的一致性方案；仍需处理写入协调或版本化数据源。诊断仅针对普通 JSON 数据，不替代导出的循环、特殊对象及失败语义检查。

另修正 `cloneJsonData()` 的字符串路径：字符串不可变，直接返回；其他值仍走原复制逻辑。回复版本的 content 不再经 structuredClone/JSON 往返制造完整文本副本。测试验证文本替换不会修改旧快照，而嵌套元数据仍双向隔离。核心测试 70 项通过，build:check、CRLF 差异检查通过。

## 7. IndexedDB 元数据索引与升级边界（2026-10-23）

`readMeta()`、saveAll 的提交前 revision 检查和 clear 的 revision 检查改用 `storage-meta-v1` 复合索引的 key cursor。正常记录只读取五项元数据，不再取回完整 main 值；索引随 main 的 put/delete 在同一事务内更新，不依赖容易失效的旁路缓存。

数据库 `OpenTavernSnapshotDB` 从版本 1 升到 2，在 snapshots 上创建索引；main 数据格式及备份 JSON 格式不变。缺少完整索引字段的旧记录仍回退读取 main，以保留旧的 null／部分 metadata 语义；此兼容路径仍有整库读取开销。阻塞导致 open 已被拒绝时，后来的 upgrade 回调会中止事务，迟到成功连接会关闭，不能在报错后继续暗中升级。

验证：

- `node tests/storage-metadata-index-browser.test.mjs`：通过。真实 Chromium IndexedDB 从版本 1 升级并保留 64 MiB 数据；禁止 main.get 后验证正常 readMeta、并发 CAS、clear 均通过。验证外部直接 put 的索引更新、其他 primary key 不干扰 main、事务 abort 报错且不提交、旧／部分 metadata 回退、删除后 null，以及阻塞后重试。
- `node tests/storage-concurrency-browser.test.mjs`：通过，真实页面跨标签保存、恢复、旧数据升级和清空的并发保护保持有效。
- `node tests/full-backup-restore-browser.test.mjs`：通过，页面完整备份恢复的既有行为回归通过。
- 核心测试 70 项通过；`build:check` 和差异检查通过；index.html 无裸 LF。

兼容边界：版本 2 升级后，明确以版本 1 打开的旧页面／旧 APK 会收到 VersionError，不能继续写这个数据库。测试验证此行为，但没有验证旧 APK 覆盖安装及错误提示；上线前需做新 APK 升级保留数据验收，回退应采用支持版本 2 的修复版本。不得承诺直接降级 APK 能继续读取同一数据库。

此改动只消除正常元数据校验的整库读取，不是记录化持久化、懒加载或导出一致性屏障的完成证明。尚未执行 Android WebView 或 Safari 对本次索引迁移的设备验收。

## 8. 写任务与读取窗口协调第一批（2026-10-23）

- `node tests/backup-read-coordinator.test.mjs`：通过。包括授予前就阻止新写入、嵌套 import → persist、取消等待不取消原写任务、活跃读取取消必须等 finally 释放、延迟队列错误恢复及重复释放。
- `node tests/backup-write-coordination-browser.test.mjs`：真实页面通过。读取窗口期间 staged apply／预设提交不开始；释放后真实保存成功；失败导入先完整 undo 再授予读取；导入任务内部的持久化不会与等待读取互锁；读取期间新导入不会提前规划。
- `npm run test:core`：71 项通过，0 跳过、0 失败。
- 存储并发、完整备份恢复、多预设浏览器回归通过；build:check 与 CRLF 感知的差异检查通过。
- 专项浏览器测试初次因测试服务器根路径末尾斜杠导致页面返回 404，已修正并重跑通过；这不是产品失败。

以上仅覆盖已接入协调器的四个入口。直接修改 state 的其他路径尚未全部协调，测试通过不证明可以把实时 state 交给流式导出。未运行本批 Android 构建或设备测试，未接入完整备份按钮。

## 9. 真实页面 RPC 协调（2026-10-23）

- `node tests/backup-write-coordination-browser.test.mjs` 通过；沿用第 8 节保存／导入场景，新增真实 RPC transport、能力判断、MVU 初始化／替换／patch 和斜杠变量执行场景。
- 获取读取窗口后，六个合法请求排队，错误 token 请求被忽略；队列释放前没有 MVU 初始化、变量写入或成功响应。释放后 gold 从 10 经 replace 100、patch 80，counter 经 set 1、add 2 得到 3。排队期间撤销授权与停止运行时的请求均失败且没有写入。
- 初次测试的普通消息不具备 MVU 标记，因而不会初始化 conv.mvu；已修正为带 initvar 的测试消息并重跑通过。没有修改产品的 MVU 初始化条件。
- `npm run test:core`：71 项通过；build:check 和 CRLF 差异检查通过。没有新增 Android 构建或设备验证；不将入口级回归作为完整导出一致性证明。

追加 RPC 期限验证：真实页面持有读取窗口，超过 5 秒后收到明确失败，未准入请求从队列移除；释放窗口后目标变量仍不存在。测试先刷新原有防抖保存，避免把正确排队的保存误计为 RPC 未移除。协调器单元测试另验证取消正在排空批次中的后续请求，以及已经准入的写入不会被信号误终止。核心仍为 71 项通过。

## 10. 聊天回复生成与读取窗口（2026-10-23）

- `tests/backup-chat-generation.test.mjs`：有效 turn 结束后才授予读取；同步回调返回前仍保护收尾；过期结束、异步第二阶段预留、重复结束和事件异常均覆盖。
- `tests/chat-error-retry-browser.test.mjs`：全部通过。读取期间发送不消费输入、不新增消息、不发请求；等待中的读取跨越主回复与第二阶段，直至最终回复完成；读取期间确认重试会排队，恢复后仍发送原请求内容。
- 同一浏览器脚本原有失败／重试／历史／群聊／续写／第二阶段／停止／超时／WebLLM 场景通过。日志中的 `ERR_INCOMPLETE_CHUNKED_ENCODING` 来自故意中断的网络错误样本，pageerror 列表为空。
- `npm run test:core`：72 项通过，0 跳过、0 失败；build:check、CRLF 差异检查通过。没有本批 Android 构建、设备验收或完整大备份往返结果。

## 11. 消息编辑、历史操作与全局 Mvu（2026-10-23）

- `tests/message-edit-browser.test.mjs` 全部通过。新增读取期间只保存被阻止但 textarea 内容仍在，释放后可保存；读取开始于重新生成确认框等待期间时，确认后再次阻止修改并恢复按钮。
- 读取期间直接调用回复切换、开场白切换、删除、收藏及全局 Mvu 替换不改变消息；未启动网络生成。既有完整编辑场景和九种语言／视口组合通过。
- 核心测试 72 项通过；build:check 和 CRLF 格式检查通过。新增测试首次出现局部常量与原有测试重名，修正作用域后重跑通过；没有因此修改产品行为。

## 12. 摘要与图片生成（2026-10-23）

- `tests/summary-coverage-m1.test.mjs`：新增真实摘要任务函数的协调场景，结果应用与回调完成后才授予读取；取消后迟到结果不写入；回调抛错也释放；自动摘要在读取结束后再规划。
- `tests/backup-image-generation.test.mjs`：执行页面 Comfy 任务函数，使用模拟网络／图片下载；读取等待图片写入消息和 UI 收尾，失败后释放，读取期间不开始设置归一化。
- `tests/summary-xss-browser.test.mjs`：真实 Chromium 页面摘要编辑与安全渲染回归通过。
- 核心 73 项通过；build:check 和 CRLF 差异检查通过。本批无真实 Comfy 服务、Android 构建或设备验收证据。

## 13. 代写异步生命周期（2026-10-23）

- `tests/backup-impersonation.test.mjs` 执行页面代写函数，模拟本地引擎初始化和流回调：读取等待初始化、token 和最终应用；三类失败后 activeWrites 归零；读取期间输入不被消费。
- `tests/impersonate-button-browser.test.mjs`：真实页面代写入口、请求和图片发送回归通过。
- 核心 74 项通过；build:check、CRLF 差异检查通过。模拟引擎测试不等于实际 WebGPU 模型或 Android 验收。

## 14. 文件导入与解码（2026-10-23）

- 扩展 `tests/backup-write-coordination-browser.test.mjs`：读取期间背景图尚未应用，释放后实际 PNG 解码为 JPEG；清除等待释放；已有工作流 text() 与持久化完成后才授予读取；封面文件 change 回调排队，释放后真实解码且删除临时 input。
- 同一页面用真实 FileReader 读取世界书与预设 JSON，确认两条回调排队时库数量不变，释放后两者均成功导入。
- 核心 74 项通过；完整恢复、多预设浏览器回归通过；build:check 和 CRLF 差异检查通过。本批未构建或验证 Android APK。

## 15. 世界书编辑与列表渲染（2026-10-23）

- 新增 `tests/backup-ui-coordination.test.mjs`：事件包装保持 this、参数和同步返回，异步回调完成前阻止读取，读取期间阻止事件，重复渲染合并为最新参数的一次执行。
- `tests/global-world-book-binding-browser.test.mjs`：桌面和手机均通过；读取期间正文输入不写入，显示顺序规范化延迟；删除确认尚未结束时读取保持 waiting，取消后正常授予。原有绑定、持久化、提示词预览与模拟生成请求场景通过。
- 首轮发现委托 change 事件在不匹配的 textarea 上重复提示；修正目标过滤顺序后重跑通过。世界书关闭单元测试使用真实协调器补齐环境，原有并发关闭／二次保存断言保持。
- 核心 75 项通过；build:check 和 CRLF 差异检查通过。尚无 Android 设备或完整导出往返验收。

## 16. 角色与对话编辑（2026-10-23）

- `character-editor-create`、`blank-conversation-create`、`world-book-entry-card-deletion` 增加读取协调断言：角色草稿保留并延迟保存，新建被阻止，移除等待；失败删除先恢复角色与世界书、完成第二笔回滚保存，再授予读取。
- `blank-conversation-create-browser` 四种视口通过；`card-library-browser` 通过；`authors-note-dialog-browser` 的 18 种原生／降级场景通过。
- 核心 75 项通过；build:check、CRLF 差异检查通过。只验证本地网页及模拟持久化失败，未新增 Android 设备证据。

## 17. 渲染延迟与消息规范化（2026-10-23）

- `backup-write-coordination-browser`：读取期间重复刷新消息、全页和输入控件只产生三个待处理入口，消息没有提前补写回复版本；释放后完成规范化。
- `library-initial-render` 使用真实协调器，验证同一渲染函数合并执行以及资源库／聊天视图原有差异。
- 核心 75 项通过；build:check、CRLF 检查通过。最初一项隔离测试未注入新增依赖，补齐后通过；本批无 APK 或设备验收。

## 18. 预设与正则写任务（2026-10-23）

- `regex-manager` 新增读取隔离、保存等待和异常释放验证；原有列表移动、导入授权与预设备份合并保持通过。
- `multi-preset-library-browser` 增加读取期间切换，释放前活动 ID 和草稿均不变，释放后完成保存；完整脚本通过。`regex-manager-browser` 完整通过。
- 核心 75 项、build:check、CRLF 差异检查通过。无本批 APK／设备证据。

## 19. 设置与身份保护（2026-10-23）

- `user-persona-presets` 使用真实协调器验证输入草稿保留、切换／新增不写入，释放后正常应用。`backup-write-coordination-browser` 验证真实设置表单读取期间不关闭、不改存档，释放后保存输入。
- `settings-interaction-browser`、`full-backup-restore-browser` 完整通过，覆盖放弃设置保存等待、清空确认词及恢复后的旧表单保护。核心 75 项、build:check、CRLF 检查通过。
- 一个旧静态断言要求打开设置的首句必须设置版本戳，现调整为先检查读取状态后设置版本戳；旧表单覆盖防护断言仍保留。无新增设备证据。

## 20. 启动与本地模型回调（2026-10-23）

- 新增 `backup-model-initialization`：使用真实页面函数与模拟引擎，读取期间失败／取消不改设置，释放后回退；取消后迟到失败不弹窗。
- `backup-ui-coordination` 验证排队回调保留 this、参数及返回值。`onboarding-wizard-browser` 与 `backup-write-coordination-browser` 完整通过。
- 核心 76 项、build:check、CRLF 检查通过；模型测试未下载模型，不能视作 WebGPU 或 Android 设备验证。

## 21. 收藏渲染与异步入口补齐（2026-10-23）

- 页面协调专项新增收藏清理验证：读取期间重复刷新徽标／列表不修改收藏 ID，释放后清理。核心 76 项、build:check、CRLF 检查通过。
- 本批未运行真实 Comfy／TTS 服务，也未提供 Android 导出往返验收。

## 22. 导出只读视图（2026-10-23）

- `full-backup-view` 验证 16 组密钥策略与旧设置导出等价、未知预设格式保留、占位对话过滤、共享引用、不修改源数据及完整流式 JSON 等价。
- 核心 77 项通过。首次测试模拟 append 确认未提供协议要求的 `success: true`，补齐模拟后通过；生产协议未改动。视图仍未与产品按钮连接，无新增 Android 验收。

## 23. 独占准备（2026-10-23）

- `backup-read-coordinator` 覆盖成功、异常、取消三种准备终态；已有写任务未结束时不启动准备，准备取消后也必须等其退出才执行排队写入。
- `backup-ui-coordination` 验证 preparing 状态阻止修改并延迟渲染，准备成功到实际释放之间不提前刷新。核心 77 项、构建与 CRLF 检查通过。

## 24. 来源与 revision（2026-10-23）

- 新增 `backup-source-lease`：保存等待、期望版本不符、传输中跨页面重建 generation、读取／准备／建视图异常、取消后迟到保存、租约释放后校验失败。
- 真实 `createNativeBackupTask` 与来源模块联合模拟桥接，确认跨页提交后不发布且取消一次临时会话。核心 78 项、构建一致性、CRLF 检查通过；这些是模块证据，尚非页面或设备接入验收。

## 25. 嵌套文本复制资源与回归（2026-10-23）

- `backup-json-container-clone` 覆盖嵌套大文本、源／副本隔离、共享引用、循环、日期／访问器回退以及不安全键；`backup-normalization-memory` 验证实际回复快照不再调用 native 克隆普通元数据。
- 核心 79 项通过；完整 `message-edit-browser` 与 `chat-error-retry-browser` 通过。后者的故意中断日志为预期网络错误样本。build:check、CRLF 检查通过。
- Node 诊断：64 Mi 字符文本在两个字段出现，容器复制额外堆四舍五入 0 MiB，native structuredClone 为 128 MiB；耗时分别小于 1 ms 和 33 ms。未据此声称 APK 资源达标。

## 26. 页面分批准备（2026-10-23）

- 新增 `backup-preparation-browser`：正常和缺失／重复消息 ID 两组数据，异步准备输出与原同步导出准备路径相同；覆盖群聊、swipe、失效收藏、历史版本、第二阶段和旧摘要。
- 12,000 条消息的真实 Chromium 页面测试确认宏任务计时器在准备期间执行、写入在读取结束前不运行、正常和取消路径均清理临时索引。
- 核心 79 项、`full-backup-restore-browser`、`message-edit-browser`（含九种语言／视口布局）通过；构建与 CRLF 检查通过。未新增 Android 设备或完整大备份验收。

## 27. 已打包页面来源（2026-10-23）

- `backup-preparation-browser` 新增真实 `acquireFullBackupSource` 与 IndexedDB 验证：初始来源有效且共享对话引用，无通知的新 revision 使发布验证抛出 `EXPORT_SOURCE_CHANGED`，释放后 idle。
- 原生 pending 记录正常写入／删除通过；拒绝 localStorage 写入时抛出 `EXPORT_PENDING_STATE_FAILED`，不伪造持久成功。
- 核心 79 项、生成区 build:check、CRLF 检查通过。尚未切按钮、未新增 APK 或设备验收。

## 28. 完整备份按钮集成（2026-10-23）

- 新增 `streaming-backup-button-browser`，使用真实按钮和页面来源、模拟原生桥接：新路径不调用 Blob builder；旧协议和能力查询失败各调用一次旧路径。三语言与窄屏／桌面布局通过。
- 校验传输内容、偏移与总字节一致，默认密钥被过滤，显式确认后才导出密钥，拒绝确认不开始会话；读期间输入草稿保留且源不变，排队写在释放后应用，原生 finish 开始时读取保护已释放。
- 覆盖能力查询挂起取消、等待已有写任务取消、首块传输取消、追加失败、保存期取消／最终成功、finish 丢失回复／pending 保留；只有确认的最终保存才更新备份时间。
- 核心 79 项和 `backup-write-coordination-browser` 通过，build:check、CRLF 检查通过。原生桥接为模拟，本节不替代 APK 设备验收。

## 29. 真实 APK 小样本完整往返（2026-10-23）

- 源码批次：`6823be2`；APK：独立 `com.hajimides.opentavern.backuptest`，1.2.7 / 178，debug，未覆盖日常包。`Pixel_7_Android_15` 使用 `-read-only -no-snapshot` 启动，不保存 AVD 数据修改。
- APK SHA-256：`0865aa1779320c8408fb0353e0dbf5f5368c04d2db7fd4d330aa9289bee25dd5`。Gradle assembleDebug 成功，testDebugUnitTest 52 项无失败。测试 APK 未发布。
- 实际页面能力为 protocol 4 / stream 1 / 245760 字节块。原始完整备份按钮输出 106,424 字节，文件 SHA-256：`9bc76c6720cb4ccc13da3a19003ac46c56bb10532a31d6653d51ae94ba2ede22`。原生确认保存后页面记录 last-backup。
- 独立包清空后从 Android 系统文件选择器选回同一文件，接受设置恢复和预设合并；页面报告 3 个对话、1 个角色、1 个世界书已保存。9 条正文及 4 个活动回复版本逐字段 SHA-256 与合成源一致；设置用户名、角色名、世界书正文一致。强制结束并重新启动，等待对话列表完成加载后再核对一致。
- 驱动通过 IndexedDB 创建合成输入，其后使用未修改的 APK 页面和桥接。文件选择必须经系统 UI 取得 URI 授权；直接 CDP 路径出现 Permission/NotReadable 异常，未当作产品恢复缺陷。预设合并确认是中间步骤，最终摘要及落盘哈希才算完成。
- 证据：`/tmp/ot-apk-small-{seed,export,restore,verify}.json`、`/tmp/ot-apk-small-verify-before-restart.json`、`/tmp/ot-apk-small-verify-restart.log`、`/tmp/ot-stream-apk-build.log`。这些为本机临时证据，仓库保留驱动与核对摘要。
- 尚未完成本轮 >512 MiB 往返及物理设备验证，不能据此宣称超过旧上限已正式支持。

## 30. 576 MiB 真实 APK 导出、空库恢复、重启（2026-10-23）

- APK 同第 29 节（产品代码 `6823be2`），测试驱动基于 `74a7ce0` 并增加心跳间隔和浏览器粗略堆采样；Android 15、WebView `124.0.6367.219`，AVD 启动内存 4096 MiB。开始时共享数据卷约剩余 7.5 GiB。
- 样本为 3 个对话、193 条正文、96 个活动回复版本、1 张角色卡、1 个世界书以及设置／默认预设；两个主要对话各有 48 个约 3 MiB 中文回复及其活动版本。正文含 emoji、引号、反斜线与换行。导出字段遵循正常准备与过滤，不向桥接直接注入数据。
- 最终文件 `opentavern_all_2026-10-22_025547.json`：604,046,448 字节，SHA-256 `38b02cb085f5c94afd0d61aedb23c4e627e02a93b0e451ba79b207b5595bcfad`。Android 与拉取到本机后的校验一致。文件日期来自模拟器时钟／页面格式，不作为真实执行日期依据。
- 真实完整备份按钮最终显示 Downloads 已保存，last-backup 只在完成后出现。每 2 秒采样：22.07 秒时传输 530.39 MiB，24.08 秒进入原生保存，26.08 秒确认完成；复制阶段只得到采样区间，不能当精确复制耗时。100 ms 心跳共 260 次，最大间隔 122.7 ms，95 分位 105.1 ms。
- 独立包清空后，经系统选择器读取同一文件，设置覆盖和预设合并后 16.12 秒看到最终已保存摘要（包含 2 秒轮询和确认耗时）。落盘快照中的 193 条消息和 96 个回复版本全部逐字段哈希一致；角色、世界书正文和设置核对一致。
- `am force-stop` 后重新启动，真实列表完成加载，再从 IndexedDB 读取并核对同一组哈希通过。恢复保留本地新建的空占位对话，因而落盘有 4 个对话，其中 3 个是备份对话，符合合并语义。
- 浏览器 `performance.memory` 为粗粒度／缓存值，不能解释为精确 JS 堆峰值；导出后 WebView 单次 PSS 约 315.66 MiB 也不是峰值。重复测量与按进程采样待后续补充。
- 自动权限审核有一次超时，命令未执行；按工具允许重试一次后哈希与重启核对实际完成。
- 本机证据：`/tmp/ot-apk-large-{seed,export,restore,verify}.json`、`/tmp/ot-apk-large-verify-before-restart.json`、`/tmp/ot-apk-large-verify-restart.log`、`/tmp/ot-apk-large-backup.json`。大文件不入 Git。
- 结论限于本数据形状和模拟器。未完成全部规模／合并／升级／低内存矩阵或物理设备验证；当前尚不能将整个 P4 标记完成。

## 31. 合并恢复、覆盖安装与协议 v3 升级（2026-10-23）

- 使用第 30 节的原文件，测试库预先存在同 ID 的两个对话、一个角色、一个世界书和一条独有对话，并改变本机正文／角色名／世界书内容／设置。恢复选择保留本机设置。最终只新增 `apk-large-1`，合并顺序为 `apk-large-1, apk-control, apk-large-0, apk-local-only`；99 条正文及 48 个助手版本 SHA-256 正确，本机冲突值和独有消息保留。
- `adb install -r` 覆盖安装当前隔离 debug APK，再加载和核对该合并结果通过。证据：`/tmp/ot-apk-large-{seed-merge,merge,verify-merge}.json` 和 `/tmp/ot-apk-large-verify-merge-reinstall.json`。
- 旧版对照：本地 main `c210addaf8400206d350992fcafabfb624ce6762` 通过 `git archive` 提取到 `/tmp/ot-stream-upgrade.HlcJ2O`，只将 applicationId 改为 `.backuptest`，使用相同本地依赖／JDK 21 构建 debug。没有变动工作分支源码、版本或签名配置。旧 APK SHA-256：`339c917686c0816221bde75ceeeebca3032afdd182dcfb03ffb5300f510cca41`；构建、同步日志为 `/tmp/ot-stream-upgrade-{sync,build}.log`。
- 旧 APK 实际能力 protocol 3，数据库 schema 1。合成源显式保存用户版本和助手回复版本，避免把运行时尚未持久化的惰性字段当作升级输入。保留应用数据 `install -r` 新 APK 后，实际 schema 为 2；小样本 9 条正文、5 个用户版本、4 个助手版本，以及大样本 193 条正文、97 个用户版本、96 个助手版本哈希／顺序／角色／世界书／设置全部通过，密钥为空。
- 证据：`/tmp/ot-apk-{small,large}-seed-legacy.json`、`/tmp/ot-apk-{small,large}-verify-upgraded.json` 和对应日志。本轮没有验证旧 APK 降级读 schema 2；既有 VersionError 边界仍然存在。

## 32. 同设备重复导出与小样本对照（2026-10-23）

- Android 15 / WebView 124 / 4096 MiB 模拟器，与第 30 节相同 APK。先完成一次测量预热，再在同一运行页面连续导出 3 次；每次在开始和完成后用 CDP 显式 GC。采样间隔约 2 秒；进度 MutationObserver 记录页面反馈、首次非零字节、进入原生保存和完成时间，长任务 PerformanceObserver 与 100 ms 心跳同时记录。

| 测量项 | 第 1 次 | 第 2 次 | 第 3 次 |
| --- | ---: | ---: | ---: |
| 总完成时间 | 23.979 s | 24.737 s | 25.050 s |
| 首次页面反馈 | 3.5 ms | 2.8 ms | 2.0 ms |
| 首次非零进度显示 | 220.8 ms | 228.8 ms | 222.4 ms |
| 进入保存至确认完成 | 493.0 ms | 830.3 ms | 833.4 ms |
| JS 堆：开始 / 采样峰值 / 完成 GC 后 | 201.26 / 208.63 / 201.27 MiB | 201.84 / 209.26 / 201.84 MiB | 202.41 / 209.64 / 202.40 MiB |
| WebView PSS 采样峰值 | 324.34 MiB | 324.64 MiB | 323.34 MiB |
| 原生进程 PSS 采样峰值 | 99.97 MiB | 102.02 MiB | 100.28 MiB |
| 100 ms 心跳最大间隔 | 111.1 ms | 111.5 ms | 108.0 ms |
| 观测到的 >50 ms longtask | 0 | 0 | 0 |

- 总完成时间中位数 24.737 s，范围 23.979–25.050 s；读取传输仍是主要部分。保存阶段含原生复制／校验与状态确认，并非纯文件复制计时。首次非零显示受 200 ms UI 节流影响，不等同于首次实际原生写入时间。
- 堆值来自 `Runtime.getHeapUsage`，PSS 根据 activity processes 中归属 `.backuptest` 的主进程／WebView PID 采集。这里报告采样峰值，不能替代连续峰值；测量之间约 0.6 MiB 基线变化可能包含调试连接与测试对象开销，本证据不证明任意次数完全无增长。
- 小样本约 104 KiB，相同已持久化历史在旧 APK 三次完成时间 149.5 / 129.3 / 130.1 ms；升级后的新 APK 为 137.1 / 128.3 / 128.0 ms。中位数分别 130.1 / 128.3 ms，未观察到明显回退；没有据此声称普遍加速比例。
- 本机原始数据：`/tmp/ot-apk-large-export-measured-{1,2,3,4}.json`（1 为预热，2–4 对应表格）、`/tmp/ot-apk-small-export-legacy-baseline-{1,2,3}.json` 和 `/tmp/ot-apk-small-export-new-{1,2,3}.json`。
- 低内存、≥1 GiB、物理设备及更多故障矩阵仍待测。条件性目标直写／压缩尚未启用，当前数据不足以证明其必要性。

## 33. ≥1 GiB 正式恢复边界（2026-10-23，失败）

- 新增 `scripts/make-android-backup-fixture.mjs`：独立逐消息生成 small／large／huge，保留正文和用户／助手版本，不构建整份字符串；`wx` 防止覆盖已有证据。
- huge：1,208,088,293 字节，SHA-256 `8e0d8730e45e62aa5005be109cc1e8d410562fbb2357f44a4332a2cba9c8f5ee`；本机 `jq --stream empty` 通过。生成元数据在 `/tmp/ot-apk-huge-input-metadata.json`，文件 `/tmp/ot-apk-huge-input.json`。
- 驱动扩展 huge 与系统选择器搜索：按实时 XML 获取搜索框和结果，解决文件不在可见列表的问题；仍使用真实 URI 授权与正式导入入口。
- `.backuptest` 空库恢复，4 GiB Android 15 / WebView 124，原 APK SHA-256 `0865aa1779320c8408fb0353e0dbf5f5368c04d2db7fd4d330aa9289bee25dd5`。采样 12.041 秒出现设置覆盖确认，接受后崩溃。03:26:15.908 PID 17227 的 V8 OOM，最后 GC 979.8 MiB，03:26:17.282 renderer crash code 5。不能报告恢复、保存或重启成功。
- `/tmp/ot-apk-huge-restore.{json,log}`、`/tmp/ot-apk-huge-restore-native.log` 保留原始报告。之前直接整库 seed 的失败记录为 `/tmp/ot-apk-huge-seed*`，两次失败不可混为一次。
- P5 已触发；下一批实现须保留该失败样本并用同样正式入口重新验收。

## 34. P5-A 事务基础专项（2026-10-23）

`node tests/record-generation-store-browser.test.mjs` 在本机 Chromium 真实 IndexedDB 通过。使用两个独立数据库连接验证同 revision 发布只允许一个成功；模拟 quota、提交事务 abort 和源生成器异常均保留旧 head，重试原子发布不重复提交。连续 410 个 240 KiB 块（100,761,600 字节）逐块生成、保存、读回，并重建页面后再次校验块内容。

额外检查：未封存及失败 generation 不能发布；封存后不能修改；重复 key 不泄漏引用；共享 payload 不读取正文且回收旧 generation 后继续有效；活动／有读租约 generation 不可回收；renderer 退出模拟（关闭页面）后持久租约仍阻止删除；回收第 70 块时注入异常，重连后按 7 个键一批继续删除；损坏文件的缺失块明确拒绝。这里的 quota 是事务故障注入，并非真实磁盘耗尽设备验收。

`npm run build:check` 与 CRLF 差异检查通过。基础模块未打包入页面，无产品入口切换；本批不重复声称已跑 APK、新版迁移或全部核心测试。

## 35. P5-B 增量解析、按需读取与 1.125 GiB 独立落盘（2026-10-23）

- `node tests/json-record-reader.test.mjs`：JSON.parse 差分、500 次确定性语法扰动、1／2／3／7 等字节窗口、转义／数字／尾随字符／重复键、无效 UTF-8 替换与 BOM、深度／标量／输入块预算、取消关闭源、sink 必须完整消费、背压及复用输入 buffer 均通过。差分基准是 UTF-8 编码再解码的文件文本，不能直接用含孤立 UTF-16 代理的源 JS 字符串替代文件语义。
- `node tests/json-record-tree-browser.test.mjs`：真实 IndexedDB 保存容器关系、独立消息版本和大标量；重复 conversations 按最后值读取；危险键不污染原型；无效尾部／取消后无 staging 残留。两份各 12,288,002 字节的正文／版本，读取小设置仅访问 5 个数据块，没有读取大正文；整树默认重建预算明确拒绝，单字段块读取完整。
- `node scripts/measure-json-record-parser.mjs /tmp/ot-apk-huge-input.json`：原 1,208,088,293 字节、SHA-256 `8e0d8730e45e62aa5005be109cc1e8d410562fbb2357f44a4332a2cba9c8f5ee`。4,658 个标量／1,558 个容器，最大标量输出块 245,760 字节，4.206 秒。50 ms 采样 Node JS 堆峰值 24,821,368 字节、RSS 144,539,648 字节；报告 `/tmp/ot-json-record-parser-huge.json`。此工具只解析计数，不保存。
- `node scripts/measure-json-record-tree.mjs /tmp/ot-apk-huge-input.json`：隔离桌面 Chromium `151.0.7922.34`，通过 HTTP 流逐记录写入专用临时 IndexedDB，未访问应用库。12,432 记录／1,208,521,160 记录字节；封存前活动 head 为 null，之后发布并关闭页面。新页面按需读取全部 385 条正文与 385 个用户／助手版本，逐字段 SHA-256 与独立生成基准相等，顺序和 userName 相等。落盘 37.823 秒，验证 6.863 秒。
- CDP 2 秒采样：写入期 JS 堆峰值 8.75 MiB、backing storage 272.67 MiB；验证期 32.65／40.01 MiB。结束后 9.31／6.34 MiB。不是连续精确峰值，未测 renderer／浏览器总 PSS，不能用 JS 堆代表总内存。报告 `/tmp/ot-json-record-tree-huge.json`。
- `npm run test:core`：80 passed，0 skipped，0 failed。`npm run build:check` 和 CRLF 差异检查通过。

这是新独立存储基础上的完整文件落盘与重建页面读回，并非原 APK 正式恢复、应用强制重启、合并、迁移或断电证明。页面仍使用旧 main 快照。祖先键的内存、遗留读租约回收、应用净化／归一化及实体投影仍须处理，保留设计文档中的边界。

## 36. 私有 staging 读者（2026-10-23）

`node tests/record-generation-store-browser.test.mjs` 通过新增场景：仅封存后的创建句柄能打开私有读者，普通读者不能发现输入，当前活动 head 不变；有私有读租约时 discard 返回 RECORD_BUSY；目标 staging 共享引用后，释放／删除原输入仍能读到同一正文。原 CAS、96 MiB 分块、重建页面、异常及回收用例同时通过。只验证独立存储接口，未接入 APK。

## 37. 多来源树投影（2026-10-23）

`node tests/json-record-projection-browser.test.mjs` 通过。两个输入的根节点刻意同号；监测层禁止读取所有输入标量的 chunks，仍可投影到不同目标节点，说明复制不重读正文。投影发布后删除两个私有输入，再读回目标确认值、嵌套字段、重复键和顺序正确；危险键／派生字段在复制和新建路径均过滤。未复制的外来引用拒绝，失败写入器不能继续，异步数组尚在写入时 finish 拒绝，等待完成后封存成功。原 `record-generation-store-browser` 和 `json-record-tree-browser` 专项同时通过。

一次新专项启动的自动审批超时；依照工具返回仅重试一次后成功，无遗留审批阻塞。

## 38. 记录恢复策略（2026-10-23）

`node tests/record-backup-merge-browser.test.mjs` 通过：本地同 ID 对话、角色、世界书不被覆盖；新增对话顺序置前，旧字典 conversationOrder／缺 ID 回填正确；重复和无效项分别计数，生成的安全 ID 写回目标；现代显式角色库不走旧卡回收，旧格式从已准备对话恢复角色；设置默认保留，本地活动对话、密钥和预设保持原值；仅设置备份可识别，其他导出类型拒绝，已取消规划拒绝。

测试禁止读取新增对话的 3 MiB 正文 payload，仍能规划和封存合并；读回新增正文及其用户版本一致。缺归一化／正则比较／设置解析策略接口明确失败；设置解析器抛错不改变 head；另一任务发布后，旧计划再次创建 staging 和旧已封存合并发布都返回 STORAGE_CONFLICT。原始输入仍为私有 staging，无需临时变成活动数据。

边界：prepareConversation 是刻意标注的测试替身，正则比较与设置解析是脚本策略；没有执行正式页面的 normalizeConversation、设置／预设确认或真实 APK 恢复。不得将本专项当作这些尚未完成接口的验收。

核心 80 项通过，build:check 与 CRLF 差异检查通过。树 key 预算为固定边封装预留空间，避免允许的键仅因内部 reference 开销超出默认边预算。

## 39. 消息历史差分与按记录实现（2026-10-23）

- `node tests/record-value.test.mjs`：分段 JSON 字符串解码与语义比较；原始／转义 Unicode、孤立代理、各种窗口、truthy、懒数组字符串转换、快照元数据隔离、非法输入和窗口预算通过。大字符串比较及数组转换未将源字段完整 materialize。
- `node tests/record-message-history.test.mjs`：113 个固定／确定性生成样本，以 `tests/helpers/legacy-message-history.mjs` 提取当前 index.html 的真实版本、关联、恢复和收藏函数作基准。用户版本筛选／活动选择、助手旧版本／快照、第二阶段前后锚点、重复 ID、swipe、非法时间、pending 插入、收藏与生成 ID 次序一致；对象不可 String 转换的异常也保持。
- `node tests/record-message-history-browser.test.mjs`：真实 IndexedDB 两组多 MiB 正文／版本，归一化期间禁止源大标量及生成字符串完整 native。比较相同版本、创建回复快照／用户关联、pending 恢复及大数组内容转换后，完整 JSON 输出哈希与旧函数基准相等，生成 ID 次数相等。验证阶段为了计算有限样本的整份哈希才显式重建，不代表生产启动允许整库读取。
- `node tests/record-history-large-pending.test.mjs`：140,000 条 pending 消息恢复顺序、尾部位置及清理标记通过，心跳实际运行；避免 splice.apply／spread 参数上限，归一化让出事件循环。
- 最新 `npm run test:core`：83 passed，0 skipped，0 failed；日志 `/tmp/ot-p5-history-core-final.log`。build:check、CRLF 差异检查、扩展测量脚本语法检查通过。
- 上述浏览器专项在之后的 pending 拼接／显式让出及 malformed linked string 流式快照小修之前通过；这些小修之后执行了差分与完整核心回归，未再执行浏览器，不扩张验收范围。

待执行：`node scripts/measure-json-record-tree.mjs /tmp/ot-apk-huge-input.json --normalize-history > /tmp/ot-json-record-history-huge.json`。该模式保持原输入私有，按记录归一化完整文件、共享正文保存，再重建页面核对 385 条正文及 385 个版本。启动自动审批返回用量限制／review failure，明确未执行，并非测试失败或安全判定；不得绕过。文件当前 SHA-256 已重新核对为 `8e0d8730e45e62aa5005be109cc1e8d410562fbb2357f44a4332a2cba9c8f5ee`。

仍未完成：群聊／对话头部、摘要归一化与正式 prepareConversation 组合；正则／设置策略；旧库迁移、页面接线、低内存／物理真机及 APK 原失败样本验收。本节不证明这些内容。

## 40. 会话头部与群聊记录适配（2026-10-23）

- `tests/record-conversation-header.test.mjs`：215 组差分，基准从当前 `index.html` 提取头部及实际角色／群聊辅助函数。覆盖旧角色数组、去重／序号间隙、静音／退化群聊、旧发言者、待恢复消息、世界书覆盖和 ID 次序。
- 卡片正文／头像及消息正文使用禁止读取的记录引用：归一化及 writer 投影通过，保证未隐藏加载这些大字段。此为核心引用守卫，不等同真实 IndexedDB／设备测试。
- 取消前／让出期间取消均通过；错误名称和不可转换控制字段与旧实现一致拒绝。
- `record-message-history.test.mjs` 的 113 组差分与 `record-history-large-pending.test.mjs` 的 140000 条 pending 恢复通过，事件循环心跳 36 次。
- `npm run test:core`：84 passed，0 skipped，0 failed；日志 `/tmp/ot-p5-header-core.log`。`npm run build:check`、`git -c core.whitespace=cr-at-eol diff --check` 通过。
- 本批未执行浏览器／APK；上一批 1.125 GiB 历史测试因自动审批用量限制未启动，仍不得计作成功。页面仍未接入记录化恢复。

## 41. 记录化摘要与完整会话组合专项（2026-10-23）

- `tests/record-summary.test.mjs`：164 组差分，直接调用真实 prompt-phase2 摘要恢复及页面 ID／stale 函数；结果、ID 顺序、coverage recovered 标记全部一致。
- 流式指纹与现有 summaryMessageRevision 一致，覆盖 Unicode 跨窗口代理对、孤立代理、数组文本、附件和缺省值；约 3 MiB 正文与附件在禁止 native 重建时通过。
- 核心 85 passed／0 skipped／0 failed（`/tmp/ot-p5-summary-core.log`）；build:check 与 CRLF diff 检查通过。
- `tests/record-message-history-browser.test.mjs` 已扩为头部＋历史＋摘要三组真实 Chromium IndexedDB 专项，本轮审批获准且执行通过。记录化阶段禁止所有 >64 KiB 标量及合成字符串 native；输出发布、输入清理后，完整结果 SHA-256、ID 次数及恢复标记与旧路径一致。
- 浏览器专项是隔离库合成样本，不是 APK 正式入口，也不是 1.125 GiB 原失败文件；这些验收仍未完成。上一轮审批拒绝没有被绕过，本轮新专项经正常审批执行。

## 42. 私有会话准备及 1.125 GiB 全会话测试（2026-10-23）

- 组合真实 IndexedDB 专项通过 prepareConversation：净化在摘要指纹前、三步真实归一化、私有准备不 publish、输出共享引用在关闭准备器和删除输入后存活。
- 故障注入通过：取消抛 AbortError；两种损坏会话明确返回 false；写盘错误不降格成跳过；首次清理失败保留资源，close 再试成功。重复 close 无副作用，关闭后拒绝继续准备。
- 原样本 `/tmp/ot-apk-huge-input.json`，1,208,088,293 字节；`--normalize-conversations` 经正常审批实际执行成功，包含头部、历史和摘要步骤，比此前未运行的 history-only 模式覆盖更完整。
- 报告 `/tmp/ot-json-record-conversations-huge.json`，Chromium 151.0.7922.34；解析 40.371 s、准备＋结果写入／发布 69.108 s，新页面验证 11.588 s。385 条正文和 385 个版本的 SHA-256、顺序与用户名均与独立生成基准一致，生成 ID 0。
- 解析／归一化／新页验证的 2 s 采样 JS 堆最高分别 8.33／18.09／34.89 MiB；对应 backing storage 250.74／51.03／61.14 MiB。不可写成连续峰值或进程总内存，更不可代替 APK 的 WebView PSS。
- 核心 85 passed／0 skipped／0 failed（`/tmp/ot-p5-prepare-core.log`）、build:check、diff 检查通过。
- 这是桌面隔离库的原失败文件验证，正式页面尚未接新库；没有新版 APK 成功恢复证据。临时报告与大文件不入 Git，可用脚本复现。

## 43. 设置与正则真实策略（2026-10-23）

- `tests/record-backup-settings.test.mjs`：320 组设置、80 组正则合并差分，基准为现有页面真实函数。密钥／保存开关、预设独立导入、backupIncludeApiKeys、正则开关／提示、世界书绑定均一致。
- 约 3 MiB 脚本禁止 native 时去重正确；两个相同长度、相同 FNV 桶但内容不同的脚本均保留，验证哈希不是去重判据；取消抛 AbortError。
- `tests/record-backup-settings-browser.test.mjs`：真实 IDB 中组合三项实际策略，含大消息、摘要和大脚本。两种授权选择的最终设置 SHA-256 与旧路径一致；准备不改变活动 head，投影后关闭准备器、发布并删除来源后仍可读取；会话顺序／活动对话／摘要状态正确。
- 核心 86 passed／0 skipped／0 failed（`/tmp/ot-p5-settings-core.log`），build:check 和 diff 检查通过。随后追加的哈希碰撞用例单独专项再次通过。
- 未修改正式页面、schema、版本或 APK；仍为独立存储集成证据。

## 44. 同库迁移适配器验证（2026-10-24）

- `tests/snapshot-record-migration-browser.test.mjs` 真实浏览器专项通过：schema 1 原始 main 与 schema 2 包装 main 升到同库 schema 3，原 main 逐字 JSON 对照不变；新记录正文、设置、旧 commit 元数据及净化结果正确。
- 已有活动 head 时拦截 snapshots.get(main) 并禁止读取，第二次迁移仍返回 current；显式以旧版本打开报 VersionError。阻塞升级失败后释放旧连接，数据库仍为 schema 2，未执行已拒绝的升级。
- 故障注入 QuotaExceeded、ready 后取消均未发布，拥有的失败 staging 清理后数量为 0，可正常重试。两连接准备后同时发布只有一方成功，另一方 STORAGE_CONFLICT。
- 实际关闭停在 ready 的页面，新页面确认 head 仍为空并重新迁移成功；没有宣称清理了失去句柄的旧 staging。
- 约 24 MiB 正文＋24 MiB 回复版本迁移后重开连接，各自内容哈希一致；默认 8 MiB materialize 预算拒绝整个快照重建。该专项是桌面隔离库，不是 576 MiB 旧 APK 迁移验收。
- `record-generation-store-browser.test.mjs` 完整回归通过（输出总记录样本 100761600 字节）；核心 86 passed／0 skipped／0 failed，日志 `/tmp/ot-p5-migration-core.log`；build:check、CRLF diff 检查通过。
- 正式页面、生产数据库、APK 和版本号未修改。主库第一次 structured clone、旧 main 密钥清理、无主 staging 回收和应用层接入仍待后续。

## 45. 按需快照读取专项（2026-10-24）

- `tests/record-snapshot-reader-browser.test.mjs` 真实 IDB：多会话、多条约 3 MiB 正文和历史版本；读取目录、页尾两条消息与版本元数据时，守卫禁止 >64 KiB 标量读取，实际大正文读取 0 次。
- 显式请求一个版本内容后大字段读取恰好 1 次，内容一致；会话部分投影不含伪空 messages，present 明确标记已读取字段。
- 多字段共享预算越界、页大小上限、超范围空页、伪造／其他快照句柄、关闭后访问均按预期处理。
- 切换活动 head 后旧读者仍读旧设置；旧 generation 因租约无法回收。流未结束时不能 close，结束后可释放并回收。未加载正文直接共享投影，回收源 generation 后仍可读取。
- `json-record-tree-browser.test.mjs` 原专项通过；`snapshot-record-migration-browser.test.mjs` 加入数组 main 拒绝并重跑通过，原 48 MiB 迁移和中断／并发／故障用例仍通过。
- 核心 86 passed／0 skipped／0 failed，日志 `/tmp/ot-p5-reader-core.log`；build:check 和 CRLF diff 检查通过。本批没有 UI／APK 接入验收。

## 46. 显式快照修改验证（2026-10-24）

- `tests/record-snapshot-patch-browser.test.mjs`：真实 IDB 中顺序执行字段修改、复制当前回复为历史快照、消息插入、插入后的索引修改、字段删除、设置新增和顺序调整，完整结果与独立原生操作基准一致。
- 保存期间禁止读取 >64 KiB 标量，大正文读取为 0；原用户版本、助手版本、其他会话和未编辑字段保持完整。复制历史不受后续正文编辑影响，回收源 generation 后仍正确。
- 调用后立即修改传入嵌套对象和操作列表，最终结果仍为调用时捕获的值；访问器值拒绝且 getter 未执行。
- 错误路径／数组范围／根结构、取消、写入中取消、QuotaExceeded 均拒绝且活动 head 不变；注入后检查 generations 仅有原 published 项，无本次失败 staging 残留。
- 旧快照创建新写入报 STORAGE_CONFLICT；同一基准准备两份结果，只有一份可发布，另一份冲突后可清理。
- 核心 86 passed／0 skipped／0 failed（`/tmp/ot-p5-patch-core.log`），build:check 和 diff 检查通过。写入中取消／清理用例追加后专项再次通过。
- 未测 APK 或大存档日常保存性能。当前未变索引复制与数组引用展开仍需优化，不能把“大正文未解码”扩大解释为全部 IO 仅覆盖变化字段。

## 47. generation 继承与自动压实验证（2026-10-24）

- `record-generation-inheritance-browser.test.mjs`：覆盖本代覆盖／祖先回退、封存私有读取、旧读者稳定、父代依赖保护、排序去重的 keys、跨祖先 copyRecord、取消清理、失效／异库读者拒绝、16 层上限、压实及逆依赖回收；新页面重开结果一致，18 个保留 payload 引用均为 1。
- `record-snapshot-inheritance-browser.test.mjs`：500 条消息，连续 16 次设置修改最多写 9 条记录／读取 19 条记录，消息数组索引读取 0，大字段读取 0。每代旧快照仍见旧设置，删除字段不复活。
- 第 17 次保存自动完整投影，未读取大正文；源租约释放前回收被拒，逆序清理后只剩压实代、payload 引用均为 1，被删字段的旧节点已不存在。新页面验证 500 条消息、末尾正文和 counter=17。
- 无净化标记的原始树不得继承，第一次 patch 完整投影去掉 constructor／mvuSnapshot，之后可继承。异基准引用拒绝。staging 创建刚完成即取消时，阶段和基准依赖均被清理。
- 底层原事务专项（约 96 MiB）、显式保存、快照读取、树投影、schema 1／2 到 3 迁移及 48 MiB 迁移字段回归通过。核心 86 passed／0 skipped／0 failed、build:check 和 CRLF diff 检查通过。
- 本批统计是桌面 Chromium 记录读写次数，不是 APK 耗时／峰值内存验收。修改数组仍需全成员展开与边重写；当前正式 APK 路径未变。

## 48. 大数组局部保存与范围读取验证（2026-10-24）

- `record-array-draft.test.mjs`：固定种子的 500 次顺序编辑，与原生数组逐次对照；复制后的草稿不受后续编辑影响；一亿项源范围的追加／大范围删除不调用加载器，越界明确拒绝。
- `record-snapshot-array-browser.test.mjs`：1000 条消息包含大正文，组合中部编辑、复制全部当前消息、跨段替换、移动后的字段修改、空数组增删，实际写 61 条记录／读原数组 2 条边／读大正文 0 次，整体与独立原生操作结果一致。
- 后续 15 次追加每次最多写 22 条记录，未额外读取原数组边；第 17 次保存自动压实，全部旧 generation 回收后逻辑结果仍一致。新页面验证当前 1014 条消息、历史副本 1001 条、位移后的大正文和原副本正文一致。缓存加入后的该次压实写入 6417 ms，不含此前保存与之后回收，不作为设备性能保证。
- 树投影专项追加范围重排、无效源范围／外来引用拒绝、失败写者封禁、损坏循环拒绝。冷／热缓存物化的预算统计相同，少 1 字节仍报 RECORD_READ_BUDGET。
- 原树、树投影、快照分页、显式 patch、16 层继承／取消／回收专项回归通过。核心 87 passed／0 skipped／0 failed，build:check 和 CRLF diff 检查通过。
- 本批没有 UI、Android 构建或真机验收。完整压实与目录元数据工作仍存在，未宣称任意操作恒定耗时或原 1.125 GiB APK 问题已经解决。

## 49. 记录快照流式导出验证（2026-10-24）

- `record-backup-source.test.mjs`：16 组主／摘要／TTS 密钥开关与预设只读状态组合，直接对照现有 full-backup-view 和从页面提取的占位／世界书绑定函数；会话重复顺序、未列出会话、Unicode／孤立代理项、危险／派生字段、长空白标题均按现有 v4 规则输出。
- 生命周期检查包括未完整序列化不能 validate、活跃流不能释放、流 return 后释放、关闭后拒绝、准备失败清理、取消及单字段预算。
- `record-backup-source-browser.test.mjs`：真实 IDB 的 preset／正文／历史版本共导出 29,400,637 字节，流式 SHA-256 与旧生成器一致；准备阶段大字段读取 0，导出阶段恰好 3 次大字段读取。运行时守卫禁止 >64 Ki 字符的整字符串 stringify／parse。
- 协商块长 65,537 字节；暂停 append 确认时读取计数不增加。首块之后另一写者成功发布完整投影，导出仍来自原 head；原 head 清理被租约拒绝，原生 finish 前租约已释放。旧代回收后新页用户名为 after、两条消息及正文哈希一致。
- 额外注入传输中取消和第二个大数据块读取失败：两者已有传输前缀，但不执行 remember／finish／save，取消原生会话并清理全部本次 read pin。
- native task 单元增加直接字节源背压、确认及超块拒绝；原协议、取消和不确定保存用例仍通过。核心 88 passed／0 skipped／0 failed，build:check 和 CRLF diff 检查通过。调度让出与故障项补充后重跑本模块单元及浏览器专项通过。
- 这是桌面 Chromium＋原生协议模拟接收器证据，不是 APK 导出验收；正式页面尚未选择记录来源，原失败 APK 样本仍待新全链接入后复测。

## 50. 显式修改会话与保存队列验证（2026-10-24）

- `record-edit-session-browser.test.mjs` 真实 IndexedDB：调用后修改原输入不改变已捕获内容；暂停首批写入后追加操作，两个 flush 分别确认各自所需版本，共两次发布，无丢失或合并掉尚未确认的修改。
- 旧页面 token、其他会话 token 拒绝；已有读者在新发布后仍见旧消息数。写盘配额失败时保留操作，重试仅插入一次。
- 创建 staging 后由另一连接先发布，当前 CAS 冲突并清理失败 staging，待保存操作保留；未显式丢弃时 reload／close 拒绝。reload 的释放失败不丢弃修改，租约可重试清理。
- 取消 flush／导出等待不终止已接受的保存。发布后注入 reader.close 失败，flush 仍确认已提交版本，下一次 flush 不再次写入；cleanup 状态单独暴露并能重试。
- acquireBackup 先保存待修改用户名，导出包含 4 条消息和原正文，排除冲突时显式丢弃的修改。保存过程禁止 >64 KiB 记录读取；全专项大字段读取 1 次，仅发生于最终导出。
- 检查本次所有读者已释放、generation 无失败 staging；重开存储连接及编辑会话后，确认已保存用户名存在、主动丢弃字段不存在。
- 上轮启动该专项时自动审批因用量限制失败，未执行；本轮经正常审批重试，首次及清理边界补充后均通过。patch 浏览器回归、核心 88 passed／0 skipped／0 failed、build:check 与 CRLF diff 检查通过。
- 未接正式 UI／自动保存计时，未执行 Android 验收。尚未 flush 的内存操作不具备崩溃后持久恢复保证。

## 51. 拥有者生命周期与异常退出清理验证（2026-10-24）

- `record-store-owner-browser.test.mjs` 使用同源真实 Chromium 多页面和 IndexedDB／Web Locks。将存活拥有者的 createdAt 改为 1 后，清理仍跳过；封存私有内容可读。
- 实际关闭拥有者页面后，两页并发恢复共删除 2 条死读租约、标记 2 个遗留 generation；其中包含只写完首块的未完成输入和带基准依赖的封存 staging。只剩活动 published 代，依赖计数归零、活动正文及另一页面的读租约保留，零引用 payload／chunks 已删除。
- close 幂等并立即拒绝新事务、迁移与发布。关闭前接受的操作未结束时仍无法取得拥有者锁，结束后才释放。暂停在外部输入上的生成器继续后报 RECORD_CLOSED，没有迟到数据块；随后可以恢复其 staging。
- 独立存活拥有者的读租约保护私有 staging，显式移除该读者后才能回收。没有 ownerId 的旧 staging 与读租约保持不动。
- 在删除 entries 时注入 QuotaExceededError，deleting 标记保留；下一次恢复继续清理且不重复计为新标记。重复恢复幂等，已取消恢复拒绝执行。
- 无 Web Locks 时 ownerId 为 null，恢复返回 supported:false，不删除数据；打开存储失败后锁正确释放。新页面重开活动 head 和 Unicode 正文均一致。
- 底层 generation、继承、schema 3 迁移、显式队列浏览器回归通过；核心 88 passed／0 skipped／0 failed，build:check 与 CRLF diff 检查通过。
- 本批未接正式页面，也没有 APK／设备验收；不自动回收 published 历史、旧 main 或无归属记录，不保证恢复未提交的内存队列。

## 52. 旧 main 与历史代保留边界验证（2026-10-24）

- `record-retention-browser.test.mjs`：从 schema 2 main 迁移，生成独立首代、两层继承及完整投影版本。持有旧叶代读者时只回收无依赖的初始代，另有 1 个读者保护和 2 个基准依赖保护；私有 ready staging 不受 published 清理影响。
- 显式删除合成 apiKey 并设置 saveApiKey:false 后，仍保留当前正文与 responseVersions。释放旧读者、清理全部过时代后，chunks 中无该合成 key；这验证实际数据表记录移除，不宣称底层存储介质安全擦除。
- retireLegacySnapshot 复读 1,522,546 字节记录。真实删除当前 root 的一个持久数据块后报 RECORD_CORRUPT 并保留 main，恢复块后可继续。另覆盖读取异常、开始前／读取中取消、删除 main 时 QuotaExceededError，旧 main 不变且无额外遗留读租约。
- 复读开始后并发发布新 generation，最终 CAS 拒绝删除 main；再次明确选择新 head 后成功。只删除 main，snapshots/other 保留。重复调用返回 removed:false、verifiedRecords:0、verifiedBytes:0，避免对已清理库重复扫描。
- 守卫禁止维护 get(main)、getAll 整表和 >64 Ki 字符的 stringify；新页面重开后 current／legacyRetained:false、活动 commitId、正文和回复版本保持一致。
- 独立并发维护测试覆盖活动代祖先保护、遍历期间并发发布导致 STORAGE_CONFLICT，以及删除 generation 时注入故障后从 deleting 标记继续并释放基准。
- 拥有者生命周期、schema 3 迁移、底层继承浏览器回归及核心 88 项、build:check、CRLF diff 检查通过。
- 未接正式应用维护调度、密钥开关事件、空间提示或 Android 验收。复读检查记录可读性／长度和根结构，不是全字段语义对照或静默位损坏校验；verifiedBytes 不是磁盘回收量。

## 53. 页面内记录应用启动验证（2026-10-24）

- `record-application-browser.test.mjs` 提取实际 index.html 的 ot-record-application 脚本运行；加载脚本时 IndexedDB.open 次数为 0。打开 API 必须显式指定数据库，尚未更改生产启动调用。
- 未确认空来源时不调用默认快照工厂；非空默认目录拒绝；开始前取消不打开数据库。初始化容器在验证后被外部修改，已捕获快照不变。写 chunks 时 QuotaExceeded 后重试成功；两连接同时初始化只有一个发布，另一个报 STORAGE_CONFLICT。
- 使用 120 会话、正文及回复版本、大预设、角色封面和世界书内容的旧库。首次迁移后重开禁止 get(main)，首屏返回 50 个目录句柄，翻页保持顺序；指定消息元数据读取不解码正文。五个大 payload 的读取守卫计数为 0。
- 首屏 settings 默认只读八个必要字段，不读取预设／图片等内容。超预算的额外设置请求明确失败并释放租约；额外注入 reader 删除失败后，pendingLeaseReleases 可见，retryCleanup 成功后释放，不阻塞后续生命周期。
- 脏设置保存后旧视图保持旧值，旧 revision token 修改拒绝，新视图与新页重开看到新值。存在租约／未保存修改时 close 拒绝，成功 close 幂等且之后拒绝读取。
- 启动维护故障作为 maintenanceError 暴露，已发布数据仍正常读取。显式正文验证后 maintain({ retireLegacy:true }) 复读 8,086,896 字节并清除旧 main；新页 120 会话、修改后的 lang 与 legacyRetained:false 一致。
- `record-application-bundle.test.mjs` 对照原生 ESM 的词法作用域、导入别名、异步生成器、类及 script 结束标签转义；循环／不支持声明／外部相对导入拒绝。核心 89 项通过。
- 编辑队列、拥有者浏览器回归通过；现有完整页面空会话创建在 360／390／430／1280 宽度通过；build:check 与 CRLF diff 检查通过。正式记录化启动、所有业务事件和 APK 验收仍未完成。

## 54. 有界会话显示窗口与目录渲染验证（2026-10-24）

- `record-conversation-view-browser.test.mjs` 执行实际页面打包模块。87 条消息含 system、临时隐藏消息、两种版本、大 cot、附件与角色封面。初始窗口结果与按原数组过滤后取尾部的独立结果一致，行保留原 index。
- maxScan:3／limit:2 连续向前读取，含仅有 system 的扫描段，游标均推进；maxMetadataBytes:80 时保留未消费索引给下一页。两种遍历最终均无漏项／重复；正文总预算 128 字节，未读字段在 deferred 中明确列出，data 中不存在该字段。
- 目录、消息元数据、用户／助手版本目录以及超预算完整读拒绝期间，大正文／版本／附件 payload 读取为 0。仅显式 previewBody／readBody 后发生 16 次大数据块读取，用户和助手历史版本正文均与原值一致。
- 600,261 字节左右的长标题只读 2 块；256 UTF-16 单元预览遇到 emoji 边界回退为 255 个 a，并显示省略号。测试页面最初缺少 UTF-8 Content-Type，导致省略号乱码的测试失败；明确 charset 后通过，正式 index.html 原有编码声明不变。
- 共享目录渲染函数在 DOM 中生成活动项与按钮；恶意标题和 ID 不生成 img／onclick 节点。原 storage-security 的位置型源码断言随函数抽取改为真实渲染转义断言，覆盖选择／重命名／导出／删除四类属性。
- 不同 view 的消息／版本行拒绝混用，释放期间及释放后拒绝读取。新保存插入消息后旧／新 view 原始总数为 87／88，旧 token 保存拒绝。
- 快照专项新增空串、恰好边界、零长度预览、有效／孤立代理项、引号／换行／反斜杠、取消、类型错误及预览期间租约保护。新增 record-value 依赖同步到相关独立浏览器测试服务。
- 核心 89 项、快照读取、应用启动、显式 patch 浏览器回归通过；完整页面空对话创建在 360／390／430／1280 宽度通过，build:check 和 CRLF diff 检查通过。正式记录化消息渲染／业务操作与 APK 验收尚未完成。

## 55. 记录消息编辑与截断恢复验证（2026-10-24）

- `record-message-edit-browser.test.mjs` 执行实际 index.html 打包 API，以从正式页面提取的用户／回复版本函数为差分参考，固定时间与 ID，比较完整会话（显式剔除仅运行期缓存）。8 种场景覆盖新用户版本、复用旧版本、主回复／二阶段编辑、后续轮确认截断、末轮重新生成、无旧回复及 trim 后无变化。
- 对照包括用户与回复关联、父版本中的子历史、summaryRevision、摘要状态、未知业务字段以及 pending.messages／responseVersions。旧读者在新保存后仍读取编辑前完整会话；无变化不增加逻辑 revision 或提交 head。
- 未确认截断报告 4 条非 system 后续消息；取消、空正文、越界、助手重新生成及历史缺失均拒绝入队。异步规划期间本地入队另一设置修改，旧规划以 RECORD_STALE_VIEW 失败，原正文不被覆盖。
- 注入元数据读取中取消、readers 删除故障及 chunks 配额故障。失败释放发生在入队前，保留待清理租约；retryCleanup 成功后无泄漏。已经入队的编辑保存失败仍保留队列，只重试 flush 后新版本仅一份。
- 大字段用 120,000 次 `large unchanged 😀` 构造，原主回复、历史版本、附件和二阶段 cot 均为大字段。重新生成规划与 flush 期间通过 IDB 拦截禁止读取这些 payload，读取计数为 0。新页面重开后 3 条保留消息、2 条待恢复消息、附件／活动版本／cot 长度及用户新内容均正确；这不代表已执行正式恢复按钮或网络生成。
- textEquals 专项覆盖字面量／同快照句柄、空串、前缀不等、多块末尾不等、Unicode／转义／孤立代理项、非字符串、预取消及比较期间关闭拒绝。修复非字符串快速返回未先检查请求取消的缺口。
- 核心 89 项、快照、应用启动及正式页面编辑回归通过，构建一致性与 CRLF diff 检查通过。新的规划器要求历史／摘要预先规范化，不承担每次全库摘要指纹复核；正式记录化 UI、MVU／生成事件接线和 APK 验收仍待完成。

## 56. 记录回复版本切换验证（2026-10-24）

- 新增 `record-response-switch-browser.test.mjs`，执行实际单文件打包 API，对照从正式页面提取的 switchResponseVersion、restoreResponseUserVersion、历史同步及摘要函数。参考端模拟切换后打开历史面板时的版本同步，时间和 ID 固定；不模拟网络请求或 MVU。
- 12 种完整会话差分：关联用户与两个子回复恢复、旧回复无关联、同用户版本、缺失 userMessageId 回退、缺失用户版本由 userContent 补回、缺少可恢复 userContent、单独二阶段切换、子回复位于父回复之前、主转二阶段、二阶段转主且存在旧子回复、旧字符串／对象子历史归一化、无用户会话。保留未知业务字段，丢弃的仅为原规则排除的快照字段和运行期缓存。
- 旧字符串历史在恢复时补建版本；对象历史按原规则处理 created、数值关联 ID、非字符串 userContent，以及嵌套快照中无效的 responseVersions／activeResponseVersion。异常数组消息快照明确 RECORD_NORMALIZATION_REQUIRED，入队数和活跃租约仍为零。
- 相同版本无变化；越界、非助手目标、预取消和旧 token 拒绝。异步规划期间并发设置修改使旧切换失败，原回复未覆盖。切到旧版本再切回，新旧用户输入、主回复、二阶段回复和两项版本均保留，未产生重复版本。
- 独立库的大字段专项含当前正文、所选正文、原附件、所选子正文；规划与 flush 期间通过 IDB 拦截禁止读取这些大 payload，读取计数为 0。新页重开 7 条消息及当前／旧版本、附件、子回复／首个子版本的内容长度一致。旧字符串版本识别和历史 userContent 类型检查允许有界前缀读取，不能据这个固定样本声称所有历史标量均零读取。
- 核心 89 项、消息编辑与会话窗口专项回归、build:check 和 CRLF diff 检查通过。测试未执行正式记录化历史面板、MVU、生成失败恢复或 APK 大样本；这些仍是接入及验收任务。

## 57. 共享消息显示模板（2026-10-24）

- 正式页面四条消息渲染路径改用 renderConversationMessageRow；保留原始数组位置、消息 ID、角色布局、名字／头像、推理块、正文、按钮和 token 元数据。生成完成追加仍使用原 fullContent／fullCot 参数；宏／正则 depth 由原窗口转发。
- 首次页面回归捕获已编辑标签的旧 html 变量引用，修复后用户／助手编辑、版本往返、世界书计时、事件、生成守卫、持久化、上下文、重新生成、快捷键及三语言九种布局通过。生成失败／部分回复／二阶段重试专项通过。
- 实际打包的共享模板 DOM 测试验证 index=80、恶意 ID 属性转义、bubble/actions 层级及非法位置拒绝。核心 89 项、构建一致性及 CRLF diff 检查通过；不据此声称正式页面已使用记录存储。

## 58. 记录消息控制器与真实 DOM 交互（2026-10-24）

- `record-conversation-controller-browser.test.mjs` 通过实际页面打包的控制器／DOM 消费者操作真实 IDB。3 条页面、4 条保留上限、4 条原始扫描、64 字节页正文／128 字节窗口正文预算下，原索引依次显示 `[7,8,9]`、`[4,5,7,8]`、`[0,1,2,4]`，回到最新恢复尾页，system 不显示。
- 大正文显示明确未加载提示。1 KiB 编辑预算拒绝打开大助手正文，未生成空编辑草稿；用户同条消息含大 cot，content-only 完整编辑仍成功且不读取 cot。字段选择 API 只接受 content／cot，拒绝 attachments 等越界选择。
- DOM 点击只保存、Ctrl+Enter、取消、历史正文查看与切换直接调用控制器。实际配额故障后草稿只读保留、数据库未完成时效果调用为零；Retry save 后只新增一个用户版本且效果只执行一次。快捷键效果为 regenerate，普通保存为 false。
- 效果处理模拟已执行但确认失败，普通 retrySave 报 RECORD_EFFECTS_PENDING，未再次调用处理器；显式 Retry follow-up action 使用相同 receipt ID，测试宿主去重后事件不重复。刷新读取故障处于 refresh 阶段，重试只读取，不重复编辑或效果。此处未执行真实 MVU／网络生成，宿主幂等实现仍待接入。
- 拒绝后续轮截断后草稿与 10 条消息保留；确认回调期间守卫变为禁止时再次拒绝。外部本地设置修改后保存草稿以 RECORD_STALE_VIEW 失败，草稿保留，未自动覆盖／重放。历史切换后 9 条消息及关联用户输入正确，新页面独立复读一致。
- 运行期禁止读取原大正文、cot、附件 payload，整个上述流程读取为 0。异步导航的第一个实际读租约在等待门后被取消，第二个会话成为唯一活动视图；旧视图释放故障不回滚已安装的新视图，retryCleanup 后关闭无读者泄漏。
- 核心 89 项、记录窗口回归、构建一致性及 CRLF diff 检查通过。正式页面仍未切到记录启动；当前 DOM 测试不等价于真实富文本／宏、角色、生成或 APK 验收。

## 59. 角色显示与正则有界读取（2026-10-24，计划 73）

`node tests/record-display-reader-browser.test.mjs` 执行实际 index.html 的打包 API，以原页面 getMessageSenderName／getMessageSpeakerCharacter／getLatestCharacterPreviewImage／getEnabledRegexScripts 及预设、正则谓词函数作为差分参考。21 组单聊／群聊／移除成员、头像优先级、开关、placement／phase／edit／depth、活动／默认／旧／未知预设通过。公共卡片资源由宿主负责，本测试只验证 stored image 为空时明确返回 fallback 请求，没有声称静态资源 URL 已接入。

大字段夹具含大正文、角色描述、头像、非活动预设 prompt、禁用 replacement、不适用 pattern 和未知扩展字段。IDB chunks.get 守卫在显式头像读取前发现的大 payload 读取为 0；关闭头像时仍保留大头像在库中，确认不会读取。允许显式头像读取后读取 3 块，值与原文相同；预算不足预先拒绝。校验返回规则顺序 global→preset→character，未知字段没有被物化。

另验证 display／avatar／regex 取消、规则筛选中取消、总读取预算、扫描上限、必需谓词、跨 view 句柄拒绝、读取中 release 拒绝、已释放后读取拒绝、外部修改投影不改变内部开关。发布设置和头像修改后旧 view 保留原版本，新 view 采用新开关，全部视图释放后 activeLeases 为 0。

核心 89 项、record-conversation-view-browser 与 record-conversation-controller-browser 通过；build:check 与 CRLF 感知 diff 检查通过。首次 Chromium 在沙箱内因 MachPort 权限无法启动，改为授权的沙箱外本地测试后完成。结果属于桌面真实 IndexedDB 的读取层验证，未验证实际宏／MVU／前端组件渲染或 Android 大样本；正式应用仍走旧数据源。

## 60. 显式正则格式化及消息深度（2026-10-24，计划 74）

`tests/record-regex-formatting.test.mjs` 对同一正式格式化函数的旧入口与显式入口做 14 组对照，覆盖普通／命名捕获及前后缀替换、规则顺序、禁用、trim、资源替换、空匹配组件、提示词阶段、位置／深度／编辑过滤、无效 pattern、换行／状态占位符、content 与 MVU 控制块及 style 清理。显式路径将 state、getEnabledRegexScripts、旧宏／资源／组件入口、conv／character 读取改为抛错仍通过。缺字段、空环境、错误深度、非法规则、Promise 回调和回调异常都明确失败。

显示读取浏览器专项继续通过 21 组差分，且将 readRegex、displayContext 和 readRegexDepth 的结果直接交给实际页面 formatMessage。测试替换回调为可控函数，仅证明依赖传递及没有隐式整库回退，未验证完整 ST 宏、MVU、远程缓存或组件 RPC。

会话窗口专项验证原索引 80 的准确后续 user／assistant 数量，排除 system；读取目标加后续共 7 条 role，未加载大正文／版本／附件。扫描预算、字节预算、取消和跨 view 拒绝通过。之后插入首条消息并改变尾部 role，旧 view 的 depth 不变，新 view 采用新结果，证明没有使用窗口位置或新 head 的角色计数。

核心 90 项通过；正式 message-edit-browser 的保存、版本往返、事件、生成守卫、持久化及九种语言／视口布局通过。会话视图、显示读取、打包作用域检查、build:check、CRLF 感知 diff 检查通过。本批未进行 Android 大样本或正式记录模式启动验收。

## 61. 显示宏资料与实际 ST／MVU 执行（2026-10-24，计划 75）

`tests/record-display-macros-browser.test.mjs` 运行实际单 HTML 的记录 API 与宏函数。15 种资料场景 × 11 条模板同旧页面函数对照通过：普通与覆盖提示词、默认／禁用／空数组作者注释、扩展深度提示、无角色／无 MVU、群聊当前角色不同于署名、临时角色、历史回退、静音／二阶段跳过、全员静音回退。模板覆盖局部变量优先级、MVU、对象值、嵌套宏、只读变量操作、last-message 显示语义、固定 pick、种子 random、声明式条件与世界书回调。

显式路径将 state、getActiveConv、旧提示词／注释／MVU 数据获取、世界书查询和全局 prompt seed 访问设为抛错，依然输出相同。createExplicitDisplayPlaceholderReplacer 捕获变量副本、每次重置 pick 状态；由真实 formatMessage／applyRegexScripts 调用后得到预期角色、用户名、局部变量及 MVU 值。getwi 使用测试查询函数，本项只验证模板回调契约，不证明记录世界书查询已实现。

大字段守卫涵盖消息正文、附件、角色描述／头像、被设置覆盖的角色提示词、MVU initial 与 checkpoints，未请求 payload 读取为 0。预算、群成员／历史扫描上限、调用前及 entries 读取中取消、busy release、跨视图与未准备 MVU 拒绝通过。新提交改变提示词、局部变量及 MVU current 后，旧 view 保持原值，新 view 读取新值；全部读者释放后 activeLeases 为 0。初次中途取消钩子误用不存在的 nodes 表，修正为实际 entries 表后验证通过。

核心 90 项、现有显示读取 21 组差分、正式消息编辑及九种语言／视口布局通过；最后的替换器封装另复核 st-local-macros、phase4-mvu-adapter、record-regex-formatting 和宏浏览器专项。build:check、CRLF 感知 diff 检查通过。尚未验证正式记录窗口启用、MVU 生命周期、世界书记录查询或 Android 大样本，不能据此声称 P5 或原 OOM 已解决。

## 62. 世界书记录查询与流式指纹（2026-10-24，计划 76）

`record-world-info-lookup-browser.test.mjs` 对实际旧 collectMvuWorldBookEntries／lookupWorldInfoEntryContent 做 15 组 × 19 查询差分。覆盖局部／全局／会话／内嵌／raw 来源、muted 群成员、全体 exclusion、局部绕过筛选、键别名、Object.keys 顺序、非字符串内容、disable 原行为和精确／部分匹配。固定碰撞对 `entry-64735\nbody-ujwenj` 与 `entry-135926\nbody--7z76y2` 验证不能跳过非命中条目的去重指纹。实际 formatMessage→replacePlaceholders→getwi 已使用准备好的记录 lookup，通过与旧输出比较。

大正文含 emoji、孤立代理项和换行。将超过 64 Ki 字符的 JSON.parse 设为报错，仍可完成世界书指纹与小结果查询，证明没有整段解码该大正文；世界书 payload 在专项多次查询中累计读取 17 块，消息／附件／卡片描述大 payload 读取为 0。指纹预算不足在读取大 payload 前拒绝，命中大正文时结果预算拒绝；多个查询命中同一条只读取／计费一次正文。元数据／扫描预算、调用前及 payload 读取中取消、busy release、跨视图、空名字跳过扫描、未准备名字拒绝、旧新 head 固定值及所有租约释放通过。

快照专项补充流式 UTF-16 指纹对空串、转义、emoji、孤立代理项、数字及多块正文的验证；覆盖指纹预算与关闭保护。通过 writer.object 构造非排序数字键与重复键，确认 objectEntries 返回数字键排序和最后重复值，并验证数量／元数据预算、取消和跨快照拒绝。

核心 90 项、ST／MVU 宏专项、快照读者专项、build:check、CRLF 感知 diff 检查通过。首次快照回归命令误写不存在的测试文件名，改用实际 record-snapshot-reader-browser.test.mjs 后通过。本批验证了固定名字集合的准备和实际宏执行，尚未完成任意替换模板的自动依赖准备、正式 UI 接线或 Android 大样本。

## 63. 自动宏／世界书准备与输出预算（2026-10-24，计划 77）

`record-regex-preparation-browser.test.mjs` 在真实 IDB 和实际页面函数中运行 9 组新旧格式化差分，覆盖动态 getwi、编辑状态、prompt、用户位置、后续消息深度、未执行模板分支、无规则、仅无效 pattern 和插入世界书文本的 ST 标记。random 调用次数同旧路径，未匹配但有效规则仍按旧顺序展开；无效 pattern 不执行宏。重复 formatMessage 使用同一准备结果不重新调用 random。篡改显示行 editedAt 不改变快照内的真实编辑筛选。

未进入 getwi 分支时使用仅 1 字节指纹预算仍成功，实际请求名字为空且世界书扫描为 0；动态名字来自先前 ST 展开并正确匹配。世界书正文里的 char／random 不再作为 ST 执行，而其中的 getvar 按原 MVU 末尾替换处理。无规则／仅无效规则把 readMacroContext 设为抛错仍通过，确认不做无意义资料读取。

验证准备总字节预算、ST 重复变量展开、宏产生的简单占位符膨胀以及世界书返回大量 MVU 变量标记时均拒绝超限。String.replace 的 $$、$&、前缀、后缀和无捕获 $1 行为对照通过。异步资源回调、缺少必需接口、调用前／准备中取消均失败；在读宏后、读世界书前发布新 head，最终结果仍来自原 view。所有读者释放，无显示写入留在队列。

核心 90 项、宏资料 15×11、世界书 15×19、正式消息编辑与九种语言／视口布局通过；build:check、CRLF 感知 diff 检查通过。预算验证仅涵盖宏准备与指定变量替换阶段，未证明最终正则整体输出、HTML／iframe 或 Android 峰值内存有界；正式记录模式尚未启用。

## 64. 最终正则输出与步骤预算（2026-10-24，计划 78）

record-regex-formatting 增至 22 组旧路径差分，新增 u／v 零长度 emoji 匹配、命名及可选捕获、特殊美元文本、空 trim、sticky 和 lookbehind。专项验证重复命中整体膨胀、捕获与 match 多次展开、跨规则共用步骤、trim 次数、组件围栏、无规则大输入、状态占位符规范化增量、资源回调输出及非法预算；重复格式化不沿用上次计数。

核心 90 项通过；record-regex-preparation-browser 的 9 组实际准备链路、record-display-reader-browser 的 21 组旧路径差分通过。正式 message-edit-browser 的保存、版本往返、事件、生成守卫、持久化与九种语言／视口布局全部通过。build:check 和 CRLF 感知 diff 检查通过。上次进程句柄已失效且结果输出截断，因此本批重新运行这些测试，未将未知退出状态当作通过。

以上证明显式路径的输出与替换次数拒绝边界，不证明单次正则执行超时防护或 HTML／iframe 内存有界。本批没有 Android 大样本验收，正式记录模式仍未启用。

## 65. 消息标签组件脚本读取（2026-10-24，计划 79）

record-message-tag-scripts-browser 对 14 组角色来源做实际旧 getCharacterTavernHelperScriptRecords 与组件解析器差分，覆盖双来源、raw root／data、大小写 helper 优先、禁用 ID／正文去重、0／false ID 转换、中段不同但签名相同、非字符串正文、数组／无效记录及无角色。另验证群聊使用消息署名角色。

大正文包含 emoji、孤立代理项、转义和跨窗口文本。禁止大于 64 Ki 字符的 JSON.parse 后，仍可取得去重签名；一次正常读取累计扫描 6 个大 payload 块，未请求消息／描述／禁用 ID／重复 ID／未知字段大块读取为 0。正文只对最后启用唯一脚本物化，字段读取小于 4 KiB；启用唯一大正文超字段预算明确拒绝。读取预算、签名预算、扫描数量、非法选项、调用前与 payload 中途取消、busy release、跨 view、旧新 head 与关闭保护通过；全部租约释放。

快照专项新增 prefix 与首尾分离、1／2／80 单位、emoji／孤立代理项／多块边界验证。核心 90 项、世界书 15×19 及 community-sqk 30 张本地卡片兼容通过（夹具读取跳过 1 张图片）；build:check 与 CRLF 感知 diff 检查通过。首次新专项错误地使用非空 initial snapshot，被启动器正确拒绝；改为空库初始化再 install 夹具后通过。本批仍未验收最终组件渲染、正式页面记录模式或 Android 大样本。

## 66. 真实资源适配及准备链路（2026-10-24，计划 80）

record-display-resources 新增 52 组组件差分，使用实际旧 getMessageTagWidgetHtml／applyMessageTagWidgetHtml 为对照。覆盖中英文分隔符、空名字、属性／大小写标签、未知／自闭合标签、重复组件／占位符、控制字符、美元符号、跨 4096 单位的 emoji 和孤立代理项。缓存覆盖 jQuery／$、引号、前后文、命中／空值／未命中／非 HTTP URL。资料捕获后修改原对象不影响输出。

预算测试覆盖缓存条目／准备大小／围栏、非文本与 accessor 拒绝、widget 准备／输入／初始 HTML、控制字符 JSON 膨胀、美元前缀展开和空名字段数。首次输出上限夹具设为 30，但实际结果未超过该值，改为 25 后正确触发拒绝；这是边界夹具修正，不是扩大实现上限。

record-message-tag-scripts-browser 增加真实端到端准备链路：固定 view 读脚本，实际组件解析器提取 PLAYER_NAMES HTML，显式缓存提供包含 char 宏的远程 HTML，再交给实际 prepareRecordMessageRegexContext 与 formatMessage。预期名字 JSON 和角色宏结果一致；旧全局资源路径设为抛错，修改缓存与组件对象、释放 view 后复用 prepared context 仍正确。测试首次尝试重定义不可配置的全局 var，被浏览器拒绝；改为对缓存对象设置抛错 Proxy 后通过。

核心 91 项全部通过；上述浏览器专项同时保留 14 组来源差分、大正文流式签名 6 块、未请求大字段读取 0 与生命周期验证。build:check、CRLF 感知 diff 检查通过。本批没有远程网络请求、真实 iframe 交互或 Android 大样本验收；证据范围截至真实格式化文本输出。

## 67. HTML 渲染与显式帧边界（2026-10-24，计划 81）

record-message-html-browser 使用仓库实际 Marked／DOMPurify，与旧 renderAssistantContent 对照 13 组内容：Markdown／代码／表格、options XML、CSS 清洗／多选择器／空选择器／keyframes、完整 HTML、混合围栏、SVG、相邻 HTML、脚本组件及事件属性。全局旧规则／消息 ID／帧入口设为抛错，conv／msg／character 用抛错 getter，显式路径仍输出相同；CSS 绑定显式消息身份。

专项验证原始输入、Markdown 扩张、作用域 CSS 扩张／步骤、多段与合计输出上限；异步帧、异常帧、超限帧、非法身份和缺少环境明确失败。帧结果仍被 DOMPurify 清理，regex 改写保留 autorun 提示；重复渲染固定 context 不共享预算。无 DOMPurify／Marked 时原转义／高亮回退及超限拒绝通过。帧使用可控回调，只验证传参与净化，不证明真实 iframe／RPC 已迁移。

核心 91 项、community-engine-card、旧对白高亮、状态栏、正式 message-edit-browser 保存／版本／事件／守卫／持久化与九种语言／视口布局通过。CSS 逐段预算补强后再次运行新专项与状态栏回归。build:check 与 CRLF 感知 diff 检查通过。上次审批因额度失败而未执行的写测试／浏览器命令，本轮先核对文件不存在再写入，重新审批后成功运行；没有把拒绝当作测试通过。

本批没有 Android 大样本或真实 iframe 交互证据。HTML 阶段输出限制不涵盖第三方解析器内部峰值、DOM 节点数量、单次正则运行时间或帧注册失败清理，正式记录入口与业务接线仍未完成。

## 68. 记录运行时脚本选择（2026-10-24，计划 82）

frontend-script-summary 对 18 种正文 × 6 种分块宽度 × 4 种保留上限共 432 组，与 trim／TextEncoder／实际 isHostProtocolTavernHelperScript 对照。包含 1 单位分块、跨块代理对、孤立代理项、BOM／Unicode 空白、超长首尾与内部空白、宿主标记／远程导入和大小写差异；反复 finish／写入及非法预算拒绝。

record-frontend-scripts-browser 在真实 IndexedDB 中对 11 种来源 × 2 组 runtime 限制共 22 组，与 selectFrontendPinnedCardScripts 的 selected／skipped／totalBytes 精确比较。覆盖默认 ID 索引、数组／禁用／重复 ID、body 签名碰撞、非字符串正文、type 强制转换、宿主及标签脚本排除，以及 count／script-size／total-size 优先级。

大字段专项禁止大于 64 Ki 字符的 JSON.parse，仍完成约 1.1 MB 正文、超长首尾空白及远端标记的分析。一次正常查询累计读取 33 个大 payload 块，未请求消息／角色描述／禁用或重复脚本 type 与正文／folder 正文读取为 0。保留去空白后的 ok😀（6 UTF-8 字节），超限正文输出精确 bytes 和 script-size 原因，宿主与标签脚本不误列入 skipped。字段／扫描／数量预算、调用前与 payload 中途取消、busy release、跨 view、旧新 head 和关闭保护通过。

快照专项补充 scalarTextWindows 的数字／Unicode、预读预算、生成器挂起关闭拒绝、return 释放、恢复迭代时取消及跨快照拒绝。消息标签 14 组差分与资源链路回归通过。核心 92 项、构建同步与 CRLF 感知 diff 检查通过。新浏览器专项首次空库缺少 activeConvId:null，被初始化器拒绝，修正夹具后通过。没有真实帧运行／授权／RPC 或 Android 大样本证据，结论仅限脚本资料准备。

## 69. 帧资料与冻结旧实现对照（2026-10-24，计划 83）

record-frontend-frame-browser 使用 tests/fixtures/legacy-frontend-frame-placeholder.js 中冻结的 f581ca7 原函数作基准，避免新旧入口共用构建器造成自证。6 种身份／角色 × 3 种 L3 配置 × 2 种 autorun 共 36 组，逐字段比较新旧条目（随机 token 除外），并比较替换 token 后的 HTML。内容哈希、canonical 脚本清单、trustKey、远程 URL 合并、域名／origin 和错误配置结果一致。记录工厂不注册到旧 registry，误交旧 RPC 明确拒绝。

专项验证投影 id 篡改无效、释放 view 后工厂可复用、缓存／options 修改不影响捕获回调、manifest 精确边界与 Unicode／转义、source／重写结果上限、异步回调拒绝、取消／busy／跨 view／关闭与旧新 head。角色显示正则关闭、非当前 placement／depth 的规则仍参与资源 URL 收集。禁用规则正文、未选中的 alias、pattern、未知字段及消息／角色描述大 payload 读取为 0。

核心 92 项、运行时脚本 22 组差分、正式 message-edit-browser 及九种语言／视口布局通过；build:check 与 CRLF 感知 diff 检查通过。测试初次直接按 JSON 对象插入顺序比较条目，修正为排序字段值后对照；对不可配置的全局函数改用抛错函数替换，未绕过依赖守卫。

额外 Phase 3 冒烟失败：parentBlocked=false、closure=false，其余检查 true。使用 git show f581ca7:index.html 保存至临时路径，在同一 runner 下替换仅 HTTP 返回的主页面，修改前复现完全相同结果，未切换／覆盖工作区。源码表明 parent.document 已按既有设计重写为 iframe 内代理，下载闭包也已包含宿主 bootstrap 依赖；旧夹具仍直接期望 parent.document 抛错及 modules.length===1。下一步修正测试以验证真实父文档隔离和完整依赖闭包，而非将此失败标记通过。记录运行时挂载／RPC 与 APK 大样本仍未验收。

## 70. 修正 Phase 3 冒烟断言（2026-10-24，计划 84）

`node tests/run-browser-smoke.mjs --only phase3` 通过（1/1）。module、networkBlocked、parentBlocked、topBlocked、localProxy、opaqueOrigin、noNative、variablesDenied、closure 九项全部为 true。真实父／顶层文档访问与兼容文档代理分别验证；闭包逐项重算哈希与字节数并核对完整依赖关系。结果来源校验和固定必需检查列表避免遗漏检查被误判为通过。日志 `/tmp/ot-phase3-smoke-fixed.log`。

`npm run build:check` 与 CRLF 感知 diff 检查通过。本批仅修改冒烟夹具，保留验证 69 的原失败及基线证据；未改变生产隔离策略，未执行 Android 大样本验收。

## 71. 历史 MVU 单次重放（2026-10-24，计划 85）

record-mvu-snapshots-browser 使用实际页面 normalizeMvuData／applyMvuContent，与旧 calculateMvuSnapshotAt 做 20 个场景、81 个历史状态差分。覆盖 initvar、JSONPatch／失败操作、_.set、用户内容不执行、swipe 数字／字符串／非法索引、空／非数组 swipes、手动状态匹配／过期／无整数归属、system 手动覆盖、Unicode／孤立代理项及第 99／100／199／204 条跨检查点结果。current 刻意与历史结果不同，验证没有以当前值冒充历史值。

读量与总输出精确边界通过；扫描／字段／中间状态／总输出不足拒绝。实际解释器先产生超限状态、再由小手动状态覆盖的场景仍拒绝。空请求、非法参数、异步解释器、未准备 MVU、调用前／解释器中取消、busy release、跨 view、释放后读取、旧新 head 及请求对象／返回对象篡改验证通过。旧 state、MVU 初始化／持久化／事件设为抛错，记录重放仍正常。

大字段专项把用户正文、cot、附件、未选 swipe、被 swipe 替代的 content、过期手动变量、回复历史、角色描述和 mvu.current 设为大 payload；查询指定早期位置时大 payload 读取 0。要求读取后续巨大 assistant 正文且字段预算不足时，在 payload 读取前拒绝。结果不是截断后的假历史状态。

核心 92 项、帧准备 36 组冻结旧实现差分通过；build:check 与 CRLF 感知 diff 检查通过。日志 `/tmp/ot-record-mvu-final.log`、`/tmp/ot-record-mvu-core.log`、`/tmp/ot-record-mvu-frame-regression.log`。没有真实记录 iframe RPC 或 Android 大样本验收，正式入口仍未启用。

## 72. 记录前端聊天查询（2026-10-25，计划 86）

record-frontend-messages-browser 首轮对实际旧 getFrontendRpcMessages 做 15 类会话 × 29 种查询，共 435 次差分，全部通过。覆盖默认／数值／字符串／非整数／极值 limit、范围负数／非整数／空值／反向区间、before／after 优先与未命中、system 过滤、缺失／重复／数字／布尔／旧 messageId，以及显示正文与变量 swipe 不同。数字 ID 越界或非整数时，正确返回已准备 current；字符串数字同时匹配位置与 ID 时取最早位置。205 条历史验证末尾截取和过滤后的范围。

专项验证元数据／正文／完整 RPC JSON 精确边界、MVU 重放预算、非法参数、取消、busy release、跨 view、释放后读取、旧新 head、调用后修改查询／预算、行投影篡改与重复变量结果的对象隔离。旧全局 state、MVU 初始化和写入设为抛错，记录查询仍通过。未准备 MVU 明确失败；空范围无需 MVU 初始化；仅 current 回退时重放消息数为 0。

大字段守卫覆盖未选用户／system 正文、后续 assistant 正文、cot、附件、回复历史、角色描述及 mvu.current，指定早期范围时大 payload 读取为 0。选中巨大用户正文但预算不足时，在读取 payload 前失败。所需历史 assistant 变量更新仍属于业务必要读取，不宣称所有非返回消息正文都可以跳过。

原历史 MVU 20 场景／81 状态回归和核心 92 项通过，build:check 与 CRLF 感知 diff 检查通过。完整矩阵日志 `/tmp/ot-record-rpc-messages.log`，日常精简回归日志 `/tmp/ot-record-rpc-messages-final.log`，其余日志 `/tmp/ot-record-rpc-mvu.log`、`/tmp/ot-record-rpc-core.log`。真实 iframe RPC dispatcher、授权和 Android 大存档验收仍未接通，本批不证明正式运行时完成。

日常精简回归最终保留 99 次差分，全部通过，实测 16.34 秒，低于现有 browser runner 的 120 秒限制；没有扩大测试超时。

## 73. 帧身份与 RPC 变量（2026-10-25，计划 87）

record-frontend-variables-browser 对实际旧 getFrontendRpcVariableData 做 10 类会话 × 18 种引用，共 180 次差分。覆盖 legacy messageId-only、无／零 ID、重复与净化后 DOM ID 碰撞、数字 ID、越界位置、字符串索引、非对象局部变量，以及默认／空／数字／布尔／字符串／对象／简单数组引用。保留键、已有 null 值、继承键和数字局部键的合并结果一致。

同 head 跨 view、释放原 view 后恢复、复制身份拒绝、不同库及新 head 拒绝、原快照继续固定读取通过。还验证查询对象与预算在身份恢复前捕获、busy release、取消、跨 view 行、关闭后访问、返回值与行投影篡改，以及扫描／身份／局部枚举／局部值／输出／MVU 预算精确边界。数组引用在 join 前拒绝超过 4096 单位。

旧全局 state、MVU 初始化、持久化与事件均设为抛错，记录路径仍正常。大 payload 守卫覆盖未选消息内容、cot、附件、历史、角色描述、current 和被跳过的局部变量值，读取数为 0。原帧资料与冻结旧实现回归 36 组通过；核心 92 项、build:check 与 CRLF 感知 diff 检查通过。

首次浏览器启动因自动审批使用额度不足未执行，未形成活跃测试进程；后续额度查询明确 ordinaryUsageAllowed=true，再经自动审批成功启动。验证日志 `/tmp/ot-record-rpc-variables-final.log`、`/tmp/ot-record-rpc-variables-frame.log`、`/tmp/ot-record-rpc-variables-core.log`。未绕过审批，未将首次未执行当作通过。实际记录 iframe dispatcher、变更后重挂载及 Android 大样本尚无验收证据。

## 74. 八方法只读 RPC 与旧分发器差分（2026-10-25，计划 88）

record-frontend-read-rpc-browser 提取实际旧 handleFrontendRpc、能力映射和 MVU 解释器，比较 9 类会话 × 10 个请求，共 90 次结果。覆盖八个方法、聊天 limit 与显式变量引用、空／数组／标量角色、falsy 字段、群聊当前角色与历史署名不同、无消息 ID，以及 85 条历史中超过 50 条可见消息的旧索引语义。

拒绝无权限时使用一旦访问便抛错的 view，证明权限检查先于记录读取；getContext 要求 chat.read 和 character.read 两项能力。读取期间撤权、停止帧和替换 token 均阻止结果返回。未知写方法无旧状态回退，复制／过期身份、取消、busy release、关闭后访问、请求／嵌套预算篡改及新旧快照验证通过。

getContext 未读取巨大的角色头像／描述、cot、附件及 current；getCharacter 的字段预算不足在 payload 读取前拒绝。另用没有 mvu、正文全部巨大的会话，在 IDB payload 拦截下验证最后 ID／索引与当前 ID 仍可读取，巨大 payload 读取 0。最终整体输出精确边界与上下文字段预算通过。

消息读取 99 次旧 RPC 回归、核心 92 项通过；build:check、CRLF 感知 diff 检查通过。日志 `/tmp/ot-record-read-rpc-final.log`、`/tmp/ot-record-read-rpc-messages.log`、`/tmp/ot-record-read-rpc-core.log`。本专项直接调用真实读取入口，没有真实 iframe 注册／网络消息来源／完整授权 UI 或 Android 大样本验收证据。

## 75. 宏 RPC 的双阶段语义（2026-10-25，计划 89）

record-frontend-macros-browser 以实际旧 substituteFrontendMacros 为基准，9 类状态 × 11 种文本共 99 次对照通过。涵盖活动与帧会话不同／相同、无活动／找不到活动会话、活动会话无 MVU、帧消息缺 ID、seeded pick、全局提示词覆盖和群聊当前提示词角色。文本覆盖 ST 变量、注释、提示词、随机／pick、MVU 条件、动态 getwi 名称、世界书嵌套模板及未选择分支。随机调用次数与旧函数一致，世界书内容不重跑 ST，第二轮不误用活动世界书。

精确输出边界测试暴露原输入被误套输出上限；已删除该重复检查，保留独立输入限制和各阶段输出限制，缩短文本的边界场景通过。另验证非法参数、资料／世界书预算、未选分支零查询、首次 await 前请求捕获、busy release、权限先于读取、读取中撤权、取消、旧新 head 与关闭保护。

大 payload 守卫覆盖两个会话的头像／描述、活动会话消息正文／历史、帧消息 cot／附件和不应读取的帧世界书；查询活动世界书并完成宏替换时，大 payload 读取 0。其余八方法 90 次对照回归、核心 92 项通过；共用显示宏资料回归另见日志。build:check 与 CRLF 感知 diff 检查通过。

日志 `/tmp/ot-record-macro-rpc-final.log`、`/tmp/ot-record-macro-rpc-reads.log`、`/tmp/ot-record-macro-rpc-display.log`、`/tmp/ot-record-macro-rpc-core.log`。没有真实记录 iframe、显示格式化 RPC 或 Android 大存档验收证据。

## 76. 显示格式化 RPC 差分（2026-10-25，计划 90）

record-frontend-format-browser 提取实际旧 formatMessage、旧上下文／消息定位和宏／MVU 解释器，17 类状态 × 12 种文本共 204 次对照通过。覆盖不同活动会话、无活动会话、活动无 MVU、编辑消息、最新 user 消息仍用 AI_OUTPUT、DOM ID 冲突、system ID 冲突、群聊保留会话角色／活动／临时／最后发言者／静音／全部静音回退、无角色、无正则及活动预设库。文本覆盖全局→预设→角色处理顺序、宏／世界书、远程缓存、空替换组件、捕获组／trim／match、深度、阶段和控制块清理，随机调用次数与旧函数一致。

首轮在权限错误文本大小写的测试断言处失败；已修正断言。复核发现选取测试消息时误用了分页 offset，已改用真实 before 游标并重新运行全部 204 次，因此最新消息／DOM 冲突／深度场景以最终日志为准。运行中没有重启仍存活的测试进程。

输入／中间输出／准备文本／替换步数、消息扫描／字段、上下文／规则／组件／宏／世界书及最终 JSON 预算通过；无规则路径用 1 字节宏预算确认没有读取宏资料。精确输出边界、请求及缓存捕获、busy release、取消、读取中停止帧、关闭、陈旧身份与权限先于读取验证通过。大字段守卫覆盖头像／描述、消息正文／cot／附件／版本、帧 current、无关群聊成员及被放置过滤的规则正文；实际完成格式化，无关大 payload 读取 0。

其余八方法 90 次、宏 RPC 99 次、显示读取器 21 组及核心 92 项回归通过。build:check 与 CRLF 感知 diff 检查通过。日志 `/tmp/ot-record-format-rpc-final.log`、`/tmp/ot-record-format-reads.log`、`/tmp/ot-record-format-macros.log`、`/tmp/ot-record-format-display.log`、`/tmp/ot-record-format-core.log`。

本批测试直接调用实际记录读取入口；没有真实 iframe 注册／来源窗口校验／完整授权 UI 或 Android 大存档往返的验收证据。原 1.125 GiB 恢复保存问题仍不能据此宣布已解决。

## 77. 记录 RPC 的真实 iframe／端口传输（2026-10-25，计划 91）

record-frontend-transport-browser 使用真实 sandbox allow-scripts iframe，经实际 window message listener、registry 定位、handleFrontendRuntimeData 和 handleFrontendRpc，完成十种记录读取方法的协议回复；另通过真实 MessageChannel 完成一项读取，共 11 次传输回复。旧 state 与旧写协调器设为访问即抛错，记录请求均未触碰。L0 授权清单由实际 createFrontendAuthorization 生成；L3 测试只覆盖专用端口分发，不代表联网 broker 的完整集成验收。

验证错误窗口、错误 opaque origin、错误 token、未注册 iframe、manifest 缺权限、授权删除、源码变化和未实现写方法在取得存储 view 前拒绝。另覆盖请求与 transport 捕获、8 个在途上限、重复 ID、非法参数／超长文本、5 秒截止、读取期间撤权、解除绑定取消、陈旧存档、旧 disposer 和新文档导航解除绑定。每次成功回复前 activeLeases 为 0。

真实 IDB readers 删除故障注入验证：释放失败不返回成功，公开租约保留在 application.pendingLeaseReleases，恢复后 retryCleanup 将租约清零；释放期间注入新的编辑／提交时拒绝旧结果。最初专项暴露修订令牌对象每次分配导致引用比较错误，已改为比较令牌内修订值并验证。

记录应用回归（120 个会话、5 个大字段、无关大字段读取 0）、核心 92 项和原 Phase 3 L2 isolation 浏览器 smoke 1/1 通过。Phase 3 首次自动审批超时，未启动进程；按工具允许重试一次后通过。build:check 与 CRLF 感知差异检查通过。日志 `/tmp/ot-record-rpc-transport-final.log`、`/tmp/ot-record-rpc-transport-app.log`、`/tmp/ot-record-rpc-transport-core.log`、`/tmp/ot-record-rpc-transport-phase3.log`。

本专项由测试宿主创建 iframe、登记 registry 并调用真实绑定 API；正式记录挂载、完整 L3 broker、MVU 写入／事件、正式记录启动和 APK 大存档往返仍待实现／验收。

## 78. 记录帧挂载、初始变量与真实 broker（2026-10-25，计划 92）

record-frontend-mount-browser 通过实际记录帧工厂、占位符注册、mountFrontendFrames、frame document／bootstrap 和 sandbox iframe，验证卡片脚本立即调用 getCharacter 时会等宿主绑定后正常收到回复。messageId-only 承载消息的初始 score 为历史 3，而非 current 的 999，且没有混入 ST local。另用真实独立 origin 的 l3-runtime/index.html／runtime.js 和实际验签的内置 host globals，完成初始变量及 getCharacter 端口回复；broker 的测试配置仅把允许父 origin 替换为本次动态本地端口。

覆盖未授权卡片不挂载、autorun 不继承权限、无变量授权时不读取缺失 MVU、已授权但未准备 MVU 时失败、文档预算、重复挂载合并、准备期间撤权、取消、陈旧身份、manifest 不一致，以及 L3 iframe 尚在网络加载时取消后恢复占位符／关闭端口／移除 registry。头像、描述、ST 局部变量、cot、附件和不应使用的 current 巨大字段读取守卫为 0，成功挂载后 application 活跃租约为 0。

record-frontend-variables-browser 新增 10 组实际旧 bootstrap 对照，覆盖缺 ID、messageId、数字位置、重复／清洗碰撞等；原变量 RPC 180 次对照仍通过。传输专项 11 次真实回复及其权限／取消／清理回归通过。核心首轮 3 个源码结构断言因 sandbox 分支插入监听代码失败；已将监听移到 srcdoc 设置后、插入 DOM 前，恢复原断言要求的顺序，未删减断言。最终核心 92 项、原 L1／L2／L3 浏览器 smoke 3/3、build:check 与 CRLF 感知检查通过。

变量浏览器测试首次自动审批超时且未启动，按工具允许重试一次后通过。日志 `/tmp/ot-record-mount-final.log`、`/tmp/ot-record-mount-variables.log`、`/tmp/ot-record-mount-transport.log`、`/tmp/ot-record-mount-core-final.log`、`/tmp/ot-record-mount-smoke.log`。本专项未验证正式记录主界面的授权 UI 和变更效果，也不代替原 APK 1.125 GiB 完整往返验收。

## 79. 富文本窗格、授权刷新及卸载（2026-10-25，计划 93）

record-rich-pane-browser 使用实际记录应用、controller、pane、正则／组件／Markdown／HTML 渲染器、帧工厂和 iframe 挂载器。旧 state 与旧写协调器均设为访问即抛错。验证 Markdown、按清洗后消息 ID 隔离的 CSS、延迟字段提示、未授权卡片占位符、授权后的真实 getTheme 握手、编辑时卸载、保存后新身份／新帧、切换会话与关闭清理，以及撤权后刷新占位符。无关头像、描述、局部变量、cot 和 current 大 payload 读取 0。

新增导航取消准备和预算拒绝、注册帧后注入失败的清理断言；传输专项验证重复解绑返回同一未完成清理任务。授权确认框在测试中由接受结果替代，因此覆盖实际授权函数和刷新流程，不代表完整确认框 UI 的人工验收。保存回调仅记录 receipt，不能作为 MVU 写后事件验证。

初轮保存测试缺少规范化回复历史，补齐 fixture 后通过。新增故障注入初次错误地代理冻结 view 并替换不可配置方法，触发 Proxy invariant；改为独立代理转发实际 view 后重新验证。以上均保留真实业务函数，没有移除失败断言。

核心 92 项、记录消息控制器、真实帧传输 11 次回复、L0／独立 origin L3 挂载，以及旧 L1／L2／L3 smoke 3/3 回归通过。build:check 与 CRLF 感知 diff 检查通过。日志 `/tmp/ot-record-rich-pane-final.log`、`/tmp/ot-record-pane-controller-final.log`、`/tmp/ot-record-pane-transport.log`、`/tmp/ot-record-pane-mount.log`、`/tmp/ot-record-pane-core-final.log`、`/tmp/ot-record-pane-smoke.log`。正式记录启动、完整消息 UI、MVU 效果及 APK 超大存档验收尚未完成。

## 80. 头像、思考过程与图片附件呈现（2026-10-25，计划 94）

扩展 record-rich-pane-browser，使用实际记录应用和 prepareRecordConversationDisplay 验证角色库头像优先、公共卡片回退、头像／思考过程开关、显式语言、用户消息不显示助手头部、REASONING 正则与正文隔离、思考过程输出转义、图片来源优先级、ComfyUI／用户图片标签及 180 字符提示词前缀。旧 state 继续设置为访问即抛错。

附件专项放入 700 KB 的非图片数据、未选中 URL、ComfyUI 无用名称和提示词。IDB 守卫确认前三类大字段没有读取；提示词的类型探测和前缀解码各读一次第 0 块，没有读取后续块。首轮把预期次数写成一次而失败，检查底层 recordStringWindows 的类型探测后改为精确验证两次且索引集合仅为 0，没有放宽为任意读取。附件数量／字节预算、外来 view 身份和取消断言通过。

显示读取器原 21 组旧行为对照、正则准备 9 组、消息控制器完整专项、核心 92 项和旧 L1／L2／L3 smoke 3/3 通过；富文本原授权／编辑保存／导航／清理回归继续通过。build:check 和 CRLF 感知 diff 检查通过。日志 `/tmp/ot-record-media-pane-final.log`、`/tmp/ot-record-media-readers.log`、`/tmp/ot-record-media-regex.log`、`/tmp/ot-record-media-controller.log`、`/tmp/ot-record-media-core-final.log`、`/tmp/ot-record-media-smoke.log`。

上述为本地浏览器证据，没有新增 Android 验收。超大单张内联图片仍受显示读取预算约束，尚未实现流式 Blob 展示；正式记录启动和原 APK 1.125 GiB 往返目标仍未完成。

## 81. MVU 变量替换事务与后缀重放（2026-10-25，计划 95）

record-mvu-replace-browser 使用实际 IDB 记录应用、normalizeMvuData／applyMvuContent，与旧 replaceMvuDataForMessage／rebuildMvuSnapshots 对照 13 组：首／中／末位置、目标有效与无效 swipe、清除旧 swipe 标签、后续 user／system 手动覆盖、有效 swipe、不同 swipe 的手动数据、旧式标签、无 ID 和跨 checkpoint 历史。持久化后的消息与 mvu 内容一致，事务返回资料经真实 emitMvuUpdateEvents 生成的事件也一致；测试宿主在 flush 后显式消费效果，不代表生产分发已接通。

覆盖异步前请求捕获、返回效果变更不影响已入队操作、非 assistant 拒绝、序列化／重放预算、循环／访问器、取消、陈旧 revision、未初始化 MVU 拒绝。首次测试空库缺 activeConvId，不符合初始化契约，补齐 fixture 后完成验证。700 KB 旧正文、旧 manual/current 和附件守卫读取 0；保存后关闭并重新打开数据库，变量仍为预期值。

故障注入验证 chunks 写满时 active head 不变、待提交批次保留、恢复后重试成功；持有的旧快照不受新提交影响。readers 释放失败时不接受写入，application 保留失败租约，retryCleanup 清零。核心 92 项、原 MVU 20 场景／81 次对照、变量 RPC 180 次及 bootstrap 10 组对照、富文本／媒体窗格回归通过，build:check 与 CRLF 感知差异检查通过。

日志 `/tmp/ot-record-mvu-replace-final.log`、`/tmp/ot-record-mvu-replace-snapshots.log`、`/tmp/ot-record-mvu-replace-variables.log`、`/tmp/ot-record-mvu-replace-pane.log`、`/tmp/ot-record-mvu-replace-core.log`。没有实际卡片写 RPC、首次 MVU 初始化、完整事件投递或新增 Android 大备份验收证据。

## 82. 卡片变量方法与写目标差分（2026-10-25，计划 96）

record-frontend-mvu-write-browser 对照实际旧 handleFrontendRpc、变量定位／读取／合并／补丁／替换函数，共 8 类消息身份 × 8 种请求 = 64 次。覆盖普通、重复 ID、清洗碰撞、数字 ID、messageId-only、无 ID、空 ID、system 冲突；请求含两种替换别名、stat_data 合并、结构化合并、有效／部分无效／全部无效／空 JSON Patch。返回值、错误有无、持久化消息和 mvu、写者 key 与旧行为一致。

额外验证签发身份不可伪造、旧 head 身份拒绝、异步前参数捕获、元信息扫描预算、立即撤权及第 5 次（计划读取与释放完成后）撤权均不入队，取消释放全部租约。数字 ID 重定向到 user 的畸形数据单独验证为 RECORD_NORMALIZATION_REQUIRED，这是记录路径保留助手写权限边界的明确限制。700 KB 旧正文／附件／current 守卫读取 0；替换参数恰好 1 Mi UTF-16 JSON 长度可捕获，多一字符拒绝。

底层 MVU 替换 13 组及故障重试／重开、变量读取 180 次与 bootstrap 10 组、核心 92 项通过；build:check 和 CRLF 感知检查通过。日志 `/tmp/ot-record-frontend-mvu-write-final.log`、`/tmp/ot-record-frontend-mvu-write-replace.log`、`/tmp/ot-record-frontend-mvu-write-variables.log`、`/tmp/ot-record-frontend-mvu-write-core.log`。

测试旧分支使用立即执行的写协调器以隔离方法语义；记录分支走真实 application／IDB 事务，但没有真实 iframe 写入传输、生产单卡写者登记、提交后事件／帧重签或 Android 大备份验收证据。原 transport 仍拒绝这四个写方法。

## 83. iframe／L3 真实变量写入及恢复（2026-10-25，计划 97）

record-frontend-write-transport-browser 通过真实记录 pane、实际授权函数、sandbox iframe、bootstrap 和 dispatcher 完成 patchMvuData／updateVariablesWith 写入，再由同一 iframe 调用 getVariables 验证新身份。另经真实独立 origin L3 broker 的专用端口完成增量写入和随后读取；测试 broker 只调整允许父 origin 为本次本地端口。

验证两个不同源码卡片在同一消息上竞争写者，第二张被拒；宿主 canMutate 拒绝时不保存；排队期间删除授权后不入队。以真实卡片请求和受控就绪 Promise 验证显示未准备时没有进入控制器／改变变量，开放后正常提交。等待加载的取消沿用实际 dispatcher 的 deadline 与授权复核；未做低内存 Android 时序验收。

chunks 写满后卡片收到失败，controller 保留 save 状态且 pane 出现重试按钮；重复 patch 被拒，点击重试只提交原 delta 一次。提交后注入效果失败，保留 effects-failed；点击重试不再次写入或重复投递变量事件。两张 iframe 收到三次提交的六条 ended 事件，重试保留原帧；重新签发身份后消息编辑按钮读取新 view 行，关闭后租约清零。测试授权确认框仍用接受结果替代，实际授权清单／源码绑定和调用链未替代。

核心 92 项、普通消息控制器完整专项、原读取传输 11 次回复、富文本／媒体窗格回归、L0／L3 挂载以及旧 L1／L2／L3 smoke 3/3 通过，build:check 和 CRLF 感知检查通过。最后补充历史面板同步后，真实写入专项再次通过。日志 `/tmp/ot-record-write-transport-final.log`、`/tmp/ot-record-write-core-final.log`、`/tmp/ot-record-write-controller-final.log`、`/tmp/ot-record-write-read-transport.log`、`/tmp/ot-record-write-rich-pane.log`、`/tmp/ot-record-write-mount.log`、`/tmp/ot-record-write-smoke.log`。

以上证明显式记录宿主的真实写路径，不能表述为正式 initState 已切换、MVU 首次初始化已支持或 APK 大备份问题已通过验收。

## 84. MVU 首次初始化差分及事务验证（2026-10-25）

新增 `tests/record-mvu-initialize-browser.test.mjs`，在 Chromium／IndexedDB 中使用生成的真实记录模块、宿主初始化适配器和原 MVU 解析／回放函数，与旧 ensureMvuConversation／initializeMvuConversation 对照。比较数据时忽略对象键插入顺序；初始化时间固定，其余持久化字段和事件载荷逐项比较。记录路径禁止访问旧 state。

- 36 组差分：全部来源顺序、禁用条目、角色过滤、最早指纹去重、字典键顺序、rawCard 回退、静音群成员与排序、问候语 swipe／无效索引／大小写角色／备用问候语／群聊专用问候语、手动检查点、空消息槽、无标记、重复 ensure、强制重建与损坏容器修复、旧版本归一化、Zod 默认值／禁用脚本／脚本去重／非空初值抑制，以及用户消息和非活动 swipe 标记。
- 注入写满故障：active head 不变，待保存批次保留；同一批重试后得到当前变量 score 10，旧读取租约仍看见未初始化数据。关闭重开后数据保留，重复 ensure 不新增修订。请求对象及返回效果的后续修改不能改变已接受操作。
- 预算、取消、陈旧修订和读取租约释放失败均不接受部分初始化；释放失败保留清理句柄，可用 retryCleanup 释放。
- 无关头像／原始卡片字段／附件／其他会话／未选中回复的大 payload 读取为 0。约 700 KiB 的普通世界书、脚本和非活动 swipe 通过小来源读取预算完成流式扫描；<initvariable> 不误判为 <initvar>。单独扫描预算超限明确拒绝。
- 回归：核心 92 项；世界书查找 15 组 × 19 个查询；MVU 历史读取 20 组／81 次比较；手动替换 13 组；真实 L0 iframe 与 L3 broker 写入、事件、同帧身份更新及保存／效果重试均通过。
- npm run build、npm run build:check、git diff --check（CRLF 配置）通过。

日志：`/tmp/ot-record-mvu-init-final.log`、`/tmp/ot-record-mvu-init-core.log`、`/tmp/ot-record-mvu-init-world.log`、`/tmp/ot-record-mvu-init-snapshots.log`、`/tmp/ot-record-mvu-init-replace.log`、`/tmp/ot-record-mvu-init-transport.log`。本批证据为本机浏览器，未新增 Android 大样本验收；正式会话打开流程尚未调用该初始化事务。

## 85. MVU 打开流程、恢复 UI 和并发导航（2026-10-25）

新增 `tests/record-mvu-opening-browser.test.mjs`，使用真实记录 application／controller／DOM pane、MVU 事务与宿主生命周期。显示准备通过真实签发 view 读取初始化后的历史变量；事件接收器记录载荷，旧 state 被禁止访问。

- 初次打开时注入真实 IndexedDB chunks 写满：active head 未发布，pending.kind 为 initialization，未投递初始化事件且未挂载显示。点击保存重试复用原规划；后续通用效果失败时点击效果重试，receipt 不变、初始化事件不重复，恢复后变量 score 为 9。
- 重复打开有效 MVU 不新增修订或事件；无标记普通文本会话不创建 mvu。规划失败及排队后 guard 撤销显示打开重试入口，恢复后正常显示。
- 接受入队前切换会话取消旧初始化；接受后切换仍完成持久化。已接受操作写满失败时，先前排队的新导航被拒绝且保留旧初始化的恢复状态。
- 关闭与初始化接受竞争时，失败保存不会被关闭丢弃；close 返回失败后仍可点击保存重试。持久化及事件后窗口刷新失败，仅重试刷新，不重复事件。
- 专项完成 7 次初始化事件和 10 次显示挂载，关闭后活动租约 0。导航前旧显示资源已释放，未完成初始化时不准备显示。
- 修改 `tests/record-frontend-write-transport-browser.test.mjs`：样本删除预制 mvu，改用角色扩展初始值并配置真实打开生命周期；实际 L0／L3 写后读取、同帧身份重签、单卡写者、保存与效果重试继续通过，4 次变量写 receipt 不变。
- 原 controller／DOM pane 回归、富文本／媒体窗格回归、核心 92 项、build:check 和 CRLF diff 检查通过。

日志：`/tmp/ot-record-mvu-opening.log`、`/tmp/ot-record-mvu-opening-wire.log`、`/tmp/ot-record-mvu-opening-controller.log`、`/tmp/ot-record-mvu-opening-rich.log`、`/tmp/ot-record-mvu-opening-core.log`。本批没有新增 APK 设备验收。无标记普通文本样本未调用变量 RPC，不能推导出无标记变量卡片兼容；该项保留为后续工作。

## 86. 空 MVU 准备状态与首次手动写入（2026-10-25）

旧实现核对更正：首次变量替换调用 ensure，不调用 force 初始化；无标记时只保存消息手动变量。新增实现以该实际行为为差分基准。

- 扩充 record-frontend-variables-browser：13 组 × 18 个引用，共 234 次实际旧 RPC 比较；bootstrap 13 组。包含无 mvu、false mvu、已有手动变量但无标记的会话，普通读取合并既有 ST local，bootstrap 不合并，均通过。
- 扩充 record-frontend-mvu-write-browser：四种写方法共 96 次旧 RPC 差分，包含无 mvu、false mvu、已有手动检查点、活动 swipe；返回／拒绝与持久化消息及 mvu 一致。未强制创建 mvu，原授权／撤权和输入捕获回归通过。
- 新增 record-mvu-empty-state-browser：未准备 view、其他会话和伪造 allowEmpty 仍拒绝；通用修订、reload、重开失效，旧固定快照仍可读。失败／取消的准备不会授予空状态。大正文和旧手动变量读取为 0。
- 手动变量首写注入 chunks 写满：active head 不变，待保存批次保留并可重试。重开后手动 score 12 保留且 mvu 仍缺失；随后加入真实初始标记 score 5 并初始化，历史手动检查点将当前值恢复为 12。
- 真实 iframe 测试新增无标记会话：完成授权挂载、变量和聊天历史读取、首次手动写入、同帧身份更新及写后空变量读取；读取 ST local 保留，存储中存在手动变量而无 mvu。连同既有 L0／L3 和恢复测试，共 5 次变量写 receipt，错误列表为空。
- MVU 历史 20 组／81 次、首次初始化 36 组、打开与恢复专项、核心 92 项，以及 build:check 和 CRLF diff 检查通过。

日志：`/tmp/ot-record-mvu-empty-variables.log`、`/tmp/ot-record-mvu-empty-writes.log`、`/tmp/ot-record-mvu-empty-state-final.log`、`/tmp/ot-record-mvu-empty-wire.log`、`/tmp/ot-record-mvu-empty-snapshots.log`、`/tmp/ot-record-mvu-empty-init.log`、`/tmp/ot-record-mvu-empty-opening.log`、`/tmp/ot-record-mvu-empty-core.log`。证据为本机浏览器；没有新增 APK 大样本或正式启动接线验收。

## 87. 记录消息删除与流式摘要覆盖（2026-10-25）

- 新增 record-message-delete-browser，使用真实旧 deleteMessage／markStaleSummaries／MVU 解释器做 20 组完整会话差分。覆盖用户及两条回复、主回复与远端／前置子回复、第二阶段自身、末条／唯一消息、system 边界、第三条回复保留、缺失／false MVU、后续手动检查点、活动 swipe、收藏去重、失效／旧版／不连续／含图片／分段文本／重复身份摘要。删除结果和事件载荷一致。
- 摘要重叠选择与旧 validSummaryCoverage 一致；扫描／元信息／来源字节／节点及 MVU 回放预算、取消、过期修订均拒绝入队。保留来源的长 Unicode／引号／反斜线／孤立代理项和非图片大附件按流式指纹复核，摘要仍有效。
- IndexedDB chunks 写满时 active head 不变，待保存批次保留；重试仅删除一次，旧固定快照仍有 6 条，新快照为 4 条，关闭重开结果保留。被删大正文／附件和未用历史版本的大块读取为 0。
- 新增 record-message-delete-pane-browser，使用真实宿主生命周期、showGlassDialog／showGlassConfirm、controller／pane 与 IndexedDB；语言函数只提供测试文本，旧 state 访问被禁止。实际按钮显示关联两条回复的确认，取消／遮罩／Esc 均不改变修订。确认期间撤销写权限或改变存储修订后拒绝删除。
- 界面写满重试保留 pending.kind=deletion，不重复规划／确认；保存后通用效果失败可显式恢复，同一 receipt 不重复 MESSAGE_DELETED 或停止语音回调。刷新失败只重试刷新，最终消息删除后显示空窗口。已准备的空 MVU 在删除后仍可正常读取；关闭后活动租约为 0。
- 既有记录 controller／DOM、会话视图、MVU 历史 20 组／81 次、初始化 36 组、打开恢复与空状态回归通过；核心 92 项通过，build:check 和 CRLF diff 检查通过。

日志：`/tmp/ot-record-delete.log`、`/tmp/ot-record-delete-pane.log`、`/tmp/ot-record-delete-regression.log`、`/tmp/ot-record-delete-core.log`。本批为本机浏览器证据；未新增 Android 设备或原 1.125 GiB 样本验收，正式启动仍走旧整库路径。

## 88. 编辑／切换的变量原子更新与只读修改预览（2026-10-25）

- 新增 record-message-mvu-browser：9 组场景覆盖主回复／第二阶段／用户编辑、后续手动检查点、活动 swipe、主回复切换及恢复子回复、切换后的手动／swipe 行为和重新生成截断。使用真实旧 MVU 解释器作变量结果对照；截断场景明确验证回算到剩余历史。application 返回已完成回算标志。
- 真实控制器分别通过 planEdit／planSwitch 完成编辑与版本切换，当前 score 从 11 改为 32，再切换为 24；关闭重开仍为 24。规划期间撤销写权限后拒绝入队，修订不变且编辑草稿保留。
- MVU 读取／扫描、预览节点／元信息预算、取消和缺失解释器均拒绝接受变更。chunks 写满时消息与变量均未发布，原 active head 不变；重试后当前值正确，旧固定快照仍为旧变量值，最终无租约泄漏。
- 大用户正文、大附件及未选中历史版本的 chunks 读取守卫为 0；预览不会为了读取 MVU 字段而物化完整消息或历史版本。
- 扩充 record-snapshot-patch-browser：修改后预览遵循复制时点、插入后的索引及字段修改；复制的大正文只查大小、不读取内容；调用方之后修改输入不影响预览；外来句柄、读取预算、节点预算和取消均拒绝。原补丁保存和 CAS／写满／取消检查保留。
- 独立模块浏览器测试服务器补充 record-summary 依赖，修复上一批快照读取器新增导入后这类测试的模块加载失败。快照读取、补丁、范围数组、继承、保存队列、application、编辑、切换、controller、导出来源和保留清理回归均纳入本批检查。

核心 92 项、build:check 和 CRLF diff 检查通过。原编辑 8 组与版本切换 12 组差分回归通过。

日志：`/tmp/ot-record-message-mvu.log`、`/tmp/ot-record-message-mvu-preview.log`、`/tmp/ot-record-message-mvu-regression.log`、`/tmp/ot-record-message-mvu-final.log`、`/tmp/ot-record-message-mvu-core.log`。本批未新增 APK 大样本或正式启动入口验收。

## 89. 修改后摘要复核与区间读取（2026-10-25）

- 新增 record-summary-mutation-browser：12 组操作覆盖无关／来源／第二阶段文本编辑，第二阶段文本／附件图片／内联图片／变成候选消息的版本切换，截断重新生成，已过期摘要、重叠摘要、重复 ID 和 unverified 状态。最终状态逐条与真实 validSummaryCoverage 算法对照。
- 32 组确定性混合历史对修改预览直接执行覆盖检查，包含 user／assistant／system、second、空正文、图片、重复身份、重叠／无效来源、内容修改、插入删除和排除位置；有效索引与无重叠选择都与旧算法一致。
- 修改后的长分段正文、原记录大附件、引号／反斜线／代理项，以及新增整数对象键的指纹与实际 JSON／UTF-16 指纹一致。来源字节／节点、元信息／扫描预算及取消均拒绝；未入队消息变化。
- 区间外大用户正文、大 assistant 正文和大附件的块读取为 0；缺失来源摘要直接 invalid，保留来源的有效摘要仍 valid。
- 注入 chunks 写满时 active head 不变；消息切换与摘要失效一并重试成功。旧固定快照保持 valid，关闭重开保持新 invalid 状态。
- 既有版本切换差分曾暴露 same-user-version 场景的旧漏检：索引不变但 editedAt 变更导致指纹不同。本批明确把完整摘要复核作为新增行为，旧消息变更对照后额外运行真实 markStaleSummaries，不再要求保留已失效的 valid 状态。
- 删除 20 组、编辑 8 组、版本切换 12 组、MVU 9 组、控制器、删除弹窗与补丁预览回归通过；核心 92 项、构建一致性与 CRLF diff 检查通过。

日志：`/tmp/ot-record-summary-mutation.log`、`/tmp/ot-record-summary-mutation-coverage.log`、`/tmp/ot-record-summary-mutation-final.log`、`/tmp/ot-record-summary-mutation-core.log`。早期 `/tmp/ot-record-summary-mutation-regression.log` 保留 same-user-version 旧预期失败证据，最终结果以 final／coverage 日志为准。本批无新增 APK 设备或原 1.125 GiB 往返验收。

## 90. 消息更新通知、固定回执与实际卡片传输（2026-10-25）

- 新增 record-message-event-browser，使用真实宿主 mutation lifecycle、controller、emitTavernEvent、document 事件与 IndexedDB。禁止访问旧 state；通知含完整版本、自定义字段和附件。
- 小预算导致保存后的通知读取失败，pending.phase=effects-failed，数据已保存但未发部分事件，固定租约保留。之后另一个 publication 改写正文，调整预算重试仍通知原回执的 edited 内容，而窗口刷新显示 newer publication。
- 写满失败前不取得通知租约、不发事件；retrySave 保存后通知一次。释放失败缓存已读取载荷，retryEffects 不重读／重新固定快照。分发返回 false 后保留载荷，显式重试恢复；后续通用动作失败不会重复事件。
- 读取取消保留恢复状态，解除取消后成功通知。无变化和重新生成不发 MESSAGE_UPDATED，普通用户编辑事件保留 userVersions。专项共 6 次更新事件，关闭后活动租约 0。
- acquireCommittedRead 不提交后来排队的设置修改；伪造 commitId 拒绝读取。
- 扩充 record-frontend-write-transport-browser：真实 L0 iframe 和 L3 broker 订阅 MESSAGE_UPDATED，两次真实记录编辑共收到 4 个传输事件；重复提交相同 receipt 不重复通知。移除 L0 的 chat.read 后仅保留消息身份，message 字段不发送；L3 仍获得完整已保存正文。原变量读写、同帧重签、所有权、恢复及无标记卡片回归保留，errors 为空。
- 编辑 8 组、MVU 9 组、controller、application、初始化恢复回归及核心 92 项通过；build:check 和 CRLF diff 检查通过。

日志：`/tmp/ot-record-message-event.log`、`/tmp/ot-record-message-event-regression.log`、`/tmp/ot-record-message-event-wire.log`、`/tmp/ot-record-message-event-core.log`。取消场景与最终 6 次事件结果见 regression；早期专项日志为此前 5 次事件版本。本批未新增 APK 或原 1.125 GiB 往返验收。

## 91. 摘要历史窗口与生成输入投影（2026-10-25）

- 新增 record-prompt-history-browser，以真实页面 getSummaryHistoryMessages 与 phase2 的 selectSummarizedHistoryWindow 为对照，共 41 组差分：三种语言、整数／小数／零／负数／字符串条数，有效／重叠／过期／未验证摘要，重复消息身份、system／second、空正文、非常规角色、数值／对象／分段正文和图片。
- 用户附件保留自定义元信息，内联字符串／对象 URL 保持顺序；assistant 仅图片消息仍保留空正文。大于 16 KiB 的 70000 字符 data URL 可完整读取，两张图片的合计输出超过预算时明确拒绝。
- 205 条历史跨倒序分页读取；跨正文片段和窗口的 UTF-16 代理项、孤立代理项、引号／换行／反斜线与旧正文一致。文本恰好达到真实 UTF-8 预算时通过，少 1 字节时拒绝。
- 扫描／元信息／来源字节／来源节点／最终输出及覆盖子预算分别拒绝，无存储修订或待保存批次变化。开始前和读取中途取消均恢复；读取时不能释放 view，选项在异步开始后被调用方修改也不会改变本次读取。
- 后续发布同时改变历史和设置时，旧 view 保持原语言、条数与正文，新 view 看到新值；关闭重开仍一致，活动租约归零。宿主读取期间旧 state 被代理为一读即抛错。
- 未选择的旧大正文、cot、用户／回复旧版本和非图片大附件块读取为 0。真实摘要来源仍参与指纹校验。
- 快照读取、会话视图、摘要修改（12 组操作、32 组混合覆盖）、application 回归通过；核心 92 项通过。构建一致性与 CRLF diff 检查通过。

日志：`/tmp/ot-record-prompt-history.log`、`/tmp/ot-record-prompt-history-regression.log`、`/tmp/ot-record-prompt-history-core.log`。本批只验证记录历史投影，未替换正式生成入口，也未新增 APK 或原 1.125 GiB 完整往返验收。

## 92. 角色／群组输入与主阶段提示词（2026-10-25）

- 新增 record-prompt-characters.test.mjs：84 组 Node 契约差分使用有界内存读取替身，核对三语、设置覆盖／角色回退、单聊／一人组／无角色、多成员排序、临时字符串／对象发言者、有效／缺失／静音 activeSpeakerName、全部静音、对象形式历史发言者和跨 200 条分页。实际旧选择函数、旧入口模板与新显式入口的文本及替换回调顺序一致。
- 内存读取替身禁止物化整个主角色、临时发言者对象、消息数组及被覆盖卡字段；显式提示词适配期间旧 state 一读即抛错。字节／扫描预算、取消和非法异步宏回调分别检查。该替身不能证明真实 IDB 块读取数或快照生命周期。
- 核心回归曾发现可选世界书注入依赖被提前求值，导致只提取单角色函数的原测试出现 ReferenceError；已改为实际注入时才求值。最终核心 **93 项通过**，包括新增 84 组契约差分。语法、build:check 与 CRLF diff 检查通过。
- 新增 record-prompt-characters-browser.test.mjs，39 组三语旧逻辑差分、世界书注入／替换调用顺序、静音角色保留、固定设置和角色快照、205 条消息发言者回退、预算／中途取消、超 64 KiB 无关字段块读取守卫和重开全部通过，活动租约归零。无关大字段实际块读取为 0，包括主角色大描述、临时发言者大字段、旧消息／版本、被覆盖的卡提示词、头像／脚本／世界书、设置预设库／密钥／第二阶段配置。
- 首次 Chromium 启动申请被自动审批服务用量限制拒绝，并非断言失败。后续本地提交审批成功，重新通过同一审批流程启动专项；首轮实际运行发现测试断言助手无法格式化 undefined，已修复并重跑通过。实现代码未因此改动。
- 已有 record-prompt-history（41 组）、record-display-macros（15 场景 × 11 模板）、record-conversation-view 和正式 prompt-phase2 浏览器回归均通过。世界书注入和简单占位符在新增专项中使用显式适配器验证契约及调用顺序，完整世界书激活与可变宏生成管线仍未接入，不能扩大为整条记录生成链路通过。

日志：`/tmp/ot-record-prompt-characters-core.log`、`/tmp/ot-record-prompt-characters.log`、`/tmp/ot-record-prompt-characters-regression.log`。没有新增 APK 或原 1.125 GiB 往返验收。

## 93. 活动预设选择、归一化和库隔离（2026-10-25）

- 新增 record-prompt-preset-browser：22 组配置与真实 getActiveSillyTavernPreset／运行时归一化对照，包括空设置、false 库、空白／有效／仅未知字段旧对象预设、未来版本、数组库、坏项目／坏预设、active／builtin、缺活动 ID／缺 builtin、空库、重复 active／builtin、group-N 索引、未知顺序组回退、仅旧 promptOrder、未知字段保留和 207 项跨页库。
- 提取 normalizeRuntimeSillyTavernPreset 后，既有预设兼容／对话示例／ST 本地宏测试明确加载该依赖；核心 93 项通过，旧行为未依赖测试替身覆盖掉。
- 读取和归一化无修订变化或待保存批次；修改返回的活动预设副本不会影响下次读取，直接读取原预设仍保留未归一化的源值。未知字段和正则数据完整保留。
- 非活动大提示词、非活动自定义大字段、被活动库遮蔽的旧预设、密钥和 persona 大字段实际块读取为 0。库尾部项目非法时，即使前面活动预设很大，也先返回 unsupported，不先读取活动正文。
- 元信息、单预设读取、库扫描、归一化行数和最终输出预算分别拒绝；预先取消、读取期间取消、归一化回调触发取消、非法异步回调均检查，view 读取期间不可释放。异步开始后修改调用方选项不影响本次操作。
- 后续保存替换活动预设后，旧 view 保持原值、新 view 看到新值；关闭重开保持新预设，活动租约 0。非标身份和旧数组预设明确返回需要归一化，源数据不变。
- multi-preset-library、record-display-reader（21 组差分）和正式 prompt-phase2 浏览器回归通过；语法、build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-prompt-preset.log`（初版 21 组）、`/tmp/ot-record-prompt-preset-regression.log`（最终 22 组与回归）、`/tmp/ot-record-prompt-preset-core.log`。首次专项暴露旧数组预设无法作为独立对象安全归一化，已改为明确归一化错误并验证。正式记录生成入口、异常预设迁移与 APK 大样本闭环不在本批通过范围。

## 94. 记录预设组装与宏变量隔离（2026-10-26）

- 新增 record-preset-assembly-browser，在真实记录库安装角色、设置、活动预设及图片／摘要历史，使用 prepareRecordPresetInputs 从同一 view 读取，并检查返回修订身份。36 组三语差分覆盖默认顺序、单聊、main 缺席／禁用／触发条件跳过、forbid_overrides、main／jailbreak 深度条目、重复历史标记、设置覆盖、无角色、原生分桶和空预设。
- 实际新旧组装函数输出一致，包括角色／persona／scenario 插槽、对话示例头、世界书位置、历史图片和摘要、群组 nudge、深度元信息和排序。明确的宏回调记录与计数器验证调用顺序、角色 owner 和返回宏状态一致；本专项使用确定性的替换／宏／作者注释适配器，不声称完整 ST／MVU 可变宏或真实世界书激活已接入。
- 记录组装期间旧 state 和旧活动预设入口一调用即抛错；隐式宏环境创建也抛错。旧顺序路径按原行为持久化一次，记录路径不调用持久化。新路径不修改传入环境 vars、环境计数或调用方 anDepthEntry，成功返回独立变量工作副本。
- 输出字节、展开字节、消息数量和变量输入／输出预算分别拒绝；过大输出变量不泄漏至原环境。提前／宏回调中途取消、缺适配器、异步宏／作者注释回调、携带真实 conv 的宏环境均拒绝。无存储修订或待保存批次变化，关闭后租约 0。
- 初版 36 组通过后补充变量副本和合并输入接口，复测曾因自动审批服务用量限制未执行。2026-10-26 已超过服务给出的恢复时间，经同一审批流程重新运行最终专项，36 组通过；旧日志不替代最终版证据。
- 最终核心 93 项、角色专项 39 组、活动预设专项 22 组、正式 prompt-phase2 和 prompt-phase2-acceptance 浏览器回归通过。语法、build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-preset-assembly.log`（初版），`/tmp/ot-record-preset-assembly-final.log`（含变量副本与合并输入），`/tmp/ot-record-preset-assembly-final-core.log`、`/tmp/ot-record-preset-assembly-regression.log`。仍未进行本批 APK 或原 1.125 GiB 往返验收；不能由显式组装差分推断正式启动或完整生成链路完成。

## 95. 请求内宏会话、作者注释与 getwi 多轮准备（2026-10-26）

- 新增 record-prompt-macros-browser：Node vm 中运行真实旧 buildMessagesForAPI（仅替换世界书激活结果、WORLD_INFO 格式化、预设读取和深度插入捕获），在第一次深度插入时记录消息、in-chat 条目、作者注释深度项、深度世界书、外层宏变量、pick 计数和当时的 stLocalVars，并读取最终 stLocalVars。浏览器中在真实记录库安装相同数据，通过 prepareRecordPromptBase 从固定 view 组装后逐项比对。
- 20 个场景 × 三语（长文本群组 owner 场景仅英文）共 58 组通过：Prompt Manager 顺序／原生分桶／空预设、单聊／群组／临时发言者、设置覆盖、forbid_overrides、带种子与不带种子的 pick／random、setvar／addvar／incvar、lastUserMessage／lastCharMessage／lastMessage／lastMessageId、MVU 模板、会话／默认／数组／停用／空文本作者注释、before／after／depth、interval 命中与未命中、无角色、无世界书。超过 500000 字符的群成员卡字段验证了简单替换阶段使用该成员的 charPrompt／charJailbreak／charDepthPrompt。
- getwi 通过记录世界书真实查找：普通情况 2 轮；世界书条目输出中再次出现 getwi 的嵌套情况 3 轮，结果与旧路径一致。round 上限 1 时明确预算失败。
- 变异检查：关闭成员 owner 覆盖、颠倒 persist 合并顺序、删除顺序模式结束时的持久化、删除世界书注入／作者注释／世界书格式化的持久化、清空 lastMessage、伪造成员 charPrompt，共 8 处仅记录路径的修改均被专项发现（其中两处在补充“深度插入时 stLocalVars”对比和新键 setvar 后才被发现，已补入最终专项）。
- 旧 state、活动 conv、旧预设入口、旧作者注释／回合数／宏环境／持久化、旧 getwi、全局种子和 formatMessage 在浏览器中一访问即抛错。组装不产生存储修订或待保存批次；后续保存后旧 view 保持原变量，新 view 看到新值。
- 变量、会话累计展开、单次求值输出、宏来源读取、世界书查找扫描和 round 预算分别拒绝；缺少或异步的世界书格式化适配器、跨会话环境、可持久化环境均拒绝；预先取消和适配器中途取消返回 AbortError。interval 不需要时不计数用户回合；回合计数受扫描预算限制。结束租约 0。
- 已有角色提示词专项与 Node 测试改为同时加载拆出的 buildRecordCharacterPrompt／validateRecordCharacterPromptOptions。
- 核心 93 项通过；record-prompt-characters、record-preset-assembly、record-display-macros、record-prompt-history、record-prompt-preset、record-conversation-view、record-regex-preparation、record-mvu-initialize、prompt-phase2、prompt-phase2-acceptance、authors-note-dialog、world-info-activation-override 浏览器回归通过；build:check、语法与 CRLF diff 检查通过。

日志：`/tmp/ot-record-prompt-macros.log`、`/tmp/ot-record-prompt-macros-core.log`、`/tmp/ot-record-prompt-macros-regression.log`。世界书激活与定时状态、实际 WORLD_INFO 正则、深度插入后的完整请求、正式 buildMessagesForAPI 切换以及 APK／原 1.125 GiB 往返不在本批通过范围。

## 96. 记录世界书激活与定时状态（2026-10-26）

- 新增 record-world-info-activation-browser。基准是 `b7a4eca` 中拆分前的 getActivatedWorldInfo（git show 提取，Node vm 运行）；同一数据还用当前重构后的旧包装层运行，并要求与基准完全相同。浏览器中在真实记录库安装相同数据，比较 prepareRecordWorldInfoActivation 的 result（entries／byPosition／outlets／diagnostics）、提交后的定时状态和预算警告。
- 23 个场景通过：基础、预览、两个概率种子、override constant／off、群组过滤（含静音成员与排除标签）、无角色、预算裁剪（ignoreBudget、非法预算回退）、sticky 恢复、cooldown、同回合、分组评分、多种 scanDepth（0、0.5、'1'、2.7、负数、100）、递归／阻止／排除／延迟递归、无世界书、数组旧会话世界书、四种次键逻辑、假值世界书、浅扫描。结果覆盖 keys／constant／recursion／group_excluded／disabled／character_filter／probability／delay／cooldown／sticky／secondary_missing／budget_trimmed／override_off 等诊断原因。
- 第一条 200 KB 消息只在存在“全部消息”扫描需求时读取；浅扫描、无世界书、override=off 场景实际大块读取为 0，扫描行数分别为 4／0／0。未绑定世界书中的大条目、角色无关 extensions 大字段不读取。
- 记录路径访问 state、全局种子、旧回合计数／世界书 ID／角色列表即抛错；不产生存储修订或待保存批次。保存后旧 view 保持原激活结果，新 view 看到新历史。来源字节／扫描、扫描消息字节／行数、回合扫描预算分别拒绝，预先取消返回 AbortError，租约 0。
- 变异检查：扫描行数恒为 1、忽略用户名／persona、忽略已有定时状态、丢弃预算警告，4 处记录路径修改均被发现。
- 已有 world-info-w1、world-info-activation-override、world-info-group-character-filter Node 测试改为同时加载拆出的 helper。
- 核心 93 项通过；record-prompt-macros、world-info-activation-override、prompt-phase2、prompt-phase2-acceptance、global-world-book-binding、record-conversation-view、message-edit 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-world-info-activation.log`、`/tmp/ot-record-world-info-activation-core.log`、`/tmp/ot-record-world-info-activation-regression.log`。完整请求 payload、事务提交和 APK 闭环不在本批范围。

## 97. 完整记录主阶段提示词差分（2026-10-26）

- 新增 record-prompt-messages-browser：Node vm 运行真实旧 buildMessagesForAPI（真实世界书激活、真实 formatMessage／applyRegexScripts、真实 ST／MVU 宏），仅以相同确定性替身提供活动预设读取和 remote HTML 改写；浏览器中真实记录库运行 prepareRecordPromptMessages，比较最终消息、_otWorldInfoDiagnostics、最终 stLocalVars、定时状态和预算警告。
- 13 个场景 × 三语共 39 组通过：Prompt Manager 顺序、带种子、continue（无预填）、预览（不提交定时）、群组与静音发言者、原生模式与原生群组、关闭全部正则、无角色、多图片（仅保留最近 4 张）、预算警告、已有 sticky 状态。fixture 覆盖全局 WORLD_INFO promptOnly 规则、markdownOnly 规则不进入提示词、带 minDepth／maxDepth 的 user 规则、remote 改写＋$&＋{{match}}＋trimStrings、预设与角色 AI_OUTPUT 规则、群组发言者专属规则、outlet 替换与其中的 setvar、深度世界书、预设 in-chat、角色扩展深度提示词、getwi、图片附件和 <style> 删除。
- 浏览器中 state、活动会话、旧预设／正则／世界书激活入口、remote HTML 改写和全局种子一访问即抛错；不产生存储修订或待保存批次，租约 0。缺少或异步的 rewriteReplacement 拒绝，正则输出预算、正则读取预算与预先取消分别失败。
- 变异检查：发言者深度来源置空、提示词深度丢失、最终映射不跳过 user／assistant 的 ST 宏、删除最终持久化、删除群组发言者提示，5 处记录路径修改均被发现。（提示词深度与 ST 宏跳过两项在把深度规则调整为区分两条 user 消息、并在历史正文中加入仅 ST 宏可处理的 {{getvar}} 后才被发现，已并入最终专项。）
- 核心 93 项通过；record-prompt-macros、record-world-info-activation、record-regex-preparation、record-display-reader、record-frontend-format、record-display-macros、record-conversation-view、prompt-phase2、prompt-phase2-acceptance 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-prompt-messages.log`、`/tmp/ot-record-prompt-messages-core.log`、`/tmp/ot-record-prompt-messages-regression.log`。实际模型请求、流式结果写入与 effects 提交、第二阶段和 APK 闭环不在本批范围。

## 98. 记录提示词计划与提交（2026-10-26）

- 新增 record-prompt-plan-browser：Node vm 运行真实 preparePromptAssembly 与 commitPromptAssembly（真实 buildMessagesForContinue／buildMessagesForImpersonate、analyzePromptMessages、checkPromptCapacity），浏览器中在真实记录库运行 prepareRecordPromptPlan＋commitRecordPromptPlan，比较消息、诊断、容量、计划阶段不写入、提交后的 stLocalVars／_wiTimedEffects、未提交 _wiBudgetWarning 以及是否写入。fixture 不含依赖种子的宏，种子差异另行验证。
- 11 个场景 × 三语共 33 组通过：normal、regenerate、默认／自定义／群组 continue、默认／自定义＋提示／群组 impersonate、容量与历史窗口裁剪、无任何变化（不写入）、已有定时状态。
- 同一修订重复计划种子相同、不同 kind 不同、保存后改变；过期计划提交返回 RECORD_STALE_VIEW 且不标记已提交；重复提交为空操作；second 拒绝；历史扫描预算拒绝；租约 0。浏览器中旧 state、persistState、旧续写／扮演指令、预设、正则与世界书入口一访问即抛错。
- 变异检查：续写预填改用发言者名、忽略定时状态提交、historyAvailable 置 0、丢弃扮演提示，4 处记录路径修改均被发现。
- 核心 93 项通过；record-prompt-history（含新 countAvailable 选项未开启时的原行为）、record-prompt-messages、record-preset-assembly、record-conversation-view、prompt-phase2 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-prompt-plan.log`、`/tmp/ot-record-prompt-plan-core.log`、`/tmp/ot-record-prompt-plan-regression.log`。

## 99. 记录第二阶段计划差分（2026-10-26）

- 新增 record-second-stage-browser：Node vm 运行真实 preparePromptAssembly('second')＋commitPromptAssembly，浏览器中运行 prepareRecordSecondStagePlan＋commitRecordPromptPlan，比较消息、诊断、容量并确认两边都不写入。
- 14 个场景（长文本群组 owner 仅英文）共 40 组通过：默认／自定义第二阶段提示词、最近上下文、最新主回复之后有两条 user、关联第二阶段输出在最新主回复之前或之后、主回复无 id、无 user、第二阶段专属历史后提示词、仅主阶段覆盖（必须读取卡片字段）、群组、群组成员 owner 简单替换、空第一阶段正文、数组正文。
- 过期计划提交返回 RECORD_STALE_VIEW；缺第一阶段消息拒绝；上下文扫描预算与预先取消分别失败；租约 0。浏览器中旧 state、persistState、旧查找函数、ensureMessageIdentity／makeId 一访问即抛错。
- 变异检查：关闭关联第二阶段查找、includePostHistory 失效、user 选择改为最早一条、第二阶段覆盖改用主阶段设置，4 处记录路径修改均被发现。（user 选择一项在补充“主回复后两条 user”场景后才被发现。）
- 核心 93 项通过；record-prompt-characters、record-prompt-plan、record-prompt-messages、record-conversation-view、prompt-phase2、prompt-phase2-acceptance 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-second-stage.log`、`/tmp/ot-record-second-stage-core.log`、`/tmp/ot-record-second-stage-regression.log`。

## 100. 记录发送用户消息差分（2026-10-26）

- 新增 record-user-send-browser：Node vm 运行真实 sendMessage（真实 MVU 解释器、标题、群组发言者与 @ 解析函数，仅替换 DOM、事件、生成启动和 id／时钟），浏览器中真实记录库执行 enqueueRecordUserMessage 并读取完整会话，按字节相同 JSON（含键顺序）比较，并比较 MESSAGE_SENT 事件。
- 18 个场景通过：短／长标题、自定义标题、带角色名标题、中文占位标题、纯图片、图文、无 MVU、空历史、MVU 重放经过手动数据、群组已存发言者、点选、@ 不区分大小写、@ 静音成员回退、@ 未知名字、历史回退（跳过第二阶段）、失效的已存名字、全部静音。
- 过期修订返回 RECORD_STALE_VIEW；空消息拒绝；扫描与 MVU 重放预算、预先取消分别失败且不写入；租约 0。浏览器中旧 state、活动会话、makeId、persistState 及旧发言者函数一访问即抛错。
- 变异检查：忽略 titleCustom、复制错误成员卡片、历史回退不跳过第二阶段、_wiBudgetWarning 写成 true，4 处记录路径修改均被发现。
- 核心 93 项通过；record-application、record-message-mvu、record-message-edit、record-conversation-controller、record-mvu-snapshots 浏览器回归通过。

日志：`/tmp/ot-record-user-send.log`、`/tmp/ot-record-user-send-core.log`、`/tmp/ot-record-user-send-regression.log`。

## 101. 记录保存助手回复差分（2026-10-26）

- 新增 record-assistant-message-browser：Node vm 运行真实 finishAssistantMessage（真实 MVU 解释器与初始化、用户／回复版本函数、syncActiveResponseVersion，仅替换流 UI、id 与时钟），浏览器中真实记录库执行 enqueueRecordAssistantMessage＋completeRecordAssistantMessage，按完整 JSON（含键顺序）比较会话并比较事件序列。
- 15 个场景通过：带 MVU 补丁的主回复（含种子变量补入）、cot／用量／生成 id／未完成、只有思维链的未完成回复、群组发言者、待重新生成主回复（合并旧版本历史）、待重新生成且已有第二阶段子回复、阶段不匹配的待重新生成保持不动、第二阶段回复同步父回复、待重新生成的第二阶段（非数组旧历史）、父回复不存在、user 正文为空、无 user、无 MVU、无 MVU 但含标记（两步初始化与事件顺序）、无需补种。
- 过期修订、空回复、缺 stage、扫描预算、MVU 状态预算与预先取消分别拒绝且不写入；租约 0。浏览器中旧 state、活动会话、makeId、persistState、旧 finishAssistantMessage／版本函数一访问即抛错。
- 变异检查：链接快照不追加版本历史、待重新生成不删除、MVU 基准改用 initial、跳过补种，4 处均被发现；userContent 改从 user 正文复制属于等价变异（同步后两者相同）。
- 核心 93 项通过；record-user-send、record-mvu-initialize、record-mvu-opening、record-response-switch、record-message-event、record-application、record-message-mvu 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-assistant-message.log`、`/tmp/ot-record-assistant-message-core.log`、`/tmp/ot-record-assistant-message-regression.log`。

## 102. 记录重新生成差分（2026-10-26）

- 新增 record-regeneration-browser：Node vm 运行真实 regenerateMessage（真实 prepareResponseRegeneration、版本同步、群组发言者、MVU 重放，替换请求与界面函数并记录后续调用），随后运行真实 restoreFailedResponseRegeneration；浏览器中真实记录库依次执行 enqueueRecordRegeneration 与 enqueueRecordRegenerationRestore，逐步比较完整会话 JSON（含键顺序）、后续动作（请求／第二阶段父回复／被阻止）与恢复是否写入。
- 11 个场景通过：最后一条主回复（带子回复）、较早回复被阻止、较早回复成功、子回复不相邻时被阻止（恢复后顺序改变）、第二阶段回复、群组按原发言者／@ 提及／已存发言者／历史回退、无 MVU、唯一一行回复。
- user 行不能重新生成、越界、扫描预算、预先取消分别拒绝；租约 0。浏览器中旧 state、活动会话、makeId、persistState 与旧准备函数一访问即抛错。
- 变异检查：版本同步不写子回复链接、阻止时插回位置错误、忽略原发言者、主回复不删除子回复、恢复不插回，5 处均被发现。
- 核心 93 项通过；record-assistant-message、record-user-send、record-response-switch、record-message-delete、record-application 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-regeneration.log`、`/tmp/ot-record-regeneration-core.log`、`/tmp/ot-record-regeneration-regression.log`。

## 103. 记录续写差分（2026-10-26）

- 新增 record-continue-browser：Node vm 运行真实 continueMessage，并通过其真实回调执行完成、错误保留（salvagePartialAssistantOnError 的续写分支）或失败恢复；浏览器中真实记录库执行 enqueueRecordContinue＋completeRecordContinue，比较完整会话 JSON（含键顺序）、事件序列与第二阶段调用。
- 16 个场景通过：带 MVU 补丁的完成、cot＋用量＋生成 id（转为 id 数组）＋原 incomplete、空新文本、两阶段完成（子回复移除并调度第二阶段）、失败恢复（原 cot／incomplete 保持）、两阶段失败且子回复在回复之前（插回后顺序改变）、两阶段错误保留、群组发言者／角色库卡片／回退第一位、无 MVU 且新文本含标记、历史含标记的无 MVU、无标记无 MVU、user 正文为空、残留隐藏标记、被隐藏的后续主回复。
- 非主回复、非最后主回复、过短的保留文本、扫描预算与预先取消分别拒绝；租约 0。浏览器中旧 state、活动会话、makeId、persistState、旧 continueMessage／发言者函数一访问即抛错。
- 变异检查：失败插回位置偏移、忽略角色库卡片、完成后不删 incomplete、两阶段完成仍链接已移除子回复、生成 id 不合并为数组，5 处均被发现。
- 核心 93 项通过；record-assistant-message、record-regeneration、record-user-send、record-message-mvu、record-application 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-continue.log`、`/tmp/ot-record-continue-core.log`、`/tmp/ot-record-continue-regression.log`。

## 104. 记录收藏与开场白 swipe 差分（2026-10-26）

- 新增 record-message-actions-browser：Node vm 运行真实 toggleMessageFavorite 与 switchGreetingSwipe（真实 MVU 强制初始化、世界书 initvar、开场白 initvar、摘要失效），浏览器中真实记录库执行 enqueueFavoriteToggle／enqueueRecordGreetingSwipe＋completeRecordGreetingSwipe，比较完整会话 JSON（含键顺序）与事件。
- 9 个场景通过：收藏加入（含重复与空值清理）、取消、非数组旧值、swipe 下一项、上一项循环、手动 MVU 所属 swipe（越界 swipe_id 归 0）、无 MVU 但有标记（新建 MVU 与开场白索引）、无 MVU 无标记（不初始化）、开场白无 id（不失效摘要）。存在 MVU 的场景经扩展后的预览读取世界书条目（objectEntries、指纹）与 swipe 后正文。
- system 行收藏、非开场白 swipe、初始化扫描预算分别拒绝；租约 0。
- 变异检查：收藏不去重、存在 MVU 时不强制初始化、不使摘要失效、不记录手动数据所属 swipe，4 处均被发现。
- 核心 93 项通过；record-mvu-initialize、record-mvu-opening、record-mvu-empty-state（含新键顺序）、record-message-delete、record-message-edit、record-snapshot-patch、record-application、record-continue、record-assistant-message 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-message-actions.log`、`/tmp/ot-record-message-actions-core.log`、`/tmp/ot-record-message-actions-regression.log`。

## 105. 记录摘要差分（2026-10-26）

- 新增 record-summaries-browser：Node vm 运行真实 performSummarization（generateSummary 替换为返回给定文本／结束原因，可在请求期间修改来源）、confirmSummary、editSummary 的保存与 deleteSummary；浏览器中真实记录库执行 prepareSummaryRequest＋enqueueSummaryCommit 及确认／编辑／删除，比较结果（含错误消息）与完整会话 JSON（含键顺序）。
- 20 个场景通过：多轮范围并取代重叠摘要、两条消息、已被覆盖、包含最新 user、遗漏候选、包含第二阶段、跨图片、单条、空摘要、截断、内容过滤、请求期间来源改变、原本没有 summaries、没有定时状态、确认、确认并取代、确认无效来源、状态不符、编辑、重复 id 删除。
- 8 组转写分别交给真实 generateSummary（旧的消息映射与新的 transcript 选项），请求负载逐字节相同。
- 变异检查：提交不取代重叠摘要、不检查遗漏候选、不清空定时状态、确认不做单独覆盖检查、只删除第一个同 id 摘要，5 处均被发现。
- 核心 93 项通过；record-message-delete、record-message-edit、record-prompt-history、record-conversation-view、record-application、summary-xss 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-summaries.log`、`/tmp/ot-record-summaries-core.log`、`/tmp/ot-record-summaries-regression.log`。

## 106. 小型状态分区同步（2026-10-26）

- 新增 record-state-sync-browser：在真实记录库安装含 300 KB 预设、头像和世界书条目的数据，依次执行 11 步修改（无改动、单项设置、增删设置键、编辑／增删角色、世界书条目与顺序、普通分区修改与删除、清空角色库、删除与重建世界书分区、只改会话消息），每步检查操作数量为最小值，并在保存后读回所有分区与内存值逐字节一致（含键顺序）。
- 修订冲突的保存失败后不更新基线，下一次计划重新包含未保存的设置修改；非对象映射分区、保留分区名分别拒绝；租约 0。
- 核心 93 项与 record-application 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-state-sync.log`、`/tmp/ot-record-state-sync-core.log`、`/tmp/ot-record-state-sync-regression.log`。

## 107. 记录模式启动读取与会话外壳同步（2026-10-26）

- record-state-sync-browser 扩展为 13 步：会话标题与作者注释逐字段写入、新建会话整体写入、删除字段；改为只含外壳后不产生写入，规划器直接修改消息与 updated 后经 refresh 不重复写入，外壳编辑只写对应字段，存储中的消息与 MVU 保持不变；删除会话写入单个 remove。
- 新增 record-startup-state-browser：安装两个会话（各含 400 KB 正文、摘要、MVU、变量、定时状态、待重新生成与旧缓存），openRecordStateSession 读出的状态与去掉规划器字段后的数据完全一致，实际读取 2643 字节，18 个大块读取次数为 0；未修改时计划为空，修改会话标题／设置／activeConvId 只产生 3 个 set，保存后消息与 MVU 未变。预算与预先取消分别拒绝，租约 0。
- 核心 93 项与 record-application、record-conversation-view 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-startup-state.log`、`/tmp/ot-record-state-sync.log`、`/tmp/ot-record-startup-state-core.log`、`/tmp/ot-record-startup-state-regression.log`。

## 108. 页面记录存储模式启动、保存与聊天窗格（2026-10-26）

- 新增 record-storage-mode-browser（完整 index.html）：先在默认模式写入设置、带 200 KB 用户正文的会话与角色卡并确认未打开记录存储；开启开关后重新加载，迁移状态为 migrated，内存中的设置、会话标题与角色与原数据一致，会话外壳不含消息历史；修改设置、会话标题并删除角色后保存，旧 IDBStorage 打开被 RECORD_MODE 拒绝；再次加载状态为 current，修改均保留，记录中的用户正文完整；数据库版本为 3 且同时含 control 与 snapshots。
- 迁移后聊天区由记录窗格显示原消息；在窗格中编辑并“仅保存”后，记录中的正文更新、内存外壳的 updated 与记录一致、窗格显示新正文；重新加载后仍为编辑后的正文。
- 新配置文件从首次启动即开启该模式：初始化空 head，修改设置并重新加载后保持；全程无页面错误。
- 首轮回归发现单独提取旧函数的核心测试与 storage-metadata-index 因未定义 recordStorageRuntime 失败，已改为 typeof 守卫后复测通过。
- record-rich-pane-browser 自 `b0e0929`（编辑与 MVU 回放原子提交）起已失败：其控制器仍用无解释器的默认编辑规划器（git bisect 确认，非本批引入）；测试改为传入带真实 MVU 解释器的 planEdit／planSwitch 后通过。
- 默认模式回归：storage-concurrency、storage-metadata-index、prompt-phase2、message-edit、global-world-book-binding、settings-interaction、blank-conversation-create 浏览器测试与核心 93 项通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-storage-mode.log`、`/tmp/ot-record-storage-mode-core.log`、`/tmp/ot-record-storage-mode-regression.log`。

## 109. 记录模式发送与生成（2026-10-26）

- 新增 record-storage-send-browser（完整 index.html，记录模式新配置）：以页面 newConversation 创建带开场白的角色会话，在输入框输入并点击发送，模型接口由路由替身返回；记录中依次为开场白、用户行、主回复（用量、用户版本链接）与第二阶段回复（parentId 指向主回复）；有名字的会话保持原标题；两次请求负载分别包含记录中的开场白、角色描述与用户正文，以及保存后的主回复；窗格显示本轮消息；重新加载后四条消息仍在；无页面错误。
- 首轮发现窗格提交后只调用 refresh 不会读取新修订，改为重新 open 后通过。
- 核心 93 项与 record-storage-mode、prompt-phase2、prompt-phase2-acceptance、message-edit、chat-error-retry、blank-conversation-create 浏览器回归通过；build:check 与 CRLF diff 检查通过。

日志：`/tmp/ot-record-storage-send.log`、`/tmp/ot-record-storage-send-core.log`、`/tmp/ot-record-storage-send-regression.log`。

## 110. 记录模式消息动作（2026-10-26）

- 新增 record-storage-actions-browser（完整 index.html，记录模式新配置）：开场白 swipe 切到第二条开场白（swipe_id=1）；发送一轮后收藏用户行再取消；重新生成成功替换回复并保留旧版本（2 个版本，活动版本 1）；请求失败（500）弹出错误提示并恢复原回复；续写在回复末尾追加并记录第 3 个版本，续写请求包含已存回复；窗格显示续写结果；重新加载后仍在；无页面错误。
- 首轮失败原因：收藏在规划器读取期间被外壳同步的防抖保存推进了修订，提交以 RECORD_STALE_VIEW 失败（约 3/4 次）。加入 preserveViews 后连续 5 次通过。
- record-edit-session-browser 新增：保留视图的编辑后旧令牌仍可提交；普通编辑后旧令牌与同步令牌均失效；非布尔 preserveViews 被拒；discardPending 使保留期间的令牌失效；重新打开后同步与普通编辑都已保存。
- 变异：收藏行号偏移、重新生成不恢复、续写空文本、swipe 方向反转、提交后不重新打开窗格、续写用普通提示词均被 actions 测试捕获；viewFloor 总是前移／从不前移／discard 不前移／不检查下限均被 edit-session 测试捕获。
- record-user-send-browser 发现 sendMessage 中未加 typeof 守卫的 recordStorageApplication 调用（批次 124 引入，单独提取函数时 ReferenceError），已修复。
- 核心 93 项与全部 70 个 record／json-record 浏览器测试、prompt-phase2、storage-concurrency、storage-metadata-index、global-world-book-binding 浏览器回归通过；build:check 与 CRLF 检查通过。prompt-phase2-acceptance、chat-error-retry、message-edit、blank-conversation-create、settings-interaction 在并行负载下超时，空闲时单独串行重跑全部通过。

## 111. 记录模式摘要管理与自动摘要（2026-10-26）

- 新增 record-summary-overview-browser（差分）：11 组固定数据（普通历史、阈值高低、已覆盖前缀、未验证摘要打断与源已变化、superseded／空文本／有缺口／重叠／旧版摘要、图片边界与系统行／第二阶段行／空行／数组内容、短历史、空历史）分别交给旧 autoSummarize（截获 performSummarization 的子集）、getSummaryCandidateMessages、getValidSummaryCoverage、summaryPreviewExcerpt 与记录 readSummaryOverview／readSummaryExcerpts，候选行、选中摘要 id、自动范围、摘要列表与摘录逐项一致（7 组有自动范围）；未给阈值时无自动范围；无租约泄漏。
- 新增 record-storage-summaries-browser（完整 index.html，记录模式）：十行历史打开摘要管理器（最近 5 轮、范围终点 10）；自定义范围 3–6 的预览显示两行摘录；生成摘要后记录中 sourceMessages 为 h2–h5、状态 valid，摘要请求转录只含该范围，外壳 updated 已刷新且外壳不含 summaries；列表编辑（回车保存，去除首尾空白）与删除（确认对话框）写入记录；开启自动摘要（阈值 6）后发送一轮，回复保存后自动总结 h0–h7；重新加载后仍在；无页面错误。
- 变异：子集行号偏移、回合结束不触发自动摘要、编辑保存旧文本、跳过删除、提交后不刷新列表、记录模式走旧 autoSummarize 均被页面测试捕获；保留比例、未验证摘要不比对修订、图片不打断连续段、最少 5 条改为 2、选中改为全部有效摘要均被差分测试捕获。
- 首次运行发现：测试直接写入历史时窗格打开中的 MVU 初始化以 RECORD_STALE_VIEW 失败（测试先等窗格打开完成再写入）；窗格每次提交后重新打开需 8–10 秒（CPU 剖析显示主要时间为等待 IndexedDB，每行多次独立事务读取），页面测试等待时间放宽，读取缓存在批次 127 处理。
- 核心 93 项与全部 72 个 record／json-record 浏览器测试、prompt-phase2、prompt-phase2-acceptance、chat-error-retry、message-edit、storage-concurrency、storage-metadata-index、blank-conversation-create、settings-interaction、global-world-book-binding 浏览器回归串行运行全部通过；build:check 与 CRLF 检查通过。

## 112. 记录读取缓存（2026-10-26）

- 新增 record-read-cache-browser（直接加载 record-generation-store 模块，计数 IDBDatabase.transaction）：第二个读取者读取同代小记录 0 个事务、recordInfo 0 个事务；调用方改写命中或填充时得到的块不影响其他读取者；100 KiB 单块只缓存查找（第二次 1 个事务）；多块记录正确；缺失记录两次都报 RECORD_MISSING；继承上一代的新代覆盖一个键后，新代读到新值、旧代固定读取者仍读到旧值、继承键正确；暂存读取者两次读取各 1 个事务（不缓存查找）；160 个 60 KiB 记录超过 8 MiB 后最早的记录重新读取（1 个事务）且内容正确，最近的仍命中。
- 变异：缓存键不含代 id、缓存暂存查找、命中不复制、填充不复制、不淘汰、大块也缓存、查找事务不带首块均被捕获。
- 页面计时（record-storage-summaries 流程，加时间戳）：摘要提交后外壳刷新加窗格重新打开由约 10 秒降到 86 毫秒，其中显示准备与绘制由约 8.3 秒降到 48 毫秒。
- 零预算（lookupEntries 0、chunkBytes 0）时两次读取各 1 个事务；负数与非整数预算报 TypeError。
- 首轮回归：record-message-edit、record-display-macros 的中途取消依赖 entries 请求（命中缓存后不发生），改为关闭缓存后通过；record-storage-send 在窗格重新打开期间检查，改为等待空闲后连续 3 次通过。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及 prompt-phase2、prompt-phase2-acceptance、chat-error-retry、message-edit、storage-concurrency、storage-metadata-index、blank-conversation-create、settings-interaction、global-world-book-binding 串行通过（整轮 662 秒）；build:check 与 CRLF 检查通过。

## 113. 记录模式会话生命周期（2026-10-26）

- 新增 record-storage-conversations-browser（完整 index.html，记录模式新配置）：启动生成自动占位会话；在其中发送一轮后记录中有两条消息且不再视为占位；创建角色会话后该会话保留（只清理未使用的占位）；重命名后切回，窗格显示两条消息，记录中标题与 activeConvId 已保存；经确认对话框删除角色会话（断言对话框标题为删除确认，避免被错误提示挡住）；重新加载后状态为 current、只剩该会话、标题与消息保留且不视为占位；删除最后一个会话产生的占位在新建会话时被清理；通过记录提交获得消息并刷新外壳的占位会话保留；直接写入的旧版式会话（自动占位、占位标题、有消息）重新加载后保留；无页面错误。
- 首轮发现并修复：saveCurrentConversation 对无消息数组的外壳抛错；创建／切换会话清空容器摘掉窗格；窗格重新打开被取消时弹出“Record operation cancelled”提示。
- 变异：isPlaceholderConversation 忽略消息数、刷新不更新消息数、同步不记录新会话消息数、启动消息数全为 0、取消也报错、仍清空容器、saveCurrentConversation 不判断消息数组均被捕获（前三项最初漏检：先前测试中的会话都有非占位标题，补充占位标题有消息的两个场景后捕获）。
- 回归首轮：blank-conversation-create（核心，提取函数）缺少 clearLegacyMessageDom，加入提取列表；record-storage-actions 新建会话后窗格打开先于保存（Conversation not found），改为先保存后打开后通过。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及 prompt-phase2、prompt-phase2-acceptance、chat-error-retry、message-edit、storage-concurrency、storage-metadata-index、blank-conversation-create、settings-interaction、global-world-book-binding 串行通过（579 秒）；build:check 与 CRLF 检查通过。

## 114. 记录模式导入角色卡与会话角色编辑（2026-10-26）

- 新增 record-storage-editors-browser（完整 index.html，记录模式）：在自动空白会话中发送一轮后导入角色卡，新建会话（Imp + 开场白），原会话角色仍为空、消息不变；用户新建的空白会话（已保存、消息数 0）复用导入，记录中写入开场白，窗格显示开场白；未保存的新会话（消息数未知）导入时不复用；对有消息的会话直接调用 recordWriteGreetingIfEmpty 返回 false 且不改动；会话角色编辑器把有消息的会话角色改为 Eve 时不加开场白，把空会话设为 Fay 时写入开场白；重新加载后四个会话的角色与消息全部保留；无页面错误。
- 变异：导入以内存判断消息、导入不写开场白、编辑器不写开场白、写入不检查已存历史、未知数量当作空均被捕获。“编辑器以内存判断”未被捕获：误判时 recordWriteGreetingIfEmpty 会在提交修订上重新检查已存历史并拒绝写入，两层判断重叠，记录数据不会出错。
- character-world-book-link（核心，提取函数）加入 conversationHasMessages 后通过；character-editor-create、character-editor-image 通过。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式浏览器回归串行通过（597 秒）；build:check 与 CRLF 检查通过。

## 115. 记录模式扮演用户（2026-10-26）

- 新增 record-storage-impersonate-browser（完整 index.html，记录模式）：带开场白的角色会话发送一轮后，在输入框写提示“be brave”并点击扮演，回复填入输入框；扮演请求包含记录中的开场白、用户消息、回复、提示与扮演指令；记录中的历史不变；无页面错误。
- 变异：记录模式走旧 preparePromptAssembly、不传提示均被捕获。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式浏览器回归串行通过（660 秒）；build:check 与 CRLF 检查通过。

## 116. 记录模式收藏管理（2026-10-26）

- 新增 record-favorites-browser（差分）：7 组数据（标签与空白、system 行、超长与空正文、重复／空／失效收藏 id、数组正文、无收藏、群组发言者）分别交给旧 listConversationFavoriteEntries 与记录 readFavoriteEntries，id、行号、气泡序号、角色、发送者、预览逐项一致；预览预算超出报 RECORD_READ_BUDGET；无租约泄漏。
- 新增 record-storage-favorites-browser（完整 index.html，记录模式）：发送两轮后在窗格收藏两条消息，调用 updateFavoritesManagerButton 并保存外壳后记录中收藏仍在（复现并验证数据丢失修复）、徽标为 2；重新加载后仍在；收藏管理列出两条（发送者、气泡序号、去标签预览）；在管理器中取消一条后记录与徽标更新；追加 60 条使收藏移出最新窗口后跳转，窗格以该消息为窗口重新打开并闪烁；无页面错误。
- 变异：按内存剪除收藏、徽标按内存列表、列表按内存、管理器取消走旧路径、跳转不带 focusIndex、跳过跳转均被捕获（“跳转不带 focusIndex”在加入 60 条填充消息后捕获）。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式浏览器回归通过；prompt-phase2-acceptance、chat-error-retry、blank-conversation-create 在机器高负载（load average 约 6，整轮 2242 秒）下超时，空闲时单独重跑通过；build:check 与 CRLF 检查通过。

## 117. 记录模式会话内搜索（2026-10-26）

- 新增 record-search-browser（差分）：三个会话（标签与换行、system 行、长文本、无 id 而有 messageId、续写隐藏行、数组正文、空正文）上的 8 种查询（全部按顺序、无顺序时用全部键、当前会话、结果上限 3、顺序中含不存在的会话、无匹配、空查询、多词），旧 collectMessageSearchResults 与记录 searchMessages 的结果逐项一致；正文预算超出报 RECORD_READ_BUDGET；不安全键报 TypeError；无租约泄漏。
- 新增 record-storage-search-browser（完整 index.html，记录模式）：聊天视图中只搜当前会话，命中位于最新窗口之外的早期消息，点击后窗格以该消息为窗口打开并闪烁；卡片库视图中搜索全部会话，按会话顺序列出两条，点击另一会话的结果后切换会话并闪烁定位；无页面错误。
- 变异：记录模式走内存搜索、跳转走内存定位、当前范围改为全部会话均被捕获；“切换后再请求打开窗格”未被捕获，确认 loadConversation 已开始打开窗格，删去该冗余代码。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式浏览器回归串行通过（824 秒）；build:check 与 CRLF 检查通过。

## 118. 记录模式导出（2026-10-26）

- 新增 record-storage-export-browser（完整 index.html）：快照模式写入一个带角色、开场白、用户版本、长回复、摘要与收藏的会话（先规范化后保存，与应用加载后保存一致），用浏览器下载导出全量备份与单会话；切换到记录模式重新加载（迁移状态 migrated）后再次导出，两份全量备份与两份单会话导出除 exported_at 外完全相同；记录模式下 acquireFullBackupSource 的原生流字节与浏览器下载相同、validate 为真，且导出期间写协调器为 idle；无页面错误。
- 首轮发现 charactersMigrated 在记录导出中为 false（读取了内存字段名），已修复；未规范化数据的差异见计划 133 末尾。
- 变异：全量导出走内存、单会话导出走内存、忽略已存 charactersMigrated 均被捕获。record-backup-source 与 record-backup-source-browser 原有测试通过。
- 回归：核心首轮 3 项失败（android-export-download、android-export-protocol、multi-preset-library：单独提取 exportAllConversations 的测试找不到拆出的顶层 downloadFullBackupBlob，源码断言也要求 recordBackupMade 在函数内），改为 exportAllConversations 的内部函数后核心 93 项通过。全部 record／json-record／snapshot-record 浏览器测试与相关默认模式回归通过（728 秒）。
- multi-preset-library-browser 间歇性超时（删除最后一个预设后等待选项数为 1）：在本轮工作开始前的提交 6cf7ce0 上 4 次只过 1 次，各批次提交上结果也随机，属既有不稳定，不是本批引入。

## 119. 迁移后的记录规范化（2026-10-26）

- 新增 record-storage-normalize-browser（完整 index.html）：快照模式保存一个未规范化的会话（无版本、无 stage、第二阶段回复、旧版摘要），并以快照模式导出全量备份；切换到记录模式重新加载后迁移状态为 migrated 且 normalized，根上标记为 1；记录中的会话与页面对同一会话执行 normalizeConversation＋syncActiveResponseVersion 的结果一致（新生成的 id 与时间戳掩码后比对，下划线开头的运行时字段除外）；记录模式导出与快照模式导出（同样掩码）一致；再次启动状态为 current、不再规范化，记录不变；无页面错误。
- 首轮差异：父回复版本中关联的第二阶段快照缺少其自身的版本字段（页面导出前的同步会带上），加入 syncActiveVersions 后一致。
- 变异：不执行规范化、不同步活动版本、忽略标记、关联快照不带版本均被捕获。
- record-application-browser 首轮失败：新建空应用后规范化又发布了一代且未带 writerId；改为种子直接写入标记、规范化暂存带 writerId 后通过。record-message-history、record-backup-settings、snapshot-record-migration 浏览器测试通过。
- 未覆盖：从非 IndexedDB 来源（OPFS／localStorage）导入后重开应用的路径没有页面测试。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式回归通过（884 秒）。record-state-sync-browser 比对整个已存根，新种子带的 recordNormalizationVersion 标记属存储内部字段，与 lastSaved 一样在比对时剔除（同时修正差异格式化遇到缺失键时的崩溃）后通过。

## 120. 记录模式全量备份导入恢复（2026-10-26）

- 新增 record-storage-restore-browser（完整 index.html，两个独立配置）：快照应用保存相同的本地数据（会话 local1、卡片 ada、世界书 wl），一个配置保持快照模式，另一个切换到记录模式（迁移）；导入同一份备份（新会话 restored，未规范化且含第二阶段回复；与本地同 id 的会话；无消息的无效会话；新卡片与同名卡片；新世界书；含 API 密钥与新全局正则的设置），按相同顺序回答四个对话框（恢复设置是、API 密钥否、全局正则是、稍后重载）。两边看到的问题相同；内存中的会话顺序、卡片、世界书、上下文长度相同，API 密钥未恢复、接受的设置已生效；记录模式下导入的会话消息不进入内存；两边随后导出的全量备份在掩码生成的 id、人设 id、时间戳与运行时字段后完全相同；无页面错误。
- 首轮差异仅为各配置自行生成的人设 id、预设库时间戳、快照导出带出的 _lastRenderedVisibleCount，以及夹具直接写入 userName 后记录模式重新加载由人设推导出不同用户名（夹具问题，已去掉）。
- 变异：记录模式仍整体解析文件、恢复后不刷新内存、忽略全局正则选择、不同步活动版本、总是恢复 API 密钥均被捕获（最后一项在加入内存 apiKey 断言后捕获）。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式回归串行通过（803 秒）；build:check 与 CRLF 检查通过。

## 121. 记录模式 APK 验收：原 1.125 GiB 样本（2026-10-26）

环境：`Pixel_7_Android_15` AVD，`-memory 4096 -read-only -no-snapshot -no-window -no-audio`；Android 15，WebView 124.0.6367.219，`/data` 剩余约 7.8 GiB。APK：`.backuptest` debug 1.2.7／178，当前工作区源码（含本批修复）构建，SHA-256 `e126b40f…1d1805`（修复前用于空库恢复与首次导出的构建为 `af8237b2…c513be`，两者只差本批两处修复）。样本 `/tmp/ot-apk-huge-input.json`，1,208,088,293 字节，SHA-256 `8e0d8730e45e62aa5005be109cc1e8d410562fbb2357f44a4332a2cba9c8f5ee`。

| 步骤 | 结果 | 用时 | JS 堆峰值 | 进程 PSS 峰值 |
| --- | --- | --- | --- | --- |
| 空库正式恢复（系统选择器，接受设置） | “恢复完成”：对话新增 3、角色卡 1、世界书 1，设置已覆盖；无页面错误，logcat 无 OOM | 417 秒（读取约 182 秒） | 17.9 MiB | 127.7 MiB |
| 强制停止后重启 | 外壳状态读取 21,880 字节，迁移状态 current，4 个会话 | — | — | — |
| 重启后导出（原生流） | 1,208,092,546 字节，SHA-256 `992b566a…f504`；385 条消息、192 个回复副本、193 个用户版本、会话顺序与 model 全部一致 | 96 秒；首字节 1.8 秒，主线程最大间隔 115 ms | 21.2 MiB | 126.3 MiB |
| 编辑大对话最后一条回复（真实列表与窗格） | 打开会话 12.1 秒，保存 3.4 秒 | — | — | — |
| 重启后再导出 | 1,201,801,311 字节；被编辑回复及其活动副本为新文本，其余 384 条不变 | 71 秒 | 19.5 MiB | 124.3 MiB |
| 合并恢复（seed-merge 本机数据先迁移，拒绝设置） | “恢复完成”：对话新增 1、本机已有 2（保留本机），角色卡与世界书保留本机，设置保留本机；logcat 无 OOM | 186 秒 | 16.8 MiB | 124.7 MiB |
| 重启后导出 | 604,049,630 字节；顺序 apk-large-1, apk-control, apk-large-0, apk-local-only，195 条消息、96 个回复副本、99 个用户版本，本机冲突内容与 Local user／local-model 保留 | 36 秒 | 18.5 MiB | — |

对照第 33 节：同一环境下快照模式恢复在接受设置后约 980 MiB 堆时 V8 OOM。

- 首次 record-edit 发现大会话无法打开（MVU source scan budget exceeded），修复后重测通过；修复前的空库恢复与首次导出不经过该路径。
- 空库恢复后重启，设置规范化会按当前人设覆盖 userName（设备已有的默认人设 User），这与快照模式重启后的行为相同；原 verify 不重启直接读快照，故核对脚本对空库恢复只检查 model，合并时检查本机人设 Local user。
- 原始报告：`/tmp/ot-apk-huge-{record-on-record,restore-record,export-record,record-edit-record,export-record-edited,record-on-record-merge,merge-record,export-record-merged}.json`，原生日志 `/tmp/ot-apk-huge-{restore,merge,export}-record-native.log`，导出文件 `/tmp/ot-apk-huge-record-export{,-edited,-merged}.json`。
- 未测：4 GB 级真机、低内存配置与其他 WebView 版本。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及 prompt-phase2、message-edit、storage-concurrency、blank-conversation-create、settings-interaction、streaming-backup-button 通过（752 秒）；build:check 与 CRLF 检查通过。两处 index.html 修复没有新增浏览器测试，证据为本节 APK 运行。

## 122. 记录模式提示词预览（2026-10-26）

- 新增 record-storage-prompt-viewer-browser（完整 index.html）：快照模式保存一个带角色、第二阶段回复、开启两阶段与最近上下文、上下文长度 3 的会话，打开提示词预览读取第一阶段与第二阶段的正文与诊断；迁移到记录模式后再次读取，两者完全相同，且包含最新的用户消息与最新主回复；无页面错误。
- 变异：记录模式仍走内存预览、第二阶段取最早而非最新的主回复均被捕获。上次实际发送模式的对比与此共用计划，未单独测试。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式回归通过（806 秒）；build:check 与 CRLF 检查通过。

## 123. 记录模式复制会话、启动开场白与图片消息（2026-10-26）

- 新增 record-storage-copies-browser（完整 index.html，ComfyUI 服务器由路由模拟）：快照模式与记录模式各运行一次相同的会话（角色、开场白、带用户版本的提问、回复）：生成图片时两边请求的工作流相同，正向提示词为“Ada: A quiet harbour at dawn”（取最新回复）；图片消息保存后，记录中的历史与快照模式历史经 normalizeConversation／syncActiveResponseVersion 后的结果一致（掩码生成的 id 与时间）；复制会话后新会话位于顺序最前、标题相同、id 字段为新 id，副本的历史与原会话一致。另一场景：快照模式保存一个有角色但无消息的会话，迁移到记录模式启动后，记录中写入开场白；无页面错误。
- 变异：复制走内存、复制后不刷新外壳（外壳保存覆盖副本）、图片消息写入内存、图片消息不关联用户版本、启动开场白只写内存均被捕获。backup-image-generation（核心）通过。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式回归通过（828 秒）；build:check 与 CRLF 检查通过。

## 124. 记录窗格的复制与朗读（2026-10-26）

- 新增 record-storage-copy-speech-browser（完整 index.html，记录模式，授予剪贴板权限，speechSynthesis.speak 由初始化脚本截获）：复制一条约 9 KB、只存在于记录中的回复，剪贴板为完整正文；标记生成中后仍可复制用户消息并朗读该回复；无页面错误。
- 变异：读取错行、生成中拦截、朗读改读内存均被捕获（最后一项最初漏检：开场白同时在内存外壳中，改为朗读只在记录中的回复后捕获）。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式回归通过（770 秒）；build:check 与 CRLF 检查通过。

## 125. 安卓默认记录存储与旧库升级迁移（2026-10-26）

- 新增 record-storage-default-browser：安卓外壳无开关时为记录存储（数据库 schema 3），开关 '0' 时为快照存储（schema 2）；浏览器无开关时为快照存储，开关 '1' 时为记录存储。变异：一律开启、忽略 '0' 均被捕获。
- APK（同计划 136 的环境；SHA-256 前缀 `9bb4877c`）：清空 → snapshot-only → seed large（576 MiB 级旧库：2 个对话 × 48 轮，回复约 1 Mi 字符并带版本副本）→ record-default。修复前：去掉开关后的首次启动在迁移中 V8 OOM（logcat `Reached heap limit`），页面崩溃。修复后：迁移状态 migrated，外壳状态读取 21,573 字节，logcat 无 OOM；强制停止后重启状态 current；导出 604,048,982 字节，193 条消息、96 个回复副本、97 个用户版本、会话顺序与设置逐条一致；导出 36 秒，JS 堆峰值 16.9 MiB。
- seed huge（约 1.15 GiB）在快照模式下由页面一次写入时渲染进程崩溃，与第 33 节 /tmp/ot-apk-huge-seed* 的既有失败相同：快照模式本身无法写入该规模的库，故升级迁移以 large 验收；huge 已在计划 136 经正式恢复入口验收。
- 原始报告：`/tmp/ot-apk-large-{snapshot-only,seed,record-default,export}-default.json`，原生日志 `/tmp/ot-apk-large-default-native.log`，导出 `/tmp/ot-apk-large-default-export.json`。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关默认模式回归通过（783 秒）；build:check 与 CRLF 检查通过。

## 126. 记录模式保存中断回复（2026-10-26）

- 新增 record-storage-partial-browser（完整 index.html，独立 Node 服务器在流式输出一段后断开连接）：快照模式与记录模式各运行一次：发送后只收到“Partial reply”即断开，保存为 incomplete 回复；重新生成只收到“Second partial”即断开，回复变为第二个 incomplete 版本；再次重新生成在任何输出前网络失败，回复恢复为“Second partial”。三步之后记录中的历史与快照模式历史（经 normalizeConversation／syncActiveResponseVersion）掩码后完全一致；快照模式出错后的重试提示在测试中选择取消；无页面错误。
- 首轮差异：保存的部分回复缺少说话人（旧版取流式气泡标签），已补。
- 变异：不保存部分文本、不设说话人、无文本时不恢复均被捕获。
- 回归（批次 141 提交前）：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关回归通过（800 秒）。

## 127. 记录模式请求失败后的重试提示（2026-10-26）

- 新增 record-storage-retry-browser（完整 index.html，独立 Node 服务器按队列返回中断流、连接失败或完整回复）：快照模式与记录模式各运行一次：发送后只收到“Partial reply”即断开，重试提示的文本两种模式一致，选择重试后回复变为“Retried reply”，第一个版本保留“Partial reply”；第二次发送在任何输出前网络失败，重试后得到“Fresh reply”且没有多余消息；对第 4 条重新生成时网络失败，关闭重试提示后回复恢复为“Fresh reply”。三步后的历史与快照模式掩码后一致；无页面错误。
- 变异：不提供重试、部分回复重试时重新发送而非重新生成、同时弹出错误提示、发送不提供重试操作、按 id 查找失败均被捕获。
- 首轮回归：record-storage-actions 超时，原因是重新生成操作等待重试提示的回答，窗格一直忙碌；改为操作结束后再显示提示且不等待（同旧版）。该测试原先点击错误提示的最后一个按钮，现为重试提示，改为点击“关闭”（快照模式同样显示重试提示）。

## 128. 记录模式续写失败后的重试提示（2026-10-26）

- 新增 record-storage-continue-retry-browser（完整 index.html，独立 Node 服务器）：快照模式与记录模式各运行一次：发送得到“Original”；续写只收到“ tail”即断开，重试提示文本两种模式一致，重试后回复为“Original more”，版本依次为“Original”“Original tail”“Original more”；续写在任何输出前网络失败，重试后为“Original more again”；再次失败并关闭提示后回复不变。三步后的历史与快照模式掩码后一致；无页面错误。
- 首轮差异：用普通版本切换回到原文会递增回复的 summaryRevision（旧版重置正文不递增），新增 restart 选项后一致。
- 变异：不提供重试、重试前不切回原文、忽略 restart、同时弹出错误提示均被捕获。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关回归通过（735 秒）；build:check 与 CRLF 检查通过。

## 129. 记录模式启动时恢复中断的生成（2026-10-27）

- 新增 record-storage-draft-recovery-browser（完整 index.html，独立 Node 服务器按队列返回完整回复或只发送一段后保持连接）：快照模式与记录模式各运行一次，每步在草稿库出现流式文本后关闭页面，再以新页面启动：发送时关闭，“Cut off”恢复为 incomplete 回复；重新生成时关闭，原回复放回原位，草稿“Regenerated cut”追加为新回复；续写时关闭，“ and more”并入该回复；再放入一个带已保存回复 generationId 的草稿和一个与最后回复正文相同的草稿，重启后历史不变。四步后的历史与快照模式掩码后一致，每步后草稿库为空；无页面错误。
- 测试首轮：页面内异步谓词在 waitForFunction 中返回 Promise（恒为真），改为在 Node 端轮询草稿库；重启后 API 密钥不在保存的状态中，测试每次打开页面重新设置。
- 变异：不在启动时恢复、不恢复待定的重新生成、恢复后不删除草稿、保存回复时不写 generationId、不核对 generationId、不核对最后回复正文、不恢复续写草稿、保存后不删除草稿、恢复的回复不标记 incomplete，均被捕获。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关回归通过（772 秒）；build:check 与 CRLF 检查通过。

## 130. 无 MVU 会话的空状态证据延续（2026-10-27）

- 新增 record-mvu-empty-carry-browser（打包的记录应用与真实 MVU 解释器；会话含约 720 KB 的回复，统计读取该正文分块的次数）：首次初始化扫描；未修改时再次初始化不读取长正文；追加无标记消息、修改 updated、消息 incomplete、其他会话、activeConvId、conversationOrder、settings.lang 与角色库后不再扫描，只读窗口可直接读取空变量；在同一历史内复制正文后不再扫描；从版本历史复制正文、修改 settings.globalWorldBookIds、写入 worldBooks、替换角色卡、从待定重新生成复制整行、修改会话 name（未列入不扫描字段，保守处理）后均清除证据并重新扫描；新消息带 UpdateVariable 时初始化 MVU；reload 后证据失效。
- 原有 record-mvu-empty-state（修订失效、固定窗口、重启、后续真实初始化）通过；其“后续修订使证据失效”一步原用 settings.lang，该键扫描不读取，现改为 settings.globalWorldBookIds。
- 变异：不延续证据、初始化不使用证据、所有编辑都保留证据、不检测字面标记、复制一律保留、正文视为不扫描字段、会话外写入保留证据、会话卡片字段保留证据、不保留未扫描的顶层项、全局世界书 ID 保留证据、worldBooks 保留证据，均被捕获。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关回归通过（879 秒）；build:check 与 CRLF 检查通过。

## 131. 空 MVU 证据在 APK 上的延续（2026-10-27）

- record-mvu-empty-carry 增加每轮外壳保存会写的 _wiBudgetWarning 与 title；“未列入的会话字段清除证据”一步改用 worldBookIds（name 已确认不被扫描）。另加 _historyScrollHandler。变异：去掉 _wiBudgetWarning、去掉 title、去掉 _historyScrollHandler，均被捕获。
- 本机诊断（在临时副本中记录证据清除原因）：修复前发送后出现 drop `_wiBudgetWarning`，在会话间切换时出现 drop `_historyScrollHandler`；补入后发送、编辑、切换和切回全部直接使用证据，只有每个会话的首次打开扫描（手机视口经抽屉切换 6 次，每次约 1,000 次分块读取、约 1 秒，无增长）。
- APK：Android 15 模拟器（Pixel_7_Android_15，本轮启动未像验证 121 那样指定 -memory 4096，按 AVD 默认配置运行，MemTotal 2,531,992 kB，即低内存配置），WebView 已被系统自动更新为 155.0.8059.46（之前的验收为 124；更新过程中曾强制结束测试应用一次，重做）。清空应用数据后以记录存储默认路径经正式恢复入口导入 576 MiB 样本（/tmp/ot-apk-large-backup.json，3 个对话），再运行 record-edit large。修复后的诊断构建（带 [carry] 日志）：新启动时每个会话扫描一次（apk-large-0、apk-large-1），之后四轮编辑与切换中初始化均直接返回（日志只有 shortcut），无 drop／clear。新启动首次打开 6.3 秒（分块读取 4,750），切回已编辑会话 4.3 秒（1,620）。
- APK 交替打开两个大会话（重启应用后，日志显示每个会话首次打开扫描一次，之后均直接使用证据）：首次打开 20.9／22.6 秒（5,390／5,719 次分块读取），之后 9.1、9.7、12.5、14.0 秒（1,650、2,098、2,795、3,092 次）；即每次免去约 3,500 次分块读取的标记扫描。
- 观察（已在验证 132 定位并修复：自动总结检查）：在 APK 上，同一会话进程内每次打开的分块读取与耗时持续增长（另一轮 652→3,888 次、2.7→13.8 秒；另有一次 32 秒），而初始化均已直接返回；桌面 Chromium 中以相同代码、手机视口和抽屉操作复现时无增长。读取栈止于记录正文的异步窗口迭代，未定位调用方。这是记录窗格／显示在设备上的独立性能问题，需要单独排查。正式（无日志）构建 SHA-256 `ff5b410c…`；报告 `/tmp/ot-apk-large-{restore-record146,record-edit-record146-*,record-edit-diag*}.json`。
- 回归：核心 93 项与全部 record／json-record／snapshot-record 浏览器测试及相关回归通过（1,007 秒）；补入 _historyScrollHandler 后，record-mvu-empty-carry、record-mvu-empty-state 与全部 record-storage 页面测试复跑通过；build:check 与 CRLF 检查通过。APK 报告 `/tmp/ot-apk-large-{restore-record146,record-edit-record146-*,record-edit-diag*}.json`。

## 132. 自动总结检查的重复读取（2026-10-27）

- 新增 record-summary-info-cache-browser（打包记录应用，含约 750 KB 正文的会话，统计读取该正文分块）：首次概况读取长正文；同一 head 的新窗口再读概况与准备总结请求均不读取，结果一致；另一会话单独读取；修改一条消息后新 head 重新读取，且该消息的修订值变化、其他消息不变；新 head 第二次不再读取。变异：关闭缓存、范围不含 head、范围不含会话键且不核对消息 id、窗口不传会话键，均被捕获。
- 新增 record-storage-auto-summary-browser（完整页面，快照与记录模式）：开启自动总结、没有 API 配置时两次 autoSummarize 的警告首行与快照模式一致；新会话保存后的自动检查读取一次历史，之后两次检查读取长正文 0 次。变异：去掉无 API 跳过、去掉缓存，均被捕获。record-summaries 的函数提取列表加入 getSummaryApiConfig。
- APK（同验证 131 的模拟器、576 MiB 恢复库，重启应用后交替打开两个大会话）：首次打开 5.6／5.6 秒（3,962／3,946 次分块读取；修复前 20.9／22.6 秒），之后 1.4、2.4、1.7、1.8 秒（1,552–2,147 次；修复前 9.1–14.0 秒且持续增长），不再增长。
- 回归：核心 93 项、全部 record／json-record／snapshot-record 浏览器测试、相关回归及 reasoning-effort、summary-prompt-style、summary-request-params 通过（852 秒）；build:check 与 CRLF 检查通过。

## 133. 总结修订缓存按消息记录标识（2026-10-27）

- record-summary-info-cache 改为：修改另一条消息后只重读该消息（长正文不再读取，且被改消息的修订值变化、其他不变）；写入 activeConvId 产生新 head 后不再读取；修改长消息本身后重新读取。变异：不返回标识、从不写入缓存，均被捕获。
- 新增 record-summary-identity-browser（直接加载 src 模块）：两个数据库分别以相同结构、不同文本暂存树并发布，消息节点键相同，recordIdentity 不同，总结请求的修订值不同。变异：以节点键作为标识，被捕获（证实不同暂存会复用节点键）。
- APK（同验证 131 的低内存模拟器与 576 MiB 恢复库，重启应用后交替打开两个大会话）：首次打开 25.3 秒（含启动后的 MVU 扫描与首次总结读取，8,226 次分块读取）与 5.4 秒（3,952 次），之后 1.45、1.39、1.34、1.44 秒，每次只有 30–39 次分块读取（批次 148 为 1,552–2,147 次）。
- 回归：核心 93 项、全部 record／json-record／snapshot-record 浏览器测试、相关回归及 summary 相关测试通过（841 秒）；build:check 与 CRLF 检查通过。

## 134. 低内存与第二系统镜像的 1.125 GiB 往返（2026-10-27）

样本 `/tmp/ot-apk-huge-input.json`（1,208,088,293 字节，SHA-256 `8e0d8730…`），APK 为批次 149 构建；每台先清空应用数据，经系统文件选择器恢复（接受设置），强制停止并重新启动后经原生流导出，再拉回文件用 verify-android-backup-export 逐条核对。

| 配置 | 恢复 | 重启后导出 | 核对 |
| --- | --- | --- | --- |
| Pixel_7_Android_15：Android 15，MemTotal 2,531,992 kB，WebView 155.0.8059.46 | 295 秒；JS 堆峰值 17.2 MiB，应用 PSS 峰值 205.7 MiB | 1,208,092,546 字节，53 秒；堆 20.4 MiB，PSS 176.1 MiB，主线程心跳最大间隔 105.8 ms | 385 条消息、192 个回复副本、193 个用户版本，顺序 apk-control、apk-large-0、apk-large-1，设置一致 |
| Pixel_7：Android 17（API 37），16 KB 页面，MemTotal 4,061,984 kB，WebView 149.0.7827.5 | 260 秒；堆 17.9 MiB，PSS 188.1 MiB | 1,208,092,546 字节，55 秒；堆 18.8 MiB，PSS 157.3 MiB，最大间隔 105.2 ms | 同上 |

- 两台 logcat 均无 `Reached heap limit`／渲染进程崩溃；无页面错误或控制台错误。对照第 33 节，快照模式在 4 GiB 模拟器上恢复该样本即 V8 OOM。
- API 37 首次运行在选择器中找不到 Downloads/OpenTavern（新设备未导出过，样本在 Downloads 根目录），harness 改为仅在输入位于该目录时进入，重做通过。
- 报告：`/tmp/ot-apk-huge-{restore,export}-{lowmem,api37}.json`，导出文件 `/tmp/ot-apk-huge-export-{lowmem,api37}-file.json`。
- 仍未覆盖：4 GB 级真机、更高内存真机（本机没有物理设备）。
