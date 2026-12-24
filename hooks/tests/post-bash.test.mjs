// Unit tests for hooks/post-bash.mjs and deps-latest install parsing/advisory helpers.
// Run: node --test hooks/tests/post-bash.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findInstalls, installNotice, writeCachedDoc } from '../../scripts/lib/deps-latest.mjs';
import { handlePostBash } from '../post-bash.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const POST_BASH_SCRIPT = join(REPO_ROOT, 'hooks', 'post-bash.mjs');

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T00:00:00Z');
const daysAgo = (d) => new Date(NOW - d * DAY).toISOString();

const SAMPLE_DOC = {
  'dist-tags': { latest: '2.1.0' },
  versions: {
    '1.0.0': {},
    '2.0.0': {},
    '2.1.0': {},
  },
  time: {
    '1.0.0': daysAgo(60),
    '2.0.0': daysAgo(15),
    '2.1.0': daysAgo(1), // inside 3-day cool-down
  },
};

describe('findInstalls and installNotice', () => {
  it('parses pnpm, npm, bun, and yarn package installs while skipping flags and non-registry specs', () => {
    assert.deepEqual(findInstalls('pnpm --filter web add -D zod@3.24.0 @tanstack/react-query'), [
      { name: 'zod', spec: '3.24.0' },
      { name: '@tanstack/react-query', spec: null },
    ]);
    assert.deepEqual(findInstalls('npm i lodash@4.17.21 && bun add hono'), [
      { name: 'lodash', spec: '4.17.21' },
      { name: 'hono', spec: null },
    ]);
    assert.deepEqual(findInstalls('pnpm add file:../local-pkg https://example.com/a.tgz'), []);
    assert.deepEqual(findInstalls('git status && node --test'), []);
  });

  it('builds a notice only when version violates cool-down, trails a major, or has advisories', () => {
    const okNotice = installNotice({
      name: 'foo',
      installed: '2.0.0',
      declared: null,
      latest: { version: '2.1.0', age: 1, wait: 3, blockers: [{ kind: 'age', text: '나온 지 1일(대기 3일)' }], unknown: [] },
      recommended: { version: '2.0.0', age: 15, wait: 3, blockers: [], unknown: [] },
      best: { version: '2.0.0', age: 15, wait: 3, blockers: [], unknown: [] },
      keep: false,
      jump: null,
      advisories: [],
      remaining: [],
      fix: null,
      releases: null,
    });
    assert.equal(okNotice, null);

    const tooNew = installNotice({
      name: 'foo',
      installed: '2.1.0',
      declared: null,
      latest: { version: '2.1.0', age: 1, wait: 3, blockers: [{ kind: 'age', text: '나온 지 1일(대기 3일)' }], unknown: [] },
      recommended: { version: '2.0.0', age: 15, wait: 3, blockers: [], unknown: [] },
      best: { version: '2.0.0', age: 15, wait: 3, blockers: [], unknown: [] },
      keep: true,
      jump: null,
      advisories: [],
      remaining: [],
      fix: null,
      releases: null,
    });
    assert.match(tooNew ?? '', /권장은 2\.0\.0/);
    assert.match(tooNew ?? '', /harness\.mjs deps:latest foo/);
  });
});

describe('hooks/post-bash.mjs non-blocking advisories', () => {
  it('emits Claude PostToolUse additionalContext on cool-down violation and uses cache offline', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'harness-post-bash-cache-'));
    try {
      writeCachedDoc(cacheDir, 'demo-pkg', SAMPLE_DOC, NOW);
      let networkCalls = 0;
      const failFetch = async () => {
        networkCalls += 1;
        throw new Error('offline');
      };

      const res = await handlePostBash(
        {
          tool_name: 'Bash',
          tool_input: { command: 'pnpm add demo-pkg@2.1.0' },
          tool_response: { exit_code: 0 },
          cwd: cacheDir,
        },
        { agy: false, fetch: failFetch, now: NOW, cacheDir },
      );
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUse');
      assert.match(parsed.hookSpecificOutput.additionalContext, /demo-pkg 2\.1\.0/);
      assert.match(parsed.hookSpecificOutput.additionalContext, /권장은 2\.0\.0/);
      // Advisory bulk call may fail offline without blocking, while doc lookup hit cache
      assert.ok(networkCalls <= 1);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('stays completely silent on non-install commands, failed commands, or offline cache misses', async () => {
    let called = 0;
    const offlineFetch = async () => {
      called += 1;
      throw new Error('ENETUNREACH');
    };

    const nonInstall = await handlePostBash(
      { tool_name: 'Bash', tool_input: { command: 'git diff --stat' }, tool_response: { exit_code: 0 }, cwd: REPO_ROOT },
      { fetch: offlineFetch, cacheDir: null },
    );
    assert.equal(nonInstall.stdout, '');
    assert.equal(called, 0);

    const failedCmd = await handlePostBash(
      { tool_name: 'Bash', tool_input: { command: 'npm install demo-pkg@2.1.0' }, tool_response: { exit_code: 1 }, cwd: REPO_ROOT },
      { fetch: offlineFetch, cacheDir: null },
    );
    assert.equal(failedCmd.stdout, '');
    assert.equal(called, 0);

    const offlineInstall = await handlePostBash(
      { tool_name: 'Bash', tool_input: { command: 'npm install demo-pkg@2.1.0' }, tool_response: { exit_code: 0 }, cwd: REPO_ROOT },
      { fetch: offlineFetch, cacheDir: null },
    );
    assert.equal(offlineInstall.stdout, '');
    assert.equal(offlineInstall.stderr, '');
    assert.equal(called, 1);
  });

  it('emits strict empty JSON stdout for --agy and handles invalid stdin without non-zero exit', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'harness-post-bash-agy-'));
    try {
      writeCachedDoc(cacheDir, 'demo-pkg', SAMPLE_DOC, NOW);
      const agyRes = await handlePostBash(
        {
          toolCall: { name: 'run_command', args: { CommandLine: 'bun add demo-pkg@2.1.0' } },
          cwd: cacheDir,
        },
        { agy: true, fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), now: NOW, cacheDir },
      );
      assert.equal(agyRes.stdout, '{}');
      assert.match(agyRes.stderr, /demo-pkg 2\.1\.0/);

      const cliBadClaude = spawnSync(process.execPath, [POST_BASH_SCRIPT], { input: 'not-json', encoding: 'utf8' });
      assert.equal(cliBadClaude.status, 0);
      assert.equal(cliBadClaude.stdout, '');

      const cliBadAgy = spawnSync(process.execPath, [POST_BASH_SCRIPT, '--agy'], { input: 'not-json', encoding: 'utf8' });
      assert.equal(cliBadAgy.status, 0);
      assert.equal(cliBadAgy.stdout, '{}');
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});
