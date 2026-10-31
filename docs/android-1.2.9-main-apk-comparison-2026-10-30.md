# Android 1.2.9 与 main、历史 APK 对比排查

日期：2026-10-30。范围：气泡操作按钮、角色图片、MVU 及回复历史显示。

本轮为诊断，不修改产品代码、不提交或推送。保留上一轮尚未提交的 UI 修复。测试数据放在忽略目录 `tmp/apk-compat-audit-2026-10-30/`；其中角色卡数据属于本地诊断材料，不应提交。

## 对比基线与方法

- 已刷新 `origin/main`，当前为 `c210addaf8400206d350992fcafabfb624ce6762`，与本地 main 相同。
- 当前分支 `codex/android-streaming-full-backup`，HEAD `0e5a0c5e318ed0537abf117ccd30c0fcf387de5c`，另有上一轮 UI 修复的未提交改动。
- 从实际 APK 解压 `assets/public/index.html` 对比，覆盖 1.2.7、最初的 1.2.8、最初的 1.2.9 和 UI 修复版 1.2.9。
- 模拟器：Android 15，WebView 155.0.8059.46，正式包 versionCode 180 / versionName 1.2.9。
- 没有把旧 APK 覆盖到正式应用，也没有清除正式应用数据。网络探测使用独立包名的测试 APK；完成后已卸载该临时包并移除调试端口转发。
- MVU 差分测试的旧侧函数来自实际 1.2.7 APK；新侧使用当前 record application bundle。已核对 `applyMvuContent`、`normalizeMvuData`、JSONPatch、旧式 set 命令、Zod 默认值提取等核心函数与 main / 1.2.7 相同。完整解释器区域另有显示宏适配变化，不能说整套 MVU 源码完全未变。

| 基线 | APK / 页面 |
| --- | --- |
| main | `c210add` 的根页面 |
| 1.2.7 | `OpenTavern-1.2.7-code178-7240acf-release.apk` |
| 1.2.8 | `OpenTavern-1.2.8-code179-46b76b4-release.apk` |
| 1.2.9 原包 | `OpenTavern-1.2.9-code180-0e5a0c5-release.apk` |
| 1.2.9 UI 修复包 | `OpenTavern-1.2.9-code180-ui-fix-release.apk` |

## 已确认的问题

### 1. 编辑、删除、回复历史按钮退化为文字：新增 UI 回退

优先级 P2。正式模拟器可见编辑、回复生成历史、删除文字，且操作区换成两行。

main / 1.2.7 用 SVG 图标渲染编辑与删除，回复历史用时钟图标加数量。新面板 `src/record-conversation-pane.mjs` 的通用 `button()` 直接设置 `textContent`，编辑、历史和删除都走此入口；复制、收藏、重试等由宿主继续提供 SVG，因此形成同一工具栏内图标与文字混用。

这不是 Android 字体或图标资源下载失败。上一轮只增加了中文标签和文字按钮宽度，没有恢复旧版图标。新增集成测试甚至断言编辑按钮文本为“编辑”，未验证与旧 UI 一致，这是测试遗漏。

修复方向：给这三个动作恢复宿主图标，保留 title / aria-label 和历史数量；使用移动端工具栏对比验证，检查换行、点击目标和语言切换。

### 2. 图片失败后不能恢复，部分位置一直破图：旧问题仍存在

优先级 P2。诊断开始时正式应用艾玛聊天顶部头像破图；正常重启并重新打开后，艾玛卡片、希罗卡片和艾玛聊天头像恢复。没有重新导入卡片或重装正式 APK。

核对结果：

- 1.2.7 与 1.2.9 APK 的 `cards/` 都只有 159 个 JSON 文件，没有 PNG/JPG/WebP 图片；公共图片依赖线上地址。
- `resolvePublicCardAssetUrl`、`getLatestCharacterPreviewImage` 在 main、上述 APK 和当前代码中相同。
- 10 月 29 日保留的备份中，艾玛、希罗等角色的图片 URL 仍存在。此证据仅针对该备份和此次恢复成功的图片，不能据此证明所有图片、所有存档都完整。
- 同一模拟器独立 WebView 对艾玛头像、艾玛封面、希罗头像的三个请求均加载成功；宿主请求艾玛头像也返回 200 / image/webp。
- 正式应用最初失败请求的 URL 级网络日志没有取得，因此不能把最初失败确定归因于 DNS、TLS、CDN、缓存中的某一种。

缺陷可以稳定复现：分别运行实际 1.2.7 与 UI 修复版 1.2.9 的卡片渲染函数，先让图片请求失败，然后恢复网络并派发 online 事件。两者都不重新加载图片，只有重新渲染卡片后恢复。

还发现关联缺陷：`renderMyCards()` 的 onerror 用 `preview.textContent = letter` 替换整个预览容器，把容器内“换图”和“删除卡片”按钮一并移除了。两版测试结果相同：失败后 image/upload/delete 数量均为 0，恢复网络后仍为 0，重新渲染后均为 1。

聊天顶部的 `<img>` 又没有对应失败回退，所以同一个加载失败在卡片库表现为首字占位，在聊天顶部表现为破图。

修复方向：统一图片组件，只替换图像层并保留操作按钮；提供有限重试、手动重试和网络恢复后的重试；检查可用的封面后备源。公共图片缓存与离线策略应另行明确，避免继续依赖每次网络加载。

### 3. 回复历史预览绕过角色卡正则与完整显示上下文：新增适配回退

