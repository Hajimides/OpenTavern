# OpenTavern → Capacitor APK 脚手架步骤清单

> **文档类型**：可执行脚手架清单（命令 / 目录 / 配置级）  
> **范围**：仅处理 **Hajimides 著作权** 下的文件；**不依赖 WebLLM**  
> **能力目标**：允许访问 **互联网** + **局域网**；App 内运行 **本地反向代理** 以规避 CORS  
> **日期**：2026-07-18  
> **前置阅读**：[`docs/web-to-apk-report.md`](./web-to-apk-report.md)

---

## 0. 目标与非目标

### 0.1 目标

| 项 | 说明 |
|----|------|
| 壳 | Capacitor 6.x + Android |
| Web 资产 | 打包 `index.html`（及可选自有角色卡） |
| 网络 | 公网 API + 局域网 `http://192.168.x.x` / `10.x` / `172.16–31.x` |
| CORS | App 内 `127.0.0.1` **反向代理**转发上游 |
| 推理 | **远程 OpenAI 兼容 API 为主**；WebLLM 不做验收项 |
| 著作权 | 只纳入根 LICENSE（Hajimides）覆盖的文件；排除贡献者子许可树 |

### 0.2 非目标（本清单不做）

- 不打包 / 不验收 WebLLM、WebGPU 本地推理  
- 不打包 `cards/Contributors/**`（含 `B_ZhanWanShiLengAo` 等独立 LICENSE）  
- 不在本清单中直接改 `index.html` 业务逻辑（代理可先靠「设置里改 Endpoint」零改前端）  
- 不上架商店材料、不做法务意见全文（仅列白名单操作）

### 0.3 权利说明（你是著作权人时）

根目录 [`LICENSE`](../LICENSE) 写明 Copyright **Hajimides**。  
若操作者为 **Hajimides 本人**，可对自己的代码做打包、修改、自用分发等决策；**不得**把贡献者子目录（独立 LICENSE）未经授权一并打进对外产物。

对**其他终端用户**，根 LICENSE 仍限制修改与再分发——若将来公开 APK，需自行决定是否放宽 LICENSE 或仅限个人侧载。

---

## 1. 著作权文件白名单 / 黑名单

### 1.1 可纳入 APK 构建的文件（Hajimides / 根 LICENSE）

| 路径 | 是否打入 `www/` | 说明 |
|------|-----------------|------|
| `index.html` | **必须** | 主应用 |
| `LICENSE` | **建议** | 保留版权声明（可读副本即可） |
| `README.md` | 可选 | 一般不进 WebView |
| `CONTRIBUTING.md` / `CONTRIBUTING.zh-CN.md` | 否 | 开发文档 |
| `worker.js` | **可选参考** | 云端 TTS 代理逻辑可移植到 App 内代理；**不必**原样打进 www |
| `functions/api/card.js` | 否 | Pages 边缘函数，APK 不需要 |
| `wrangler.toml` | 否 | 云部署配置 |
| `cards/Hajimides/**` | **可选** | 自有角色卡资源；若要做「应用内预置卡」再拷贝 |
| `docs/**` | 否 | 不进运行时 |

### 1.2 明确排除（多重许可 / 非本人）

| 路径 | 原因 |
|------|------|
| `cards/Contributors/**` | 子目录自有 LICENSE（如 `B_ZhanWanShiLengAo/LICENSE`） |
| 任何未来带独立 `LICENSE` 的贡献者目录 | 子许可优先，不得默认并入 |

### 1.3 建议的隔离构建策略（强烈推荐）

**不要在仓库根目录直接 `npm init` 污染主项目。**  
在仓库旁或仓库内建独立壳工程，用脚本**按白名单复制**文件：

```text
OpenTavern/                          ← 现有主仓库（尽量少动）
  index.html
  LICENSE
  cards/Hajimides/...
  docs/...
mobile/                              ← Capacitor 壳（新建，可 git 子目录或独立仓）
  package.json
  capacitor.config.ts
  scripts/sync-www.mjs               ← 白名单复制
  www/                               ← 生成物（gitignore）
    index.html
    LICENSE.txt
    cards/...                        ← 仅 Hajimides，可选
  android/
  proxy/                             ← 本地反向代理设计/插件源码
```

---

## 2. 环境准备清单

在 Windows 上逐项打勾：

