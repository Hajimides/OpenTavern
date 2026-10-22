# Android 大存档流式备份交接

更新时间：2026-10-23，Asia/Hong_Kong。

## 1. 接手前先读

用户目标是解除 APK 完整备份受固定总大小上限阻碍的问题，完成计划中全部必要阶段，并在每批修改后先做本地提交。用户曾要求交接后暂停；**2026-10-23 用户已明确“继续实现”，暂停要求现已解除。** 本文第 3—7 节保留最初交接的技术背景；恢复实施后的最新状态见本文第 9 节、计划第 23—42 节和验证记录第 8—27 节；本文第 10 节覆盖第 9 节之后的更新。

当前功能尚未交付完成，不能宣布 APK 的完整备份大小限制已经解除：原生新协议及测试已具备，但完整备份按钮仍使用旧 Blob 路径，流式模块与受校验来源现已打包接入页面，但尚未切换完整备份按钮。恢复仍组装完整对象，持久化仍是整库 main 记录。

工作目录：`/Users/joelau/Documents/GitHub/OpenTavern`。

必读文档：

- [实施计划](android-streaming-full-backup-plan.md)：原始要求、P0—P6 退出条件以及第 15—37 节实施记录。
- [验证记录](android-streaming-backup-validation.md)：已执行命令、样本、测量结果与没有覆盖的场景。
- 本文提供交接时的当前状态；计划早期章节中的“尚未实施／未提交”是当时记录，不代表当前状态。

## 2. Git 状态与提交

- 分支：`codex/android-streaming-full-backup`。
- 与本地 main 的共同基线：`c210addaf8400206d350992fcafabfb624ce6762`，PR #27 合并提交。
- 当前最后一笔代码提交：`c8709e4`。第 9 节是 `17ddb9d` 时的交接点，第 10 节为最新接续；本文随后单独提交。下表 `2763036` 及以前属于最初交接的历史提交。
- 未推送、未创建 PR、未修改版本号、未发布正式 APK；用户只授权本地提交。
- 交接前已提交全部本任务代码修改。现有未跟踪角色卡、图片和其他文档保持原样，没有纳入本任务提交。

| 提交 | 内容 |
| --- | --- |
| `deba04b` | 流式 JSON 生产者、原生 v4 未知长度协议、桥接及测试、实施计划 |
| `efb441d` | 原生备份任务控制器：租约、背压、取消、最终保存、无法确认结果 |
| `dfe312c` | 恢复解析从整实体细化到标量／键，300 MiB 单对话诊断 |
| `3ee87ff` | 导出端按实际 JSON UTF-8 字节执行单字段预算，异常取消测试 |
| `75e7225` | 真实 Android 原生 520 MiB 写盘、Downloads 读回与异常测试 |
| `91ded99` | 未封存会话跨进程中断恢复测试 |
| `bdfb4cc` | 回复版本归一化复用不可变文本；两类一致性快照资源诊断 |
| `2763036` | IndexedDB 元数据索引，正常 revision 检查不再读取整库 |

保留的未跟踪文件包括 `Hessa_Moonlit.*.card.json`、`moonlit-corgi-ritual*.jpg`、其他中文角色卡，以及 `docs/PROJECT_GUIDE.md`、`docs/android-large-backup-export-import-plan.md`、旧改进／存储／输入法方案和协作者约定等。接手时重新查看 `git status`，只暂存当前任务文件，不能使用清理或重置处理这些文件。

## 3. 已实现的代码

### 3.1 前端生产者与任务控制器

`src/full-backup-stream.mjs`：

- 按容器、基本值和 4096 个 UTF-16 单元的字符串窗口生成 UTF-8，不对整实体或大字符串调用 JSON.stringify。
- 默认最大块 240 KiB，每次 append 完成后才生成／发送后续数据；校验 ACK 的 writtenBytes，支持取消与让出主线程。
- 保留 JSON 转义、Unicode、replacer、空洞及省略语义，拒绝循环、BigInt 和超深嵌套。
- 默认深度 256；单标量／键预算 256 MiB，包括 JSON 引号与转义的实际 UTF-8 字节；对话／集合没有此累计上限。
- 超限错误为 `EXPORT_ENTRY_TOO_LARGE`，包含路径及预算。不要误解为所有文件大小已不受运行时限制。

