// Unit tests for hooks/lib/bash-judge.mjs, hooks/lib/agy-io.mjs, hooks/lib/git-memo.mjs, and hooks/pre-bash.mjs.
// Run: node --test hooks/tests/bash-judge.test.mjs

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { agyCommand, agyCwd, agyPreToolOutput, agySkipsPermissions, agyStopAlreadyContinued, agyStopOutput } from '../lib/agy-io.mjs';
import { evaluateCommand, forbiddenMatch, globMatch, judgeBash, judgeFailure } from '../lib/bash-judge.mjs';
import { disableGitMemo, enableGitMemo, gitSignature, memoGit } from '../lib/git-memo.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PRESETS = join(REPO_ROOT, 'hooks', 'guardrails', 'presets');
const PRE_BASH = join(REPO_ROOT, 'hooks', 'pre-bash.mjs');
const CODEX_PRE_BASH = join(REPO_ROOT, 'codex', 'hooks', 'pre-bash.mjs');

function git(args, cwd) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function makeFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-judge-')));
  const proj = join(root, 'proj');
  const wt = join(root, 'wt');
  mkdirSync(join(proj, '.claude', 'project-profile'), { recursive: true });
  git(['init', '-q', proj], root);
  git(['commit', '-q', '--allow-empty', '-m', 'init'], proj);
  for (const b of ['feature', 'stage', 'dev']) git(['branch', b], proj);

  const be = join(proj, 'be');
  mkdirSync(be, { recursive: true });
  git(['init', '-q', be], root);
  git(['commit', '-q', '--allow-empty', '-m', 'init'], be);
  git(['checkout', '-q', '-b', 'stage'], be);

  git(['worktree', 'add', '-q', wt, '-b', 'wt-feature'], proj);

  const cfg = join(proj, '.claude', 'project-profile', 'guardrails.json');
  const setPreset = (name, extraRepos = {}, extraFields = {}) => {
    const base = JSON.parse(readFileSync(join(PRESETS, `${name}.json`), 'utf8'));
    Object.assign(base.repos, extraRepos);
    Object.assign(base, extraFields);
    writeFileSync(cfg, JSON.stringify(base));
  };
  const on = (branch) => git(['checkout', '-q', branch], proj);
  return { root, proj, be, wt, cfg, setPreset, on, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function parseDecision(raw) {
  if (!raw) return { decision: 'none', reason: '' };
  const parsed = JSON.parse(raw);
  const out = parsed.hookSpecificOutput ?? parsed;
  return {
    decision: out.permissionDecision ?? out.decision ?? 'none',
    reason: out.permissionDecisionReason ?? out.reason ?? '',
  };
}

describe('bash-judge presets, wrappers, worktrees, and gh pr merge', () => {
  it('enforces strict, multi-repo, worktree, wrapper, and nested rules', () => {
    const f = makeFixture();
    try {
      f.setPreset('strict', {
        be: { branches: [{ pattern: 'main', merge: 'deny' }, { pattern: 'stage', commit: 'ask', push: 'ask' }] },
      });
      const ask = (cmd, opts = {}) =>
        parseDecision(judgeBash(
          { tool_name: 'Bash', tool_input: { command: cmd }, cwd: opts.cwd ?? f.proj, permission_mode: opts.mode ?? 'default' },
          { projectDir: f.proj, ghBase: opts.ghBase ?? (() => 'main'), ...opts },
        ));

      f.on('main');
      assert.equal(ask('git commit -m x').decision, 'deny');
      f.on('feature');
      assert.equal(ask('git commit -m x').decision, 'none');
      assert.equal(ask('cd be && git commit -m x').decision, 'ask');
      assert.equal(ask('git -C be push origin HEAD:stage').decision, 'ask');
      assert.equal(ask('git checkout main && git commit -m x').decision, 'deny');
      assert.equal(ask('git push origin +feature:main').decision, 'deny');
      assert.equal(ask('git push --tags').decision, 'none');
      assert.equal(ask('git push origin --all').decision, 'deny');
      assert.equal(ask('echo $(git push)').decision, 'deny');
      assert.equal(ask('bash -c "git push"').decision, 'deny');
      assert.equal(ask("bash -c 'git push origin main'").decision, 'deny');
      assert.equal(ask("/bin/bash -lc 'git commit -m x'").decision, 'deny');
      assert.equal(ask("eval 'git push origin main'").decision, 'deny');
      assert.equal(ask("sh -c 'gh pr merge 12'").decision, 'deny');
      assert.equal(ask("bash -c 'echo hello'").decision, 'none');
      assert.equal(ask('cd "$DIR" && git commit -m x').decision, 'deny');
      assert.equal(ask('gh pr merge 12').decision, 'deny');
      assert.match(ask('gh pr merge 12', { ghBase: () => null }).reason, /within 5 s/);
      assert.equal(ask('cd be && git commit -m x', { mode: 'bypassPermissions' }).decision, 'deny');
      assert.equal(ask('cd be && git commit -m x', { mode: 'dontAsk' }).decision, 'deny');
      assert.equal(ask('git switch main && git commit -m x', { cwd: f.wt }).decision, 'deny');
      assert.equal(ask('git commit -m x', { cwd: f.wt }).decision, 'none');
      assert.equal(ask('timeout 60 git push origin main').decision, 'deny');
      assert.equal(ask('timeout 60 git push origin feature').decision, 'none');
      assert.equal(ask('G=git; $G push origin main').decision, 'deny');
      assert.equal(ask('ssh deploy@host git push origin main').decision, 'deny');
      assert.equal(ask('echo "git push origin main"').decision, 'none');
      assert.equal(ask('git commit -m "fix && git push origin main"').decision, 'none');
      assert.equal(ask('git commit -m "(fix) a"').decision, 'none');
      assert.equal(ask('git merge --abort').decision, 'none');
      assert.equal(ask('git status && git log --oneline -3').decision, 'none');
      assert.equal(ask('ls -la').decision, 'none');

      // Detached HEAD applies strictest repo rule
      git(['checkout', '-q', '--detach'], f.be);
      assert.equal(ask('git -C be commit -m x').decision, 'ask');
    } finally {
      f.cleanup();
    }
  });

  it('enforces solo-pr and solo-direct presets identically across Claude, Codex, and agy', () => {
    const f = makeFixture();
    try {
      f.setPreset('solo-pr');
      f.on('main');
      const run = (cmd, extra = {}) =>
        parseDecision(judgeBash(
          { tool_name: 'Bash', tool_input: { command: cmd }, cwd: f.proj, permission_mode: 'default' },
          { projectDir: f.proj, ghBase: extra.ghBase ?? (() => 'main'), ...extra },
        ));

      assert.equal(run('gh pr merge 12').decision, 'none');
      assert.equal(run('git commit -m x').decision, 'ask');
      assert.equal(run('git push origin main').decision, 'ask');
      assert.equal(run('git push --force origin main').decision, 'deny');
      assert.equal(run('git push --force-with-lease origin main').decision, 'deny');
      assert.equal(run('git push origin --delete main').decision, 'deny');
      assert.equal(run('git push origin :main').decision, 'deny');
      assert.equal(run('git branch -D main').decision, 'deny');
      assert.equal(run('git reset --hard HEAD~1').decision, 'ask');
      assert.equal(run('git clean -fd').decision, 'ask');
      assert.equal(run('gh pr merge 12', { ghBase: () => 'prod' }).decision, 'ask');
      assert.equal(run("git commit -m \"bash -c 'git push'\"").decision, 'ask'); // on main

      // Codex escalates ask -> deny
      assert.equal(run('git commit -m x', { codex: true }).decision, 'deny');
      assert.match(run('git commit -m x', { codex: true }).reason, /cannot prompt/);

      // Antigravity: safe prompt mode uses force_ask; skip-permissions escalates strict ask to deny
      assert.equal(run('git reset --hard', { agy: true, agySkipPermissions: false }).decision, 'force_ask');
      assert.equal(run('git reset --hard', { agy: true, agySkipPermissions: true }).decision, 'deny');
      assert.equal(run('git status', { agy: true, agySkipPermissions: true }).decision, 'allow');

      // solo-direct preset
      f.setPreset('solo-direct');
      assert.equal(run('git commit -m x').decision, 'none');
      assert.equal(run('git push origin main').decision, 'none');
      assert.equal(run('git push --force origin main').decision, 'deny');
      assert.equal(run("bash -c 'git push --force origin main'").decision, 'deny');
      assert.equal(run("eval 'git branch -D main'").decision, 'deny');
      assert.equal(run("eval 'git reset --hard HEAD'").decision, 'ask');
    } finally {
      f.cleanup();
    }
  });

  it('enforces forbiddenCommands with wrappers, nested shells, and literal echo exclusion', () => {
    const f = makeFixture();
    try {
      f.setPreset('strict', {}, { forbiddenCommands: ['pnpm test'] });
      const check = (cmd) => evaluateCommand({ command: cmd, cwd: f.proj, projectDir: f.proj });

      for (const blocked of [
        'pnpm test',
        'echo safe && pnpm test --runInBand',
        "bash -c 'pnpm test'",
        "bash -lc 'pnpm test'",
        "/bin/bash -c 'pnpm test'",
        "eval 'pnpm test'",
        'eval "pnpm test"',
        'bash -c "eval \'pnpm test\'"',
        'echo $(pnpm test)',
        'echo safe | xargs pnpm test',
        'timeout 600 pnpm test',
        'nice -n 5 pnpm test',
        'echo `pnpm test`',
        '`printf pnpm` test',
        '$(printf pnpm) test',
        'P=pnpm; $P test',
        'P=pnpm; "$P" test',
        'P=pnpm; timeout 600 "$P" test',
        'P=pnpm; ${P} test',
        'ssh host pnpm test',
      ]) {
        const verdict = check(blocked);
        assert.equal(verdict?.decision, 'deny', `expected deny for: ${blocked}`);
        assert.match(verdict?.reason ?? '', /forbidden command/);
      }

      for (const allowed of [
        "echo 'pnpm test'",
        'echo "pnpm test"',
        "echo '`pnpm test`'",
        "echo '$(pnpm test)'",
        'P=pnpm; echo "$P" test',
        'pnpm tester',
        'timeout 600 pnpm lint',
      ]) {
        assert.equal(check(allowed), null, `expected allow for: ${allowed}`);
      }

      // Invalid forbiddenCommands config fails closed
      writeFileSync(f.cfg, JSON.stringify({ version: 1, repos: {}, forbiddenCommands: 'pnpm test' }));
      assert.equal(check('echo safe')?.decision, 'deny');
    } finally {
      f.cleanup();
    }
  });

  it('runs pre-bash.mjs and codex/hooks/pre-bash.mjs CLIs end-to-end', () => {
    const f = makeFixture();
    try {
      f.setPreset('solo-pr');
      f.on('main');

      const codexRes = spawnSync(process.execPath, [CODEX_PRE_BASH], {
        input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: f.proj }),
        encoding: 'utf8',
      });
      assert.equal(codexRes.status, 0);
      assert.equal(parseDecision(codexRes.stdout).decision, 'deny');

      const agyRes = spawnSync(process.execPath, [PRE_BASH, '--agy'], {
        input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git push --force origin main' } }, cwd: f.proj }),
        encoding: 'utf8',
      });
      assert.equal(agyRes.status, 0);
      assert.equal(parseDecision(agyRes.stdout).decision, 'deny');
    } finally {
      f.cleanup();
    }
  });
});

