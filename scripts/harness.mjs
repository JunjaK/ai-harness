#!/usr/bin/env node
// Unified CLI routing check, verify, deps:latest, worktree:prune, comments:check, memory:lint, local, qa-profile, agy:*.
// Usage: node scripts/harness.mjs <command> [args...]

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAgyBundle, DEFAULT_AGY_INSTALL_DIR } from './lib/build-agy.mjs';
import { checkChangedComments, checkComments } from './lib/check-comments.mjs';
import { DEFAULT_CACHE_DIR, formatReport, lookup, packageRootOf } from './lib/deps-latest.mjs';
import { missingLocal, parseLocal, readLocal, writeLocal } from './lib/local-settings.mjs';
import { DEFAULT_THRESHOLD, formatLintReport, lintMemory } from './lib/memory-lint.mjs';
import { defaultRun, discover, readOrca, removeEmptyDir, removeWorktree, repoDirs, surveyRepo } from './lib/worktree-prune.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

export const COMMANDS = [
  'check',
  'verify',
  'verify:plant',
  'deps:latest',
  'worktree:prune',
  'comments:check',
  'memory:lint',
  'local',
  'qa-profile',
  'agy:build',
  'agy:install',
];

function printHelp() {
  console.log(`ai-harness CLI

Usage: node scripts/harness.mjs <command> [args...]

Commands:
  check            Run manifest, skill (24KB), reference, and agy bundle self-checks
  verify           Run project-profile verify.json gates (+ diff comment check on --changed)
  verify:plant     Plant a violation, run a test, and restore the original file
  deps:latest      Query npm registry for compatible versions past cool-down (3d / 7d major)
  worktree:prune   List (or --apply remove) merged/closed clean worktrees safely
  comments:check   Check comment hygiene on diff lines (--base <ref>, or --all)
  memory:lint      Flag recurring feedback memories (>=N, default 3) lacking a mechanical guard
  local            Read or update per-PC .claude/project-profile/local.json (auto git-excluded)
  qa-profile       Manage dedicated ego-browser QA profiles & holds
  agy:build        Build Antigravity plugin bundle into --out <dir> (default: _workspace/agy-bundle)
  agy:install      Atomically build & install Antigravity plugin bundle into ~/.gemini/config/plugins/
`);
}

/**
 * Forward execution to a standalone script under this repository.
 * @param {string} scriptPath
 * @param {string[]} args
 * @returns {number}
 */
function forwardScript(scriptPath, args) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], { stdio: 'inherit' });
  if (res.error) {
    console.error(`✘ failed to run ${scriptPath}: ${res.error.message}`);
    return 1;
  }
  return res.status ?? 1;
}

/**
 * Run `deps:latest [repo-dir] <pkg...> [--json]`.
 * @param {string[]} args
 * @returns {Promise<number>}
 */
async function runDepsLatest(args) {
  const asJson = args.includes('--json');
  const positional = args.filter((a) => !a.startsWith('--'));
  if (positional.length === 0) {
    console.error('Usage: harness deps:latest [repo-dir] <package...> [--json]');
    return 2;
  }
  let root = packageRootOf(process.cwd()) ?? undefined;
  let names = positional;
  if (positional.length >= 2 && existsSync(positional[0]) && existsSync(join(positional[0], 'package.json'))) {
    root = resolve(positional[0]);
    names = positional.slice(1);
  }
  const results = await Promise.all(names.map((name) => lookup(name, { root, cacheDir: DEFAULT_CACHE_DIR })));
  if (asJson) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      for (const line of formatReport(r)) console.log(line);
    }
  }
  return results.some((r) => 'error' in r) ? 1 : 0;
}

/**
 * Run `worktree:prune [repo-dir] [--all] [--worktrees-dir <dir>] [--with-workspace] [--apply] [--json]`.
 * @param {string[]} args
 * @returns {number}
 */
