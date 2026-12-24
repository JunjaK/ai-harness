# AI Harness in Codex

This repository contains two separate adapters. Keep the Claude Code files in
`commands/`, `agents/`, `skills/`, `hooks/`, and `.claude-plugin/` working when
changing the Codex adapter.

For Codex work on this repository, use the repository skills in
`.agents/skills/`. The four supported entry points are `$harness-init`,
`$harness-team`, `$harness-debug`, and `$harness-relay`. Their instructions are self-contained;
do not execute Claude's `Agent()`, `Skill()`, `Workflow`, or slash-command syntax.

Check `git status` before editing. Preserve other sessions' changes. Edit only
the paths needed for the request and verify the result. Do not write to user
level `~/.codex` or `~/.agents` configuration from this repository.

The Codex plugin packages the repository root (`path: "./"` in
`.agents/plugins/marketplace.json`) with its manifest at
`.codex-plugin/plugin.json`. Repository skill links in `.agents/skills/` point
to `codex/skills/`. Codex hooks are registered in `codex/hooks.json` and call
the shared Node.js entrypoints in `hooks/` directly (`--codex`), separate from
Claude's `hooks/hooks.json`. A target project does not inherit this file merely
by installing the plugin; the bundled skills carry their own rules.
