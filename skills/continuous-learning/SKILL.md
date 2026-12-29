---
name: continuous-learning
description: "Extract reusable patterns from sessions, reuse/promote validated learnings, evolve clustered learnings into skills, and maintain project knowledge bases. Use after milestones or when recurring patterns emerge."
---

# Continuous Learning

Capture, reuse, promote, and maintain reusable engineering patterns across sessions.

## 1. Session State

Session-state file format, storage layout, and hook-driven snapshots are owned by the **`checkpoint`** skill — do not restate them here.

## 2. Pattern Extraction

Extract only patterns that are **reusable**, **non-obvious**, and **validated by evidence** (test pass, reproduced failure, build output) across categories: `debugging`, `architecture`, `tooling`, `domain`, `performance`.

Process after a milestone:
1. **Identify** non-obvious lessons and **validate** with evidence.
2. **Generalize** by stripping one-off task details.
3. **Score** confidence `0.3–0.9` (`0.3` single session, `0.7` confirmed across sessions, `0.9` repeatedly validated).
4. **Store** in `.claude/session-state/learnings/<topic>.md` with: `# {Pattern Name}`, `Confidence`, `Category`, `Discovered`, `Last validated`, `## Pattern`, `## Evidence`, `## When to Apply`, `## Anti-patterns`.

## 3. Skill Evolution

Evolve clustered learnings when **all** apply: `3+` learnings share a domain, `>= 2` have confidence `>= 0.7`, the pattern is broadly applicable, and applying it saves meaningful recurring effort. Pick the target by shape:
- reusable methodology → `skills/<name>/SKILL.md`
- repeatable human invocation → `commands/<name>.md`

## 4. Learning Reuse & Promotion

Capturing learnings is wasted unless consumed before work starts:
1. **Consume at task start**: skim `.claude/session-state/learnings/` (or `learnings/index.md` once >10 entries) and apply matching patterns/anti-patterns as task constraints.
2. **Route into subagent/worker briefs**: paste the matching learning into the brief's context instead of expecting rediscovery.
3. **Promote project-valid learnings**: `.claude/session-state/learnings/` is gitignored and temporary. When closing a milestone, move evidenced learnings out (delete the temporary learning after writing the destination so facts live in one place):

| Learning | Destination |
|---|---|
| Project convention, domain rule, or codebase pitfall with evidence | `_docs/reference/<topic>/<date>-<topic>-findings.md` (`kind: findings`, `status: reference`) or dated section in existing reference doc; register in `_docs/index.md` |
| Operational fact every session needs (verify command, limit, startup order) | Matching `.claude/project-profile/` file |
| Agent-only quirk or unverified note | Keep in `.claude/session-state/learnings/` (prune stale >30d or contradicted entries) |

## 5. Knowledge-Base Maintenance Contract

Applies to `.claude/wiki/`, `.claude/project-profile/`, and `_docs/reference/`:
1. **Link, don't duplicate.** Route to the single source of truth (code, skill, reference doc) instead of copying facts that will drift.
2. **Same change, same update.** Update invalidated docs in the same commit as the code/API/verify/command change that broke them.
3. **Self-audit (lint).** Before acting on a recalled learning or wiki claim naming a file/flag/function, verify it still exists in code.
4. **Feedback promotion lint (`memory:lint`).** Prose-only feedback memories that keep recurring (`>= 3` times by default) should climb the ladder: **memory → CLAUDE.md hardline → mechanical guard (hook)**. Run `node scripts/harness.mjs memory:lint [memory-dir] [--threshold N]` (auto-discovers the project's native auto-memory directory when omitted; brain-agnostic). Each candidate reports its recurrence evidence and guard hint (`branch-rule` / `forbidden-command` / `text-only`). **Proposals only** — never auto-promote; the human decides whether to add a rule to `.claude/project-profile/guardrails.json`, move up the `correct` prevention ladder, or mark `guard: text-only` in frontmatter.

**Boundary with `wiki`**: `continuous-learning` owns *patterns* (HOW to work) and feeds/governs the wiki via §4 promotion and §5 lint; `wiki` owns *project knowledge* (WHAT is true).
