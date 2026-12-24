// Safe worktree pruning: checks PR status, clean tree, unpushed commits, Orca terminals, and submodules.
// Dry-run by default; `--apply` re-verifies candidates before removing.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

/** @typedef {{ status: number | null, stdout: string, stderr: string }} RunResult */
/** @typedef {(command: string, args: string[], cwd?: string) => RunResult} Runner */

/** @type {Runner} */
export function defaultRun(command, args, cwd) {
  const r = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** @param {string} p */
const real = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

/** @param {string} parent @param {string} child */
const inside = (parent, child) => {
  const rel = relative(real(parent), real(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/**
 * @typedef {{ path: string, head: string, branch: string | null, locked: boolean, prunable: boolean, main: boolean }} WorktreeEntry
 * @typedef {{ number: number, state: string, headRefName: string, headRefOid: string, baseRefName: string }} PullRequest
 * @typedef {{ kind: 'remove' | 'check' | 'keep', reason: string, pr?: PullRequest, force?: boolean }} Verdict
 * @typedef {{ count: number, problem: string | null }} SubmoduleState
 * @typedef {{ available: boolean, worktrees: string[], terminals: string[] }} OrcaState
 */

/**
 * Parse `git worktree list --porcelain`. First non-bare entry is the primary checkout.
 * @param {string} text
 * @returns {WorktreeEntry[]}
 */
export function parseWorktreeList(text) {
  /** @type {WorktreeEntry[]} */
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    const path = lines.find((l) => l.startsWith('worktree '))?.slice('worktree '.length);
    if (!path || lines.includes('bare')) continue;
    const branch = lines.find((l) => l.startsWith('branch '))?.slice('branch '.length).replace(/^refs\/heads\//, '') ?? null;
    out.push({
      path,
      head: lines.find((l) => l.startsWith('HEAD '))?.slice('HEAD '.length) ?? '',
      branch,
      locked: lines.some((l) => l === 'locked' || l.startsWith('locked ')),
      prunable: lines.some((l) => l === 'prunable' || l.startsWith('prunable ')),
      main: out.length === 0,
    });
  }
  return out;
}

/**
 * Extract `owner/name` slug from a GitHub remote URL, or null.
 * @param {string} url
 */
export function githubSlug(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * Parse `git submodule status --recursive` and return initialized submodule paths.
 * @param {string} text
 * @returns {string[]}
 */
export function initializedSubmodules(text) {
  return text
    .split(/\r?\n/)
    .map((l) => /^([ +U-])[0-9a-f]{7,64} (.+?)(?: \(.*\))?$/.exec(l))
    .filter((m) => m !== null && m[1] !== '-')
    .map((m) => /** @type {RegExpExecArray} */ (m)[2]);
}

const STATE = /** @type {Record<string, string>} */ ({ MERGED: '머지됨', CLOSED: '닫힘' });

/**
 * True when every untracked change is inside `_workspace/`.
 * @param {string[]} lines
 */
export function workspaceOnly(lines) {
  return lines.length > 0 && lines.every((l) => /^\?\? "?_workspace\//.test(l));
}

/**
 * Classify one linked worktree as `remove`, `check`, or `keep`.
 * @param {{
 *   entry: WorktreeEntry,
 *   prs: PullRequest[] | null,
 *   liveTerminal: boolean,
 *   cwd: string,
 *   changes: () => string[] | null,
 *   unpushed: () => number,
 *   lastCommit: () => string,
 *   withWorkspace?: boolean,
 *   submodules?: () => SubmoduleState,
 * }} input
 * @returns {Verdict}
 */
export function classify({
  entry,
  prs,
  liveTerminal,
  cwd,
  changes,
  unpushed,
  lastCommit,
  withWorkspace = false,
  submodules = () => ({ count: 0, problem: null }),
}) {
  if (entry.locked) return { kind: 'keep', reason: '잠김(git worktree lock)' };
  if (liveTerminal) return { kind: 'keep', reason: '열린 Orca 터미널이 있음' };
  if (inside(entry.path, cwd)) return { kind: 'keep', reason: '지금 이 폴더에서 실행 중' };

  const note = () => {
    const lines = changes();
    const what =
      lines === null
        ? '변경 확인 못 함'
        : lines.length === 0
          ? '변경 없음'
          : workspaceOnly(lines)
            ? '부산물(_workspace/)만 남음'
            : `변경 ${lines.length}건`;
    return `${what} · 마지막 커밋 ${lastCommit()}`;
  };

  if (!entry.branch) return { kind: 'check', reason: `브랜치 없음(detached HEAD ${entry.head.slice(0, 7)}) · ${note()}` };
  if (prs === null) return { kind: 'check', reason: `PR을 확인하지 못함(gh) · ${note()}` };
  const open = prs.find((p) => p.state === 'OPEN');
  if (open) return { kind: 'keep', reason: `PR #${open.number} 열림`, pr: open };
  const pr = [...prs].sort((a, b) => b.number - a.number)[0];
  if (!pr) return { kind: 'check', reason: `PR 없음 · ${note()}` };
  const state = STATE[pr.state] ?? pr.state;
  const lines = changes();
  if (lines === null) return { kind: 'keep', reason: `PR #${pr.number} ${state}, 변경을 확인하지 못함`, pr };
  const leftovers = workspaceOnly(lines);
  if (lines.length > 0 && !(leftovers && withWorkspace)) {
    if (leftovers) return { kind: 'check', reason: `PR #${pr.number} ${state}, 부산물(_workspace/)만 남음 — 남길 것을 옮긴 뒤 --with-workspace`, pr };
    return { kind: 'keep', reason: `PR #${pr.number} ${state}인데 변경 ${lines.length}건이 남음`, pr };
  }
  const ahead = entry.head === pr.headRefOid ? 0 : unpushed();
  if (ahead > 0) {
    return {
      kind: 'keep',
      reason: `PR #${pr.number} ${state}인데 원격에 없는 커밋 ${Number.isFinite(ahead) ? `${ahead}개` : '확인 못 함'}`,
      pr,
    };
  }
  const subs = submodules();
  if (subs.problem) return { kind: 'check', reason: `PR #${pr.number} ${state}인데 서브모듈 ${subs.problem}`, pr };
  const extra = `${lines.length > 0 ? ' · 부산물(_workspace/)도 지움' : ''}${subs.count > 0 ? ` · 서브모듈 ${subs.count}개 포함` : ''}`;
  return {
    kind: 'remove',
    reason: `PR #${pr.number} ${pr.state === 'MERGED' ? `머지됨(${pr.baseRefName})` : '닫힘(머지 안 됨)'}${extra}`,
    pr,
    ...(lines.length > 0 || subs.count > 0 ? { force: true } : {}),
  };
}

/**
 * Inspect initialized submodules inside a worktree for dirty files or unpushed commits.
 * @param {string} dir
 * @param {(dir: string, args: string[]) => RunResult} git
 * @returns {SubmoduleState}
 */
function submoduleState(dir, git) {
  const listed = git(dir, ['submodule', 'status', '--recursive']);
  if (listed.status !== 0) return { count: 0, problem: '상태를 확인하지 못함' };
  const paths = initializedSubmodules(listed.stdout);
  for (const path of paths) {
    const sub = join(dir, path);
    const status = git(sub, ['status', '--porcelain']);
    if (status.status !== 0) return { count: paths.length, problem: `${path}의 변경을 확인하지 못함` };
    const changed = status.stdout.split(/\r?\n/).filter(Boolean).length;
    if (changed > 0) return { count: paths.length, problem: `${path}에 변경 ${changed}건이 남음` };
    const ahead = git(sub, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
    if (ahead.status !== 0) return { count: paths.length, problem: `${path}의 원격에 없는 커밋을 확인하지 못함` };
    const n = Number(ahead.stdout.trim()) || 0;
    if (n > 0) return { count: paths.length, problem: `${path}에 원격에 없는 커밋 ${n}개` };
  }
  return { count: paths.length, problem: null };
}

/**
 * Fetch PR status map by head branch name using `gh pr list`. Returns null when `gh` fails.
 * @param {Runner} run
 * @param {string} slug
 * @param {string[]} branches
 * @returns {Map<string, PullRequest[]> | null}
 */
function pullRequests(run, slug, branches) {
  const fields = 'number,state,headRefName,headRefOid,baseRefName';
  const all = run('gh', ['pr', 'list', '-R', slug, '--state', 'all', '--limit', '1000', '--json', fields]);
  if (all.status !== 0) return null;
  /** @type {Map<string, PullRequest[]>} */
  const map = new Map();
  const add = (/** @type {PullRequest[]} */ list) => {
    for (const pr of list) map.set(pr.headRefName, [...(map.get(pr.headRefName) ?? []), pr]);
  };
  try {
    add(JSON.parse(all.stdout));
  } catch {
    return null;
  }
  for (const branch of branches.filter((b) => !map.has(b))) {
    const one = run('gh', ['pr', 'list', '-R', slug, '--head', branch, '--state', 'all', '--json', fields]);
    if (one.status !== 0) return null;
    try {
      add(JSON.parse(one.stdout));
    } catch {
      return null;
    }
  }
  return map;
}

/**
 * Survey all linked worktrees for a single repository (works on any GitHub repository).
 * @param {{ repoDir: string, run: Runner, orca: OrcaState, cwd: string, withWorkspace?: boolean }} input
 */
export function surveyRepo({ repoDir, run, orca, cwd, withWorkspace = false }) {
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => run('git', ['-C', dir, ...args]);
  const listed = git(repoDir, ['worktree', 'list', '--porcelain']);
  if (listed.status !== 0) return { repoDir, slug: null, skipped: 'git worktree list 실패', items: [] };
  const entries = parseWorktreeList(listed.stdout);
  const main = entries.find((e) => e.main);
  const origin = git(main?.path ?? repoDir, ['remote', 'get-url', 'origin']).stdout.trim();
  const slug = origin ? githubSlug(origin) : null;
  const others = entries.filter((e) => !e.main);
  const prs = slug ? pullRequests(run, slug, others.map((e) => e.branch).filter((b) => typeof b === 'string')) : null;
  const items = others.map((entry) => {
    if (entry.prunable || !existsSync(entry.path)) {
      return { entry, verdict: /** @type {Verdict} */ ({ kind: 'remove', reason: '폴더가 없음(등록만 남음)' }) };
    }
    /** @type {string[] | null | undefined} */
    let status;
    const verdict = classify({
      entry,
      prs: prs === null ? null : (prs.get(entry.branch ?? '') ?? []),
      liveTerminal: orca.terminals.some((t) => real(t) === real(entry.path)),
      cwd,
      withWorkspace,
      changes: () => {
        if (status === undefined) {
          const r = git(entry.path, ['status', '--porcelain']);
          status = r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
        }
        return status;
      },
      unpushed: () => {
        const r = git(entry.path, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
        return r.status === 0 ? Number(r.stdout.trim()) || 0 : Number.POSITIVE_INFINITY;
      },
      lastCommit: () => git(entry.path, ['log', '-1', '--format=%cs']).stdout.trim() || '알 수 없음',
      submodules: () => submoduleState(entry.path, git),
    });
    return { entry, verdict };
  });
  return { repoDir: main?.path ?? repoDir, slug, skipped: null, items };
}

/**
 * Query Orca for managed worktrees and connected terminals. Returns `available: false` if Orca is absent.
 * @param {Runner} run
 * @returns {OrcaState}
 */
export function readOrca(run) {
  const wt = run('orca', ['worktree', 'list', '--json']);
  const term = run('orca', ['terminal', 'list', '--json']);
  try {
    if (wt.status !== 0 || term.status !== 0) return { available: false, worktrees: [], terminals: [] };
    const w = JSON.parse(wt.stdout).result;
    const t = JSON.parse(term.stdout).result;
    const worktrees = (Array.isArray(w) ? w : (w?.worktrees ?? []))
      .map((/** @type {{ path?: unknown }} */ x) => x.path)
      .filter((p) => typeof p === 'string');
    const terminals = (t?.terminals ?? [])
      .filter((/** @type {{ connected?: unknown }} */ x) => x.connected !== false)
      .map((/** @type {{ worktreePath?: unknown }} */ x) => x.worktreePath)
      .filter((p) => typeof p === 'string');
    return { available: true, worktrees, terminals };
  } catch {
    return { available: false, worktrees: [], terminals: [] };
  }
}

/**
 * Return the repo root and any checked-out submodule directories.
 * @param {string} root
 * @param {Runner} run
 */
export function repoDirs(root, run) {
  const r = run('git', ['-C', root, 'config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']);
  const subs = r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.split(/\s+/)[1]).filter(Boolean) : [];
  return [root, ...subs.map((s) => join(root, s)).filter((d) => existsSync(join(d, '.git')))];
}

/**
 * Discover git repositories and empty folders up to 3 levels under `base`.
 * @param {string} base
 * @param {Runner} run
 */
export function discover(base, run) {
  /** @type {Map<string, string>} */
  const repos = new Map();
  /** @type {string[]} */
  const empty = [];
  const walk = (/** @type {string} */ dir, /** @type {number} */ depth) => {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const p = join(dir, name);
      try {
        if (!statSync(p).isDirectory()) continue;
      } catch {
        continue;
      }
      if (existsSync(join(p, '.git'))) {
        const common = run('git', ['-C', p, 'rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.trim();
        if (common && !repos.has(real(common))) repos.set(real(common), p);
        continue;
      }
      const kids = readdirSync(p);
      if (kids.length === 0) empty.push(p);
      else if (depth < 2) walk(p, depth + 1);
    }
  };
  walk(base, 0);
  return { repos: [...repos.values()], empty };
}

const KEEP_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'stage', 'staging', 'demo', 'prd', 'prod', 'production']);

/**
 * Drop the local branch after its worktree has been removed (never drops base branches).
 * @param {string} repoDir
 * @param {string | null} branch
 * @param {Runner} run
 */
function dropBranch(repoDir, branch, run) {
  if (!branch || KEEP_BRANCHES.has(branch)) return '';
  if (run('git', ['-C', repoDir, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status !== 0) return ' · 브랜치도 지워짐';
  return run('git', ['-C', repoDir, 'branch', '-D', branch]).status === 0
    ? ` · 브랜치 ${branch} 지움`
    : ` · 브랜치 ${branch}는 남김(git branch -D 실패)`;
}

/**
 * Remove a confirmed worktree candidate via `orca worktree rm` (when Orca-managed) or `git worktree remove`.
 * @param {{ repoDir: string, entry: WorktreeEntry, orca: OrcaState, run: Runner, force?: boolean }} input
 * @returns {{ ok: boolean, detail: string }}
 */
export function removeWorktree({ repoDir, entry, orca, run, force = false }) {
  if (entry.prunable || !existsSync(entry.path)) {
    const r = run('git', ['-C', repoDir, 'worktree', 'prune']);
    return { ok: r.status === 0, detail: r.status === 0 ? '등록 정리(git worktree prune)' : r.stderr.trim() };
  }
  const viaOrca = orca.available && orca.worktrees.some((p) => real(p) === real(entry.path));
  const r = viaOrca
    ? run('orca', ['worktree', 'rm', '--worktree', `path:${entry.path}`, ...(force ? ['--force'] : []), '--json'])
    : run('git', ['-C', repoDir, 'worktree', 'remove', ...(force ? ['--force'] : []), entry.path]);
  const how = viaOrca ? 'orca worktree rm' : 'git worktree remove';
  if (r.status !== 0) return { ok: false, detail: `${how} 실패: ${(r.stderr || r.stdout).trim().split(/\r?\n/)[0] ?? ''}` };
  if (existsSync(entry.path)) return { ok: false, detail: `${how}는 성공했지만 폴더가 남음` };
  return { ok: true, detail: `${how}${dropBranch(repoDir, entry.branch, run)}` };
}

/** Remove an empty directory only (fails safely if non-empty). @param {string} dir */
export function removeEmptyDir(dir) {
  try {
    rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}
