# Android 大存档流式备份交接

更新时间：2026-10-26，Asia/Hong_Kong。工作目录：`/Users/joelau/Documents/GitHub/OpenTavern`。

**当前状态：用户于 2026-10-26 要求参考本交接与计划继续完成任务；之后用户设定目标“参考计划全部做完，每推进一阶段在本地提交一次”。已完成计划 109（请求内宏会话）、110（记录世界书激活）、111（完整主阶段提示词）、112（提示词计划与按修订提交）、113（第二阶段计划）、114（发送用户消息）、115（保存助手回复）、116（重新生成）、117（续写）、118（收藏／开场白 swipe／预览扩展）、119（摘要）、120（小型分区同步）、121（启动读取与会话外壳同步）、122／123（页面记录模式启动、保存与聊天窗格）与 124（记录模式发送与生成）。完整目标仍未完成。** 最新接续细节见文末“记录模式发送续作”。

## 1. 用户目标与当前结论

用户要求完成计划中全部必要阶段，每批修改验证后先在本地提交。2026-10-26 曾在 `889ef93` 后暂停，随后用户要求继续。尚无推送、PR、正式发布或版本升级授权。

**P1–P3 已接通，576 MiB 的真实 APK 完整导出 → 空库恢复 → 保存 → 重启已通过。** 同文件的本机优先合并、当前 APK 覆盖安装、旧 main APK 的 schema v1 → v2 升级也通过。1.125 GiB 正式恢复已在设置确认后的提交阶段触发 V8 OOM，P5 记录化存储成为必要阶段。P4 仍缺该样本修复后的完整往返、低内存配置和真机等剩余矩阵，不得将全目标标记完成。

只读完整备份窗口、来源 revision 校验、取消、三语言进度和原生 v4 未知长度协议已经用于真正的完整备份按钮。支持新协议的 APK 不再用 512 MiB 作为文件总量门槛；单标量仍有 256 MiB 预算，实际设备资源仍有限制。

必读：[实施计划](android-streaming-full-backup-plan.md)（最新第 124 节）、[验证记录](android-streaming-backup-validation.md)（最新第 109 节）。P1–P3 按钮接入和旧存储 APK 结果与后续 P5 记录存储接线是不同范围：前者已做，不代表后者已进入正式启动／生成流程。历史背景仍可在 Git 和计划记录中查阅。

## 2. Git 与交付边界

- 分支：`codex/android-streaming-full-backup`，共同基线 main `c210addaf8400206d350992fcafabfb624ce6762`（PR #27）。
- `889ef93` 之后的最新本地提交为请求内宏会话批次（提交号以 `git log` 为准），同时包含此前未提交的交接更新。
- 近期提交：`9a90064` 摘要历史读取；`9bbef2a`／`cb32f17` 角色提示词与集成验证；`44bef9e` 活动预设读取；`889ef93` 实际预设组装。早期 APK 结果对应 `6823be2`、`74a7ce0`、`38f626c`、`79726ef` 等历史提交。
- 未推送／创建 PR／发布；版本仍 1.2.7 / 178。所构建 APK 是 `.backuptest` debug，不能作为正式用户发布包。
- 保留所有无关未跟踪角色卡、图片、中文文档和旧方案。重新查看 `git status`，只暂存本任务文件，不 reset／clean。
- `index.html` 必须保持 CRLF；生成区用 `npm run build` 更新，`npm run build:check` 与 `git -c core.whitespace=cr-at-eol diff --check` 检查。

## 3. 当前实现与必须保持的语义

- `src/full-backup-stream.mjs`：逐容器／标量迭代序列化，字符串窗口 4096 UTF-16 单元，块最大 240 KiB，背压一次一块，约 8 ms 预算让出；实际 JSON UTF-8 单标量预算 256 MiB，深度 256。不构建整份 JSON 文本或 Blob。
- `src/backup-read-coordinator.mjs`：等待全部已准入写任务，独占 preparing 后原子转 reading；准备期间可以让出主线程，新写任务排队。取消准备必须等准备函数实际退出，不能提前放行写入；prepare 不得等待自身协调器 write。
- `src/backup-source-lease.mjs`：刷新待保存工作，校验存储 metadata、本页 revision 和租约；发布前重新读真实 metadata，不能只靠 BroadcastChannel。异常／取消释放租约。
- `src/full-backup-view.mjs`：在有效租约下共享大文本和嵌套数据，浅复制设置及顺序，保持旧 v4 格式／密钥策略。它不是独立快照。
- `src/native-backup-task.mjs`：要求 protocol >=4 / stream=1；验证 ACK；读取完成且来源校验后释放，只在 durable pending 记录写入成功后 finish。未知结果保留 pending，取消不覆盖已提交成功。
- 构建到 `OpenTavernBackupAccess`／`OpenTavernBackupStream`。页面 `acquireFullBackupSource`、`prepareFullBackupSource`、`rememberPendingStreamExport` 已注入真实存储和队列。
- 准备复用 `normalizeConversationSteps`、活动回复同步和临时线性索引；合法 ID 优化，缺失／重复 ID 走旧语义。索引不可枚举且 finally 清理。单条复杂消息及收尾仍可能同步，不承诺硬性每帧耗时。
- 所有已审计的持久化／导入、生成 turn、重试／第二阶段、摘要／图片／代写、设置／身份、角色／世界书／群聊／预设／正则、启动／模型回调、卡片 RPC 和惰性渲染按协调器管理。窗口捕获层保护 UI，保留阅读、复制、滚动和草稿；异步文件结果排队，不丢已选文件。
- `exportAllConversationsWithNativeStream` 单活动任务、三语言进度／取消；能力查询失败或旧协议仅在尚未开始新会话时回退旧路径。新任务失败不重走旧导出。密钥确认不进行整份设置 JSON 深拷贝。
- Android v4：未知长度不应用旧 512 MiB 总量门槛；追加严格块／偏移检查及周期空间检查；finish 封存精确字节并持久日志后才触碰目标。继续复用 Downloads／SAF、提交点、恢复与旧日志兼容。
- 恢复 parser 已细化为容器栈与标量捕获；256 MiB 不再是对话／集合累计限制。最终仍完整重组对象，没有记录化、staging generation 或懒加载。
- IndexedDB schema 2 的 `storage-meta-v1` 复合索引使正常 revision/CAS 不读取整条 main；缺失 metadata 的旧记录仍有整库回退。旧代码显式 open(1) 会 VersionError，不能承诺旧 APK 降级读新库。Android 覆盖升级已有本轮证据。

## 4. 已执行验证

产品实现批次：核心 79 项、页面写入协调、准备／来源、完整按钮三语言与两种屏宽、取消／失败／旧协议／密钥确认等浏览器专项通过；其他消息编辑、聊天重试、完整恢复等在相应批次通过，没有声称每次文档修改都重跑全套浏览器。最后 build:check 与 CRLF 差异检查通过。

Android 构建／单元：`npm run cap:sync` 已实际执行；JDK 21，`-PbackupInstrumentation=true :app:assembleDebug :app:testDebugUnitTest` 成功，JVM 52 项。当前 APK SHA-256 `0865aa1779320c8408fb0353e0dbf5f5368c04d2db7fd4d330aa9289bee25dd5`。

本轮设备为 `Pixel_7_Android_15`，Android 15 / API 35 / arm64-v8a，WebView `124.0.6367.219`，4096 MiB 启动配置，`-read-only -no-snapshot`。不是物理真机。只操作 `com.hajimides.opentavern.backuptest`。

| 场景 | 实际结果 |
| --- | --- |
| 106,424 字节小样本 | 真按钮导出、系统选择器空库恢复、落盘、强制重启哈希一致 |
| 604,046,448 字节（576.06 MiB） | 3 个对话、193 条正文、96 个助手版本，两个大对话各约 288 MiB；真实按钮导出、空库恢复、持久化、重启通过 |
| 内容证据 | 原始大文件 SHA-256 `38b02cb085f5c94afd0d61aedb23c4e627e02a93b0e451ba79b207b5595bcfad`，Android／本机一致；所有正文及助手版本与独立生成基准逐字段比对 |
| 合并／覆盖当前 APK | 冲突 ID 保留本地值，新增一个大对话；99 条正文、48 个助手版本和顺序通过，覆盖安装后再次通过 |
| 旧 main APK 升级 | 真实 protocol 3、schema 1，明确持久化用户／助手版本；小样本和大样本覆盖升级 schema 2 后全部哈希／顺序／角色／世界书／设置通过 |
| 三次大文件热运行 | 23.979 / 24.737 / 25.050 s；中位 24.737 s，反馈 2.0–3.5 ms，未观察到 >50 ms longtask |
| 传输资源采样 | 相对各次开始，JS 堆采样峰值增加约 7.2–7.4 MiB；WebView PSS 峰值约 323–325 MiB，原生约 100–102 MiB。2 秒采样不代表连续精确峰值 |
| 旧／新小样本各三次 | 中位 130.1 / 128.3 ms，没有观察到 >10% 回退 |

原生旧有 instrumentation 证据仍保留：545,341,527 字节写盘读回、取消／错误最终大小、未封存会话跨进程恢复。它们只证明对应原生路径，不可代替本轮 UI 往返或更多故障矩阵。

原生保存阶段约 0.493–0.833 秒，当前样本不支持把第二次复制认定为主要瓶颈。高重复中文样本不能作为默认压缩收益的依据；P6 尚未触发。1.125 GiB 样本已触发 P5：解析完成后，接受设置确认，renderer 在约 980 MiB 堆时 OOM；精确的失败语句尚未定位。

## 5. 可复用测试驱动与当前环境

`scripts/android-streaming-roundtrip.mjs` 是显式运行的设备测试，限制单个 emulator 和 `.backuptest`。不替换产品函数／原生桥接；只创建合成 IndexedDB 源，实际导出按钮、系统文件选择器和正式保存均走产品路径。

动作：`seed / export / inspect / restore / verify`；合并为 `seed-merge / merge / verify-merge`；旧版为 `seed-legacy / export-legacy`。尺寸参数目前 `small / large / huge`，第三参数是 Android Downloads 文件路径。`OT_APK_REPORT_TAG` 可区分重复记录。恢复前由操作者明确清空独立包，merge 则要求已有本地样本。驱动支持记录旧／新数据库版本、精确 CDP 堆、归属进程 PSS、心跳和长任务。

不要直接用 CDP 文件路径模拟共享文件读取：清空包后缺 URI 授权，会 NotReadable。驱动已改用系统文件选择器（英文 Downloads / OpenTavern 标签），按实时 UI XML 定位并选择文件。系统语言变化需要调整匹配，不要猜坐标。

- adb：`/Users/joelau/Library/Android/sdk/platform-tools/adb`。
- JDK：`/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`。
- 当前新 APK：`mobile/android/app/build/outputs/apk/debug/app-debug.apk`。
- 旧 main 归档：路径存于 `/tmp/ot-stream-upgrade-path`，当前 `/tmp/ot-stream-upgrade.HlcJ2O`，只改测试 applicationId；旧 APK SHA-256 `339c917686c0816221bde75ceeeebca3032afdd182dcfb03ffb5300f510cca41`。
- 模拟器当前仍运行，序列号 `emulator-5554`（启动 exec session `6395`）；不可仅因会话句柄失效就重复启动。先 `adb devices` 核对。
- 当前包是新 APK，之后已为 huge 空库恢复清空独立测试包；最后一次正式恢复崩溃，尚未验证崩溃后的持久化状态。测试产物保留在该只读实例的 Downloads；临时空间有限，扩展更大样本前检查空间，只清理明确属于本测试的重复导出。
- 核心证据 `/tmp/ot-apk-small-*`、`/tmp/ot-apk-large-*`；原始大文件 `/tmp/ot-apk-large-backup.json`。这些为本机临时证据，不随 Git 交接；仓库记录摘要和可复现脚本，大文件不提交。

## 6. 下一步与完成条件

1. 首先实施已被 1.125 GiB 失败触发的 P5，独立分块生成脚本和正式恢复证据见计划第 47 节。先完善记录化迁移设计与事务基础，再接恢复／日常存储／按需加载，最后重测同一文件。
2. 完善恢复／提交／启动与磁盘占用的测量，以及剩余 APK 取消、空间不足、中断／SAF 矩阵。既有单元和原生测试不能被写成未实际执行的设备结果。
3. 已向用户询问可连接的 Android 真机；提问时只有模拟器。未收到答复前继续可独立完成的模拟器验收，真机项保持待测，不视为已获准删除该要求。
4. 当前储存仍全库常驻，已必须实施 P5 记录化＋稳定 generation＋合并 staging，再回到 P4。不能用更小样本替换失败样本后宣称完成。
5. P6 按实际瓶颈决定，目标直写／压缩需要单独故障与收益验证。当前不启用没有充分依据的新格式或写盘机制。
6. 每个可验证批次本地提交；完成必要实现和验收后再更新交接／支持范围。无推送、PR、正式发布或改版本授权。未完成项必须保留在 active goal，不能因本轮取得大文件成功而 complete。

## 7. P5 续作位置（2026-10-23）

`bcb3e7e` 已提交 1.125 GiB 正式恢复 OOM 的复现脚本与证据。新增 P5 设计 `docs/android-record-storage-design.md`；P5-A 的独立事务模块为 `src/record-generation-store.mjs`，专项 `tests/record-generation-store-browser.test.mjs` 通过（见计划 48／验证 34）。基础支持不可变分块 payload、共享引用、CAS 发布、稳定读租约与可恢复回收；尚未接入页面，不能宣称 OOM 已修复。

下一步按设计 B 实现增量解析与记录格式，然后 C／D 迁移、保存与按需加载，最后 E 回到原失败 APK 文件往返。持久读租约异常退出后的回收需要拥有者存活证明，当前采取保留而非按时间误删。不得直接把用户库传给独立模块：它暂时显式拒绝 `OpenTavernSnapshotDB`，正式接入必须先实现迁移适配层。

### P5-B 首批续作补充

P5-A 已提交为 `7ba05b3`。P5-B 新增增量 sink 解析和独立 JSON 记录树，原 1.125 GiB 文件已在隔离桌面 Chromium IndexedDB 完成落盘、新页面按需读取及 385 正文＋385 版本哈希比对，核心 80 项通过，证据见计划 49／验证 35。复现工具 `scripts/measure-json-record-parser.mjs`、`scripts/measure-json-record-tree.mjs`；原始报告 `/tmp/ot-json-record-{parser,tree}-huge.json`。

下一步不是直接把中间树替换 state：必须先补 v4／旧格式业务验证与安全净化、有效实体投影、本机优先合并和 settings／preset 确认，再实现旧 main 迁移、脏实体保存、按需加载及稳定 generation 导出。P5-B 首批只封存中间 staging，尚无正式 UI 调用；不要将独立桌面测试写成 Android 问题已修复。根 `index.html` 本批未修改，现有 APK 仍是触发 OOM 的那一版。

