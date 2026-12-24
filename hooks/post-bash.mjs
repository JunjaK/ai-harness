#!/usr/bin/env node
// Non-blocking PostToolUse(Bash / agy run_command) hook for package install advisories.
// Compares newly installed npm packages against deps-latest cache/registry and silently passes through offline or on errors.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DEFAULT_CACHE_DIR, findInstalls, installNotice, lookup, packageRootOf } from '../scripts/lib/deps-latest.mjs';
import { parseVersion } from '../scripts/lib/semver-lite.mjs';
import { agyCommand, agyCwd } from './lib/agy-io.mjs';

const INSTALL_LIMIT = 5;
const HOOK_TIMEOUT_MS = 3000;

/**
 * Check explicitly named installed packages against deps-latest cache/registry. Never throws.
 * @param {string} command
 * @param {string} cwd
 * @param {{ fetch?: import('../scripts/lib/deps-latest.mjs').Fetch, now?: number, registry?: string, cacheDir?: string | null, timeout?: number }} [options]
 * @returns {Promise<string[]>}
 */
export async function installNotes(
  command,
  cwd,
  {
    fetch,
    now,
    registry = process.env.HARNESS_NPM_REGISTRY || undefined,
    cacheDir = DEFAULT_CACHE_DIR,
    timeout = HOOK_TIMEOUT_MS,
  } = {},
) {
  try {
    const installs = findInstalls(command).slice(0, INSTALL_LIMIT);
    if (installs.length === 0) return [];
    const root = packageRootOf(cwd) ?? undefined;
    const results = await Promise.all(
      installs.map(({ name, spec }) =>
        lookup(name, {
          root,
          current: spec && parseVersion(spec) ? spec : undefined,
          fetch,
          now,
          registry,
          cacheDir,
          timeout,
        }),
      ),
    );
    return results.flatMap((result) => installNotice(result) ?? []);
  } catch {
    return [];
  }
}

/**
 * Evaluate a PostToolUse payload for Claude or Antigravity (`agy`). Always non-blocking.
 * @param {any} input
 * @param {{ agy?: boolean, fetch?: import('../scripts/lib/deps-latest.mjs').Fetch, now?: number, registry?: string, cacheDir?: string | null, timeout?: number }} [options]
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
export async function handlePostBash(input, { agy = false, fetch, now, registry, cacheDir = DEFAULT_CACHE_DIR, timeout = HOOK_TIMEOUT_MS } = {}) {
  if (!input || typeof input !== 'object') {
    return { stdout: agy ? '{}' : '', stderr: '' };
  }
  if (agy) {
    const command = agyCommand(input);
    if (typeof command !== 'string' || input.error) return { stdout: '{}', stderr: '' };
    const notes = await installNotes(command, agyCwd(input), { fetch, now, registry, cacheDir, timeout });
    return { stdout: '{}', stderr: notes.length > 0 ? `[ai-harness] ${notes.join(' / ')}\n` : '' };
  }
  const command = input.tool_name === 'Bash' ? input.tool_input?.command : undefined;
  if (typeof command !== 'string') return { stdout: '', stderr: '' };
  if (input.tool_response?.exit_code !== undefined && input.tool_response.exit_code !== 0) {
    return { stdout: '', stderr: '' };
  }
  const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd : process.cwd();
  const notes = await installNotes(command, cwd, { fetch, now, registry, cacheDir, timeout });
  if (notes.length === 0) return { stdout: '', stderr: '' };
  const payload = {
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: `[ai-harness] ${notes.join(' / ')}`,
    },
  };
  return { stdout: JSON.stringify(payload), stderr: '' };
}

async function readStdin() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

/** @param {string[]} [argv] */
export async function runPostBashCli(argv = process.argv.slice(2)) {
  const agy = argv.includes('--agy');
  let input = null;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    if (agy) process.stdout.write('{}');
    return;
  }
  const { stdout, stderr } = await handlePostBash(input, { agy });
  if (stderr) process.stderr.write(stderr);
  if (stdout) process.stdout.write(stdout);
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  await runPostBashCli();
}