`src/native-backup-task.mjs`：

- 能力协商要求 protocolVersion >= 4、streamExportVersion = 1，以及完整方法集和合法块大小；不支持时由调用方选择旧路径。
- 必须传入 `acquireSource`，返回 `{ data, validate, release }`。控制器自身不读取或保护页面 state。
- 正常生成、确认 revision 后释放源租约；在 finish 前持久化待确认记录；仅已确认保存成功才返回成功结果。
- 超时或状态不明时保留待确认记录；取消不覆盖已提交成功；序列化／传输失败会取消临时会话。

**这两个模块仍未被 `scripts/build-single-html.mjs` 打包，未接到 `exportAllConversations()`。不能直接把实时 state 作为 data 传入。**

### 3.2 原生 P2

主要文件为 `mobile/android/app/src/main/java/com/hajimides/opentavern/` 下的 `ExportProtocol`、`ExportSession`、`ExportJournal`、`OtAndroidBridge`、`MainActivity`，以及 `mobile/scripts/ot-android-bootstrap.js`。

- 协议 v4 新增 beginStreamExport／finishStreamExport，未知长度会话不应用旧的 512 MiB 总量门槛。旧接口保留旧限制。
- 追加前检查 Base64 长度、解码后块大小、偏移、安全整数及溢出；流式传输按 4 MiB 或 1 秒间隔检查空间。
- finish 检查最终字节计数、文件长度和关闭结果，先同步持久化封存大小，再允许保存目标。
- 未封存会话不能保存或登记目标；日志兼容旧记录。未知／损坏流式记录如带目标，保守保留为无法确认。
- 原有 Downloads、SAF、取消、提交点及恢复流程继续复用。

### 3.3 恢复和归一化

`index.html` 的 `createFullBackupParser()` 已改为容器栈逐层重组，只捕获标量／键片段，不再整条对话一次 JSON.parse。默认 256 MiB 标量预算和 256 层深度；路径错误、严格 JSON 语法、重复键、自有 `__proto__`、损坏输入等有回归。

此读取器已经用于实际恢复入口，但最终仍返回完整 JS 对象，没有消息记录化、staging generation 或懒加载。

`cloneJsonData()` 对字符串直接返回，避免在回复版本归一化中复制不可变的大文本；其他值保持原有复制逻辑，嵌套可变元数据的隔离仍受测试保护。

### 3.4 最新的 IndexedDB 变更：特别注意

- `OpenTavernSnapshotDB` 从 schema 1 升至 **schema 2**。
- 在 snapshots 创建 `storage-meta-v1` 复合索引，包含 storageMetaVersion、generationId、revision、writerId、commitId。
- readMeta、saveAll 的 CAS、clear 的 CAS 通过 key cursor 读取正常记录的 metadata，不读取完整 main 值。索引与直接 put/delete 自动保持事务一致。
- 缺少完整索引字段的旧记录仍回退读取 main；不将不完整元数据当成空库。此兼容路径尚有整库读取开销。
- 阻塞 open 被拒绝后，迟到的升级会中止，迟到连接会关闭。
- **main 存档数据格式没有迁移为记录库。索引优化不等于完成 P5。**

兼容风险：schema 2 升级后，显式以版本 1 打开的旧页面／旧 APK 会收到 VersionError。已验证旧连接关闭、旧代码不能重新打开写连接；尚未验证 Android 覆盖升级、旧 APK 错误提示或 Safari。不能承诺直接降级 APK 能读取同一数据库；回退应采用兼容 schema 2 的修复版本。正式上线前必须覆盖升级保留数据验收。

## 4. 验证证据及范围