P5 接入补充：`stage.openReader()` 已支持持有者私有读取封存输入，不必先 publish；私有读租约保护 discard，共享引用可跨输入清理存活。业务投影／合并应使用这个入口，不能为了获取读者先把未经验证的导入设为活动 head。证据见计划 50／验证 36。

投影工具补充：`createJsonRecordTreeWriter(stage)` 可 `copy(reader, ref)`、新建 value／object／array、最后 finish(root)；copy 不读标量，源重复节点号按 generation 隔离。目标只接受自身拥有的引用，完成异步写入后才可 finish。`tree.properties()` 用于最后值＋Object.keys 顺序语义；普通 members 仍表示原始边序列。证据见计划 51／验证 37。

### 记录恢复业务接口续作

私有读取提交 `8c7e6d1`；安全投影提交 `6a84889`。`src/record-backup-merge.mjs` 已提供 planRecordBackupRestore／stageRecordBackupMerge，覆盖目录选择、碰撞、本机优先、顺序和封存快照；完整要求与证据见计划 52／验证 38。引用必须由调用者保持读租约直到投影结束。

下一步落实强制策略接口：prepareConversation 必须执行真实逐记录历史归一化（用户版本、助手版本、第二阶段关联、pending regeneration、群聊／收藏／摘要等），不能传测试用的直接返回原引用替身；compareRegex 和 resolveSettings 必须保持既有正则、密钥、预设和全局世界书确认规则。随后接旧 main 迁移、脏实体保存、按需页面加载与稳定 generation 导出，再回原失败 APK 样本验收。当前这些新模块仍未打包到页面，应用仍是整库 main 路径。

### 消息历史适配续作

恢复策略已提交为 `5be3699`。新增 `src/record-value.mjs` 与 `src/record-message-history.mjs` 实现正文引用视图和逐记录历史处理，113 组差分、真实 IDB 多 MiB 样本、14 万条 pending 及核心 83 项通过，详见计划 53／验证 39。历史模块接收 RecordValue 会话并就地修改引用视图，最后由 view.emit(writer) 写到目标 staging；不是完整 prepareConversation，必须先处理头部／群聊，再执行历史，最后恢复摘要。

新 `measure-json-record-tree.mjs --normalize-history` 原 1.125 GiB 文件验证尚未运行：自动审批服务用量限制导致启动被拒绝，不能绕过或将旧记录树测试当成此次历史测试。审批恢复后运行该命令并重新执行 history／projection 浏览器专项。原失败文件 SHA-256 已复核不变。

归一化新生成 ID／时间的顺序很重要：差分助手从当前页面提取既有函数，不能换成测试替身。正式适配可以按候选对话生成各自的私有封存 staging，并在归一化完成后返回 reader/ref；保留读租约直到投影完成，失败后释放并清理。不要让未完成的群聊或摘要步骤悄悄通过恢复策略的强制接口。

### 会话头部／群聊适配续作

消息历史批次已提交 `4f855dd`。新增 `src/record-conversation-header.mjs`，应先调用它，再调用 normalizeRecordMessageHistory，最后处理摘要。pending 恢复已抽成历史模块的 restoreRecordPendingRegeneration，头部和历史均调用且成功后幂等；不要把它挪到发言角色选择之后。215 组实际页面差分及核心 84 项通过，见计划 54／验证 40。

下一步适配 summary ID 净化、recoverSummaryCoverage 与 markStaleSummaries，然后才能组成正式 prepareConversation。继续保留大正文引用；元数据解码边界应明确。此批只有核心验证，未跑浏览器／APK，1.125 GiB 历史测试仍待执行。

### 摘要适配续作

头部批次已提交 `3909fe4`。`src/record-summary.mjs` 现提供流式修订指纹、摘要 ID／覆盖恢复／失效处理。调用顺序为 normalizeRecordConversationHeader → normalizeRecordMessageHistory → normalizeRecordSummaries；最后一个返回 summaryCoverageRecovered。164 组差分、核心 85 项、三组完整组合的真实 IDB 大字段守卫通过，详见计划 55／验证 41。

审批服务本轮允许并完成了新的浏览器专项；原 1.125 GiB 历史 benchmark 仍未执行。下一步将三个真实适配器组合为带私有 staging 生命周期的 prepareConversation，再接设置策略与主库迁移。不能直接 publish 准备中的对话，引用读租约必须持续到投影完成。

### 完整会话准备与大文件通过后的续作

摘要批次提交 `9fe050d`。当前真实 prepareConversation 在 `src/record-conversation-prepare.mjs`：创建 preparation 后将其方法传给 planRecordBackupRestore，投影结束或失败时 finally 调用 close。准备器只封存私有会话，绝不发布输入；close 释放自身租约／staging，输入读者由调用者管理。RecordValue sanitize 必须打开，保证附件指纹基于去掉危险键和派生缓存后的数据。

原 1.125 GiB 文件已在 `--normalize-conversations` 实际通过，替代此前 pending 的 history-only 测试：385 正文＋385 版本、新页面顺序哈希一致，归一化 2 s 采样堆最高 18.09 MiB。报告 `/tmp/ot-json-record-conversations-huge.json`；详见计划 56／验证 42。先前“未执行”的记录是历史状态，不是当前结果。

下一步：实现真实 compareRegex／resolveSettings，维护本机密钥、预设独立导入、全局正则确认和世界书绑定规则；随后 schema 3 迁移、脏实体保存、按需页面加载和稳定 generation 导出。正式 APK 仍是旧整库路径，不能宣称 OOM 修复或全计划完成。每个验证批次继续先本地提交。

### 设置策略补齐后的续作

完整准备批次提交 `d37a33d`。`record-backup-settings.mjs` 提供 compareRecordBackupRegex 和 createRecordBackupSettingsResolver({ apiKeys, globalRegex })，可与真实 preparation 一起接恢复规划／投影。settings 是否接受仍由 stageRecordBackupMerge 的 settings 参数控制；独立预设导入仍需正式页面原有流程。计划 57／验证 43 记录核心 86 项、差分和真实 IDB 全链路证据。

三项强制恢复策略现均有真实实现，不再需要测试替身。下一步进入设计 C／D：同库 schema 3 迁移、实体索引和脏实体保存、按需加载／操作、稳定 generation 导出、Web Locks 拥有者证明清理。正式页面仍未打包这些模块，保持全计划 active，并继续按批本地提交，不推送／发布。

### 同库 schema 3 迁移续作

设置策略批次已提交 `e9e100e`。新增 `src/snapshot-record-migration.mjs`：显式 openSnapshotRecordStore({ databaseName }) 后调用 migrateLegacySnapshot；返回 current／empty／migrated。只在无 head 时读取旧 main，迁移通过封存与 CAS 发布，旧 main 保留。底层 connectRecordGenerationStore 只绑定已初始化连接，不自行升级数据库；独立测试 open 继续拒绝生产库名。

迁移专项涵盖 schema 1／2、阻塞升级、磁盘失败／取消／重试、并发 CAS、真实页面中断、48 MiB 正文＋版本、禁止回读陈旧 main；核心 86 项和底层存储浏览器回归通过，详见计划 58／验证 44。该模块未接页面，首次旧 main structured clone 仍一次加载；无主 staging 与旧 main／密钥的清理仍待完成。

下一步先完善应用实体索引、未加载数据的引用保留和脏实体保存，再接 schema 3 启动与按需交互，避免把记录树重新还原成整个 state 或用空历史占位后误保存。随后稳定 generation 导出和设备迁移／原失败文件验收；全计划仍 active。

### 快照分页读取续作

迁移提交 `a7b5961`。新增 record-snapshot-reader：openRecordSnapshot 固定 published head；collection 返回有序实体句柄，field 获取字段句柄，arrayPage 分页消息／版本，readFields 返回显式部分投影，read 才解码指定内容。project(writer, handle) 可在不读正文时共享引用。close 前必须结束读取／流／投影；不能把部分投影直接当整个实体保存。

记录树 materializeWithStats 为字段组共享预算提供计数，既有 materialize 兼容。旧 main 迁移现要求 conversations 字典，数组格式应经外来备份规划转换。目录／消息／版本浏览大字段读取为 0，稳定快照／租约／共享引用、迁移、原记录树和核心 86 项通过，见计划 59／验证 45。

下一步实现显式脏实体／字段写入并处理未变索引复制成本，之后接 UI 启动、历史分页、版本切换、搜索、生成上下文等所有日常操作。读取层没有保存入口，不得以空历史占位或直接整库 materialize 作为临时接入。全计划仍 active。

### 显式保存入口续作

分页读取提交 `8e72816`。新增 `record-snapshot-patch.mjs` 的 stageRecordSnapshotPatch(store, snapshot, operations, options)，操作为 set／remove／splice／copy；返回封存 stage，由调用者 publish。不要把 readFields 的 data 当整个会话保存，必须提交明确字段操作；数组删除用 splice。copy 捕获当前操作点的源节点，适合保留回复历史而不解码正文。

真实 IDB 顺序操作、未加载历史保留、输入捕获、数据错误／QuotaExceeded／开始前及写入中取消、清理与 CAS 竞争通过；核心 86 项通过，详见计划 60／验证 46。

当前实现仍复制未变子树的索引元数据，修改数组会展开成员引用，未满足日常保存的最终成本目标。下一步先优化完整 generation 对未变记录的继承／索引结构，再接页面脏字段队列和按需操作；此保存入口尚未接正式 UI，不能移除已有备份／保存互斥或使用空历史占位。

### 未变索引继承续作

显式保存提交 `1d3ba76`。generation 支持带基准依赖的稀疏写入，快照 patch 默认继承经过安全投影的树；原始／旧迁移树首次保存完整净化。继承最多 16 层，第 17 次自动完整投影，inherit:false 可提前强制压实。父代依赖在子代彻底清理后才释放，不可按时间回收。详见计划 61／验证 47。

500 条消息连续设置保存最多写 9 条／读取 19 条记录，消息索引与大正文读取为 0。自动压实、删除不可达记录、祖先回收、新页面重开、取消清理及现有读写／迁移回归通过；核心 86 项通过。删除的密钥仍可能存在于被继承旧代，隐私清理必须强制脱离基准并回收，旧 main 与异常租约清理仍待接入。

下一步优化修改数组的全成员展开和边复制，然后落实实体脏操作队列、schema 3 启动与全部按需 UI 操作、稳定版本导出以及拥有者证明清理，再回原 576 MiB 迁移和 1.125 GiB APK 验收。当前新模块仍未接正式页面，不得将本批桌面结果写成原 APK OOM 已修复。

### 数组范围保存续作

继承批次提交 `75d0a40`。record-array-draft 与树 ranges 布局已替换 patch 的全数组展开：未编辑范围保留来源引用，单点读取／替换按需加载；数组 copy 隔离已编辑节点，后续 splice 不改变历史副本。arrayLength 只读元数据。完整投影会按逻辑成员展开范围并共享标量，16 层上限不变；不要读取内部范围布局当成用户消息。

1000 条消息组合编辑写 61 条／读原数组 2 条边，后续追加最多写 22 条且不再读原数组边；正文读取 0。压实、源回收、新页面及历史副本一致，500 次原生数组差分通过，核心增至 87 项。树缓存有固定条数上限，命中仍计预算。详见计划 62／验证 48。

下一步可接实体脏操作队列与稳定 generation 导出，再完成 schema 3 启动及所有需要历史的页面操作、业务版本适配、Web Locks 拥有者证明清理和旧 main／密钥清除。正式 UI 仍旧整库模式，原 576 MiB 迁移及 1.125 GiB APK 全流程仍必须实际验收；保持目标 active，按批本地提交，不推送或发布。

### 固定版本导出续作

数组批次提交 `e8fd5b1`。record-backup-source 的 acquireRecordBackupSource(store, options) 返回 createByteStream／validate／release，可直接交给 native task；options 必须含已准备并持久化的 head、schema／history 版本和 presetLibraryReadOnly。应用层必须先 flush 脏操作及业务迁移。导出固定已发布版本，不随其他保存变动；lease 必须覆盖整个流，传输完成后验证、释放，再执行原生封存。

16 组 v4 规则差分和 29,400,637 字节真实 IDB 导出哈希通过；并发发布、原代回收保护、背压、取消／读取失败清理、新页正文验证通过，核心 88 项。native task 已支持直接字节流，index.html 仅同步该兼容扩展；正式按钮还没有接记录来源。详见计划 63／验证 49。

下一步实施显式修改队列，将 flush／读者／导出来源固定到明确提交版本；之后接应用 schema 3 启动、实体版本适配、所有按需 UI 操作、拥有者证明清理和旧 main／密钥清除，最后回到原 APK 样本验收。不得跳过 prepared head 前提或临时重建整个 state。

### 显式修改会话续作

固定版本导出提交 `df6bd54`。新增 record-edit-session 的 openRecordEditSession(store, { head, writerId })：用 status／acquireRead 返回的 revision token 调用 enqueue，flush 确认调用前的待保存修改；acquireRead／acquireBackup 都先保存，再固定明确提交版本。调用方仍须负责业务规范化和页面上的自动保存调度，不能传整段投影替代显式操作。

失败与冲突保留操作，retry flush 不重复已成功的插入；跨页冲突后不自动向新 head 重放索引操作，reload 丢弃必须显式选择。取消等待不撤销已接受保存。发布后释放失败作为 cleanupError／pendingReleases 暴露，由 retryCleanup 释放；不能重新执行该批数据修改。

专项涵盖真实 IDB 队列并发、配额／CAS、取消、旧视图拒绝、清理失败、导出先保存和重开连接，核心 88 项通过，详见计划 64／验证 50。上轮审批用量失败已由本轮实际运行取代。正式页面仍未接入，下一步应落实应用 schema 3 启动及所有按需操作、业务版本迁移、拥有者证明清理，再完成设备往返验收；全计划仍 active。

### 拥有者退出证明续作

修改队列批次提交 `5c52fc2`。新增 record-store-owner 的 openOwnedRecordStore({ databaseName })，默认打开同库 schema 3，先取得生命周期 Web Lock 后创建任何持久资源。应用后续必须通过此入口使用 ownerId；直接打开旧接口的无归属记录不会自动回收。close 返回 Promise，立即封禁新事务并在已有事务结束后释放锁；正常业务应先结束读写和释放租约再关闭。

store.recoverAbandonedOwners({ signal }) 只回收能证明拥有者已退出的读租约与未发布 staging。其他存活读者、继承依赖和活动 head 受保护；无 Web Locks／旧无归属数据保守跳过。不会自动回收 published 历史代。deleting 分批清理失败后可重试，不能依据 createdAt 强制解锁或清除整表。

真实多页关闭、并发清理、部分输入、依赖释放、关闭等待／迟到写入、其他读者保护、无归属保留、磁盘故障重试、无锁降级与重开通过，核心 88 项及存储／继承／迁移／队列回归通过，见计划 65／验证 51。下一步继续旧 main／密钥与历史代清理策略、schema 3 启动／业务适配及所有按需页面操作，再完成实际 APK 往返验收。正式页面仍旧整库模式，P5 与总目标保持 active；按批本地提交，不推送／发布。

### 旧快照与历史代回收续作

