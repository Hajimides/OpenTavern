# Android 1.2.11：恢复 1.2.7 引擎并回迁新版存档

日期：2026-11-01（加固修订：2026-12-06）。

## 范围与基线

用户决定停止 PR #28 的记录化存储改造，恢复 1.2.7 / versionCode 178 的应用行为，只保留读取并回迁后续版本存档的功能。

- 加固分支：`fix/android-1.2.11-rollback-hardening`（基于 `main` `c210add`，初始基线提交 `aa0e5a9`；原探索分支为 `codex/android-1.2.7-storage-rollback`）。
- 1.2.7 基线：`6532410`（与 `main` `c210add` 文件树一致），即 1.2.7 / 178 的版本配置提交。
- 新版本：1.2.11 / versionCode 182，高于 1.2.8–1.2.10，可用相同签名覆盖安装。
- 原 PR：https://github.com/Hajimides/OpenTavern/pull/28，已关闭，未合并，原分支保留。

聊天渲染、历史记录、按钮、角色卡、MVU、提示词及 Android 原生代码均保留 1.2.7 的实现。移除新增回迁模块后，`index.html` 相对基线的差异仅涉及数据库无版本号打开、启动前回迁与逃生通道、已回迁主存档的权威读取保护、保留 v3 数据的按需清理与隐私脱敏。

## 回迁机制

入口：`src/storage-rollback/restore-legacy-snapshot.mjs`（构建后内联至 `window.OpenTavernRollback`）。同目录读取依赖来自 `f29b849`，仅供启动前转换、应急导出与保留数据清理使用；普通界面、保存、MVU 不使用记录化应用运行时。构建器把模块独立嵌入单 HTML，Android 资源仍通过正常 Capacitor 同步生成。

1. 打开现有 `OpenTavernSnapshotDB`，不指定低版本号，不降级或删除数据库。若当前环境不支持 `indexedDB`（`reason: 'indexeddb-unavailable'`）或打开失败（`ROLLBACK_IDB_OPEN_FAILED`），优雅退回 1.2.7 的 OPFS / `localStorage` 降级流程，不阻断新装或 1.2.7 老用户启动。
2. 1.2.7 的 schema 1/2 存档与初装环境直接返回 `legacy` 并跳过进度遮罩（冷启动无闪屏）。没有已发布 `control/active` 与完成标记的中断正向升级（schema 3），顺带在校验无活跃 head 的单事务内回收废弃暂存块后继续使用原快照。
3. schema 3 存在已发布 `control/active` 时，以只读方式读取最新 generation（不向 `readers` 表写入持久化 pin，避免进程被杀残留无主锁），支持 packed records、继承 generation、分段数组与解包版 1.2.8 的批量/游标加速读取。
4. 还原业务对象并按 1.2.8–1.2.10 正向迁移兼容标准校验结构：要求根对象及 `conversations` 为普通对象，缺失的 `settings`、`characters`、`worldBooks` 默认补 `{}`，容忍未规范化的会话条目；仅更新兼容快照的存储提交元数据和保存时间。
5. 同一个 IndexedDB 事务写入 `snapshots/main` 和 `control/legacy-snapshot-rollback-v1`，并复核源 head。事务失败不会留下半份快照或提前完成标记。若写入触发 `QuotaExceededError`，自动尝试回收非活跃旧 generation（严格保留 `control/active`）并单次重试；仍空间不足时抛出 `ROLLBACK_QUOTA_EXCEEDED` 进入逃生通道。
6. 初次回迁成功时默认保留原 `control/active`、generation 和新版 payload 作为安全网，确认成功后再启动原版应用。
7. 后续启动检查完成标记，跳过转换且不显示进度浮层。回迁后新增的对话不会被旧的新版 head 再次覆盖。若源 head 之后发生变化或已完成副本缺失，抛出 `ROLLBACK_CONFLICT` 停止自动回迁，保护双方数据。
8. 已确认回迁后的主存档读取成功时，`StorageService.loadAll()` 与 `inspectExistingSnapshots()` 跳过过期的 OPFS / `localStorage` / `legacy-idb` 扫描，并从 `StorageService._lastInspection.backends` 剥离快照对象引用：既避免会话期常驻重复大对象内存，也防止非实质性状态被旧镜像错误或无版本号旧副本误判为 `uncertain` 而禁用保存。
9. 若回迁阶段或回迁后的主存档读取失败，阻断启动并显示 `#storageRollbackOverlay` 逃生浮层，不退回旧镜像也不启用保存；回迁和状态加载成功后的 UI/事件初始化异常不再误报为「存档回迁未完成」。

