#!/usr/bin/env node
// Stop hook (opt-in via korean_reply / AI_HARNESS_KOREAN_REPLY):
// Sends an English final reply back once for Korean rewrite across Claude, Codex (--codex), and Antigravity (--agy).

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { decide, judgeReply, REWRITE_REASON } from './lib/reply-language.mjs';

export { decide, judgeReply, REWRITE_REASON };

/**
 * Execute the reply-language Stop hook CLI.
 * @param {string[]} argv
 */
export async function runReplyLanguageCli(argv = process.argv.slice(2)) {
  const agy = argv.includes('--agy');
  let input = {};
  try {
    let data = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) data += chunk;
    input = JSON.parse(data || '{}');
  } catch {
    if (agy) process.stdout.write('{}');
    return;
  }
  const out = decide(input, process.env, { agy });
  if (out) process.stdout.write(out);
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  await runReplyLanguageCli();
}
