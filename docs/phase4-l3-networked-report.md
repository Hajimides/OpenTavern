# OpenTavern Phase 4：L3 Networked Card App

> 完成日期：2026-08-05  
> 范围：Web/desktop；Android/WebView 最高仍为 L2

## 结论

Phase 4 已实现为一个需要单独部署的独立-origin网络 broker，而不是给现有 `srcdoc` 卡片 iframe 增加同源或直接网络权限。卡片可执行代码仍按 L2 规则下载、递归解析、SHA-256 钉死并离线启动；运行期数据请求只能经过 broker 访问用户逐项勾选的 HTTPS origin。

仓库提供完整运行时文件与宿主集成，但不会擅自创建或修改公网部署。正式站点只有在单独部署 `l3-runtime/`、配置父源 allowlist，并在主应用设置 runtime URL 后才会显示 L3 选项。

## 隔离结构

```text
OpenTavern app origin
  └─ iframe: dedicated L3 broker origin (allow-scripts + allow-same-origin)
       └─ iframe: imported card (allow-scripts only, opaque origin)
```

- 外层 `allow-same-origin` 只给与主应用不同源的受信 broker；它不包含卡片代码。
- 内层卡片永远没有 `allow-same-origin`，自身 CSP 保持 `connect-src 'none'`。
- 卡片与宿主 RPC 通过转交后的 `MessagePort` 直连；broker 只处理网络请求，不获得 API Key、主页面存储或 Android bridge。
- 卡片无法直接使用图片、表单、远程脚本、worker 或其他旁路出站；可执行依赖仍来自 L2 固定字节。
- broker 的 `frame-src` 只允许自身承载的 `srcdoc`，卡片 CSP 另声明 `navigate-to 'none'`；外部 frame 自导航会被阻止。专用 broker origin 仍是受信组件，不应部署其他业务端点，并应避免在访问日志中长期保留查询参数。

## 授权与清单

L3 默认不显示，除非：

1. 当前不是 Android/Android WebView/Capacitor shell；
2. 已配置不同源的 HTTPS runtime URL；
3. 卡片存在可钉死的第三方脚本；
4. 能从代码字面量识别至少一个 HTTPS 目标。

最终确认框分别列出：完整 L2 依赖 URL/大小/SHA-256、宿主数据 capability、候选出站 origin 和固定配额。聊天、角色、变量读取及变量写入默认不选，所有出站 origin 默认不选。

SHA-256 授权清单绑定前端与卡脚本摘要、完整依赖闭包、能力集合、broker origin、出站 origin、配额及 `opentavern-l3-networked@1`。任一项改变均要求重新授权。

## 网络边界

- 只允许标准 HTTPS origin；本地 HTTP 例外仅在两端都是 loopback 的开发测试中生效。
- 拒绝 localhost、IP 字面量、`.local`/`.internal`、非标准端口、用户名和密码 URL。
- 只允许 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD`。
- 强制 `credentials: omit`、`redirect: error`、`referrerPolicy: no-referrer`。
- 丢弃 Authorization、Cookie、Host、Origin、Referer、Proxy-*、Sec-* 请求头。
- 每会话最多 50 次请求；请求体 256 KiB；单响应 1 MiB；响应累计 8 MiB；单请求 12 秒。
- 响应体按流读取并在超限时立即取消，不依赖服务端提供 `Content-Length`。
- 撤销会卸载 iframe、关闭消息端口并中止进行中的请求；不会撤回已发送数据或回滚变量写入。

## 审计

每次允许或拒绝的请求都记录时间、卡片、授权键前缀、目标 origin、路径、方法、状态、请求/响应字节数和结果。日志不保存查询参数、请求正文或响应正文，最多保留 200 条，只写浏览器本机 `localStorage`，不进入应用同步状态。

已挂载 L3 卡片的工具栏提供“网络审计”和“撤销并停止”。

## 部署

1. 将 `l3-runtime/` 作为独立 HTTPS origin 的站点根目录部署。
2. 修改 `l3-runtime/config.js`，只保留允许嵌入它的精确 OpenTavern origin。
3. 保留 `_headers` 中的 CSP、Permissions-Policy 与 no-store 设置。
4. 在主应用添加 `<meta name="opentavern-l3-runtime" content="https://runtime.example/">`，或在初始化前设置 `window.__OT_L3_RUNTIME_URL__`。

主应用与 runtime URL 同源时会拒绝启用。`l3-runtime/` 不由 Android `sync-www.mjs` 复制，APK 中也没有 runtime URL 配置。

## 验证

- `tests/phase4-l3-networked.test.mjs`：授权键、平台门禁、独立源校验、CSP、配额、请求头剥离、审计与 Android 不打包契约。
- `tests/fixtures/phase4-l3-browser-smoke.html`：两个本地 origin 的真实 Chromium 测试。
- 浏览器结果：允许目标成功；未授权目标拒绝；卡片 `location.origin === "null"`；父 DOM、Native bridge 不可达；审计来自 broker origin 且不含查询参数。
- L1 浏览器回归 6/6 通过；L2 浏览器回归全部通过。
- `npm run cap:sync` 与 Android `assembleDebug` 通过；APK 内 `l3-runtime` 条目为 0。

Debug APK：`mobile/android/app/build/outputs/apk/debug/app-debug.apk`  
大小：8,002,601 bytes  
SHA-256：`c1a858433ed68c6c424e65326776ec37d1985add218004dd9375b8649ae60162`

## 已知边界

- 当前联网门面支持 `fetch` 与 `sendBeacon` 兼容入口；原生 XHR、WebSocket、EventSource 被阻止。
- 浏览器 CORS/PNA 仍适用，目标站点不允许跨源读取时，L3 不会绕过。
- 候选站点来自代码中的 HTTPS 字面量；运行期拼接且未显式出现的目标不会自动授权。
- 域名可能发生 DNS 解析变化；当前依赖浏览器网络栈的 Private Network Access 等保护，未实现服务端 DNS 固定。
- 独立 broker origin 是产品信任根，必须由 OpenTavern 部署者控制并与主应用分开维护。
- 本阶段不宣称 Full SillyTavern Compatibility，也不提供 L4、主页面执行或真实 parent。
