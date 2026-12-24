// Unit tests for scripts/lib/local-settings.mjs (per-PC .claude/project-profile/local.json + .git/info/exclude).
// Run: node --test scripts/tests/local-settings.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  LOCAL_REL_PATH,
  localPortFor,
  localProfilesFor,
  localSettingsPath,
  missingLocal,
  parseLocal,
  readLocal,
  writeLocal,
} from '../lib/local-settings.mjs';

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeGitRepo() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'harness-local-test-')));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'README.md'), 'init\n');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}

describe('parseLocal validation', () => {
  it('accepts valid ego.qaProfiles and ports and rejects invalid shapes or unknown keys', () => {
    const ok = parseLocal({ ego: { qaProfiles: ['harness-qa1', 'harness-qa2'] }, ports: { app: 3000, db: 5432 } });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.ok && ok.value, { ego: { qaProfiles: ['harness-qa1', 'harness-qa2'] }, ports: { app: 3000, db: 5432 } });

    assert.equal(parseLocal([]).ok, false);
    assert.equal(parseLocal({ unknown: 1 }).ok, false);
    assert.equal(parseLocal({ ego: { qaProfiles: ['personal-profile'] } }).ok, false);
    assert.equal(parseLocal({ ego: { qaProfiles: ['harness-qa1', 'harness-qa1'] } }).ok, false);
    assert.equal(parseLocal({ ego: { extra: true } }).ok, false);
    assert.equal(parseLocal({ ports: { db: 70000 } }).ok, false);
    assert.equal(parseLocal({ ports: { db: 0 } }).ok, false);
    assert.equal(parseLocal({ ports: { 'BAD KEY': 3000 } }).ok, false);
  });
});

describe('readLocal, writeLocal, and .git/info/exclude isolation', () => {
  it('writes atomically, auto-excludes via .git/info/exclude, and keeps git working tree clean', () => {
    const repo = makeGitRepo();
    try {
      const before = readLocal(repo);
      assert.equal(before.ok, true);
      assert.equal(before.ok && before.exists, false);
      assert.equal(missingLocal(before.ok ? before.value : { ego: {}, ports: {} }).length, 2);

      const saved = writeLocal(repo, { ego: { qaProfiles: ['harness-qa2'] }, ports: { app: 3100, db: 5439 } });
      assert.equal(saved.excluded, true);
      assert.equal(existsSync(saved.path), true);
      assert.equal(git(repo, ['status', '--short']), '');

      // Second write does not duplicate the exclude entry
      const saved2 = writeLocal(repo, { ego: { qaProfiles: ['harness-qa2', 'harness-qa1'] }, ports: { app: 3100, db: 5439 } });
      assert.equal(saved2.excluded, false);
      const excludeText = readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8');
      assert.equal(excludeText.split(/\r?\n/).filter((l) => l.trim() === LOCAL_REL_PATH).length, 1);

      const after = readLocal(repo);
      assert.equal(after.ok, true);
      assert.equal(after.ok && after.exists, true);
      assert.deepEqual(localProfilesFor(after.ok ? after.value : { ego: {}, ports: {} }), ['harness-qa2', 'harness-qa1']);
      assert.equal(localPortFor(after.ok ? after.value : { ego: {}, ports: {} }, 'app'), '3100');
      assert.equal(localPortFor(after.ok ? after.value : { ego: {}, ports: {} }, 'db'), '5439');
      assert.equal(localPortFor(after.ok ? after.value : { ego: {}, ports: {} }, 'missing'), undefined);
      assert.deepEqual(missingLocal(after.ok ? after.value : { ego: {}, ports: {} }), []);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('shares the primary checkout local.json from a linked git worktree', () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'harness-local-wt-')));
    const repo = join(base, 'main-repo');
    const wt = join(base, 'linked-wt');
    try {
      spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' });
      git(repo, ['config', 'user.email', 'test@example.com']);
      git(repo, ['config', 'user.name', 'Test']);
      writeFileSync(join(repo, 'README.md'), 'init\n');
      git(repo, ['add', 'README.md']);
      git(repo, ['commit', '-q', '-m', 'init']);
      git(repo, ['worktree', 'add', '-q', wt, '-b', 'feat/wt']);

      assert.equal(localSettingsPath(wt), localSettingsPath(repo));
      writeLocal(wt, { ego: { qaProfiles: ['harness-qa3'] }, ports: { db: 5444 } });

      const fromMain = readLocal(repo);
      assert.equal(fromMain.ok, true);
      assert.deepEqual(fromMain.ok && fromMain.value, { ego: { qaProfiles: ['harness-qa3'] }, ports: { db: 5444 } });
      assert.equal(git(wt, ['status', '--short']), '');
      assert.equal(git(repo, ['status', '--short']), '');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
