#!/usr/bin/env node
// Offline SessionStart diagnostics hook shared by Claude, Codex (--codex), and Antigravity (--agy).
// Checks mise.toml, package.json frameworks, stale _docs/active/, guardrails preset, and worktree count.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readProject } from '../scripts/lib/deps-latest.mjs';
import { DEFAULT_THRESHOLD, lintMemory } from '../scripts/lib/memory-lint.mjs';
import { parseWorktreeList } from '../scripts/lib/worktree-prune.mjs';
import { agyCwd, agySessionStartOutput } from './lib/agy-io.mjs';
import { findGuardrailsConfig } from './lib/bash-judge.mjs';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DAY_MS = 86_400_000;
const STALE_DAYS = 14;
const WORKTREE_NOTICE_MIN = 5;
const PACKAGE_DIR_LIMIT = 4;

const KEY_LIBRARIES = [
  'next', 'nuxt', 'react', 'vue', 'svelte', 'astro', 'typescript',
  'zustand', 'pinia', '@tanstack/react-query', '@tanstack/react-router',
  'vite', 'vitest', 'tailwindcss', 'eslint', 'hono', 'elysia',
  'fastify', 'express', 'prisma', 'drizzle-orm',
];

const PRESET_CHECK_ORDER = ['solo-pr', 'solo-direct', 'strict', 'light', 'toy', 'default'];

/** @typedef {(cmd: string, args: string[], opts?: { cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }) => { status: number | null, stdout: string, stderr: string, error?: Error }} Runner */

/** @type {Runner} */
function defaultRun(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: 'utf8',
    timeout: opts.timeout ?? 3000,
  });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
}

/** @param {string} p */
function real(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

/** @param {string} dir @param {Runner} run */
function gitTop(dir, run) {
  const r = run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeout: 3000 });
  return r.status === 0 && r.stdout.trim() ? real(r.stdout.trim()) : null;
}

/**
 * Check `mise.toml` [tools] offline via `mise ls --current --json`.
 * @param {string} projectDir
 * @param {{ env?: NodeJS.ProcessEnv, run?: Runner }} [options]
 * @returns {string[]}
 */
export function describeMise(projectDir, { env = process.env, run = defaultRun } = {}) {
  const top = gitTop(projectDir, run);
  const dir = [projectDir, top].find((d) => d && existsSync(join(d, 'mise.toml')));
  if (!dir) return [];
  const toml = readFileSync(join(dir, 'mise.toml'), 'utf8');
  if (!/^\s*\[tools\b/m.test(toml)) return [];

  const res = run('mise', ['ls', '--current', '--json'], { cwd: dir, env, timeout: 3000 });
  if (/** @type {NodeJS.ErrnoException | undefined} */ (res.error)?.code === 'ENOENT') {
    return ['[mise] mise.toml defines [tools], but `mise` is not on PATH — install mise and run `mise install` to match project tool versions.'];
  }
  if (res.status !== 0) {
    return /not trusted/i.test(res.stderr)
      ? ['[mise] mise.toml is not trusted yet — inspect it and run `mise trust && mise install`.']
      : [];
  }
  try {
    /** @type {Record<string, { requested_version?: string, version?: string, installed?: boolean, source?: { path?: string } }[]>} */
    const tools = JSON.parse(res.stdout);
    const file = real(join(dir, 'mise.toml'));
    const missing = Object.entries(tools).flatMap(([name, list]) =>
      (Array.isArray(list) ? list : [])
        .filter((t) => t.installed === false && (!t.source?.path || real(t.source.path) === file))
        .map((t) => `${name}@${t.requested_version ?? t.version ?? '?'}`),
    );
    return missing.length > 0
      ? [`[mise] Missing tools from mise.toml: ${missing.join(', ')} — run \`mise install\`.`]
      : [];
  } catch {
    return [];
  }
}

/**
 * Summarize key framework/tool versions from `package.json` (root + up to 4 subdirs) in one line.
 * @param {string} projectDir
 * @returns {string[]}
 */
export function describeDeps(projectDir) {
  /** @type {string[]} */
  let children = [];
  try {
    children = readdirSync(projectDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_') && d.name !== 'node_modules')
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }

  /** @type {string[]} */
  const groups = [];
  for (const sub of ['', ...children]) {
    if (groups.length >= PACKAGE_DIR_LIMIT) break;
    const project = readProject(join(projectDir, sub));
    if (!project) continue;
    const picked = KEY_LIBRARIES.filter((name) => project.ranges[name]).map((name) => {
      const installed = project.installedOf(name);
      if (installed?.name && installed.name !== name) return `${name}->${installed.name}@${installed.version ?? '?'}`;
      return `${name} ${installed?.version ?? project.ranges[name]}`;
    });
    if (picked.length > 0) groups.push(`${sub === '' ? '' : `${sub}: `}${picked.join(' · ')}`);
  }
  if (groups.length === 0) return [];
  return [`[deps] Key versions: ${groups.join(' | ')} (use \`deps\` skill / \`harness.mjs deps:latest\` before upgrading).`];
}

/**
 * Count stale markdown docs under `_docs/active/` untouched for more than `thresholdDays`.
 * @param {string} projectDir
 * @param {{ thresholdDays?: number, now?: number }} [options]
 * @returns {string[]}
 */
export function describeStaleDocs(projectDir, { thresholdDays = STALE_DAYS, now = Date.now() } = {}) {
  const activeDir = join(projectDir, '_docs', 'active');
  if (!existsSync(activeDir)) return [];
  const cutoff = now - thresholdDays * DAY_MS;
  let staleCount = 0;

  const walk = (/** @type {string} */ dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(p);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        try {
          if (statSync(p).mtimeMs < cutoff) staleCount += 1;
        } catch {
          // ignore unreadable file
        }
      }
    }
  };
  walk(activeDir);
  if (staleCount === 0) return [];
  return [`[docs-sweep] ${staleCount} stale active doc(s) untouched >${thresholdDays}d in _docs/active/ — run /docs-sweep to reap + lint.`];
}

