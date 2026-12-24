#!/usr/bin/env node
// Codex SessionStart hook entrypoint — delegates directly to the shared Node core in hooks/session-start.mjs.

import { runSessionStartCli } from '../../hooks/session-start.mjs';

await runSessionStartCli(['--codex', ...process.argv.slice(2)]);