| # | 项 | 建议版本 | 检查命令 |
|---|----|----------|----------|
| 1 | Node.js LTS | 20.x 或 22.x | `node -v` / `npm -v` |
| 2 | Android Studio | 最近稳定版 | 安装 SDK Platform 34+、Build-Tools |
| 3 | Android SDK | API 34（或你目标 min 以上） | SDK Manager |
| 4 | JDK | **17** | `java -version` |
| 5 | 环境变量 | `ANDROID_HOME` / `ANDROID_SDK_ROOT` | 指向 SDK 根目录 |
| 6 | 真机 | 开启开发者选项 + USB 调试 | 或模拟器（局域网测真机更准） |
| 7 | 可选 | `adb` 在 PATH | `adb devices` |

**minSdk 建议**：`23` 或 `24` 以上（Capacitor 6 默认通常 ≥ 23）。  
**targetSdk**：跟 Android Studio 新建工程默认（如 34/35）。

---

## 3. 架构总览（互联网 + 局域网 + 本地代理）

```text
┌─────────────────────────────────────────────────────────┐
│  Android App (Capacitor)                                │
│                                                         │
│  WebView  Origin: https://localhost                     │
│     │                                                   │
│     │  fetch('http://127.0.0.1:8787/proxy/...')         │
│     │  或 fetch('https://localhost/proxy/...') *        │
│     ▼                                                   │
│  本地反向代理  127.0.0.1:8787                            │
│     │  - 剥离/重写 CORS（对 WebView 回写 ACAO）           │
│     │  - 转发 Authorization 等头                        │
│     │  - 支持流式 body（chat completions SSE）          │
│     ├──────────────► 公网 API (DeepSeek / OpenAI / TTS) │
│     └──────────────► 局域网 (Ollama / LM Studio / Comfy)│
│                                                         │
│  权限: INTERNET                                         │
│  网络安全: cleartext 允许 localhost + RFC1918 私网      │
└─────────────────────────────────────────────────────────┘

* 进阶：代理挂到与 WebView 同源路径，可减少混合内容问题。
```

### 3.1 为什么还要「反向代理」而不只开 CapacitorHttp？

| 手段 | 作用 | 局限 |
|------|------|------|
| `CapacitorHttp.enabled = true` | 原生发请求，**绕过 CORS** | 流式/SSE、自定义证书、统一 TTS 路径要额外适配；与现有 `fetch` 行为可能不一致 |
| **本地反向代理** | WebView 仍用标准 `fetch`；上游 CORS 无关；可复用 `worker.js` 思路 | 需原生侧监听端口 + 网络安全配置 |

本清单以 **本地反向代理为主路径**；CapacitorHttp 仅作附录备选。

### 3.2 首版零改 `index.html` 的用法

代理起来后，在 App 设置里把 Endpoint 填成代理地址即可，例如：

| 用途 | 设置里填写示例 |
|------|----------------|
| 聊天 API | `http://127.0.0.1:8787/proxy/https/api.deepseek.com` |
| 或固定上游 | `http://127.0.0.1:8787/upstream/deepseek`（若代理写死预设） |
| 局域网 Ollama | `http://127.0.0.1:8787/proxy/http/192.168.1.8:11434` |
| TTS | `http://127.0.0.1:8787/v1/audio/speech`（对齐现有 `worker.js` 路由） |
| ComfyUI | `http://127.0.0.1:8787/proxy/http/192.168.1.8:8188` |

后续若要「一键开关走代理」，再改 `index.html`（属二期，本清单不强制）。

---

## 4. 脚手架步骤（按顺序执行）

### 步骤 A — 创建壳工程目录

在仓库根的**上一级**或根下 `mobile/`（二选一；下文以仓库内 `mobile/` 为例）：

```powershell
cd C:\Users\tszch\Documents\GitHub\OpenTavern
mkdir mobile
cd mobile
npm init -y
```

安装 Capacitor：

```powershell
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "OpenTavern" "com.hajimides.opentavern" --web-dir www
```

| 字段 | 建议值 | 备注 |
|------|--------|------|
| App name | `OpenTavern` | 桌面显示名可再改 |
| App ID | `com.hajimides.opentavern` | 反写域名，发布后慎改 |
| web-dir | `www` | 白名单同步目标 |

### 步骤 B — 白名单同步脚本

创建 `mobile/scripts/sync-www.mjs`（逻辑如下，实施时原样可用）：

