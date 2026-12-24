---
name: worktree
description: "List and safely prune finished git worktrees after PRs merge or close. Uses `harness.mjs worktree:prune` (dry-run by default; `--apply` only after user confirmation) to verify merged/closed PR status, clean working tree, zero unpushed commits, no open Orca terminal, and clean submodules."
---

# Worktree Hygiene & Pruning (`worktree`)

A linked worktree is temporary workspace for one task or PR. Prune finished worktrees once their PR merges or closes so stale folders and branches do not pile up.

CLI shorthand below: `harness` = `node "${CLAUDE_PLUGIN_ROOT}/scripts/harness.mjs"`.

## 1. Dry-run first (read-only)

```sh
harness worktree:prune [repo-dir]                 # inspect current repo + submodules
harness worktree:prune --all [--worktrees-dir <dir>]  # scan all repos under a worktrees root
```

Never run `--apply` before showing the user the dry-run output and receiving explicit confirmation.

## 2. Classification rules

| Category | Criteria |
|---|---|
| `지울 후보` (candidate) | Branch PR is `MERGED` or `CLOSED` (no `OPEN` PR) + 0 local changes + 0 unpushed commits (`HEAD === pr.headRefOid` counts as 0 for squash merges) + unlocked + no live Orca terminal + not cwd + clean initialized submodules |
| `지울 후보` (prunable) | Registered worktree whose directory no longer exists (`git worktree prune`) |
| `확인 필요` (check) | No PR found, `gh` lookup failed, detached HEAD, `_workspace/`-only untracked files, or dirty/unpushed submodule |
| `보존` (keep) | Open PR, uncommitted changes, unpushed commits, locked (`git worktree lock`), open Orca terminal, or current working directory |

- The primary checkout is never touched.
- Protected base branches (`main`, `master`, `develop`, `dev`, `stage`, `staging`, `demo`, `prd`, `prod`, `production`) are never deleted even after a worktree is removed.

## 3. Apply after confirmation

```sh
harness worktree:prune [repo-dir] --apply
harness worktree:prune [repo-dir] --with-workspace --apply   # also remove worktrees with only _workspace/ leftovers
```

- `--apply` re-evaluates every candidate right before removal so a worktree edited after the dry-run is skipped safely.
- Uses `orca worktree rm` for Orca-managed worktrees and `git worktree remove` otherwise, then deletes the merged local feature branch.
- `확인 필요` items are never deleted automatically; handle them individually only when the user asks.
- If Orca status could not be read, confirm with the user that no other session has an active terminal in the candidate paths before applying.

## 4. Report

Report removed count, failed count, and remaining `확인 필요` items concisely using the command's summary line.
