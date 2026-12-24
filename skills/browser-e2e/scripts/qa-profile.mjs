#!/usr/bin/env node
// browser-e2e gate 2 — pick/create, reserve, and clean up dedicated ego lite QA profiles (`harness-qa*`).
//
// - QA profile: name starts with `harness-qa`. Every other profile may hold a real account and is never touched.
// - Reservations: stored in `~/.ai-harness/ego-qa-profiles.json` with owner tracking (session id / Orca terminal / cwd)
//   so concurrent sessions never collide on one profile.
// - `--keep` reservations are protected from bare `--release` and from `--close` auto-release; pass explicit names to
//   release them, and `--force` to override another owner's reservation.
// - Safe release log: every release is appended to `~/.ai-harness/ego-qa-profiles.released.jsonl` BEFORE mutating the
//   reservation file; if writing the audit log fails, the release is aborted.
//
// Usage:
//   node qa-profile.mjs [--count N] [--space-name <name>] [--purpose <text>] [--hours N | --keep] [--json]
//   node qa-profile.mjs --hold <harness-qaN,…> [--space-name <name>] [--purpose <text>] [--hours N | --keep] [--json]
//   node qa-profile.mjs --close <spaceId,…> [--force] [--json]
//   node qa-profile.mjs --release [<harness-qaN,…>] [--force] [--json]
//   node qa-profile.mjs --list [--json]

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { localProfilesFor, readLocal } from '../../../scripts/lib/local-settings.mjs';

/** @typedef {(script: string) => { status: number | null, stdout: string, stderr: string }} EgoRun */
/** @typedef {{ id: string, name: string, isDefault?: boolean }} Profile */
/** @typedef {{ id: number, name: string, profileId: string }} Space */
/** @typedef {{ profiles: Profile[], spaces: Space[] }} EgoState */
/** @typedef {{ name: string, owner: string, cwd: string, purpose: string, at: number, until: number | null, terminal?: string }} Reservation */
/** @typedef {{ owner: string, cwd: string, terminal?: string }} Owner */
/** @typedef {Record<string, Reservation>} Reservations */
/** @typedef {Reservation & { id: string }} ReleasedEntry */
/** @typedef {{ read: () => ({ ok: true, value: Reservations } | { ok: false, error: string }), write: (value: Reservations) => void, log?: (entries: object[]) => void }} ReservationStore */

export const QA_PREFIX = 'harness-qa';
export const DEFAULT_HOURS = 8;
const MAX_QA_PROFILES = 10;
const SPACE_NAME = /^[A-Za-z0-9][\w.-]{0,59}$/;
const SPACE_NAME_PROBLEM = '--space-name: up to 60 chars, starting with a letter or digit (letters, digits, _ . -)';
const MARK = 'HARNESS:json:';

export const USAGE = [
  'Usage: qa-profile.mjs [--count N] [--space-name <name>] [--purpose <text>] [--hours N | --keep] [--json]',
  '       qa-profile.mjs --hold <harness-qaN,…> [--space-name <name>] [--purpose <text>] [--hours N | --keep] [--json]',
  '       qa-profile.mjs --close <spaceId,…> [--force] [--json]',
  '       qa-profile.mjs --release [<harness-qaN,…>] [--force] [--json]',
  '       qa-profile.mjs --list [--json]',
].join('\n');

const VALUE_FLAGS = new Set(['--count', '--space-name', '--purpose', '--hours', '--hold', '--close']);
const BOOL_FLAGS = new Set(['--keep', '--json', '--release', '--force', '--list']);

/**
 * Validate CLI arguments before performing any action.
 * @param {string[]} argv
 * @returns {null | 'help' | string}
 */
export function argsProblem(argv) {
  if (argv.some((a) => a === '--help' || a === '-h' || a === 'help')) return 'help';
  /** @type {string[]} */
  const seen = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const name = a.startsWith('--') && eq !== -1 ? a.slice(0, eq) : a;
    if (VALUE_FLAGS.has(name)) {
      seen.push(name);
      if (eq === -1) {
        if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) return `${name} requires a value`;
        i += 1;
      }
      continue;
    }
    if (BOOL_FLAGS.has(name)) {
      if (eq !== -1) return `${name} does not take a value (for --release, pass names separated by a space)`;
      seen.push(name);
      if (name === '--release' && argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) i += 1;
      continue;
    }
    return `unknown argument: ${a}`;
  }
  const modes = ['--hold', '--release', '--close', '--list'].filter((m) => seen.includes(m));
  if (modes.length > 1) return `${modes.join(', ')} cannot be combined`;
  if (seen.includes('--force') && !seen.includes('--release') && !seen.includes('--close')) {
    return '--force can only be used with --release or --close';
  }
  return null;
}

