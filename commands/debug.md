---
description: "Debug — solo systematic debug of a bug / test failure / unexpected behavior under the Iron Law (root cause before any fix); layers the TS/LSP debug skill for TypeScript targets, escalates to /team when it turns Fundamental. The non-team-workflow debugging entry point."
---

# Debug

The **solo, direct** entry point for debugging — a deterministic way to force the systematic methodology on a specific bug instead of relying on description auto-trigger (the known undertriggering failure). This is the general-case counterpart to the team pipeline's Phase 3-4 debugging: no planning ceremony, no architects, just root-cause-first investigation. When the bug outgrows solo scope, it hands off **up** to `/team` rather than grinding.

## Usage

```
/debug <symptom>   # systematic debug on the described bug / failing test / unexpected behavior
/debug             # debug the current failure in context (last error · failing test · recent diff)
```

## What It Does

Follow the method below under the **Iron Law — no fix until the root cause is confirmed by evidence**. For TypeScript targets, also load the harness `debug` skill's LSP patterns. The method is harness-owned and needs no other plugin.

1. **Frame — no fix yet.** Capture the symptom (from `<symptom>` or context: last error, failing test, recent diff). Establish reproduction; if not reproducible after 3 attempts → request repro steps, do not guess.
2. **Route by stack.** TS/JS target → also load the `debug` skill (`goToDefinition` / `findReferences` / `incomingCalls`, structural traps); non-TS → the native checker from project-profile `stack.md`.
3. **Investigate (Phase 1-2).** Read errors completely, check recent changes (`git diff`), instrument component boundaries in multi-layer systems, trace the bad value **backward** to its origin, find a working reference and list every difference.
   - **Regression localization**: if the behavior used to work, run `git bisect` (with a fast repro command or test) to pin the exact introducing commit instead of guessing through history.
   - **Check other branches for an existing fix**: before re-solving a bug from scratch, search other branches and recent commits (`git log --all --grep=<keyword>` / `git branch -a`) to confirm a fix does not already exist elsewhere.
4. **Hypothesize + test (Phase 3).** One hypothesis stated as "X is root cause because Y" → smallest possible change → one variable at a time. Fails → new hypothesis, never stack fixes.
5. **Fix + verify (Phase 4).** In order, no skipping:
   - **Failing test first** — write the test that reproduces the bug and watch it FAIL before touching the fix. A test written after the fix proves nothing.
   - **Single root-cause fix** — no "while I'm here". Guard at the shared function every caller routes through, not at the one path the report named.
   - **Same-pattern sweep (after root-cause fix)** — grep for every other instance of the same bug pattern across duplicated code, sibling components/modules, other locale/i18n files, and sibling repositories (in multi-repo workspaces) so fixing one copy does not leave identical bugs behind.
   - **Verify by running, not by claiming** — the failing test now passes AND the `verify` skill (`scripts/verify.mjs`, steps in project-profile `verify.json`) reports no `안 됨` step; cite its block. Report `됐다 / 됐는데 미검증 / 안 됨` distinctly; never log unverified as done.
   - **A network 200 / green UI is not proof** — where the change touches data, confirm DB-level persistence (the value survives a refresh).
   - **App (mobile) targets verify on a booted simulator/emulator**, never by inspection. iOS simulator is **macOS only**; Android emulator runs on macOS and Windows — so on Windows an iOS fix is **미검증**, not fixed, and MUST NOT be inferred from Android. Say which device the run used.
   - Full gate sequence + baseline-vs-net-new rules: `reference/verification-loop.md`.
6. **Escalate at the boundary (see below).** When the bug crosses solo scope, STOP and route up.

**Red flags — you are guessing, not investigating.** Stop and go back to step 3 when you notice any of these:
- Proposing a fix before the bug reproduces, or before reading the whole error and stack trace.
- "Let me just try X" with no hypothesis written as "X is root cause because Y".
- Changing two things at once, or stacking a new fix on a failed one without reverting it.
- "It's probably Y" with no observation behind it.
- Skipping the failing test because the fix "is obvious".
- Guarding only the call site the report named while other callers take the same path.
- Each fix surfaces a new problem somewhere else — that is the architectural signal; escalate (Boundary).

Effort: start `xhigh`; escalate `/effort max` only after `xhigh` fails twice on the **same** bug.

## Boundary — solo `/debug` vs `/team`

`/debug` owns the direct, single-thread bug hunt. It MUST STOP and escalate when the issue is **Fundamental**, not solo:

- **3+ fixes failed**, or each fix reveals a new problem elsewhere → architectural, not a failed hypothesis → `/team`.
- **Root cause spans 3+ modules**, or needs an **API / backend contract change** not already planned → `/team` (or `contract-sync` if it's a generated-client drift).
- **Cross-cutting** (API + UI + state together) → `/team`.
- **prd/stg data or destructive DB op** implicated → STOP; assistant writes SQL + local dry-run + verify queries only, **human executes** (never autonomous on production data).

A trivial one-line mechanical bug (typo, obvious off-by-one) doesn't need `/debug` — just fix it. Reach for `/debug` the moment you'd otherwise start guessing.

## On Completion

Report with the three-way honesty distinction — **fixed / fixed-but-unverified / not fixed** are different states and MUST NOT be collapsed:

```
🐛 DEBUG <symptom>
Root cause: <one-line, file:line>  |  UNVERIFIED — <why not pinned>
Fix:        <what changed, file:line>  |  none (escalated)
Verified:   <test/build green · DB-persistence evidence>  |  NOT VERIFIED (smoke 미실시)
Status:     fixed · fixed-unverified · escalated→/team · not-reproduced
```

## Related

- `debug` skill (harness) — the TS/LSP-accelerated layer loaded for TypeScript targets
- `reference/verification-loop.md` — confirm the fix before claiming success (no self-report trust)
- `/team` · `/team-run` — escalation target when the bug is a Fundamental Issue (cross-cutting / 3+ modules / BE change)

ARGUMENTS: $ARGUMENTS
