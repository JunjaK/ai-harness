# Docs Lifecycle — Operations (Evidence Updates, Merge-on-Complete, Deferred QA, Sweep & Lint)

Detailed operational procedures referenced by `skills/docs-lifecycle/SKILL.md`.

## Evidence-driven updates during a run

The active plan is the compact record of what was attempted and what remains. At each boundary, check the affected plan/spec against the **current** diff, test report, security report, and project-profile. Correct a contradicted claim in the same change that reveals it; do not defer it to `/docs-sweep`. Record evidence links or command + scope + outcome, not copied terminal logs or a new document per retry. If a claim cannot be checked, mark it **unverified** with the missing evidence and owner/next action; never infer PASS from implementation, a stale plan, or another platform's result.

| Event | Required document action |
|-------|--------------------------|
| Plan accepted | Create or update the intent and planning plan, their `related:` links, and `index.md` rows. Check existing claims against current code/profile before reusing them. |
| Implementation begins or merged code changes the plan | Move `planning → processing` by the reference-safe transaction; update decisions, actual implementation scope, and any invalidated spec/plan claims. |
| Required lightweight verification finishes | Add a short dated result to the **existing processing plan**: base ref and merged HEAD or changed scope, unit tests and focused lightweight E2E/smoke checks, environment, evidence location, affected acceptance criteria, and next action. Record each distinct issue and its route. Keep `status: processing` and its index row until required checks pass. Later attempts do not erase earlier findings. |
| Security review finds an issue | Record the issue, affected claim, decision/owner and required recheck in the processing plan; keep it active until required checks and review pass. |
| Implementation completion is ready | Reconcile the active plan with final integrated code, required lightweight verification and security evidence. A required check that could not run remains labeled unverified and ends the run without a completion claim. Draft up to five task-specific deferred QA scenarios in the plan, then carry them into the completion archive; for a non-behavioral task with none, record why. Update affected project-profile/ADR/wiki pointers and perform the completion merge and index/link transaction. Report implementation complete with the number and path of pending QA scenarios; do not report them as QA PASS. |
| Standalone QA run finishes later | Update each selected scenario's `Status` and `Evidence` in the **same** `complete/<topic>/` archive. Bump its `updated` frontmatter, check affected code/docs/wiki claims against observed results, and repair index/link targets only if their path, status, or summary changed. Record a failed/blocked scenario and its follow-up there; a defect needing code work opens a linked fix task rather than silently relabeling implementation completion or recreating an active plan. |

Only create a separate findings or reference doc when its information remains useful beyond this task. A retry, routine PASS, or transient infrastructure block belongs in the current plan or completed archive, according to the phase. `index.md` changes when a file/row/topic/status or indexed summary changes, not for each content-only QA result; verify its path and status still match the document after every phase. If a code or contract change invalidates an existing `.claude/wiki/` page, use the `wiki` skill to repair that page and its catalog in the same change. Do not generate a new wiki page for every run.

## Merge rule (REQUIRED on completion)

When a task produced **multiple sidecar docs** (spec, plan, metrics, findings, sub-reports), merge them into **one** on the move to `complete/` — do not archive a scatter.

1. Create one file `_docs/complete/<topic>/YYYY-MM-DD-<topic>.md` (start date as prefix; topic from vocabulary).
2. Body sections, in order (omit empty ones — do NOT copy every step verbatim):
   - `## Spec` — intent / goal / non-goal / architecture decisions
   - `## Plan` — meaningful decisions and phase outcomes (not the full step list)
   - `## Findings & Metrics` — what was discovered, measured, design lessons
   - `## Final Summary` — PR link, commit range, one-line impact
   - `## Deferred QA` — up to five task-specific unrun scenarios; for a non-behavioral task with none, state the reason under this heading
3. **Before any `git rm`**, enumerate sidecars via `related:` + a same-`(topic,date)` grep, and run the cross-bucket reference-rewrite so every inbound link (intent/handoff/wiki `related:`) repoints to the consolidated doc — never delete-then-leave-dangling (I5/I6). **Sidecars means lifecycle docs only** — a collection doc sharing the `(topic, date)` is never merged or removed.
4. Remove `related:` entries for merged sidecars; retain a valid link to the durable intent and any independent source record. The archive body remains self-contained without copying collection content.
5. `git rm` the original sidecars (history preserves them).
6. Update `index.md`: remove originals from the active list, add the consolidated file under Complete.
7. One commit: `docs: archive <topic> to complete (merged spec + plan + metrics)`.

**Exception**: a task with a single active doc and no sidecars → add its `## Deferred QA` section, then reference-safe move to `complete/<topic>/` without merging sidecars.

### Deferred QA entry contract

