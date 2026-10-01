# Android 大体积完整备份：修订计划

日期：2026-10-01。状态：第一步的代码与测试已在分支 `feat/full-backup-low-peak-restore` 实现（记录见第 3.6 节）；第二步已在分支 `feat/android-raise-export-cap` 按候选值 512 MiB 实现（记录见第 4.4 节）。真机测量尚未进行，第二步在测量确认上限前不发布；第三步未实施。

本文件取代《Android 200 MiB 导出限制：原因分析与完整修改计划》（下称“原计划”）中的实施顺序与格式选择，依据是对原计划的审计结论。仓库中同目录的 `android-large-backup-export-import-plan.md` 是更早的第 1～3 阶段记录，测试文件仍引用它，本计划不修改该文件。

## 1. 问题与结论

用户截图显示：完整备份为 343,360,758 字节（327.45 MiB），APK 原生单文件上限为 200 MiB（209,715,200 字节），导出在传输前即被拒绝。Blob 已经构建成功，这次失败与内存无关，是大小策略造成的。

修订后的判断：

1. **导出端扩容成本低。** 原生端分块写盘，前端按约 4 MiB 窗口读取 Blob，提高上限不会抬高 WebView 或原生内存峰值，主要代价是磁盘空间（临时文件＋目标文件）。
2. **真正的瓶颈是恢复。** `importConversations()` 用 `readAsText(file)` 把整份文件读成一个字符串再 `JSON.parse`。含中文时 V8 用双字节保存整串，327 MiB 的备份约需 655 MiB，再加上解析出的对象树；64 位 V8 的单串上限为 2^29−24 = 536,870,888 个字符，接近 512 MiB 的 ASCII 为主的文件（base64 图片）根本无法读入。
3. **APK 内置前端。** `mobile/capacitor.config.json` 使用 `webDir: "www"`，没有 `server.url`，任何前端修复都随新 APK 发布，原生上限也在同一个 APK 中。原计划中“分卷能落在旧原生上限内”的优势在 App 内不存在。
4. **按字节分卷没有降低恢复难度。** 它仍需要增量 JSON 解析和流式 UTF-8 解码，又额外引入清单、整组任务、整组原生记录、多选导入和增量哈希。

因此实施顺序改为：

| 顺序 | 内容 | 是否必做 |
| --- | --- | --- |
| 第一步 | 完整备份的低峰值恢复：按实体分段解析单个文件，并在真机上测量峰值 | 必做，先行 |
| 第二步 | 新 APK 提高原生单文件上限，数值以第一步实测可恢复的大小为准 | 必做 |
| 第三步 | 按实体切分的自包含 JSON 分卷 | 有具体需求时再做 |

第一步完成之前不发布第二步：能导出却无法恢复的备份会给用户错误的安全感。

## 2. 基线

- 源码基线：`origin/main` 的 `ca690ef`（Add SillyTavern regex import and management panel #14）。导出与导入相关代码自原计划使用的 `bc6d0b1` 起未改动，`index.html` 行号整体后移约 560 行；本计划按函数名定位。
- 安卓版本配置：`versionName 1.1.60`、`versionCode 170`。用户实际安装的版本未确认。
- Capacitor：`@capacitor/android` 7.6.9。
- 本计划编写时没有运行测试、构建 APK 或连接设备。

