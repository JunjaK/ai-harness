---
name: docs-lifecycle
description: "Manage `_docs/` documents (intent, plans, specs, findings): lifecycle vs collection buckets, status↔folder lockstep, reference-safe moves, merge-on-complete. Use when an intent/plan/spec is created, changes stage, or is renamed, when a project declares a collection bucket, when a task finishes, when `_docs/` piles up several files for one task, and at every team-workflow phase transition."
---

# Docs Lifecycle

Keep `_docs/` honest and useful as it grows under heavy plan-writing volume. The failure this prevents is **orphan documents** — docs that drift out of `status`, get stranded by a folder move, fragment across near-duplicate topic folders, pile up in `active/` forever, or lose inbound links when a file moves. The fix is a fixed two-axis layout (status × date/topic), a **reference-safe move transaction**, a **merge-on-completion** rule, and six invariants an automated lint enforces.

## Three-bucket document storage

`_docs/` is one of **three document buckets**. Each has a different OWNER, who decides who may write it and what automation applies. Classify by ownership, not by name.

| Bucket | Owner | Location | Automation | What lives here |
|--------|-------|----------|------------|-----------------|
| `_docs/` | the project | repo root | this skill (move/merge/`git rm`) + `/docs-sweep` lint | intent, plans, specs, ADRs, findings — project knowledge |
| `.claude/wiki/` | the agent | `.claude/` (tool-coupled) | the `wiki` skill (ingest/query/lint) | the agent's compounding knowledge synthesis |
| `_workspace/` | nobody (throwaway) | repo root, gitignored but for `README.md` | none — delete freely | run byproducts; layout declared in its `README.md` |

### The discriminator (classify ANY new document with this)

> **"If you swapped this agent CLI for a different one, would this document still be meaningful?"**
> - **Yes** → the project → repo root with a `_` prefix (`_docs/`).
> - **No — agent-only knowledge** → under `.claude/`.
> - **Keeps nothing once the task ends** → `_workspace/<context>/`.
>
> The axis is **ownership and tool-coupling, NOT the name.**

The rest of this skill governs the **`_docs/` bucket**.

## Two kinds of top-level bucket

`_docs/` top level mixes two axes. Which one a folder is on decides whether the lifecycle machinery touches it.

| | Lifecycle buckets | Collection buckets |
|---|---|---|
| Base set | `active/{planning,processing}/`, `complete/`, `reference/`, `deprecated/` | `intent/`, `handoff/` |
| Second axis | date (`active`) → topic (`complete`/`reference`) | flat |
| status↔folder lockstep | **enforced** | **exempt** (frontmatter `status` still kept honest) |
| merge-on-complete | **applies** | **never** |
| Agent may reorganize | yes, via the transactions below | **no** |

**Collection buckets are agent-read, agent-append, never agent-reorganized.** Write new files freely; MUST NOT merge, restructure, rename, or `git rm` an existing one on your own initiative. They exist to hold durable records — what was asked, a raw transcript, source material — whose value is being *unaltered*. Deprecate in place under `<collection>/deprecated/`; never move a collection doc into the global `deprecated/`.

> **Curation is opt-in, per project.** A project that wants a collection actively reshaped (e.g. AI-reconstructed meeting notes from a transcript + a human summary) MUST declare it in its project-profile. Absent that line, leave the bucket raw — the default is *keep, don't tidy*.

### Collection bucket contract

Everything a collection bucket must satisfy, so `/docs-sweep` can lint one it has never seen:

| Rule | |
|---|---|
| Filename | `YYYY-MM-DD-<topic>-<kind>.md` — the standard grammar, no exception |
| `kind` | **equals the folder name** (`intent/` → `kind: intent`) |
| `index.md` | registration REQUIRED — I1 applies verbatim |
| Frontmatter | same block as any `_docs/` doc; `status` is honest but does NOT drive the folder |
| Deprecation | `<collection>/deprecated/`, in place |
| Links | fully in scope for the reference-rewrite sweep and the dangling-link lint |

**Declaring a new collection** is data, not a rule change: create the folder, add a row to `index.md` §④, and record it in the project-profile (`project-analyzer` §10 → "Document buckets"). A collection folder present on disk but absent from §④ is an orphan-fragmentation defect (I3).

The base set ships two. Projects commonly add `meetings/`, `inquiry/` (questions put to teammates or third parties), `proposal/`. MUST NOT invent one ad hoc mid-task.

