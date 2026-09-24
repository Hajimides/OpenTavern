# 为 OpenTavern 做贡献

感谢你有兴趣为 OpenTavern 做出贡献。  
我们欢迎多种形式的贡献，尤其是角色卡。

> **English**：[CONTRIBUTING.md](CONTRIBUTING.md)

## 许可协议（请先阅读）

本项目采用**自定义限制性许可**（源代码可见 / source-available，**不是** OSI 意义上的开源，**不是** AGPL / GPL / MIT）。

- 默认条款：仓库根目录 [LICENSE](LICENSE)
- 最终用户仅可**个人、非商用、本地**查看源码并运行
- 对最终用户：**禁止修改、禁止再分发、禁止商用**
- 完整条款见 [LICENSE](LICENSE)

若某子目录内有自己的 `LICENSE` 文件，则以该文件约束该子目录内的内容。

## 贡献者条款（无需单独签署 CLA）

本项目**不要求**签署书面 Contributor License Agreement（CLA）。

提交旨在被收录的 Pull Request 或其他贡献，即表示你同意：

1. 你有权提交该材料（或已获得权利人许可）。
2. 你按照根目录 [LICENSE](LICENSE) 中 **INBOUND CONTRIBUTIONS（入站贡献）** 一节的约定，向项目版权方授予许可，包括：在本仓库及官方演示站点托管与分发、以及为维护和改进本项目而修改你的贡献。
3. 除非你为材料添加了有效的子目录 `LICENSE`，否则你的贡献在并入本项目后适用根目录 [LICENSE](LICENSE)。
4. 你的子目录 `LICENSE`（如有）可以对**其他最终用户**设定更严格的条款，但仍须允许项目在本仓库及官方演示中托管与分发你的材料。

## 维护者承诺

- 目前没有将本项目商业化的计划。
- 维护者不会将社区贡献的角色卡进行商业贩卖或商业利用。
- 贡献内容受其路径上适用的 LICENSE（根目录或子目录）约束，**不适用** AGPL 或其他开源协议。

## 如何贡献角色卡

1. 将角色卡 JSON 放在 `cards/` 下（社区贡献建议放在 `cards/Contributors/<你的名字>/`）。
2. 只需添加拟贡献的卡文件。仅贡献角色卡时，**请不要修改 `index.html`** 或其他核心文件。
3. 可选：若需要与根许可不同的条款，可在你的贡献者子文件夹中放置 `LICENSE`（仍须满足上文的托管授权）。

> **重要提醒**：请不要将角色卡路径硬编码到 `index.html`。应用会从 `cards/` 动态加载角色卡。

## 代码贡献

若你想改进网页应用（HTML、JavaScript、界面、功能等）：

- 较大改动建议先在 Issue 中讨论，再提交大型 Pull Request。
- 保持修改聚焦；仅加角色卡的 PR 请勿改 `index.html`。
- 尽量遵循现有代码风格。
- 被接受的代码贡献通过入站贡献授权并入根目录 [LICENSE](LICENSE)（这**不**等于授权其他用户自由 fork 并修改整库）。

### 运行测试

使用 Node `26.8.1`（见 `.nvmrc`），运行 `npm ci` 和 `npm run test:core`。安装 Chromium（`npx playwright install chromium`）后运行 `npm run test:browser:core` 验证主要浏览器流程。现有浏览器测试使用固定本地端口，因此串行执行。`npm run test:community` 在缺少可选的 `sqk/` 社区样本时会明确显示跳过。完整命令与样本限制见[阶段 0 基线](docs/phase0-test-baseline.md)。

## Pull Request 提交规范

- 尽量保持 PR 小而专注。
- 清楚说明贡献内容。
- 若只贡献角色卡，请在标题或描述中注明。

## 额外授权

如需默认 LICENSE 以外的商用、再分发或修改权利，请通过 GitHub Issues 联系作者。

再次感谢你的支持，帮助 OpenTavern 变得更好。
