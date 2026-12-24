// Tests for qa-profile.mjs with a fake ego (no browser). Run: node --test skills/browser-e2e/scripts/qa-profile.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { writeLocal } from '../../../scripts/lib/local-settings.mjs';
import {
  acquireLock,
  argsProblem,
  closeSpaces,
  currentOwner,
  fileStore,
  holdProfiles,
  listProfiles,
  planProfiles,
  qaProfiles,
  reholdCommand,
  releaseLogPath,
  releaseProfiles,
} from './qa-profile.mjs';

/**
 * Fake ego. Like the real one, console.log lines come out on stderr. launch() adds a new profile with a blank window.
 * @param {{ profiles: { id: string, name: string, isDefault?: boolean }[], spaces?: { id: number, name: string, profileId: string }[], renameWorks?: boolean, appear?: boolean, closeWorks?: boolean }} o
 */
function fakeEgo({ profiles, spaces = [], renameWorks = true, appear = true, closeWorks = true }) {
  const state = { profiles: profiles.map((p) => ({ ...p })), spaces: spaces.map((s) => ({ ...s })) };
  const scripts = /** @type {string[]} */ ([]);
  const launched = /** @type {string[]} */ ([]);
  let nextSpace = 100;
  const out = (/** @type {unknown} */ v) => ({ status: 0, stdout: '', stderr: `[ego-browser:notice] x\nHARNESS:json:${JSON.stringify(v)}\n` });
  /** @type {import('./qa-profile.mjs').EgoRun} */
  const ego = (script) => {
    scripts.push(script);
    if (script.includes('chrome://settings/manageProfile')) {
      const dir = JSON.parse(/const dir = (".*?");/.exec(script)?.[1] ?? '""');
      const want = JSON.parse(/const want = (".*?");/.exec(script)?.[1] ?? '""');
      const target = state.profiles.find((p) => p.id === dir);
      if (renameWorks && target) target.name = want;
      const closed = state.spaces.filter((s) => s.profileId === dir).length;
      state.spaces = state.spaces.filter((s) => s.profileId !== dir);
      return out({ label: true, renamed: renameWorks, closed });
    }
    if (script.includes('claimTaskSpace(id)')) {
      const ids = JSON.parse(/for \(const id of (\[.*?\])\)/.exec(script)?.[1] ?? '[]');
      if (closeWorks) state.spaces = state.spaces.filter((s) => !ids.includes(s.id));
      return out(ids);
    }
    if (script.includes('out.push')) {
      const items = JSON.parse(/for \(const item of (\[.*?\])\)/.exec(script)?.[1] ?? '[]');
      const rows = items.map((/** @type {{ profileId: string, name: string }} */ item) => {
        const space = { id: nextSpace++, name: item.name, profileId: item.profileId };
        state.spaces.push(space);
        return { profileId: item.profileId, space: space.id };
      });
      return out(rows);
    }
    return out({ profiles: state.profiles, spaces: state.spaces });
  };
  const launch = (/** @type {string} */ dir) => {
    launched.push(dir);
    if (appear) {
      state.profiles.push({ id: dir, name: 'My ego', isDefault: true });
      state.spaces.push({ id: nextSpace++, name: '', profileId: dir });
    }
    return /** @type {const} */ ({ ok: true });
  };
  return { state, scripts, launched, ego, launch };
}

/** @param {import('./qa-profile.mjs').Reservations} [initial] */
function memStore(initial = {}) {
  /** @type {import('./qa-profile.mjs').Reservations} */
  let data = structuredClone(initial);
  /** @type {object[]} */
  const logged = [];
  /** @type {import('./qa-profile.mjs').ReservationStore & { data: () => import('./qa-profile.mjs').Reservations, logged: object[] }} */
  return {
    read: () => ({ ok: true, value: structuredClone(data) }),
    write: (v) => { data = structuredClone(v); },
    log: (entries) => { logged.push(...entries); },
    data: () => data,
    logged,
  };
}

