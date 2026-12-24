-- AI Harness safe data-change SQL template (PostgreSQL / psql).
-- Enforces all 6 db-runbook guards: env guard, target-count gate, 3-step execution, backup first, post-check, idempotency.
-- Replace all <...> placeholders. Copy target predicates verbatim from verified code/queries (never guess).
--
-- Usage (-v env: local|staging|production; production is executed by a human only):
--   1. analyze (read-only): psql "$DSN" -v env=staging -v expect=123 -v mode=analyze -f this.sql
--   2. dry-run (rollback):  psql "$DSN" -v env=staging -v expect=123 -v mode=dryrun  -f this.sql
--   3. apply   (commit):    psql "$DSN" -v env=staging -v expect=123 -v mode=apply -v commit=1 -f this.sql
--
-- Never embed passwords in DSN or CLI args (use PGPASSWORD env or ~/.pgpass).
-- For MySQL, follow the same order: env guard -> count gate -> backup -> mutate -> post-check -> conditional COMMIT.

\set ON_ERROR_STOP on
\if :{?mode}
\else
  \set mode analyze
\endif
\if :{?commit}
\else
  \set commit 0
\endif
\if :{?env}
\else
  \echo 'ERROR: -v env=<local|staging|production> is required'
  \quit
\endif
\if :{?expect}
\else
  \echo 'ERROR: -v expect=N (expected affected row count) is required'
  \quit
\endif

-- 1. Environment guard: abort unless current_database() matches -v env
SELECT current_database() = CASE :'env'
         WHEN 'local' THEN '<local_db_name>'
         WHEN 'staging' THEN '<staging_db_name>'
         WHEN 'production' THEN '<production_db_name>'
       END AS env_ok,
       current_database() AS db \gset
\if :env_ok
\else
  \echo 'ERROR: env guard mismatch — connected DB' :'db' 'does not match env=' :'env'
  \quit
\endif

BEGIN;

-- 2. Target row-count gate: abort before touching any row if actual != expect
SELECT count(*) AS target FROM <target_table> WHERE <target_predicate> \gset
\echo 'Target rows:' :target '/ expected:' :expect
SELECT :target = :expect AS count_ok \gset
\if :count_ok
\else
  \echo 'ERROR: target count mismatch — re-measure baseline from current DB dump'
  ROLLBACK;
  \quit
\endif

-- 3-1. Analyze (read-only): preview sample rows and roll back
SELECT :'mode' = 'analyze' AS analyze_only \gset
\if :analyze_only
  SELECT * FROM <target_table> WHERE <target_predicate> LIMIT 20;
  ROLLBACK;
  \quit
\endif

-- 4. Backup first: verify backed-up row count equals expect (reuse this exact table name in rollback SQL)
CREATE TABLE <target_table>_bak_<YYYYMMDD> AS
SELECT * FROM <target_table> WHERE <target_predicate>;
SELECT count(*) AS backed FROM <target_table>_bak_<YYYYMMDD> \gset
SELECT :backed = :expect AS backup_ok \gset
\if :backup_ok
\else
  \echo 'ERROR: backup row count' :backed 'does not match expected' :expect
  ROLLBACK;
  \quit
\endif

-- 3-2 / 3-3. Apply mutation
UPDATE <target_table>
   SET <column_updates>
 WHERE <target_predicate>;

-- 5. Post-check: abort commit unless remaining target rows equal 0
SELECT count(*) AS remaining FROM <target_table> WHERE <target_predicate> \gset
\echo 'Post-check remaining target rows:' :remaining '(expected 0)'
SELECT :remaining = 0 AS post_ok \gset
\if :post_ok
\else
  \echo 'ERROR: post-check failed — rolling back'
  ROLLBACK;
  \quit
\endif

-- 6. Idempotency & conditional commit (re-run with mode=analyze -v expect=0 to re-verify)
SELECT :'mode' = 'apply' AND :commit = 1 AS do_commit \gset
\if :do_commit
  COMMIT;
  \echo 'OK: COMMIT succeeded'
\else
  ROLLBACK;
  \echo 'OK: dry-run passed post-check and rolled back'
\endif

-- Rollback SQL (human-executed after verification if revert is needed):
--   UPDATE <target_table> t
--      SET <column> = b.<column>
--     FROM <target_table>_bak_<YYYYMMDD> b
--    WHERE t.<pk> = b.<pk>;
-- Drop <target_table>_bak_<YYYYMMDD> only after observation window (tracked in runbook follow-ups).
