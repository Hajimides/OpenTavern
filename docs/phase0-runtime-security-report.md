# Phase 0：双模式运行时安全诚实性

> 实施依据：[dual-mode-runtime-research.md](./dual-mode-runtime-research.md) 的安全评审修订版。

## 已实现

1. 移除前端信任提示中的“只读 RPC”错误描述，明确告知会读取非系统聊天片段、角色摘要、主题与 MVU 变量，并可能触发格式化或重渲染。
2. 将 `variables.write.current` 从默认能力中拆出，在首次按卡信任的同一个对话框中提供默认不选的独立复选框。拒绝写权限不影响安全前端的其余能力。
3. 建立统一 RPC capability 映射；所有 Safe RPC 在进入方法实现前统一检查，未知方法默认拒绝。
4. 将卡片 `eventEmit` 限定为发射卡自身的 iframe 事件总线，不再允许卡片向宿主 `document` 派发任意事件。宿主生命周期事件仍可向显式订阅的 iframe 广播。
5. 三个变量写 API 仅能修改承载该前端的当前 assistant 消息。成功写入沿用 `mvuManualData` 作为后续重建真源，并登记会话内卡片写入者，防止不同卡片运行时争抢同一消息。
6. Android 导出桥从全 frame 可见的 `addJavascriptInterface` 迁移到 AndroidX origin 限定消息通道，仅注入 `https://localhost`，并在 native 端再次要求 `isMainFrame`。同时移除 Capacitor 默认注册的全 frame Cookie/HTTP 辅助接口；旧 WebView 不支持安全消息通道时禁用 legacy native bridge，不做不安全降级。Activity 在接口硬化后安排一次启动 reload，确保首个可交互文档采用新边界。

## 权限语义

默认授予的 L0 能力包括聊天与角色摘要读取、变量读取、宏替换、事件订阅、卡内事件、显示格式化和消息重渲染。`variables.write.current` 必须额外授权。

变量授权撤销或页面刷新只会阻止后续写入，不会自动回滚历史写入。当前授权仅保存在页面内存中；刷新后需要重新确认。

## 验证

```powershell
node tests/phase0-runtime-security.test.mjs
node tests/phase2-tavernhelper-kernel.test.mjs
node tests/phase3-frontend-runtime.test.mjs
node tests/phase4-mvu-adapter.test.mjs
```

专项测试覆盖 RPC 映射完整性、默认拒绝变量写入、未知 RPC 拒绝、卡片事件不触达宿主、当前消息写入范围、单消息单一卡片写入者，以及 Android 原生桥的 origin/main-frame 隔离约束。