/** @type {EgoRun} */
export function defaultEgo(script) {
  const r = spawnSync('ego-browser', ['nodejs'], { encoding: 'utf8', timeout: 90_000, input: script, windowsHide: true });
  const cause = r.error ? String(/** @type {NodeJS.ErrnoException} */ (r.error).code ?? r.error.message) : '';
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr || cause };
}

/**
 * Run a script and parse its last MARK line.
 * @param {EgoRun} ego
 * @param {string} script
 * @returns {{ ok: true, value: any } | { ok: false, error: string }}
 */
function egoJson(ego, script) {
  const r = ego(script);
  const text = `${r.stdout}\n${r.stderr}`;
  const line = text.split(/\r?\n/).filter((l) => l.startsWith(MARK)).at(-1);
  if (r.status === 0 && line) {
    try {
      return { ok: true, value: JSON.parse(line.slice(MARK.length)) };
    } catch {
      // fall through
    }
  }
  const first = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith(MARK))?.trim().slice(0, 200) ?? '';
  if (r.status === null && /ENOENT/.test(r.stderr)) return { ok: false, error: 'ego-browser is not installed — follow the install steps in the browser-e2e skill' };
  return { ok: false, error: `ego-browser failed (exit ${r.status})${first ? `: ${first}` : ''}` };
}

const STATE_SCRIPT = `const ps = await profiles();
const ss = await listTaskSpaces();
console.log(${JSON.stringify(MARK)} + JSON.stringify({ profiles: ps.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault })), spaces: ss.map((s) => ({ id: s.id, name: s.name, profileId: s.profileId })) }));
`;

/**
 * @param {EgoRun} ego
 * @returns {{ ok: true, value: EgoState } | { ok: false, error: string }}
 */
export function readState(ego) {
  const r = egoJson(ego, STATE_SCRIPT);
  if (!r.ok) return r;
  const v = r.value;
  if (!Array.isArray(v?.profiles) || !Array.isArray(v?.spaces)) return { ok: false, error: 'could not read the ego profile list' };
  return { ok: true, value: v };
}

export function reservationPath() {
  return join(homedir(), '.ai-harness', 'ego-qa-profiles.json');
}

/** @param {string} [path] */
export function releaseLogPath(path = reservationPath()) {
  return path.replace(/\.json$/, '') + '.released.jsonl';
}

/**
 * @param {string} [path]
 * @returns {(entries: object[]) => void}
 */
export function fileReleaseLog(path = releaseLogPath()) {
  return (entries) => {
    if (entries.length === 0) return;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
  };
}

/**
 * @param {string} [path]
 * @returns {ReservationStore}
 */
export function fileStore(path = reservationPath()) {
  return {
    read() {
      if (!existsSync(path)) return { ok: true, value: {} };
      try {
        const v = JSON.parse(readFileSync(path, 'utf8'));
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected JSON object');
        return { ok: true, value: v };
      } catch (error) {
        return { ok: false, error: `could not read QA profile reservations (${path}): ${error instanceof Error ? error.message : String(error)} — refusing to pick a profile while other sessions' reservations are unknown` };
      }
    },
    write(value) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
      renameSync(tmp, path);
    },
    log: fileReleaseLog(releaseLogPath(path)),
  };
}

/**
 * Owner identity for this invocation: Claude/Codex session id → Orca terminal handle → cwd.
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [cwd]
 * @returns {Owner}
 */
export function currentOwner(env = process.env, cwd = process.cwd()) {
  const id = env.CLAUDE_CODE_SESSION_ID || env.CODEX_SESSION_ID || env.ORCA_TERMINAL_HANDLE;
  const terminal = /^term_[\w-]{1,80}$/.test(env.ORCA_TERMINAL_HANDLE ?? '') ? env.ORCA_TERMINAL_HANDLE : undefined;
  return { owner: id ? `session:${id}` : `cwd:${cwd}`, cwd, ...(terminal ? { terminal } : {}) };
}

/**
 * @param {{ name: string }} profile
 * @param {Owner} owner
 * @param {{ purpose: string, now: number, until: number | null }} o
 * @returns {Reservation}
 */
function makeReservation(profile, owner, { purpose, now, until }) {
  return { name: profile.name, owner: owner.owner, cwd: owner.cwd, purpose, at: now, until, ...(owner.terminal ? { terminal: owner.terminal } : {}) };
}

/**
 * @param {Reservation} r
 * @param {{ owner: string }} owner
 */
export function ownsReservation(r, owner) {
  return r.owner === owner.owner;
}

/**
 * Return only unexpired reservations (`until === null` means `--keep`, never expires).
 * @param {Reservations} all
 * @param {number} now
 */
export function activeReservations(all, now) {
  return Object.fromEntries(
    Object.entries(all).filter(([, r]) => r && typeof r === 'object' && (r.until === null || (typeof r.until === 'number' && r.until > now))),
  );
}

