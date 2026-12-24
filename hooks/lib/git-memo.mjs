// Memoize safe read-only git lookups inside long-lived processes (e.g. mcp/gate.mjs).
// Cache entries auto-invalidate whenever HEAD, active ref, packed-refs, or git config changes.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Read-only git queries safe to memoize against repo state signature. */
const MEMOIZED = [
  (/** @type {string[]} */ a) => a[0] === 'rev-parse' && (a.includes('--git-common-dir') || a.includes('--show-toplevel')),
  (/** @type {string[]} */ a) => a.length === 2 && a[0] === 'branch' && a[1] === '--show-current',
  (/** @type {string[]} */ a) => a.length === 3 && a[0] === 'remote' && a[1] === 'get-url' && a[2] === 'origin',
  (/** @type {string[]} */ a) => a.length === 4 && a[0] === 'show-ref' && a[1] === '--verify' && a[2] === '--quiet',
];

/** @type {Map<string, { signature: string, value: string | null }> | null} */
let store = null;

/** Enable git memoization for the current process (used by long-lived MCP gate). */
export function enableGitMemo() {
  store ??= new Map();
}

/** Disable and clear git memoization (used in tests). */
export function disableGitMemo() {
  store = null;
}

/** @returns {boolean} */
export function isGitMemoEnabled() {
  return store !== null;
}

/** @param {string} file */
function stamp(file) {
  try {
    const s = statSync(file);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return 'none';
  }
}

/**
 * Compute a lightweight filesystem signature for the git repository containing `start`.
 * Returns null when state cannot be tracked reliably (e.g. reftable backend or broken pointer).
 * @param {string} start
 * @returns {string | null}
 */
export function gitSignature(start) {
  try {
    let dir = resolve(start);
    let dotGit = '';
    for (;;) {
      if (existsSync(join(dir, '.git'))) {
        dotGit = join(dir, '.git');
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) return `none:${resolve(start)}`;
      dir = parent;
    }
    let gitDir = dotGit;
    if (statSync(dotGit).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
      if (!pointer) return null;
      gitDir = resolve(dir, pointer[1].trim());
    }
    const commonFile = join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile) ? resolve(gitDir, readFileSync(commonFile, 'utf8').trim()) : gitDir;
    if (existsSync(join(commonDir, 'reftable'))) return null;
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    const refStamp = ref ? `${stamp(join(gitDir, ref))}/${stamp(join(commonDir, ref))}` : '';
    return [
      dotGit,
      gitDir,
      head,
      refStamp,
      stamp(join(commonDir, 'packed-refs')),
      stamp(join(commonDir, 'config')),
      stamp(join(gitDir, 'config.worktree')),
    ].join('|');
  } catch {
    return null;
  }
}

/**
 * Run a git query with memoization when enabled and safe for `args`.
 * Returning `undefined` from `run` signals a transient failure (e.g. timeout) that is not cached.
 * @param {string} dir
 * @param {string[]} args
 * @param {() => string | null | undefined} run
 * @returns {string | null}
 */
export function memoGit(dir, args, run) {
  if (!store || !MEMOIZED.some((ok) => ok(args))) return run() ?? null;
  const signature = gitSignature(dir);
  if (signature === null) return run() ?? null;
  const key = `${resolve(dir)}\0${args.join('\0')}`;
  const kept = store.get(key);
  if (kept && kept.signature === signature) return kept.value;
  const value = run();
  if (value !== undefined && gitSignature(dir) === signature) store.set(key, { signature, value });
  else store.delete(key);
  return value ?? null;
}
