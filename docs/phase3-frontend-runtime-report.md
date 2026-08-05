# OpenTavern 阶段 3 实施报告

> 范围：安全的角色卡前端 iframe 运行时，不包含 MVU 变量状态机和 TavernHelper 完整 API。

## 已实现

1. 从 AI 消息中识别完整 HTML 前端文档，以及 ` ```html ` 代码块。
2. 默认只显示阻止执行的占位块；用户按卡片内容哈希确认后才启动前端。
3. 使用 `iframe sandbox="allow-scripts"`，不授予 `allow-same-origin`。
4. iframe 注入严格 CSP：
   - 只允许内联脚本和样式；
   - 禁止 `connect-src` 网络连接、对象、嵌套 frame、表单和远程字体；
   - 图片和媒体仅允许 `data:` / `blob:`；
   - 远程 `<script src>`、`<link href>` 和 CSS `@import` 在装载前移除。
5. 通过 `postMessage` 提供 capability 受控 RPC；首次信任默认授予读取、订阅与显示能力，变量写入独立确认：
   - `getChatMessages`
   - `getCurrentMessageId`
   - `getCharacter`
   - `getTheme`
   - `getContext`
   - `getVariables`
   - `replaceMvuData` / `replaceVariables` / `updateVariablesWith`（仅在用户额外授权后；仅当前 assistant 消息）
6. 支持 iframe 自动高度，父页面只接受已挂载 iframe 的 `resize` 和 RPC 消息。
7. 授权提示显示卡片名、内容哈希、检测到的域名和实际可读数据；变量写权限单独确认。授权只保存在当前页面内存中，刷新后重新确认。

## 安全边界

- 安全模式不暴露 `window.parent` 对象、API key、localStorage、OPFS 或父页面 DOM。
- Android 原生导出桥仅通过 `https://localhost` 主 frame 的 origin 限定消息通道提供；卡片 iframe 不获得 Capacitor 或 OpenTavern 原生接口。
- 不支持远程脚本、任意 fetch、动态 import、表单提交或嵌套 iframe。
- RPC 未列入白名单的方法直接拒绝。
- 每个 RPC 方法在进入实现分支前先经过统一 capability 检查。
- 卡片 `eventEmit` 只投递给发射卡片自身已订阅的 iframe 事件总线，不派发到宿主 `document`。
- 三个变量写 API 都只能写承载前端的当前 assistant 消息；同一消息在会话内只允许一个卡片授权身份写入。
- 这是隔离的前端显示运行时，不等于已经兼容 TavernHelper 或 MVU。

## 验证

```powershell
node tests/phase3-frontend-runtime.test.mjs
node tests/phase0-card-compat.test.mjs
node tests/phase1-formatting.test.mjs
node tests/library-initial-render.test.mjs
```

## 尚未实现

- TavernHelper 的完整事件、slash command 和脚本生命周期。
- MVU `[InitVar]`、逐消息/逐 swipe 变量快照和 `Mvu` API。
- 用户授权后的远程资源白名单和完全兼容模式。
