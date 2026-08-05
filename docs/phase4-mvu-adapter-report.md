# 阶段 4：MVU Adapter 实现报告

## 结论

OpenTavern 现在具备一层受限但可持久化的 MVU 变量适配器，能够处理社区卡常见的变量初始化、`<UpdateVariable>` 更新、消息快照、swipe/重生成/编辑/删除后的状态重算，以及前端卡片读取和授权写入。

这不是 SillyTavern/TavernHelper 的完整 JavaScript 运行时。当前目标是让大量使用标准 MVU 数据块和 `_.set()` 的卡可用，同时保持前端 iframe 的安全边界。

## 已支持

- `[InitVar]` 世界书条目扫描，包括 disabled/未激活条目。
- 角色内嵌 character book、会话 world book 和旧版 world info 的初始化收集。
- JSON、常见 JSON5 和 YAML 初始化内容（通过页面 CDN 的 JSON5/js-yaml）。
- `<initvar>...</initvar>` 初始数据覆盖。
- `<UpdateVariable>...</UpdateVariable>` 中的受限 `_.set(path, old, new)` 命令。
- 基本旧值/新值类型兼容检查，以及数组显示值保留。
- `stat_data`、`display_data`、`schema`、`initialized_lorebooks` 数据结构。
- 每条消息的 `mvuSnapshot`，以及 greeting swipe 的 `mvuSwipeSnapshots`。
- 从 `conv.mvu.initial` 顺序重建，覆盖响应版本切换、重生成失败恢复、继续生成、编辑和删除。
- prompt 宏：`{{get_message_variable::...}}`、`<%= getvar("...") %>` 和 `<%- getvar("...") %>`。
- 安全前端 runtime：消息 RPC 返回 `data`，iframe 内同步读取 `getCurrentMessageId()`/`getVariables()`，并提供 `window.Mvu.getMvuData()`。
- 前端写入通过 `window.Mvu.replaceMvuData(value)` 走父页面 RPC，限制单次 JSON 负载为 1 MiB。
- `mag_variable_update_started`、`mag_variable_updated`、`mag_variable_update_ended` 文档事件。

## 数据模型

```js
conversation.mvu = {
  version: 1,
  initial: { stat_data, display_data, schema, initialized_lorebooks },
  current: { stat_data, display_data, schema, initialized_lorebooks },
  initializedAt
}

message.mvuSnapshot
message.mvuSwipeSnapshots
```

消息历史变化时不直接增量修补整条历史，而是从 `initial` 按当前消息顺序重算，避免删除、编辑、切换 swipe 或 response version 后变量错位。

## 安全边界

- `_.set()` 只做文本解析，不使用 `eval` 或 `Function`。
- `__proto__`、`prototype`、`constructor` 路径会被拒绝。
- 前端卡片仍运行在 `sandbox="allow-scripts"`、无 `allow-same-origin` 的 iframe 中。
- iframe CSP 禁止网络连接、远程脚本、对象和嵌套 frame。
- 前端变量写入只能替换当前消息快照，并经过 JSON 大小限制和父页面 RPC。

## 尚未兼容

- 完整 EJS 条件、循环、任意函数和 TavernHelper 脚本执行。
- SillyTavern 全量事件总线、变量作用域、变量持久化 API 和脚本插件生态。
- 任意复杂的 `_.set()` 表达式、动态路径、计算表达式和多命令语义。
- 前端卡片的远程 CDN、网络 API、同源 DOM 访问和跨 iframe 任意通信。
- MVU 特定扩展字段及不同插件之间未公开的私有协议。

## 验证

新增测试：[tests/phase4-mvu-adapter.test.mjs](../tests/phase4-mvu-adapter.test.mjs)

覆盖初始化、JSON5/YAML、disabled `[InitVar]`、更新命令、display_data、消息/swipe 快照、prompt 宏、前端写入和原型污染路径拒绝。