function runWorktreePrune(args) {
  const apply = args.includes('--apply');
  const all = args.includes('--all');
  const withWorkspace = args.includes('--with-workspace');
  const asJson = args.includes('--json');
  const wtFlagIdx = args.indexOf('--worktrees-dir');
  const worktreesDir = wtFlagIdx !== -1 && args[wtFlagIdx + 1]
    ? resolve(args[wtFlagIdx + 1])
    : join(homedir(), 'orca', 'workspaces');

  const skipIdx = new Set(wtFlagIdx !== -1 ? [wtFlagIdx, wtFlagIdx + 1] : []);
  const positional = args.filter((a, i) => !skipIdx.has(i) && !a.startsWith('--'));
  const targetDir = resolve(positional[0] ?? process.cwd());

  const run = defaultRun;
  const orca = readOrca(run);

  /** @type {string[]} */
  let dirs = [];
  /** @type {string[]} */
  let emptyDirs = [];

  if (all) {
    const found = discover(worktreesDir, run);
    dirs = found.repos;
    emptyDirs = found.empty;
  } else {
    const top = run('git', ['-C', targetDir, 'rev-parse', '--show-toplevel']);
    const root = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : targetDir;
    dirs = repoDirs(root, run);
  }

  const surveys = dirs.map((repoDir) => surveyRepo({ repoDir, run, orca, cwd: process.cwd(), withWorkspace }));

  if (!apply) {
    if (asJson) {
      console.log(JSON.stringify({ orcaAvailable: orca.available, surveys, emptyDirs }, null, 2));
      return 0;
    }
    if (!orca.available) {
      console.log('⚠ Orca 상태를 읽지 못했습니다 — 다른 세션에서 열려 있는 터미널이 있는지 직접 확인하세요.');
    }
    let removeCount = 0;
    let checkCount = 0;
    let keepCount = 0;
    for (const s of surveys) {
      if (s.skipped) {
        console.log(`- ${s.repoDir}: 건너뜀 (${s.skipped})`);
        continue;
      }
      if (s.items.length === 0) continue;
      console.log(`\n[${s.slug ?? s.repoDir}]`);
      for (const { entry, verdict } of s.items) {
        const tag = verdict.kind === 'remove' ? '지울 후보' : verdict.kind === 'check' ? '확인 필요' : '보존';
        if (verdict.kind === 'remove') removeCount += 1;
        else if (verdict.kind === 'check') checkCount += 1;
        else keepCount += 1;
        console.log(`  [${tag}] ${entry.path} (${entry.branch ?? 'detached'}) — ${verdict.reason}`);
      }
    }
    if (emptyDirs.length > 0) {
      console.log('\n[빈 폴더]');
      for (const d of emptyDirs) console.log(`  [빈 폴더] ${d}`);
    }
    console.log(`\n요약(미리보기): 지울 후보 ${removeCount} · 확인 필요 ${checkCount} · 보존 ${keepCount} · 빈 폴더 ${emptyDirs.length}`);
    return 0;
  }

  // Re-evaluate right before deletion so state races cannot remove a newly dirty worktree
  let removed = 0;
  let failed = 0;
  let emptyRemoved = 0;
  /** @type {{ path: string, ok: boolean, detail: string }[]} */
  const actions = [];

  for (const repoDir of dirs) {
    const fresh = surveyRepo({ repoDir, run, orca, cwd: process.cwd(), withWorkspace });
    for (const { entry, verdict } of fresh.items) {
      if (verdict.kind !== 'remove') continue;
      const res = removeWorktree({ repoDir: fresh.repoDir, entry, orca, run, force: verdict.force });
      actions.push({ path: entry.path, ok: res.ok, detail: res.detail });
      if (res.ok) removed += 1;
      else failed += 1;
    }
  }
  for (const dir of emptyDirs) {
    if (removeEmptyDir(dir)) emptyRemoved += 1;
  }

  if (asJson) {
    console.log(JSON.stringify({ removed, failed, emptyRemoved, actions }, null, 2));
  } else {
    for (const a of actions) {
      console.log(`${a.ok ? '✓' : '✘'} ${a.path} — ${a.detail}`);
    }
    console.log(`요약(실행): 지움 ${removed} · 실패 ${failed} · 빈 폴더 지움 ${emptyRemoved}`);
  }
  return failed > 0 ? 1 : 0;
}