### `intent/` — the request record

`_docs/intent/YYYY-MM-DD-<topic>-intent.md` holds what was asked and why, before any spec exists. It is the head of the artifact chain (`intent → spec → plan → impl`) and the one document that survives rejection: most intents never become specs, and a rejected one still records the decision. Written from a `brainstorm` / `/team-brainstorm` result; the paired `spec` and `plan` then live in `active/planning/<date>/` and ride the normal lifecycle, linking back via `related:`. A live intent carries `status: reference` and keeps it while its spec moves; a rejected or superseded intent moves to `intent/deprecated/` with `status: deprecated`.

## Folder lifecycle — two axes

Top axis = **status** (status↔folder lockstep). Second axis inside each bucket = **date for active, topic for done**.

```
_docs/
├── active/                     # ── lifecycle ──
│   ├── planning/<created>/     YYYY-MM-DD-<topic>[-<kind>].md   # date subfolder
│   └── processing/<created>/   YYYY-MM-DD-<topic>[-<kind>].md   # date subfolder
├── complete/<topic>/           YYYY-MM-DD-<topic>[-<kind>].md   # topic subfolder
├── reference/<topic>/          # durable consolidated synthesis, topic subfolder
├── deprecated/                 # flat — abandoned specs/plans only
├── intent/                     # ── collection ── flat, durable request record
│   └── deprecated/             #    rejected / superseded intents, in place
├── handoff/                    # ── collection ── flat, ephemeral, keep-latest-per-stream
└── index.md                    # ① status list ② handoffs ③ TOPIC VOCABULARY ④ COLLECTIONS (SSOT)
```

Lifecycle transitions: the diagram in **Status transitions**. `reference/` and `complete/` are **never flat dumps** — always grouped by topic subfolder. Collection buckets never enter this cycle.

**`exempt` means exempt from date/topic SUBFOLDERING and status-lockstep ONLY.** `deprecated/`, every collection bucket, and links *pointing into* `reference/` are still fully **in-scope for the reference-rewrite sweep and the dangling-link lint**. Nothing is exempt from "links must resolve."

## Filename grammar

**`YYYY-MM-DD-<topic>[-<kind>].md`** — all hyphens, no underscores. `<topic>` is the kebab-case controlled-vocabulary topic. `<kind>` ∈ `intent | research | stack-decision | spec | plan | impl | findings | handoff` (plus any declared collection's name) and is **REQUIRED whenever ≥2 docs share the same (topic, date)** (e.g. the greenfield bootstrap's `research` + `stack-decision` pair). The index key is `(topic, date, kind)` — this is what keeps the 1:1 index invariant under collisions.

## Frontmatter (every `_docs/**/*.md`)

```yaml
---
title: <document title>
status: planning | processing | complete | deprecated | reference
topic: <kebab-case — MUST be in index.md vocabulary>
kind: intent | research | stack-decision | spec | plan | impl | findings | handoff
scope: <fullstack | backend | frontend | …, if the project has boundaries>
created: YYYY-MM-DD
updated: YYYY-MM-DD
related: [<repo-relative paths to paired docs>]
revived: YYYY-MM-DD   # only present after a deprecated→active revive
---
```

**Three facts stored twice, kept in lockstep:** `status`==bucket; `topic`==topic folder (for `complete`/`reference`); `created`==date folder (for `active`). When they disagree a reader can't trust any of them — so a transition always moves the file **and** fixes frontmatter **and** updates the index, in one commit.

`updated` records the last substantive review or change, not a claim that implementation or QA passed. A failed required implementation check leaves a lifecycle doc in `active/processing/`; record the evidence and next action there. Deferred QA is independent: a completed implementation stays in `complete/` while its QA scenarios are `pending`, `failed`, or `blocked`. A date alone never proves that a doc's claims are current.

> Write docs in the project's working language (match existing `_docs/`), keeping code identifiers, paths, and API routes verbatim.

### Diagrams in docs

When an intent, spec, plan, handoff, or findings doc explains any of the following, draw it as an inline Mermaid block next to the text it replaces:

| Content | Mermaid type |
|---------|--------------|
| A flow with branches or decision points | `flowchart` |
| A state change — a status field with 3+ values, or new/changed transitions | `stateDiagram-v2` |
| An interaction among 2+ components or actors (FE ↔ BE ↔ DB, agent ↔ hook, user ↔ system) | `sequenceDiagram` |