/** @param {string} name */
const qaNumber = (name) => {
  const m = new RegExp(`^${QA_PREFIX}(\\d+)$`).exec(name);
  return m ? Number(m[1]) : null;
};

/**
 * Free QA profiles (preferred local profiles first, then numeric order) and next new name/folder.
 * @param {EgoState} state
 * @param {(dir: string) => boolean} [dirExists]
 * @param {Set<string>} [reserved]
 * @param {string[]} [preferredProfiles]
 */
export function planProfiles(
  state,
  dirExists = () => false,
  reserved = /** @type {Set<string>} */ (new Set()),
  preferredProfiles = [],
) {
  const busy = new Set([...state.spaces.map((s) => s.profileId), ...reserved]);
  const qa = state.profiles.filter((p) => typeof p.name === 'string' && p.name.startsWith(QA_PREFIX));
  const order = (/** @type {Profile} */ p) => qaNumber(p.name) ?? Number.MAX_SAFE_INTEGER;
  const prefIndex = (/** @type {Profile} */ p) => {
    const idx = preferredProfiles.indexOf(p.name);
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  const free = qa
    .filter((p) => !busy.has(p.id))
    .sort((a, b) => prefIndex(a) - prefIndex(b) || order(a) - order(b) || a.name.localeCompare(b.name));
  const taken = new Set(state.profiles.map((p) => p.id));
  const numbers = state.profiles.map((p) => /^Profile (\d+)$/.exec(p.id)).filter((m) => m !== null).map((m) => Number(m[1]));
  let dir = Math.max(0, ...numbers) + 1;
  while (taken.has(`Profile ${dir}`) || dirExists(`Profile ${dir}`)) dir += 1;
  const next = Math.max(0, ...qa.map((p) => qaNumber(p.name) ?? 0)) + 1;
  return { free, qaCount: qa.length, nextDir: dir, nextNumber: next };
}

/**
 * Where the ego executable is installed, per OS.
 * @param {NodeJS.Platform} platform
 * @param {Record<string, string | undefined>} env
 */
export function egoBinary(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return ['/Applications/ego lite.app/Contents/MacOS/ego lite', join(homedir(), 'Applications', 'ego lite.app', 'Contents', 'MacOS', 'ego lite')];
  if (platform === 'win32') {
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
      .filter((d) => typeof d === 'string' && d !== '')
      .map((d) => join(/** @type {string} */ (d), 'Citro Labs', 'ego lite', 'Application', 'ego.exe'));
  }
  return [];
}

/** @param {string} dir */
export function defaultDirExists(dir) {
  if (process.platform !== 'darwin') return false;
  return existsSync(join(homedir(), 'Library', 'Application Support', 'Citro Labs', 'ego lite', dir));
}

/**
 * Ask the running ego to open a window for a new profile.
 * @param {string} dir
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function defaultLaunch(dir) {
  const candidates = egoBinary();
  if (candidates.length === 0) return { ok: false, error: 'ego lite can create profiles only on macOS and Windows' };
  const binary = candidates.find((c) => existsSync(c));
  if (!binary) return { ok: false, error: `ego lite executable not found (${candidates.join(', ')}) — create the QA profile in the app (browser-e2e skill)` };
  const child = spawn(binary, [`--profile-directory=${dir}`], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
  return { ok: true };
}

/**
 * Rename the new profile and close the blank window opened with it. Touches nothing outside that new profile.
 * @param {string} dir
 * @param {string} name
 * @param {string} spaceName
 */
export function renameScript(dir, name, spaceName) {
  return `const dir = ${JSON.stringify(dir)};
const want = ${JSON.stringify(name)};
const task = await taskSpace(${JSON.stringify(spaceName)}, { profileId: dir });
const page = task.page("p1");
await page.goto("chrome://settings/manageProfile", { timeout: 20000 });
let label = null;
for (let i = 0; i < 40 && !label; i += 1) {
  label = await page.evaluate(() => {
    const walk = (root) => {
      for (const el of root.querySelectorAll("*")) {
        if (el.tagName === "CR-INPUT" && el.id === "nameInput") return el.shadowRoot?.querySelector("input")?.getAttribute("aria-label") ?? null;
        if (el.shadowRoot) { const found = walk(el.shadowRoot); if (found) return found; }
      }
      return null;
    };
    return walk(document);
  });
  if (!label) await page.waitForTimeout(250);
}
let renamed = false;
if (label) {
  const input = "input[aria-label=" + JSON.stringify(label) + "]";
  await page.fill(input, want);
  await page.press(input, "Enter");
  for (let i = 0; i < 40 && !renamed; i += 1) {
    renamed = (await profiles()).some((p) => p.id === dir && p.name === want);
    if (!renamed) await page.waitForTimeout(250);
  }
}
let closed = 0;
for (const s of (await listTaskSpaces()).filter((x) => x.profileId === dir && x.id !== task.spaceId)) {
  const other = await claimTaskSpace(s.id);
  for (const t of await other.tabs()) {
    if (t.url === "chrome://newtab/" || t.url === "about:blank") {
      const p = t.label ? other.page(t.label) : await other.adopt(t.page);
      await p.close();
      closed += 1;
    }
  }
  await other.finish({ keep: [] });
}
await task.finish({ keep: [] });
console.log(${JSON.stringify(MARK)} + JSON.stringify({ label: !!label, renamed, closed }));
`;
}

/** @param {{ profileId: string, name: string }[]} items */
export function spaceScript(items) {
  return `const out = [];
for (const item of ${JSON.stringify(items)}) {
  const task = await taskSpace(item.name, { profileId: item.profileId });
  out.push({ profileId: item.profileId, space: task.spaceId });
}
console.log(${JSON.stringify(MARK)} + JSON.stringify(out));
`;
}

/** @param {number[]} ids */
export function closeScript(ids) {
  return `const out = [];
for (const id of ${JSON.stringify(ids)}) {
  const task = await claimTaskSpace(id);
  await task.finish({ keep: [] });
  out.push(id);
}
console.log(${JSON.stringify(MARK)} + JSON.stringify(out));
`;
}

/** @param {string} spaceName @param {number} count */
const spaceNames = (spaceName, count) => (count === 1 ? [spaceName] : Array.from({ length: count }, (_, i) => `${spaceName}-${i + 1}`));

/**
 * @param {EgoState} state
 * @param {string} spaceName
 * @param {number} count
 */
function spaceNameClash(state, spaceName, count) {
  const clash = spaceNames(spaceName, count).find((n) => state.spaces.some((s) => s.name === n));
  return clash ? `task space ${clash} already exists — resume it by its number, or pass another name` : '';
}

/**
 * @param {{ ego: EgoRun, state: EgoState, targets: { id: string, space?: number }[], spaceName: string, checked?: boolean }} o
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
function openSpaces({ ego, state, targets, spaceName, checked = false }) {
  const clash = checked ? '' : spaceNameClash(state, spaceName, targets.length);
  if (clash) return { ok: false, error: clash };
  const names = spaceNames(spaceName, targets.length);
  const made = egoJson(ego, spaceScript(targets.map((t, i) => ({ profileId: t.id, name: names[i] }))));
  if (!made.ok) return { ok: false, error: `could not open the task space: ${made.error}` };
  for (const row of Array.isArray(made.value) ? made.value : []) {
    const target = targets.find((t) => t.id === row?.profileId);
    if (target && Number.isInteger(row.space)) target.space = row.space;
  }
  if (targets.some((t) => t.space === undefined)) return { ok: false, error: 'did not receive the task space number' };
  return { ok: true };
}

/** @param {{ purpose: string, hours: number }} o */
function reserveOptionProblem({ purpose, hours }) {
  if (typeof purpose !== 'string' || purpose.length > 80 || /[\r\n]/.test(purpose)) return '--purpose must be a single line up to 80 chars';
  if (!Number.isFinite(hours) || hours <= 0 || hours > 72) return '--hours must be > 0 and <= 72 (use --keep for no expiry)';
  return '';
}

/**
 * Lock (mkdir is atomic). A lock older than 3 minutes is treated as stale.
 * @param {{ path?: string, wait?: number, sleep?: (ms: number) => void, now?: () => number }} [o]
 * @returns {{ ok: true, release: () => void } | { ok: false, error: string }}
 */
export function acquireLock({ path = join(tmpdir(), 'harness-ego-qa-profile.lock'), wait = 120_000, sleep = defaultSleep, now = Date.now } = {}) {
  const deadline = now() + wait;
  for (;;) {
    try {
      mkdirSync(path);
      return { ok: true, release: () => rmSync(path, { recursive: true, force: true }) };
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') return { ok: false, error: `could not create the lock (${path})` };
      try {
        if (now() - statSync(path).mtimeMs > 180_000) {
          rmSync(path, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (now() > deadline) return { ok: false, error: `another session is choosing a QA profile (lock ${path}) — run again shortly` };
      sleep(500);
    }
  }
}

/** @param {number} ms */
function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * @param {Reservation} r
 * @param {number} [now]
 */
export function describe(r, now = Date.now()) {
  const left = r.until === null ? 'until released (--keep)' : `${Math.max(0, Math.round((r.until - now) / 60_000))}m left`;
  return `${r.purpose ? `${r.purpose} · ` : ''}${r.cwd} · ${left}${r.terminal ? ` · terminal ${r.terminal}` : ''}`;
}

/**
 * Command to re-hold a released reservation with the same purpose and remaining span.
 * @param {Reservation} r
 * @param {number} [now]
 */
export function reholdCommand(r, now = Date.now()) {
  const span = r.until === null ? '--keep' : `--hours ${Math.min(72, Math.max(1, Math.ceil((r.until - now) / 3_600_000)))}`;
  return `qa-profile.mjs --hold ${r.name} ${span}${r.purpose ? ` --purpose '${r.purpose.replace(/'/g, "'\\''")}'` : ''}`;
}

/**
 * Pick `count` free QA profiles (unreserved and with no open task space), creating any missing ones,
 * optionally opening a task space in each, and recording the reservation.
 * @param {{ count?: number, spaceName?: string, ego?: EgoRun, launch?: (dir: string) => { ok: true } | { ok: false, error: string },
 *   dirExists?: (dir: string) => boolean, sleep?: (ms: number) => void, now?: () => number,
 *   lock?: () => ({ ok: true, release: () => void } | { ok: false, error: string }),
 *   store?: ReservationStore, owner?: Owner, purpose?: string, keep?: boolean, hours?: number,
 *   preferredProfiles?: string[] }} o
 * @returns {{ ok: true, profiles: { id: string, name: string, created: boolean, space?: number, until: number | null }[] } | { ok: false, error: string }}
 */
export function qaProfiles({
  count = 1,
  spaceName,
  ego = defaultEgo,
  launch = defaultLaunch,
  dirExists = defaultDirExists,
  sleep = defaultSleep,
  now = Date.now,
  lock = () => acquireLock({ sleep, now }),
  store = fileStore(),
  owner = currentOwner(),
  purpose = '',
  keep = false,
  hours = DEFAULT_HOURS,
  preferredProfiles,
}) {
  if (!Number.isInteger(count) || count < 1 || count > 5) return { ok: false, error: '--count must be 1–5' };
  const badOpt = reserveOptionProblem({ purpose, hours });
  if (badOpt) return { ok: false, error: badOpt };
  if (spaceName !== undefined && !SPACE_NAME.test(spaceName)) return { ok: false, error: SPACE_NAME_PROBLEM };
  let preferred = preferredProfiles;
  if (preferred === undefined) {
    if (existsSync(owner.cwd)) {
      const local = readLocal(owner.cwd);
      preferred = local.ok ? localProfilesFor(local.value) : [];
    } else {
      preferred = [];
    }
  }
  const held = lock();
  if (!held.ok) return held;
  try {
    const book = store.read();
    if (!book.ok) return book;
    const active = activeReservations(book.value, now());
    const reserved = new Set(Object.keys(active));
    let state = readState(ego);
    if (!state.ok) return state;
    if (spaceName !== undefined) {
      const clash = spaceNameClash(state.value, spaceName, count);
      if (clash) return { ok: false, error: clash };
    }
    /** @type {{ id: string, name: string, created: boolean, space?: number }[]} */
    const chosen = planProfiles(state.value, dirExists, reserved, preferred)
      .free.slice(0, count)
      .map((p) => ({ id: p.id, name: p.name, created: false }));
    while (chosen.length < count) {
      const plan = planProfiles(state.value, dirExists, reserved);
      if (plan.qaCount >= MAX_QA_PROFILES) {
        return { ok: false, error: `there are already ${plan.qaCount} QA profiles and all have task spaces or active reservations — close idle spaces (--close) or release unused reservations (--release), then run again` };
      }
      const dir = `Profile ${plan.nextDir}`;
      const name = `${QA_PREFIX}${plan.nextNumber}`;
      const launched = launch(dir);
      if (!launched.ok) return launched;
      const untilSeen = now() + 20_000;
      let seen = false;
      while (!seen) {
        state = readState(ego);
        if (!state.ok) return state;
        seen = state.value.profiles.some((p) => p.id === dir);
        if (!seen) {
          if (now() > untilSeen) return { ok: false, error: `the new profile (${dir}) did not appear in ego — check that ego lite is running` };
          sleep(500);
        }
      }
      const renamed = egoJson(ego, renameScript(dir, name, `${QA_PREFIX}-profile-${plan.nextNumber}-${now().toString(36)}`));
      if (!renamed.ok) return { ok: false, error: `could not rename the new profile (${dir}): ${renamed.error} — rename it to ${name} in the app` };
      if (!renamed.value?.renamed) return { ok: false, error: `the new profile (${dir}) was not renamed to ${name} — rename it in the app` };
      state = readState(ego);
      if (!state.ok) return state;
      const after = state.value.profiles.find((p) => p.id === dir);
      if (after?.name !== name) return { ok: false, error: `could not confirm the new profile name (${dir} is now ${after?.name ?? 'missing'})` };
      if (state.value.spaces.some((s) => s.profileId === dir)) return { ok: false, error: `a window is still open on the new profile (${dir}) — close it and run again` };
      chosen.push({ id: dir, name, created: true });
    }
    if (spaceName !== undefined) {
      const opened = openSpaces({ ego, state: state.value, targets: chosen, spaceName, checked: true });
      if (!opened.ok) return opened;
    }
    const until = keep ? null : now() + hours * 3_600_000;
    const next = { ...active };
    for (const p of chosen) next[p.id] = makeReservation(p, owner, { purpose, now: now(), until });
    store.write(next);
    return { ok: true, profiles: chosen.map((p) => ({ ...p, until })) };
  } finally {
    held.release();
  }
}

/**
 * Reserve existing QA profile(s) by name. Refuses non-QA profiles and profiles held by another owner.
 * With `spaceName`, opens a task space in each reserved profile (after validation passes).
 * @param {{ names: string[], spaceName?: string, ego?: EgoRun, store?: ReservationStore, owner?: Owner, purpose?: string, keep?: boolean, hours?: number, now?: () => number,
 *   lock?: () => ({ ok: true, release: () => void } | { ok: false, error: string }) }} o
 * @returns {{ ok: true, profiles: { id: string, name: string, space?: number, until: number | null }[] } | { ok: false, error: string }}
 */
export function holdProfiles({
  names,
  spaceName,
  ego = defaultEgo,
  store = fileStore(),
  owner = currentOwner(),
  purpose = '',
  keep = false,
  hours = DEFAULT_HOURS,
  now = Date.now,
  lock = () => acquireLock({ now }),
}) {
  if (names.length === 0) return { ok: false, error: '--hold requires one or more QA profile names (harness-qaN, comma-separated)' };
  const badOpt = reserveOptionProblem({ purpose, hours });
  if (badOpt) return { ok: false, error: badOpt };
  if (spaceName !== undefined && !SPACE_NAME.test(spaceName)) return { ok: false, error: SPACE_NAME_PROBLEM };
  const held = lock();
  if (!held.ok) return held;
  try {
    const book = store.read();
    if (!book.ok) return book;
    const state = readState(ego);
    if (!state.ok) return state;
    const active = activeReservations(book.value, now());
    /** @type {{ id: string, name: string, space?: number }[]} */
    const targets = [];
    for (const name of names) {
      if (!name.startsWith(QA_PREFIX)) return { ok: false, error: `${name} is not a QA profile (${QA_PREFIX}*) — real-account profiles are never reserved` };
      const found = state.value.profiles.filter((p) => p.name === name);
      if (found.length !== 1) return { ok: false, error: `ego has ${found.length === 0 ? 'no' : `${found.length} duplicate`} profile named ${name}` };
      const other = active[found[0].id];
      if (other && !ownsReservation(other, owner)) {
        return { ok: false, error: `${name} is already reserved by another session (${describe(other, now())}) — wait for it to release or expire` };
      }
      targets.push({ id: found[0].id, name });
    }
    if (spaceName !== undefined) {
      const opened = openSpaces({ ego, state: state.value, targets, spaceName });
      if (!opened.ok) return opened;
    }
    const until = keep ? null : now() + hours * 3_600_000;
    const next = { ...active };
    for (const t of targets) next[t.id] = makeReservation(t, owner, { purpose, now: now(), until });
    store.write(next);
    return { ok: true, profiles: targets.map((t) => ({ ...t, until })) };
  } finally {
    held.release();
  }
}

/**
 * Release reservations. Without names, releases ONLY this owner's timed reservations (`--keep` reservations are
 * protected and returned in `kept`; same-cwd reservations from other sessions are untouched and returned in `others`).
 * Always appends to `store.log` BEFORE deleting; aborts if logging fails.
 * @param {{ names?: string[], store?: ReservationStore, owner?: Owner, force?: boolean, now?: () => number,
 *   lock?: () => ({ ok: true, release: () => void } | { ok: false, error: string }) }} o
 * @returns {{ ok: true, released: string[], entries: ReleasedEntry[], others: ReleasedEntry[], kept: ReleasedEntry[] } | { ok: false, error: string }}
 */
export function releaseProfiles({
  names = [],
  store = fileStore(),
  owner = currentOwner(),
  force = false,
  now = Date.now,
  lock = () => acquireLock({ now }),
}) {
  const log = store.log ?? (() => {});
  const held = lock();
  if (!held.ok) return held;
  try {
    const book = store.read();
    if (!book.ok) return book;
    const active = activeReservations(book.value, now());
    /** @type {string[]} */
    const ids = [];
    const mine = names.length === 0 ? Object.keys(active).filter((id) => ownsReservation(active[id], owner)) : [];
    ids.push(...mine.filter((id) => active[id].until !== null));
    const kept = mine.filter((id) => active[id].until === null).map((id) => ({ id, ...active[id] }));
    for (const name of names) {
      const id = Object.keys(active).find((k) => active[k].name === name);
      if (!id) return { ok: false, error: `no active reservation for ${name} (check --list)` };
      if (!ownsReservation(active[id], owner) && !force) {
        return { ok: false, error: `${name} is reserved by another session (${describe(active[id], now())}) — release from that session or pass --force after confirming` };
      }
      ids.push(id);
    }
    const others = names.length === 0
      ? Object.keys(active).filter((id) => !mine.includes(id) && active[id].cwd === owner.cwd).map((id) => ({ id, ...active[id] }))
      : [];
    const entries = ids.map((id) => ({ id, ...active[id] }));
    if (entries.length > 0) {
      try {
        log(entries.map((e) => ({ ...e, releasedAt: now(), releasedBy: owner.owner, forced: force && !ownsReservation(e, owner) })));
      } catch (error) {
        return { ok: false, error: `aborted release because writing the release log failed (${error instanceof Error ? error.message : String(error)})` };
      }
    }
    const next = { ...active };
    for (const id of ids) delete next[id];
    store.write(next);
    return { ok: true, released: entries.map((e) => e.name), entries, others, kept };
  } finally {
    held.release();
  }
}

/**
 * Close task spaces on QA profiles by id. Refuses non-QA profiles and profiles reserved by another owner (unless --force).
 * When no task spaces remain on a profile, automatically releases THIS owner's timed reservation (`--keep` stays held).
 * @param {{ ids: number[], ego?: EgoRun, store?: ReservationStore, owner?: Owner, force?: boolean, now?: () => number,
 *   lock?: () => ({ ok: true, release: () => void } | { ok: false, error: string }) }} o
 * @returns {{ ok: true, closed: { space: number, name: string, profile: string }[], released: string[], entries: ReleasedEntry[] } | { ok: false, error: string }}
 */
export function closeSpaces({
  ids,
  ego = defaultEgo,
  store = fileStore(),
  owner = currentOwner(),
  force = false,
  now = Date.now,
  lock = () => acquireLock({ now }),
}) {
  if (ids.length === 0 || ids.some((id) => !Number.isInteger(id) || id < 0) || new Set(ids).size !== ids.length) {
    return { ok: false, error: '--close requires unique non-negative task space id(s) (comma-separated)' };
  }
  const log = store.log ?? (() => {});
  const held = lock();
  if (!held.ok) return held;
  try {
    const book = store.read();
    if (!book.ok) return book;
    const active = activeReservations(book.value, now());
    const before = readState(ego);
    if (!before.ok) return before;
    /** @type {{ space: number, name: string, profile: string, profileId: string }[]} */
    const targets = [];
    for (const id of ids) {
      const space = before.value.spaces.find((s) => s.id === id);
      if (!space) return { ok: false, error: `task space ${id} does not exist — nothing closed` };
      const profile = before.value.profiles.find((p) => p.id === space.profileId);
      if (!profile || typeof profile.name !== 'string' || !profile.name.startsWith(QA_PREFIX)) {
        return { ok: false, error: `task space ${id} belongs to non-QA profile ${profile?.name ?? space.profileId} — refusing to close a user window` };
      }
      const other = active[profile.id];
      if (other && !ownsReservation(other, owner) && !force) {
        return { ok: false, error: `task space ${id} (${profile.name}) is reserved by another session (${describe(other, now())}) — pass --force after confirming` };
      }
      targets.push({ space: id, name: space.name, profile: profile.name, profileId: profile.id });
    }
    const done = egoJson(ego, closeScript(ids));
    if (!done.ok) return { ok: false, error: `could not close task space(s): ${done.error}` };
    const after = readState(ego);
    if (!after.ok) return after;
    const left = targets.filter((t) => after.value.spaces.some((s) => s.id === t.space));
    if (left.length > 0) return { ok: false, error: `task space(s) ${left.map((t) => t.space).join(', ')} remained open — check ego` };
    // Auto-release only THIS owner's timed reservations for profiles with no remaining spaces (--keep stays protected)
    const idle = [...new Set(targets.map((t) => t.profileId))].filter(
      (id) => !after.value.spaces.some((s) => s.profileId === id) && active[id] && ownsReservation(active[id], owner) && active[id].until !== null,
    );
    const entries = idle.map((id) => ({ id, ...active[id] }));
    if (entries.length > 0) {
      try {
        log(entries.map((e) => ({ ...e, releasedAt: now(), releasedBy: owner.owner, forced: false })));
        const next = { ...active };
        for (const id of idle) delete next[id];
        store.write(next);
      } catch (error) {
        return { ok: false, error: `closed task space(s), but releasing the reservation failed (${error instanceof Error ? error.message : String(error)}) — run --release` };
      }
    }
    return { ok: true, closed: targets.map(({ space, name, profile }) => ({ space, name, profile })), released: entries.map((e) => e.name), entries };
  } finally {
    held.release();
  }
}

/**
 * List QA profiles with reservation and open task space summary.
 * @param {{ ego?: EgoRun, store?: ReservationStore, now?: () => number }} [o]
 */
export function listProfiles({ ego = defaultEgo, store = fileStore(), now = Date.now } = {}) {
  const book = store.read();
  if (!book.ok) return book;
  const state = readState(ego);
  if (!state.ok) return state;
  const active = activeReservations(book.value, now());
  const order = (/** @type {Profile} */ p) => qaNumber(p.name) ?? Number.MAX_SAFE_INTEGER;
  const qa = state.value.profiles
    .filter((p) => typeof p.name === 'string' && p.name.startsWith(QA_PREFIX))
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  const items = qa.map((p) => {
    const spaces = state.value.spaces.filter((s) => s.profileId === p.id).map((s) => ({ id: s.id, name: s.name }));
    const res = active[p.id] ?? null;
    return {
      id: p.id,
      name: p.name,
      reservation: res,
      spaces,
      line: `${p.name} (${p.id}) · ${res ? `reserved (${describe(res, now())})` : 'free'}${spaces.length > 0 ? ` · ${spaces.length} space(s)` : ''}`,
    };
  });
  return { ok: true, items };
}

/** @param {string[]} argv @param {string} flag */
function flagValue(argv, flag) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return undefined;
}

/** @param {string[]} argv */
function main(argv) {
  const problem = argsProblem(argv);
  if (problem === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (problem) {
    console.error(`✘ ${problem}\n${USAGE}`);
    return 1;
  }
  const asJson = argv.includes('--json');
  const keep = argv.includes('--keep');
  const force = argv.includes('--force');
  const purpose = flagValue(argv, '--purpose') ?? '';
  const rawHours = flagValue(argv, '--hours');
  const hours = rawHours === undefined ? DEFAULT_HOURS : Number(rawHours);
  const spaceName = flagValue(argv, '--space-name');

  if (argv.includes('--list')) {
    const res = listProfiles();
    if (asJson) console.log(JSON.stringify(res));
    else if (!res.ok) console.error(`✘ ${res.error}`);
    else if (res.items.length === 0) console.log('No QA profiles found.');
    else for (const item of res.items) console.log(item.line);
    return res.ok ? 0 : 1;
  }

  const holdArg = flagValue(argv, '--hold');
  if (holdArg !== undefined) {
    const names = holdArg.split(',').map((s) => s.trim()).filter(Boolean);
    const res = holdProfiles({ names, spaceName, purpose, keep, hours });
    if (asJson) console.log(JSON.stringify(res));
    else if (!res.ok) console.error(`✘ ${res.error}`);
    else for (const p of res.profiles) console.log(`✓ held ${p.name} (${p.id})${p.space === undefined ? '' : ` · task space ${p.space}`}${p.until === null ? ' · --keep' : ''}`);
    return res.ok ? 0 : 1;
  }

  const closeArg = flagValue(argv, '--close');
  if (closeArg !== undefined) {
    const ids = closeArg.split(',').map((s) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN));
    const res = closeSpaces({ ids, force });
    if (asJson) console.log(JSON.stringify(res));
    else if (!res.ok) console.error(`✘ ${res.error}`);
    else {
      for (const c of res.closed) console.log(`✓ closed space ${c.space} (${c.profile})`);
      if (res.released.length > 0) console.log(`  released: ${res.released.join(', ')}`);
    }
    return res.ok ? 0 : 1;
  }

  if (argv.includes('--release')) {
    const idx = argv.indexOf('--release');
    const next = argv[idx + 1];
    const names = next && !next.startsWith('-') ? next.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const res = releaseProfiles({ names, force });
    if (asJson) console.log(JSON.stringify(res));
    else if (!res.ok) console.error(`✘ ${res.error}`);
    else {
      console.log(res.released.length > 0 ? `✓ released: ${res.released.join(', ')}` : 'nothing released');
      for (const e of res.entries) console.log(`  undo: ${reholdCommand(e)}`);
      if (res.kept.length > 0) console.log(`  kept (--keep protected): ${res.kept.map((k) => k.name).join(', ')}`);
      if (res.others.length > 0) console.log(`  other sessions in cwd: ${res.others.map((o) => o.name).join(', ')}`);
    }
    return res.ok ? 0 : 1;
  }

  const raw = flagValue(argv, '--count') ?? '1';
  const count = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const result = qaProfiles({ count, spaceName, purpose, keep, hours });
  if (asJson) {
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }
  if (!result.ok) {
    console.error(`✘ ${result.error}`);
    return 1;
  }
  for (const p of result.profiles) console.log(`✓ ${p.name} (${p.id})${p.created ? ' created' : ''}${p.space === undefined ? '' : ` · task space ${p.space}`}${p.until === null ? ' · --keep' : ''}`);
  return 0;
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