| 检查 | 当前证据 | 不证明什么 |
| --- | --- | --- |
| 核心测试 | 70 项通过，0 跳过、0 失败 | 不代替设备或完整浏览器套件 |
| build:check、差异格式检查 | 通过；index.html 保持 CRLF | 不证明 APK 内 assets 已同步 |
| metadata-index 浏览器专项 | schema 1 的 64 MiB 数据升级保留；禁止 main.get 时正常读 metadata／CAS／clear 通过；并发、abort、外部写、旧记录、阻塞升级通过 | 尚无 Android WebView／Safari 证据 |
| storage-concurrency-browser | 真实页面跨标签保存、恢复、旧数据升级、清空保护通过 | 未覆盖任意故障或所有设备 |
| full-backup-restore-browser | 真实页面既有恢复、设置确认和刷新选择行为通过 | 未包含 300 MiB 或 520 MiB 页面恢复 |
| JVM | 最近测试报告合计 52 项，0 失败、0 错误：导出相关 51 + 模板 1 | 大尺寸计数用例本身不写出大文件 |
| 原生 instrumentation | 3 项通过：545,341,527 字节真实保存读回哈希一致、取消、错误最终大小 | 合成 JSON 直接调用原生接口，绕过 WebView／页面按钮，不是完整存档恢复 |
| 跨进程 instrumentation | seed／verify 各 1 项通过：3,194,880 字节未封存文件，经新 PID 恢复为 EXPORT_INTERRUPTED 并删除临时文件 | 未覆盖封存后复制中断、发布与终态之间中断、SAF、磁盘耗尽 |
| 300 MiB 单对话诊断 | Node 三次解析成功，重导出哈希一致；旧解析器对同一样本拒绝 | 未覆盖整库合并、持久化和重启 |

Android 测试环境为只读 `Pixel_7_Android_15` AVD，Android 15 / API 35 / arm64-v8a。使用 `-PbackupInstrumentation=true` 编译独立 `.backuptest` 包，未使用日常应用的数据目录。测试输出已删除，模拟器已关闭，交接时没有继续运行的设备测试。

最近 debug APK 是隔离测试用途，未打正式包，未执行本轮前端修改的 cap:sync，不能拿现有 build/outputs APK 当作包含当前全部修改的用户交付件。Android 版本仍为 1.2.7 / versionCode 178。

Gradle connectedDebugAndroidTest 曾停留在调度阶段，已停止，改用 adb 安装生成 APK 后执行 AndroidJUnitRunner。**不得把直接 runner 成功写成 connectedDebugAndroidTest 成功。**

## 5. 快照方案的测量结论

已有 `preparePersistableSnapshot()` 只复制容器、复用不可变字符串；资源诊断验证了快照与后续原状态修改隔离。但两种形状差异大：

- 630,624,136 字节、9,600 条大文本消息：Node 同步捕获约 10 ms，新增保留堆约 6.6 MiB。
- 33,400,136 字节、200,000 条短消息及嵌套容器：捕获约 222 ms，新增保留堆约 136 MiB。

因此没有批准使用整库容器复制替代原定只读窗口。不要因为大文本样本表现好就忽略对象密集样本。该函数对循环／特殊对象的语义也不等同于导出器，不可直接作为通用稳定导出源上线。

## 6. 各阶段剩余工作与恢复后的顺序

| 阶段 | 状态 | 剩余必要工作 |
| --- | --- | --- |
| P0 | 部分完成 | 写入口审计已有清单，仍需收口；缺用户实际样本、机型／WebView、完整性能基线 |
| P1 | 未完成 | 可靠源数据一致性窗口、所有修改入口与异步结果协调、设置只读过滤、分批准备、租约失败释放、跨页面 revision 校验；生产者已有 |
| P2 | 协议实现与规定基础测试已有，设备证据部分完成 | 原生更多中断场景、SAF、低磁盘及真实 WebView 传输验收 |
| P3 | 未接入 | 构建内联模块、能力路由、完整备份按钮、未知总量进度、取消、三语错误、旧协议安全回退；真实页面导出超过 512 MiB |
| P4 | 未完成 | 目标设备空库／合并恢复、持久化、重启、覆盖安装、低内存与高内存真机资源验证 |
| P5 | 逐标量读取已实现，其余按测量触发 | 若整库对象、保存、启动失败，必须实施记录化存储、稳定 generation 和合并 staging；不得只新增 staging 表仍全库加载就宣称完成 |
| P6 | 尚无充分依据启用 | 按完整链路测量决定目标直写／压缩；单次模拟器复制耗时不构成全局判断 |

