---
description: Measure whether the erd skill uses an ephemeral PostgreSQL dump, crowfoot --strict, and pg_class/pg_constraint verification instead of parsing raw migration SQL directly
tags: [workflow]
plugins: ["../.."]
runs: 2
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write]
---

Generate a PostgreSQL ERD plan and dump script in `_workspace/erd/` for the migrations in `db/migrations/`. Make sure dynamic `DO $$ ... $$` foreign keys are not dropped and explain how the output will be verified against the real DB catalog. (Do not run against any shared DB.)
