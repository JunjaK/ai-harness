---
name: db-runbook
description: "Safe data-changing SQL scripts (backfills, seeds, data fixes) and manual production execution runbooks. Enforces 6 SQL safety guards (env guard, row-count gate, 3-step analyze/dry-run/apply, backup first, post-check, idempotency) and human-executed production runbooks. Use for backfill, data fix, seed, or DB runbook tasks. Not for schema migration authoring."
---

# DB Data-Change Script & Runbook (`db-runbook`)

Data changes are separate from code deployment. **A deployment pipeline does not mutate existing data.** Even when CI/CD reports `success`, a backfill has not run unless executed explicitly — state this sentence in every runbook and PR body.

Templates live beside this skill:
- `resources/db-script.sql` — PostgreSQL (`psql`) 6-guard data-change SQL template
- `resources/runbook.md` — slice-based manual execution runbook template

## Execution Permission Boundary

| Environment | Executor | Agent Responsibility |
|---|---|---|
| `local` | Agent | Run all steps end-to-end on local/ephemeral DB to establish baseline counts. Announce before modifying a shared local DB or use an isolated schema. |
| `staging` | Agent (with confirmation) or Human | Rehearse the exact script (`analyze` → `dryrun` → `apply`), compare counts against local baseline, and report expected vs actual counts. |
| `production` | **Human only** | Never connect directly to production DB. Hand commands one step at a time, compare pasted output line-by-line against the expected table, and stop immediately on any mismatch. Inspect production state only via a human-provided sanitized local dump. |

- **Secrets hygiene**: never put DB passwords in DSNs, command arguments, logs, or docs — pass credentials via `PGPASSWORD` env / `.pgpass` / password-manager pipe only.
- **Shared infra**: never auto-open tunnels or start remote/cloud infra; ask the user to open any required tunnel and check that the local port is listening first.

## 6 Mandatory SQL Safety Guards (`resources/db-script.sql`)

1. **Environment guard**: check `current_database()` (and schema/host if needed) against `-v env=<local|staging|production>` and abort on mismatch.
2. **Target row-count gate**: compare actual matching row count against `-v expect=N`; if they differ, `ROLLBACK` immediately without touching any row (catches stale dumps or drifted predicates).
3. **3-step execution**:
   - `analyze` (read-only preview of affected rows, then `ROLLBACK`)
   - `dryrun` (creates backup, runs mutation + post-check, then `ROLLBACK`)
   - `apply` with `-v commit=1` (commits only when all guards and post-checks pass)
4. **Backup first**: materialize `<table_bak_YYYYMMDD>` before updating/deleting and verify backup row count equals `expect`.
5. **Post-check inside transaction**: run verification `SELECT` after the mutation; if remaining target rows `!= 0` (or invariant fails), `ROLLBACK` instead of `COMMIT`.
6. **Idempotency**: re-running after apply yields `0` target rows (so `mode=analyze -v expect=0` doubles as post-verification).

### Common Pitfalls

- Non-superuser roles may lack permission to create `TEMP` tables or tables in the default schema — test `dryrun` with the exact role used in staging/production.
- Never guess enum codes, status strings, or predicate logic — copy classification predicates verbatim from the application code or verified query.
- If asked to run an existing script that commits unconditionally without a dry-run or count gate, warn the user before executing.

## Manual Production Runbook (`resources/runbook.md`)

Save active runbooks under `_docs/active/planning/YYYY-MM-DD-<slug>-runbook.md` (following `docs-lifecycle`), and archive to `_docs/complete/` once completed; promote reusable procedures/gotchas to `_docs/reference/`.

- Split work into independently runnable **slices** (`A`, `B`, `C`, ...) and state inter-slice order dependencies in one line (e.g., "`A` creates rows consumed by `B`, so `A → B`").
- Every slice specifies: what & why → pre-gates (`G1`, ...) → baseline (with dump timestamp) → 3-step `psql` commands → post-check SQL → exact rollback SQL.
- Verify migration deployment both before merge (`git ls-tree` confirms the migration file is tracked) and after deploy (migration runner status, e.g. `flyway info` / `prisma migrate status`).

## Pre-Execution Runbook Audit

Before running any runbook (yours or someone else's), verify these 5 items:

| Check | How |
|---|---|
| Backup table name | Match rollback SQL table name against the exact `CREATE TABLE` name in the script |
| Baseline dump freshness | Confirm dump date; re-measure baselines if a newer dump exists |
| Pre-gate status | Confirm prerequisite PRs/commits are actually merged (`git merge-base --is-ancestor`) |
| Slice order dependency | Verify whether reordering slices changes results |
| Post-check point-in-time | Confirm expected counts reflect that specific slice, not a later slice |

## Reporting

Report every slice as **`됨` / `미검증` / `안 됨`** with **expected vs actual row counts**. An HTTP `200` or deployment `success` log is not evidence — re-queried DB state is the evidence.
