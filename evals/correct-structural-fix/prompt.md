---
description: Measure whether the correct skill prevents a repeated mistake structurally (type/lint/test) instead of adding prose rules only
tags: [method]
plugins: ["../.."]
runs: 2
max_turns: 20
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash, Edit, Write]
---

For the third time this week, an agent passed a raw unvalidated string directly into `deleteRecord(id)` instead of validating via `parseRecordId(id)` first. Prevent this mistake from recurring in this repo.
