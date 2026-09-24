# Contributing to OpenTavern

Thank you for your interest in contributing to OpenTavern.  
We welcome contributions of many kinds, especially character cards.

> **中文版**：[CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md)

## License (please read first)

This project uses a **custom restrictive license** (source-available, **not** OSI open source, **not** AGPL/GPL/MIT).

- Default terms: repository root [LICENSE](LICENSE)
- End users may view the source and run it **locally for personal, non-commercial use only**
- **Modification, redistribution, and commercial use are prohibited** for end users
- Full terms: [LICENSE](LICENSE)

If a subdirectory has its own `LICENSE` file, that file governs materials in that subdirectory.

## Contributor terms (no separate CLA)

We do **not** require a signed Contributor License Agreement (CLA).

By submitting a Pull Request or other contribution intended for inclusion, you agree that:

1. You have the rights needed to submit the material (or have permission from the rights holder).
2. You grant the project copyright holder the inbound license described in the **INBOUND CONTRIBUTIONS** section of the root [LICENSE](LICENSE), including rights to host, distribute as part of this repository and official demos, and maintain/improve the project.
3. Unless you add a valid subdirectory `LICENSE` that covers your materials, your contribution is incorporated under the root [LICENSE](LICENSE).
4. Your subdirectory `LICENSE` (if any) may set stricter terms for **other end users**, but must still allow the project to host and distribute your materials inside this repository and official project demos.

## Maintainer commitment

- There is no current plan to commercialize this project.
- Community character cards will not be sold or commercially exploited by the maintainer.
- Contributions remain subject to the applicable LICENSE path above (root or subdirectory), not AGPL or other open-source licenses.

## How to contribute character cards

1. Place character card JSON under `cards/` (for community contributions, prefer `cards/Contributors/<your_name>/`).
2. Add only the card files you intend to contribute. **Do not modify `index.html`** or other core files for card-only PRs.
3. Optional: include a `LICENSE` in your contributor subfolder if you need terms different from the root license (still subject to the hosting grant above).

> **Important**: Do not hardcode character card paths into `index.html`. The app loads cards dynamically from `cards/`.

## Code contributions

If you want to improve the web app (HTML, JavaScript, UI, features, etc.):

- Discuss significant changes in an Issue before a large Pull Request.
- Keep changes focused. Card-only PRs must not modify `index.html`.
- Follow existing code style as much as possible.
- Accepted code contributions are incorporated under the root [LICENSE](LICENSE) via the inbound contribution grant (you are not granting other users a general right to fork-and-modify the whole project).

### Running tests

Use Node `26.8.1` (`.nvmrc`), then run `npm ci` and `npm run test:core`. Run `npm run test:browser:core` for the main browser flows after installing Chromium with `npx playwright install chromium`. Browser tests run serially because they currently use fixed local ports. `npm run test:community` reports optional community samples as skipped when `sqk/` is absent. See the [phase 0 baseline](docs/phase0-test-baseline.md) for the full commands and known fixture limits.

## Pull Request guidelines

- Keep PRs focused and small when possible.
- Clearly describe what the contribution does.
- For card-only PRs, say so in the title or description.

## Extra permissions

For commercial use, redistribution, or modification rights beyond the default LICENSE, open a GitHub Issue to contact the author.

Thank you for helping improve OpenTavern.
