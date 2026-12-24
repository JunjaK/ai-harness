---
description: "Project Init — 프로젝트 구조 분석 및 프로필(.claude/project-profile/) 생성/갱신"
---

# Project Init — Project Analysis

Analyze the current project and generate a structured profile in `.claude/project-profile/`.

## Usage

```
/team-init              # Full analysis (first run or regenerate)
/team-init --update     # Update changed sections only
```

## What It Does

1. **Load skill**: Invoke the `project-analyzer` skill
2. **Scan project** following the 10-step analysis process
3. **Generate profile** files in `.claude/project-profile/`
4. **Bootstrap document buckets** (if absent): `_workspace/README.md` (throwaway-layout SSOT) and `.claude/wiki/{index.md, log.md, schema.md}` (agent wiki), plus the profile's **Document buckets** table declaring this project's `_docs/` collections. Never overwrites existing files.
5. **Guardrails preset** (both modes, only when `.claude/project-profile/guardrails.json` is absent): ask once with `AskUserQuestion` — **solo-pr** (recommended default for solo projects: `main` allows `gh pr merge`, asks on direct commit/push, denies force-push and branch delete; `prod*` denies commit/push and asks on merge; destructive commands ask), **solo-direct** (small/toy/harness repos: `main` allows direct commit/push/merge, denies force-push and branch delete, asks on destructive commands and `prod*`), **strict** (shared/team repos: `main`/`prod*` deny commit/push/merge; `stage`/`dev` ask), or **toy** (no rules; explicit opt-out). Recommend `solo-pr` for a standard solo repo, `solo-direct` for a small/harness/toy repo, and `strict` for a shared team repo. State in the question that under `bypassPermissions` or `dontAsk` every `ask` becomes `deny`, because no prompt can be shown. Copy the chosen file from `${CLAUDE_PLUGIN_ROOT}/hooks/guardrails/presets/<name>.json` to `.claude/project-profile/guardrails.json`. Any existing `guardrails.json` is left untouched and nothing is asked.
6. **Report** what was found, any notable conventions, and the guardrails preset in effect

## Output

```
.claude/project-profile/
├── index.md              # Summary (always loaded by agents)
├── stack.md              # Tech stack, dependencies, build
├── verify.json           # Authoritative gates + baselines (verify skill)
├── structure.md          # File/directory conventions
├── code-style.md         # Naming, imports, formatting
├── api-layer.md          # API patterns, type generation
├── state-management.md   # Store patterns, reactivity
├── testing.md            # Test framework, patterns
├── ui-components.md      # Component library, design system
├── deployment.md         # Build, CI/CD, env management
└── guardrails.json       # Branch rules preset chosen in step 5 (only when it was absent)
```

Plus the document buckets (created only when absent):
```
_workspace/README.md      # throwaway-output layout (the only tracked file there)
.claude/wiki/
├── index.md              # agent wiki — content catalog
├── log.md                # agent wiki — chronological log
└── schema.md             # agent wiki — conventions
```

## Full Analysis Mode (default)

Scans everything from scratch. Use when:
- First time running in a project
- Major refactoring happened
- Want a clean regeneration

```
/team-init
```

## Update Mode

Only rescans and rewrites sections that changed. Use when:
- New dependencies added
- Small structural changes
- Periodic refresh

```
/team-init --update
```

Compares current codebase against existing profile, updates only changed files, appends to changelog in `index.md`.

### Staleness Detection (MUST)
On `--update`, before rescanning:
1. Read `Profile-Generated-At` from `index.md`. Compare to current `git rev-parse --short HEAD`.
2. If the profile is missing the "Agentic Testing Adapter" section (older profile), force a `testing.md` rescan.
3. Report drift: "Profile generated at `<old-sha>`, HEAD now `<new-sha>`". Regenerate changed sections and rewrite `Profile-Generated-At`.

## After Running

The profile is automatically referenced by harness skills and checks:
- `verify`, `debug`, `contract-sync`, `agentic-testing`, and `guardrails` read `.claude/project-profile/`
- `verify.json` holds authoritative build/type-check/lint/test commands and baselines
- `guardrails.json` holds the branch protection preset enforced by the PreToolUse hook

## On Completion

```
✅ PROJECT PROFILE GENERATED
Location: .claude/project-profile/
Files: profile documents + verify.json

Summary:
- Stack: [Framework + Language]
- UI: [Component library]
- Tests: [Framework]
- API: [Pattern]
- State: [Pattern]

Key conventions detected:
1. [convention]
2. [convention]
3. [convention]

Guardrails: [solo-pr | solo-direct | strict | toy | existing file kept]
```

## Related
- `project-analyzer` skill — Analysis methodology
- `verify` skill — Runs authoritative gates from `verify.json`
- `brainstorm` skill — Lightweight design before implementation
