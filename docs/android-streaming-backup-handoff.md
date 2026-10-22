# Android 大存档流式备份交接

更新时间：2026-10-23，Asia/Hong_Kong。

## 1. 接手前先读

用户目标是解除 APK 完整备份受固定总大小上限阻碍的问题，完成计划中全部必要阶段，并在每批修改后先做本地提交。用户曾要求交接后暂停；**2026-10-23 用户已明确“继续实现”，暂停要求现已解除。** 本文主体保留交接时快照；恢复后的最新实施与验证见计划第 23 节及后续记录。

当前功能尚未交付完成，不能宣布 APK 的完整备份大小限制已经解除：原生新协议及测试已具备，但完整备份按钮仍使用旧 Blob 路径，新的流式模块没有打包接入页面。恢复仍组装完整对象，持久化仍是整库 main 记录。

工作目录：`/Users/joelau/Documents/GitHub/OpenTavern`。

必读文档：

- [实施计划](android-streaming-full-backup-plan.md)：原始要求、P0—P6 退出条件以及第 15—22 节实施记录。
- [验证记录](android-streaming-backup-validation.md)：已执行命令、样本、测量结果与没有覆盖的场景。
- 本文提供交接时的当前状态；计划早期章节中的“尚未实施／未提交”是当时记录，不代表当前状态。

## 2. Git 状态与提交

- 分支：`codex/android-streaming-full-backup`。
- 与本地 main 的共同基线：`c210addaf8400206d350992fcafabfb624ce6762`，PR #27 合并提交。
- 交接前最后一笔代码提交：`2763036`。本文随后单独提交，所以恢复工作时 HEAD 应为本文的文档提交或其后继。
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

本文最初提交后已按要求暂停。2026-10-23 用户明确恢复实施，现继续遵守“每批修改验证后先本地提交”，尚未授权推送或发布。恢复后的第一批已将持久化、预设提交和导入队列接入读写协调器；其他写入口仍待完成，不得将交接或部分协调完成标记为整个功能目标完成。
