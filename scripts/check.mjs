#!/usr/bin/env node
// Unified self-check entrypoint for local runs and CI:
//   - Manifest version & metadata consistency (.claude-plugin/plugin.json, marketplace.json, codex/.codex-plugin/plugin.json)
//   - Skill frontmatter validity & 24KB size cap (skills/, codex/skills/, .agents/skills/)
//   - Hook, preset, and MCP file references
//
// Usage: node scripts/check.mjs [repo-root] [--with-tests]

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkManifests } from './lib/check-manifests.mjs';
import { checkSkills } from './lib/check-skills.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Run all static checks against `root`.
 * @param {string} root
 * @returns {{ ok: boolean, results: { label: string, checked: number, errors: string[] }[] }}
 */
export function runChecks(root) {
  const checks = /** @type {const} */ ([
    ['manifest', checkManifests],
    ['skill', checkSkills],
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
