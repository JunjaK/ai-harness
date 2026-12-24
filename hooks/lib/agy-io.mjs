// Antigravity (agy) hook I/O adapters matching strict protojson schema fields.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const AGY_BIN = /(^|\/)agy$/;
const WRAPPER_SHELL = /(^|\/)(sh|bash|zsh|dash)$/;

/**
 * Read parent PID and command line via `ps`.
 * @param {number} pid
 * @returns {{ ppid: number, args: string } | null}
 */
function defaultReadProcess(pid) {
  const r = spawnSync('ps', ['-o', 'ppid=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
  if (r.status !== 0) return null;
  const line = r.stdout.trim();
  const match = /^(\d+)\s+(.+)$/.exec(line);
  if (!match) return null;
  return { ppid: Number(match[1]), args: match[2].trim() };
}

/**
 * Read a settings file. Returns undefined if missing, null on read error.
 * @param {string} path
 * @returns {string | null | undefined}
 */
function defaultReadSettings(path) {
  if (!existsSync(path)) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Check whether `--settings` in the agy command line enables always-proceed or is unreadable.
 * @param {string} args
 * @param {(path: string) => string | null | undefined} readSettings
 */
function settingsArgSkips(args, readSettings) {
  if (/always-proceed/i.test(args)) return true;
  for (const match of args.matchAll(/(?:^|\s)--settings(?:=|\s+)(\S+)/g)) {
    const rawArg = match[1].replace(/^['"]|['"]$/g, '');
    if (rawArg.startsWith('{')) continue;
    const content = readSettings(rawArg);
    if (typeof content !== 'string') return true;
    try {
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object' || parsed.toolPermission === 'always-proceed') return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Detect whether the current agy session skips confirmation prompts (`--dangerously-skip-permissions`
 * or `toolPermission: "always-proceed"`). Fails safe to `true` when undetermined.
 * @param {{
 *   platform?: NodeJS.Platform,
 *   ppid?: number,
 *   home?: string,
 *   readProcess?: (pid: number) => { ppid: number, args: string } | null,
 *   readSettings?: (path: string) => string | null | undefined,
 * }} [o]
 * @returns {boolean}
 */
export function agySkipsPermissions({
  platform = process.platform,
  ppid = process.ppid,
  home = homedir(),
  readProcess = defaultReadProcess,
  readSettings = defaultReadSettings,
} = {}) {
  if (platform === 'win32') return true;
  if (!Number.isInteger(ppid) || ppid <= 1) return true;
  let info = readProcess(ppid);
  if (!info || !info.args) return true;
  let first = info.args.split(/\s+/)[0] ?? '';
  if (WRAPPER_SHELL.test(first) && Number.isInteger(info.ppid) && info.ppid > 1) {
    info = readProcess(info.ppid);
    if (!info || !info.args) return true;
    first = info.args.split(/\s+/)[0] ?? '';
  }
  if (!AGY_BIN.test(first)) return true;
  if (/(^|\s)--dangerously-skip-permissions(\s|$)/.test(info.args)) return true;
  if (settingsArgSkips(info.args, readSettings)) return true;

  const settingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json');
  const raw = readSettings(settingsPath);
  if (raw === undefined) return false;
  if (raw === null) return true;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return true;
    return parsed.toolPermission === 'always-proceed';
  } catch {
    return true;
  }
}

/**
 * Resolve working directory from an agy hook payload without reading CLAUDE_PROJECT_DIR.
 * @param {any} input
 * @returns {string}
 */
export function agyCwd(input) {
  if (typeof input?.cwd === 'string' && input.cwd.trim()) return input.cwd;
  if (Array.isArray(input?.workspacePaths) && typeof input.workspacePaths[0] === 'string' && input.workspacePaths[0].trim()) {
    return input.workspacePaths[0];
  }
  return process.cwd();
}

/**
 * Extract the command string from an agy `run_command` PreToolUse payload.
 * @param {any} input
 * @returns {string | undefined}
 */
export function agyCommand(input) {
  if (input?.toolCall?.name !== 'run_command') return undefined;
  return typeof input?.toolCall?.args?.CommandLine === 'string' ? input.toolCall.args.CommandLine : undefined;
}

/**
 * Convert a bash-judge verdict to agy PreToolUse JSON. Maps `ask` to `force_ask` to prevent cache bypass.
 * @param {{ decision: 'deny' | 'ask', reason: string } | null} verdict
 * @param {string[]} [warnings]
 * @returns {string}
 */
export function agyPreToolOutput(verdict, warnings = []) {
  if (!verdict) return JSON.stringify({ decision: 'allow' });
  const decision = verdict.decision === 'ask' ? 'force_ask' : 'deny';
  const reason = warnings.length > 0 ? `${verdict.reason} (${warnings.join(' / ')})` : verdict.reason;
  return JSON.stringify({ decision, reason });
}

/**
 * Fail-closed agy PreToolUse response that never leaks secrets or raw commands.
 * @returns {string}
 */
export function agyPreToolFailure() {
  return JSON.stringify({
    decision: 'deny',
    reason: '[ai-harness] Command guard check failed. Verify the input, guardrails config, and runtime environment before retrying.',
  });
}

/**
 * Build agy SessionStart JSON payload for injecting system context.
 * @param {string} text
 * @returns {string}
 */
export function agySessionStartOutput(text) {
  if (!text) return JSON.stringify({});
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
}

/**
 * Build agy Stop hook JSON payload. Empty reason allows the turn to finish.
 * @param {string} reason
 * @returns {string}
 */
export function agyStopOutput(reason) {
  if (!reason) return JSON.stringify({});
  return JSON.stringify({ decision: 'continue', reason });
}

/**
 * Guard against infinite Stop loops in agy: only act on the first Stop of a turn.
 * @param {any} input
 * @returns {boolean}
 */
export function agyStopAlreadyContinued(input) {
  return Boolean(input?.continuationActive || (typeof input?.executionNum === 'number' && input.executionNum > 0));
}
