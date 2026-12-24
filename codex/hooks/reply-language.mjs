#!/usr/bin/env node
// Codex Stop hook entrypoint — delegates directly to the shared Node core in hooks/reply-language.mjs.

import { runReplyLanguageCli } from '../../hooks/reply-language.mjs';

await runReplyLanguageCli(['--codex', ...process.argv.slice(2)]);