Before moving to `complete/`, add `## Deferred QA` to the plan. Carry the same section into the merged archive; for a single-doc move, add it before moving. Each scenario has a stable ID based on the final archive filename stem (`<plan-id>`), so later QA runs update the same entry rather than creating another document:

```markdown
## Deferred QA

### QA-<plan-id>-01 — <scenario title>
- Priority: P0 | P1 | P2
- Preconditions: <environment, account/data and setup needed>
- Actions: <reproducible user or API steps>
- Expected: <observable outcome, including failure behavior where relevant>
- Source: <acceptance criterion or code/issue link>
- Status: pending
- Evidence: —
```

`Status` values and their transitions:

```mermaid
stateDiagram-v2
  state verdict <<choice>>
  [*] --> pending: archive writes the entry
  pending --> verdict: QA runs it
  verdict --> passed: outcome observed
  verdict --> failed: reproducible mismatch
  verdict --> blocked: prerequisite missing
  passed --> verdict: named recheck
  failed --> verdict: named recheck
  blocked --> verdict: named recheck
```

Use one scenario per heading and increment `01`–`05`; use at most five per task, with no filler cases. For a non-behavioral task with no manual QA worth deferring, keep the heading and write `- No scenarios: <specific reason>`. `Source` must identify the claim being checked; `Expected` must be observable, not "works correctly." A standalone QA run selects pending entries by default (a named recheck selects its entry whatever the status), records the run date, method/environment, observed outcome and artifact path (or explicit reason no artifact exists) in `Evidence`, and changes `Status` to the observed verdict. Re-run a failed/blocked entry only when requested or after its dependency/fix changes. Every run appends a dated result to `Evidence` and never overwrites the earlier ones. Deferred QA results update the completed archive's `updated` date; they do not create a new lifecycle bucket or imply that `status: complete` means QA passed.

## Sweep & Lint (`/docs-sweep`)

`active/` accumulates and orphans creep in over time. `/docs-sweep` drains and re-verifies; a `SessionStart` hook nudges when it's overdue. Two halves:

### REAP — drain `active/` (signal-gated, NEVER age-gated)

For each `_docs/active/**/*.md` (**lifecycle only — collection buckets are never reaped**): `staleness = today − frontmatter.updated` (default threshold **14 days**). Then gather **signals** — linked PR merged? branch gone? recent commits touching its `related:`/own path? — and **let signals decide; age only flags**:

- Strong "done" signal (PR merged / branch gone) → propose **`→ complete`** (apply the Merge rule).
- Strong "abandoned" signal (superseded / explicitly dropped) → propose **`→ deprecated`**.
- **No corroborating signal** (local-only / no-remote repo) → age can **only FLAG** → propose **`snooze`** (bump `updated`, record a one-line reason). **NEVER silent auto-complete.**

Signal precedence on conflict: `PR merged` > `branch gone` > `recent commits`. **Every reap action requires a per-doc decision** (human, or orchestrator on strong signals only in autonomous mode).

### LINT — enforce the 6 invariants

Static pass over `_docs/**` + `.claude/wiki/**`; report + auto-fix where safe:

| I# | Check | Auto-fix |
|----|-------|----------|
| I1 | `index.md` ↔ disk 1:1 (key `(topic,date,kind)`) | propose row add/remove |
| I2 | no dangling `_docs/` link (ignore `<other-repo>/_docs/…` prefixes) | no (needs intent) |
| I3 | no off-vocabulary `complete/`/`reference/` topic folder; no undeclared collection bucket (absent from `index.md` §④) | propose vocab-add / topic-rename / collection declaration |
| I4 | no empty `active/**` date folder | `rmdir` |
| I5 | no `active/` sidecar sharing `(topic,date)` with a `complete/<topic>` doc | propose merge |
| I6 | no dangling `_docs/` link from `.claude/wiki/`; no collection doc outside its bucket | wiki: yes; collection: report-only |

### Scoped sweep — `--since <ref>`

A run sweeps only what it touched, so it never reorganizes another session's documents.

- **Scope** = `_docs/` files changed since `<ref>` in the primary tree: `git diff --name-only <ref> -- _docs` plus `git status --porcelain -- _docs` (uncommitted and untracked).
- **REAP** evaluates in-scope `active/` docs only. Out-of-scope docs are left alone.
- **LINT** checks every invariant over the whole tree, but auto-fixes only when the fix edits in-scope files or their own `index.md` rows. Anything else is reported, not fixed.
- Collection buckets stay out of REAP, as always.

### Detection — `SessionStart` hook

`hooks/session-start.sh` does a cheap mtime scan of `_docs/active/`; if any doc is older than the threshold it emits **one** non-blocking nudge line (`exit 0`, stdout) — `⚠ N stale active docs (untouched >14d) — run /docs-sweep`. Silent when clean; exits 0 silently when `_docs/active` is absent.