拥有者批次提交 `a0b4451`。新增 store.collectObsoleteGenerations({ expectedHead, signal })：保持活动代／读者／依赖，分轮回收已发布叶代并释放基准；私有 staging 留给拥有者恢复或其写者。并发 head 变化报冲突，不能假设此前安全清理被撤销，重试会继续 deleting。

schema 3 适配器新增 retireLegacySnapshot({ expectedHead, signal })，只在应用完成迁移与业务复核后显式调用。固定版本分块复读和根检查通过、读者释放后，CAS 删除 snapshots/main；失败保留。已不存在 main 时只查元数据，current.legacyRetained 为实际 key 存在性。不要在每次保存后重复做全库复读，也不要把 verifiedBytes 当回收空间。

维护专项覆盖真实缺块、读／删失败、取消、并发发布、活动／固定旧代保护、继承链释放、重复调用和重开。完整投影删除合成 key 后，旧 main 与过时代回收完成，当前正文／回复版本保留。核心 88 项及拥有者／迁移／继承回归通过，见计划 66／验证 52。

接下来应进入正式 schema 3 应用启动、实体业务版本适配和全部按需交互；密钥开关须接显式删除＋完整投影＋受租约保护的回收，存储空间提示另做。应用尚未切换记录化路径；仍须完成原 576 MiB 旧 APK 迁移和 1.125 GiB 恢复／重启／编辑／再导出。保持全目标 active，按批本地提交，不推送或发布。

### 应用启动接口与页面打包续作

空间回收提交 `820e5b5`。新增 src/record-application.mjs：openRecordApplication({ databaseName, confirmedEmpty, createInitialSnapshot, writerId, signal }) 组合拥有者、迁移、显式保存和维护。已有 head／main 不调用默认工厂；空库只有在调用方已核对所有旧来源后才能确认初始化。createInitialSnapshot 返回空集合及默认设置，容器在写盘前捕获。

acquireStartup 返回 snapshot／revision／release、metadata、settings 投影与 settingsHandle，以及 conversations／characters／worldBooks 首批目录句柄。继续用 snapshot.collection 分页、readFields 读头字段、arrayPage 读消息或版本；不可向旧 state 填空历史。acquireRead／acquireBackup、enqueue／flush／reload／discardPending、retryCleanup／maintain 同属应用对象；close 必须先保存并释放所有读者。retireLegacy 仍需显式业务复核后调用。

scripts/inline-record-modules.mjs 将实际依赖按模块隔离打包，index.html 的 OpenTavernRecords 现可调用但不会自动打开 DB。新增应用专项直接执行这一打包内容；120 会话目录／设置／消息元数据的大字段读取为 0，初始化失败／竞争、脏保存、租约清理、旧 main 维护与重开通过。核心 89 项及现有空会话创建四宽度回归通过，见计划 67／验证 53。

下一步应改造真实目录和消息窗口消费者，再逐个落实版本切换、搜索、上下文、摘要、编辑及其余业务写入，并完成设置／角色库业务迁移与 OPFS／LS 旧来源选择。正式 initState 尚未切换，不能声称 P5 或原 APK OOM 已解决。后续每批验证后先本地提交，目标保持 active。

### 目录与消息窗口续作

应用启动提交 `3c0ef9c`。新增 app.acquireConversationView()，以独立 lease 固定 revision。directoryPage 返回显示头、标题／角色名 preview 与消息数量；messagePage({ conversationKey, before, limit, maxBodyBytes, maxMetadataBytes, maxScan, hiddenMessageId }) 向前分页，返回原 index、nextBefore、hasEarlier 与明确 present／deferred 的 body 投影。items 空但 hasEarlier 为真时应继续扫描，不可判定没有历史。

versionPage(row,{kind:'response'|'user'}) 只取历史版本目录；readBody(row) 为完整编辑读取，超预算拒绝；previewBody 仅供显示。不同 view 的行不能混用。snapshot.scalarBytes 不读正文，textPreview 分块解码并避免拆有效代理对。正常 view.release 前结束读取，应用 lease 由 view 负责释放。

正式 renderConversationList 已调用 OpenTavernRecords.renderConversationDirectoryRows，共用显示行渲染，保留原筛选和动作；新记录目录可以直接交给该渲染器。消息渲染、版本选择、搜索和其他业务消费者尚未切换，不能将窗口 body 的部分 data 直接交给旧完整 state 保存。

87 消息专项、紧预算／扫描游标、版本元数据零大字段读取、Unicode 预览、DOM 转义、保存后固定视图通过；核心 89 项与快照／启动／patch／四宽度页面回归通过，见计划 68／验证 54。下一步落实消息气泡及动作的异步加载／明确修改，再完成业务版本适配、旧来源检查、正式启动切换和 APK 大样本验收。全目标保持 active，按批本地提交。

## 消息编辑续作（2026-10-24，计划 69／验证 55）

目录窗口批次 `e650f2f` 后，新增 `src/record-message-edit.mjs` 和 `app.enqueueMessageEdit`，完成记录层用户／助手编辑、用户版本复用与关联、活动回复同步、截断前 pending 恢复记录及摘要依赖失效。快照增加分块 textEquals。规划成功先释放租约再入队；用旧 token 遇到并发本地修改会拒绝。入队后必须 flush；配额失败只重试 flush，避免重复创建用户版本。

差分专项对照现有页面的 8 种编辑结果，测试取消、确认门槛、规范化拒绝、租约释放故障和配额重试。大回复／版本／附件保留时大 payload 读取为 0，新页面重开后 pending 与保留消息一致。核心 89 项、快照、启动与现有正式编辑浏览器回归通过。

下一步继续记录化回复版本切换，然后接入实际异步消息渲染／编辑控制器、MVU／前端事件／生成与失败恢复。当前 effects 只说明待办动作，不会自动生成回复；当前接口依赖历史与摘要规范化，不能直接用于未经准备的旧导入树。正式 initState、回退来源选择、记录化恢复／导出按钮与原 1.125 GiB APK 往返仍未完成。不要把这批底层编辑测试解释成产品已完全切换或原 OOM 已修复。

## 回复版本切换续作（2026-10-24，计划 70／验证 56）

消息编辑已提交 `e6594fe`。本批新增 `src/record-response-switch.mjs` 与 `app.enqueueResponseSwitch`，使用共用的规划入队生命周期。完成当前版本保存、关联用户版本恢复／缺失版本补回、旧二阶段替换、子回复首个版本创建、已有子历史归一化，以及切换后活动版本同步。返回位置已经调整过；成功后调用 flush，失败仅重试 flush。

12 种正式函数差分及来回切换通过，大字段规划／flush 阶段大 payload 读取为 0，新页面重开当前／旧正文、附件和子历史一致。小型旧关联值允许类型归一化，有界字符串前缀读取不等于整段正文读取。异常嵌套数组消息快照会拒绝入队；需先规范化。核心 89 项、消息编辑及会话窗口回归和构建检查通过。

下一步接实际异步消息窗口与编辑／版本选择控制器，再处理 MVU、世界书缓存、前端事件、生成／失败恢复。现在两个业务接口都没有自动执行 effects，正式页面仍走旧整库路径。不要把规划 API、桌面 IDB 测试或代码打包视为原 1.125 GiB APK OOM 已消除。P5 与 P4 剩余设备验收继续保持未完成。

## 消息显示消费者续作（2026-10-24，计划 71／验证 57）

正式页面四份消息行模板已合并为纯显示函数 `conversation-message-row.mjs`，通过现有页面格式化适配器消费。共享函数不会读取或修改历史；消息 ID 属性统一转义。核心 89 项、真实页面编辑／生成重试和记录窗口 DOM 回归通过。正式数据源仍是旧模式，继续实现记录窗口控制器，再逐项接 MVU、宏上下文、前端事件与生成流程。

## 记录窗口交互续作（2026-10-24，计划 72／验证 58）

共享布局提交 `5f880ad`。新增控制器 `record-conversation-controller.mjs` 和 DOM 消费者 `record-conversation-pane.mjs`，已打包为 createRecordConversationController／mountRecordConversationPane。支持有界分页、明确未读正文、完整正文编辑、快捷键、用户截断确认、回复历史查看／切换及失败重试。conversationInfo 可直接读指定会话头；readBody 支持字段选择，编辑只读 content。

运行期接口必须由宿主实现：runMutation 负责实际协调器，canMutate 负责生成／导出守卫，onCommitted 消费缓存／MVU／通知／生成等 effects 并按 receipt ID 幂等；renderFragments／renderBody 提供完整业务格式化。普通保存重试不会重放失败 effects，显式效果重试才会复用同一 receipt。禁止把专项中的简单格式化器和模拟效果接入正式页面后当作功能齐全。

实际 DOM／IDB 专项覆盖窗口裁剪、配额草稿保留、effects 与 refresh 失败阶段、取消、确认后守卫、旧 token、快捷键、版本选择、快速导航、清理重试及新页复读；大正文／cot／附件未请求读取为 0。核心 89 项和构建检查通过。正式 initState 尚未切换，接下来实现真实格式化上下文及业务效果消费者，继续搜索／生成上下文／摘要／角色世界书等按需改造与 APK 验收。P5 仍未完成。

## 角色显示与正则来源续作（2026-10-24，计划 73／验证 59）

控制器批次已提交 `1264d4d`。本批新增 record-display-reader，并由 view 暴露 displayContext(row)、readAvatar(context)、readRegex(context,{ includeScript })。同一 view 固定 settings／角色库／群聊／活动预设；只读选定字段，规则先筛头字段再读执行字段，头像关闭不读图片。外部修改投影不改变内部开关。公共卡片 fallback 和资源 URL 仍由宿主提供。

21 组与实际旧函数的差分通过；大字段守卫未请求读取 0，显式头像 3 块；预算、取消、跨视图、释放保护、旧新版本及租约清理通过。核心 89 项、会话窗口和控制器 DOM 回归通过，构建同步且 CRLF 保持。

下一步继续真实格式化函数的显式依赖边界，并提供替换宏／MVU 环境。旧 applyRegexScripts 仍通过 state 和 replacePlaceholders 获取全库上下文；不能把本批投影直接塞入旧 conv 参数。TavernHelper、远程 HTML／小组件、附件、其余动作和 effects 亦未接全。正式 initState／记录化导入导出入口及原 1.125 GiB APK 往返仍未完成，不得宣称 OOM 已修复。按批验证后本地提交，不推送、不发布、不升版。

## 正则格式化显式依赖续作（2026-10-24，计划 74／验证 60）

上一批 `465fbc4` 已提交。实际 formatMessage／applyRegexScripts 新增 context.regexEnvironment，必需提供 scripts、characterName、userName、rewriteReplacement、replacePlaceholders、renderEmptyMatch 和 context.depth。显式路径不读取旧全局规则／宏／组件及完整 conv；缺失或异步回调直接报错，适配失败不静默回退。旧页面不传该参数，继续走原逻辑。

view.readRegexDepth(row,{maxScan,maxBytes,signal}) 从所属固定快照只读后续 role，计算 user／assistant 深度；预算不足失败，不使用窗口索引或默认 0。返回 depth／scanned／bytesRead，可与 readRegex 的适用性谓词使用同一深度。目前逐次扫描尾部，正式窗口可在固定版本内批量准备，避免多行重复扫描。

14 组新旧格式化对照、90 项核心、21 组显示读取差分及真实读取→格式化衔接、固定版本深度、原页面编辑与九种语言／宽度布局均通过。真实宏、MVU、远程 HTML／公共资源和组件仍未接入，测试回调不能用作产品实现。下一步应提供这些资料的按需适配，再接控制器格式化器；正式启动、其他业务、导入导出入口与 APK 大样本往返仍未完成。保持全计划 active，逐批本地提交，不推送／发布／升版。

## ST／MVU 显示宏续作（2026-10-24，计划 75／验证 61）

上批已提交 `c258f9a`。新增 readMacroContext 与实际 createExplicitDisplayPlaceholderReplacer：固定 view 读取有效提示词、注释、局部变量和已准备 MVU current，再由原宏解释器执行；替换器直接适配 regexEnvironment.replacePlaceholders，每条规则重置只读变量副本和 pick 计数。群聊提示词使用会话当前角色，消息署名仍使用显示角色，不能混用。未准备 MVU 会拒绝，不能在显示时调用旧初始化器读取所有消息。

15 场景 × 11 模板与旧函数一致，实际正则→宏／MVU 执行通过；大字段未请求读取 0，预算、扫描、entries 中途取消、租约保护、跨视图、旧新提交及源变量隔离通过。核心 90 项、显示读取专项、正式编辑及九种布局通过；构建与 CRLF 保持。

下一步是 getwi 的记录世界书查询，须复现 collectMvuWorldBookEntries 的局部／全局顺序、角色过滤、内嵌／raw 卡片世界书、指纹去重和 lookupWorldInfoEntryContent 的最后 exact／首个 partial 规则。renderDeclarativeTemplateSubset 已接受显式 lookupWorldInfo，但现有测试使用可控查询函数，不能直接作为生产实现。之后继续公共资源／远程 HTML、组件 RPC、MVU 重建／效果、控制器格式化器以及其他业务迁移。正式启动和原 APK 大样本往返仍未完成；保持目标 active，逐批验证后本地提交。

## getwi 记录世界书续作（2026-10-24，计划 76／验证 62）

上一批 `e6fa861` 已提交。本批新增 view.prepareWorldInfoLookup(row,{names,...})，固定快照复现世界书来源、全局整体角色筛选、指纹去重与最后 exact／首个 partial 规则，返回可直接交给显式宏替换器的同步 lookup。准备完成后不依赖租约；未知未准备名字报错，真实不存在才返回空。worldInfo／内嵌／raw 来源、静音成员和 disable 原行为均保留。

scalarTextFingerprint 流式扫描正文并保持 UTF-16 FNV-1a；objectEntries 有界处理数字键／重复键。15 场景 × 19 查询与旧函数一致，含实际哈希碰撞。实际正则／宏／getwi 执行通过；大世界书正文未整段解码，未请求消息／附件／描述大 payload 读取 0。预算、取消、租约、跨视图、旧新提交、核心 90 项、宏与快照回归通过。

下一步自动准备模板里的 getwi 名字：必须先保留一次性的 ST 宏结果，再依据 MVU 条件查找需要的世界书，避免为准备数据重跑 random／pick 或悄悄漏查动态模板。可使用现有明确的 lookup 失败来暴露遗漏，不能用空查询替代正式依赖。之后继续公共资源／远程 HTML／组件 RPC、MVU 重建／事件、记录窗口启用及其余业务和 APK 全量往返。目标仍 active，按批本地提交，不推送／发布。

## 自动正则资料准备续作（2026-10-24，计划 77／验证 63）

世界书提交 `32e2623` 后，新增 prepareRecordMessageRegexContext。调用方不再手工列出 getwi 名字：固定 view 读显示、depth、规则和宏，ST 只展开一次，再探测 MVU 实际分支、批量读世界书并完成替换，返回实际 formatMessage 可用 context。无有效规则不加载宏；snapshot editedAt 优先于外部显示投影。

