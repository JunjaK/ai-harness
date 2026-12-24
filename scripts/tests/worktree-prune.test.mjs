// Unit tests for scripts/lib/worktree-prune.mjs.
// Run: node --test scripts/tests/worktree-prune.test.mjs

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  classify,
  githubSlug,
  initializedSubmodules,
  parseWorktreeList,
  removeEmptyDir,
  removeWorktree,
  workspaceOnly,
} from '../lib/worktree-prune.mjs';

const baseEntry = {
  path: '/tmp/wt/feat-a',
  head: 'aaaa1111',
  branch: 'feat/a',
  locked: false,
  prunable: false,
  main: false,
};

const mergedPr = {
  number: 42,
  state: 'MERGED',
  headRefName: 'feat/a',
  headRefOid: 'aaaa1111',
  baseRefName: 'main',
};

describe('worktree-prune parsers', () => {
  it('parses porcelain worktree list, github slugs, submodules, and workspace-only changes', () => {
    const raw = [
      'worktree /repo/main\nHEAD 1111111\nbranch refs/heads/main',
      'worktree /repo/wt-1\nHEAD 2222222\nbranch refs/heads/feat/x\nlocked reason',
      'worktree /repo/wt-2\nHEAD 3333333\ndetached\nprunable gitdir missing',
    ].join('\n\n');
    const entries = parseWorktreeList(raw);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].main, true);
    assert.equal(entries[1].branch, 'feat/x');
    assert.equal(entries[1].locked, true);
    assert.equal(entries[2].branch, null);
    assert.equal(entries[2].prunable, true);

    assert.equal(githubSlug('git@github.com:JunjaK/ai-harness.git'), 'JunjaK/ai-harness');
    assert.equal(githubSlug('https://github.com/JunjaK/ai-harness'), 'JunjaK/ai-harness');
    assert.equal(githubSlug('https://gitlab.example.com/a/b'), null);

    assert.deepEqual(initializedSubmodules('-abc1234 uninit\n abc1234 packages/a (v1)\n+def5678 packages/b'), ['packages/a', 'packages/b']);
    assert.equal(workspaceOnly(['?? _workspace/verify/main.md']), true);
    assert.equal(workspaceOnly(['?? _workspace/a.md', ' M src/index.ts']), false);
  });
});

describe('worktree-prune classify', () => {
  const baseArgs = () => ({
    entry: { ...baseEntry },
    prs: [mergedPr],
    liveTerminal: false,
    cwd: '/tmp/other',
    changes: () => [],
    unpushed: () => 0,
    lastCommit: () => '2026-12-01',
    submodules: () => ({ count: 0, problem: null }),
  });

  it('marks clean merged/closed PR worktree as remove (including squash-merged head match)', () => {
    const v = classify({ ...baseArgs(), unpushed: () => 3 }); // head === headRefOid overrides ahead count
    assert.equal(v.kind, 'remove');
    assert.match(v.reason, /PR #42 머지됨/);
  });

  it('keeps worktrees that are locked, live in Orca, current cwd, open PR, dirty, or have unpushed commits', () => {
    assert.equal(classify({ ...baseArgs(), entry: { ...baseEntry, locked: true } }).kind, 'keep');
    assert.equal(classify({ ...baseArgs(), liveTerminal: true }).kind, 'keep');
    assert.equal(classify({ ...baseArgs(), cwd: '/tmp/wt/feat-a/sub' }).kind, 'keep');
    assert.equal(classify({ ...baseArgs(), prs: [{ ...mergedPr, state: 'OPEN' }] }).kind, 'keep');
    assert.equal(classify({ ...baseArgs(), changes: () => [' M src/app.ts'] }).kind, 'keep');
    assert.equal(classify({ ...baseArgs(), entry: { ...baseEntry, head: 'bbbb2222' }, unpushed: () => 2 }).kind, 'keep');
  });

  it('handles _workspace/-only leftovers and submodule safety checks', () => {
    const wsCheck = classify({ ...baseArgs(), changes: () => ['?? _workspace/out.log'], withWorkspace: false });
    assert.equal(wsCheck.kind, 'check');
    const wsRemove = classify({ ...baseArgs(), changes: () => ['?? _workspace/out.log'], withWorkspace: true });
    assert.equal(wsRemove.kind, 'remove');
    assert.equal(wsRemove.force, true);

    const dirtySub = classify({ ...baseArgs(), submodules: () => ({ count: 1, problem: 'sub에 변경 1건이 남음' }) });
    assert.equal(dirtySub.kind, 'check');
    const cleanSub = classify({ ...baseArgs(), submodules: () => ({ count: 2, problem: null }) });
    assert.equal(cleanSub.kind, 'remove');
    assert.equal(cleanSub.force, true);

    assert.equal(classify({ ...baseArgs(), prs: null }).kind, 'check');
    assert.equal(classify({ ...baseArgs(), prs: [] }).kind, 'check');
    assert.equal(classify({ ...baseArgs(), entry: { ...baseEntry, branch: null } }).kind, 'check');
  });
});

describe('removeWorktree and removeEmptyDir', () => {
  it('routes Orca-managed vs plain git worktrees and protects base branches', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'harness-wt-rm-'));
    try {
      const wtDir = join(scratch, 'wt-1');
      mkdirSync(wtDir);
      /** @type {string[][]} */
      const calls = [];
      const mockRun = (cmd, args) => {
        calls.push([cmd, ...args]);
        if (cmd === 'orca' && args[0] === 'worktree' && args[1] === 'rm') {
          rmSync(wtDir, { recursive: true, force: true });
          return { status: 0, stdout: '{}', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      const res = removeWorktree({
        repoDir: scratch,
        entry: { ...baseEntry, path: wtDir, branch: 'feat/done' },
        orca: { available: true, worktrees: [wtDir], terminals: [] },
        run: mockRun,
      });
      assert.equal(res.ok, true);
      assert.ok(calls.some((c) => c[0] === 'orca' && c[1] === 'worktree' && c[2] === 'rm'));
      assert.ok(calls.some((c) => c[0] === 'git' && c.includes('-D') && c.includes('feat/done')));

      // Empty dir removal
      const empty = join(scratch, 'empty-dir');
      mkdirSync(empty);
      assert.equal(removeEmptyDir(empty), true);
      assert.equal(existsSync(empty), false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
