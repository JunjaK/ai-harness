// Unit tests for the unified lightweight CLI (scripts/harness.mjs).
// Run: node --test scripts/tests/harness.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { COMMANDS } from '../harness.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_CLI = join(REPO_ROOT, 'scripts', 'harness.mjs');

function runCli(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [HARNESS_CLI, ...args], { cwd, encoding: 'utf8', timeout: 20_000 });
}

describe('scripts/harness.mjs unified CLI', () => {
  it('prints help listing all supported commands and rejects unknown commands with exit 2', () => {
    const help = runCli(['--help']);
    assert.equal(help.status, 0);
    for (const cmd of COMMANDS) {
      assert.ok(help.stdout.includes(cmd), `help output missing command: ${cmd}`);
    }
    const bad = runCli(['not-a-command']);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Unknown command/);
  });

  it('routes check and agy:build --out <tmp> cleanly without touching ~/.gemini', () => {
    const check = runCli(['check']);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /manifest:.*0 error\(s\)/);
    assert.match(check.stdout, /skill:.*0 error\(s\)/);
    assert.match(check.stdout, /agy-bundle:.*0 error\(s\)/);

    const scratch = mkdtempSync(join(tmpdir(), 'harness-cli-agy-'));
    try {
      const outDir = join(scratch, 'bundle');
      const build = runCli(['agy:build', '--out', outDir]);
      assert.equal(build.status, 0, build.stdout + build.stderr);
      assert.equal(existsSync(join(outDir, 'plugin.json')), true);
      assert.equal(existsSync(join(outDir, 'hooks.json')), true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('routes comments:check --all --json on an isolated directory and validates deps:latest usage', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'harness-cli-comments-'));
    try {
      const comments = runCli(['comments:check', '--all', '--root', scratch, '--json']);
      assert.equal(comments.status, 0, comments.stdout + comments.stderr);
      assert.deepEqual(JSON.parse(comments.stdout), { errors: [], checked: 0, skipped: [] });

      const depsNoArgs = runCli(['deps:latest']);
      assert.equal(depsNoArgs.status, 2);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('routes local subcommand to read/write per-PC local.json and rejects invalid port values', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'harness-cli-local-'));
    try {
      const init = spawnSync('git', ['-C', scratch, 'init', '-q', '-b', 'main'], { encoding: 'utf8' });
      assert.equal(init.status, 0);

      const write = runCli(['local', scratch, '--qa-profiles', 'harness-qa2,harness-qa1', '--app-port', '3000', '--db-port', '5432', '--json']);
      assert.equal(write.status, 0, write.stdout + write.stderr);
      const saved = JSON.parse(write.stdout);
      assert.equal(saved.excluded, true);
      assert.deepEqual(saved.value, { ego: { qaProfiles: ['harness-qa2', 'harness-qa1'] }, ports: { app: 3000, db: 5432 } });

      const read = runCli(['local', scratch, '--json']);
      assert.equal(read.status, 0, read.stdout + read.stderr);
      assert.deepEqual(JSON.parse(read.stdout).value, { ego: { qaProfiles: ['harness-qa2', 'harness-qa1'] }, ports: { app: 3000, db: 5432 } });

      const badPort = runCli(['local', scratch, '--db-port', '99999']);
      assert.equal(badPort.status, 2);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('routes memory:lint cleanly on an empty memory directory and validates --threshold', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'harness-cli-memlint-'));
    try {
      const ok = runCli(['memory:lint', scratch, '--root', scratch, '--json']);
      assert.equal(ok.status, 0, ok.stdout + ok.stderr);
      assert.equal(JSON.parse(ok.stdout).candidates.length, 0);

      const bad = runCli(['memory:lint', scratch, '--threshold', '0']);
      assert.equal(bad.status, 2);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