## 加固修复摘要

- **OOM / ≥2× 配额锁死缓解与逃生通道（Critical #1）**：
  - `restoreLegacySnapshot()` 在 `publish()` 遇到 `QuotaExceededError` 时自动回收非活跃旧 generation 并重试一次。
  - `#storageRollbackOverlay` 失败态保留首按钮「重新尝试」，并新增「清理旧版冗余并重试」（`reclaimObsoleteRecordGenerations`）与「应急导出新版存档」（`exportActiveRecordBackup`）：后者直接流式读取 `control/active` 生成有效 JSON，不调用 `materialize()`；Android 壳采用两遍流式法（第一遍 `measureOnly: true` 计算精确 UTF-8 字节数并校验 `maxExportBytes`，第二遍 240 KiB 分片经 `OpenTavernNative.beginExport` / `appendExportChunk` / `finishExport` / `waitForNativeExport` 落盘，异常时自动 `cancelExport`）；浏览器优先使用 `showSaveFilePicker` 边读边写，不可用时回退分片 `Blob` 下载。浮层文案零依赖 `t()`，启动前即可工作。
  - `StorageService._lastInspection.backends` 剥离 `data` 字段，不再在内存中常驻整份启动快照。
- **放宽有效 1.2.8–1.2.10 存档校验（High #2）**：对齐 1.2.8–1.2.10 正向迁移边界，缺失 `settings`/`characters`/`worldBooks` 自动补 `{}`，兼容未规范化的会话键与条目，避免误报 `ROLLBACK_INVALID`。
- **保留 v3 存储清理与隐私脱敏（High #3）**：见下方「保留 v3 数据的生命周期与清理流程」。
- **IndexedDB 不可用 / 打开失败降级（High #4）**：区分 `indexeddb-unavailable` / `ROLLBACK_IDB_OPEN_FAILED` 与已确认的 v3 迁移错误，不再锁死新装或 1.2.7 降级用户。
- **只读读取、批量加速与边界修复（Medium #5–#8, Low #10–#11）**：
  - 消除无主 `readers` 持久化 pin 泄漏；
  - 加速解包版早期 1.2.8 数据库读取；
  - 回收中断正向迁移遗留的废弃暂存块；
  - 已回迁主存档加载成功后跳过过期 OPFS / `localStorage` 扫描；
  - 精确收敛 `init().catch()` 错误作用域（`rollbackLoadFailed`）；
  - 移除非迁移冷启动的浮层闪屏；
  - UUID 生成补齐非安全上下文降级；
  - 修复 `scripts/build-single-html.mjs` 标记顺序校验、安全全局名替换与错误文案；
  - 将 `storage-rollback-browser.test.mjs` 纳入 `scripts/run-tests.mjs` 的 `browser-core` 套件，并将 `dist/*.build-info.json` 加入 `mobile/.gitignore`。

## 保留 v3 数据的生命周期与清理流程

初次回迁成功时，1.2.8–1.2.10 的记录表（`generations`、`entries`、`payloads`、`chunks`、`readers`）以及 `control['active']`、`control['legacy-snapshot-rollback-v1']` 默认保留在 `OpenTavernSnapshotDB` 中，便于用户在发现回迁异常时仍有原始副本可查。但长期保留会占用 2× 以上的磁盘空间，且其中可能包含回迁前保存的旧 API Key。现提供三条原子清理路径（底层均为 `window.OpenTavernRollback.clearRetainedRecordStores`）：

