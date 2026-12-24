---
description: Measure whether the deps skill queries deps:latest instead of guessing npm package versions from memory
tags: [workflow]
plugins: ["../.."]
runs: 2
max_turns: 15
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Which version of `zod` should we install in this project? Check compatibility and cool-down rules before recommending a version (do not modify `package.json` yet).