| 位置 | 当前行为 |
| --- | --- |
| `ExportProtocol.MAX_EXPORT_BYTES` | 200 MiB，原生唯一定义；`getExportCapabilities()` 报告给前端，`beginExport()` 与 `checkAppend()` 执行 |
| `ExportProtocol.hasRoomForTemp()` | 开始导出时只检查临时文件＋8 MiB 余量，不检查目标位置 |
| `OtAndroidBridge` 的 `exportsDir` | `getNoBackupFilesDir()/exports`，不是缓存目录，系统不会自动清理 |
| `index.html`：`NATIVE_EXPORT_LEGACY_MAX_BYTES` | 能力未知或查询失败时的 200 MiB 兼容值 |
| `index.html`：`readNativeExportCapabilities()` | 接受原生报告的任何正安全整数上限 |
| `index.html`：`exportAllConversations()` | 先同步执行 `buildFullBackupBlob()`，之后才调用 `setExportAllBusy()` |
| `index.html`：`buildFullBackupBlob()` | 每个对话、角色卡、世界书单独 `JSON.stringify`，累计约 4M 字符折入 Blob；字段顺序为 version、stateSchemaVersion、type、…、settings、conversations、…、characters、worldBooks |
| `index.html`：`importConversations()` | `shouldRejectOversizedConversationImport()` 对超过 50 MiB 的文件只放行开头 8 KiB 内带 `"type":"opentavern-full-export"` 的文件；随后整份 `readAsText` 与 `JSON.parse` |
| `index.html`：`restoreFullBackup()` / `applyFullBackupRestore()` | 合并恢复：已有 id 的对话、角色卡等保留本机版本并跳过 |
| `index.html`：`cloneForPersistence()` | 每次保存复制整棵对象结构；字符串按引用共享，不复制内容 |
| `IDBStorage.saveAll()` | 整份快照写入单条 IndexedDB 记录，带 revision 检查 |

## 3. 第一步：低峰值恢复

### 3.1 目标

一份由 `buildFullBackupBlob()` 生成的单文件完整备份，恢复时不再出现“整份文件文本”。额外内存峰值降到“最大单个实体的字节＋其文本”，其余部分与应用日常加载、保存同一份数据时的开销相同。

### 3.2 做法：结构扫描＋逐实体 `JSON.parse`

新增 `readFullBackupFile(file, onProgress)`，返回与 `JSON.parse(整份文本)` 等价的对象，再交给现有 `sanitizeLoadedSnapshot()`、`isFullBackupData()`、`restoreFullBackup()`。