/**
 * Run `comments:check [--base <ref>] [--all] [--root <dir>] [--exclude <prefix,...>] [--json]`.
 * @param {string[]} args
 * @returns {number}
 */
function runCommentsCheck(args) {
  const val = (/** @type {string} */ flag) => {
    const i = args.indexOf(flag);
    return i !== -1 ? args[i + 1] : args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
  };
  const root = resolve(val('--root') ?? process.cwd());
  const all = args.includes('--all');
  const asJson = args.includes('--json');
  const base = val('--base') ?? 'main';
  const exclude = (val('--exclude') ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  const result = all
    ? { ...checkComments(root, { exclude }), skipped: /** @type {string[]} */ ([]) }
    : checkChangedComments(root, { base, exclude });

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) console.error(`✘ ${err}`);
    for (const skip of result.skipped) console.error(`⚠ ${skip}`);
    console.log(`comments: ${result.checked} file(s) checked, ${result.errors.length} error(s)${result.skipped.length > 0 ? `, ${result.skipped.length} skipped` : ''}`);
  }
  if (result.errors.length > 0) return 1;
  if (result.skipped.length > 0 && result.checked === 0) return 3;
  return 0;
}

/**
 * Run `memory:lint [memory-dir] [--dir <dir>] [--root <project-dir>] [--guardrails <path>] [--threshold <N>] [--warn-only] [--json]`.
 * Exit codes: 0 clean (or --warn-only), 1 unguarded promotion candidates found, 2 invalid usage/config.
 * @param {string[]} args
 * @returns {number}
 */
function runMemoryLint(args) {
  const asJson = args.includes('--json');
  const warnOnly = args.includes('--warn-only');
  /** @type {string[]} */
  const positional = [];
  /** @type {string | undefined} */
  let memoryDir;
  /** @type {string | undefined} */
  let projectRoot;
  /** @type {string | undefined} */
  let guardrailsPath;
  let threshold = DEFAULT_THRESHOLD;

  const takeValue = (/** @type {number} */ i, /** @type {string} */ flag) => {
    const arg = args[i];
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), next: i };
    const nextVal = args[i + 1];
    if (nextVal === undefined || nextVal.startsWith('--')) {
      console.error(`✘ ${flag} requires a value`);
      return null;
    }
    return { value: nextVal, next: i + 1 };
  };

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json' || a === '--warn-only') continue;
    if (a === '--help' || a === '-h') {
      console.log('Usage: harness memory:lint [memory-dir] [--dir <dir>] [--root <project-dir>] [--guardrails <path>] [--threshold <N>] [--warn-only] [--json]');
      return 0;
    }
    if (a === '--dir' || a.startsWith('--dir=') || a === '--memory-dir' || a.startsWith('--memory-dir=')) {
      const flag = a.startsWith('--memory-dir') ? '--memory-dir' : '--dir';
      const got = takeValue(i, flag);
      if (!got) return 2;
      memoryDir = got.value;
      i = got.next;
      continue;
    }
    if (a === '--root' || a.startsWith('--root=') || a === '--project' || a.startsWith('--project=')) {
      const flag = a.startsWith('--project') ? '--project' : '--root';
      const got = takeValue(i, flag);
      if (!got) return 2;
      projectRoot = got.value;
      i = got.next;
      continue;
    }
    if (a === '--guardrails' || a.startsWith('--guardrails=')) {
      const got = takeValue(i, '--guardrails');
      if (!got) return 2;
      guardrailsPath = got.value;
      i = got.next;
      continue;
    }
    if (a === '--threshold' || a.startsWith('--threshold=') || a === '-n' || a.startsWith('-n=')) {
      const flag = a.startsWith('-n') ? '-n' : '--threshold';
      const got = takeValue(i, flag);
      if (!got) return 2;
      if (!/^\d+$/.test(got.value) || Number(got.value) < 1) {
        console.error(`✘ ${flag} must be a positive integer (got ${JSON.stringify(got.value)})`);
        return 2;
      }
      threshold = Number(got.value);
      i = got.next;
      continue;
    }
    if (a.startsWith('-')) {
      console.error(`✘ Unknown option for memory:lint: ${a}`);
      return 2;
    }
    positional.push(a);
  }

  if (positional.length > 1) {
    console.error(`✘ Unexpected extra positional arguments: ${positional.slice(1).join(', ')}`);
    return 2;
  }
  if (!memoryDir && positional.length === 1) {
    memoryDir = positional[0];
  }

  const res = lintMemory({
    memoryDir,
    projectRoot: projectRoot ?? process.cwd(),
    guardrailsPath,
    threshold,
  });

  if (!res.ok) {
    console.error(`✘ ${res.error}`);
    return 2;
  }

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    for (const line of formatLintReport(res)) console.log(line);
  }

  if (res.candidates.length > 0 && !warnOnly) return 1;
  return 0;
}