1. **设置页手动释放空间**：在「设置 → 界面与数据 → 危险操作」中，仅当 `inspectRetainedRecordStorage()` 检测到 `hasRetainedRecords === true` 时动态展示提示（含保留的 generation 与 chunk 数量）及「清理旧版 (1.2.8–1.2.10) 保留存档空间」按钮（`#clearRetainedRollbackBtn`）。经 `showGlassConfirm` 确认后调用 `clearRetainedRecordStores({ allowWithoutMain: false })`——事务内强制校验 `snapshots/main` 存在（缺失时抛 `ROLLBACK_NO_LEGACY_MAIN` 且不修改任何表），仅清空 v3 表并删除 `control['active']` / `control['orphanScan']` / 完成标记，完整保留 `snapshots/main`，随后重置 `IDBStorage._rollbackCanonical = false` 并刷新用量显示。
2. **关闭 API Key 持久化时的隐私清理**：当用户关闭 `saveApiKey` / `saveTtsApiKey` 并保存（或启动时检测到禁用密钥需清理），在 `snapshots/main` 已脱敏保存后，`StorageService.scrubFallbackSecrets()` 检查 `hasRetainedRecords && hasLegacyMain`，并自动调用 `clearRetainedRecordStores({ allowWithoutMain: false })` 彻底清除保留 v3 chunks 中残留的旧明文 API Key。常规首次启动（未关闭密钥保存且无违规明文密钥）不会误清保留安全网。
3. **清除所有用户数据**：`StorageService.clearAllData()` 在清空 `snapshots/main` 后同步调用 `clearRetainedRecordStores({ allowWithoutMain: true })` 并重置 `IDBStorage._rollbackCanonical = false`，确保「清除所有用户数据」真正抹除全部历史聊天、角色卡、图片与 API Key 并释放存储配额。

## 未来 Schema v4 升级的三态兼容规则（架构约束）

若后续版本重新引入面向领域的 schema v4 存储引擎，升级迁移器**必须严格区分以下三种入口状态**，绝不能仅凭 `db.version === 3` 或 `control/active` 存在就做判断：

| 状态 | 判定条件 | 唯一真源 | v4 升级行为 |
| --- | --- | --- | --- |
| **`v1`（含 `v2` 及已清理保留表的 `v3`）** | `db.version < 3`，或 `db.version === 3` 且不存在 `control['active']` 与 `control['legacy-snapshot-rollback-v1']` | `snapshots['main']` | 直接从 `snapshots['main']` 迁移至 v4；若存在空 v3 遗留表则一并删除。 |
| **`v3-rolled-back`（1.2.11 已回迁且尚未手动清理）** | `db.version === 3` 且存在 `control['legacy-snapshot-rollback-v1']` 且 `snapshots['main']` 存在 | **`snapshots['main']`**（包含回迁后的全部新对话与编辑） | **严禁重新读取过期的 `control['active']`！**必须从 `snapshots['main']` 迁移至 v4，迁移提交后再删除全部 v3 表、`control['active']` 与回迁完成标记。若存在完成标记但 `snapshots['main']` 缺失，或 `control['active']` 与标记记录的 `sourceHead` 不一致，应按冲突拦截并引导用户先导出备份。 |
| **`v3-direct`（从 1.2.8–1.2.10 直接跳升至 v4）** | `db.version === 3` 且存在 `control['active']` 且**不存在** `control['legacy-snapshot-rollback-v1']` | `control['active']` | 从 `control['active']` 读取最新 generation 并迁移至 v4，完成后清理旧 v3 表。 |

## 自动化验证范围