const REAL = [
  { id: 'Profile 1', name: 'Person 1', isDefault: true },
  { id: 'Profile 3', name: 'Personal' },
  { id: 'Profile 6', name: 'other-qa1' },
];
const noLock = () => /** @type {const} */ ({ ok: true, release: () => {} });
const ownerA = { owner: 'session:sess-A', cwd: '/work/app', terminal: 'term_abc123' };
const ownerB = { owner: 'session:sess-B', cwd: '/work/app', terminal: 'term_xyz789' };
let clock = 1_700_000_000_000;
const base = () => ({ lock: noLock, sleep: () => { clock += 500; }, now: () => clock, dirExists: () => false, store: memStore(), owner: ownerA });

describe('qa-profile', () => {
  it('picks only free harness-qa profiles in number order; real accounts and other profiles are never chosen', () => {
    const f = fakeEgo({
      profiles: [...REAL, { id: 'Profile 16', name: 'harness-qa1' }, { id: 'Profile 19', name: 'harness-qa10' }, { id: 'Profile 17', name: 'harness-qa2' }],
      spaces: [{ id: 3, name: 'other-session', profileId: 'Profile 16' }],
    });
    const r = qaProfiles({ ...base(), count: 2, ego: f.ego, launch: f.launch });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.ok && r.profiles.map((p) => p.name), ['harness-qa2', 'harness-qa10']);
    assert.deepEqual(f.launched, []);
    assert.ok(!f.scripts.some((s) => /Profile [136]\b/.test(s)), 'scripts never name a non-harness profile');
  });

  it('creates a missing profile with the next number and closes the blank window opened with it', () => {
    const f = fakeEgo({ profiles: [...REAL, { id: 'Profile 16', name: 'harness-qa1' }, { id: 'Profile 18', name: 'harness-staff-dev' }], spaces: [{ id: 4, name: 'busy', profileId: 'Profile 16' }] });
    const r = qaProfiles({ ...base(), count: 1, ego: f.ego, launch: f.launch });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.ok && r.profiles.map(({ id, name, created }) => ({ id, name, created })), [{ id: 'Profile 19', name: 'harness-qa2', created: true }]);
    assert.deepEqual(f.launched, ['Profile 19']);
    assert.equal(f.state.profiles.find((p) => p.id === 'Profile 19')?.name, 'harness-qa2');
    assert.ok(!f.state.spaces.some((s) => s.profileId === 'Profile 19'), 'no window left on the new profile');
    const rename = f.scripts.find((s) => s.includes('manageProfile')) ?? '';
    assert.match(rename, /taskSpace\("harness-qa-profile-2-[a-z0-9]+", \{ profileId: dir \}\)/);
    assert.match(rename, /x\.profileId === dir/, 'closing blank windows is limited to the new profile');
  });

  it('starts at harness-qa1 when none exist and skips profile folders left on disk', () => {
    const f = fakeEgo({ profiles: [...REAL] });
    const r = qaProfiles({ ...base(), count: 2, ego: f.ego, launch: f.launch, dirExists: (d) => d === 'Profile 7' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.ok && r.profiles.map((p) => [p.id, p.name]), [['Profile 8', 'harness-qa1'], ['Profile 9', 'harness-qa2']]);
  });

  it('--space-name opens a space per profile and returns its number; a name clash changes nothing', () => {
    const f = fakeEgo({ profiles: [...REAL, { id: 'Profile 16', name: 'harness-qa1' }, { id: 'Profile 17', name: 'harness-qa2' }] });
    const store = memStore();
    const r = qaProfiles({ ...base(), store, count: 2, spaceName: 'qa-login', ego: f.ego, launch: f.launch });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.ok && r.profiles.map((p) => [p.name, typeof p.space]), [['harness-qa1', 'number'], ['harness-qa2', 'number']]);
    assert.deepEqual(f.state.spaces.map((s) => [s.name, s.profileId]), [['qa-login-1', 'Profile 16'], ['qa-login-2', 'Profile 17']]);
    const again = qaProfiles({ ...base(), store, count: 2, spaceName: 'qa-login', ego: f.ego, launch: f.launch });
    assert.match(again.ok ? '' : again.error, /qa-login-1 already exists/);
    assert.deepEqual(f.launched, []);
    assert.equal(qaProfiles({ ...base(), spaceName: 'bad name;', ego: f.ego }).ok, false);
  });

  it('reports why it could not get ready and never counts that as ready', () => {
    const noRename = fakeEgo({ profiles: [...REAL], renameWorks: false });
    const r1 = qaProfiles({ ...base(), ego: noRename.ego, launch: noRename.launch });
    assert.match(r1.ok ? '' : r1.error, /was not renamed to harness-qa1/);
    const never = fakeEgo({ profiles: [...REAL], appear: false });
    const r2 = qaProfiles({ ...base(), ego: never.ego, launch: never.launch });
    assert.match(r2.ok ? '' : r2.error, /did not appear/);
    const r3 = qaProfiles({ ...base(), ego: fakeEgo({ profiles: [...REAL] }).ego, launch: () => ({ ok: false, error: 'no executable' }) });
    assert.deepEqual(r3, { ok: false, error: 'no executable' });
    const full = fakeEgo({
      profiles: Array.from({ length: 10 }, (_, i) => ({ id: `Profile ${i + 10}`, name: `harness-qa${i + 1}` })),
      spaces: Array.from({ length: 10 }, (_, i) => ({ id: i, name: `s${i}`, profileId: `Profile ${i + 10}` })),
    });
    const r4 = qaProfiles({ ...base(), ego: full.ego, launch: full.launch });
    assert.match(r4.ok ? '' : r4.error, /already 10 QA profiles/);
    assert.deepEqual(full.launched, []);
    for (const count of [0, 6, 1.5, NaN]) assert.equal(qaProfiles({ ...base(), count, ego: full.ego }).ok, false, String(count));
    const broken = qaProfiles({ ...base(), ego: () => ({ status: 1, stdout: '', stderr: 'Error: EGO_UNAVAILABLE' }) });
    assert.match(broken.ok ? '' : broken.error, /exit 1.*EGO_UNAVAILABLE/);
    const missing = qaProfiles({ ...base(), ego: () => ({ status: null, stdout: '', stderr: 'ENOENT' }) });
    assert.match(missing.ok ? '' : missing.error, /not installed/);
  });

  it('planProfiles: an unnumbered harness-qa name sorts last; the next number follows the numbered ones', () => {
    const plan = planProfiles({ profiles: [{ id: 'Profile 2', name: 'harness-qa-old' }, { id: 'Profile 12', name: 'harness-qa3' }, { id: 'Default', name: 'person' }], spaces: [] });
    assert.deepEqual(plan.free.map((p) => p.name), ['harness-qa3', 'harness-qa-old']);
    assert.equal(plan.nextNumber, 4);
    assert.equal(plan.nextDir, 13);
  });

  it('lock: a held lock fails after waiting; a stale one is cleared', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-lock-'));
    const path = join(dir, 'lock');
    try {
      const first = acquireLock({ path, wait: 0 });
      assert.equal(first.ok, true);
      const second = acquireLock({ path, wait: 0, sleep: () => {} });
      assert.match(second.ok ? '' : second.error, /another session/);
      if (first.ok) first.release();
      mkdirSync(path);
      const old = (Date.now() - 600_000) / 1000;
      utimesSync(path, old, old);
      const third = acquireLock({ path, wait: 0 });
      assert.equal(third.ok, true);
      if (third.ok) third.release();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reservations: --hold --space-name, --close, --keep, owner tracking, safe release log', () => {
  it('tracks Claude/Codex session id, Orca terminal handle, and cwd fallback', () => {
    assert.deepEqual(currentOwner({ CLAUDE_CODE_SESSION_ID: 's1', ORCA_TERMINAL_HANDLE: 'term_42' }, '/p'), {
      owner: 'session:s1',
      cwd: '/p',
      terminal: 'term_42',
    });
    assert.deepEqual(currentOwner({ CODEX_SESSION_ID: 'cx1' }, '/p'), { owner: 'session:cx1', cwd: '/p' });
    assert.deepEqual(currentOwner({ ORCA_TERMINAL_HANDLE: 'term_99' }, '/p'), {
      owner: 'session:term_99',
      cwd: '/p',
      terminal: 'term_99',
    });
    assert.deepEqual(currentOwner({}, '/p'), { owner: 'cwd:/p', cwd: '/p' });
  });

  it('--hold --space-name reserves QA profiles, opens spaces, blocks other sessions and non-QA profiles', () => {
    const f = fakeEgo({ profiles: [...REAL, { id: 'Profile 16', name: 'harness-qa1' }, { id: 'Profile 17', name: 'harness-qa2' }] });
    const store = memStore();
    const held = holdProfiles({
      names: ['harness-qa1'],
      spaceName: 'demo-check',
      purpose: 'staging login',
      keep: true,
      ego: f.ego,
      store,
      owner: ownerA,
      now: () => clock,
      lock: noLock,
    });
    assert.equal(held.ok, true, JSON.stringify(held));
    assert.equal(held.ok && typeof held.profiles[0].space, 'number');
    assert.equal(held.ok && held.profiles[0].until, null);
    assert.equal(store.data()['Profile 16'].terminal, 'term_abc123');

    // Another owner cannot hold it
    const clash = holdProfiles({ names: ['harness-qa1'], ego: f.ego, store, owner: ownerB, now: () => clock, lock: noLock });
    assert.match(clash.ok ? '' : clash.error, /already reserved by another session.*term_abc123/);

    // Real account profile cannot be held
    const bad = holdProfiles({ names: ['Person 1'], ego: f.ego, store, owner: ownerA, now: () => clock, lock: noLock });
    assert.match(bad.ok ? '' : bad.error, /not a QA profile/);
  });

  it('--close closes QA spaces, protects non-QA windows & other owners, auto-releases timed but keeps --keep', () => {
    const f = fakeEgo({
      profiles: [...REAL, { id: 'Profile 16', name: 'harness-qa1' }, { id: 'Profile 17', name: 'harness-qa2' }],
      spaces: [
        { id: 10, name: 'personal', profileId: 'Profile 1' },
        { id: 11, name: 'timed-work', profileId: 'Profile 16' },
        { id: 12, name: 'keep-work', profileId: 'Profile 17' },
      ],
    });
    const store = memStore({
      'Profile 16': { name: 'harness-qa1', owner: ownerA.owner, cwd: ownerA.cwd, purpose: 'smoke', at: clock, until: clock + 3_600_000, terminal: ownerA.terminal },
      'Profile 17': { name: 'harness-qa2', owner: ownerA.owner, cwd: ownerA.cwd, purpose: 'keep-login', at: clock, until: null, terminal: ownerA.terminal },
    });

    // Refuses non-QA window
    const nonQa = closeSpaces({ ids: [10], ego: f.ego, store, owner: ownerA, now: () => clock, lock: noLock });
    assert.match(nonQa.ok ? '' : nonQa.error, /non-QA profile/);
    assert.equal(f.state.spaces.length, 3);

    // Refuses another owner without --force
    const other = closeSpaces({ ids: [11], ego: f.ego, store, owner: ownerB, now: () => clock, lock: noLock });
    assert.match(other.ok ? '' : other.error, /reserved by another session/);

    // Owner closes both spaces: timed reservation auto-releases (and logs), --keep reservation stays protected!
    const closed = closeSpaces({ ids: [11, 12], ego: f.ego, store, owner: ownerA, now: () => clock, lock: noLock });
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.deepEqual(closed.ok && closed.released, ['harness-qa1']);
    assert.equal(store.data()['Profile 16'], undefined);
    assert.ok(store.data()['Profile 17'], '--keep reservation stays held after --close');
    assert.equal(store.logged.length, 1);
  });

  it('--release protects --keep on bare call, reports other sessions in cwd, and aborts if release log fails', () => {
    const store = memStore({
      'Profile 16': { name: 'harness-qa1', owner: ownerA.owner, cwd: ownerA.cwd, purpose: 'timed', at: clock, until: clock + 3_600_000 },
      'Profile 17': { name: 'harness-qa2', owner: ownerA.owner, cwd: ownerA.cwd, purpose: 'long', at: clock, until: null },
      'Profile 18': { name: 'harness-qa3', owner: ownerB.owner, cwd: ownerA.cwd, purpose: 'peer', at: clock, until: clock + 3_600_000 },
    });

    // Bare release: releases only ownerA's timed reservation; keeps --keep and ownerB's reservation
    const r = releaseProfiles({ store, owner: ownerA, now: () => clock, lock: noLock });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.ok && r.released, ['harness-qa1']);
    assert.deepEqual(r.ok && r.kept.map((k) => k.name), ['harness-qa2']);
    assert.deepEqual(r.ok && r.others.map((o) => o.name), ['harness-qa3']);
    assert.equal(store.logged.length, 1);
    assert.match(reholdCommand(r.ok ? r.entries[0] : /** @type {any} */ ({}), clock), /--hold harness-qa1 --hours 1 --purpose 'timed'/);

    // Explicit --release of --keep succeeds; another owner requires --force
    const noForce = releaseProfiles({ names: ['harness-qa3'], store, owner: ownerA, now: () => clock, lock: noLock });
    assert.match(noForce.ok ? '' : noForce.error, /--force/);
    const forced = releaseProfiles({ names: ['harness-qa3'], store, owner: ownerA, force: true, now: () => clock, lock: noLock });
    assert.equal(forced.ok, true);

    // Release log failure aborts release so reservation is preserved
    const brokenLog = {
      ...store,
      log: () => { throw new Error('disk full'); },
    };
    const aborted = releaseProfiles({ names: ['harness-qa2'], store: brokenLog, owner: ownerA, now: () => clock, lock: noLock });
    assert.match(aborted.ok ? '' : aborted.error, /writing the release log failed.*disk full/);
    assert.ok(store.data()['Profile 17'], 'reservation remains intact when log write fails');
  });

  it('fileStore writes reservations atomically and appends release entries to .released.jsonl', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-qa-store-'));
    try {
      const path = join(dir, 'ego-qa-profiles.json');
      const store = fileStore(path);
      store.write({ 'Profile 16': { name: 'harness-qa1', owner: ownerA.owner, cwd: ownerA.cwd, purpose: 'p', at: clock, until: clock + 3_600_000 } });
      const res = releaseProfiles({ store, owner: ownerA, now: () => clock, lock: noLock });
      assert.equal(res.ok, true);
      const logLines = readFileSync(releaseLogPath(path), 'utf8').trim().split('\n');
      assert.equal(logLines.length, 1);
      assert.equal(JSON.parse(logLines[0]).name, 'harness-qa1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--list and CLI argument validation', () => {
    const f = fakeEgo({ profiles: [...REAL, { id: 'Profile 16', name: 'harness-qa1' }], spaces: [{ id: 1, name: 's', profileId: 'Profile 16' }] });
    const store = memStore({ 'Profile 16': { name: 'harness-qa1', owner: ownerA.owner, cwd: ownerA.cwd, purpose: 'qa', at: clock, until: null, terminal: 'term_abc123' } });
    const listed = listProfiles({ ego: f.ego, store, now: () => clock });
    assert.equal(listed.ok, true);
    assert.match(listed.ok ? listed.items[0].line : '', /harness-qa1.*reserved.*term_abc123.*1 space/);

    assert.equal(argsProblem(['--hold', 'harness-qa1', '--space-name', 'qa1', '--keep']), null);
    assert.equal(argsProblem(['--close', '12', '--force']), null);
    assert.equal(argsProblem(['--help']), 'help');
    assert.match(argsProblem(['--unknown']) ?? '', /unknown argument/);
    assert.match(argsProblem(['--hold', 'harness-qa1', '--close', '1']) ?? '', /cannot be combined/);
    assert.match(argsProblem(['--force']) ?? '', /only be used with/);
  });

  it('prefers free QA profiles configured in per-PC .claude/project-profile/local.json', () => {
    const repo = mkdtempSync(join(tmpdir(), 'harness-qa-local-'));
    try {
      spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { encoding: 'utf8' });
      writeFileSync(join(repo, 'README.md'), 'test\n');
      writeLocal(repo, { ego: { qaProfiles: ['harness-qa3', 'harness-qa2'] }, ports: {} });

      const f = fakeEgo({
        profiles: [
          ...REAL,
          { id: 'Profile 16', name: 'harness-qa1' },
          { id: 'Profile 17', name: 'harness-qa2' },
          { id: 'Profile 18', name: 'harness-qa3' },
        ],
      });
      const r = qaProfiles({ ...base(), owner: { owner: 'session:sess-L', cwd: repo }, count: 2, ego: f.ego, launch: f.launch });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.ok && r.profiles.map((p) => p.name), ['harness-qa3', 'harness-qa2']);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