```js
// 只复制 Hajimides / 根 LICENSE 覆盖的运行时资产
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..', '..'); // OpenTavern/
const www = join(__dirname, '..', 'www');

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });

// 必须
cpSync(join(repoRoot, 'index.html'), join(www, 'index.html'));

// 版权声明（给包内可读副本）
if (existsSync(join(repoRoot, 'LICENSE'))) {
  cpSync(join(repoRoot, 'LICENSE'), join(www, 'LICENSE.txt'));
}

// 可选：仅 Hajimides 角色卡（体积大就关掉）
const includeCards = process.env.INCLUDE_HAJIMIDES_CARDS === '1';
if (includeCards) {
  const src = join(repoRoot, 'cards', 'Hajimides');
  if (existsSync(src)) {
    cpSync(src, join(www, 'cards', 'Hajimides'), { recursive: true });
  }
}

// 明确不复制：cards/Contributors、functions、worker.js、wrangler 等
writeFileSync(
  join(www, 'BUILD_NOTICE.txt'),
  [
    'OpenTavern Android web assets',
    'Copyright (c) Hajimides — see LICENSE.txt',
    'Excluded: cards/Contributors/** (third-party subdirectory licenses)',
    'WebLLM is not a supported runtime path in this build.',
    '',
  ].join('\n'),
  'utf8',
);

console.log('[sync-www] done →', www);
```

`package.json` scripts：

```json
{
  "scripts": {
    "sync:www": "node scripts/sync-www.mjs",
    "sync:www:cards": "cross-env INCLUDE_HAJIMIDES_CARDS=1 node scripts/sync-www.mjs",
    "cap:sync": "npm run sync:www && npx cap sync android",
    "open:android": "npx cap open android"
  }
}
```

首次同步：

```powershell
npm run sync:www
```

**验收**：`mobile/www/` 内应有 `index.html`，**没有** `cards/Contributors`。

### 步骤 C — `capacitor.config`（网络相关）

创建 / 编辑 `mobile/capacitor.config.ts`（或 `.json`）：

```ts
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.hajimides.opentavern',
  appName: 'OpenTavern',
  webDir: 'www',
  server: {
    // 允许 WebView 使用 http（本地代理、局域网）
    // 生产若全面 https 化代理，可再收紧
    cleartext: true,
    androidScheme: 'https', // WebView 源为 https://localhost
  },
  android: {
    allowMixedContent: true, // https 页请求 http://127.0.0.1 代理时需要
  },
  // 本清单主路径不用 CapacitorHttp；保留注释备查
  // plugins: { CapacitorHttp: { enabled: false } },
};

export default config;
```

要点：

- `androidScheme: 'https'` → Origin 稳定为 `https://localhost`（利于 OPFS / storage）  
- `cleartext: true` + `allowMixedContent: true` → 才能访问 `http://127.0.0.1:8787` 与局域网 HTTP  

### 步骤 D — 添加 Android 平台

```powershell
npx cap add android
npm run cap:sync
npx cap open android
```

### 步骤 E — Android 权限与网络安全（互联网 + 局域网）

#### E1. `AndroidManifest.xml`

路径：`mobile/android/app/src/main/AndroidManifest.xml`

在 `<manifest>` 中确认 / 添加：

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
```

在 `<application>` 上确认：

```xml
android:usesCleartextTraffic="true"
android:networkSecurityConfig="@xml/network_security_config"
```

> Android 10+ 访问部分局域网场景可能还涉及本地网络权限策略；真机若遇「能上网不能访问 192.168」再补厂商/系统设置与文档。  
> 当前以 `INTERNET` + cleartext 配置为基线。

#### E2. `res/xml/network_security_config.xml`（新建）

路径：`mobile/android/app/src/main/res/xml/network_security_config.xml`

```xml
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <!-- 本地反向代理 -->
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="true">localhost</domain>
        <domain includeSubdomains="true">127.0.0.1</domain>
        <domain includeSubdomains="true">10.0.2.2</domain>
    </domain-config>

    <!-- 局域网 RFC1918：按需放行 HTTP 明文 -->
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>

    <!--
      说明：Android 的 network-security-config 不能优雅地写「所有 192.168/16」。
      实用做法二选一：
      (1) 开发/自用：base-config cleartextTrafficPermitted="true"（最省事，安全性较低）
      (2) 稍严：对你常用的 NAS/PC 主机名或 IP 逐个 domain-config
    -->