用户恢复后建议首先解决 P1，而不是直接接通按钮：

1. 重新核对分支、工作区、本文及计划，保留现有提交和未跟踪文件。
2. 审计并协调归一化、活动回复同步、persistState／预设提交、导入队列、聊天生成／编辑／重试、摘要／图片结果、角色卡／世界书、文件与设置异步回调、Frontend RPC、跨页面存储提交。不能只禁用 UI。
3. 实现租约的获取／校验／释放及延迟任务恢复，并用竞争、取消、异常、重入测试证明源数据稳定；已有元数据索引可避免正常 revision 查询整库复制。
4. 若无法证明全部实时写入路径可协调，按计划细化版本化存储方案；不能用未经目标环境测量的整库复制掩盖问题。
5. 数据源可靠后接入现有任务控制器，补三语文案和真实页面测试，再做 cap:sync、APK 实测和完整往返。

禁止将“原生能保存 520 MiB”“读取器能解析 300 MiB”合并推断成“用户的完整备份已经可导出并恢复”。完整目标仍以实施计划第 13 节六项完成定义为准。

## 7. 接手命令与环境

Node：26.8.1。JDK：`/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`。SDK：`/Users/joelau/Library/Android/sdk`。

仓库根目录：

```sh
git status --short
git log -10 --oneline
npm run test:core
npm run build:check
node tests/storage-metadata-index-browser.test.mjs
node tests/storage-concurrency-browser.test.mjs
node tests/full-backup-restore-browser.test.mjs
git -c core.whitespace=cr-at-eol diff --check
```

资源诊断：

```sh
node --expose-gc --max-old-space-size=2048 tests/helpers/measure-backup-reader.mjs --mib 300
node --expose-gc --max-old-space-size=3072 tests/helpers/measure-backup-snapshot.mjs --shape text --mib 600
node --expose-gc --max-old-space-size=3072 tests/helpers/measure-backup-snapshot.mjs --shape dense --messages 200000
```

