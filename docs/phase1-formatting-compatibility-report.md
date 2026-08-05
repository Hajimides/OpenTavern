# OpenTavern Phase 1：Safe/L0 协议兼容

> 完成日期：2026-08-05  
> 实施依据：[dual-mode-runtime-research.md](./dual-mode-runtime-research.md) 的安全评审修订版与已确认产品决策。

## 已实现

1. 角色正则改为 `sourcePlacement × processingPhase` 两维判断。官方 placement 枚举为 `MD_DISPLAY=0`、`USER_INPUT=1`、`AI_OUTPUT=2`、`SLASH_COMMAND=3`、`WORLD_INFO=5`、`REASONING=6`；`markdownOnly` / `promptOnly` 只决定 display 或 prompt 阶段。
2. 正则已接入 assistant 与 user 消息展示、聊天历史送模、世界书送模和 reasoning 展示。世界书处理使用克隆条目，不修改原始世界书。OpenTavern 当前没有 Slash Command 宿主管线，因此本阶段只保留该官方枚举，不虚构执行入口。
3. MVU 更新支持受限 RFC 6902 `add`、`replace`、`remove`、`copy`、`move`、`test`。每条操作在克隆快照上验证，失败操作不提交；JSON Pointer 拒绝 `__proto__`、`prototype` 和 `constructor`。
4. `<JSONPatch>` 与 `<UpdateVariable>` 均可承载 patch 数组；同一 `<UpdateVariable>` 中 patch 先执行、`_.set` 后执行。首次出现纯 `<JSONPatch>` 也会初始化并重建 MVU 快照。
5. 声明式模板子集支持 `{{get_message_variable::path}}`、`{{getvar::path}}`、`<%= getvar("path") %>`、`<%- ... %>`，以及 `getvar` / `get_message_variable` 上的有限 `if/else` 与基本比较。字符串按文本插值，对象和数组按 JSON 插值。
6. 循环、任意函数调用、任意表达式和未列出的模板语法不会执行；整段保持原文并生成 `unsupported` 诊断。实现不使用 `eval` 或 `Function`。
7. 角色卡导入时显示 Safe/L0 静态诊断，覆盖脚本、远程 URL、InitVar、JSONPatch、未知宏与未知模板。诊断不删除原始角色卡字段。
8. Android 同步将 Phase 1 解析依赖固定为本地离线文件，避免 WebView 启动时依赖 CDN：Marked 15.0.7（39,589 bytes）、JSON5 2.2.3（31,631 bytes）、js-yaml 4.1.0（39,430 bytes），许可证均为 MIT；同步产物记录每个文件的 SHA-256。

## 安全边界

- Phase 1 不执行角色卡脚本、不加载远程模块、不开放网络，也不增加 L1/L2/L3 能力。
- JSONPatch 限制为最多 256 条操作，不支持替换 MVU 根对象；无效路径、缺失值和失败测试均被拒绝。
- 模板输入、节点、嵌套深度和输出长度均有限制；不支持的模板保持原样，避免静默产生错误内容。
- 消息 HTML 仍经过 DOMPurify，卡片 CSS 仍受消息作用域和远程资源限制。

## 产品决策

- Android/WebView 最高只允许 L2，L3 不进入 Android/WebView。
- `variables.write.current` 仅能通过 L0 信任框中的默认不选复选框单独授权。
- 撤销只阻止后续能力，不回滚历史写入；信任记录仅本地保存，不云同步。
- 对外表述为“安全默认；兼容按卡分级”。L1 依赖在引入前必须核对许可证与压缩后体积。

## 验证

```powershell
node tests/phase1-formatting.test.mjs
node tests/phase1-safe-protocol.test.mjs
node tests/phase4-mvu-adapter.test.mjs
cd mobile
npm run cap:sync
cd android
.\gradlew.bat assembleDebug
```

契约测试覆盖 placement/phase 表驱动矩阵、世界书非破坏处理、六类 JSONPatch、失败操作事务性、patch 与 `_.set` 顺序、纯 JSONPatch 的 MVU 标记识别、声明式模板允许与拒绝路径、导入诊断分类，以及 Android 固定 vendor 文件的可加载性。APK 构建后还应核对 `assets/public/vendor/` 包含三项库及其许可证。

## 后续阶段

L1 固定 shim、L2 钉死第三方依赖和可选桌面 L3 独立 origin 联网运行时均未包含在 Phase 1。不能据此宣称完整 SillyTavern 或 TavernHelper 兼容。