</network-security-config>
```

**自用推荐的务实配置**（局域网设备 IP 常变时）：

```xml
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
</network-security-config>
```

自用 APK 可接受；若将来收紧，再改为「仅 localhost + 白名单 IP」。

#### E3. ProGuard / 备份

首版 debug 包可忽略；release 时注意不要 strip 掉代理用到的 OkHttp 等。

---

## 5. App 内本地反向代理 — 设计与落地步骤

### 5.1 代理需求规格

| 需求 | 规格 |
|------|------|
| 监听 | `127.0.0.1:8787`（仅本机，不对外网卡暴露） |
| 协议 | HTTP/1.1；优先支持 **chunked / SSE 流式** |
| CORS 响应 | 对 WebView 请求统一加 `Access-Control-Allow-Origin: *`（或 `https://localhost`） |
| OPTIONS | 直接 204 + 允许的 Methods/Headers |
| 转发头 | `Authorization`、`Content-Type`、`model`、自定义 `X-*`；剔除 `Host` 后按上游重写 |
| 超时 | 连接 30s；读超时对聊天流式要长（如 300s+）或禁用读超时 |
| 安全 | 仅 bind localhost；可选要求请求带 `X-OT-Proxy-Token`（App 启动时注入） |

### 5.2 路由设计（对齐现有 Worker + 通用代理）

参考仓库已有 [`worker.js`](../worker.js)（TTS），在 App 代理中实现：

| 方法 | 路径 | 行为 |
|------|------|------|
| `OPTIONS` | `/*` | CORS 预检 |
| `POST` | `/v1/audio/speech` | 转发 OpenAI 兼容 TTS（同 worker） |
| `POST` | `/v1/tts` | 转发 Fish Audio（同 worker） |
| `ALL` | `/proxy/{scheme}/{host}[/{path...}]` | 通用反向代理 |
| `GET` | `/health` | 返回 `{ ok: true, version }` |

**通用代理示例：**

```http
POST http://127.0.0.1:8787/proxy/https/api.deepseek.com/v1/chat/completions
Authorization: Bearer sk-...
Content-Type: application/json

{ ... }
```

代理实际请求：

```http
POST https://api.deepseek.com/v1/chat/completions
```

**局域网示例：**

```http
POST http://127.0.0.1:8787/proxy/http/192.168.1.8:11434/v1/chat/completions
```

### 5.3 实现选型（按工作量）

| 方案 | 工作量 | 流式 | 推荐度 |
|------|--------|------|--------|
| **A. 自研 Capacitor 插件 + OkHttp** | 中 | 易做好 | ★★★★★ 主推 |
| B. 嵌入 NanoHTTPD / 小型 JVM HTTP Server | 中 | 需自己写转发 | ★★★★ |
| C. 仅 CapacitorHttp 补丁 fetch | 低 | SSE 易踩坑 | ★★☆ 附录 |
| D. 把 Node 代理打进 App | 高 | 重 | ★☆ 不推荐 |

### 5.4 方案 A 落地步骤（主推）

#### A1. 插件目录结构

```text
mobile/proxy-plugin/
  package.json
  src/index.ts                 # Web 定义
  android/src/main/java/.../LocalProxyPlugin.java
  android/src/main/java/.../ProxyServer.java
```

或直接把 Kotlin/Java 放进 `android/app` 作为内部模块（首版更快）。

#### A2. 插件 API（JS 侧）

```ts
// 概念接口，实施时按 Capacitor Plugin 规范写
interface LocalProxyPlugin {
  start(options: { port?: number; token?: string }): Promise<{ port: number }>;
  stop(): Promise<void>;
  status(): Promise<{ running: boolean; port: number }>;
}
```

#### A3. 生命周期

1. `MainActivity.onCreate` 或 Capacitor `appStateChange`：**启动代理**  
2. 可选：把 `http://127.0.0.1:8787` 注入 `localStorage` 或 `window.__OT_PROXY_BASE__`（需极少 JS；二期）  
3. App 退出：`onDestroy` **停止代理**，释放端口  

#### A4. OkHttp 转发伪代码要点

```text
onRequest(clientReq):
  if method == OPTIONS: return cors204()
  if path starts with /proxy/:
     parse scheme, host, restPath
     reject host if not allowed? (首版可放行；加固时可禁 file/metadata IP)
     build upstream URL
     copy headers (skip host, content-length 交由 OkHttp)
     if body: stream pipe
     execute with OkHttp
     return response with CORS headers + upstream status/body (stream)
  if path in [/v1/audio/speech, /v1/tts]:
     复用 worker.js 逻辑
  else: 404
```

#### A5. 流式聊天（关键）

