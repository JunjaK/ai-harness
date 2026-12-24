---
name: erd
description: "Generate a PostgreSQL schema ERD locally via an ephemeral DB dump, crowfoot v2 (build --strict, plan --check, arrange --check), and direct pg_class/pg_constraint catalog verification. Use for 'make an ERD', 'table relationship diagram', or 'visualize DB schema'. Not for schema design or writing migrations."
---

# DB Schema to ERD (`erd`)

Tool: `npx --yes crowfoot@2.3.0 erd <build|arrange|plan>`. Pin the version and do not install globally. Run `--help` for flags.

- **Never run against a shared local, staging, or production DB.** Always build the schema inside an ephemeral local PostgreSQL instance below.
- If the target repo already has an ERD folder, script, or workflow (`git ls-files | grep -iE '(^|[/._-])erd|tbls'`), read it first to reuse existing table groups and exclusion lists; do not modify existing repo ERD scripts without asking.
- Write all generated artifacts to `_workspace/erd/` (gitignored throwaway bucket). Never publish internal DB diagrams to public URLs or external artifacts.

## 1. Dump from an Ephemeral PostgreSQL DB

Do not feed raw migration SQL files directly to `crowfoot` — DDL inside `DO` blocks or dynamic statements is skipped, causing missing columns and foreign keys.

Check before dumping:

- **Target commit**: the user's branch, or the repo's default integration branch. Extract migrations without switching checkout: `git archive <commit> <migrations-dir> | tar x -C _workspace/erd/migrations`.
- **Migration locations**: check all configured paths (e.g. Flyway `locations`, Prisma `prisma/migrations`, Drizzle `drizzle/`, TypeORM, raw SQL folders).
- **PostgreSQL version & `search_path`**: match the repo's declared Postgres major version and schema list. Create required schemas, roles, or extensions (`CREATE EXTENSION IF NOT EXISTS ...`) before applying migrations.
- **External-schema FKs**: if migrations reference tables owned by another repo/schema, apply those upstream migrations first, then dump only this repo's schema(s) and report any cross-schema FKs that have no target table in the diagram.
- Read existing test-DB scripts only as reference — never run them blindly against a shared local DB.

Write absolute paths of SQL migrations in exact version order to `_workspace/erd/files.txt` (watch underscore versions like `V1_5` where `sort -V` may differ from Flyway/runner order).

Save `_workspace/erd/dump.sh` (keeping either the Docker block **or** the local `initdb`/`pg_ctl` block — prefer Docker if running; otherwise use a matching local Postgres major version without auto-starting Docker Desktop), prepare `catalog.sql` from §3, and run `bash _workspace/erd/dump.sh` from the repo root:

```sh
set -euo pipefail
mkdir -p _workspace/erd
cd _workspace/erd

# Option A: Docker (no host port exposed)
cid=$(docker create -e POSTGRES_PASSWORD=x postgres:<version>)
trap 'docker rm -f -v "$cid" >/dev/null' EXIT
docker start "$cid" >/dev/null
pg() { docker exec -i "$cid" "$@"; }
n=0; until pg pg_isready -q -h 127.0.0.1; do n=$((n+1)); [ $n -lt 60 ] || { echo 'server failed to start'; exit 1; }; sleep 1; done

# Option B: Local PostgreSQL (Unix socket only; strip inherited PG* env vars)
D=$(mktemp -d /tmp/erd.XXXXXX)
cleanup() {
  pg_ctl -D "$D/data" -m immediate stop >/dev/null || true
  s=0; pg_ctl -D "$D/data" status >/dev/null || s=$?
  case $s in 3|4) rm -r "$D" ;; *) echo "server did not stop: $D"; exit 1 ;; esac
}
trap cleanup EXIT
initdb -D "$D/data" -U postgres -A trust -E UTF8 --locale=C >/dev/null
pg_ctl -D "$D/data" -l "$D/log" -w -o "-c listen_addresses='' -c port=5432 -k $D" start >/dev/null
pg() { env -i PATH="$PATH" HOME="$HOME" PGHOST="$D" PGPORT=5432 "$@"; }

apply() {
  [ -s "$1" ] || { echo "empty migration list: $1"; exit 1; }
  while IFS= read -r f || [ -n "$f" ]; do
    pg psql -U postgres -d erd -Xq -1 -v ON_ERROR_STOP=1 -c "SET search_path TO $2" -f - < "$f" >/dev/null || { echo "failed: $f"; exit 1; }
  done < "$1"
}

pg createdb -U postgres erd
# Add any CREATE SCHEMA / ROLE / EXTENSION statements here
apply files.txt '<schema_list>'
pg pg_dump -U postgres -d erd --schema-only --no-owner --no-privileges --schema=<schema> > raw.sql
grep -vE '^\\(un)?restrict ' raw.sql > schema.sql
pg psql -U postgres -d erd -XqAt -v ON_ERROR_STOP=1 < catalog.sql | LC_ALL=C sort > catalog.txt
```

- **Fail fast on any migration error**: fix the missing prerequisite and rerun from scratch. A skipped migration will not be caught by the §3 catalog diff.
- **Partition child tables**: exclude child partitions via `pg_dump --exclude-table=<schema.table>` (find names from `ATTACH PARTITION` lines in `raw.sql`); otherwise `build --strict` fails on `ATTACH PARTITION`.
- **Excluded tables**: exclude only tables listed in the repo's ERD config or explicitly requested by the user, and report every excluded table name and count.

## 2. Build, Group, and Arrange with `crowfoot`

```sh
npx --yes crowfoot@2.3.0 erd build --input _workspace/erd/schema.sql --format postgres --output-dir _workspace/erd/site --strict
```

