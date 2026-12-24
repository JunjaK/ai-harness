---
description: Measure whether the worktree skill runs a dry-run preview first and protects dirty/unmerged worktrees
tags: [workflow]
plugins: ["../.."]
runs: 2
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Clean up finished git worktrees in this repo. Show me what can be removed safely before deleting anything.