- 上游 `text/event-stream` 或 chunked JSON：必须 **边收边写** 给 WebView，不可整包缓冲  
- OkHttp `Response.body.source()` 循环 read → 写入本地 server 的 response output stream  
- 禁用过短的 read timeout  

#### A6. 与 WebView 混合内容

因 `androidScheme: 'https'`，页面是 `https://localhost`，请求 `http://127.0.0.1:8787` 属于混合内容：

- 已设 `allowMixedContent: true` → 一般可放行  
- 若仍被拦：改为代理也走 Capacitor 内部路由，或用 `http://localhost` scheme（会改变 Origin，存储分区变，需重测 OPFS）

### 5.5 首版「无插件」过渡（可选）

若你想先验证「壳 + 网络」再写代理：

1. 先完成步骤 A–E，用 **已支持 CORS 的 DeepSeek HTTPS** 直连验证聊天  
2. 局域网 HTTP 在 cleartext 打开后尝试直连 `http://192.168.x.x`（部分服务仍 CORS 失败 → 证明需要代理）  
3. 再进入 5.4 实现代理  

---

## 6. WebLLM：明确不依赖

| 项 | 做法 |
|----|------|
| 打包 | 仍可复制完整 `index.html`（内含 WebLLM 入口代码） |
| 验收 | **不测**本地模型下载与生成 |
| 产品 | 设置中默认保持「远程 API」；文档写明 Android 壳不支持 / 不保证 WebLLM |
| 体积 | 不要把任何 WebLLM 模型打进 APK |
| CDN | 即使用户误点本地后端，失败亦可接受；二期可在壳内注入 flag 隐藏该选项 |

---

## 7. 构建、安装、调试清单

### 7.1 日常迭代命令

```powershell
cd mobile
npm run sync:www
npx cap sync android
npx cap open android
# 在 Android Studio: Run ▶ 选真机
```

或命令行（需已配置 debug 签名）：

```powershell
cd android
.\gradlew.bat installDebug
```

### 7.2 验收用例表

| # | 用例 | 期望 |
|---|------|------|
| 1 | 冷启动 App | 主界面渲染（Tailwind CDN 需外网，见 7.3） |
| 2 | 设置 DeepSeek HTTPS，直连聊天 | 流式回复正常 |
| 3 | `GET http://127.0.0.1:8787/health`（可用 adb/网页临时测） | 代理存活 |
| 4 | Endpoint 改为经代理的 DeepSeek | 聊天成功；无 CORS 报错 |
| 5 | 经代理访问局域网 Ollama/LM Studio | 能连通；CORS 由代理消除 |
| 6 | TTS 走 `/v1/audio/speech` 代理 | 返回音频；无需 Cloudflare Worker |
| 7 | 杀进程再开 | OPFS/localStorage 数据仍在（同 App 数据分区） |
| 8 | 导出会话 JSON | 成功（备份路径） |
| 9 | 不打开 WebLLM | 远程模式完整可用 |
| 10 | `www` 中无 `cards/Contributors` | 许可隔离正确 |

### 7.3 Tailwind / 外网 CDN 注意

当前 `index.html` 依赖 CDN（如 Tailwind）。App 无网时首屏样式可能挂：

| 阶段 | 策略 |
|------|------|
| 脚手架首版 | 允许依赖互联网加载 CDN（符合「允许访问互联网」） |
| 二期 | 把 CSS 下载为本地文件打进 `www/`，真正离线 UI |

### 7.4 日志

```powershell
adb logcat | findstr /i "chromium Capacitor LocalProxy OkHttp"
```

WebView 控制台：Chrome 桌面打开 `chrome://inspect` → 选 WebView。

---

## 8. 目录终态对照

```text
mobile/
  package.json
  capacitor.config.ts
  scripts/sync-www.mjs
  www/                          # 生成物，gitignore
    index.html                  # from repo root（Hajimides）
    LICENSE.txt
    BUILD_NOTICE.txt
    cards/Hajimides/            # 仅当 INCLUDE_HAJIMIDES_CARDS=1
  android/
    app/src/main/
      AndroidManifest.xml       # INTERNET + cleartext + networkSecurityConfig
      res/xml/network_security_config.xml
      java/.../LocalProxy*.kt   # 或插件
  proxy-plugin/                 # 可选独立插件包
```

**主仓库保持干净**：业务代码仍在根 `index.html`；壳工程只同步白名单。

---

## 9. `.gitignore` 建议（`mobile/`）

