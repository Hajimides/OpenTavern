# 提示词查看器「请求诊断」在移动端被压塌 —— 排查报告与修改计划

- 状态：**已完成方案实施**（实现与自动化验证记录见 §12；Android 手动验证结果已补充）
- 分支：`agent/deepseek-flash-2`（已基于 `main` @ `b9661ad` 更新，包含 PR #7）
- 影响版本：`main` 当前代码；web 与 Android(App) 共用同一份 `index.html`
- 演示视频：`c499fbb3396ef7b095d722f96672307b.mp4`（18.40s，576x1280，24.78fps）

---

## 0. 结论速览

| 项目 | 结论 |
|---|---|
| 现象 | 提示词查看器里展开「请求诊断」后，诊断详情只露出被裁切的 1～3 行，其余高度全被提示词正文占据，用户感知为"无法正常折叠 / 被查看器遮挡" |
| 根因 | 弹窗面板高度被上限钳制后产生负剩余空间，而 `#promptViewerContent`（flex-basis: 0%）几乎不参与收缩，`#promptViewerDiagnostics`（`flex-shrink: 1` + `min-height: 0`）成为**唯一可收缩项**，独自吸收全部赤字 → 从 180px 上限被压到 54 / 27 / 12px |
| 性质 | 纯 CSS 布局缺陷；JS 折叠逻辑本身正确 |
| 推荐修复 | 方案 A（1 行 CSS，`flex: 0 0 auto`）+ 方案 B 小屏护栏；实测 54px → 180px |
| 桌面是否受影响 | 是，但轻（1280x800 实测 47px）；移动端视口越矮越严重 |
| 是否与"查询中"绑定 | 不是必要条件。长提示词（44 条消息 / 50155 token）就足以触发；输入法开启导致视口变矮会把塌陷量进一步放大 |

---

## 1. 现象（基于演示视频逐帧）

界面结构（自上而下）：标题「提示词查看器 / 复制 / ×」→ 模式行（下一次请求预览 / 上次实际发送）→ 阶段行（主生成 / 第二阶段）→「请求诊断」折叠条 → 提示词正文。

关键观测：

1. 折叠条内容为「请求诊断　44 条消息 · 约 50155 token」，右侧箭头处于**展开**态。
2. 折叠条**正下方**确实渲染了诊断详情文本，但被裁切，只露出约一行：
   - t≈1.5s：`……此处为下一次请求预览；上次实际发送的载荷请查看"上次实际发送"。`
   - t≈13.5s：`世界书激活：constant 5，keys 11，recursion 4`
3. 该行以下立即是提示词正文（`pre`），正文占满剩余高度（视频中显示到屏幕底部）。
4. 因此展开态与折叠态在视觉上几乎没有差别 → 用户描述为"无法正常折叠"。
5. 视频中手指点击指示器多次出现在折叠条附近，说明用户尝试过反复切换。

> 逐帧产物（本地草稿，位于 gitignored 的 `tmp/`，未入库）：`tmp/video-evidence/zoomtog.png`（3 帧 3 倍放大：折叠条 + 其下一行）、`tmp/video-evidence/z_01.png`（6 帧折叠条带）。原始帧可用附录 B 的命令从视频重新抽取。

---

## 2. 影响范围

- **同一份代码**：根目录 `index.html`；`mobile/capacitor.config.json` 的 `webDir: "www"` 表示 Android App 打包的就是这份前端资源 → 修一处即可同时覆盖 web 与 App。
- **触发条件**：提示词正文足够长，使弹窗面板触到高度上限。长对话、摘要、世界书较多的场景必然触顶。
- **严重度**：与视口高度成反比（见 §4 实测表），矮视口/输入法弹出时诊断区几乎完全不可读。

---

## 3. 复现方法（本次实际采用，可重复）

仓库未安装 `node_modules`，Playwright 不可直接用；本机有 Edge，但沙箱禁止 Chromium 的 mojo 命名管道，故采用**同源 iframe + 无头 Edge** 的页面内测量法：

1. `tmp/probe.html`：外层页用 `<iframe src="../index.html">`（宽度/高度可参数化）载入真实 `index.html`；iframe `load` 后取 `contentDocument`，构造展开态并读取 `getBoundingClientRect()` 与 `getComputedStyle()`。
2. 展开态构造与产品代码 `setPromptViewerDiagnosticsExpanded(true)` 完全等价：
   移除 `#promptViewerDiagnostics` 的 `hidden` 类、`aria-expanded="true"`、箭头改 `▴`。
