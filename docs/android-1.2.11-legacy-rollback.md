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
  - **V8 OOM / 渲染进程闪退熔断守卫（Android 15 实机压测发现并修复）**：因 WebView C++ 层 `V8 javascript OOM` 会直接杀死渲染进程并跳过 JS `catch`，现通过 `localStorage['opentavern_rollback_attempt_v1']` 在 `materialize()` / `initState()` 前写入尝试标记并在成功后清除；若上次启动因内存不足异常闪退，下次启动先只读检测活跃 v3 头并直接展示 `#storageRollbackOverlay` 逃生浮层（打破无限闪退循环），用户点击「重新尝试」或「清理旧版冗余并重试」时才清除守卫重新尝试。
  - `#storageRollbackOverlay` 失败态保留首按钮「重新尝试」，并新增「清理旧版冗余并重试」（`reclaimObsoleteRecordGenerations`）与「应急导出新版存档」（`exportActiveRecordBackup`）：后者直接流式读取 `control/active` 并在根节点首字段写入 `"type":"opentavern-full-export"`（确保 >50 MiB 应急备份可被低峰值实体解析器直接重新导入），全程不调用 `materialize()`；Android 壳采用两遍流式法（第一遍 `measureOnly: true` 计算精确 UTF-8 字节数并校验 `maxExportBytes`，第二遍 240 KiB 分片经 `OpenTavernNative.beginExport` / `appendExportChunk` / `finishExport` / `waitForNativeExport` 落盘，异常时自动 `cancelExport`）；浏览器优先使用 `showSaveFilePicker` 边读边写，不可用时回退分片 `Blob` 下载。浮层文案零依赖 `t()`，启动前即可工作。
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

## Android 15 模拟器实机验收结果（2026-12-06，`Pixel_7_Android_15` / 2.5 GB RAM）

已在 Android Studio 虚拟设备 `Pixel_7_Android_15`（Android 15 `user` 构建，与真机权限一致）上完成同签名 Release APK 全链路覆盖安装与功能验收：

- [x] **同签名覆盖安装**：已在 `1.2.7`（`7240acf`）、早期未打包 `1.2.8`（`46b76b4`）、`1.2.9`（`0e5a0c5`）、`1.2.10`（`f29b849`）上直接 `adb install -r` 覆盖安装 `1.2.11`（`versionCode 182`），均保留应用数据且无需卸载。
- [x] **1.2.7 / 初装无闪屏验证**：`1.2.7 → 1.2.11` 覆盖升级后冷启动 `663 ms`，无全屏回迁遮罩、数据完好且设置页不展示保留清理按钮。
- [x] **真实多对话库回迁（`1.2.10 → 1.2.11`）**：真实 23.12 MB 存档（47 对话 / 2,240 消息 / 13 角色卡 / 8 世界书）首次冷启动回迁总耗时 **13.7 秒**（峰值 `111 MB` PSS），头像、SVG 按钮、对话渲染与历史均完整恢复；后续冷重启仅 `682 ms`（UI 就绪 < 5 秒，对比 `1.2.10` 冷启动 > 60 秒）。
- [x] **未打包早期 `1.2.8`（`46b76b4`）解包加速实测**：同一 23 KB 测试库在 `1.2.8` 正向解包迁移耗时 **114.0 秒**（写入 7,614 个独立块），覆盖 `1.2.11` 后仅 **5.8 秒**即完成回迁（提速 ~20 倍）。
- [x] **超大库 OOM 熔断与原生流式应急导出**：在 2.5 GB RAM 模拟器上将 `1.2.10` 内部膨胀至 **400.05 MiB** 的 v3 库覆盖升级 `1.2.11`，首次 `materialize()` 触发 V8 堆限制崩溃后，二次启动被 OOM 熔断守卫拦截直接拉起恢复浮层（零闪退死循环）；点击「应急导出新版存档」经 `OpenTavernNative` 两遍流式桥接 **97.9 秒**完整落盘 `400.05 MiB` JSON 到「下载 / OpenTavern」，全程内存峰值平稳在 **`135.4 MB` PSS**。
- [x] **保留 v3 空间清理、隐私脱敏与全量清除**：
  - 设置页正确显示保留计数（`3 个版本 / 9,598 块`、`2 个版本 / 7,614 块`、`2 个版本 / 33 块`）及中英文文案；确认清理后按钮隐藏、数据与冷重启均完好；
  - 关闭「保存 API Key」后自动触发 `scrubFallbackSecrets()` 清空全部 7,614 个保留 v3 数据块，冷重启数据完好（`425 ms`）；
  - 执行「清除所有用户数据（`DELETE`）」后冷重启回到初装态，应用快照归零（`0.0 MB`）、浏览器总用量降至 `0.3 MB`、零保留 v3 记录。
- [x] **干净提交发布构建**：从干净提交重跑同步、`cap sync`、JDK 21 `:app:testReleaseUnitTest`（43/43 PASS）与 `:app:assembleRelease`，校验 `uncommittedChanges: false`、`assets/public/index.html` 与 `mobile/www/index.html` 逐字节一致、签名证书 SHA-256 与 1.2.7 相同。
- [ ] **物理真机最终抽检**：建议在主力真机上覆盖安装前先导出一份完整备份，随后复核日常长对话手感。

## 安装与限制

请覆盖安装，保留应用数据；不要先卸载或清除数据。首次从新版回迁时保持应用开启，完成后才进入旧版界面。直接从 1.2.7 更新不会执行记录化存档转换。

恢复旧引擎也恢复它的整份快照内存占用、日常保存/导出方式和原有导出大小限制（日常导出仍受原生 512 MiB 上限约束；若回迁因空间或内存不足受阻，可使用失败浮层中的「清理旧版冗余并重试」或「应急导出新版存档」先保住原始 1.2.8–1.2.10 存档）。已经卸载或清除掉的应用数据无法由此回迁恢复。