9 组旧函数差分、随机调用次数、未进入分支零查询、世界书 ST 不重复执行、准备期间提交不混用版本通过。显式宏输出、简单占位符和末尾 MVU 插值设有追加前预算，准备阶段另统计中间＋最终 UTF-8 文本。核心 90 项、宏／世界书专项、正式编辑与九种布局通过，构建／CRLF 正常。

下一步继续真实公共资源、rewriteRegexRemoteHtmlReplacement 所需缓存、getMessageTagWidgetHtml／TavernHelper／iframe 等显示依赖，并为最终正则扩张和 HTML 输出制定与实现预算。当前 rewriteReplacement／renderEmptyMatch 仍由宿主提供，测试使用可控函数；不能以空替身直接启用正式记录 UI。宏与 getwi 的实际准备已接通，但完整富文本消费者、MVU 业务效果、其他业务、正式 initState 和 APK 大样本往返仍未完成。按批本地提交，目标保持 active。

## 正则最终输出预算续作（2026-10-24，计划 78／验证 64）

上一批自动准备已提交 `fbde25b`。显式正则增加 maxOutputCodeUnits／maxReplacementSteps，默认 8 Mi UTF-16 单位／200000 次；异步准备器验证并传入。捕获展开、match、整段替换、trim 和组件围栏均计量后执行；同次多规则共用步骤，重用 context 的下一次格式化重新计数。保持美元替换、命名捕获、Unicode 零长度前进等旧语义。旧页面未启用这些限制。

22 组差分与边界、核心 90 项、自动准备及显示读取回归通过，正式编辑及九种语言／视口布局回归通过，见验证 64。超限明确失败，不返回半成品。不能中断单次 RegExp.exec 的灾难性回溯，HTML／iframe 及宿主回调内部资源仍需约束。

下一步是实际远程 HTML 缓存重写、消息标签组件脚本的记录读取／去重及有界渲染。脚本去重发生在 enabled 过滤之前，禁用的同 id／同正文签名仍可屏蔽后续条目；无 id 的大正文签名需流式长度与首尾读取，不能只跳过禁用脚本。继续完成真实格式化器、业务 effects、正式启动、其他消费者和 APK 大样本往返。全计划尚未完成，保持按批本地提交，不推送／发布／升版。

## 消息标签脚本来源续作（2026-10-24，计划 79／验证 65）

正则预算提交 `dc86805`。新增 view.readMessageTagScripts(context)，只读取消息角色的必要 TavernHelper 脚本字段，精确保留来源与禁用先去重规则；缺 ID 的正文以流式长度＋首尾 80 UTF-16 单位签名去重。scalarTextFingerprint 新增可选 edgeCodeUnits，不改变默认返回和旧世界书哈希。记录脚本数组可直接交给共用 collectMessageTagWidgetsFromScripts，旧页面也委托这个实际解析器。

14 组差分、群聊消息角色、大正文流式签名（6 块）、未请求大字段零读取、取消／预算／跨 view／固定版本通过。核心 90 项、快照／世界书及 30 张社区卡片兼容通过。下一步补真实有界 PLAYER_NAMES 注入与远程 HTML 缓存快照适配，再与正则自动准备器衔接。最终 HTML／iframe、MVU effects、正式入口和 APK 往返仍未完成，保持逐批本地提交。

## 真实资源回调续作（2026-10-24，计划 80／验证 66）

脚本来源提交 `c9f794e`。createExplicitRegexRemoteHtmlRewriter 捕获明确传入的宿主缓存，createExplicitMessageTagWidgetRenderer 捕获实际组件解析结果；二者可直接作为自动正则准备器的 rewriteReplacement／renderEmptyMatch。组件名字按分段和分块 JSON 转义计量，保持旧美元替换语义；缓存与组件都检查准备／输出预算，准备后不随源对象修改或 view 释放改变。

52 组组件差分、缓存对照及边界测试、真实记录脚本→解析→资源→宏准备→formatMessage 链路通过；禁止旧隐式资源访问后仍成功。核心现为 91 项全部通过，构建同步且 CRLF 保持。不存在网络下载或 iframe 交互验收，不能扩大这些证据的范围。

接下来将真实格式化文本接入最终 HTML／iframe 消费者，继续公共头像／附件、TavernHelper 授权与 RPC、MVU 重建和事件／生成等业务 effects；随后才能完成正式记录启动、记录化导入导出入口及原 1.125 GiB APK 保存／重启／合并／编辑／再导出哈希往返。全目标仍 active，本地逐批提交，不推送、不发布、不升版。

## HTML 实际渲染续作（2026-10-24，计划 81／验证 67）

上一批资源回调提交 `9d54b73`。记录模式 renderAssistantContent 要求 regexEnvironment＋renderEnvironment，后者含 messageDomId、renderFrame 和预算。CSS 直接按显式 ID 作用域化；共用分段／Marked／高亮／布局／DOMPurify 输出，避免读取旧 msg／conv／character。输入默认 2 Mi、阶段／合计 HTML 默认 8 Mi UTF-16 单位，最多 256 段及 10000 CSS 步骤；超限报错，计数每次重置。

13 组真实 HTML 新旧差分、预算／错误依赖／异步回调拒绝通过；核心 91 项、旧对白／状态栏、正式编辑和九种布局通过。仅帧回调契约被验证，测试替身不能作为生产 runtime。下一步必须处理实际帧注册所需角色脚本／远程来源／身份／授权及失败清理，迁移 RPC 和业务效果；还需公共头像、附件及异步窗口准备。最终正式启动、导入导出按钮和原 1.125 GiB APK 全量往返仍未完成，目标保持 active，逐批验证后本地提交。

## 实际运行时脚本资料续作（2026-10-24，计划 82／验证 68）

上一批 HTML 渲染提交 `9849bdd`。新增 view.readFrontendScripts(context)，返回实际 selected／skipped／totalBytes；来源和去重与消息标签读取共用，保留数组／禁用项的唯一索引，因此默认 ID 与名称不漂移。禁用和重复项不读 type／正文，非 script 类型也不读正文。流式正文分析保持 trim、TextEncoder 字节数、宿主／标签脚本分类和旧跳过原因顺序，超大脚本不整段物化。

默认 runtime 上限 3 MiB／8 MiB／32 条；字段、指纹和正文扫描有独立拒绝预算。scalarTextWindows 的生成器持有操作，必须消耗完或 return 后才能释放快照。432 组分析、22 组实际选择、大样本流式 33 块与无关读取 0、生命周期／取消和共用标签／快照回归通过；核心 92 项、构建及 CRLF 检查通过。

下一步将这些真实脚本结果连同远程 HTML URL、角色名、会话／消息身份和 L3 设置接入帧准备／注册，再迁移授权与 RPC，处理失败清理。不要用部分假角色调用旧 selectFrontendPinnedCardScripts，也不要把此读取 API 当作 iframe 已正常运行。正式记录 UI、业务 effects、导入导出入口和原 1.125 GiB APK 往返仍未完成，保持全目标 active，逐批本地提交。

## 帧资料与条目构建续作（2026-10-24，计划 83／验证 69）

上一批提交 `f581ca7`。新增固定身份／角色 URL 读取和 prepareRecordFrontendFrameFactory，记录工厂与旧入口共用实际条目／占位 HTML 构建器；canonical 脚本 JSON 分块生成，source／manifest 有预算。36 组冻结旧函数差分、无关大字段读取 0、核心 92 项、正式编辑及九种布局通过。

记录条目尚不注册；旧 getFrontendRpcContext 收到 recordIdentity 报 RECORD_RUNTIME_REQUIRED。下一步仍须真实记录宿主的注册／挂载、授权、MVU／RPC 与失败清理。不能把准备工厂接到旧 registry 后宣称运行时迁移完成。

额外旧 Phase 3 冒烟 parentBlocked／closure 失败，已在 f581ca7 基线复现。夹具把已重写到本帧的 parent.document 当作真实父文档，并错误假定闭包仅一模块；下一批应改用无法被兼容重写的真实 WindowProxy 访问及依赖完整性检查，保留断网、opaque origin、Native 隔离和变量权限检查。全计划仍 active，正式记录入口和 APK 全量往返未完成。

## Phase 3 冒烟修复续作（2026-10-24，计划 84／验证 70）

帧准备提交 `9d21ad8` 后，已修复旧冒烟对兼容 parent.document 代理和单模块闭包的错误假设。真实 parent／top 隔离、代理本帧归属、完整依赖／哈希／字节数与其他原有检查共九项全部通过，Phase 3 为 1/1。构建同步和 diff 检查通过。下一步继续实际记录帧生命周期及授权／RPC；正式记录启动、其他业务与原 1.125 GiB APK 往返仍未完成。

## 历史 MVU 读取续作（2026-10-24，计划 85／验证 71）

上一批提交 `4e2f33c`。新增 record-mvu-snapshots 和 view.readMvuSnapshots；实际 prepareRecordMvuSnapshots 绑定现有纯 MVU 解释器，从固定快照 initial 单次重放至最大请求位置，只保留最多 200 个指定状态。保留选中 swipe、手动数据归属与覆盖顺序，明确读取／扫描／中间状态／输出预算。未准备 MVU 拒绝，不隐式初始化或写入。返回 revision／conversationKey，结果独立于 view 的后续释放。

20 场景、81 个历史状态差分通过，包含 205 条消息跨检查点、真实解释器中间膨胀预算、取消／租约／请求与结果隔离。无关大 payload 读取 0；核心 92 项、帧资料 36 组及构建检查通过。原解释器内部峰值仍未约束，尚无跨调用检查点缓存。

下一步继续真实 RPC 消息查询，保留 getFrontendRpcMessages 的 system 过滤、范围／before／after、末尾 limit 及 getMvuDataForMessage 的 ID／messageId／索引定位差异（含重复或数字 ID）；不能直接将所有 messageRef 当作 raw index。仍需 MVU 初始化、变量写入／事件、帧注册挂载与授权、其余消费者和正式启动，以及原 1.125 GiB APK 往返。全目标 active，按批本地提交，不推送／发布／升版。

## 前端聊天查询续作（2026-10-25，计划 86／验证 72）

上一批提交 `ce7f4e1`。新增 record-frontend-messages、view.readFrontendMessages 和实际 readRecordFrontendRpcMessages，固定快照扫描身份后选择消息，只读取返回字段，结合一次历史 MVU 重放。保留过滤后范围、before／after、末尾 limit、局部默认 ID、原始 mesid，以及数字 ID 作为变量位置、重复／字符串索引的最早匹配。无法定位的数字引用按需读取已准备 current；正常历史查询不读 current 正文。

完整 15×29＝435 次旧 RPC 差分通过；读取／输出预算、取消、快照身份、查询捕获、结果独立和大字段读取 0 通过，历史 MVU 81 状态与核心 92 项回归通过。日常用例保留基本查询全矩阵与身份／长历史的必要组合，减少重复重放。未准备 MVU 仍拒绝，数字 NaN limit 不沿用旧无限返回行为，而是明确报错。

下一步实现帧身份的实时定位和 RPC 变量／角色／上下文读取，再接真实授权与 dispatcher；查询结果有 messages 字段及 revision／conversationKey，不能把整个计量信封当作旧 RPC 数组。还需 MVU 初始化／写入／事件、帧挂载生命周期、其余消费者、正式启动和 Android 大样本往返。当前全目标 active；继续逐批本地提交，不推送／发布／升版。

## 帧身份与变量读取续作（2026-10-25，计划 87／验证 73）

上一批提交 `db2f2e9`。身份现在由私有 WeakMap 登记，resolveFrontendIdentity 在同一存档 head 恢复精确消息行，跨新 head／复制对象拒绝。readRecordFrontendRpcVariables 经实际 MVU 解释器读取历史或 current，再按旧语义补入局部变量；跳过保留键和已有键的正文。身份恢复和读取共享一次 view 操作，请求与预算在首次 await 前固定。

10×18＝180 次旧 RPC 对照通过；身份生命周期、取消、预算、返回隔离和大 payload 读取 0 通过，帧资料 36 组与核心 92 项回归通过。首次浏览器审批因额度不足未执行，额度恢复后重新审批并验证，未绕过限制。本批仍未接入旧全局 registry 或 dispatcher。

下一步继续角色／上下文／宏等 RPC 读取适配，并提供宿主授权及生命周期接线；帧身份目前按整个存档 head 失效，写入后的重渲染／重新签发必须随效果一起接通。变量默认引用兼容旧 DOM ID 首匹配，不可将其直接作为变量写入位置；写入需独立校验源 assistant。MVU 初始化／写入／事件、其余消费者、正式启动和原 1.125 GiB APK 往返仍未完成。全目标 active，按批本地提交，不推送／发布／升版。

## 只读 RPC 组合续作（2026-10-25，计划 88／验证 74）

上一批提交 `1615f48`。新增实际 handleRecordFrontendReadRpc 和 view.readFrontendRpc，组合聊天、当前／最后 ID、最后索引、角色、主题、变量、上下文八个方法；读取前后调用现有能力检查，读取中撤权／停止／换 token 不返回结果。请求参数在首次 await 前固定，整个操作持有同一 view。getContext 只读当前会话角色名，getCharacter 才读完整三字段，返回协议值而非内部计量信封。

抽出共用消息身份筛选，最后 ID／索引无需正文或 MVU；保留旧最多 50 条窗口的索引语义。9 类会话／90 次实际旧分发器对照、权限与撤销／预算／大字段零读取通过，消息 99 次与核心 92 项回归通过。此入口尚未接入全局事件监听和 registry；能力标志校验不替代源窗口与 manifest 授权验证。

下一步继续 substituteMacros／formatAsDisplayedMessage 的真实记录上下文适配，然后接完整帧宿主生命周期、授权、写入和事件。普通无 MVU 会话的初始化／确认无需初始化路径仍须在启动／事务中落实，聊天变量读者不会伪造空值。其余消费者、正式记录启动和原 1.125 GiB APK 往返仍未完成。目标保持 active，逐批本地提交，不推送／发布／升版。

## 宏 RPC 续作（2026-10-25，计划 89／验证 75）

上一批提交 `c68ea6a`。substituteMacros 已接入组合入口；实际解释器保留一次 ST／random／pick 展开、活动会话 current／世界书的第一轮 MVU，以及帧历史变量的第二轮 MVU。char 名称用帧会话当前角色，提示词／注释／ST 变量用活动会话，不能混同。无活动会话时共用资料读取器只准备设置默认值并跳过第一轮 MVU。

9×11＝99 次实际旧函数对照通过，随机调用次数一致；世界书注入文本不重跑 ST，第二轮没有世界书会话。独立输入／输出预算、撤权／取消／固定版本与大 payload 读取 0 通过，其余八方法 90 次及核心 92 项回归通过。

