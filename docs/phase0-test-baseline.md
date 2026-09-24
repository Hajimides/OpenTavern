# 阶段 0：测试基线与存储安全复核

日期：2026-09-24。基线源码：`93255cf`。以下命令默认在仓库根目录执行。

## 环境与入口

- Node 固定为 `26.8.1`（`.nvmrc`）；根 `package.json` 和锁文件固定 Playwright `1.62.1`。运行 `npm ci` 后使用 `npm run test:core`、`npm run test:browser:core`、`npm run test:browser`、`npm run test:community`。
- 浏览器测试由 `scripts/run-tests.mjs` 逐个串行运行，避免现有固定端口和浏览器状态互相争用。`npm run test:smoke` 跑 L1/L3 冒烟；`npm run check:android` 校验并生成 Android Web 资源。
- 完整 Android 构建：`npm ci --prefix mobile`、`npm run cap:sync --prefix mobile`、`cd mobile/android && ./gradlew assembleDebug`。CI 分别运行核心逻辑、浏览器核心流程及 Android debug 构建。
- `test:community` 的 `sqk/` 样本是可选的；不存在时两项测试明确打印 `SKIP` 和原因。`phase3-real` 冒烟依赖未分发的 `tmp/card-32832.json`，仍是可选用例，不在核心冒烟入口。

## 原有 7 项失败复核

| 测试 | 原因 | 阶段 0 处理 |
|---|---|---|
| `community-set3-compat`、`community-sqk-compat` | 本地 `sqk/` 存在时，抽取 VM 漏载 `normalizeCharacterDepthPrompt`，进而漏载 `mapSillyTavernNoteRole` | 补齐真实源码函数依赖；无样本时显示跳过 |
| `preset-chat-examples`、`sillytavern-preset-compat`、`st-local-macros` | 抽取 VM 漏载 `normalizeSummaryPromptStyle` | 补齐真实源码函数依赖 |
| `ios-safe-area-layout` | 断言旧版只使用 `innerHeight` 的实现；当前产品会在编辑框聚焦且键盘明显缩小时跟随 `visualViewport` | 改为验证空闲、键盘打开和关闭后的布局行为，保留 safe-area 检查 |
| `phase2-bundled-compat` | gzip 精确字节数受压缩工具链影响；必需样本指向缺失的 `tmp/` 文件 | 保留源文件字节数与 SHA-256 校验，gzip 改合理上限；加入最小可分发 L1 协议 fixture |

另处理两项浏览器测试基线问题：`preset-status-bar-render` 改用可分发的小型预设 fixture；`st-item-status-bar-browser` 等待导入诊断和授权对话框真正出现，消除异步竞态。L3 冒烟改用 `parent["document"]` 检查真实父窗口边界，因为字面量 `parent.document` 会被兼容层改写为本地代理对象。

## 存储安全专项复核

专项计划基于旧提交 `a714129`；当前 `93255cf` 已实施三项修复：摘要 ID/范围/预览安全渲染、关闭密钥保存后的副本清理（包括延迟 OPFS 镜像和旧 IndexedDB）、角色卡列表 `limit` 归一化。阶段 0 复核运行 `storage-security`、`storage-snapshot-safety`、`storage-secret-scrub`、`summary-xss-browser` 和 `card-list-limit`，均通过。未发现这三项需要重新排队的未修漏洞。Android 代理鉴权与其他独立安全边界仍按后续阶段计划处理。

## 验证结果

- `npm ci --offline`：成功，锁文件可用于干净安装。
- `npm run test:core`：连续两次均为 46 通过，0 跳过，0 失败。
- `npm run test:community`：本机可选样本 2 通过；干净 checkout 中缺少 `sqk/` 时会显示 2 跳过。
- 排除 `.git`、`node_modules`、`tmp/`、`sqk/` 和 Android 生成资源的临时拷贝中，`npm ci --offline` 后核心测试 46/46，通过；社区测试清楚显示 2 项跳过。
- `npm run test:browser:core`：5 通过，0 失败。
- `npm run test:browser`：24 通过，0 跳过，0 失败。
- `npm run test:smoke`：L1、L3 共 2 通过。
- `npm run cap:sync --prefix mobile` 与 `./gradlew assembleDebug --offline --no-daemon`：本机通过。

浏览器测试需能启动 Chromium 并监听本地回环端口；本机沙箱禁止这两项操作，因此浏览器和 Gradle 构建在获准的本机执行环境中验证。CI 尚待远端实际运行确认。
