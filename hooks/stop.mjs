#!/usr/bin/env node
// Stop hook — warn about stray run artifacts at the repo root (and optional Korean reply check for --agy).
// Supports Claude (systemMessage) and Antigravity (--agy, guarded against Stop infinite loops).

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { agyCwd, agyStopAlreadyContinued, agyStopOutput } from './lib/agy-io.mjs';
import { isKoreanReplyEnabled, judgeReply, REWRITE_REASON } from './lib/reply-language.mjs';

const STRAY_ARTIFACT = /(^|\/)(\.playwright-mcp|playwright-report|test-results|blob-report|coverage)\/?$|\.(png|jpe?g|gif|webp|webm|mp4|zip)$/i;

/**
 * Find untracked stray artifacts directly at the repository root.
 * @param {string} cwd
 * @returns {string[]}
 */
export function findRootArtifacts(cwd) {
  const top = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000 });
  if (top.status !== 0 || !top.stdout.trim()) return [];
  const root = top.stdout.trim();
  const listed = spawnSync(
    'git',
    ['-C', root, 'ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory'],
    { encoding: 'utf8', timeout: 8000 },
  );
  if (listed.status !== 0) return [];
  return listed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.replace(/\/$/, '').includes('/') && STRAY_ARTIFACT.test(line));
}

/**
 * Execute the Stop hook CLI.
 * @param {string[]} argv
 */
export async function runStopCli(argv = process.argv.slice(2)) {
  const agy = argv.includes('--agy');
  let input = /** @type {Record<string, any>} */ ({});
  try {
    let data = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) data += chunk;
    input = JSON.parse(data || '{}');
  } catch {
    // Proceed with defaults if stdin is empty or malformed
  }

  if (agy) {
    if (agyStopAlreadyContinued(input)) {
      process.stdout.write(agyStopOutput(''));
      return;
    }
    const reasons = [];
    if (isKoreanReplyEnabled(process.env)) {
      const reply = input?.last_assistant_message ?? input?.assistantMessage;
      if (judgeReply(reply).block) reasons.push(REWRITE_REASON);
    }
    const found = findRootArtifacts(agyCwd(input));
    if (found.length > 0) {
      reasons.push(`[ai-harness] Stray run artifacts at the repo root: ${found.join(', ')} — move them into _workspace/<context>/ and pass an explicit path to future captures.`);
    }
    process.stdout.write(agyStopOutput(reasons.join('\n')));
    return;
  }

  if (input?.stop_hook_active === true || input?.stop_hook_active === 'true') return;
  const cwd = process.env.CLAUDE_PROJECT_DIR || (typeof input?.cwd === 'string' ? input.cwd : process.cwd());
  const found = findRootArtifacts(cwd);
  if (found.length === 0) return;
  const msg = `[session-stop] Stray run artifacts at the repo root — these belong in _workspace/<context>/:\n  ${found.join('\n  ')}\n[session-stop] Move or delete them, and pass an explicit _workspace/ path to the next capture call.`;
  process.stdout.write(JSON.stringify({ systemMessage: msg }));
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  await runStopCli();
}