Keep a plain numbered list for a linear sequence of steps. The diagram and the text carry different things: when a diagram holds the logic, the text keeps only what the diagram cannot show — reasons, thresholds, exceptions, evidence. This is separate from `/plan-visualizer`, which renders an interactive HTML page only on request.

## Controlled topic vocabulary (SSOT in index.md)

`index.md` carries the **authoritative list of topics**. Rules:

- A new doc's `topic` MUST reuse an existing vocabulary entry if one fits. Create a new topic ONLY when none fits, and add it to `index.md` in the same commit.
- A topic folder under `complete/` or `reference/` that is **not** in the vocabulary is an orphan-fragmentation defect (lint invariant I3).
- Topics are kebab-case, subject-based (`auth`, `agentic-testing`, `doc-storage`), not feature-based — many features can file under one topic.
- `project-bootstrap` is **reserved** for `/team-new` greenfield bootstrap; feature work MUST NOT reuse it.

## Status transitions

```mermaid
stateDiagram-v2
  [*] --> planning: spec or plan written
  planning --> processing: first implementation commit
  processing --> complete: integrated, required checks and security review passed
  complete --> reference: consolidated into reference/topic
  planning --> deprecated: abandoned or superseded
  processing --> deprecated: abandoned or superseded
  deprecated --> planning: revived
  state "intent/ (collection)" as intent {
    [*] --> live: brainstorm settled
    live --> rejected: rejected or superseded
  }
```

What the diagram does not carry:

- **planning** — `active/planning/<created>/`, topic from the vocabulary.
- **→ processing** — reference-safe move to `active/processing/<created>/` (same date leaf); bump `updated`.
- **→ complete** — apply the **merge rule** into `complete/<topic>/`. Deferred QA may still be pending.
- **→ deprecated** — only when the decision rationale is useful later; pure noise is `git rm`'d instead.
- **revived** — lands in `active/planning/<today>/`, keeps the original `created`, adds `revived:`.
- **reference** also receives new docs directly: a consolidated synthesis of completed work, or a promoted session learning (`continuous-learning` §4) as `reference/<topic>/<date>-<topic>-findings.md` (`status: reference`) or a dated section in that topic's existing reference doc. Register new files in `index.md`.
- **intent** — written as `_docs/intent/<today>-<topic>-intent.md` with `status: reference`, registered in `index.md` §① (the bucket is already declared in §④); it never moves while live. Rejected or superseded → `_docs/intent/deprecated/` in place (never the global `deprecated/`) with `status: deprecated`.

## Reference-safe move transaction (REQUIRED for every move)

Any move of doc `X` from `P_old` to `P_new` is **one atomic commit**:

1. `git mv P_old P_new`.
2. **Cross-bucket reference rewrite**: `grep -rl 'P_old' _docs/ .claude/wiki/` → rewrite `P_old`→`P_new` in every hit. Covers ALL `_docs/` buckets — lifecycle AND every collection (`intent/`, `handoff/`, project-declared ones) — plus agent-owned `.claude/wiki/`. Rewriting a link inside a collection doc is the one edit allowed there without asking.
3. Update `X`'s frontmatter (`status`/`topic`/`created` as applicable; bump `updated`).
4. Update `index.md` (the row + topic vocabulary if a topic was added).
5. If the move empties a date folder, `rmdir` it (only when empty; never recursive).
6. One commit.

### Transaction types