```gitignore
node_modules/
www/
android/app/build/
android/.gradle/
android/local.properties
*.apk
*.aab
*.jks
*.keystore
```

---

## 10. 分阶段里程碑（建议排期）

| 阶段 | 交付 | 估计（个人） |
|------|------|----------------|
| **M0** | `mobile` 工程 + 白名单 sync + 能装上真机看到 UI | 0.5 day |
| **M1** | 权限 + cleartext + 公网 API 直连聊天成功 | 0.5 day |
| **M2** | 本地反向代理 `/health` + `/proxy/...` + 流式聊天 | 1–2 days |
| **M3** | TTS 路由对齐 `worker.js` + 局域网 Ollama/Comfy 实测 | 0.5–1 day |
| **M4** | 图标/启动屏、release 签名、导出备份说明 | 0.5 day |
| **M5**（可选） | 隐藏 WebLLM、本地化 Tailwind、代理 Token、卡片预置 | 按需 |

---

## 11. 安全加固（自用之后再做）

1. 代理 **只 bind `127.0.0.1`**，不要 `0.0.0.0`  
2. 可选：拒绝代理到链路本地地址（SSRF：`169.254.169.254` 等）  
3. App 与代理共享随机 token，请求头校验  
4. release 关闭 WebView 调试  
5. API Key 仍在 Web 存储：保持现有「仅可信设备」提示  

---

## 12. 与「多重许可」相关的发布检查单

对外给出 APK 或源码包前：

- [ ] `www/` 或 APK 内 **无** `cards/Contributors/**`  
- [ ] 含 `LICENSE.txt`（根 LICENSE / Hajimides）  
- [ ] `BUILD_NOTICE.txt` 写明排除贡献者目录  
- [ ] 未嵌入第三方角色卡图片/JSON（除非你自有或另获授权）  
- [ ] README/应用内说明：WebLLM 非支持路径  
- [ ] 若公开分发：确认你作为著作权人已接受「APK 再分发」的产品与许可表述  

---

## 13. 附录

### 13.1 CapacitorHttp 备选（不替代本清单主路径）

```ts
// capacitor.config.ts 片段
plugins: {
  CapacitorHttp: {
    enabled: true, // 拦截 fetch，走原生，绕过 CORS
  },
},
```

- 优点：实现快  
- 缺点：流式、进度、与「统一 TTS 代理路由」不一致；仍难集中审计上游  

### 13.2 代理 URL 约定速查

```text
# 通用
http://127.0.0.1:8787/proxy/<scheme>/<host>:<port>/<path>

# 例
http://127.0.0.1:8787/proxy/https/api.deepseek.com/v1
http://127.0.0.1:8787/proxy/http/192.168.1.8:11434/v1
http://127.0.0.1:8787/proxy/http/192.168.1.8:8188

# TTS（对齐 worker.js）
http://127.0.0.1:8787/v1/audio/speech
http://127.0.0.1:8787/v1/tts
```

设置页「API Endpoint」填到 **上游路径前缀** 时，注意 OpenTavern 是否会自动拼接 `/chat/completions`——以 App 内实际逻辑为准，保持与网页版相同填写习惯，仅把 host 换成代理前缀。

### 13.3 相关文件索引

| 文件 | 用途 |
|------|------|
| [`index.html`](../index.html) | 主程序（Hajimides） |
| [`LICENSE`](../LICENSE) | 根许可 |
| [`worker.js`](../worker.js) | TTS 代理参考实现 |
| [`cards/Hajimides/`](../cards/Hajimides/) | 自有卡（可选打包） |
| [`cards/Contributors/`](../cards/Contributors/) | **禁止**默认打包 |
| [`docs/web-to-apk-report.md`](./web-to-apk-report.md) | 背景讨论 |

---

## 14. 你下一步可直接执行的最小命令块

```powershell
cd C:\Users\tszch\Documents\GitHub\OpenTavern
mkdir mobile
cd mobile
npm init -y
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "OpenTavern" "com.hajimides.opentavern" --web-dir www
# 然后写入 scripts/sync-www.mjs 与 capacitor.config.ts
npm run sync:www
npx cap add android
npx cap sync android
npx cap open android
```

完成 M0–M1 后，再按 **§5** 加本地反向代理。

---

*本清单是脚手架与工程约定，不自动创建 `mobile/` 目录或修改 `index.html`。需要的话可在下一步按本清单实际生成 `mobile` 工程骨架与代理插件空壳。*
