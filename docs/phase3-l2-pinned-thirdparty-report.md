# OpenTavern Phase 3：L2 Pinned Third-party

> 完成日期：2026-08-05  
> 实施依据：[dual-mode-runtime-research.md](./dual-mode-runtime-research.md) 的安全评审修订版与已确认产品决策。本文对应双模式运行时的新 Phase 3，不是历史文件 `phase3-frontend-runtime-report.md` 的阶段编号。

## 已实现

1. 从角色卡 `extensions.tavern_helper.scripts`、前端内联 module 和远程 script 声明提取可执行入口；卡侧脚本源码本身也进入授权清单。
2. 使用应用内固定的 es-module-lexer 1.7.0 解析静态 import、`export ... from` 和字面量动态 import，并递归下载完整 ESM 闭包。动态表达式 `import(expr)` 明确拒绝。
3. 下载器仅接受标准端口 HTTPS 与公共 DNS 主机名形式；拒绝 HTTP、本机/私网 IP 形式、`.local` / `.internal`、非标准端口和 bare specifier。上限为 48 个模块、单文件 1 MiB、闭包总计 4 MiB、卡侧脚本总计 1 MiB。
4. 每项下载字节都计算 SHA-256。宿主先展示完整 URL、字节数和摘要，再通过第二个 L2 对话框确认；取消时不写授权或缓存。
5. 第二个对话框将聊天、当前消息、角色、主题、变量读写、宏、事件和显示操作拆成独立 capability。未授权的本地同步快捷函数同样拒绝，事件 payload 会删除未授权的消息正文和变量。
6. 用户确认后，原始依赖字节以 SHA-256 为键写入 IndexedDB 内容寻址缓存；URL 索引只指向摘要。缓存命中时重新计算 SHA-256，不一致则拒绝执行，不覆盖冲突内容。
7. 执行舱仍为 `sandbox="allow-scripts"` 的 opaque-origin srcdoc iframe。宿主把验签源码改写为绝对模块说明符，通过 blob module 与 import map 离线执行；CSP 保持 `connect-src 'none'`，并显式禁止 worker、frame、object 和 form。
8. 注入顺序为 L1 固定 lodash/jQuery、OpenTavern RPC/MVU bootstrap、L2 import map 与钉死脚本、卡片前端脚本。L2 自动包含 L1，但不会给 CDN 增加运行期网络权限。
9. 模块加载或未处理运行错误会卸载 iframe、撤销本页授权并停止后续 RPC；已经提交的变量写入不自动回滚。已挂载 L2 frame 提供“撤销并停止”入口。
10. 授权 manifest 绑定前端 SHA-256、每段 TavernHelper 脚本 SHA-256、完整依赖 URL/字节数/摘要、排序后的 capability 与 `opentavern-l2-pinned-thirdparty@1` ABI；任一变化都会生成不同授权键。

## 固定宿主依赖

| 依赖 | 许可证 | 体积 | SHA-256 |
|---|---|---:|---|
| es-module-lexer 1.7.0 (`lexer.asm.js`) | MIT | 20,560 B | `11c73b8379b531f2b77ffd89c75ca720ecf7059ab15bdc71da66ee22f3fc9ae7` |

解析器只在宿主侧从应用同源固定字节加载，加载前验证长度和 SHA-256；许可证随 Android 资源打包。

## 安全边界

- 下载发生在用户选择 L2 后、最终哈希确认前；第三方代码只有在最终确认后才进入 iframe 执行。
- 运行期没有网络，不继承 Android 主 frame 的 fetch/XHR 反代，也看不到 `OpenTavernNative` 或 `OpenTavernNativeTransport`。
- iframe 不使用 `allow-same-origin`。blob 仅承载已验签依赖和 manifest 绑定的卡侧源码，不扩大 RPC 权限。
- 授权记录只在页面内存中；不可变依赖缓存位于本机 IndexedDB，不云同步。刷新后仍需重新授权。
- 缓存保留不等于信任保留；没有新的授权记录，缓存字节不会执行。

## 验证

```powershell
node tests/phase3-pinned-thirdparty.test.mjs
Get-ChildItem tests -Filter *.test.mjs | ForEach-Object { node $_.FullName }
cd mobile
npm run cap:sync
cd android
.\gradlew.bat assembleDebug
```

浏览器合成 fixture 验证了：固定 ESM 成功执行、运行期 fetch 被阻止、父 DOM 被 opaque origin 阻止、`location.origin` 为 `null`、原生桥不可见、未授予的变量读取被拒绝、闭包摘要有效。

真实“周防有希”样本闭包测试解析出 22 个模块、1,308,366 bytes；MagVarUpdate 与 `mvu_zod` 两条根依赖均存在，22 项摘要均有效。该结果证明真实压缩 bundle 可完整解析和钉死，**不代表 MagVarUpdate 的全部 TavernHelper/SillyTavern ABI 已兼容**。

## 未包含

- L3 运行期联网；Android/WebView 仍以 L2 为最高等级。
- 任意 npm bare specifier、运行期生成的动态 import URL、worker、远程 CSS/图片闭包。
- 主页面执行、same-origin iframe、API 密钥、原生 bridge 或 Android 通用反代访问。