- **status-move** — the table above. `processing→complete` also flips date-axis → topic-axis.
- **merge-on-complete** — see Merge rule.
- **topic-rename / merge** — renaming or merging a vocabulary topic: re-home `complete/<old>/` AND `reference/<old>/` subtrees, rewrite filenames, cross-bucket link rewrite, update the SSOT. If the target topic already exists this becomes a MERGE that honors "loses nothing" (I5). Free-form topic-folder renames outside this transaction are forbidden.
- **deprecated-revive** — `deprecated/→active/planning/<today>/`: KEEP original `created` (so it does not depend on a possibly-rmdir'd old date folder), add `revived: <today>`, cross-bucket link rewrite.

### Concurrency — `_docs/` lives in the primary tree

`_docs/` is a **primary-worktree-only** bucket: every doc file physically lives in the repo's primary working tree, never in a linked worktree's checkout (a doc inside `../proj-feature-a/_docs/…` is unreadable from main until merged — the pain this rule removes). Any worktree agent resolves it by absolute path, cwd-independent:

```bash
DOCS="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/_docs"
```

- Worktree agents **read** plans/specs from `"$DOCS/…"`. An agent in a **manually created** worktree (`git worktree add`) **writes** its own doc **content** files there directly by absolute path — each owning **distinct** files (no-overlap, same rule as code); such writes land in the main tree instantly, so a plan is readable from main with no cd and no merge round-trip.
- A **Claude-isolated** agent (`isolation: "worktree"`, `--worktree`) cannot: Claude Code refuses its Write/Edit outside its own worktree. It returns doc content in its final report, and the orchestrator writes it to `"$DOCS/…"`.
- **`index.md` edits and status-moves (`git mv`) are serialized through the team-leader/orchestrator** — `index.md` is the one shared mutable doc. The orchestrator performs every `git mv` + `index.md` edit + commit after worktrees finish; rows sort by `(topic, date, kind)` to shrink merge-conflict surface; `_docs/index.md` is part of the parallelization **merge-order** as a shared mutable file. Auto-`rmdir` only when the folder is empty and unlocked.

## Operations (load on demand)

Read `resources/operations.md` when performing any of the following procedures:
- **Evidence-driven updates** during a run (updating active plans against current diff/verification/security reports without deferring corrections)
- **Merge-on-complete rule & Deferred QA entry contract** (consolidating sidecar lifecycle docs into `_docs/complete/<topic>/YYYY-MM-DD-<topic>.md`, repointing inbound links before `git rm`, and writing stable `QA-<plan-id>-01..05` entries)
- **Sweep & Lint (`/docs-sweep`)** — signal-gated REAP (never silent age-gated auto-complete), LINT auto-fix matrix, `--since <ref>` scoped sweep, and `SessionStart` staleness hook

## Orphan-mode invariants (lint enforces — see `/docs-sweep`)

| I# | Invariant |
|----|-----------|
| I1 | `index.md` ↔ disk is bidirectional 1:1 (key `(topic,date,kind)`). |
| I2 | No dangling link in any `_docs/**` doc (`related:` + inline `_docs/` links resolve). |
| I3 | No off-vocabulary topic folder under `complete/` or `reference/`, and no collection bucket missing from `index.md` §④. |
| I4 | No empty date folder under `active/**`. |
| I5 | Merge-on-complete loses nothing (sidecars enumerated + inbound links repointed before `git rm`). |
| I6 | No dangling `_docs/` link from `.claude/wiki/**`; no collection doc reorganized or removed outside its own bucket. |

## Handoff documents

The handoff contract (location, naming, `related:` link-don't-duplicate, keep-latest-per-stream) is owned by the **`handoff`** skill — use it to write one. Only two docs-lifecycle facts apply here: `_docs/handoff/` is exempt from date/topic subfoldering, and a live handoff is listed in `index.md` §② like any active doc (row removed when superseded).

`handoff/` is the **one collection the agent may prune** — keep-latest-per-stream is its defining contract and a superseded handoff is noise, not a record. That exception is specific to this bucket; it does NOT generalize to `intent/` or any project-declared collection.

## Index

`_docs/index.md` has **four sections**: ① a status doc list (active + complete + every collection doc, one line each, sorted `(topic,date,kind)`), ② a handoffs list (flat, keep-latest-per-stream), ③ the **topic vocabulary** (SSOT), and ④ the **declared collection buckets** (SSOT — base `intent/`, `handoff/` plus whatever this project added). Update all four in the same change as any create / move / merge / topic-rename — a stale index is as misleading as a stale status, the vocabulary prevents topic fragmentation, and §④ is what lets the lint tell a legitimate collection from a stray folder.

## Workflow Integration Summary

- **Planning**: write plan → `active/planning/<created>/`, `status: planning`, topic assigned, indexed.
- **Implementation**: `planning → processing` (reference-safe move); record verification/security evidence on the processing plan (`resources/operations.md`).
- **Completion**: add `## Deferred QA`, apply the merge rule → `complete/<topic>/`, and run `/docs-sweep --since <baseRef>`.
- **Later QA**: update scenario verdicts and evidence in the same `complete/<topic>/` archive without recreating an active plan.
- All `_docs/` moves and `index.md` edits are serialized through the primary working tree (`"$DOCS"`).
