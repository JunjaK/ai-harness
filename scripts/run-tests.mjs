#!/usr/bin/env node
// Unified test runner for all Node, Python, and Shell test suites in ai-harness.
// Usage: node scripts/run-tests.mjs [--only node|python|shell] [--check]

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const NODE_TESTS = [
  'hooks/reply-language/tests/reply-language.test.mjs',
  'hooks/tests/bash-judge.test.mjs',
  'hooks/tests/narration-language.test.mjs',
  'hooks/tests/post-bash.test.mjs',
  'hooks/tests/session-start.test.mjs',
  'mcp/tests/gate.test.mjs',
  'mcp/tests/jev-launcher.test.mjs',
  'skills/browser-e2e/scripts/qa-profile.test.mjs',
  'skills/verify/scripts/plant.test.mjs',
  'skills/verify/scripts/verify.test.mjs',
  'scripts/tests/build-agy.test.mjs',
  'scripts/tests/check-comments.test.mjs',
  'scripts/tests/check.test.mjs',
  'scripts/tests/deps-latest.test.mjs',
  'scripts/tests/eslint-rules.test.mjs',
  'scripts/tests/evals.test.mjs',
  'scripts/tests/harness.test.mjs',
  'scripts/tests/local-settings.test.mjs',
  'scripts/tests/memory-lint.test.mjs',
  'scripts/tests/worktree-prune.test.mjs',
];

const PYTHON_SUITES = [
  { label: 'python:mcp', args: ['-m', 'unittest', 'discover', '-s', 'mcp/tests', '-p', 'test_*.py', '-v'] },
];

const SHELL_SUITES = [
  { label: 'shell:browser-guard', script: 'hooks/browser-guard/tests/run.sh' },
  { label: 'shell:jev', script: 'hooks/jev/tests/run.sh' },
];

function pickPython() {
  for (const [cmd, prefix] of /** @type {const} */ ([['python3', []], ['python', []], ['py', ['-3']]])) {
    const probe = spawnSync(cmd, [...prefix, '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
    if (probe.status === 0 && probe.stdout.trim() === '3') return { cmd, prefix };
  }
  return null;
}

/** @param {string} label @param {string} cmd @param {string[]} args */
function runSuite(label, cmd, args) {
  console.log(`\n=== ${label} ===`);
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (res.error) {
    console.error(`✘ ${label}: failed to start ${cmd}: ${res.error.message}`);
    return false;
  }
  if (res.status !== 0) {
    console.error(`✘ ${label}: exited with code ${res.status}`);
    return false;
  }
  return true;
}

/** @param {string[]} argv */
function main(argv) {
  const onlyAt = argv.indexOf('--only');
  const only = onlyAt === -1 ? null : argv[onlyAt + 1];
  if (only !== null && !['node', 'python', 'shell'].includes(only)) {
    console.error(`✘ --only must be one of: node, python, shell (got ${JSON.stringify(only)})`);
    return 2;
  }

  let ok = true;

  if (argv.includes('--check')) {
    ok = runSuite('check', process.execPath, ['scripts/harness.mjs', 'check']) && ok;
  }

  if (only === null || only === 'node') {
    const missing = NODE_TESTS.filter((f) => !existsSync(join(ROOT, f)));
    if (missing.length > 0) {
      console.error(`✘ missing Node test file(s): ${missing.join(', ')}`);
      ok = false;
    } else {
      ok = runSuite('node:test', process.execPath, ['--test', ...NODE_TESTS]) && ok;
    }
  }

  if (only === null || only === 'python') {
    const py = pickPython();
    if (!py) {
      console.error('✘ python3 not found');
      ok = false;
    } else {
      for (const suite of PYTHON_SUITES) {
        ok = runSuite(suite.label, py.cmd, [...py.prefix, ...suite.args]) && ok;
      }
    }
  }

  if (only === null || only === 'shell') {
    for (const suite of SHELL_SUITES) {
      ok = runSuite(suite.label, 'bash', [suite.script]) && ok;
    }
  }

  console.log(ok ? '\n✓ all suites passed' : '\n✘ one or more suites failed');
  return ok ? 0 : 1;
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
