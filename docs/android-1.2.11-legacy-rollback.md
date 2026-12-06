# Android 1.2.11：恢复 1.2.7 引擎并回迁新版存档

日期：2026-11-01。

## 范围与基线

用户决定停止 PR #28 的记录化存储改造，恢复 1.2.7 / versionCode 178 的应用行为，只保留读取并回迁后续版本存档的功能。

- 新分支：`codex/android-1.2.7-storage-rollback`。
- 基线：`6532410`，即 1.2.7 / 178 的版本配置提交；它相对实际 1.2.7 APK 对应的 `7240acf` 只改了三处版本配置文件。
- 新版本：1.2.11 / versionCode 182，高于 1.2.8–1.2.10，可用相同签名覆盖安装。
- 原 PR：https://github.com/Hajimides/OpenTavern/pull/28，已关闭，未合并，原分支保留。
- 本轮新分支代码尚未提交、推送，也未创建新 PR 或 GitHub Release。

聊天渲染、历史记录、按钮、角色卡、MVU、提示词及 Android 原生代码均保留 1.2.7 的实现。移除新增回迁模块后，`index.html` 相对基线的差异仅涉及数据库打开方式、启动前回迁、进度/错误显示，以及回迁后主存档读取失败时停止启动的保护。

## 回迁机制

入口：`src/storage-rollback/restore-legacy-snapshot.mjs`。同目录读取依赖来自 `f29b849`，仅供启动前转换使用；普通界面、保存、MVU 不使用记录化应用运行时。构建器把模块独立嵌入单 HTML，Android 资源仍通过正常 Capacitor 同步生成。

1. 打开现有 `OpenTavernSnapshotDB`，不指定低版本号，不降级或删除数据库。
2. 1.2.7 的 schema 1/2 存档直接使用原版流程。没有已发布新版 head 的中断升级，继续使用原快照；不会将暂存 generation 当成当前存档。
3. schema 3 存在已发布 head 时，固定并读取最新 generation，包括 packed records、继承 generation 和分段数组。
4. 完整还原业务对象并验证结构；修改的仅为兼容快照的存储提交元数据和保存时间。
5. 同一个 IndexedDB 事务写入 `snapshots/main` 和 `control/legacy-snapshot-rollback-v1`，并复核源 head。事务失败不会留下半份快照或提前完成标记。
6. 保留原 `control/active`、generation 和全部新版 payload，不自动清理。成功后才启动原版应用。
7. 后续启动检查完成标记，跳过转换。回迁后新增的对话不会被旧的新版 head 再次覆盖。若源 head 之后发生变化或已完成副本缺失，停止自动回迁，保护双方数据。
8. 若回迁失败，显示重试入口，不进入空白界面或启用保存。回迁后的主存档读取失败也禁止退回旧镜像并覆盖数据。

## 验证

- 核心测试：67 项通过。包含原版 MVU、存储安全及提示词测试。
- 新增 `tests/storage-rollback-browser.test.mjs`：16 组迁移案例通过，覆盖 schema 1/2、初装、往返与重复启动、中断升级、取消重试、配额失败的事务回滚、损坏数据、非法结构、head 并发变化、双页迁移、回迁后源变化、大于 8 MiB 的字段，以及三个实际版本格式。
- 合成数据库 fixtures 使用实际发布源码 `46b76b4`、`0e5a0c5`、`f29b849` 生成，包含继承 generation 与分段消息数组；不含用户存档。
- 完整页面回归：新版数据优先于旧镜像；继续保存并重启；损坏数据阻止启动；已回迁主存档临时读失败禁用保存，重试后新消息保留。
- 原版浏览器回归：storage-concurrency、icon-buttons、message-edit、modal-stack、chat-error-retry、card-library 全部通过。
- 已有本地备份在隔离 Chromium 数据库中转换验证：48 个会话、2,240 条消息、14 张角色卡、10 本世界书，所有原有业务字段逐字段 JSON 比较一致；单次回迁耗时约 3,008 ms。此数据来自备份重建的测试数据库，不是当前设备的直接读取，也不是 Android 性能测试。
- `npm run build:check`、`npm run cap:sync`、Capacitor Android doctor 通过。
- JDK 21 的 `:app:assembleRelease :app:testReleaseUnitTest` 成功；Android 单元测试 43 项通过，0 失败/错误；lintVitalRelease 通过。
- APK 的 `assets/public/index.html` 与同步后的 `mobile/www/index.html` 逐字节相同。
- 签名 v1/v2 校验通过，证书与实际 1.2.7 APK 相同。
- 当前 `adb devices` 无设备：本轮未安装到模拟器或真机，不宣称 Android 覆盖安装、真实大库回迁和长对话性能已验收。

## APK

- 文件：`mobile/dist/OpenTavern-1.2.11-code182-legacy-rollback-release.apk`。
- 构建来源和源文件摘要：同目录 `.build-info.json`。其中明确记录未提交的工作区构建状态。
- 包名：`com.hajimides.opentavern`。
- versionName：`1.2.11`；versionCode：`182`。
- 最低 API 23，目标 API 35。
- 大小：7,229,025 字节，约 6.89 MiB。
- APK SHA-256：`3f7c8b98047064bc65c3286591aef764a83f0b4b71dfbd4c6f49e13b3751a2d5`。
- 证书 SHA-256：`560206afa212cae20e081690e586b0b2bff0955bdd10b6c9c4fc66915f9fdf41`。

## 安装与限制

请覆盖安装，保留应用数据；不要先卸载或清除数据。首次从新版回迁时保持应用开启，完成后才进入旧版界面。直接从 1.2.7 更新不会执行记录化存档转换。

恢复旧引擎也恢复它的整份快照内存占用、保存/导出方式和原有导出大小限制。本次没有引入后续版本的大存档导出功能。回迁需构造完整快照，额外保留原始新版数据会占用空间；若内存或空间不足，不能保证转换成功，但不会以空白状态替换原始新版存档。已经卸载或清除掉的应用数据无法由此回迁恢复。

剩余验收：在保留数据的 Android 设备上从 1.2.8/1.2.9/1.2.10 覆盖升级，检查回迁、角色卡图片、侧栏、消息版本历史、MVU、保存与重启，再确认本地导出。未将任何真实存档或 API 配置加入 fixtures、提交或上传。