下一步实现 formatAsDisplayedMessage：旧入口显式 conv／character 来自帧会话，currentMessage 按旧 DOM ID 首匹配，sourcePlacement 固定 AI_OUTPUT；其正则替换中的 replacePlaceholders 仍可能使用活动会话。不能直接套当前消息显示准备器而忽略这些区别。之后仍需完整帧挂载、来源／manifest 授权、MVU 初始化／写入／事件、其余消费者和正式记录启动及原 APK 大样本往返。目标保持 active，按批本地提交，不推送／发布／升版。

## 显示格式化 RPC 续作（2026-10-25，计划 90／验证 76）

上一批提交 `698157d`。formatAsDisplayedMessage 已加入实际记录只读 RPC 入口。源文件 `src/record-frontend-format.mjs` 组合身份／深度、显示规则和活动会话宏资料；`createRecordDisplayReader.frontendContext` 负责会话角色及缺角色时的群聊当前发言者回退。宿主 `formatRecordFrontendMessage` 调用实际 formatMessage、远程 HTML 缓存适配器和组件解析器，不调用旧 state。sourcePlacement 固定 AI_OUTPUT，默认消息取 DOM ID 首匹配，宏没有帧变量第二轮。

下一步接完整记录帧宿主与 dispatcher，验证 registry／消息源窗口／manifest 授权，并在存档 head 改变后重签身份与重挂载。已有读取入口只有能力标志与帧 token／identity 的前后检查，不能代替消息来源授权。还需 MVU 初始化／事务写入／事件、其余消费者、正式记录启动和原 1.125 GiB APK 恢复／保存／重启／再导出验收。目标保持 active，按批本地提交，不推送／发布／升版。

本批验证：格式化 204 次旧行为对照、宏 99 次、其余八方法 90 次、显示读取器 21 组及核心 92 项通过；无关大 payload 读取 0。详见验证 76 与 `/tmp/ot-record-format-rpc-final.log`。

## 记录帧传输续作（2026-10-25，计划 91／验证 77）

上一批提交 `a6b49b1`。新增 attachRecordFrontendRpc／detachRecordFrontendRpc／dispatchRecordFrontendRpc，私有 WeakMap 保存 application 和真实 iframe 绑定，不持有长期 view。handleFrontendRpc 对记录帧直接分流；window listener 传递真实 source／origin，L3 传递固定专用 port。每次请求在授权检查后取得当前 view，完成并释放后回复；参数、并发、截止、撤销、导航与版本变化均有边界。application 公开租约释放失败现在可经 retryCleanup 回收。

下一步须完成异步记录挂载器。attachRecordFrontendRpc 的契约是 iframe 首次文档加载完成后绑定，后续 load 会自动解除；挂载器还须协调首次消息握手。初始变量应复现旧 getMvuDataForMessage(conv, rpcMessage && (rpcMessage.id || rpcMessage.messageId))，不能直接套入补充局部变量的 getVariables。已有 prepareRecordFrontendFrameFactory 仍只生成 entry，正式 mountFrontendFrames 仍会取旧上下文，不能直接将记录 entry 塞进去启动。需复用现有授权 UI、frame document、L3 broker 与 mount chrome，并接入变更后的重签身份／重挂载。

验证：真实 sandbox iframe 十方法及 MessagePort 一方法共 11 次回复，来源／manifest／撤权、租约故障重试、释放期间版本变化、导航解除及预算通过；应用、核心 92 项和原 L2 smoke 1/1 回归通过。完整计划保持 active，逐批本地提交；无推送／发布／升版。其余消费者、MVU 初始化／写入／事件、正式启动与原 1.125 GiB APK 往返仍未完成。

## 记录帧挂载续作（2026-10-25，计划 92／验证 78）

上一批提交 `f2a5c4b`。renderRecordFrontendFramePlaceholder(factory, source, application, options) 注册 entry 和私有 application owner；mountFrontendFrames 对记录 entry 调用 mountRecordFrontendFrame，取得当前 view、读 bootstrap 变量、释放后复用 installFrontendFrame。共用入口现在返回记录任务的 Promise.all；旧帧安装仍同步，记录单帧错误在占位符显示并作为结果中的 error 返回。直接调用 mountRecordFrontendFrame 的错误会 reject。

readFrontendBootstrapVariables 专用语义是旧 DOM ID 首匹配后取 id || messageId，且不补 ST local；不能改回普通 getVariables。无 variables.read 时不读 MVU，缺失 MVU 的有权卡片仍等待后续初始化事务实现。记录 L0–L2 文档启用 waitForHost，在首次 load 完成绑定后 flush 队列；L3 绑定发生在发送 broker init 前，后续卡片端口握手沿用原实现。后续文档导航仍解除绑定；当前挂载 view 不长期保留。

本批实际 L0／L3 挂载、10 组 bootstrap 对照、原变量 180 次、传输 11 次、核心 92 项和旧 L1／L2／L3 smoke 3/3 通过，无关大 payload 读取 0。详见验证 78。下一步把记录消息 pane 的渲染／授权回调／变更效果接到新注册与挂载 API，补齐重签身份和卸载，再继续 MVU 初始化／写入／事件、其余消费者及正式启动和 Android 大样本。目标 active，逐批本地提交，无推送／发布／升版。

## 富文本记录窗格续作（2026-10-25，计划 93／验证 79）

上一批提交 `4181658`。controller.prepareDisplay 提供当前有界 rows、view、draftRow 和取消 signal；pane 现在接受异步 prepareDisplay 适配器，接管返回对象的 renderFragments／mount／dispose 及帧动作。同步 renderFragments 兼容接口仍可用。宿主 prepareRecordConversationDisplay 组合真实正文渲染器，保持受限读取并注册实际记录帧；授权／撤销通过私有刷新回调重新呈现。每次显示刷新释放旧帧，编辑保存后取得新身份。detachRecordFrontendRpc 现在返回可等待的在途请求清理，recordFrontendRpcDrains 保留提前解绑后的清理任务。

专项覆盖实际 Markdown／CSS、授权握手、编辑保存身份、导航／关闭、异步准备取消、注册后异常和预算，旧 state 被禁止访问，无关大 payload 读取 0。核心 92、传输 11 次、挂载与控制器回归、旧 smoke 3/3 通过，见验证 79。完整授权弹窗由测试结果替代，MVU 变更回调仅记录 receipt；不要扩大验证结论。

下一步继续记录消息 UI 的头像／cot／附件及其余动作，接 MVU 初始化／写入／事件和真实提交效果；随后其余消费者、正式启动、恢复和原生导出的记录来源，以及原 1.125 GiB APK 恢复／保存／重启／再导出。当前正式 initState 仍走旧整库路径，原 V8 OOM 尚未完成端到端修复。目标保持 active，逐批本地提交，不推送／发布／升版。

## 记录消息媒体呈现续作（2026-10-25，计划 94／验证 80）

上一批提交 `ba1072b`。prepareRecordConversationDisplay 已接真实头像、思考过程和附件渲染。renderAssistantNameAndAvatarHtml／renderMsgAvatarHtml／renderCotBlock／renderMessageAttachments 接受显式参数时不读旧 state；t 的第二参数是显式语言，旧单参数调用保留原行为。prepareRecordMessageRegexContext 支持验证后的 sourcePlacement，以 REASONING 单独准备思考过程规则。

view.readAttachments 默认 8 MiB／200 项，逐字段读实际显示图片，跳过无用字段；长 prompt 用 textPreview 前缀，不读取完整文本。短 prompt 允许 null 并保持空字符串行为。大附件超预算明确失败，后续如需完整展示应接流式 Blob 生命周期，不能静默截断 dataUrl。

本批富文本／媒体实际流程、附件大字段守卫、21 组显示读取器差分、9 组正则、消息控制器、核心 92 和旧 smoke 3/3 通过。详见验证 80。下一步继续消息元信息与动作，MVU 初始化／事务写入／事件和真实提交效果，之后正式启动、其余消费者与恢复／导出来源及 APK 大样本。目标 active，逐批本地提交，无推送／发布／升版。

## MVU 变量替换事务续作（2026-10-25，计划 95／验证 81）

上一批提交 `42b5522`。src/record-mvu-replace.mjs 提供有界同步 captureRecordMvuValue 和 planRecordMvuReplace；application.enqueueMvuReplace 先捕获 value／replay，再沿用 enqueuePlannedChange，在读取租约释放成功及 revision 检查后接受整批操作。调用方必须 flush 成功才消费 effects.mvuUpdate，不应在重试时重复规划已接受的操作。

record-mvu-snapshots 将原读取主体抽为内部 readSnapshots，常规 readRecordMvuSnapshots 语义不变；replayRecordMvuReplacement 以替换值为完整检查点，仅扫描目标之后的历史。写入精确 messageIndex，swipe owner 与后续 manual 行为保持旧语义；生产 RPC 仍需按旧 ID／DOM 定位规则解析目标，不能直接假定 entry 的原始位置就是旧写目标。

13 组旧实现差分、磁盘满与释放故障重试、请求捕获／陈旧版本／旧快照隔离、关闭重开均通过；旧 MVU 81、变量 180、bootstrap 10、核心 92 与富文本回归通过，见验证 81。未读无关大字段。后续接实际写 dispatcher 的权限／身份／单卡写者和提交后事件，再补 MVU 初始化资料；随后其余消费者、正式启动、恢复／导出与原 1.125 GiB APK 往返。目标保持 active，逐批本地提交，不推送／发布／升版。

## 卡片变量事务适配续作（2026-10-25，计划 96／验证 82）

上一批提交 `922b423`。src/record-frontend-mvu-write.mjs 负责同步输入捕获、四种方法的纯计算和两阶段消息头定位。view.readFrontendWriteTarget 先验证精确签发身份和存储 head，再读目标。application.enqueueFrontendMvu 需要显式同步 authorize(target) 返回 true；读取前、读取后、释放后以及 planRecordMvuReplace 释放后正式入队前再次调用。返回 changed／result／target／effects，只有入队，没有隐式 flush 或事件。

64 次实际旧 RPC 差分通过；数字 ID 跳到非 assistant 明确拒绝。target.writerKey 是旧算法的 key，但本批没有登记 frontendVariableWriters，调用方必须在入队接受后维护单卡写者。空或纯 test 补丁不写；部分成功返回 applied/errors。捕获 variables.mvu／target／replay 预算，替换精确 1 Mi UTF-16 边界有断言。

下一步实际 dispatcher 接线必须先解决保存失败与帧生命周期：不能在 commit 后继续用旧 head 身份；不能在 RPC 仍活跃时 await 一个会等该 RPC 卸载的 pane 刷新；不能把已接受但 flush 失败的变更当成未执行而重算 delta。应结合 controller 的 pending receipt／retrySave／retryEffects，安排成功回复、事件、view 更新及帧重签。然后接首次 MVU 初始化与完整消费者／正式启动／恢复导出。目标 active，逐批本地提交，尚无新增 APK 验收。

## 记录卡片实际写入续作（2026-10-25，计划 97／验证 83）

上一批提交 `d36ac34`。为每个记录 controller 创建一次 createRecordFrontendMvuWriter(app, controller, () => pane.synchronize())，把返回函数作为 prepareRecordConversationDisplay 的 writeVariables；不要每次重绘新建适配器。记录 entry 的私有 owner／ready 映射由显示资源 dispose 清理。dispatcher 对写方法复用来源、manifest、capability、绑定、deadline 检查，未配置 owner 仍拒绝。

controller.writeFrontendMvu 的 pending.kind 为 variables。保存后进入 rebase，按原窗口位置和原正文预算取得新行／身份，不移除原帧；重签后发事件，再调用通用 onCommitted。通用消费者须识别 effects.mvuUpdate，不能误触发生成。变量重试使用同一接受变更／receipt，pane 的恢复按钮不全量重绘，避免丢掉旧帧待接收的结果和事件。messageAt 仅按明确位置取得单条有界行；重签阶段要求 revision 与接受变更一致，遇到额外存储变更明确失败而非给变更过的源码续权。

真实 L0 iframe 和 L3 broker 写后读取、双卡写者、队列撤权、加载就绪门、写满重试与效果重试通过；核心 92、旧读取 11、控制器、富文本、挂载和旧 smoke 3/3 通过。详见验证 83。正式记录 initState 尚未接通，接下来实现 MVU 首次初始化（世界书／扩展／问候语／schema 来源和 ST 变量种子），再补其余消费者与启动／恢复／导出，并完成 APK 原 1.125 GiB 大样本。目标 active，逐批本地提交，无推送／发布／升版。

## MVU 首次初始化事务续作（2026-10-25，计划 98／验证 84）

上一批提交 `067d6ee`。src/record-mvu-initialize.mjs 提供 planRecordMvuInitialization；application.enqueueMvuInitialization 捕获选项并复用 enqueuePlannedChange 的修订校验、先释放后入队和清理重试。宿主 enqueueRecordMvuInitialization(application, options) 注入真实纯函数；调用方提供 conversationKey／expectedRevision，可选 force、now 和预算。默认 ensure 语义跳过有效 MVU；force 允许覆盖损坏的旧容器。

世界书 visitor 与 getwi 共享遍历／过滤／指纹规则；charactersOnly 用于已有初始对象的升级，避免读取无用世界书。来源、脚本、问候语和 ST 种子顺序见计划 98。replayRecordMvuInitialization 在无旧 MVU 时从明确初值开始回放；正常只读入口仍要求已初始化。变量状态、ST 种子和问候语索引同批入队；effects.mvuInitialized 仅是待投递事件，必须在 flush 成功后由拥有保存流程的控制器消费。

36 组旧实现差分、写满／租约释放故障重试、旧快照隔离、关闭重开、无关大字段读取守卫、流式标记扫描和现有 MVU／世界书／实际写传输回归通过，详见验证 84。测试使用实际宿主解释器，但还没有把初始化接进会话打开 UI。

下一步在记录 controller 的显式打开／恢复流程安排初始化、持久化与事件重试，完成后再准备显示和挂载变量卡片，避免读 RPC 隐式写入或无标记会话反复初始化。继续其余消费者、正式启动／恢复／原生导出来源和原 1.125 GiB APK 完整往返。当前正式 initState 仍走旧整库路径；目标保持 active，逐批本地提交，不推送／发布／升版。

## 会话打开初始化续作（2026-10-25，计划 99／验证 85）

上一批提交 `d2cbd38`。创建 controller 时展开一次 createRecordMvuInitializationLifecycle(application, limits)，得到 initializeConversation／onInitialized；保留原 runMutation／canMutate／onCommitted。初始化事件在 flush 后通过 onInitialized 投递，再调用通用 onCommitted；后者须识别 effects.mvuInitialized，不能当作消息编辑触发生成。通用效果失败的显式重试使用同一 receipt，宿主生命周期仅保存最近投递 receipt 去重。

controller.current.opening 表示尚未完成打开；pending.kind=initialization 与 variables／message 分开。pane.open 使用 controller.open 的 beforeOpen 回调等待旧显示 dispose，再开始初始化。规划失败点击“Retry opening conversation”，已接受变更按 save／effects-failed／refresh 阶段恢复。不要在 pending 阶段重新执行初始化或重新挂载卡片。

