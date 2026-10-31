# 长对话性能修复与交接

日期：2026-10-31。分支：codex/android-streaming-full-backup。

对应排查：`docs/android-long-conversation-performance-audit-2026-10-31.md`。

## 已实现

### 按楼层更新消息窗口

- 回复历史的打开、前后翻页只更新历史面板，不重新准备消息窗口。复制和朗读不触发列表重绘。
- 加载更早消息只准备新增楼层；保留仍在窗口内的消息 DOM 和已挂载 iframe，插入新节点时不移动已有 iframe。
- 进入/取消编辑只重新准备目标楼层；动作禁用状态同步到保留的按钮。保存失败后的重试、只保存、重新生成仍使用原控制器事务。
- 窗口淘汰楼层、进入目标楼层编辑、关闭和切换对话时，释放对应前端注册、RPC、端口及资源。
- 为“继续写”所对应的最后一条主回复更新按钮；保留窗口整体的文本与 iframe 数量预算，增量批次不会绕过原预算。
- 新快照、设置/授权刷新仍显式更新相应显示，避免将旧身份或旧配置用于新状态。未提供分楼层释放接口的通用适配器保留完整释放回退。

主要文件：`src/record-conversation-pane.mjs` 与 `index.html` 中的 `prepareRecordConversationDisplay`。

### 在固定快照内复用显示读取

新增 `src/record-display-read-cache.mjs`，仅服务显示读取和显示宏：

- 复用字段句柄、数组页、长度与小字段投影，减少同一角色、设置、活动预设及规则字段的重复解码。
- 缓存限制为最多 4096 条、4 MiB 计费容量、每项最多 64 KiB；这些是缓存计费限制，不代表 JS 堆的精确大小。大字段不缓存。
- 物化 JSON 返回独立副本，防止调用方改动投影污染后续规则/变量读取。
- 缓存命中仍核对逻辑读取字节预算，深度选项按独立键处理；失败结果不缓存。
- 每个 view 对应固定 snapshot/revision；release 清理缓存，新 view 使用新的缓存。宏取消同时覆盖冷读取和热缓存路径。

为避免较长的准备阶段长期占用事件循环，消息准备按小批次让出主线程。

### 共享正则深度扫描

`readRegexDepth` 从会话尾部倒序构建可复用的后缀计数。各楼层复用已扫描部分，最多保留 10000 楼的角色计数/字节统计，不保存正文。

- 最近 150 楼：role 读取从 11325 次降为 299 次。
- 千楼会话最前 50 楼：从 48775 次降为 1049 次。
- 读取次数包含每个目标楼层本身的角色验证；历史版本单独验证所选版本角色。
- system、角色大小写、扫描与字节限制、取消及跨 view 身份检查保留。缓存命中不会放宽逻辑预算。

## 性能对比

使用同一段 325 楼备份副本、同一桌面 Chromium 面板诊断脚本和相同 50/100/150 楼操作顺序：

| 操作 | 修复前 | 修复后 | 主线程定时器最大间隔（前 → 后） |
|---|---:|---:|---:|
| 打开最近 50 楼 | 817.5 ms | 211.5 ms | 753.6 → 94.6 ms |
| 加载到 100 楼 | 1571.8 ms | 104.4 ms | 1520.7 → 32.9 ms |
| 加载到 150 楼 | 2439.2 ms | 107.4 ms | 2376.0 → 40.7 ms |
| 150 楼时打开回复历史 | 2440.6 ms | 27.4 ms | 2420.1 → 17.0 ms |
| 150 楼时进入编辑 | 2406.4 ms | 31.8 ms | 2386.0 → 14.7 ms |

计时包含约 20 ms 定时器采样收尾。结果是单次本地对照，不是跨设备统计；省略了完整应用 CSS、iframe mount 和首次 MVU 初始化，不代表 Android 设备实际延迟。

打开历史不再调用窗口准备；进入编辑仅调用目标楼层的显示上下文与身份读取。新增 50 楼时只准备这 50 楼。原有消息节点在向前加载和打开历史时保持不变；编辑只替换目标节点。

独立的真实 iframe 浏览器测试另行验证了保留实例不会重新 load、淘汰实例会释放，不以省略 mount 的性能脚本代替该项正确性测试。

本地证据：

- 基线：`tmp/long-chat-audit-2026-10-31/pane.json`。
- 修复后：`tmp/long-chat-fix-2026-10-31/pane-after.json`。
- 对照脚本：`tmp/long-chat-fix-2026-10-31/pane-after.mjs`。

## 验证结果

- `npm run test:core`：94 项通过，0 失败。
- 新增 `tests/record-display-performance.test.mjs`：线性扫描计数、system/大小写语义、历史版本角色、扫描/字节预算、冷/热缓存边界、取消、不完整后缀恢复、跨 view/关闭检查、可变投影隔离和容量淘汰通过。
- 扩展 `tests/record-rich-pane-browser.test.mjs`：历史打开和翻页、复制/朗读、邻近编辑与取消、向前加载保留真实 iframe、淘汰释放、跨批次预算、保存身份更新、授权撤销及导航取消通过。
- `record-conversation-controller`、`record-history-preview`、`record-ui-integration` 浏览器回归通过。
- `record-display-reader` 的 21 组对照、`record-display-macros` 的 15 组×11 模板、`record-conversation-view`、`record-message-delete-pane` 通过。
- `record-frontend-write-transport`、`record-frontend-mvu-write`、`record-mvu-snapshots`、`record-mvu-opening`、`record-mvu-empty-state`、`record-frontend-format`（204 次比较）通过。
- 显示宏原测试依赖 IndexedDB 请求触发中断；热缓存会省去该请求。测试现分别覆盖热缓存期间取消和冷 view 的实际 IO 取消，没有取消该验收。
- `npm run build:check`、CRLF 与差异空白检查通过。

## 当前交付状态

修复与回归代码已保存在工作区，保留前轮未提交修复及其他用户文件。本轮未提交、未推送、未升版本，也未重新构建 APK。因此上次交付的 1.2.9 APK 不包含本轮性能修复。

没有连接的 Android 模拟器/真机，本轮未做 Android 验收。后续打包后应使用同一备份副本复测打开长对话、向前加载、历史翻页、编辑保存，以及完成加载后的滑动/输入。

首次 MVU 标记扫描、复杂历史变量回放、设备图片解码/绘制和卡片脚本自身运行成本不属于本轮已完成的性能优化，不据此宣布所有冷启动或滑动卡顿均已解决。
