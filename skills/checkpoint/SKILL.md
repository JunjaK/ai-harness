---
name: checkpoint
description: "Save and restore work state across sessions, branches, and compactions via .claude/session-state/. Use for /checkpoint or saving progress before stopping or switching branches. Distinct from Claude Code's built-in /resume."
---

# Checkpoint Management

Persist structured work state for cross-session, cross-branch, and post-compaction recovery. Use Claude Code's built-in `/resume` or `--continue` to resume the same conversation transcript; use `/checkpoint` when you need a portable state snapshot across branches, compactions, or fresh sessions.

## Storage

`.claude/session-state/` is gitignored runtime data in the **primary** working tree (`$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.claude/session-state`). Always write via absolute path so subfolder cwds never create nested `.claude/session-state/` directories; add `.claude/session-state/` to `.gitignore` if missing.

```text
.claude/session-state/
├── sessions/$CLAUDE_CODE_SESSION_ID/
│   ├── current.md                     # live work state (snapshotted by hooks)
│   └── checkpoints/
│       ├── latest.md                  # overwritten on each save
│       └── checkpoint-YYYYMMDD-HHMM.md  # timestamped (keep max 10)
├── runs/<plan-id>.json                # optional per-plan run record
└── learnings/<topic>.md               # shared learnings (continuous-learning)
```

- Session folders idle > 14 days are pruned by `session-end.sh`. `runs/` and `learnings/` are never hook-pruned.

## Checkpoint Format

Include only concise, verifiable facts:
- Header: `# Checkpoint: {title}`, **Branch**, **Timestamp** (`YYYY-MM-DD HH:MM`), **Plan** (`_docs/` path or `none`)
- **Current Progress**: checked/unchecked steps
- **Modified Files**: `git status --short`
- **Key Decisions** / **Verified Approaches** (with command/test evidence) / **Failed Approaches** / **Blockers**
- **Next Steps**: concrete ordered actions

## Save Checkpoint

- **Manual Save** (`/checkpoint save [title]`): capture `git branch --show-current` and `git status --short`, summarize progress/evidence/next steps in the format above, write both `latest.md` and `checkpoint-YYYYMMDD-HHMM.md`, and prune timestamped copies beyond the newest 10 (`ls -1t …/checkpoint-*.md | tail -n +11 | xargs rm -f`).
- **Auto-Save (Hooks)**: `pre-compact.sh` and `session-end.sh` snapshot `current.md`; `session-compact.sh` restores `current.md` after compaction.

## Restore Checkpoint

1. **Load Process**: read `sessions/$CLAUDE_CODE_SESSION_ID/checkpoints/latest.md` (or the requested timestamp/title). If this session has none, list other sessions' `latest.md` newest first (session id, timestamp, title, branch) and ask the user to pick — never restore another session's state silently.
2. **Branch & git check**: compare checkpoint branch vs current branch (warn and offer `git checkout {branch}` vs reference-only if different); check `git status` against recorded modified files; load the linked `_docs/` plan if present.
3. Surface the **Next Steps** and resume from the first remaining item.
