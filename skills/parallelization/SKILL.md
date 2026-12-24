---
name: parallelization
description: "Git worktree management, shared-store dependency provisioning, merge ordering, and parallel scaling rules. Use when creating worktrees, splitting parallel work, or managing background builds/tests."
---

# Parallelization

Isolate parallel work via git worktrees without colliding on files, caches, or `_docs/`.

## 1. Git Worktree Strategy

### Base Selection (Default = Current HEAD)

Branch every new worktree from the target repo's **current active HEAD** — never an assumed `main`/`develop` that silently drops stacked work:

```bash
BASE=$(git rev-parse --abbrev-ref HEAD)
git worktree add ../project-feature-a -b feature-a "$BASE"
```

- Confirm in one line before creating if `HEAD` is detached, the user named a different base, or you are in a submodule.
- For thin superprojects whose code lives in submodules, use the **`submodule-worktree`** skill.

### Worktree Rules

| Rule | Why |
|---|---|
| **Base from current HEAD** | Preserves stacked branch work and avoids lost commits |
| **No file overlap** between active worktrees | Prevents merge conflicts |
| **Max 5 active worktrees** | Keeps merge overhead below parallelism gains |
| **Merge sequentially** (types → backend → frontend → tests) | Ordered conflict resolution |
| **Clean up after merge** | Use `harness.mjs worktree:prune` (`worktree` skill) |
| **`_docs/` stays in the primary tree** | Plans remain readable from main with zero diverging copies |

### `_docs/` Primary-Tree Rule

Never keep separate `_docs/` copies inside linked worktrees. Resolve the primary checkout from any worktree:

```bash
MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
DOCS="$MAIN/_docs"
```

- Read plans/specs from `"$DOCS/…"` by absolute path.
- Each worktree may write only its own distinct doc files to `"$DOCS/…"` (or return doc prose if isolated); serialize `_docs/index.md` edits and status moves in the primary session.

### Provision Worktree Deps (Fast Path — Never Symlink)

`git worktree add` creates a clean checkout without installed dependencies. Never symlink `node_modules` or build dirs across worktrees (parallel builds race on shared caches):

- **Family A · Copy-based (`node_modules`)**: use the manager's content-addressable store (hard-links on the **same filesystem**; verify with `df "$(pnpm store path)" .`):
  - pnpm: `pnpm install --frozen-lockfile --prefer-offline` (drop `--frozen-lockfile` if lockfile changed)
  - bun: `bun install --frozen-lockfile`
- **Family B · Reference-cache** (Dart/Flutter pub, Gradle, Maven, Go, Cargo): deps live in a global cache; run the native resolve command (`fvm flutter pub get`, `./gradlew help`, etc.) — nothing is copied per worktree.
- **Unlisted managers**: resolve family + recipe via Context7 and record it in `.claude/project-profile/stack.md` (`/worktree-deps`).

## 2. Parallel Scaling & Background Tasks

- **Scale up** when 2+ tasks are genuinely independent with non-overlapping files, or when long builds/tests (>2 min) can run in the background while other work continues.
- **Stay sequential** when tasks share mutable state, depend sequentially on each other, involve deep single-thread debugging, or contend for a single browser/DB resource.
- **File assignment**: define shared types/interfaces first, keep tightly coupled files in the same worktree, and merge in dependency order (`types → backend → frontend → tests`).
- **Background jobs**: run long builds, tests, migrations, and pushes asynchronously; react to completion notifications instead of polling in a loop. Batch independent read/search tool calls in one turn.