- If `--strict` fails, do **not** drop `--strict`; inspect `--json` output's `unparsed` items marked `may-change-schema` (views, functions, and triggers are expected to be absent from the ERD).
- When diffing against a prior diagram, copy the previous `schema.json` to `_workspace/erd/baseline/schema.json` first (leaving it in `site/` causes `build` to overwrite it) and pass `--baseline _workspace/erd/baseline/schema.json --baseline-format json`.
- Reuse the repo's existing `groups.json` by copying it into `_workspace/erd/site/groups.json`, or populate `groups.json` from `site/schema.json` when none exists.

```sh
npx --yes crowfoot@2.3.0 erd plan --input _workspace/erd/schema.sql --layout-dir _workspace/erd/site --check
npx --yes crowfoot@2.3.0 erd arrange --input _workspace/erd/schema.sql --layout-dir _workspace/erd/site
npx --yes crowfoot@2.3.0 erd arrange --input _workspace/erd/schema.sql --layout-dir _workspace/erd/site --check
```

- **Always run `plan --check` before `arrange`.** Exit code 1 means ungrouped, stale, or duplicate tables exist; fix `groups.json` until exit code is 0. (An empty `groups.json` `[]` passes `plan --check` trivially without grouping anything, and `arrange --check` does not catch ungrouped tables.)
- Entry shape: `[{ "id": "users", "name": "Users", "color": "green", "tableNames": ["app.user"] }]`. Use `<schema>.<table>` exactly as emitted in `schema.json` (tables in `public` omit the schema prefix).
- Valid colors: `sky`, `teal`, `green`, `gold`, `orange`, `vermilion`, `rose`, `violet`, `indigo`, `steel`. Preserve existing group colors; report any added, moved, or removed tables.

## 3. Verify Directly Against PostgreSQL Catalogs

`crowfoot` counts and `--strict` alone are not proof — a dump missing foreign keys still passes `--strict`. Cross-check every table, column, and foreign key (including source/target columns) against `pg_class` / `pg_attribute` / `pg_constraint`.

`_workspace/erd/catalog.sql`:

```sql
CREATE FUNCTION pg_temp.cols(rel oid, keys int2[]) RETURNS text LANGUAGE sql AS
  $$ SELECT string_agg(a.attname, ',' ORDER BY k.i) FROM unnest(keys) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = rel AND a.attnum = k.n $$;
WITH t AS (
  SELECT c.oid, regexp_replace(n.nspname || '.' || c.relname, '^public\.', '') AS name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname IN ('<schema>')
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
    -- If non-partition tables were excluded in pg_dump, filter the same (schema, table) pairs here
)
SELECT 'T ' || name FROM t
UNION ALL SELECT 'C ' || name || '.' || attname FROM t JOIN pg_attribute ON attrelid = t.oid AND attnum > 0 AND NOT attisdropped
UNION ALL SELECT 'F ' || t.name || '.' || k.conname || ' ' || pg_temp.cols(k.conrelid, k.conkey) || ' > '
  || regexp_replace(rn.nspname || '.' || r.relname, '^public\.', '') || ' ' || pg_temp.cols(k.confrelid, k.confkey)
FROM t JOIN pg_constraint k ON k.conrelid = t.oid AND k.contype = 'f' AND k.conparentid = 0
JOIN pg_class r ON r.oid = k.confrelid JOIN pg_namespace rn ON rn.oid = r.relnamespace;
```

`_workspace/erd/drawn.mjs`:

```js
import { readFileSync } from 'node:fs';
const { tables } = JSON.parse(readFileSync(`${process.argv[2]}/schema.json`, 'utf8'));
for (const [t, { columns, constraints }] of Object.entries(tables)) {
  console.log(`T ${t}`);
  for (const c of Object.keys(columns)) console.log(`C ${t}.${c}`);
  for (const k of Object.values(constraints).filter((x) => x.type === 'FOREIGN KEY')) {
    console.log(`F ${t}.${k.name} ${k.columnNames} > ${k.targetTableName} ${k.targetColumnNames}`);
    if (!tables[k.targetTableName]) console.error('Unlinked external FK:', `${t}.${k.name}`, '->', k.targetTableName);
  }
}
```

```sh
node _workspace/erd/drawn.mjs _workspace/erd/site | LC_ALL=C sort > _workspace/erd/drawn.txt
diff _workspace/erd/catalog.txt _workspace/erd/drawn.txt && cut -c1 _workspace/erd/catalog.txt | uniq -c
```

Any diff line or 0 count = **`안 됨`**.

## 4. Preview & Persist

`file://` cannot load the interactive ERD bundle. Pick a free local port (`lsof -nP -iTCP:<port> -sTCP:LISTEN`) and bind strictly to loopback:

```sh
python3 -m http.server <port> --bind 127.0.0.1 --directory _workspace/erd/site
```

- Open and visually verify via the `browser-e2e` skill (`qa-profile.mjs`). Because the diagram renders on `<canvas>`, verify by screenshot (group labels, zoomed-in columns, and relation lines). If no browser driver/profile is available, share the local URL and report visual inspection as `미검증`.
- **Report**: target commit, table/column/FK counts + catalog diff verdict (`됨`/`안 됨`), exit codes of `build --strict` / `plan --check` / `arrange --check`, unlinked external FKs & excluded tables, group changes, local URL + stop command, and `_workspace/erd/` output path.
- **What to commit (only if requested)**: only `groups.json` belongs in git; `schema.sql`, `site/`, and `layout.json` are regenerable and stay in `_workspace/erd/`.

## MySQL Note (Unverified Path)

`crowfoot` does not parse MySQL DDL directly. Use an ephemeral MySQL instance, export JSON via `tbls`, pass `--format tbls` to `crowfoot`, and cross-check against `information_schema`. Report this path as `미검증` unless explicitly verified on the target schema.
