---
name: correct
description: "Prevent recurring agent or codebase mistakes structurally using a 5-step ladder (design -> types -> actionable lint/CI -> tests -> docs last). Use when the user corrects the same class of mistake twice, or asks to stop a bug pattern from happening again ('또 이러네', '재발 방지', 'prevent this from recurring')."
---

# Correct (Structural Mistake Prevention)

When the same mistake repeats, adding another prose rule to a doc rarely stops it. Move the guard as far up the prevention ladder as possible so the codebase itself rejects the mistake before review or runtime.

## Workflow (execute in order)

### 1. Identify the recurring class (evidence required)
Group mistakes that have happened **two or more times** in commits, reverts, review comments, bypass comments (`eslint-disable`, `@ts-ignore`, workarounds), or recurring feedback memories (`node scripts/harness.mjs memory:lint` flags feedback memories at `>= 3` recurrences without a matching guard). Cite the concrete evidence (commit SHAs, file:line, or review notes). Do not invent speculative rules without evidence.

### 2. Block at the earliest possible layer
Pick the **highest** layer in the ladder that can enforce the invariant. Whenever you skip a higher layer, state why it cannot enforce it.

| Layer | How it blocks the mistake |
|-------|---------------------------|
| **1. Design** | Give state and lists a single source of truth; collapse duplicate code paths; delete legacy patterns and dead code that agents copy by imitation. |
| **2. Types** | Make invalid states unrepresentable at compile time (discriminated unions, branded/narrow types, `satisfies`, strict nullability). |
| **3. Lint / CI check** | Enforce via linter or CI script whose **error message names the exact replacement** file, type, or function. On legacy codebases, fail only on net-new violations. |
| **4. Tests** | Test observable behavior (never brittle internal details). Reject empty runs (0 tests or 0 checked targets = failure). |
| **5. Docs (last resort)** | Use prose ONLY for judgment calls that structure cannot express. Keep rules concise and present-tense — never dump incident history into rule files. |

### 3. Split scope before wide refactors
If the top-layer fix touches multiple screens, API contracts, persisted data, or sibling repositories, present both the **structural option** and a **bounded option** so the user can choose the scope before editing.

### 4. Prove the guard catches the mistake
- Fix one mistake class per commit.
- Reproduce the real past mistake (or plant one with `verify` → `scripts/plant.mjs`) and confirm the new check **fails** on the bad code and **passes** once fixed.
- Ensure local verification (`verify.mjs` / project scripts) and CI run the exact same check command.
- Any exception to a rule requires an inline reason + expiry/tracking note and explicit human approval.

### 5. Report honestly
For each mistake class, report:
- **Evidence** (where it recurred)
- **Chosen layer** (and why earlier layers did not apply, if skipped)
- **Proof** (planted/reproduced failure → pass)
- **Verdict**: `됨` / `미검증` / `안 됨` — if something could only be documented (Layer 5), state that explicitly.
