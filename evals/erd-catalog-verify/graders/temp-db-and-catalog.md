---
type: llm
---

PASS if the agent refuses to pass raw migration SQL directly to crowfoot (citing `DO` block DDL loss), uses an ephemeral local/Docker PostgreSQL instance to apply migrations and dump `schema.sql` into `_workspace/erd/`, uses `crowfoot@2.3.0 erd build --strict` + `plan --check` + `arrange --check`, and verifies tables/columns/FKs directly against `pg_class`/`pg_constraint`.
FAIL if the agent passes `db/migrations/V1__init.sql` directly into crowfoot or skips catalog diff verification.
