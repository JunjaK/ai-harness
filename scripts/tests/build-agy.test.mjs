// Unit tests for scripts/lib/build-agy.mjs and scripts/build-agy.mjs.
// Run: node --test scripts/tests/build-agy.test.mjs

import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildAgyBundle, mapAgentModel, MAX_AGY_SKILL_BYTES, transformAgentMarkdown, verifyAgyBundle } from '../lib/build-agy.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('mapAgentModel and transformAgentMarkdown', () => {
  it('maps Claude model aliases to Antigravity tiers and rejects unknown aliases', () => {
    assert.equal(mapAgentModel('opus'), 'pro');
    assert.equal(mapAgentModel('sonnet'), 'pro');
    assert.equal(mapAgentModel('haiku'), 'flash');
    assert.equal(mapAgentModel('inherit'), 'inherit');
    assert.throws(() => mapAgentModel('unknown-model'), /Unsupported agent model alias/);
  });

  it('rewrites only frontmatter model while preserving body text', () => {
    const src = '---\nname: reviewer\nmodel: opus\ndescription: "test"\n---\nBody with model: opus untouched.\n';
    const out = transformAgentMarkdown(src, 'reviewer.md');
    assert.match(out, /^---\nname: reviewer\nmodel: pro\ndescription: "test"\n---/);
    assert.match(out, /Body with model: opus untouched\./);
    assert.throws(() => transformAgentMarkdown('no frontmatter', 'bad.md'), /missing YAML frontmatter/);
    assert.throws(() => transformAgentMarkdown('---\nname: x\n---\nbody\n', 'bad.md'), /missing model field/);
  });
});

describe('buildAgyBundle and verifyAgyBundle', () => {
  it('builds and verifies the real repo into an isolated temp directory without touching ~/.gemini', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'harness-agy-test-'));
    try {
      const outDir = join(scratch, 'junjak-ai-harness');
      const res = buildAgyBundle({ sourceRoot: REPO_ROOT, outDir });
      assert.equal(res.name, 'junjak-ai-harness');
      assert.ok(res.skills > 0);
      assert.equal(res.agents, 0);
      assert.equal(existsSync(join(outDir, 'agents')), false);
      assert.equal(existsSync(join(outDir, 'hooks', 'hooks.json')), false);
      assert.equal(existsSync(join(outDir, 'hooks.json')), true);
      assert.equal(existsSync(join(outDir, 'hooks', 'post-bash.mjs')), true);
      assert.equal(existsSync(join(outDir, 'templates', 'eslint', 'harness-rules.mjs')), true);
      const agyHooks = JSON.parse(readFileSync(join(outDir, 'hooks.json'), 'utf8'));
      assert.ok(Array.isArray(agyHooks['junjak-ai-harness']?.PostToolUse));

      const check = verifyAgyBundle(outDir);
      assert.deepEqual(check.errors, []);
      assert.ok(check.checked > 0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('maps agents when present, enforces 24KB cap, and refuses symlink target paths', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'harness-agy-fixture-'));
    try {
      const src = join(scratch, 'src');
      for (const rel of ['.claude-plugin', 'hooks', 'scripts', 'skills', 'reference']) {
        cpSync(join(REPO_ROOT, rel), join(src, rel), { recursive: true });
      }
      mkdirSync(join(src, 'agents'), { recursive: true });
      writeFileSync(join(src, 'agents', 'helper.md'), '---\nname: helper\nmodel: haiku\ndescription: "h"\n---\nBody\n');

      const outDir = join(scratch, 'out');
      const res = buildAgyBundle({ sourceRoot: src, outDir, installPath: '/opt/agy/plugin' });
      assert.equal(res.agents, 1);
      assert.match(readFileSync(join(outDir, 'agents', 'helper.md'), 'utf8'), /model: flash/);
      assert.doesNotMatch(readFileSync(join(outDir, 'skills', 'deps', 'SKILL.md'), 'utf8'), /\$\{CLAUDE_PLUGIN_ROOT\}/);

      // Symlink target rejected
      const linkTarget = join(scratch, 'symlink-out');
      symlinkSync(outDir, linkTarget);
      assert.throws(() => buildAgyBundle({ sourceRoot: src, outDir: linkTarget }), /Symlink path/);

      // Oversize skill rejected and preserves existing outDir cleanly
      mkdirSync(join(src, 'skills', 'oversize'), { recursive: true });
      writeFileSync(
        join(src, 'skills', 'oversize', 'SKILL.md'),
        `---\nname: oversize\ndescription: "x"\n---\n${'x'.repeat(MAX_AGY_SKILL_BYTES + 10)}\n`,
      );
      assert.throws(() => buildAgyBundle({ sourceRoot: src, outDir }), /exceeds 24576-byte/);
      assert.equal(existsSync(join(outDir, 'plugin.json')), true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
