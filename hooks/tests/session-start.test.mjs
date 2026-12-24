// Unit tests for hooks/session-start.mjs (offline diagnostics for Claude, Codex, and Antigravity).
// Run: node --test hooks/tests/session-start.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildSessionDiagnostics,
  describeDeps,
  describeGuardrails,
  describeMise,
  describeStaleDocs,
  describeWorktrees,
} from '../session-start.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PRESETS = join(REPO_ROOT, 'hooks', 'guardrails', 'presets');
const SESSION_START = join(REPO_ROOT, 'hooks', 'session-start.mjs');
const CODEX_SESSION_START = join(REPO_ROOT, 'codex', 'hooks', 'session-start.mjs');

describe('session-start offline diagnostics', () => {
  it('reports mise.toml missing binary, untrusted config, or uninstalled tools', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'harness-ss-mise-')));
    try {
      const tomlPath = join(dir, 'mise.toml');
      writeFileSync(tomlPath, '[tools]\nnode = "22"\n');

      const enoent = describeMise(dir, {
        run: (cmd) => (cmd === 'mise' ? { status: null, stdout: '', stderr: '', error: Object.assign(new Error('not found'), { code: 'ENOENT' }) } : { status: 1, stdout: '', stderr: '' }),
      });
      assert.match(enoent[0] ?? '', /not on PATH/);

      const untrusted = describeMise(dir, {
        run: (cmd) => (cmd === 'mise' ? { status: 1, stdout: '', stderr: 'Config files are not trusted' } : { status: 1, stdout: '', stderr: '' }),
      });
      assert.match(untrusted[0] ?? '', /mise trust/);

      const missing = describeMise(dir, {
        run: (cmd) => (cmd === 'mise'
          ? { status: 0, stdout: JSON.stringify({ node: [{ requested_version: '22', installed: false, source: { path: tomlPath } }] }), stderr: '' }
          : { status: 1, stdout: '', stderr: '' }),
      });
      assert.match(missing[0] ?? '', /node@22/);

      const ok = describeMise(dir, {
        run: (cmd) => (cmd === 'mise'
          ? { status: 0, stdout: JSON.stringify({ node: [{ requested_version: '22', installed: true, source: { path: tomlPath } }] }), stderr: '' }
          : { status: 1, stdout: '', stderr: '' }),
      });
      assert.deepEqual(ok, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('summarizes package.json frameworks, stale active docs, guardrails presets, and worktree counts', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'harness-ss-all-')));
    try {
      // package.json
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { react: '^19.0.0', zustand: '^5.0.0' }, devDependencies: { typescript: '^5.7.0' } }));
      const deps = describeDeps(dir);
      assert.match(deps[0] ?? '', /react \^19\.0\.0.*typescript \^5\.7\.0.*zustand \^5\.0\.0/);

      // stale _docs/active/
      const active = join(dir, '_docs', 'active', 'planning');
      mkdirSync(active, { recursive: true });
      const oldDoc = join(active, '2026-01-01-old.md');
      writeFileSync(oldDoc, '# old\n');
      const now = Date.parse('2026-12-24T00:00:00Z');
      const oldDate = new Date(now - 20 * 86_400_000);
      utimesSync(oldDoc, oldDate, oldDate);
      assert.match(describeStaleDocs(dir, { now })[0] ?? '', /1 stale active doc/);

      // guardrails: profile without guardrails.json -> setup suggestion
      const profileDir = join(dir, '.claude', 'project-profile');
      mkdirSync(profileDir, { recursive: true });
      assert.match(describeGuardrails(dir, { pluginRoot: REPO_ROOT })[0] ?? '', /No branch rules/);

      // guardrails: solo-pr preset detected by name
      copyFileSync(join(PRESETS, 'solo-pr.json'), join(profileDir, 'guardrails.json'));
      assert.match(describeGuardrails(dir, { pluginRoot: REPO_ROOT })[0] ?? '', /Active preset: solo-pr/);

      // worktrees >= 5
      const wtText = [
        'worktree /repo/main\nHEAD a\nbranch refs/heads/main',
        ...[1, 2, 3, 4, 5].map((n) => `worktree /repo/wt-${n}\nHEAD a\nbranch refs/heads/f-${n}`),
      ].join('\n\n');
      const wtLines = describeWorktrees(dir, {
        run: (_cmd, args) => {
          if (args.includes('--show-toplevel')) return { status: 0, stdout: dir, stderr: '' };
          if (args.includes('worktree')) return { status: 0, stdout: wtText, stderr: '' };
          return { status: 1, stdout: '', stderr: '' };
        },
      });
      assert.match(wtLines[0] ?? '', /5 linked worktree/);

      const combined = buildSessionDiagnostics({ projectDir: dir, pluginRoot: REPO_ROOT, now, run: () => ({ status: 1, stdout: '', stderr: '' }) });
      assert.match(combined, /\[deps\]/);
      assert.match(combined, /\[docs-sweep\]/);
      assert.match(combined, /\[guardrails\]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits proper JSON envelopes for Claude, Codex, and Antigravity CLIs', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'harness-ss-cli-')));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { next: '^15.0.0' } }));

      const claude = spawnSync(process.execPath, [SESSION_START], {
        input: JSON.stringify({ cwd: dir }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(claude.status, 0, claude.stderr);
      assert.match(JSON.parse(claude.stdout).hookSpecificOutput.additionalContext, /next \^15\.0\.0/);

      const codex = spawnSync(process.execPath, [CODEX_SESSION_START], {
        input: JSON.stringify({ cwd: dir }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: '' },
        encoding: 'utf8',
      });
      assert.equal(codex.status, 0, codex.stderr);
      assert.match(JSON.parse(codex.stdout).hookSpecificOutput.additionalContext, /next \^15\.0\.0/);

      const agy = spawnSync(process.execPath, [SESSION_START, '--agy'], {
        input: JSON.stringify({ workspacePaths: [dir] }),
        encoding: 'utf8',
      });
      assert.equal(agy.status, 0, agy.stderr);
      const parsed = JSON.parse(agy.stdout);
      assert.match(parsed.injectSteps[0].systemMessage.systemMessage, /next \^15\.0\.0/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