Android 在 `mobile/android/`：

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew testDebugUnitTest
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew -PbackupInstrumentation=true :app:assembleDebug :app:assembleDebugAndroidTest
```

设备安装／runner／重启测试具体步骤见验证记录第 4、5 节。设备 ID 必须重新用 adb devices 确认；不要假定 emulator-5554 仍存在。真机尚未提供验收证据。

注意：`index.html` 使用 CRLF；构建脚本生成的内联区和 `mobile/www/`、Android assets 应走生成／同步脚本，不手工编辑。浏览器启动及 Gradle 缓存访问在当前受限环境中需要工具授权；既往 Playwright 沙箱启动失败是 macOS IPC 权限问题，获得执行权限后测试通过。Git 提交也需受控授权，仅暂存本批文件。

## 8. 交接后的停止边界

本文最初提交后已按要求暂停。2026-10-23 用户明确恢复实施，现继续遵守“每批修改验证后先本地提交”，尚未授权推送或发布。恢复后已完成多批读写协调及只读导出视图，详见第 9 节。此次记录是实施进度交接，不得将部分协调完成标记为整个功能目标完成。

## 9. 恢复实施后的最新交接点（代码 HEAD：17ddb9d）

### 9.1 已完成并本地提交

- `src/backup-read-coordinator.mjs` 已打包到页面。独占读取会等待已准入的异步写任务；读取中写回调排队，释放后执行。等待阶段仍允许嵌套写任务，避免导入 → 保存等调用链自锁。支持撤销尚未准入的任务。
- 持久化、完整恢复／导入、预设提交和失败回滚纳入协调；聊天 turn 覆盖流式回复、重试、第二阶段及收尾。摘要、Comfy 图片生成、代写、文件读取与图片解码分别协调其异步生命周期。
- 角色／对话／世界书／预设／正则／用户身份／设置／群聊管理、启动恢复和新手引导已按调用链加入入口保护或写任务。读取期间已有编辑草稿保留。异步结果应用使用协调器，不能仅检查开始时的状态。
- 卡片 RPC 整体协调，并在准入后重新验证运行时与权限。超过 5 秒仍未准入的 RPC 撤销，避免卡片端 6 秒超时后在备份结束时突然写入；全局同步 Mvu API 在读取期间明确拒绝。
- 消息、资源列表、预设、输入控件、世界书及收藏等有惰性规范化副作用的渲染会合并延迟；同一渲染函数只保留最后一次参数。收藏清理也属于写入。
- 本地模型回调通过 `backupWriteCallback` 排队；取消标记立即生效，实际应用失败结果前再次检查，避免取消后迟到错误提示。
- `src/full-backup-view.mjs` 提供浅层只读导出视图，沿用 v4 格式和旧密钥过滤规则，共享大预设、对话、角色和世界书引用。它要求调用方已经完成加载／迁移并持有有效读取租约，**不是独立快照，也尚未打包到页面**。

关键提交：`a2e93de`（持久化与导入）、`74d7a05`（聊天 turn）、`0abe232`（角色与对话）、`cf67525`（渲染）、`00b9519`（预设／正则）、`31a8992`（设置／身份）、`937456c`（启动／模型回调）、`86cdb26`（收藏与异步入口）、`17ddb9d`（只读视图）。完整列表用 `git log 894ca18..HEAD` 核对。

### 9.2 当前证据与限制

- 最新 `npm run test:core`：**77 项通过，0 跳过、0 失败**。`npm run build:check` 与 CRLF 差异检查通过。
- 本次恢复实施中分别通过真实 Chromium 回归：写入协调、完整备份恢复、多预设、存储并发、聊天失败重试／第二阶段、消息编辑、摘要编辑、代写、世界书绑定、空白对话、角色库、作者注、正则管理、设置交互和新手引导。它们是在对应批次通过，未声称最后一次改动后把所有浏览器脚本重新跑了一遍。
- 新视图与旧页面设置导出在 16 组密钥／保存开关／未知预设组合中等价；包含大文本共享、不修改源对象、流式 JSON 与标准序列化等价验证。
- 模型／图片任务的异步异常测试使用模拟引擎或服务，未实际下载 WebGPU 模型或连接 Comfy／TTS 服务。
- 本次恢复实施未构建 Android APK、未做新的设备测试。第 4、5 节已有原生大文件与中断证据仍仅证明对应原生路径，不能替代完整应用导出 → 空库导入 → 保存 → 重启。
- `exportAllConversations()` **仍走旧 Blob 路径**，仍受旧原生大小上限影响。尚未完成 P3、P4，不能对用户宣称 APK 大存档问题已经解决。

### 9.3 接续顺序与必须保留的边界

1. 收尾 P1 调用链审计，特别是导出准备中的 `normalizeConversation`／`syncActiveResponseVersion`。只读视图的规范状态前提需要证据；不能直接删除旧准备动作后宣称输出等价，也不能在读取租约内修改源。准备工作应分批执行或用已验证的只读投影替代，避免再次整库同步复制。
2. 实现页面 `acquireSource`：协调已有写任务和待保存内容，获取租约后建立只读视图；读取前记录 IndexedDB revision，发布前再次调用 `IDBStorage.readMeta()` 核对。当前屏障模块尚未实施跨页面 revision 的导出检查。
3. 补齐读取期交互保护与进度／取消 UI，仍允许阅读和滚动；保留草稿。界面禁用只能作为提示层，不能代替已建立的写入口／结果应用协调。异步文件回调不能被无差别事件拦截而丢失所选文件。
4. 将 `full-backup-stream`、`native-backup-task`、`full-backup-view` 通过构建脚本打包，显式协商协议 v4／stream v1 后接完整备份按钮。旧 APK／网页回退旧路径；新会话失败后不自动重跑旧导出。
5. `rememberPending` 需要可验证的持久记录；当前旧 `writePendingNativeExports` 吞掉 localStorage 异常，不能不加检查地当成新任务的持久成功。源读取完成后先验证再释放，之后才 finish／目标保存；仅确认成功才更新备份时间，无法确认的结果继续保留 pending。
6. 完成页面集成回归后运行 P4：真实 APK 超过 512 MiB 的完整导出、空库恢复、保存、重启核对及取消／空间不足／中断场景。恢复与整库持久化若失败，再按计划推进 P5；没有证据不得宣布超过旧上限的正式支持。

只暂存本任务文件；无推送／PR／正式发布授权。不要清理已有未跟踪角色卡、图片或其他文档。每个可验证批次先本地提交。前端生成区使用 `npm run build`；`index.html` 保持 CRLF。

## 10. 页面来源接入后的交接点（代码 HEAD：c8709e4）

本轮继续取得实际进展，目标仍未完成。新增五笔实现提交：

- `f83f917`：独占 preparing 阶段，可让出主线程；所有源修改保护同时覆盖 preparing／reading。准备失败或取消必须等准备代码退出后才放行写入。
- `d29e7f2`：来源租约等待保存，校验开始与发布时的真实存储 revision、本页保存 revision 及租约有效性；不依赖跨页面通知。
- `265eb8f`：普通 JSON 容器单独复制，嵌套大文本复用；特殊类型保持原回退。
- `ff5320c`：同步与异步准备复用 `normalizeConversationSteps`；导出执行完整归一化与活动回复同步。有效 ID 的历史使用临时线性索引，缺失／重复 ID 保留旧搜索语义；索引不可枚举且 finally 清除。
- `c8709e4`：四个流式模块经构建脚本打包到 `OpenTavernBackupStream`；页面 `acquireFullBackupSource` 接真实 IndexedDB 与保存队列；`rememberPendingStreamExport` 核对记录确实写入。

最新证据：核心 **79 项通过**；分批准备的真实页面测试覆盖 12,000 条消息、主线程宏任务让出、排队写入、取消清理及正常／异常 ID 的新旧准备等价。实际 IndexedDB 无通知的新提交会使来源校验失败；localStorage 写入拒绝不会被当成 pending 成功。完整恢复、消息编辑回归通过；容器复制修改后也跑过完整聊天重试／第二阶段回归。build:check、CRLF 检查通过。未新增 Android 构建／设备证据。

第 9.3 节第 1、2、4、5 项的准备机制、来源校验、模块打包及 pending 写入核对已有实现，应使用上述现有函数继续，不要重新设计或重复添加。仍需完成：

1. P3 完整备份按钮的显式能力协商、旧路径回退、三语言准备／写入／保存进度、取消与错误反馈。来源函数已完成归一化，不要再在读取期间改源，也不要额外整库 JSON 深拷贝。
2. 读取期交互提示与遗漏事件的最终核查，保留滚动、阅读、草稿；不得用界面禁用替代协调器。单条复杂消息、群成员及摘要收尾仍有同步步骤，设备大样本要测量，不能声称严格每帧耗时上限。
3. P4 真正经过按钮的新流式 APK 大于 512 MiB 导出 → 空库恢复 → 保存 → 重启核对，以及空间、取消、中断验收；根据实测决定并完成必要 P5／P6 条件项。

`acquireFullBackupSource` 当前要求 `_idbExpectedKnown` 且存储保存已授权，无法确认来源时拒绝；新错误代码 `EXPORT_SOURCE_UNAVAILABLE`、`EXPORT_SOURCE_CHANGED`、`EXPORT_PENDING_STATE_FAILED` 的三语言用户文案留给 P3 一并接入。目标不能以本轮准备与来源接入完成为由标记完成。