排队导航会在真正执行前再次 ensureSettled；已接受初始化完成保存后才响应原导航取消。close 等待 chain 后重新检查 pending，遇失败会解除 closing，让恢复操作仍可执行。真实 IndexedDB／DOM 故障测试及从无 mvu 开始的 L0／L3 写传输、现有控制器、富文本和核心回归通过，见验证 85。

下一步处理无 MVU 标记会话的变量读取和首次变量写入：旧 ensure 返回无 mvu 时读空 MVU（普通 RPC 还合并 ST local），后续核对实际 replaceMvuDataForMessage 确认，旧首次替换仅保存消息手动变量，并不会强制创建 mvu。此处原“强制初始化”的判断已纠正。记录路径应通过显式已准备状态恢复这种读取／手动写入语义，不能重新引入读时隐式写入。之后继续其余消费者、正式 initState、恢复／原生导出及原 1.125 GiB APK 往返。目标 active，逐批本地提交，无推送／发布／升版。

## 无标记变量兼容续作（2026-10-25，计划 100／验证 86）

上一批提交 `aabb6a6`。先纠正旧语义：replaceMvuDataForMessage 不会强制初始化无标记会话，只写消息手动变量，getMvuDataForMessage 仍返回空 MVU；普通 RPC 合并 ST local，bootstrap 不合并。已通过真实旧 RPC 差分验证，不要为了让写后读取看见手动值而擅自创建 mvu。

application.enqueueMvuInitialization 的无标记结果带 emptyMvu:true，在本 application／当前修订缓存最近 128 个会话。acquireConversationView 将该修订的准备状态复制给 view；view 覆盖各变量消费者的 allowEmpty，不能信任调用方传入的值。通用编辑、reload、重开或缓存淘汰后新 view 须重新准备，已有固定快照的确认仍有效。这个缓存不写入备份。

enqueueMvuReplace 根据内部缓存设置 allowEmpty；手动变量分支不写 mvu.current、不读旧正文／手动值，保存后仅把本会话确认带到新修订。其他调用方不能靠传 allowEmpty 绕过缺失初始化检查。仍复用单卡写者、签发身份、接受后保存、重签和事件重试。以后真正出现初始化标记时，常规初始化回放会采用已保存的手动检查点。

234 次变量差分、13 次 bootstrap、96 次写差分、准备状态隔离／伪造参数／重开／写满重试及后续初始化、真实卡片无标记读写和既有 MVU／核心回归通过，见验证 86。接下来继续记录消息剩余元信息与动作、生成上下文／摘要／搜索／角色／世界书／预设／设置消费者和写入，再完成正式启动、恢复合并、原生导出来源及 APK 原 1.125 GiB 完整往返。目标 active，逐批本地提交，无推送／发布／升版。

## 记录消息删除续作（2026-10-25，计划 101／验证 87）

上一批提交 `8e40665`。application.enqueueMessageDelete 接收 conversationKey／messageIndex／expectedRevision，首次返回 RECORD_CONFIRM_REQUIRED，包含 extraCount／removedMessages；确认后 confirmed:true 才入队。应通过 createRecordMessageDeletionLifecycle(app, {lang, stopSpeech, summaries, replay, ...limits}) 配给 controller，使用真实 normalizeMvuData／applyMvuContent 和玻璃确认弹窗。创建一次并保留生命周期，保证同一 receipt 的删除事件去重。

删除事务同时更新消息、摘要 invalid 状态、收藏、mvu.current、updated 和缓存字段；不更改 _wiTimedEffects。用户连带最多两条紧随回复，主回复连带任意位置的关联 second。replayRecordMvuDeletion 跳过被删消息，在原末尾位置取得剩余历史当前值。缺失 MVU 不隐式初始化；经过显式无标记准备的会话，由 application 私有状态携带空 MVU 读取资格。

snapshot.summaryTextPresent／summaryMessageInfo 与 view.readSummaryCoverage 提供流式只读摘要判定；来源字节／节点、元信息和扫描数量均有预算。coverage.invalid 只包含单独验证失败且原标 valid 的摘要；重叠但各自有效的摘要不改状态，selected 单独做无重叠选择。不要在后续消费者中把片段消息伪装为完整会话再调用旧摘要函数。

controller.pending.kind=deletion，保存失败使用 retrySave，效果失败使用 retryEffects，刷新失败只恢复窗口。onDeleted 在 flush 后运行，再进入通用 onCommitted；后者须消费 refreshFavorites／invalidateWorldInfo 等效果而不能触发生成。stopSpeech 是宿主提供的回调；当前记录窗格还没有语音按钮。pane 配置了删除生命周期才显示按钮，窗口行身份仍来自绑定，不从 DOM 猜消息 ID。

20 组旧实现差分、真实确认弹窗／写满／过期确认／撤权／效果去重／空窗口及空变量状态保留、既有记录和 MVU 回归、核心 92 项通过，详见验证 87。继续消息剩余动作、生成上下文／摘要历史／搜索／角色／世界书／预设／设置消费者与写入，之后正式记录 initState、恢复合并、原生导出及原 1.125 GiB APK 往返。目标 active，逐批本地提交，不推送／发布／升版。

## 编辑／切换变量原子更新续作（2026-10-25，计划 102／验证 88）

上一批提交 `6f415fd`。application.enqueueMessageEdit／enqueueResponseSwitch 现在先执行原消息 planner，再调用 completeRecordMessageMvu；有有效 MVU 的变更必须提供 normalizeData／applyContent。创建 controller 时展开 createRecordMessageMutationLifecycle(app, {replay, preview, ...limits})，取得 planEdit／planSwitch；不要将解释器塞到旧全量 state。没有 MVU 或无内容变化时不初始化也不要求回放。

createRecordSnapshotDraft 复用原持久化补丁语义；createRecordSnapshotPreview 为事务完成器提供字段、数组页及有界物化读取，原记录不写入、不发布，也不复制无用大正文。预览句柄不能与原 snapshot 句柄混用。预览依赖调用方持有的原租约，不拥有单独需要释放的存储资源；节点默认 100000、累计来源元信息默认 2 MiB，MVU 回放继续使用原字段／总读取／状态／输出预算。

mvu.current 操作追加到原消息批次，mvuRebuilt:true／rebuildMvu:false 告诉通用消费者无需第二次变量写入。截断重新生成时先回算到保留历史，实际生成链路尚未接入记录消费者。controller 的编辑和切换都增加 beforeEnqueue，长时间规划后再次检查取消／写权限；保存重试继续使用同一已接受批次。

9 组变量对照、控制器编辑／切换、入队前撤权、预算／取消、写满重试、固定快照、重开和无关大字段 0 读取已验证。独立模块测试服务器须包含 record-summary（snapshot reader 已导入它）；本批已修复相关测试依赖列表。完整摘要复核、消息更新通知／生成消费者及其余动作仍需继续，再完成正式记录 initState、恢复合并、原生导出与原 1.125 GiB APK 往返。目标 active，逐批本地提交，不推送／发布／升版。

## 编辑／切换摘要复核续作（2026-10-25，计划 103／验证 89）

上一批提交 `b0e0929`。原 record-message-mvu.mjs 被 record-message-completion.mjs 替代，导出 completeRecordMessageMutation；application 的编辑／切换入队前先做原 planner，再在一次修改后预览上完成摘要复核和 MVU。宿主 createRecordMessageMutationLifecycle 新增 summaries 预算捕获，effects.summariesRevalidated 标记已完成；不要在保存后补一个独立摘要写入。

record-snapshot-preview 新增 summaryTextPresent／summaryMessageInfo，内部是不可修改的 RecordValue 适配器，原正文来自 scalarChunks，字面量来自流式序列化。容器只展开引用，整数键排序匹配 JSON。摘要来源字节／节点预算与预览累计元信息／节点预算共同限制工作；任何失败都在 admission 前返回。

readRecordSummaryCoverage 先收集来源和消息身份，再读取会影响来源区间的候选正文及图片；重复 ID 必须保留“最后身份位置／最后合格候选”语义，不能仅按物理位置裁剪。缺失的真值 ID、重复来源、非字符串指纹等可提前 invalid。正常无重叠选择仍保持原先排序。这个优化同时服务删除和只读 view。

修复的新增行为包括：second 切换后图片／新候选消息破坏覆盖，以及恢复用户版本索引不变但指纹字段变化。既有差分的 same-user-version 预期已明确增加真实 markStaleSummaries；消息／版本数据仍按旧行为比对。12 组操作、32 组混合历史、流式指纹、0 次无关大字段读取、预算／取消／写满／固定快照／重开和已有回归通过，见验证 89。

继续消息更新通知与生成效果消费者、其余消息动作，再完成生成上下文／摘要历史／搜索／设置等消费者及写入、正式记录 initState、恢复合并、原生导出与原 1.125 GiB APK 完整往返。正式启动仍走旧整库路径，目标 active，逐批本地提交，不推送／发布／升版。

## 消息更新通知续作（2026-10-25，计划 104／验证 90）

上一批提交 `5f01abe`。createRecordMessageMutationLifecycle(app, options) 现返回 planEdit／planSwitch／onMessageUpdated，整体传入 controller；每个 controller 只创建一次以保留回执去重。通知在 flush 后、通用 onCommitted 前执行。只有 effects.notifyMessageUpdated 才发 MESSAGE_UPDATED，版本切换和重新生成不使用该事件。

application.acquireCommittedRead({head,signal}) 打开指定已发布代，不 flush 当前队列，也不返回可写的 revision token。租约由 application 管理；事件消费者读取失败后保留该租约，保护待通知来源，不能改用 acquireRead 读最新状态。载荷读完后先释放，再发事件；释放失败重试仅释放已读快照。通用效果失败重试仍用同一 receipt，不重复通知。

readRecordMessageEvent 核对保存代中的 conversationKey／messageIndex／messageId，只物化完整目标消息；默认 16 MiB、最大 256 MiB，超限明确拒绝通知、不裁剪 message。宿主可配置 messageEvents 固定预算或 getMessageEventReadOptions 动态预算，后者在失败重试时重新读取配置。预算失败发生在消息已保存之后，pane 使用现有效果失败提示；未来正式 UI 接线需提供适当预算策略，不能把失败通知当作未保存编辑重放。

真实 document 事件专项覆盖预算、后续 publication 隔离、写满、释放／分发／取消恢复、去重、无变化与重新生成边界；真实 L0／L3 验证完整消息和 chat.read 过滤。关闭后租约 0，核心和既有回归通过，见验证 90。继续实际生成效果消费者、消息剩余动作、生成上下文／摘要历史／搜索／设置等读取和写入，再完成正式记录 initState、恢复合并、原生导出及原 1.125 GiB APK 往返。目标 active，逐批本地提交，不推送／发布／升版。

## 摘要历史读取续作（2026-10-25，计划 105／验证 91）

上一批提交 `7540679`。conversation view 新增 readPromptHistory(key, options)，宿主 prepareRecordPromptHistory(view, key, options) 返回 historyMessages／macroHistoryMessages。未传 lang／limit 时，从固定快照的 settings.lang／contextLength 读取；不可从旧 state 补读，否则会混用修订。结果是不可保存的只读投影，后续有 outlet 替换等修改的组装步骤要先复制消息对象。

src/record-prompt-history.mjs 复用真实覆盖校验，保留所有选中摘要，仅对普通历史限条数；旧版未验证摘要先插入，原文继续保留。无关大正文和旧版本不展开，但有效摘要来源仍须完整计算指纹。snapshot.summaryText 按窗口还原旧 plain text／String 语义，并限制最终字符串字节；valueInfo 只检查类型和真值，避免大图片 URL 被当作元信息物化。

默认 maxOutputBytes=8 MiB，最大 64 MiB；另有 maxScan／maxMetadataBytes／maxSourceBytes／maxSourceNodes 和 coverage 子预算。来源节点预算用于流式检查，完整图片物化另受剩余字节／深度预算约束。超限／取消返回错误，不生成部分上下文。不能把这些单次提示词资源预算解释为整份存档导出上限。

41 组实际旧逻辑差分、三语、跨页／代理项、图片、自定义元信息、选项捕获、固定设置／历史、重开、各预算／取消及无关大字段 0 读取通过；已有快照／视图／摘要／application 回归、核心 92 项通过，见验证 91。正式 buildMessagesForAPI 仍走旧全量路径，接下来需继续角色／群组、世界书、预设、宏状态和生成效果消费者，再完成其余消息动作与设置等读写、正式记录启动、恢复合并、原生导出及原 1.125 GiB APK 往返。目标 active，逐批本地提交，不推送／发布／升版。

## 角色／群组提示词续作（2026-10-25，计划 106／验证 92）

上一批提交 `9a90064`。新增 src/record-prompt-characters.mjs、view.readPromptCharacters(key, options)，主阶段角色设置与文字投影默认总字段预算 4 MiB、扫描 10000 次。所有群成员资料保留，静音只影响发言者选择；临时发言者对象只读 name，有设置覆盖时跳过对应卡字段。主会话角色仅在单聊或群组无可用发言者需要名称回退时读取。

宿主 prepareRecordCharacterPrompt(view, key, options) 复用 buildSystemPrompt／buildGroupSystemPrompt 的可选 context，返回 systemPrompt／postHistoryMessage／context，默认输出和累计替换预算 8 MiB。options.replacePlaceholders 必须同步返回字符串；worldInfoByPos 非空时必须提供 injectWorldInfo，后者返回字符串数组。适配器需要使用记录读取准备的宏／世界书上下文，不能直接传会隐式访问旧 state 的旧函数。传入的世界书数据须在异步准备期间保持稳定。当前仅为显式适配契约，尚未完成真实可变宏、世界书或完整生成消费者。

实现已提交 `9bbef2a`。84 组 Node 读取替身／模板差分通过，最终核心 93 项通过，语法、构建一致性与 CRLF 检查通过。Chromium 启动曾被自动审批服务用量限制拒绝；随后提交审批成功，通过相同审批流程重试专项，修复测试助手格式化 undefined 的错误后，39 组三语差分、快照／重开、预算／取消、无关大字段 0 读取通过。record-prompt-history、record-display-macros、record-conversation-view 和正式 prompt-phase2 浏览器回归也通过，见验证 92。

验证记录与测试助手修正单独本地提交，实际提交号以 git log 为准。继续主阶段预设／宏／世界书、第二阶段及生成效果，再完成其他日常消费者、正式记录 initState、恢复合并、原生导出与 APK 原 1.125 GiB 闭环。目标仍 active；不推送／发布／升版。

## 活动预设读取续作（2026-10-25，计划 107／验证 93）

上一批最终提交 `cb32f17`。新增 src/record-prompt-preset.mjs、view.readPromptPreset(options)、宿主 prepareRecordPromptPreset(view, options)。宿主固定 preparePreset 回调，使用拆出的 normalizeRuntimeSillyTavernPreset；旧 ensureSillyTavernPresetSettings 继续做设置准备再调用该函数。单独提取旧函数的测试必须加载新 helper。