/**
 * Run `agy:build` (writes to --out or _workspace/agy-bundle, never ~/.gemini) or `agy:install`.
 * @param {'build' | 'install'} mode
 * @param {string[]} args
 * @returns {number}
 */
function runAgy(mode, args) {
  const val = (/** @type {string} */ flag) => {
    const i = args.indexOf(flag);
    return i !== -1 ? args[i + 1] : args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
  };
  const outArg = val('--out');
  const installPath = val('--install-path');
  const sourceArg = val('--source');
  const outDir = mode === 'install'
    ? (outArg ? resolve(outArg) : DEFAULT_AGY_INSTALL_DIR)
    : resolve(outArg ?? join(REPO_ROOT, '_workspace', 'agy-bundle'));

  try {
    const res = buildAgyBundle({
      sourceRoot: sourceArg ? resolve(sourceArg) : REPO_ROOT,
      outDir,
      installPath,
    });
    console.log(`${mode === 'install' ? 'Installed' : 'Built'} agy bundle: ${res.outDir} (${res.name} v${res.version}, ${res.skills} skills, ${res.agents} agents)`);
    return 0;
  } catch (error) {
    console.error(`✘ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/**
 * Run `local [repo-dir] [--qa-profiles <list|none>] [--app-port N] [--db-port N] [--port k=N] [--clear-port k] [--json]`.
 * @param {string[]} args
 * @returns {number}
 */
function runLocal(args) {
  const asJson = args.includes('--json');
  /** @type {string[]} */
  const positional = [];
  /** @type {string | undefined} */
  let qaProfilesRaw;
  /** @type {Record<string, number>} */
  const setPorts = {};
  /** @type {string[]} */
  const clearPorts = [];

  const takeValue = (/** @type {number} */ i, /** @type {string} */ flag) => {
    const arg = args[i];
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), next: i };
    const nextVal = args[i + 1];
    if (nextVal === undefined || nextVal.startsWith('--')) {
      console.error(`✘ ${flag} requires a value`);
      return null;
    }
    return { value: nextVal, next: i + 1 };
  };

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') continue;
    if (a === '--help' || a === '-h') {
      console.log('Usage: harness local [repo-dir] [--qa-profiles <harness-qa1,...|none>] [--app-port <N>] [--db-port <N>] [--port <name>=<N>] [--clear-port <name>] [--json]');
      return 0;
    }
    if (a === '--qa-profiles' || a.startsWith('--qa-profiles=')) {
      const got = takeValue(i, '--qa-profiles');
      if (!got) return 2;
      qaProfilesRaw = got.value;
      i = got.next;
      continue;
    }
    if (a === '--app-port' || a.startsWith('--app-port=') || a === '--db-port' || a.startsWith('--db-port=')) {
      const key = a.startsWith('--app-port') ? 'app' : 'db';
      const got = takeValue(i, `--${key}-port`);
      if (!got) return 2;
      setPorts[key] = Number(got.value);
      i = got.next;
      continue;
    }
    if (a === '--port' || a.startsWith('--port=')) {
      const got = takeValue(i, '--port');
      if (!got) return 2;
      const eq = got.value.indexOf('=');
      if (eq <= 0) {
        console.error('✘ --port expects <name>=<port> (e.g. --port api=4000)');
        return 2;
      }
      setPorts[got.value.slice(0, eq)] = Number(got.value.slice(eq + 1));
      i = got.next;
      continue;
    }
    if (a === '--clear-port' || a.startsWith('--clear-port=')) {
      const got = takeValue(i, '--clear-port');
      if (!got) return 2;
      clearPorts.push(got.value);
      i = got.next;
      continue;
    }
    if (a.startsWith('-')) {
      console.error(`✘ Unknown option for local: ${a}`);
      return 2;
    }
    positional.push(a);
  }

  const targetDir = resolve(positional[0] ?? process.cwd());
  const current = readLocal(targetDir);
  if (!current.ok) {
    console.error(`✘ ${current.error}`);
    return 1;
  }

  const mutating = qaProfilesRaw !== undefined || Object.keys(setPorts).length > 0 || clearPorts.length > 0;
  if (!mutating) {
    const missing = missingLocal(current.value);
    if (asJson) {
      console.log(JSON.stringify({ path: current.path, exists: current.exists, value: current.value, missing }, null, 2));
    } else {
      console.log(`local settings: ${current.path}${current.exists ? '' : ' (not created yet)'}`);
      console.log(`  ego.qaProfiles: ${current.value.ego.qaProfiles === undefined ? '(unset)' : current.value.ego.qaProfiles.length === 0 ? '[] (none)' : current.value.ego.qaProfiles.join(', ')}`);
      const portEntries = Object.entries(current.value.ports);
      console.log(`  ports: ${portEntries.length === 0 ? '(unset)' : portEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`);
      for (const note of missing) console.log(`  - ${note}`);
    }
    return 0;
  }

  const next = {
    ego: { ...(current.value.ego.qaProfiles === undefined ? {} : { qaProfiles: [...current.value.ego.qaProfiles] }) },
    ports: { ...current.value.ports },
  };
  if (qaProfilesRaw !== undefined) {
    next.ego.qaProfiles = qaProfilesRaw.trim().toLowerCase() === 'none'
      ? []
      : qaProfilesRaw.split(',').map((s) => s.trim()).filter(Boolean);
  }
  for (const key of clearPorts) delete next.ports[key];
  for (const [key, port] of Object.entries(setPorts)) next.ports[key] = port;

  const validated = parseLocal(next);
  if (!validated.ok) {
    console.error(`✘ Invalid local settings: ${validated.error}`);
    return 2;
  }
  const saved = writeLocal(targetDir, validated.value);
  if (asJson) {
    console.log(JSON.stringify({ path: saved.path, excluded: saved.excluded, value: validated.value }, null, 2));
  } else {
    console.log(`✓ Saved ${saved.path}${saved.excluded ? ' (added to .git/info/exclude)' : ''}`);
  }
  return 0;
}

/**
 * Route a harness CLI invocation.
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function runHarnessCli(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return 0;
  }
  switch (cmd) {
    case 'check':
      return forwardScript(join(HERE, 'check.mjs'), rest);
    case 'verify':
      return forwardScript(join(REPO_ROOT, 'skills', 'verify', 'scripts', 'verify.mjs'), rest);
    case 'verify:plant':
      return forwardScript(join(REPO_ROOT, 'skills', 'verify', 'scripts', 'plant.mjs'), rest);
    case 'qa-profile':
      return forwardScript(join(REPO_ROOT, 'skills', 'browser-e2e', 'scripts', 'qa-profile.mjs'), rest);
    case 'deps:latest':
      return runDepsLatest(rest);
    case 'worktree:prune':
      return runWorktreePrune(rest);
    case 'comments:check':
      return runCommentsCheck(rest);
    case 'memory:lint':
      return runMemoryLint(rest);
    case 'local':
      return runLocal(rest);
    case 'agy:build':
      return runAgy('build', rest);
    case 'agy:install':
      return runAgy('install', rest);
    default:
      console.error(`✘ Unknown command: ${cmd}\nAvailable: ${COMMANDS.join(', ')}`);
      return 2;
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = await runHarnessCli();
}