优先级 P2。已运行同一回复的正则差分用例：`AUDIT_PLACEHOLDER` 替换为 `REGEX_RENDERED`。

| 显示位置 | 1.2.7 APK | 当前 UI 修复版 |
| --- | --- | --- |
| 聊天正文 | 已替换 | 已替换 |
| 回复历史里的该条回复 | 已替换 | 仍是原始占位文本 |

旧版 `renderResponseHistoryVersion()` 调用带 conv / message / character 上下文的 `renderMessageBubbleContent()`；当前 `createRecordConversationPane()` 的 `renderBody` 直接从存储正文调用 `renderAssistantMarkdownHtml()`，然后净化 HTML，没有经过正文的 `prepareRecordMessageRegexContext()` 等准备链路。

已经直接证明正则显示回退。由该调用路径可知，依赖角色正则生成状态面板、MVU 变量显示宏或前端内容的历史预览，也不能保证与聊天正文一致；这里没有把推断扩展成“变量存储已经损坏”。

修复方向：为历史版本提供只读的显示上下文及对应历史变量快照，复用必要的格式化链路；历史预览不得误用当前最后一条消息的变量，也不应因为预览而写回变量。代码净化和隔离要求应继续保持。

### 4. 冷启动仍有明显停顿：本轮观察到，回退来源尚未定位

优先级 P2。正式应用于模拟器时间 00:32:41 正常重启后，在后续超过一分钟的截图中仍停留“正在读取存档”，之后于 00:34 的截图已进入卡片库。

这说明性能验收仍未完成；本次没有取得连续计时与启动阶段剖析，也没有在同等正式存档副本上测 1.2.7 冷启动，因此不报告精确耗时或把它定为某个函数导致的新增回退。代码目前仍整段读取 settings / characters / worldBooks 及每个会话的非消息字段，值得加分段计时检查。

## MVU 已验证范围

以下是在隔离浏览器中的本地结果，不是对每张真实卡的完整 Android 端到端验收。

| 对比项目 | 结果 |
| --- | --- |
| 初始化来源、世界书过滤、开场白、Zod 默认值、已有状态 | 对照 1.2.7 的 36 个场景通过 |
| 备份中 14 张实际角色卡及各自绑定的世界书 | 新建开场状态的初始化对比全部通过；未执行卡内第三方脚本 |
| 消息编辑、第二阶段、回复版本切换、重新生成 | 对照 1.2.7 的 9 个场景通过 |
| 各消息历史变量快照、swipe、手工变量 | 20 个场景 / 81 次对比通过 |
| replaceMvuData / replaceVariables / updateVariablesWith / patchMvuData | 96 次旧版行为对比通过 |
| 当前 MVU 适配器 | `phase4-mvu-adapter` 通过 |
| 当前真实消息渲染器及前端挂载 | `record-rich-pane-browser` 通过 |
| 头像、说话者和正则读取 | `record-display-reader-browser` 21 个差分用例通过 |

基本变量解释、初始化、读写与回放未发现本轮新增的结果差异。但“与 1.2.7 一致”不等于“支持任意新版 MVU 框架”。Zod 静态默认值提取、受控前端接口以及实际第三方脚本运行是不同层次。完整新 MVU 验收还需要明确对应角色卡和脚本版本，并覆盖导入、初始化、真实回复、变量更新、历史回滚、退出重开和 Android 前端交互。

本地备份中 14 张注册角色卡未检出 `registerMvuSchema`、`waitGlobalInitialized` 或 `prefault`。不能用这些卡来替代对用户所指新版 MVU 脚本的验证。

扩展角色卡测试最初为每个用例重复装载整个世界书库，约七分钟仍未完成，已主动终止；该次不计作通过或产品故障。随后只装载角色卡实际绑定的世界书，保留卡片和绑定书的原始内容，36 个基础用例加 14 个真实角色卡初始化用例全部完成。此测试构造的是新开场状态，不是完整存档迁移或所有既有会话的回放验收。

## 后续修复顺序

1. 恢复三个气泡动作图标，补旧版视觉对照断言。
2. 统一图片失败回退与重试，保留换图/删除操作。
3. 修复历史预览的正则和变量显示上下文，加入“正文与所选历史版本”回归用例。
4. 为启动阶段加计时并在固定存档副本中比较性能。
5. 对指定新版 MVU 卡做 Android 完整流程验收；不要用已有单元测试通过替代这一项。

## 本地证据索引

以下路径均相对于 `tmp/apk-compat-audit-2026-10-30/`：

- `current-screen.png`：排查开始时头像破图和文字按钮。
- `current-late.png`、`chat-reloaded.png`：正常重启后图片恢复。
- `after-restart.png`、`after-restart-loaded.png`：启动读取存档等待界面。
- `android-images.json`：独立 Android WebView 三个图片 URL 加载成功。
- `image-failure-comparison.json`：两版网络失败、恢复网络及重新渲染对比。
- `history-regex-comparison.json`、`history-regex-old-apk.json`：历史预览正则差分。
- `function-hashes.json`、`mvu-core-comparison.json`、`mvu-regions.json`：源码对比。
- `mvu-init.log`、`mvu-message.log`、`mvu-snapshots.log`、`mvu-write.log`：旧 APK 对照测试。
- `mvu-adapter.log`、`rich-pane.log`、`display-reader.log`：当前回归验证。
- `mvu-real-cards-scoped.log`：50 个初始化用例的逐项通过记录，含 14 张实际角色卡。

诊断脚本中的 DOM hooks、网络模拟和临时测试存档仅用于隔离验证，没有加入交付 APK。