describe('agy-io and git-memo helpers', () => {
  it('detects agy auto-approve settings safely and guards Stop loops', () => {
    assert.equal(agySkipsPermissions({ platform: 'win32' }), true);
    assert.equal(agySkipsPermissions({
      platform: 'darwin',
      ppid: 100,
      readProcess: () => ({ ppid: 1, args: '/usr/local/bin/agy --dangerously-skip-permissions' }),
    }), true);
    assert.equal(agySkipsPermissions({
      platform: 'darwin',
      ppid: 100,
      readProcess: () => ({ ppid: 1, args: '/usr/local/bin/agy --mode accept-edits' }),
      readSettings: () => undefined,
    }), false);
    assert.equal(agySkipsPermissions({
      platform: 'darwin',
      ppid: 100,
      readProcess: () => ({ ppid: 1, args: '/usr/local/bin/agy' }),
      readSettings: () => JSON.stringify({ toolPermission: 'always-proceed' }),
    }), true);
    assert.equal(agyCommand({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }), 'git status');
    assert.equal(agyCwd({ workspacePaths: ['/tmp/ws'] }), '/tmp/ws');
    assert.equal(agyStopAlreadyContinued({ continuationActive: false, executionNum: 0 }), false);
    assert.equal(agyStopAlreadyContinued({ continuationActive: true, executionNum: 0 }), true);
    assert.equal(agyStopAlreadyContinued({ continuationActive: false, executionNum: 1 }), true);
    assert.equal(agyStopOutput(''), '{}');
    assert.deepEqual(JSON.parse(agyPreToolOutput({ decision: 'ask', reason: 'confirm' })), { decision: 'force_ask', reason: 'confirm' });
  });

  it('memoizes git lookups while HEAD is unchanged and invalidates on branch switch', () => {
    const f = makeFixture();
    enableGitMemo();
    try {
      let calls = 0;
      const run = () => {
        calls += 1;
        return `call-${calls}`;
      };
      const a = memoGit(f.proj, ['branch', '--show-current'], run);
      const b = memoGit(f.proj, ['branch', '--show-current'], run);
      assert.equal(a, 'call-1');
      assert.equal(b, 'call-1');
      assert.equal(calls, 1);

      const sig1 = gitSignature(f.proj);
      f.on('feature');
      const sig2 = gitSignature(f.proj);
      assert.notEqual(sig1, sig2);

      const c = memoGit(f.proj, ['branch', '--show-current'], run);
      assert.equal(c, 'call-2');
      assert.equal(calls, 2);
    } finally {
      disableGitMemo();
      f.cleanup();
    }
  });

  it('globMatch and judgeFailure work safely', () => {
    assert.equal(globMatch('release/v1.0', 'release/*'), true);
    assert.equal(globMatch('main', 'prod*'), false);
    assert.equal(judgeFailure(new Error('boom'), { tool_input: { command: 'ls' } }), '');
    assert.match(judgeFailure(new Error('boom'), { tool_input: { command: 'git push' } }), /deny/);
    assert.equal(forbiddenMatch('echo ok', []), null);
  });
});