3. 正文与诊断文本按长/短两种规模注入（300 行 / 5 行）。
4. 运行：`msedge --headless=new --allow-file-access-from-files --virtual-time-budget=9000 --dump-dom --window-size=W,H <probe url>`，从 dump 的 `<pre id="measure">` 里取 JSON。

> 说明：该法只验证 **CSS 布局**，不依赖应用完整启动；应用侧折叠交互由仓库既有 Playwright 测试 `tests/prompt-phase2-acceptance-browser.test.mjs:336` 的真实点击覆盖（该测试通过，说明处理器本身正常）。

---

## 4. 实测数据（核心证据）

视口 390x844（iPhone/Android 常见 CSS 像素），长正文（300 行消息）：

| 元素 | 修复前 | 修复后（诊断区 `flex-shrink: 0`） |
|---|---|---|
| 面板 `.glass.rounded-3xl` | 820（= `calc(100dvh - 1.5rem)`） | 820 |
| `#promptViewerDiagnostics` | **54**（scrollHeight 1205） | **180**（= 上限） |
| `#promptViewerContent` | 554（scrollHeight 11732） | 428 |

多视口矩阵（长正文；第二列为修复前诊断区可见高度）：

| 视口 | 面板上限 | 修复前 diag | 修复后 diag | diag 上限 | 修复前/后 content |
|---|---|---|---|---|---|
| 390x844 | 820 | **54** | 180 | 180 | 554 / 428 |
| 390x560（输入法） | 536 | **27** | 140 | 140 = 25dvh | 296 / 184 |
| 390x400（极矮） | 376 | **12** | 100 | 100 = 25dvh | 151 / 64 |
| 1280x800（桌面） | 720 | **47** | 180 | 180 | 437 / 304 |
| 390x844 + **短正文**（5 行） | 622（未触顶） | **180**（正常） | 180 | 180 | 229 / 229 |

补充实测（390x844、面板 820 时的子元素明细）：

```
固定 chrome = 171px   标题行 32 + mb 16 | 模式行 30 + mb 8 | 阶段行 30 + mb 12 | 折叠条 35 + mb 8   （均 flex-shrink: 0）
diag     = 54px   flex-shrink: 1  flex-basis: auto  min-height: 0  max-height: 180px  overflow-y: auto
content  = 554px  flex-grow: 1  flex-shrink: 1  flex-basis: 0%  min-height: 0
panel    = 820px  max-height: calc(100dvh - 1.5rem)（≤1024px 媒体查询 !important）  overflow: visible
```

**关键对照**：正文短（面板未触顶）时诊断区是满额 180px——即"塌陷"只在面板触到高度上限时发生，而不是恒定发生。

---

## 5. 根因

### 5.1 相关 DOM 与样式（`index.html`）

| 位置 | 内容 |
|---|---|
| `index.html:4024` | `#promptViewerModal`：`fixed inset-0 z-[100] flex items-center justify-center` |
| `index.html:4026` | 面板：`glass rounded-3xl w-[92%] max-w-2xl p-7 max-h-[90vh] flex flex-col` |
| `index.html:4042-4046` | `#promptViewerDiagnosticsToggle`：`... flex-shrink-0`（固定高度，不可收缩） |
| `index.html:4047` | `#promptViewerDiagnostics`：`hidden mb-2 text-[11px] whitespace-pre-wrap` |
| `index.html:4048` | `#promptViewerContent`：`flex-1 overflow-y-auto ...`（= `flex: 1 1 0%`） |
| `index.html:93-101` | `#promptViewerDiagnostics { max-height: min(25dvh, 180px); min-height: 0; overflow-y: auto; ... }` |
| `index.html:102` | `#promptViewerContent { min-height: 0; }` |
| `index.html:168-170` | `@media (max-width:1024px)` 内：`.modal-overlay .glass.rounded-3xl { max-height: calc(100dvh - 1.5rem) !important; }` |
| `index.html:1204-1207` | `@media (max-width:767px)` 内：`.modal-overlay .glass.rounded-3xl { ... max-height: 92vh; }`（无 `!important`，被上行覆盖） |

### 5.2 塌陷机制

