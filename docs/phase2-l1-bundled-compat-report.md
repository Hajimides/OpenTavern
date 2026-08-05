# OpenTavern Phase 2：L1 Bundled Compat

> 完成日期：2026-08-05  
> 实施依据：[dual-mode-runtime-research.md](./dual-mode-runtime-research.md) 的安全评审修订版与已确认产品决策。本文对应新的双模式运行时 Phase 2，不是历史文件 `phase2-tavernhelper-kernel-report.md` 所述阶段编号。

## 已实现

1. L1 是 L0 信任框中的独立、默认不选权限；`variables.write.current` 仍是另一个独立、默认不选权限，两者互不隐式授权。
2. 宿主仅从应用同源固定路径读取 lodash 4.17.21 与 jQuery 3.7.1，逐项校验文件长度与 SHA-256。卡片不能指定依赖 URL；校验失败时不保存授权且保持阻止。
3. 依赖按 lodash、jQuery、OpenTavern 兼容桥、卡片脚本的顺序内联到 opaque-origin iframe。iframe 仍只有 `sandbox="allow-scripts"`，CSP 保持 `connect-src 'none'`，没有 `allow-same-origin`。
4. 兼容桥补齐 `TH` / `TavernHelper`、`MVU` / `Mvu`、`eventOn`、`eventOnce`、`eventEmit`、`getAllVariables`、`waitGlobalInitialized`、`errorCatched` 与 `Mvu.events` 常用事件名。
5. MVU 初始化、更新开始、单项更新和更新结束使用同一宿主事件广播链路。iframe 收到携带 `variables` 的 MVU 事件时先刷新本地变量真源，再调用卡片订阅者。
6. 每次授权生成规范化清单，绑定卡片前端 SHA-256、运行时级别、ABI 版本、依赖版本与哈希、排序后的 capability 集合；清单 SHA-256 是授权键。
7. 授权记录与已验签依赖源码仅保存在当前页面内存，不写入角色卡、对话、localStorage 或云同步。页面刷新后需重新授权。

## 固定依赖

| 依赖 | 许可证 | 原始体积 | gzip -9 | SHA-256 |
|---|---|---:|---:|---|
| lodash 4.17.21 | MIT | 73,015 B | 25,968 B | `a9705dfc47c0763380d851ab1801be6f76019f6b67e40e9b873f8b4a0603f7a9` |
| jQuery 3.7.1 | MIT | 87,533 B | 30,342 B | `fc9a93dd241f6b045cbff0481cf4e1901becd0e12fb45166a8f17f95823f0b1a` |

gzip 合计 56,310 B。许可证原文随 Android 资源一同打包。

## 安全边界

- L1 不开放网络、父页面 DOM、存储、API 密钥或原生桥。
- L1 不扩大 RPC 默认能力；变量写入仍需单独 capability，并继续限制为承载前端的当前 assistant 消息与单写入者。
- 32-bit 内容指纹只用于授权提示和同步定位，不作为高权限授权键。实际授权记录额外保存原始可执行源码并要求精确一致，防止指纹碰撞复用。
- Android/WebView 仍以 L2 为产品顶格；本阶段没有实现 L2 或 L3。

## 验证

```powershell
node tests/phase2-bundled-compat.test.mjs
node tests/*.test.mjs
cd mobile
npm run cap:sync
cd android
.\gradlew.bat assembleDebug
```

专项测试覆盖固定字节哈希、许可证、gzip 体积预算、Android 同步清单、授权 manifest、64 位十六进制 SHA-256 授权键、源码注入顺序、无网络 CSP、兼容别名、真实样本依赖形态、MVU 事件广播和 iframe 变量同步契约。APK 构建后还需核对 `assets/public/vendor/` 包含两个库和两个许可证。

浏览器冒烟使用 [phase2-browser-smoke.html](../tests/fixtures/phase2-browser-smoke.html) 从真实宿主页加载并验签依赖，再创建 `sandbox="allow-scripts"` iframe；lodash、jQuery、TH/MVU 别名、变量读取、事件名和初始化事件六项检查均通过。