读取返回 status／activeId／needsLibraryNormalization／preset 及字节／扫描／行数统计。preset 是完整活动预设的独立值，包含未知属性和正则；可作为请求内临时工作副本，不代表完整 settings，也不能保存为整个库。选择前检查全部库项目形状，所以坏的后续项目会使库整体 unsupported。unsupported 不覆盖原数据；缺活动项回退 builtin，缺 builtin 回退原生默认，重复身份保留旧首次匹配结果并提示未来库归一化。

默认 maxMetadataBytes=512 KiB、maxPresetBytes=8 MiB、maxOutputBytes=16 MiB、maxScan=10000、maxRows=10000；单个活动预设仍需完整物化，超限显式失败，不裁剪。异常非字符串／空／特殊属性名 ID 及旧版数组预设需要正式迁移阶段处理；当前读取拒绝该形状，不生成丢失命名字段的数组序列化结果。不要把 needsLibraryNormalization 当作读取期间写库的授权。

22 组真实算法差分、207 项跨页库、原值未变、固定快照／重开、预算／取消、未选中大字段实际块读取 0、预设 UI／显示正则／正式提示词页面回归通过，核心 93 项通过，见验证 93。下一步连接活动预设的实际 Prompt Manager／原生分桶消费者、可变宏与世界书、第二阶段及生成效果；继续其余日常读写、正式记录启动、恢复合并、原生导出和 APK 原 1.125 GiB 往返。整体目标保持 active，逐批本地提交。

## 预设组装提交后暂停交接（2026-10-26，计划 108／验证 94）

### 本次提交和停止状态

已完成本地提交 `889ef93401655a722f2ee1ef06cd6ca4b423dd0b`，标题 `feat(chat): assemble preset prompts from explicit record inputs`。提交包含 index.html、record-preset-assembly-browser 专项、两个角色测试的新增 helper 依赖，以及计划 108／验证 94。本交接文档按用户最新指示在提交后编写，留作唯一有意未提交的本任务跟踪文件修改；没有第二次代码提交，也不继续下一批。无关未跟踪卡片、图片和文档保持原样。没有推送、PR、版本升级或新 APK 构建。

### 已实现的接口与使用顺序

1. 取得 application 的 conversation view 并保持租约，调用 `prepareRecordPresetInputs(view, conversationKey, options)`。它依次读取活动预设、角色和摘要历史，返回 `{revision, preset, characters, history}`；三个来源使用同一个固定 view，不可中途改用新 view 或旧 state。
2. 用 `createRecordCharacterSlotAdapters(characters, preset.preset, replace)` 准备角色系统／历史后提示词、persona／角色／scenario 插槽及对话示例。`replace` 必须同步返回字符串，并使用已准备的显式宏源；回调获得角色投影和必要的 characterIndex。
3. 调用 `assembleRecordPresetMessages(preparedPreset, context, adapters, options)`。context 提供 charName／userName／generationType／wiByPos／historyMessages／summaryMessages／isGroup 和请求内 macroEnv；macroEnv 要求 conv 为空、persist=false、vars 为对象。adapters 至少提供 applyMacros；顺序模式还要求 systemPrompt、postHistory、characterSlot、dialogueExamples、authorsNote。角色适配器提供其中四项，宏与作者注释仍需后续真实实现。
4. 返回 mode 为 ordered 或 buckets。ordered.result 包含 messages／inChat／macroEnv／anDepthEntry；buckets.result 包含 beforeHistory／afterHistory／inChat。外层 macroEnv 是独立工作副本，成功后由未来生成事务消费其 vars；不要保存为整个会话或立即调用旧 persistSillyTavernMacroEnv。失败后丢弃工作结果，调用方原 vars／计数不变。

共享旧函数新增 prepared／explicit 参数，未传时仍保持原调用行为。角色覆盖文本抽为 getRecordCharacterPromptText，原生角色提示词与 Prompt Manager 共用；直接提取 prepareRecordCharacterPrompt 的测试需要同时加载该 helper。顺序、main 回退、禁用／触发条件、重复历史、群组 nudge、original、示例和深度排序复用实际旧逻辑。

默认 maxOutputBytes=16 MiB、maxExpandedBytes=16 MiB、maxVariableBytes=2 MiB、maxMessages=10000。输出字节按每个消息／深度条目计量，包含重复插入；宏变量在输入复制前和结果返回前检查。其他环境嵌套源与回调要求只读，当前不是任意回调外部副作用的事务回滚器。返回深度条目尚未完成最终 API 深度插入、正则／图片和协议后处理接线。

### 验证证据

- 最新 `record-preset-assembly-browser`：36 组三语实际记录输入对照通过，涵盖 ordered／buckets、fallback main、禁用／触发条件、覆盖禁令、main／jailbreak 深度、重复历史、设置覆盖、无角色和空预设。输出、角色 owner、回调序列、计数变量与旧入口一致。
- 传入 vars／计数及 anDepthEntry 不变；成功返回独立变量副本，输出变量超限／中途取消不污染原环境。不读取旧 state／旧预设入口，不调用旧持久化，无存储修订或待保存批次，结束租约 0。
- 最终核心 93 项通过；角色专项 39 组、活动预设专项 22 组、prompt-phase2 与 prompt-phase2-acceptance 浏览器回归通过。build:check、测试语法与 CRLF diff 检查通过。
- 最终证据：`/tmp/ot-record-preset-assembly-final.log`、`/tmp/ot-record-preset-assembly-final-core.log`、`/tmp/ot-record-preset-assembly-regression.log`。`/tmp/ot-record-preset-assembly.log` 是变量副本之前的初版，不能代替最终日志。此前审批用量错误已恢复，经相同审批流程完成复测；没有遗留审批阻塞或本批运行中的测试进程。
- 测试使用确定性的宏／占位符和作者注释适配器来验证组装契约，不代表完整 ST／MVU 可变宏语义、真实世界书激活或完整模型请求已完成。正式入口回归只证明旧入口仍正常。

### 用户明确恢复后再做

先查看 git status／最新提交和本节，保留本交接更新及无关文件。不要重做已完成的预设、角色和历史读取，也不要把显式组装对照视为整体完成。后续顺序建议：

1. 接入真实请求内 ST／MVU 宏环境、getwi 准备、作者注释计划和世界书激活／定时状态；保持旧回调顺序，并明确宏结果与消息保存的原子提交边界。
2. 连接最终深度插入、正则、用户图片、第二阶段、请求参数与生成／续写／重新生成效果；切换正式 buildMessagesForAPI 前完成实际 payload 差分。
3. 完成其余消息动作、搜索、角色／世界书／预设／设置日常消费者和写入；处理此前显式返回 RECORD_NORMALIZATION_REQUIRED 的异常旧预设形状。
4. 接正式记录 initState、旧 OPFS／localStorage 迁移、恢复合并／设置确认、原生导出来源及空间／密钥策略。
5. 原 1.125 GiB 样本必须完成 APK 正式恢复、保存、重启、合并、编辑和重新导出哈希验证，并补低内存／SAF／设备矩阵；按测量结果决定 P6。当前正式启动仍是旧整库路径，原恢复 OOM 尚不能声明已修复。

用户最新要求为交接后停止。完整目标保持未完成并暂停，等待用户明确恢复。

## 请求内宏会话续作（2026-10-26，计划 109／验证 95）

新增 src/record-prompt-macros.mjs，以及 view.readPromptMacros／countUserTurns／prepareConversationWorldInfoLookup。宿主新增：

- `prepareRecordPromptMacros(view, key, options)`：宏来源、归一化作者注释、群成员深度提示词；仅在需要 interval 时计数用户回合。
- `createRecordPromptMacroSession(prepared, {lookupWorldInfo, promptSeed, maxVariableBytes, maxExpandedBytes, maxOutputCodeUnits, signal})`：请求内 stLocalVars 仓库；createEnv／persist／applyMacros／replace／authorsNote／injectWorldInfo／variables。persist 保留旧合并语义（外层环境最终会覆盖注释／世界书对既有键的修改）。
- `runRecordPromptMacroRounds(view, key, prepared, build, options)`：同步 build 在每轮新会话中执行；发现未准备的 getwi 名称就准备并集后整轮重跑，默认 4 轮／200 个名称。整个同步生成组装（包括下一批的深度插入、outlet、最终格式化和预填）都应放进同一个 build，否则后续阶段新出现的 getwi 无法被准备。
- `buildRecordPromptBase`／`prepareRecordPromptBase`：复刻 buildMessagesForAPI 到第一次深度插入；options.worldInfo 为已激活的 {byPosition, outlets}，options.formatWorldInfo 为同步 WORLD_INFO 格式化适配器。返回 base（messages／inChat／anDepthEntry／macroEnv／wiByPos／wiOutlets 等）和 session；最终变量由后续阶段在旧 buildMessagesForAPI 末尾的位置调用 `session.persist(macroEnv)` 后取 `session.variables()`。

共享旧函数 planAuthorsNoteInsertion／composeAuthorsNoteBlock／shouldInsertAuthorsNote／injectWorldInfoIntoSystem／replaceExplicitDisplaySimpleMacros 新增可选显式参数；prepareRecordCharacterPrompt 拆出 buildRecordCharacterPrompt 与 validateRecordCharacterPromptOptions，直接提取它的测试需要加载这两个 helper。

验证：58 组与真实旧 buildMessagesForAPI 的差分、8 处记录路径变异均被发现、核心与相关浏览器回归，见验证 95。测试中的世界书激活结果和 WORLD_INFO 格式化是两边相同的确定性替身。

下一步：

1. 记录世界书激活：条目来源（局部／全局／会话／角色内置）与身份、扫描文本（buildScanText）、键／次键／整词／大小写、角色过滤、概率（种子）、递归、sticky／cooldown／delay 定时状态、分组评分、预算裁剪与诊断；定时状态和 _wiBudgetWarning 需作为生成事务结果提交，preview 不提交。
2. WORLD_INFO 与提示词阶段正则的实际适配（参考 prepareRecordMessageRegexContext），然后深度插入、outlet、最终 formatMessage／replacePlaceholders 映射、群组发言者、预填、图片，与 buildMessagesForAPI 完整 payload 差分后再切换正式入口。
3. 之后按原顺序继续第二阶段、生成效果、其余日常消费者、正式记录 initState／迁移、恢复合并、原生导出和原 1.125 GiB APK 闭环。目标保持 active，逐批本地提交，不推送／发布／升版。

## 世界书激活续作（2026-10-26，计划 110／验证 96）

getActivatedWorldInfo 已拆出纯函数 computeWorldInfoActivation 与 appendWorldInfoActivationEntries；直接提取 getActivatedWorldInfo 的测试须同时加载这两个 helper。记录路径 `prepareRecordWorldInfoActivation(view, key, {preview, seed, sources, scan, turns, signal})` 返回 result／commitTimed／timed／budgetWarning；`prepareRecordPromptBase` 未传 worldInfo 时自动激活并把结果放在 activation 字段。生成事务提交时：commitTimed 为真则写 conversations[key]._wiTimedEffects = timed，budgetWarning 为真则写 _wiBudgetWarning = true；旧 _wiCache 只是运行时缓存，记录路径不写。

专项基准固定为 `b7a4eca:index.html` 的拆分前实现（可用环境变量 OT_WI_BASELINE 覆盖）。下一步：WORLD_INFO／提示词阶段正则的记录适配，然后深度插入、outlet、最终映射、群组发言者、预填、图片，最后完整 payload 差分并切换正式 buildMessagesForAPI。

## 完整主阶段提示词续作（2026-10-26，计划 111／验证 97）

`prepareRecordPromptMessages(view, key, {generationType, preview, rewriteReplacement, session: {promptSeed}, ...budgets})` 已与真实旧 buildMessagesForAPI 完整输出一致，effects 给出 stLocalVars／commitTimed／wiTimedEffects／wiBudgetWarning。正式接线时 rewriteReplacement 传 rewriteRegexRemoteHtmlReplacement。display.promptContext／view.promptRegexContext 提供提示词阶段正则规则；applyRegexScripts 显式环境的 optionalDepth 只用于提示词。

下一步：记录版 preparePromptAssembly／commitPromptAssembly（种子、诊断、容量、continue／impersonate 附加行、按修订提交 effects；旧路径不提交 _wiBudgetWarning），然后第二阶段提示词，再进入实际生成请求与结果写入事务。

## 提示词计划续作（2026-10-26，计划 112／验证 98）

`prepareRecordPromptPlan(view, key, kind, {hint, rewriteReplacement, ...})` 返回 {messages, diagnostics, capacity, effects, seed, revision}；`commitRecordPromptPlan(app, plan)` 用 expectedRevision 提交变化的 stLocalVars／_wiTimedEffects，过期抛 RECORD_STALE_VIEW。种子来自 kind＋key＋修订而非整库指纹（有意差异，已记录）。下一步第二阶段计划：src/record-second-stage.mjs 已起草 readRecordSecondStageContext（未接线）。

## 第二阶段计划续作（2026-10-26，计划 113／验证 99）

`prepareRecordSecondStagePlan(view, key, {firstStageMessage: {content}})` 与旧 preparePromptAssembly('second') 一致（含深拷贝导致“上一轮正文”为最后主回复的旧行为）。下一步：记录版发送用户消息（sendMessage 的状态改变：追加消息、MVU current 重算、updated／_wiBudgetWarning／占位标题、群组发言者及 _nextGroupSpeaker 复制），再做助手回复完成（finishAssistantMessage：追加回复、MVU、版本记录、用量、待重新生成）与提示词 effects 同批提交。

## 发送用户消息续作（2026-10-26，计划 114／验证 100）

`enqueueRecordUserMessage(application, {conversationKey, expectedRevision, text, attachments, messageId, versionId, createdAt, updatedAt, mention | parseMention, imageOnlyTitle})` 后 flush，再 `emitRecordMessageSent(change)`。下一步：助手回复完成（finishAssistantMessage）的记录规划器，可复用 record-response-switch 中的 copy＋去除私有键快照方式；MVU 未初始化但回复含标记时，旧代码在同一步初始化，记录路径计划先提交回复再走 enqueueMvuInitialization（打开会话时的初始化也会兜底），需在设计中写明。

## 保存助手回复续作（2026-10-26，计划 115／验证 101）

`enqueueRecordAssistantMessage(application, {conversationKey, expectedRevision, content, cot, speaker, stage, parentId, usageMeta, incomplete, generationId, messageId, versionId, createdAt, versionCreatedAt, updatedAt})`，flush 后 `completeRecordAssistantMessage(application, change, {mvuInitialization: {now}})` 发出事件。copyRecordResponseSnapshot 已从 record-assistant-message 导出供重新生成复用。下一步：重新生成开始／失败恢复（prepareResponseRegeneration、regenerateMessage 的状态改变、restoreFailedResponseRegeneration），然后续写、中断保存、摘要等其余消息动作。

## 重新生成续作（2026-10-26，计划 116／验证 102）

`enqueueRecordRegeneration(application, {conversationKey, messageIndex, expectedRevision, now})` 返回 effects {blocked, stage, parentId, speakerName}；请求失败／空结果时 `enqueueRecordRegenerationRestore(application, {conversationKey, expectedRevision, now})`。成功回复用 115 的 enqueueRecordAssistantMessage（会消费同阶段的待重新生成记录）。下一步：续写（continueMessage 的开始状态旧代码不单独保存，记录路径按完成／失败／中断保存三种结果各一个批次写入净效果）。

