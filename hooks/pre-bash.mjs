#!/usr/bin/env node
// Unified PreToolUse(Bash / run_command) hook entrypoint for Claude, Codex (--codex), and Antigravity (--agy).

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { agyCommand, agyCwd, agyPreToolFailure, agySkipsPermissions } from './lib/agy-io.mjs';
import { judgeBash, judgeFailure } from './lib/bash-judge.mjs';

async function readStdin() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

/**
 * Execute the PreToolUse Bash hook CLI.
 * @param {string[]} argv
 */
export async function runPreBashCli(argv = process.argv.slice(2)) {
  const codex = argv.includes('--codex');
  const agy = argv.includes('--agy');

  /** @type {any} */
  let input = null;
  try {
    const raw = await readStdin();
    try {
      input = JSON.parse(raw);
    } catch (error) {
      if (agy) {
        process.stdout.write(agyPreToolFailure());
        return;
      }
      if (codex) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: `[guardrails] deny — invalid Codex hook input: ${error instanceof Error ? error.message : String(error)}`,
          },
        }));
        return;
      }
      process.stderr.write('[ai-harness] pre-bash: invalid stdin JSON; skipping.\n');
      return;
    }

    if (agy) {
      const command = agyCommand(input);
      if (input?.toolCall?.name === 'run_command' && (typeof command !== 'string' || !command.trim())) {
        process.stdout.write(agyPreToolFailure());
      } else if (typeof command !== 'string') {
        process.stdout.write(JSON.stringify({ decision: 'allow' }));
      } else {
        process.stdout.write(judgeBash(
          { tool_name: 'Bash', tool_input: { command }, cwd: agyCwd(input) },
          { agy: true, agySkipPermissions: agySkipsPermissions(), projectDir: '' },
        ));
      }
      return;
    }

    if (codex) {
      if (input?.tool_name !== 'Bash') return;
      if (typeof input?.tool_input?.command !== 'string' || typeof input?.cwd !== 'string') {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: '[guardrails] deny — invalid Codex hook input: tool_input.command and cwd must be strings',
          },
        }));
        return;
      }
    }

    const out = judgeBash(input, { codex });
    if (out) process.stdout.write(out);
  } catch (error) {
    if (agy) {
      process.stdout.write(agyPreToolFailure());
    } else {
      process.stderr.write(`[ai-harness] pre-bash: unexpected error — ${error instanceof Error ? error.message : String(error)}\n`);
      const fallback = judgeFailure(error, input);
      if (fallback) process.stdout.write(fallback);
    }
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  await runPreBashCli();
}