1. 面板是 `flex flex-col` 且高度被上限钳制：桌面 `90vh`；≤1024px 被 `!important` 改成 `calc(100dvh - 1.5rem)`（844 视口实测 820px）。
2. 正文区 `#promptViewerContent` 的 `flex-basis` 是 `0%`。在 flex 收缩计算中，缩放后的收缩因子 = `flex-shrink × flex-basis` = `1 × 0 = 0`，**它几乎不承担收缩**；同时 `flex-grow: 1` 会让它吃掉全部富余空间。
3. 折叠条及上方各行都是 `flex-shrink-0`，不参与收缩。
4. 于是当内容总量超过面板上限、产生负剩余空间时，**唯一能收缩的项就是 `#promptViewerDiagnostics`**；它又被显式赋予 `min-height: 0`（`index.html:96`），不存在自动最小尺寸保护 → 可以被压到任意小。
5. 实测赤字分配结果：180 → 54（844）/ 27（560）/ 12（400），且 `overflow-y: auto` 让它把内容裁成 1～3 行显示，视觉上就是"被提示词查看器遮挡"。
6. 上限本身也随视口缩小（`min(25dvh, 180px)`），所以矮视口塌得更狠。

### 5.3 为什么用户觉得"查询过程中"更容易出现

1. **长提示词必然触顶**：视频场景是 44 条消息 / 约 50155 token；只要正文足够长，面板就会触顶，与是否正在生成无关。
2. **输入法让视口变矮**：查询期间输入框常保持聚焦。Android WebView（Capacitor 默认 adjustResize）会缩小 layout viewport，`100dvh` 随之变小 → 面板上限变小 → 赤字增大。实测 560 高度时诊断区只剩 27px、400 高度时只剩 12px，与视频中"只露一行"的表现一致。
3. **弹窗高度与 `--app-height` 不同源（次要疑点）**：应用用 `visualViewport` 维护 `--app-height`（`index.html:8745-8791`），只作用于 `body` / `#main-layout`（`index.html:124-131`）；而弹窗是 `fixed inset-0` + `dvh`，不跟随 `--app-height`。两者在输入法弹出时可能不一致，造成"有时好有时坏"的体感。**此项需真机复测确认**（web 浏览器 vs App 分别验证）。

---

## 6. 已排除的可能（避免走错方向）

| 假设 | 结论 | 依据 |
|---|---|---|
| JS 折叠逻辑有 bug | 排除 | `setPromptViewerDiagnosticsExpanded`（`index.html:38888-38892`）与切换处理器（`38977-38979`）逐行核对正确；仓库既有测试真实点击通过（`tests/prompt-phase2-acceptance-browser.test.mjs:336`） |
| 生成过程中弹窗被重渲染/重开导致状态复位 | 排除 | 全仓检索 `promptViewerModal` 仅 4 处引用：打开（`38974`）、关闭（`38990-38991`）、Escape（`39207`）、DOM 缓存（`29566`）；无流式期间的重置路径 |
| z-index / 层级遮挡（另一个弹窗盖住诊断区） | 排除 | 诊断区与正文是同一 flex 容器内的兄弟节点；现象是"被压扁"而非"被覆盖"，实测高度可量化 |
| `dvh` 兼容性问题 | 排除 | `@supports not (height:100dvh)` 只兜底 `100vh`（`index.html:180-189`），与本次无关 |
| 诊断文本太长溢出 | 部分相关 | 诊断 scrollHeight 1205px 确实很长，但它有 `overflow-y: auto`；问题在于**可视高度被压到 54px**，而不是内容溢出 |

---

## 7. 修改计划

> 以下记录实施前评估过的方案；实际采用方案 C 并已实施，见 §12。

### 方案 A —— 最小修复（必做，1 行 CSS）

**改动点**：`index.html:93-101` 的 `#promptViewerDiagnostics` 规则块内新增：

```css
#promptViewerDiagnostics {
    flex: 0 0 auto;   /* 不要参与 flex 收缩：本区是唯一可收缩项，面板触顶时会被正文区压塌 */
    max-height: 180px;
    max-height: min(25dvh, 180px);
    min-height: 0;
    overflow-y: auto;
    overflow-wrap: anywhere;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
}
```

**实测效果**：诊断区恢复为上限高度（844 → 180px、560 → 140px、400 → 100px、桌面 → 180px），正文区相应减少 126px 但保持可滚动（844 → 428px）。

**代价/风险**：正文可视高度减少；正文本身 `overflow-y: auto`，可接受。诊断区上限随 `25dvh` 自适应，实测在 320px 高度视口下仍能容纳（固定 chrome 171 + 诊断 80 < 面板 296），不会溢出面板。

### 方案 B —— A + 小屏护栏（推荐一并做）