1. **按窗口读字节。** 用 `file.slice()` 每次读约 4 MiB，`await` 自然让出事件循环，导入按钮显示“读取中 x%”并在读取期间禁用。
2. **只扫描结构。** 状态机只跟踪 `"`、`\`、`{}`、`[]`、`:`、`,` 和空白，记录深度与是否处于字符串内。UTF-8 多字节序列的每个字节都 ≥ 0x80，不会被误认为结构字符，所以按字节扫描不受字符边界影响。不在扫描器中解析数字、字面量或转义内容。
3. **按实体切片。**
   - 顶层每个字段的值是一个片段。
   - `conversations`（数组或旧版 id 映射）、`characters`、`worldBooks` 的值再下降一层：数组的每个元素、对象的每个成员各成一个片段。
   - 片段边界总落在 ASCII 结构字符上，每个片段都是完整的 UTF-8 序列。
4. **逐片段解析。** 片段字节先复制（`slice()`，不保留整块窗口的引用）、拼接，用 `TextDecoder('utf-8')`（非 fatal，与 `readAsText` 的替换字符行为一致）解码后 `JSON.parse`。对象成员片段以 `JSON.parse('{' + 片段 + '}')` 解析，同时校验键和值。解析完立即释放片段字节和文本。
5. **严格校验分隔符。** 扫描器在第 1、2 层强制检查 `:` 与 `,` 的位置、括号配对、结尾只允许空白；开头允许 UTF-8 BOM。片段内部的合法性交给 `JSON.parse`。任何一处失败，整个读取失败，此时尚未修改任何数据。
6. **安全重组。** 重组第 1、2 层对象时用 `Object.defineProperty` 定义自有数据属性，与 `JSON.parse` 完全相同：`__proto__` 成为普通自有键，不会改写原型；重复键保留首次出现的位置、取最后的值。所有层级的不安全键随后由 `sanitizeLoadedSnapshot()` 清理，与现状相同。
7. **单片段预算。** 片段字节数超过 `FULL_BACKUP_FRAGMENT_MAX_BYTES` 时，报告是哪个字段或哪个对话超限，然后失败。初值取 256 MiB，按 3.4 节的测量结果调整，必须低于 V8 单串上限。

### 3.3 接入点

- `importConversations()`：开头 8 KiB 判定为 `opentavern-full-export` 的文件，不论大小都走 `readFullBackupFile()`。只保留一条完整备份读取路径，等价测试才能覆盖日常的小备份。JSONL、单对话导出及没有 `type` 的旧快照继续走原路径，原有的 50 MiB 限制不变。
- 读取和逐片段解析都放在 `runImportExclusively()` 之前完成。现状是读取在外、解析在内；解析不依赖当前 state，提前做不改变并发语义。恢复计划、确认对话框、`commitImportChanges()` 的 revision 检查与撤销逻辑都不改。
- 网页版共用同一函数，浏览器用户也能获得同样的改进。

### 3.4 真机测量（发布第二步的前提）

用临时目录生成的合成样本测量，不提交到仓库。样本至少包括：343,360,758 字节规模；中文与 emoji 为主的长对话；大量 base64 图片；一个超过 64 MiB 的单个对话；大量小对话。

分阶段记录 JS 堆、WebView 进程和应用总内存（Chrome 远程调试与 `adb shell dumpsys meminfo`），以及各阶段耗时和界面停顿：

1. 读取与逐片段解析；
2. `planFullBackupRestore()`；
3. `commitImportChanges()` 中的 `cloneForPersistence()`；
4. `IDBStorage.saveAll()`；
5. 重启后的完整加载与首屏渲染。

基线对照：同一份数据正常启动加载和一次普通自动保存的峰值。恢复峰值减去基线，就是第一步要控制的额外开销。

设备至少包括：与反馈用户相同或相近的机型、一部 4 GB 内存级别的设备、实际 APK 中的 WebView。

**测量的产出是“可支持的最大完整备份大小”，作为第二步的上限值。** 如果空库恢复在目标设备上仍然失败，失败点会落在第 4、5 阶段，也就是单条快照的存储模型。届时把原计划第四步的“记录化持久化／staging generation”作为独立计划处理，不在本计划内扩张。

### 3.5 测试

- **等价测试**：对一组有效输入，`readFullBackupFile()` 与 `JSON.parse(整份文本)` 的结果深度相等。输入包括：压缩与带缩进的格式；窗口边界落在字符串中间、转义序列中间、多字节字符中间和结构字符上（把窗口大小调到几个字节来覆盖）；空数组和空对象；重复键；BOM；旧版 id 映射形式的 `conversations`。
- **拒绝测试**：对上述有效输入做截断、删除逗号、多出逗号、括号不配对、尾部垃圾等变异，`readFullBackupFile()` 必须失败，且不得返回部分结果。
- **安全测试**：第 1、2 层与深层的 `__proto__`、`constructor`、`prototype` 键不污染原型，重组结果与现有清理后的结果一致。
- **预算测试**：单片段超过预算时失败，并给出超限字段的名称。
- **流程测试**：沿用 `tests/full-backup-restore.test.mjs` 的提取方式，覆盖 `importConversations()` 的新分支，以及恢复成功、保存失败后撤销等现有语义。

### 3.6 实施记录（2026-10-01）

分支 `feat/full-backup-low-peak-restore`，基于 `docs/android-large-backup-revised-plan`。

- `index.html`：
  - 新增 `createFullBackupParser()`（结构扫描与逐片段解析）、`readFullBackupFile()`（4 MiB 窗口读取，复用 `readExportBlobSlice()`）、`isFullBackupImportFile()`、`readFullBackupForImport()`、`describeFullBackupReadError()`。
  - `importConversations()` 与 `importPresetLibraryFile()` 遇到完整备份时改走新读取器；其他文件路径不变。
  - `setExportAllBusy()` 拆出通用的 `setButtonBusy()`，新增 `setImportConvBusy()`。
  - 新增四条三语文案：读取进度、单项超限、读取失败、内存不足。
- `tests/full-backup-reader.test.mjs`：
  - 60 份随机备份（压缩与缩进两种格式）和 15 个边界用例，在 1、2、3、5、7、64、4096 字节及整份等不同分块下，与 `JSON.parse` 的结果、键顺序完全相同。
  - 37 个非法输入、3 个不完整 BOM，以及 3,000 次截断、删字节、插字节、改字节的差分模糊测试中，接受与拒绝的判断都和 `JSON.parse` 一致。
  - 另覆盖：单项超限时报出名称、复用缓冲区、按窗口读文件、读取失败与短读、路径选择、错误文案。
  - 对读取器做了 9 处人为注入缺陷的检验：8 处被测试发现；另 1 处与原代码行为等价（空白字符不会到达该分支），无法被任何测试发现。
- `tests/full-backup-restore.test.mjs`：真实 Blob 经 `importConversations()` 完成恢复、按钮进度与恢复、损坏文件不改数据、单项超限报出名称、不安全键清理、非完整备份仍走文本路径；预设导入的路由断言。
- `tests/helpers/make-large-backup.mjs`：生成合成样本，用于 3.4 节的真机测量。

本机验证（macOS，非目标设备）：

| 项目 | 结果 |
| --- | --- |
| `npm run test:core` | 63/63 通过 |
| `npm run build:check` | 通过 |
| `npm run test:browser` | 47/48 通过；`multi-preset-library-browser` 在整套运行时于预设删除步骤超时一次，单独连续运行 3 次均通过，与导入无关 |
| 341,543,566 字节合成样本，Node 26 | 新读取器与 `JSON.parse` 结果深度相等；峰值 RSS 约 1,745 MiB → 约 785 MiB；耗时约 0.47 s → 0.73 s |
| 同一样本，Playwright Chromium 空库经导入按钮恢复 | 约 2 秒完成读取、恢复与保存；240 个对话、8 张角色卡、2 本世界书 |

这些数据只说明方向，不能代替 3.4 节要求的 Android 真机与 WebView 测量。第二步仍以真机结果为准。

## 4. 第二步：新 APK 提高原生上限

### 4.1 原生

1. 把 `ExportProtocol.MAX_EXPORT_BYTES` 改为 3.4 节测得的支持上限（候选值 512 MiB，以实测为准），仍然只在这一处定义；`getExportCapabilities()`、`beginExport()`、`checkAppend()` 自动一致。
2. 磁盘空间：
   - 保留开始时的临时文件检查。
   - 在复制到 Downloads 之前，查询目标卷的可用空间；只在可用空间小于文件大小、复制注定失败时，才提前报告 `EXPORT_NO_SPACE`（`stage: save`），不加余量，避免误拒。
   - SAF 目标无法可靠查询空间，继续依靠写入时的 ENOSPC 分类。
3. 保存成功后立即删除临时文件（现有行为），在测试中确认大文件下也是如此。
4. 测试：
   - `ExportProtocolTest.maxExportBytesStaysAt200MiB` 改为针对新值的测试，并补 `checkAppend` 在新上限 −1、＝、+1 时的边界。
   - `tests/android-export-protocol.test.mjs` 中对 `MAX_EXPORT_BYTES = 200L * 1024L * 1024L` 的源码断言同步修改。
   - 前端的旧版兼容值测试（`legacyMax`）保持 200 MiB。

### 4.2 前端

1. `NATIVE_EXPORT_LEGACY_MAX_BYTES` 保持 200 MiB，只有原生明确报告更大的能力时才放宽。
2. `exportAllConversations()`：在 `buildFullBackupBlob()` 之前先显示“正在准备备份”并禁用按钮，等界面绘制一帧（`requestAnimationFrame` 后接 `setTimeout`）再开始构建。构建仍然同步执行，保持数据视图一致。
3. 超过新上限时的提示：给出实际大小与上限，指引用户分别导出对话、角色卡、世界书和预设，并说明这些分项文件不等于完整备份。

### 4.3 发布与升级说明

- 新 APK 必须与旧版签名相同，**覆盖安装**才会保留 WebView 中的 IndexedDB 数据。发布说明要明确写出“不要先卸载”。
- 发布说明注明经过测试的最大备份大小、Android 和 WebView 版本，不宣称“无限制”。
- 打包后核对 APK 内的 `index.html` 与原生常量版本一致（`mobile/scripts/sync-www.mjs` 的产物）。

### 4.4 实施记录（2026-10-02）

分支 `feat/android-raise-export-cap`，基于 `feat/full-backup-low-peak-restore`。

- **原生**
  - `ExportProtocol.MAX_EXPORT_BYTES` 改为 512 MiB，仍然只在这一处定义；`getExportCapabilities()`、`beginExport()`、`checkAppend()` 随之一致。
  - 新增 `hasRoomForTarget()`（不加余量）和 `TargetSpaceException`；`isNoSpace()` 把它算作空间不足；`canRetryDownloadTarget()` 因此不会换路径或 MIME 重试。
  - `saveToPublicDownloads()` 在插入 Downloads 条目之前，用 `getExternalFilesDir(null)` 所在卷（与 Downloads 同为主共享卷，查询无需权限）的可用空间做检查。读数为 0 或查询失败时视为未知，照旧写入，由 ENOSPC 处理。空间确实不足时报告 `EXPORT_NO_SPACE`（`stage: save`，`evidence: precheck`，附所需与可用字节数），并照旧让用户选择其他位置。
  - SAF 目标不变。临时文件的清理沿用现有逻辑，未改动。
- **前端**
  - `NATIVE_EXPORT_LEGACY_MAX_BYTES` 保持 200 MiB。
  - `exportAllConversations()` 在确认之后、构建 Blob 之前先显示“正在准备备份…”，并通过新增的 `waitForPaint()` 等界面绘制一帧（页面在后台时最多等 100 ms）。构建失败时恢复按钮状态。
  - 超限提示改为：建议先分别导出对话、角色卡、世界书和预设作为临时保全，说明它们不等于完整备份，并提醒不要删除数据或卸载应用；不再建议删除内容。三种语言同步修改。
- **测试**
  - `ExportProtocolTest`：上限改为 512 MiB；新增上限 −1／＝／+1 边界、原报告 343,360,758 字节与 200 MiB + 1 可通过、目标空间判断，以及预检异常属于空间不足且不重试。
  - `tests/android-export-protocol.test.mjs`：源码断言改为 512L；“导出全部”的按钮状态顺序；`waitForPaint()` 在有帧和无帧时的行为。
  - `tests/android-export-download.test.mjs`：忙碌提示在 `waitForPaint()` 与构建之前设置。
  - `tests/multi-preset-library.test.mjs`：抽取列表加入 `waitForPaint`。
- **文档**：`docs/android-webview-l2-l3-risk.md` 中的单文件上限改为 512 MiB。

本机验证：

| 项目 | 结果 |
| --- | --- |
| `npm run test:core` | 63/63 通过 |
| `npm run test:browser` | 48/48 通过 |
| `npm run build:check` | 通过 |
| `ExportProtocolTest`（JDK 17 直接编译运行） | 16/16 通过 |
| `OtAndroidBridge` 等原生类对 `android-35` 的 `android.jar` 编译 | 通过 |

本机只有 JDK 17 和 25，而 Gradle 8.11 与 Capacitor 需要 JDK 21，所以 `./gradlew testDebugUnitTest` 无法在本机运行；CI 的 `assembleDebug` 会完成完整编译。版本号与 `mobile/www` 未修改。

**发布前仍需完成**：3.4 节的真机测量，用测得的“可恢复上限”确认或下调 512 MiB；4.3 节的覆盖安装验证与发布说明；第 8 节中标为第二步的真机场景。

## 5. 第三步：按实体切分的分卷（有条件）

### 5.1 启动条件

满足任意一项再立项：

- 用户确实需要通过有单文件大小限制的渠道（如聊天软件）传递备份；
- 3.4 节测得的可导出单文件上限，明显低于实际用户的备份大小，而恢复端能分批处理；
- 需要单卷失败后的重试，而不是整份重来。

如果都不满足，本步不实施。

### 5.2 格式

- 每卷都是**自包含的合法 JSON**，类型为 `opentavern-backup-part`，带 `backupId`、`partIndex`、`partCount`，以及它所承载的那部分完整备份字段（例如第 1 卷：设置、顺序、元数据和角色卡；之后各卷：对话）。不按字节切分。
- 实体是最小单位，按目标卷大小装箱：
  - 一个实体超过目标卷大小，就单独成卷；
  - 一个实体超过原生上限，导出前拒绝并指出是哪个实体。
- 最后写一个小清单文件 `opentavern-backup-manifest`：列出各卷的序号、文件名、字节数和 SHA-256，以及对话、角色卡、世界书、预设的数量摘要和是否包含 API Key。
- 文件扩展名一律用 `.json`，例如 `opentavern_<id>_part-001-of-006.json`。这样避开 Capacitor `BridgeWebChromeClient.getValidTypes()` 通过 `MimeTypeMap` 丢弃未注册扩展名的问题（`.otpart` 会选不中，`accept` 只有它时还会在 `validTypes[0]` 越界）。
- 哈希：逐卷对 ≤ 卷上限的 ArrayBuffer 调用 `crypto.subtle.digest`，不需要增量哈希，也不需要整流哈希。非安全上下文（用 http 访问的网页部署）没有 `crypto.subtle`，此时跳过哈希校验，仍检查 `backupId`、卷数和字节数，并在界面上说明。

### 5.3 导出

- 整组任务记录放在独立的小 localStorage 记录中，不依赖原生 `MAX_RECORDS`/24 小时保留期的单文件记录。
- `downloadBlobFile()` 新增静默选项，不再对每卷单独弹出成功或失败提示，改由整组界面汇总；各卷使用 `recordsBackup: false`，清单保存成功后才记一次完整备份。
- 每卷等到原生最终状态再开始下一卷；遇到“待确认”就暂停整组任务。
- Android 9 及以下的保存目标没有 `downloads`，每卷都会走系统另存为。验收时确认这一流程可用，并在界面上提前告知需要选择几次。

### 5.4 恢复

- 恢复入口使用独立的 `<input type="file" multiple accept=".json,application/json">`；以 `opentavern-backup-part` 或清单开头的文件不受 50 MiB 门槛限制。
- 修改任何数据之前，先核对 `backupId`、卷集合是否齐全、字节数和哈希。
- 逐卷解析（直接 `JSON.parse`，或复用第一步的读取器），按清单顺序合并成一个完整备份对象，然后交给现有 `restoreFullBackup()`。

## 6. 从原计划中删除或推迟的内容

| 原计划内容 | 处理 | 原因 |
| --- | --- | --- |
| 按字节切分的 `.otpart` 数据卷 | 删除 | 不降低恢复难度；扩展名在 Capacitor 选择器中不可选 |
| 通用增量 JSON 解析器 | 删除 | 3.2 节的结构扫描＋逐实体 `JSON.parse` 已经足够，解析与校验仍由引擎完成 |
| 增量 SHA-256、整流哈希 | 删除 | 单文件路径不需要；分卷路径逐卷用 `crypto.subtle` 即可 |
| 原生整组 journal、整组目录保存 | 删除 | 分卷只用现有单文件协议；整组状态由前端记录 |
| 记录化持久化／staging generation | 推迟 | 只有 3.4 节测量证明单快照存储是瓶颈时，才另立计划 |
| 异步按消息序列化与快照隔离 | 推迟 | 同步构建 Blob 已经能导出本次规模，不是当前瓶颈 |
| “缓存可能被系统清理” | 更正 | 临时文件位于 `noBackupFilesDir`，不会被系统自动清理 |

保留的原计划语义：API Key 默认排除、包含时需要确认、预设未保存草稿的提示、运行时字段过滤、结构化结果严格判断 `success === true`、“待确认”不记为成功、失败清理不删除上一份已完成的备份。

## 7. 文件范围

| 文件 | 工作 | 步骤 |
| --- | --- | --- |
| `index.html` | `readFullBackupFile()`、`importConversations()` 分支、读取进度、片段预算、三语文案 | 一 |
| `tests/` 新增完整备份读取器测试；`tests/full-backup-restore.test.mjs` | 等价、拒绝、安全、预算与流程测试 | 一 |
| `tests/helpers/` 合成样本生成器 | 在临时目录生成大样本，供真机测量使用 | 一 |
| `ExportProtocol.java`、`ExportProtocolTest.java` | 新上限与边界测试 | 二 |
| `OtAndroidBridge.java` | 复制到 Downloads 前的目标空间预检 | 二 |
| `tests/android-export-protocol.test.mjs` | 源码断言随新常量更新 | 二 |
| `index.html` | 导出前的忙碌状态、超限提示文案 | 二 |
| `mobile/android/app/build.gradle` | 发布时提升版本号 | 二 |
| `index.html`、导出与导入测试 | 分卷格式、整组任务、多选恢复 | 三（有条件） |

建议提交顺序：读取器与测试 → 接入导入流程 → 真机测量记录（附在本文件末尾）→ 原生上限与前端提示 → APK 发布。

## 8. 验证矩阵

| 场景 | 验收要求 | 步骤 |
| --- | --- | --- |
| 343,360,758 字节合成样本，**空库**恢复（全新安装或清空数据） | 恢复后数据集合、字段和顺序与源数据一致；记录峰值 | 一 |
| 同一样本合并恢复到已有大量数据的库 | 遵守现有冲突规则（本机优先），记录峰值 | 一 |
| 窗口边界落在字符串、转义、多字节字符、结构字符上 | 结果与 `JSON.parse` 相同 | 一 |
| 截断、语法错误、尾部垃圾 | 修改数据之前失败，无部分结果 | 一 |
| 单个实体超过片段预算 | 明确报出超限字段，不修改数据 | 一 |
| 小备份、单对话、JSONL、旧快照导入 | 行为不变 | 一 |
| 低内存设备（4 GB 级别） | 不崩溃；超出能力时给出可解释的失败 | 一 |
| 新上限 −1、＝、+1 | 原生与前端边界一致 | 二 |
| 新 JS＋旧原生能力、能力查询失败 | 回落到 200 MiB | 二 |
| Downloads 目标空间不足 | 复制前报告 `EXPORT_NO_SPACE`，不留下残缺文件 | 二 |
| 本次规模的真机导出 → 新装设备恢复 | 完整闭环；记录耗时、临时文件清理情况 | 二 |
| 旧 APK 覆盖安装新 APK | 数据保留，新上限生效 | 二 |
| 取消、重复点击、切到后台、Activity 重建、进程被杀 | 沿用现有终态和“待确认”语义 | 二 |
| Android 9 及以下、Android 10 及以上 | 两种保存目标路径都能完成 | 二、三 |
| 分卷：缺卷、错组、重复卷、乱序选择、哈希不符 | 修改数据之前拒绝；乱序按清单识别 | 三 |

## 9. 当前用户的临时办法

在新 APK 发布之前：用已经可用的单项导出，分别保全对话、角色卡、世界书和预设；在得到可以验证的完整备份之前，不要删除应用内的数据，也不要卸载应用。新 APK 发布后覆盖安装，再导出完整备份，并在另一台设备或清空数据后做一次恢复验证。