/**
 * Identify active guardrails preset name or suggest picking one when a profile exists without guardrails.json.
 * @param {string} projectDir
 * @param {{ pluginRoot?: string }} [options]
 * @returns {string[]}
 */
export function describeGuardrails(projectDir, { pluginRoot = PLUGIN_ROOT } = {}) {
  const found = findGuardrailsConfig(projectDir, projectDir);
  if (found) {
    try {
      const parsed = JSON.parse(readFileSync(found.config, 'utf8'));
      const serialized = JSON.stringify(parsed);
      const presetsDir = join(pluginRoot, 'hooks', 'guardrails', 'presets');
      let matched = 'custom';
      for (const name of PRESET_CHECK_ORDER) {
        const presetFile = join(presetsDir, `${name}.json`);
        if (!existsSync(presetFile)) continue;
        try {
          if (JSON.stringify(JSON.parse(readFileSync(presetFile, 'utf8'))) === serialized) {
            matched = name;
            break;
          }
        } catch {
          // ignore unreadable preset
        }
      }
      const repos = parsed?.repos && typeof parsed.repos === 'object' ? Object.keys(parsed.repos) : [];
      const ruleCount = repos.reduce((sum, k) => sum + (Array.isArray(parsed.repos[k]?.branches) ? parsed.repos[k].branches.length : 0), 0);
      const forbiddenCount = Array.isArray(parsed?.forbiddenCommands) ? parsed.forbiddenCommands.length : 0;
      const detail = matched === 'toy'
        ? 'opt-out (no rules)'
        : `${repos.length} repo(s), ${ruleCount} branch rule(s)${forbiddenCount > 0 ? `, ${forbiddenCount} forbidden command(s)` : ''}`;
      return [`[guardrails] Active preset: ${matched} (${detail}).`];
    } catch {
      return [`[guardrails] Invalid guardrails.json at ${found.config} — fix it or re-copy a preset (solo-pr · solo-direct · strict).`];
    }
  }

  const profileDir = join(projectDir, '.claude', 'project-profile');
  if (existsSync(profileDir)) {
    return [
      `[guardrails] No branch rules for this project, so nothing blocks force-push or protected branch writes. Run /team-init --update to pick a preset (solo-pr · solo-direct · strict), or copy "${join(pluginRoot, 'hooks', 'guardrails', 'presets', 'solo-pr.json')}" to .claude/project-profile/guardrails.json (toy.json opts out).`,
    ];
  }
  return [];
}