| 编号 | 改动点 | 建议 | 目的 |
|---|---|---|---|
| B-1 | `index.html` 新增 `#promptViewerModal .glass.rounded-3xl { overflow: hidden; }`（可放 `index.html:102` 附近） | 防御性容器裁剪 | 极矮视口下即使空间不足，也不让子元素画到圆角卡片之外 |
| B-2 | 给 `#promptViewerDiagnostics` 增加可见容器样式（浅背景 + 1px 边框 + 圆角，与其它区块一致） | `background: rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.08); border-radius:12px; padding:8px 10px;` | 让"已展开"有明确视觉边界，避免只看到一段灰字 |
| B-3 | `@media (max-height: 520px)` 内把诊断区上限收紧为 `min(20dvh, 180px)` | 极矮/横屏护栏 | 保证正文区至少留出可滚动高度 |
| B-4（可选） | 输入法开启时（`html.keyboard-open`）让弹窗高度也用 `--app-height`，例如 `html.keyboard-open #promptViewerModal .glass.rounded-3xl { max-height: calc(var(--app-height) - 1.5rem); }` | 统一弹窗与 App 视口口径 | 消除 §5.3-3 的不一致；**需真机验证后再决定** |

### 方案 C —— 移动端体验重构（可选，后续独立议题）

窄屏（`<640px`）不再让"诊断详情"和"提示词正文"同屏争抢高度，改为互斥视图：

- 顶部已有两组切换按钮，可再加一组「正文 / 请求诊断」分段控件；或
- 把请求诊断做成底部 sheet（`items-end`，参考 `#conversationCharactersModal` 等已有模式，`index.html:4895`）。

收益：诊断区在小屏获得接近全屏高度，彻底消除争抢。代价：改动面较大（结构 + 状态 + 测试），建议作为后续迭代。

### 附带小问题（建议顺手修，非本问题根因）

1. `index.html:4043` 的「请求诊断」是**硬编码中文**，相邻的标题/按钮都走 `data-i18n`（如 `index.html:4028`）→ 英文等界面下会显示中文。建议新增 i18n 键（如 `prompt_viewer_diagnostics`），并补齐 `index.html:6632` 附近各语言表。
2. `formatPromptDiagnostics` 生成的诊断正文同样是硬编码中文（`index.html:38857-38886`），同上。

### 推荐组合

**A + B-1 + B-2（+ B-3）**，C 与 i18n 作为后续独立事项。

---

## 8. 验收标准（可自动断言）

在 390x844 / 390x560 / 844x390（横屏）/ 1280x800 四个视口下：

1. `#promptViewerDiagnostics` 可见高度 ≥ 0.75 × 其 `max-height`（修复前为 0.30 / 0.19 / 0.09）；或等价地 ≥ 100px（矮视口按 `25dvh` 折算）。
2. `diag.bottom ≤ content.top + 1`（两者不重叠、不被压扁）。
3. `panel.scrollHeight ≤ panel.clientHeight + 1`（面板无内容溢出圆角卡片）。
4. `#promptViewerContent` 高度 ≥ 48px 且保持可滚动（`scrollHeight > clientHeight` 时）。
5. 再次点击折叠条：`aria-expanded="false"`、诊断区不可见（高度 0），且正文高度**变大**（证明折叠真实生效）。

---

## 9. 测试计划

1. **新增** `tests/prompt-viewer-diagnostics-layout-browser.test.mjs`：照 `tests/app-dialog-overflow-browser.test.mjs` 的模式（本地静态 server + `playwright` + `localStorage` 预热跳过引导），走真实路径：`#viewPromptBtn` 打开查看器 → 长对话下点 `#promptViewerDiagnosticsToggle` → 按 §8 断言（`boundingBox()` 判定）。
2. **扩展** `tests/prompt-phase2-acceptance-browser.test.mjs:328-342` 的 `readPreview`：保留现有 innerText 断言，追加几何断言（该函数已被多处复用，几何断言覆盖成本低）。
3. **真机手验清单**：Web（iOS Safari / Android Chrome）与 APK 各一遍，覆盖：输入法开/关、横竖屏、44 条消息级长对话、`上次实际发送` 模式。
4. **测试环境前置**：当前仓库未安装 `node_modules`（`playwright@1.62.1` 已在 devDependencies），跑 browser 套件前需 `npm ci`。
5. **回归**：`npm run test:core`（含既有 browser 测试），重点确认其它 modal 未受影响（本次改动仅作用于 `#promptViewerDiagnostics` 与 `#promptViewerModal` 两个 ID）。

