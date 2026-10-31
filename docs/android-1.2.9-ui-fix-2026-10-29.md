# Android 1.2.9 UI 修复与验收记录

## 范围

基于 `0e5a0c5`，修复 Android 15 模拟器中侧栏重影、回复历史和正文预览异常，并补齐记录消息窗口的显示行为。本次保持 1.2.9 / code 180，不涉及存档格式或存储迁移算法。

## 修复

- 对话历史和全文预览使用独立的原生 HTML dialog，由既有弹窗栈处理焦点与 Esc；不再把历史列表追加到聊天记录末尾。仍按需读取版本正文并保留版本分页。
- 预览复用 Markdown 格式化、清洗 HTML、长行换行。预览不运行卡片脚本，并额外移除可影响全局的 style 标签和内联样式。
- 补齐简体、繁体和英文按钮标签；文字按钮使用自适应宽度；将消息间距应用到实际行容器。
- 首次打开对话滚到消息窗口末尾；重绘和向前加载时按消息位置保留滚动锚点。
- 显示设置发生变化时，等待保存后重新打开记录视图，避免一直沿用旧快照；保留当前滚动位置，编辑草稿及待处理提交期间不强制重开。
- 侧栏只给外层对话行绑定打开事件，消除标题点击冒泡引起的重复打开。
- 手机侧栏对话列表设置 `transform: translateZ(0)`，绕开当前 WebView 的重复绘制现象。

## 侧栏问题的定位证据

环境：Android 15，WebView 155.0.8059.46，模拟器 emulator-5554。独立的 `.backuptest` 调试应用导入 5 个相关对话的测试副本，通过 CDP 检查 DOM。

侧栏展开后，第一条对话实际 y=428.62 CSS px，列表 y=420.62，scrollTop=0，所有行均在列表范围内；但原生截图中仍有两行重复出现在标题与状态栏上方。因此这不是 DOM 中真的多出两行或列表布局坐标越界。

对照结果：

1. 改用 flex 包装、overflow:hidden，仍复现。
2. 增加 contain:paint，仍复现。
3. 为列表增加 translateZ(0)，重影消失。
4. 移除 translateZ(0) 仅保留 contain:paint，重影再次出现。
5. 恢复原来的 display:contents 布局，仅给列表保留 translateZ(0)，重影消失。

最终只保留第 5 项的最小兼容处理。上述结果支持合成/绘制路径异常的判断，没有据此声称已定位 Chromium 内部缺陷或所有 Android 设备均受影响。

## 测试

- 核心测试：93 项通过。
- 记录富文本窗口回归：Markdown、样式作用域、授权撤销、编辑保存身份、导航与清理通过。
- 记录删除窗口回归：取消、确认、过期视图、配额重试、后续操作去重、清理通过。
- 新增 `tests/record-ui-integration-browser.test.mjs`：真实单页初始化和记录迁移后，验证侧栏一次点击、最新位置、消息间距、本地化、历史弹窗、Markdown 长行预览、Esc 关闭层级、头像设置即时刷新。
- 弹窗栈测试通过。
- 手机布局测试覆盖 5 种视口（含横屏）、4 种主题、2 种语言。
- 单页生成一致性、CRLF 感知 diff 检查通过。
- Release APK 已构建，v1/v2 签名验证通过，与原正式版证书一致。

完整 `lintRelease` 未通过：原有 `OtAndroidBridge.java` 的两处 Map.remove(key,value) 被报告为 API 24 调用（minSdk=23），以及一处 URI permission flags 的 WrongConstant，共 3 个 error、30 个 warning。该 Java 文件本次未修改；未把 assembleRelease 成功等同于完整 Lint 通过。

## 设备数据与产物

覆盖安装前，通过原应用完整导出并拉取本地备份，JSON 可解析，包含 48 个对话，23,508,464 bytes。没有卸载主应用或清除其数据，没有在主应用切换回复版本、编辑或删除消息。

备份和诊断截图保存在忽略目录 `tmp/record-ui-regression/`；其中 `before-fix-backup.json` 含用户数据，不应提交。详细布局对照为 `android-dom.json`、`sidebar-contain-only.png`、`sidebar-transform-only.png`。

修复包：`mobile/dist/OpenTavern-1.2.9-code180-ui-fix-release.apk`。
SHA-256：`dcafed440cc8b98e31c04a3a101e84350988fa59a8e1b61bd827b83bcff137fe`。

本次没有覆盖真实模型生成、所有卡片前端脚本、全部回复编辑/切换组合及物理设备。没有进行修复前后全量存档内容比对，不将可打开对话等同于全部存档一致性证明。

最终主应用覆盖安装验收：同一二阶堂希罗对话中，侧栏顶部重影消失（`tmp/record-ui-regression/final-hiro-sidebar.png`）；回复历史显示 5 个版本的中文弹窗，版本正文可格式化换行（`history-fixed.png`、`preview-fixed.png`）。独立调试应用与调试端口转发已清理，主应用保留修复包及原有数据。
