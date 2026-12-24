#!/usr/bin/env node
// Unified self-check entrypoint: manifests, skills (24KB cap), hook/MCP refs, and isolated agy/Codex bundle checks.
// Usage: node scripts/check.mjs [repo-root] [--with-tests]

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAgyBundle, verifyAgyBundle } from './lib/build-agy.mjs';
import { checkManifests, resolveCodexPluginRoot } from './lib/check-manifests.mjs';
import { checkSkills } from './lib/check-skills.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEX_COPY_SKIP = new Set(['.git', '_workspace', 'node_modules']);

/**
 * Build the Antigravity bundle into an isolated temp directory and verify its integrity.
 * Never touches `~/.gemini/config/plugins/`.
 * @param {string} root
 * @returns {{ errors: string[], checked: number }}
 */
export function checkAgyBundle(root) {
  const scratch = mkdtempSync(join(tmpdir(), 'harness-agy-check-'));
  try {
    const outDir = join(scratch, 'bundle');
    buildAgyBundle({ sourceRoot: root, outDir });
    return verifyAgyBundle(outDir);
  } catch (error) {
    return { errors: [`agy:build failed: ${error instanceof Error ? error.message : String(error)}`], checked: 1 };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Parse a hook command string such as `node "${PLUGIN_ROOT}/hooks/pre-bash.mjs" --codex` into argv tokens.
 * @param {string} command
 * @param {string} pluginRoot
 * @returns {string[]}
 */
function parseHookCommand(command, pluginRoot) {
  const expanded = command.replaceAll('${PLUGIN_ROOT}', pluginRoot);
  /** @type {string[]} */
  const tokens = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < expanded.length; i += 1) {
    const ch = expanded[i];
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

/**
 * Copy only `.agents/plugins/marketplace.json`'s `source.path` into an isolated temp dir
 * and smoke-run every Codex hook to verify zero external parent-path dependencies.
 * @param {string} root
 * @returns {{ errors: string[], checked: number }}
 */
export function checkCodexBundle(root) {
  /** @type {string[]} */
  const errors = [];
  let checked = 0;
  const marketPath = join(root, '.agents', 'plugins', 'marketplace.json');
  if (!existsSync(marketPath)) {
    return { errors: ['.agents/plugins/marketplace.json: file not found'], checked: 1 };
  }

  let marketplace;
  try {
    marketplace = JSON.parse(readFileSync(marketPath, 'utf8'));
  } catch (error) {
    return { errors: [`.agents/plugins/marketplace.json: invalid JSON (${error instanceof Error ? error.message : String(error)})`], checked: 1 };
  }

  const { pluginRoot } = resolveCodexPluginRoot(root, marketplace, errors);
  if (errors.length > 0) return { errors, checked: 1 };

  const scratch = mkdtempSync(join(tmpdir(), 'harness-codex-check-'));
  try {
    const isolatedPlugin = join(scratch, 'cache', 'plugin', 'isolated');
    const dummyProject = join(scratch, 'project');
    mkdirSync(isolatedPlugin, { recursive: true });
    mkdirSync(dummyProject, { recursive: true });
    writeFileSync(join(dummyProject, 'package.json'), JSON.stringify({ dependencies: { next: '^15.0.0' } }));

    cpSync(pluginRoot, isolatedPlugin, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => !CODEX_COPY_SKIP.has(basename(src)),
    });

    const manifestPath = join(isolatedPlugin, '.codex-plugin', 'plugin.json');
    checked += 1;
    if (!existsSync(manifestPath)) {
      errors.push('isolated Codex cache: missing .codex-plugin/plugin.json');
      return { errors, checked };
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

    if (typeof manifest.skills === 'string') {
      checked += 1;
      if (!existsSync(join(isolatedPlugin, manifest.skills))) {
        errors.push(`isolated Codex cache: skills path missing (${manifest.skills})`);
      }
    }

    const hooksRel = typeof manifest.hooks === 'string' ? manifest.hooks : './hooks/hooks.json';
    const hooksPath = join(isolatedPlugin, hooksRel);
    checked += 1;
    if (!existsSync(hooksPath)) {
      errors.push(`isolated Codex cache: hooks manifest missing (${hooksRel})`);
      return { errors, checked };
    }
    const hooksDoc = JSON.parse(readFileSync(hooksPath, 'utf8'));

    /** @type {Record<string, { stdin: string, expectJsonEvent?: string }>} */
    const smokePayloads = {
      SessionStart: {
        stdin: JSON.stringify({ cwd: dummyProject }),
        expectJsonEvent: 'SessionStart',
      },
      PreToolUse: {
        stdin: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'git status' },
          cwd: dummyProject,
        }),
      },
      Stop: {
        stdin: JSON.stringify({ last_assistant_message: '한국어 응답입니다.' }),
      },
    };

    for (const [event, spec] of Object.entries(smokePayloads)) {
      const groups = hooksDoc?.hooks?.[event];
      if (!Array.isArray(groups) || groups.length === 0) {
        errors.push(`isolated Codex cache (${hooksRel}): missing hook event "${event}"`);
        continue;
      }
      for (const group of groups) {
        for (const handler of group.hooks ?? []) {
          if (handler.type !== 'command' || typeof handler.command !== 'string') continue;
          checked += 1;
          const argv = parseHookCommand(handler.command, isolatedPlugin);
          const exe = argv[0] === 'node' ? process.execPath : argv[0];
          const res = spawnSync(exe, argv.slice(1), {
            cwd: dummyProject,
            input: spec.stdin,
            env: { ...process.env, CLAUDE_PROJECT_DIR: '' },
            encoding: 'utf8',
            timeout: 10000,
          });
          if (res.error) {
            errors.push(`isolated Codex hook ${event}: spawn failed (${res.error.message})`);
            continue;
          }
          if (res.status !== 0 || /ERR_MODULE_NOT_FOUND/.test(res.stderr ?? '')) {
            errors.push(`isolated Codex hook ${event}: exit ${res.status} — ${(res.stderr || res.stdout || '').trim().slice(0, 300)}`);
            continue;
          }
          if (spec.expectJsonEvent) {
            try {
              const parsed = JSON.parse(res.stdout);
              if (parsed?.hookSpecificOutput?.hookEventName !== spec.expectJsonEvent) {
                errors.push(`isolated Codex hook ${event}: unexpected JSON output (${res.stdout.trim().slice(0, 200)})`);
              }
            } catch (error) {
              errors.push(`isolated Codex hook ${event}: invalid JSON stdout (${error instanceof Error ? error.message : String(error)})`);
            }
          }
        }
      }
    }
  } catch (error) {
    errors.push(`codex-bundle check failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  return { errors, checked };
}

/**
 * Run all static and isolated-bundle checks against `root`.
 * @param {string} root
 * @returns {{ ok: boolean, results: { label: string, checked: number, errors: string[] }[] }}
 */
export function runChecks(root) {
  const checks = /** @type {const} */ ([
    ['manifest', checkManifests],
    ['skill', checkSkills],
    ['agy-bundle', checkAgyBundle],
    ['codex-bundle', checkCodexBundle],
  ]);
  const results = checks.map(([label, fn]) => ({ label, ...fn(root) }));
  const ok = results.every((r) => r.errors.length === 0);
  return { ok, results };
}

/** @param {string[]} argv */
function main(argv) {
  const withTests = argv.includes('--with-tests');
  const rootArg = argv.find((a) => !a.startsWith('--'));
  const root = resolve(rootArg ?? '.');
  const { ok, results } = runChecks(root);
  for (const r of results) {
    for (const err of r.errors) console.error(`✘ [${r.label}] ${err}`);
    console.log(`${r.label}: ${r.checked} checked, ${r.errors.length} error(s)`);
  }
  if (!ok) return 1;
  if (withTests) {
    const runner = join(HERE, 'run-tests.mjs');
    const res = spawnSync(process.execPath, [runner], { cwd: root, stdio: 'inherit' });
    return res.status ?? 1;
  }
  return 0;
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
