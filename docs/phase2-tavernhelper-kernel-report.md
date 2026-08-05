# 阶段 2：最小 TavernHelper 兼容内核

## 目标

为 MVU/前端美化卡提供能实际工作的最小运行时契约，不复刻 TavernHelper 全部 API，也不开放父页面 DOM 或网络权限。

## 已实现

- 事件：`eventOn`、`eventOnce`、`eventEmit`、`tavern_events`
- 生命周期事件：`CHAT_CHANGED`、`MESSAGE_SENT`、`MESSAGE_RECEIVED`、`MESSAGE_UPDATED`、`MESSAGE_DELETED`、`MESSAGE_SWIPED`、`GENERATION_STARTED`、`GENERATION_ENDED`
- 消息：`getChatMessages`、`getCurrentMessageId`、`getLastMessageId`
- 变量：`getVariables`、`replaceVariables`、`updateVariablesWith`、`Mvu.getMvuData`、`Mvu.replaceMvuData`
- 宏：`substituteMacros` 与社区常见拼写 `substitudeMacros`
- 显示：`formatAsDisplayedMessage`、`refreshOneMessage`
- 全局对象：`window.TavernHelper`、`window.SillyTavern`、`window.tavern_events`

## 安全边界

所有父页面能力继续通过 sandbox iframe 的 RPC allowlist 与统一 capability 检查器提供。宿主生命周期事件只广播给显式订阅该事件的 iframe；卡片 `eventEmit` 仅回送到该卡自身的沙箱事件总线，不再派发任意宿主 `document` 事件。变量写权限需单独确认，且只能写承载前端的当前 assistant 消息；写入仍经过消息快照、JSON 大小限制和 MVU 原型污染防护。没有开放 `window.parent`、localStorage、OPFS、API key、网络请求或父页面 DOM。

## 兼容限制

- `getChatMessages` 支持常用 limit、before/after 和 `[start, end]` 读取形式，不承诺完整 TavernHelper 参数重载。
- `updateVariablesWith` 支持对象合并，不执行函数形式 updater。
- 事件回调运行在 iframe 内，父页面只转发序列化后的 detail。
- 未实现 setChatMessages、世界书写入、slash command、生成控制、按钮 API 和完整 EJS 执行。

## 验证

[tests/phase2-tavernhelper-kernel.test.mjs](../tests/phase2-tavernhelper-kernel.test.mjs) 覆盖消息数据、消息 ID、宏替换、事件派发、bootstrap API 和 RPC 契约。