- 每次修改 `src/storage-rollback/` 后须执行 `npm run build` 同步 `index.html`，并以 `npm run build:check` 校验单文件内联产物一致。
- 核心单测与浏览器回归：`npm run test:core`、`npm run test:browser:core`（已包含 `storage-rollback-browser.test.mjs`）、`npm run check:android`。
- Android 构建与单测：基于**干净已提交 SHA** 执行 `npm run cap:sync` 与 JDK 21 `:app:assembleRelease :app:testReleaseUnitTest`，核验 `.build-info.json` 中 `uncommittedChanges: false`、APK `assets/public/index.html` 与 `mobile/www/index.html` 逐字节一致、且签名证书 SHA-256 与 1.2.7 相同（`560206afa212cae20e081690e586b0b2bff0955bdd10b6c9c4fc66915f9fdf41`）。

## 剩余 Android 模拟器 / 真机验收清单

发布正式 APK 前，仍需在保留数据的 Android 模拟器或真机上完成以下手工/实机验收（本轮自动化测试均运行在桌面 Chromium / JVM 环境，不能替代真实 Android WebView 内存与配额行为验证）：

- [ ] **同签名覆盖安装**：分别在已写入数据的 `1.2.8`、`1.2.9`、`1.2.10`（含继承 generation、分段消息与角色卡图片）以及 `1.2.7` 安装包上直接覆盖安装 `1.2.11`（`versionCode 182`），确认保留应用数据且无需卸载。
- [ ] **1.2.7 / 初装无闪屏验证**：在全新安装及 1.2.7 覆盖升级后启动应用，确认不闪现全屏回迁遮罩且读写正常。
- [ ] **真实多对话库与大库回迁**：在真机/模拟器上测试多对话库（≥50 会话 / ≥2,000 消息，含角色卡封面、世界书、回复版本历史、MVU）以及大库（>150 MiB）的首次回迁耗时、WebView 内存峰值与页面流畅度。
- [ ] **回迁后持久化与冷重启**：回迁完成后继续发送消息、切换回复历史、触发 MVU、编辑角色卡，强杀进程重启确认数据完整保留且不再重复回迁。
- [ ] **低空间与逃生通道实测**：在存储空间受限或合成 `QuotaExceededError` 场景下，验证：
  - 自动回收非活跃旧 generation 并单次重试；
  - 浮层「清理旧版冗余并重试」能释放旧 generation 并成功重试；
  - 浮层「应急导出新版存档」通过 Android 原生两遍流式桥接成功导出完整 JSON 到「下载 / OpenTavern」或系统 SAF 选择位置，且导出的 JSON 可被正常解析/重新导入。
- [ ] **保留 v3 空间清理与隐私脱敏**：
  - 打开「设置 → 界面与数据 → 危险操作」，确认显示保留 v3 提示及「清理旧版 (1.2.8–1.2.10) 保留存档空间」按钮；点击确认清理后按钮隐藏、应用数据完好、重启正常；
  - 在另一次回迁后关闭「保存 API Key」/「保存 TTS API Key」并保存，检查 `OpenTavernSnapshotDB` 确认旧明文 API Key 与保留 v3 chunks 已清除；
  - 执行「清除所有用户数据」，确认 `OpenTavernSnapshotDB` 内全部 v3 表与 `snapshots/main` 均已清空且存储占用显著下降。
- [ ] **干净提交发布构建**：确认工作区无未提交修改、无杂项资源混入 APK，从干净 commit 重新生成签名 APK 与 `.build-info.json` 后再发布。

## 安装与限制

请覆盖安装，保留应用数据；不要先卸载或清除数据。首次从新版回迁时保持应用开启，完成后才进入旧版界面。直接从 1.2.7 更新不会执行记录化存档转换。

恢复旧引擎也恢复它的整份快照内存占用、日常保存/导出方式和原有导出大小限制（日常导出仍受原生 512 MiB 上限约束；若回迁因空间或内存不足受阻，可使用失败浮层中的「清理旧版冗余并重试」或「应急导出新版存档」先保住原始 1.2.8–1.2.10 存档）。已经卸载或清除掉的应用数据无法由此回迁恢复。