## 续写续作（2026-10-26，计划 117／验证 103）

`enqueueRecordContinue(application, {conversationKey, messageIndex, expectedRevision, outcome: 'complete'|'salvaged'|'failed', text, cot, usageMeta, generationId, twoStageEnabled, versionId, startedAt, updatedAt})`，flush 后 `completeRecordContinue(application, change, {mvuInitialization: {now}})` 发事件并返回需要运行的第二阶段。下一步：收藏切换与开场白 swipe；swipe 需要在同一批次内强制重新初始化 MVU，计划扩展快照预览（scalarTextWindows／scalarTextFingerprint／objectEntries）使初始化规划器能直接读取计划中的状态。

## 收藏与 swipe 续作（2026-10-26，计划 118／验证 104）

`application.enqueueFavoriteToggle({conversationKey, messageIndex, expectedRevision, now})`；`enqueueRecordGreetingSwipe(application, {..., delta, initializedAt, now})` 后 `completeRecordGreetingSwipe(change)`。快照预览已支持 scalarTextWindows／scalarTextFingerprint／objectEntries，可在预览上运行 planRecordMvuInitialization 等读取器。下一步：摘要（生成前范围校验与来源捕获、生成结果提交、确认、编辑、删除），然后会话管理、角色／世界书／预设／设置编辑与正式启动。

## 摘要续作（2026-10-26，计划 119／验证 105）

`view.prepareSummaryRequest(key, {indices, userName})` → {sources, transcript, alreadyCovered}；generateSummary(…, {transcript}) 发请求；`application.enqueueSummaryCommit({conversationKey, expectedRevision, sources, text, finishReason, generatedWith, summaryId, created, updatedAt})`，拒绝为 RECORD_SUMMARY_REJECTED。确认／编辑／删除见 enqueueSummaryConfirm／Edit／Delete。

下一步不再孤立增加规划器，而是设计正式记录运行模式：设置、角色库、世界书和预设在启动时从记录读入内存（有预算），编辑后以记录操作保存；会话只读目录行，当前会话通过记录窗格／控制器与已完成的规划器读写。会话创建、删除、重命名、切换等需要在该模式内实现，最后替换 initState／persistState。

## 分区同步续作（2026-10-26，计划 120／验证 106）

`OpenTavernRecords.createRecordStateSync({plain, maps})`：prime(已存分区) → plan(当前分区).operations 入队 → flush 成功后 plan.commit()。下一步：会话头部（标题、作者注释、世界书绑定、激活覆盖、群组设置等非消息字段）的同步方式，以及记录启动加载器（从记录读入设置／角色／世界书／顺序，会话只建目录行），再接会话创建／删除／切换与聊天界面。

## 记录模式状态续作（2026-10-26，计划 121／验证 107）

`OpenTavernRecords.openRecordStateSession(application)` → {state, sync, plannerFields}。下一步：在页面中增加记录模式启动开关（initState 从记录应用读取该 state，persistState 改为 sync.plan → enqueue → flush → commit），并逐个把读取 conv.messages 的界面与动作（聊天渲染、发送／生成、编辑、删除、摘要、搜索、令牌条、提示词查看器、导出等）改接记录视图与规划器；会话创建需写入完整新会话（含开场白），删除会话由同步的 remove 处理。

## 页面记录模式续作（2026-10-26，计划 122–123／验证 108）

开关：localStorage `opentavern_record_storage_v1`='1'（默认关闭，仅供验证）。recordStorageRuntime = {application, sync, plannerFields, controller, pane, paneKey}。共享旧函数中对 recordStorageRuntime 的引用必须用 typeof 守卫（单独提取函数的测试不定义它）。下一步：发送／生成管线（enqueueRecordUserMessage → prepareRecordPromptPlan → commitRecordPromptPlan → 现有流式请求 → enqueueRecordAssistantMessage／completeRecordAssistantMessage → 第二阶段），流式气泡在记录窗格上的显示，然后续写／重新生成／收藏／swipe／摘要入口、会话创建／删除／切换、导出／导入。

## 记录模式发送续作（2026-10-26，计划 124／验证 109）

recordSendMessage → runRecordGeneration → saveRecordGeneratedReply → runRecordSecondStage 已在页面中接通。下一步：消息动作入口（续写、重新生成、收藏、开场白 swipe、摘要）在记录模式下改接 117–119 的规划器；请求失败时保留部分文本与重试；然后会话切换／删除／重命名、角色卡库与世界书编辑在记录模式下的行为核对，导出（record-backup-source）与导入恢复（record-backup-merge）接入，最后 APK 原 1.125 GiB 样本验收。

## 记录模式消息动作续作（2026-10-26，计划 125／验证 110）

收藏、开场白 swipe、重新生成（含失败恢复与第二阶段行）、续写已在记录窗格接通，入口为 handleRecordMessageAction。下一步：摘要管理界面与自动摘要改接 119 的规划器；会话创建／删除／重命名／切换在记录模式下核对；角色卡、世界书、预设与设置编辑核对；导出（record-backup-source）与导入恢复（record-backup-merge）接入；记录模式设为默认启动路径；APK 原 1.125 GiB 样本验收。

## 记录模式摘要续作（2026-10-26，计划 126／验证 111）

摘要管理器、范围预览、生成、确认、编辑、删除与自动摘要在记录模式下接通。下一步（批次 127）：记录读取性能——每次 readRecord 先一次查找事务再逐块事务，窗格每行多次读取，12 行打开 4–8 秒。计划在 generation store 连接级共享已发布代的键查找与小型单块负载（不可变），一次事务内完成查找与首块读取。之后：会话创建／删除／重命名／切换核对，编辑器核对，导出／导入，默认启动，APK 验收。

## 记录读取缓存续作（2026-10-26，计划 127／验证 112）

generation store 连接级缓存已接入（readCache 预算可配置）。窗格提交后重新打开会先清空再绘制，界面上会短暂闪空，后续可改为原地替换。下一步（批次 128）：记录模式下 isPlaceholderConversation 以记录中的消息数判断（外壳没有消息，normalizeConversation 还会补上空数组）；未知数量按非空处理，避免 pruneDisposablePlaceholderConversations 删除用户已写入的自动空白对话。随后核对会话创建／重命名／切换／删除。

## 记录模式会话生命周期续作（2026-10-26，计划 128／验证 113）

占位判断改用记录中的消息数；会话创建、清理、重命名、切换、删除与重新加载已有页面测试。下一步：角色卡库、世界书、预设与设置编辑在记录模式下核对（这些是外壳同步的小分区，重点检查读取 conv.messages 的旁路，如令牌条、会话预览、搜索、收藏管理）；随后导出（单会话导出与全量备份读取记录）与导入恢复，默认启动，APK 验收。

## 导入与角色编辑续作（2026-10-26，计划 129／验证 114）

导入角色卡与会话角色编辑在记录模式下只向已存为空的会话写入开场白。仍以内存消息为准、记录模式下会读到空数组的入口（下一批核对）：收藏管理（listConversationFavoriteEntries／findFavoriteMessage）、会话内搜索（searchConversationBubbles）、令牌条／getConversationMessageCount、扮演用户（impersonateUser）、朗读（speakMessageText）、ComfyUI 生图提示、archiveCurrentConversation（复制会话）、单会话与全部导出、全量备份读取。导出／备份应改读记录（record-backup-source），属于导出阶段。

## 扮演续作（2026-10-26，计划 130／验证 115）

扮演用户改用记录提示词计划。已发现的数据问题（批次 131 处理）：pruneConversationFavorites 以内存消息过滤收藏 id，记录模式下内存消息为空，会把外壳 favoriteMessageIds 清空，下一次外壳保存即写入空数组；handleRecordMessageAction 在收藏后调用 updateFavoritesManagerButton 就会触发。收藏管理列表、跳转与会话内搜索也需改读记录。

## 收藏续作（2026-10-26，计划 131／验证 116）

收藏剪除导致的数据丢失已修复，收藏管理读取记录，跳转用控制器 focusIndex。下一步（批次 132）：会话内搜索改读记录（src/record-search.mjs 与 tests/record-search-browser.test.mjs 已起草，会话视图与页面接入未做）；之后导出／导入、默认启动、APK 验收。

## 搜索续作（2026-10-26，计划 132／验证 117）

会话内搜索改读记录。下一步（批次 133）：全量备份与单会话导出改读记录（application.acquireBackup → record-backup-source 字节流；浏览器下载用同一字节流组装 Blob；单会话导出读取已存会话后走同一规范化），以快照模式与记录模式导出同一数据比对。

## 导出续作（2026-10-26，计划 133／验证 118）

全量备份（原生流与浏览器下载）与单会话导出改读记录。下一步（批次 134）：迁移后的记录规范化（src/record-snapshot-normalize.mjs 已起草：以 createRecordConversationPreparation 规范化每个会话、其余字段按引用共享、根上 recordNormalizationVersion 标记，在 openRecordApplication 迁移后执行），用未规范化的旧数据比对两种模式的导出。另：multi-preset-library-browser 测试本身不稳定（基线即如此），可另行处理。

## 规范化续作（2026-10-26，计划 134／验证 119）

迁移后的记录规范化已接入。下一步（批次 135）：记录模式的全量备份导入恢复——在 JSON.parse 之前拦截文件，以 stageJsonRecordTree 流式写入记录树，createRecordConversationPreparation（syncActiveVersions）规范化，planRecordBackupRestore／stageRecordBackupMerge（record-backup-settings 处理设置）合并发布，编辑会话 reload 后刷新页面状态；确认、摘要与重载提示沿用 restoreFullBackup 的流程。

## 导入恢复续作（2026-10-26，计划 135／验证 120）

记录模式的全量备份导入恢复已接通（流式写入记录、规范化、合并后单次发布）。下一步（批次 136）：在 Android 15 4 GiB 模拟器上以记录模式验收原 1.125 GiB 样本（/tmp/ot-apk-huge-input.json，SHA-256 8e0d8730…）：重新构建 backupInstrumentation APK，清空后开启记录模式，经系统选择器导入、记录内存，强制停止重启，再通过导出拉回文件逐条核对消息哈希；scripts/android-streaming-roundtrip.mjs 需增加记录模式与基于导出的核对。通过后再把记录模式设为默认启动路径。

## APK 验收续作（2026-10-26，计划 136／验证 121）

原 1.125 GiB 样本在记录模式下已于 Android 15／4 GiB 模拟器完成空库恢复、重启、编辑、再导出与合并恢复，内容逐条核对一致，JS 堆峰值约 21 MiB。记录模式仍是可选开关。设为默认前需补的功能缺口（读内存 conv.messages，记录模式下为空，均不丢数据）：提示词预览（下一次／实际请求）、复制会话 archiveCurrentConversation、启动时为无消息的角色会话补开场白（init，只写入内存）、ComfyUI 按当前对话生成图片的提示词；记录窗格没有旧消息 DOM 的朗读／复制按钮。另：大对话每次打开需重复完整 MVU 标记扫描（约 12 秒／600 MB），可做持久化扫描检查点。4 GB 真机与其余设备矩阵本机无法覆盖。

## 默认启用续作（2026-10-26，计划 137–140／验证 122–125）

提示词预览、复制会话、启动开场白、ComfyUI 图片消息、记录窗格复制与朗读已改读记录；安卓应用现在默认使用记录存储（浏览器仍默认快照存储，开关 '1'／'0' 可显式选择），576 MiB 旧库升级迁移在模拟器上通过（修复了迁移前保留多份快照导致的 OOM）。记录模式与旧版仍有的差异：请求失败后的“重试”对话框未接入（可手动重新生成）；流式草稿不持久化（生成中被杀进程不会恢复部分文本）；大对话每次打开重复完整 MVU 标记扫描。下一步（批次 141）：主回复请求中断时把已流式输出的文本保存为 incomplete 回复（旧 salvagePartialAssistantOnError）。

## 失败处理续作（2026-10-26，计划 141–142／验证 126–127）

记录模式主回复请求中断时把已输出文本保存为 incomplete 回复；请求已发出后失败时显示与旧版相同的“重试／关闭”提示，重试会重新生成保存的部分回复或重新发起请求。续写失败同样提供重试（计划 143／验证 128）。启动时恢复被关闭页面打断的重新生成和流式草稿（计划 144／验证 129）。无 MVU 的大对话在发送、编辑等不会引入标记的写入后不再重复完整扫描，首次打开（及设置、角色卡、世界书变化后）仍需一次完整扫描（计划 145／验证 130）。APK 上已确认证据跨编辑和切换会话保留（计划 146／验证 131）；APK 上重复打开大会话耗时增长的问题已在计划 148 修复。

## 计划状态（2026-10-27，计划 147）

P1–P5 已完成，P5 记录化存储为安卓应用默认存储；P6（目标直写、流式压缩、分卷）按已有测量决定暂不实施，重新立项条件见计划第 147 节。本分支提交止于 `421a6b5` 之后的文档提交，均为本地提交，未推送、未建 PR、未改版本号。

已在模拟器上补做（计划 150／验证 134）：低内存配置（约 2.4 GiB，Android 15，WebView 155）与第二系统镜像（Android 17／API 37，16 KB 页面，WebView 149）的 1.125 GiB 恢复、重启、导出与逐条核对；WebView 版本由此覆盖 124（验证 121）、149 与 155。4 GB 内存级别真机与更高内存真机的往返验收按用户决定保留为待办，步骤见计划第 151 节。

已解决（计划 148／验证 132，原因是每次打开时的自动总结检查重复读取整段历史）：在 APK 上，同一应用进程内交替打开两个大会话，每次打开的存储分块读取与耗时持续增长（例如 2.7→13.8 秒），与 MVU 标记扫描无关（证据已直接复用），桌面 Chromium 以相同代码与手机视口不复现；读取栈止于记录正文的异步窗口迭代，调用方尚未定位（验证 131）。

## PR 28 审查修复（2026-10-27，计划 152–157）

分支已以 PR 28 提交审查（远端止于 `3b9382e`）。审查（ztou5043-prog）确认的 7 项均已复现并修复，各为一个本地提交，未推送：首次启动在旧来源不可读时不初始化、回退来源随首个 head 一次发布（152）；保存失败时撤回记录队列中的对应批次（153）；记录模式预设提交（154）；应急导出读取记录历史（155）；后台回收被替换的版本（156）；记录模式清空全部数据（157）。每项都有新的页面测试。推送与回复审查需用户决定。

回归：record／json-record／snapshot-record／storage／backup 等 140 个测试与 core 93 项在本机通过。其中 record-storage-copies-browser 在修复前的 `3b9382e` 上同样失败：本机解析器（fake-IP，198.18.0.1）现在会解析 comfy.test 并以 500 拒绝 ComfyUI 的 WebSocket 握手，测试只模拟了 HTTP；已改为同时模拟该 WebSocket，与产品代码无关。