---

## 10. 风险与回滚

| 风险 | 评估 | 缓解 |
|---|---|---|
| 影响其它弹窗 | 低 | 选择器限定 `#promptViewerDiagnostics` / `#promptViewerModal`，不触碰共用的 `.modal-overlay .glass.rounded-3xl` 高度规则 |
| 正文可视高度变小 | 中（可接受） | 正文可滚动；减少量固定为 126px（844 视口） |
| 极矮视口正文被压到 0 | 低 | 方案 B-3 护栏 + B-1 裁剪 |
| 与 `agent/deepseek-flash` 上未合并的键盘修复冲突 | 低 | 那些提交改的是输入框/`--app-height`，与本弹窗 CSS 不重叠；合流时留意 B-4 |
| 回滚 | 极易 | 删除方案 A 的一行 CSS（及 B 的两条规则）即可 |

---

## 11. 实施前待确认问题

1. 是否要现在就做方案 C（窄屏互斥视图/底部 sheet）？还是先上 A+B 观察用户反馈？
2. B-2 的"诊断区可见容器"是否要改视觉风格（会影响截图对比与设计一致性）？
3. 是否顺手修 `请求诊断` 与诊断正文的 i18n 硬编码？
4. 是否需要真机（APK + iOS）验证通过后才允许合并？
5. B-4（把弹窗高度与 `--app-height` 对齐）是否纳入本次范围？

---

## 12. 实施记录（方案 C）

分支 `agent/deepseek-flash-2` 已基于 `main` @ `b9661ad`（包含 PR #7）更新。相对实施前计划有必要偏差，见下表。

| 项 | 计划写法 | 实际实施 | 原因 |
|---|---|---|---|
| 互斥视图断点 | 窄屏 `<640px` | `(max-width: 639px), (max-height: 520px)` | 横屏手机（如 844x390）宽度 >639px，但实测正是塌陷最严重的区间（12～27px），必须纳入 |
| 宽屏内联模式 | 方案 A 单列为"必做" | 一并实施（`#promptViewerDiagnostics { flex: 0 0 auto; }`） | 互斥视图只覆盖窄/矮屏；1280x800 等视口仍走内联展开，实测仍被压到 65px |
| i18n | 列为"附带小问题"（可选） | 新增 3 个键（`prompt_viewer_diagnostics` / `prompt_viewer_pane_content` / `prompt_viewer_modes_label`，zh-CN + zh-TW + en），并把原先硬编码的折叠条文案接入 i18n | 新控件需要文案；顺带消除同一处概念的中英混排 |
| 诊断正文文案 | — | 仍为硬编码中文（`formatPromptDiagnostics`） | 超出本次范围，保持原样 |

改动文件：

- `index.html`
  - CSS：`#promptViewerDiagnostics { flex: 0 0 auto }`（防塌陷）+ 窄/矮屏互斥视图规则（`.pv-pane-diagnostics` 隐藏正文、诊断区占满面板并独立滚动）
  - 标记：新增分段控件 `#promptViewerModeSwitch`（正文 / 请求诊断，含摘要镜像 `#promptViewerDiagnosticsOverviewNarrow`）
  - JS：`currentPromptViewerPane` 状态 + `applyPromptViewerPane()/setPromptViewerPane()`；`setPromptViewerDiagnosticsExpanded()` 保留为兼容入口；`matchMedia` 跨断点重算；摘要同步写入两个节点
- `tests/prompt-viewer-diagnostics-layout-browser.test.mjs`（新增，§8 断言）
- `tests/prompt-phase2-acceptance-browser.test.mjs`（适配互斥视图：按当前布局选择控件、隐藏元素改用 `textContent`、窄屏滚动断言改为互斥语义）
- `scripts/run-tests.mjs`（把新测试登记进 `browser-core` 清单 —— CI 只跑 `test:core` + `test:browser:core`，不登记就不会被执行）

实施后实测（同一探针脚本）：

| 视口 | 诊断区可见高度 | 说明 |
|---|---|---|
| 390x844（窄屏） | ≈600（占满面板） | 互斥视图，正文隐藏 |
| 844x390（矮屏/横屏） | ≈110（占满面板） | 互斥视图 |
| 1280x800（宽屏） | 180（原为 65） | 内联展开，正文仍保留 ≈300 |

验证结果：

