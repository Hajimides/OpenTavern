# Android 1.2.10 Release 记录

日期：2026-10-31。分支：`codex/android-streaming-full-backup`。本次提交同时收录前轮尚未提交的界面/MVU 修复与长对话性能优化。

## 版本与内容

- versionName：1.2.10；versionCode：181。
- 包名：com.hajimides.opentavern；最低 API 23，目标/编译 API 35。
- 同步更新 mobile/package.json、mobile/package-lock.json 与 mobile/android/app/build.gradle。
- 包含侧栏与历史弹窗修复、气泡 SVG 按钮、图片失败恢复、历史正则/MVU 只读预览。
- 包含长对话增量楼层更新、固定快照显示读取复用和后缀深度扫描优化。
- 详细功能与边界见 android-1.2.9-ui-fix-2026-10-29.md、android-1.2.9-ui-mvu-fix-2026-10-30.md、android-long-conversation-performance-fix-2026-10-31.md。上述文档中的“未提交/未打包”是各自阶段的历史状态，本次 Release 已将这些改动纳入安装包。

## 构建与验证

- 单页 build:check、Capacitor sync、Capacitor doctor 通过。
- JDK 21，Gradle :app:assembleRelease 与 :app:testReleaseUnitTest 成功。单元测试任务为 UP-TO-DATE，复用报告共 52 项，0 failure、0 error；本轮未将缓存命中表述为重新执行全部单元测试。
- 同一修复源码的核心回归 94 项通过；显示/历史/编辑/删除、真实 iframe 生命周期、MVU 快照与写入等针对性浏览器回归见性能修复文档。本轮升版本后重新检查单页生成一致性与性能算法回归。
- APK 中 assets/public/index.html 与 mobile/www/index.html 逐字节一致。
- apksigner 验证 v1/v2 签名通过，证书 SHA-256 与此前 1.2.9 正式包一致。
- 发布包未启用 WebView debugging 配置，无 .backuptest 包名后缀。
- 构建执行 lintVital；未运行完整 lintRelease。上一轮文档记录的原有 Java lint 问题不在本次修改范围内。

## 安装包

已验证字节数：7,436,666（约 7.09 MiB）。最终复制到忽略目录 mobile/dist，文件名使用 `OpenTavern-1.2.10-code181-<本次提交短 SHA>-release.apk`，以标识对应源码提交。APK 二进制不写入 Git。

SHA-256：`3442bb7b043d73a292c1121e3b59438e83de18d4eedcf984ce8385bd4f337d8f`。

签名证书 SHA-256：`560206afa212cae20e081690e586b0b2bff0955bdd10b6c9c4fc66915f9fdf41`。

## 验收边界

本轮没有安装到模拟器或真机，不将桌面性能对比视为 Android 15 实机验收。首次 MVU 初始化扫描、复杂历史变量回放、图片解码/绘制及卡片脚本运行开销仍有后续验证空间。打包与提交不代表这些问题均已解决。

构建、签名、元数据日志保存在 tmp/release-1.2.10-2026-10-31/，不提交本地备份或诊断 fixture。远程 CI 状态在推送后单独查询。
