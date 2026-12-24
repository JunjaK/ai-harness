---
topic: <topic>
kind: plan
status: planning
created: YYYY-MM-DD
updated: YYYY-MM-DD
---

# <Task Name> — Production DB Execution Runbook

> **Production execution is performed by a human.** Code deployment does not mutate existing data.
> Verify every pre-gate below before starting. Run one step at a time, compare actual output against expected values, and stop immediately on any mismatch.

## 0. Scope & Slices

| Slice | Target | Reason | Expected Rows (Baseline) |
|---|---|---|---|
| A | `<schema.table>` | `<why this data changes>` | `<N>` |

- Slice order dependency (one line): `<e.g., Slice A creates rows consumed by Slice B, so A -> B>`

## 1. Pre-Gates (all must pass before starting)

| # | Gate | Verification Method | Status |
|---|---|---|---|
| G1 | Prerequisite code deployed | `git merge-base --is-ancestor <sha> origin/<deploy-branch>` + verify deployed version | [ ] |
| G2 | Schema migrations applied | `git ls-tree` confirms migration tracked + migration tool status check | [ ] |
| G3 | Local rehearsal passed | Baseline table below filled with local run counts | [ ] |
| G4 | Staging rehearsal passed (if applicable) | Counts match expected behavior | [ ] |
| G5 | Role permissions & backup space verified | `dryrun` passed using the same DB role as production | [ ] |

## 2. Baseline Counts

Record the exact dump/snapshot timestamp used to measure baselines. Re-measure if the dump changes.

| Metric | Local (dump YYYY-MM-DD HH:MM) | Staging | Production Expected |
|---|---|---|---|
| Slice A target count | | | |

## 3. Slice A — `<Slice Title>`

### 3-1. Analyze (read-only)
```sh
psql "$DSN" -v env=production -v expect=<N> -v mode=analyze -f <script-path>
```
Expected: `Target rows: <N> / expected: <N>`

### 3-2. Dry-run (mutate + post-check + rollback)
```sh
psql "$DSN" -v env=production -v expect=<N> -v mode=dryrun -f <script-path>
```
Expected: `Post-check remaining target rows: 0 (expected 0)` and `OK: dry-run passed post-check and rolled back`

### 3-3. Apply (commit)
```sh
psql "$DSN" -v env=production -v expect=<N> -v mode=apply -v commit=1 -f <script-path>
```
Expected: `OK: COMMIT succeeded`, backup table `<target_table>_bak_<YYYYMMDD>` contains `<N>` rows.

### 3-4. Post-Verification (direct DB query)
```sql
SELECT count(*) FROM <target_table> WHERE <post_condition>;
```
Expected (at Slice A completion): `<exact expected count/value>`

### 3-5. Rollback
Verified backup table name matches `CREATE TABLE` in `<script-path>`:
```sql
UPDATE <target_table> t
   SET <column> = b.<column>
  FROM <target_table>_bak_<YYYYMMDD> b
 WHERE t.<pk> = b.<pk>;
```

## 4. Execution Log

| Environment | Timestamp | Executor | Result (Expected vs Actual) | Evidence |
|---|---|---|---|---|
| local | | agent | | |
| staging | | | | |
| production | | human | | |

## 5. Follow-Ups

- [ ] Drop backup table `<target_table>_bak_<YYYYMMDD>` after observation window (human-executed)
- [ ] Re-verify persisted state on next backup/dump or direct read query
- [ ] Archive completed runbook to `_docs/complete/` and promote reusable pitfalls to `_docs/reference/`