- `npm run test:browser:core`：**8/8 通过**（含新登记的 `prompt-viewer-diagnostics-layout-browser`）
- 三个与查看器直接相关的文件单独运行：`prompt-phase2-browser` / `prompt-phase2-acceptance-browser` / `prompt-viewer-diagnostics-layout-browser` 全部通过
- `npm run test:core`：**50 通过 / 2 失败**；两个失败项为 `phase2-bundled-compat`（`mobile/vendor/lodash.min.js` 实测 73154 字节 vs 期望 73015）与 `phase3-pinned-thirdparty`（`es-module-lexer.js` 20562 vs 20560）——均为第三方 vendor 字节校验，**改动前即失败**，且本次未触碰 `mobile/vendor/`（`git status -- mobile/vendor` 为空）

### PR #7 合并后的组合验证

PR #7 合入 `main`（`b9661ad`）后，将 PR #6 的改动叠加到该基线上，在隔离 worktree 中验证：

- `npm run build:check`：通过。
- `npm run test:core`：52 通过，0 失败。
- `npm run test:browser:core`：8 通过，0 失败。
- `npm run cap:sync --prefix mobile`：通过。
- Android `assembleDebug`：构建成功；包名 `com.hajimides.opentavern`，versionCode 167、versionName 1.1.57、target SDK 35。
- 用户对该组合 debug APK 手动测试：键盘开合的 4 项验收和 #6 分段控件均正常（设备型号和 Android 版本未提供）；iOS 未测试。

## 附录 A：证据索引

| 类型 | 位置 |
|---|---|
| 演示视频 | `c499fbb3396ef7b095d722f96672307b.mp4`（18.40s，576x1280） |
| 展开态裁切帧 | t≈1.5s、t≈13.5s（折叠条下一行被裁切）；放大件见 `tmp/video-evidence/zoomtog.png` |
| 原始帧 | 用附录 B 的 ffmpeg 命令从演示视频抽取（2fps 原生分辨率共 37 帧） |
| 布局实测脚本 | 本地 `tmp/probe.html`（gitignored 草稿；参数 `fix/vw/vh/msgs`） |
| 实测原始 JSON | 本次会话输出：4 视口 × 修复前后 + 子元素明细 + 短正文对照 |
| 代码定位 | `index.html:93-102`、`168-170`、`1204-1207`、`4024-4050`、`38857-38886`、`38888-38892`、`38904-38991`、`5041`、`6632` |
| 既有测试 | `tests/prompt-phase2-acceptance-browser.test.mjs:328-342`、`tests/app-dialog-overflow-browser.test.mjs` |

## 附录 B：复现命令（Windows / PowerShell）

```powershell
# 0) 抽帧（本机原本没有 ffmpeg；用 PyPI 上的 imageio-ffmpeg wheel 自带二进制即可，无需安装系统软件）
python -c "import urllib.request,zipfile; urllib.request.urlretrieve('<imageio_ffmpeg win_amd64 wheel url>','ff.whl'); zipfile.ZipFile('ff.whl').extractall('.')"
# 然后用解出的 ffmpeg.exe：
#   ffmpeg -i <video>.mp4 -vf "fps=2" frames\g%03d.png                       # 2fps 原始分辨率帧
#   ffmpeg -i frames\g%03d.png -vf "crop=576:84:0:236,scale=1728:252,tile=1x3" -fps_mode passthrough zoomtog.png

# 1) 无头 Edge 载入探针页（需要能启动 Chromium 的权限）
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$url  = "file:///<repo>/tmp/probe.html?fix=0&vw=390&vh=844&msgs=300"
& $edge --headless=new --disable-gpu --no-first-run --user-data-dir=<repo>\tmp\edge-profile `
        --allow-file-access-from-files --virtual-time-budget=9000 --dump-dom `
        --window-size=400,1140 $url | Out-File -Encoding utf8 tmp\dump.html
# 2) 从 dump.html 中读取 <pre id="measure"> 的 JSON 即可看到 diag / content / panel 高度
# fix=1 即"给 #promptViewerDiagnostics 加 flex-shrink:0"的对照实验
```

---

**一句话总结**：`#promptViewerContent` 用 `flex: 1 1 0%` 抢走了全部剩余高度，而 `#promptViewerDiagnostics` 是唯一允许收缩、且 `min-height: 0` 的项，于是面板一触到 `calc(100dvh - 1.5rem)` 上限，诊断区就被压成 12～54px 的窄条；把它改为不参与收缩（`flex: 0 0 auto`）即可恢复 180px 的正常展示。
