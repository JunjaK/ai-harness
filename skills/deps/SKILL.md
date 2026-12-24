---
name: deps
description: "Choose safe npm package versions when adding or upgrading libraries. Queries the npm registry via `harness.mjs deps:latest` to verify release age (3-day cool-down, 7 days across major bumps), peer compatibility, and known advisories instead of guessing versions from memory."
---

# Choosing Library Versions (`deps`)

Never guess package versions from training memory — and never blindly install a release published minutes ago without checking peer compatibility and cool-down age. Pick the **highest stable version that is peer-compatible and past its cool-down period**.

CLI shorthand below: `harness` = `node "${CLAUDE_PLUGIN_ROOT}/scripts/harness.mjs"`.

## 1. Check the registry

```sh
harness deps:latest [repo-dir] <pkg ...> [--json]
```

| Output field | Meaning |
|---|---|
| `지금 X` | Installed version in `node_modules` (or declared range in `package.json`) |
| `최신 Y(나온 지 n일)` | Registry `latest` tag and days since publish |
| `권장 Z` | Highest stable version passing cool-down and peer checks |
| `최신을 권하지 않는 이유` | Blocked by release age (<3d / <7d major) or a peer range conflict |
| `지금 버전의 알려진 취약점` | Known advisories by severity and whether the recommended version resolves them |
| `보안 수정판` | Security fix version still inside its cool-down window (user decides exception) |
| `판정 불가` / `확인하지 못한 것` | Not a pass — inspect manually |

- Covers npm-ecosystem managers (bun, pnpm, npm, yarn). For Gradle check Maven Central metadata; for Python check PyPI.
- Trust registry output for version numbers; use web search only for release notes and migration guides.

## 2. Selection rules

- **Use the recommended version.** If it differs from `latest`, report the one-line reason.
- **Cool-down period**: 3 days for patch/minor updates, 7 days when crossing a major version.
- **Upgrade paired packages together**: when a peer blocker is a companion package (e.g. a framework core + its adapter), query both together and align versions.
- **Respect aliases (`npm:other@...`)**: inspect why a package was aliased before changing it.
- **Security fix inside cool-down**: never bypass silently — show the advisory and fix version so the user decides whether to pull it early.
- **Pinned lower version**: note the blocking dependency or breaking change in the PR description.

## 3. Crossing a major version

1. Read the official release notes and migration guide from the repository URL printed by `deps:latest`.
2. Grep the codebase for affected APIs before editing.
3. Keep major upgrades in their own commit/PR when they touch multiple subsystems.

## 4. Install and verify

1. Install with the project's detected package manager (bun / pnpm / npm) using the exact chosen version.
2. Commit the updated lockfile together with `package.json`.
3. Run `harness verify` to confirm build, type-check, lint, and tests pass (`됨 / 미검증 / 안 됨`).
