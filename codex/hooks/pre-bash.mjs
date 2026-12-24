#!/usr/bin/env node
// Codex PreToolUse(Bash) hook entrypoint — delegates directly to the shared Node core in hooks/pre-bash.mjs.

import { runPreBashCli } from '../../hooks/pre-bash.mjs';

await runPreBashCli(['--codex', ...process.argv.slice(2)]);