/**
 * Notify when linked worktrees (repo + initialized submodules) reach or exceed `minCount`.
 * @param {string} projectDir
 * @param {{ minCount?: number, run?: Runner }} [options]
 * @returns {string[]}
 */
export function describeWorktrees(projectDir, { minCount = WORKTREE_NOTICE_MIN, run = defaultRun } = {}) {
  const top = gitTop(projectDir, run);
  if (!top) return [];
  const subs = run('git', ['-C', top, 'config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], { timeout: 3000 });
  const subDirs = subs.status === 0
    ? subs.stdout
        .split(/\r?\n/)
        .map((l) => l.split(/\s+/)[1])
        .filter(Boolean)
        .map((d) => join(top, d))
        .filter((d) => existsSync(join(d, '.git')))
    : [];
  const dirs = [top, ...subDirs];
  let count = 0;
  for (const dir of dirs) {
    const listed = run('git', ['-C', dir, 'worktree', 'list', '--porcelain'], { timeout: 3000 });
    if (listed.status === 0) count += parseWorktreeList(listed.stdout).filter((e) => !e.main).length;
  }
  if (count < minCount) return [];
  return [
    `[worktree] ${count} linked worktree(s) registered${dirs.length > 1 ? ' (including submodules)' : ''} — run \`harness.mjs worktree:prune\` (\`worktree\` skill) to review and clean up merged ones.`,
  ];
}

/**
 * Surface unguarded recurring feedback memories (`>= threshold`) in the project's native auto-memory dir.
 * Read-only and silent when no auto-memory dir or no promotion candidates exist.
 * @param {string} projectDir
 * @param {{ env?: NodeJS.ProcessEnv, threshold?: number }} [options]
 * @returns {string[]}
 */
export function describeMemoryLint(projectDir, { env = process.env, threshold = DEFAULT_THRESHOLD } = {}) {
  const res = lintMemory({
    projectRoot: projectDir,
    claudeConfigDir: env.CLAUDE_CONFIG_DIR,
    threshold,
  });
  if (!res.ok || res.candidates.length === 0) return [];
  return [
    `[memory-lint] ${res.candidates.length} recurring feedback memory file(s) (>=${threshold}x) lack a matching guard — run \`harness.mjs memory:lint\` to review promotion candidates.`,
  ];
}

/**
 * Build the combined offline SessionStart diagnostic block (empty string when nothing applies).
 * @param {{ projectDir: string, pluginRoot?: string, env?: NodeJS.ProcessEnv, now?: number, run?: Runner }} options
 * @returns {string}
 */
export function buildSessionDiagnostics({
  projectDir,
  pluginRoot = PLUGIN_ROOT,
  env = process.env,
  now = Date.now(),
  run = defaultRun,
}) {
  const lines = [
    ...describeMise(projectDir, { env, run }),
    ...describeDeps(projectDir),
    ...describeStaleDocs(projectDir, { now }),
    ...describeGuardrails(projectDir, { pluginRoot }),
    ...describeWorktrees(projectDir, { run }),
    ...describeMemoryLint(projectDir, { env }),
  ];
  return lines.join('\n');
}

/**
 * Execute the SessionStart hook CLI across Claude, Codex (--codex), and Antigravity (--agy).
 * @param {string[]} argv
 */
export async function runSessionStartCli(argv = process.argv.slice(2)) {
  const agy = argv.includes('--agy');
  let projectDir = agy ? process.cwd() : (process.env.CLAUDE_PROJECT_DIR || process.cwd());
  try {
    let data = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) data += chunk;
    const input = JSON.parse(data || '{}');
    if (agy) projectDir = agyCwd(input);
    else if (!process.env.CLAUDE_PROJECT_DIR && typeof input?.cwd === 'string' && input.cwd.trim()) projectDir = input.cwd;
  } catch {
    // Empty or invalid stdin still yields diagnostics for projectDir
  }

  const text = buildSessionDiagnostics({ projectDir, pluginRoot: PLUGIN_ROOT, env: process.env });
  if (agy) {
    process.stdout.write(agySessionStartOutput(text));
    return;
  }
  if (!text) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: text,
    },
  }));
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  await runSessionStartCli();
}
