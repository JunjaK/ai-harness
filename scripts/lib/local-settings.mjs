// Per-PC local settings in `.claude/project-profile/local.json` (untracked; auto-added to `.git/info/exclude`).
// Stores machine-specific ego QA profiles and local app/DB ports; linked worktrees share the primary checkout's file.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const LOCAL_REL_PATH = '.claude/project-profile/local.json';
export const LOCAL_PATH = join('.claude', 'project-profile', 'local.json');
const QA_PROFILE_RE = /^harness-qa[\w.-]{0,40}$/;
const PORT_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;

/** @typedef {(cmd: string, args: string[]) => { status: number | null, stdout: string, stderr: string }} Runner */
/** @typedef {{ ego: { qaProfiles?: string[] }, ports: Record<string, number> }} LocalSettings */

/** @type {Runner} */
export function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** @param {unknown} v */
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @param {unknown} port */
export const validPort = (port) => Number.isInteger(port) && /** @type {number} */ (port) >= 1 && /** @type {number} */ (port) <= 65535;

/**
 * Resolve git common dir (shared across linked worktrees), or null outside a git repo.
 * @param {string} cwd
 * @param {Runner} [run]
 * @returns {string | null}
 */
export function gitCommonDir(cwd, run = defaultRun) {
  if (!existsSync(cwd)) return null;
  const r = run('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  const out = r.status === 0 ? r.stdout.trim() : '';
  return out || null;
}

/**
 * Resolve the primary checkout root (parent of `--git-common-dir`), falling back to `cwd`.
 * @param {string} cwd
 * @param {Runner} [run]
 * @returns {string}
 */
export function primaryCheckout(cwd, run = defaultRun) {
  const abs = resolve(cwd);
  const common = gitCommonDir(abs, run);
  if (common) {
    try {
      return dirname(realpathSync.native(common));
    } catch {
      return dirname(common);
    }
  }
  let dir = abs;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, '.claude', 'project-profile'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return abs;
}

/**
 * Resolve the absolute path to `.claude/project-profile/local.json` for `cwd`.
 * @param {string} cwd
 * @param {Runner} [run]
 * @returns {string}
 */
export function localSettingsPath(cwd, run = defaultRun) {
  return join(primaryCheckout(cwd, run), LOCAL_PATH);
}

/**
 * Validate `ego.qaProfiles` array (`harness-qa*`, unique). Returns '' when valid.
 * @param {unknown} profiles
 * @returns {string}
 */
export function profilesProblem(profiles) {
  if (!Array.isArray(profiles) || !profiles.every((n) => typeof n === 'string' && QA_PROFILE_RE.test(n))) {
    return 'must be an array of QA profile names starting with "harness-qa"';
  }
  if (new Set(profiles).size !== profiles.length) return 'contains duplicate profile names';
  return '';
}

/**
 * Validate `ports` map (`{ app?: number, db?: number, ... }`). Returns '' when valid.
 * @param {unknown} ports
 * @returns {string}
 */
export function portsProblem(ports) {
  if (!isObject(ports)) return 'must be an object mapping service names to integer ports (1-65535)';
  for (const [key, port] of Object.entries(/** @type {Record<string, unknown>} */ (ports))) {
    if (!PORT_KEY_RE.test(key)) return `invalid port key "${key}" (use lowercase letters, digits, _ or -)`;
    if (!validPort(port)) return `ports.${key}: must be an integer between 1 and 65535`;
  }
  return '';
}

/**
 * Parse and validate raw JSON data into a normalized `LocalSettings` structure.
 * @param {unknown} raw
 * @returns {{ ok: true, value: LocalSettings } | { ok: false, error: string }}
 */
export function parseLocal(raw) {
  if (!isObject(raw)) return { ok: false, error: 'root must be a JSON object' };
  const top = /** @type {Record<string, unknown>} */ (raw);
  const unknown = Object.keys(top).filter((k) => !['ego', 'ports'].includes(k));
  if (unknown.length > 0) return { ok: false, error: `unknown top-level key(s): ${unknown.join(', ')}` };

  /** @type {LocalSettings} */
  const value = { ego: {}, ports: {} };
  if (top.ego !== undefined) {
    if (!isObject(top.ego)) return { ok: false, error: 'ego must be an object' };
    const egoObj = /** @type {Record<string, unknown>} */ (top.ego);
    const badEgo = Object.keys(egoObj).filter((k) => k !== 'qaProfiles');
    if (badEgo.length > 0) return { ok: false, error: `unknown ego key(s): ${badEgo.join(', ')}` };
    if (egoObj.qaProfiles !== undefined) {
      const problem = profilesProblem(egoObj.qaProfiles);
      if (problem) return { ok: false, error: `ego.qaProfiles: ${problem}` };
      value.ego.qaProfiles = [.../** @type {string[]} */ (egoObj.qaProfiles)];
    }
  }
  if (top.ports !== undefined) {
    const problem = portsProblem(top.ports);
    if (problem) return { ok: false, error: `ports: ${problem}` };
    for (const [key, port] of Object.entries(/** @type {Record<string, number>} */ (top.ports))) {
      value.ports[key] = port;
    }
  }
  return { ok: true, value };
}

/**
 * Read and validate `.claude/project-profile/local.json` for `cwd`.
 * @param {string} cwd
 * @param {{ run?: Runner }} [options]
 * @returns {{ ok: true, path: string, exists: boolean, value: LocalSettings } | { ok: false, path: string, error: string }}
 */
export function readLocal(cwd, { run = defaultRun } = {}) {
  const path = localSettingsPath(cwd, run);
  if (!existsSync(path)) return { ok: true, path, exists: false, value: { ego: {}, ports: {} } };
  try {
    const parsed = parseLocal(JSON.parse(readFileSync(path, 'utf8')));
    return parsed.ok
      ? { ok: true, path, exists: true, value: parsed.value }
      : { ok: false, path, error: `invalid local settings (${path}): ${parsed.error}` };
  } catch (error) {
    return {
      ok: false,
      path,
      error: `could not read local settings (${path}): ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Ensure `.claude/project-profile/local.json` is excluded via `.git/info/exclude` without editing tracked `.gitignore`.
 * @param {string} repoRoot
 * @param {Runner} [run]
 * @returns {boolean} true when a new exclude line was appended
 */
export function excludeFromGit(repoRoot, run = defaultRun) {
  const ignored = run('git', ['-C', repoRoot, 'check-ignore', '-q', LOCAL_REL_PATH]);
  if (ignored.status !== 1) return false;
  const common = gitCommonDir(repoRoot, run);
  if (!common) return false;
  const excludeFile = join(common, 'info', 'exclude');
  mkdirSync(dirname(excludeFile), { recursive: true });
  const before = existsSync(excludeFile) ? readFileSync(excludeFile, 'utf8') : '';
  const lines = before.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(LOCAL_REL_PATH)) return false;
  appendFileSync(excludeFile, `${before === '' || before.endsWith('\n') ? '' : '\n'}${LOCAL_REL_PATH}\n`);
  return true;
}

/**
 * Atomically write `.claude/project-profile/local.json` and isolate it in `.git/info/exclude`.
 * @param {string} cwd
 * @param {LocalSettings} value
 * @param {{ run?: Runner }} [options]
 * @returns {{ path: string, excluded: boolean }}
 */
export function writeLocal(cwd, value, { run = defaultRun } = {}) {
  const checked = parseLocal(value);
  if (!checked.ok) throw new Error(checked.error);
  const root = primaryCheckout(cwd, run);
  const path = join(root, LOCAL_PATH);
  mkdirSync(dirname(path), { recursive: true });
  const body = {
    ...(checked.value.ego.qaProfiles === undefined ? {} : { ego: { qaProfiles: checked.value.ego.qaProfiles } }),
    ...(Object.keys(checked.value.ports).length === 0 ? {} : { ports: checked.value.ports }),
  };
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
  renameSync(tmp, path);
  return { path, excluded: excludeFromGit(root, run) };
}

/**
 * List unset local fields that a user may want to configure on this PC.
 * @param {LocalSettings} value
 * @returns {string[]}
 */
export function missingLocal(value) {
  /** @type {string[]} */
  const out = [];
  if (value.ego.qaProfiles === undefined) {
    out.push('ego.qaProfiles — set with `--qa-profiles harness-qa1,...` (or `none` to pick/create on demand)');
  }
  if (Object.keys(value.ports).length === 0) {
    out.push('ports — set local app/DB ports with `--app-port <N>`, `--db-port <N>`, or `--port <name>=<N>`');
  }
  return out;
}

/** @param {LocalSettings} value */
export function localProfilesFor(value) {
  return value.ego.qaProfiles ?? [];
}

/** @param {LocalSettings} value @param {string} key */
export function localPortFor(value, key) {
  const port = value.ports[key];
  return port === undefined ? undefined : String(port);
}
