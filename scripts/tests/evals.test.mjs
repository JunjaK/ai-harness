// Structural validation for evals/ cases and zero internal-company leakage check across shipped files.
// Run: node --test scripts/tests/evals.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readFrontmatter } from '../lib/frontmatter.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EVALS_DIR = join(REPO_ROOT, 'evals');

// Patterns that must never appear in shipped generic harness components
const INTERNAL_LEAK_RE = /Quantified-ESG-inc|qesg-core|qesg-infrastructure|qesg-harness|data-management-system-backend|tool_write_log|mig_core|qesg-local\.json|qesg-qa/i;

/** @param {string} dir @returns {string[]} */
function collectFiles(dir) {
  /** @type {string[]} */
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (entry.isFile() && /\.(md|mjs|js|sql|sh|yaml|yml|json)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('evals/ structure and scaffold scripts', () => {
  it('provides README and valid eval cases with frontmatter, graders, and working setup.sh', () => {
    assert.equal(existsSync(join(EVALS_DIR, 'README.md')), true);
    const cases = readdirSync(EVALS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== 'results')
      .map((d) => d.name)
      .sort();
    assert.ok(cases.length >= 4, `expected at least 4 eval cases, got ${cases.length}`);

    for (const name of cases) {
      const dir = join(EVALS_DIR, name);
      const caseYaml = join(dir, 'case.yaml');
      const promptMd = join(dir, 'prompt.md');
      const setupSh = join(dir, 'setup.sh');
      const gradersDir = join(dir, 'graders');

      assert.equal(existsSync(caseYaml), true, `${name}: missing case.yaml`);
      assert.match(readFileSync(caseYaml, 'utf8'), new RegExp(`name:\\s*${name}`));

      assert.equal(existsSync(promptMd), true, `${name}: missing prompt.md`);
      const promptFm = readFrontmatter(readFileSync(promptMd, 'utf8'));
      assert.ok(promptFm?.description, `${name}: prompt.md missing description frontmatter`);
      assert.ok(promptFm?.tags, `${name}: prompt.md missing tags frontmatter`);

      assert.equal(existsSync(gradersDir), true, `${name}: missing graders/`);
      const graders = readdirSync(gradersDir).filter((f) => f.endsWith('.md'));
      assert.ok(graders.length >= 2, `${name}: expected >=2 graders, got ${graders.length}`);
      for (const g of graders) {
        const gFm = readFrontmatter(readFileSync(join(gradersDir, g), 'utf8'));
        assert.ok(gFm?.type === 'tool_used' || gFm?.type === 'llm', `${name}/graders/${g}: invalid grader type`);
      }

      assert.equal(existsSync(setupSh), true, `${name}: missing setup.sh`);
      assert.ok((statSync(setupSh).mode & 0o111) !== 0, `${name}/setup.sh must be executable`);

      const scratch = mkdtempSync(join(tmpdir(), `harness-eval-${name}-`));
      try {
        const workdir = join(scratch, 'repo');
        const res = spawnSync('bash', ['-c', `mkdir -p "${workdir}" && cd "${workdir}" && bash "${setupSh}"`], {
          encoding: 'utf8',
          timeout: 15_000,
        });
        assert.equal(res.status, 0, `${name}/setup.sh failed: ${res.stderr}`);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  });

  it('contains zero internal company identifiers across shipped skills, hooks, templates, scripts, and evals', () => {
    const dirs = ['skills', 'hooks', 'templates', 'evals', 'codex'];
    const leaks = [];
    for (const rel of dirs) {
      for (const file of collectFiles(join(REPO_ROOT, rel))) {
        const text = readFileSync(file, 'utf8');
        const match = INTERNAL_LEAK_RE.exec(text);
        if (match) leaks.push(`${file}: matched "${match[0]}"`);
      }
    }
    assert.deepEqual(leaks, []);
  });
});
