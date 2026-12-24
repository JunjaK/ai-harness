// Unit tests for scripts/check.mjs, scripts/lib/check-manifests.mjs, and scripts/lib/check-skills.mjs.
// Run: node --test scripts/tests/check.test.mjs

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runChecks } from '../check.mjs';
import { checkManifests } from '../lib/check-manifests.mjs';
import { checkSkills, MAX_SKILL_BYTES } from '../lib/check-skills.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Copy the minimal set of files needed by checkManifests / checkSkills into a temp dir for mutation tests.
 */
function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-check-'));
  for (const rel of [
    '.claude-plugin',
    '.agents',
    'codex',
    'hooks',
    'mcp',
    'skills',
    'CHANGELOG.md',
  ]) {
    cpSync(join(REPO_ROOT, rel), join(dir, rel), { recursive: true, verbatimSymlinks: true });
  }
  return dir;
}

describe('scripts/check.mjs on real repo', () => {
  it('passes all manifest, skill, 24KB cap, preset parity, and hook/mcp checks on this repo', () => {
    const res = runChecks(REPO_ROOT);
    assert.equal(res.ok, true, JSON.stringify(res.results, null, 2));
    for (const r of res.results) {
      assert.ok(r.checked > 0, `${r.label} checked > 0 items`);
      assert.deepEqual(r.errors, []);
    }
  });
});

describe('checkManifests catches drift and broken references', () => {
  it('fails on version mismatch between Claude and Codex manifests', () => {
    const dir = makeTempRepo();
    try {
      const codexPath = join(dir, 'codex', '.codex-plugin', 'plugin.json');
      const codex = JSON.parse(readFileSync(codexPath, 'utf8'));
      codex.version = '0.0.1';
      writeFileSync(codexPath, JSON.stringify(codex, null, 2));
      const { errors } = checkManifests(dir);
      assert.ok(errors.some((e) => e.includes('manifest versions do not match')), JSON.stringify(errors));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when a hook script or preset parity breaks', () => {
    const dir = makeTempRepo();
    try {
      rmSync(join(dir, 'hooks', 'post-edit-warn.sh'));
      rmSync(join(dir, 'codex', 'hooks', 'presets', 'solo-pr.json'));
      const { errors } = checkManifests(dir);
      assert.ok(errors.some((e) => e.includes('post-edit-warn.sh')), JSON.stringify(errors));
      assert.ok(errors.some((e) => e.includes('guardrails presets mismatch')), JSON.stringify(errors));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('checkSkills catches frontmatter errors and >24KB SKILL.md files', () => {
  it('fails when SKILL.md exceeds 24KB or has mismatched frontmatter name', () => {
    const dir = makeTempRepo();
    try {
      const oversizeDir = join(dir, 'skills', 'too-big');
      mkdirSync(oversizeDir, { recursive: true });
      writeFileSync(
        join(oversizeDir, 'SKILL.md'),
        `---\nname: wrong-name\ndescription: "test"\n---\n${'a'.repeat(MAX_SKILL_BYTES + 100)}\n`,
      );
      const { errors } = checkSkills(dir);
      assert.ok(errors.some((e) => e.includes('exceeds the 24576-byte')), JSON.stringify(errors));
      assert.ok(errors.some((e) => e.includes('does not match directory name')), JSON.stringify(errors));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
