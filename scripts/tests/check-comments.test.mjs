// Unit tests for scripts/lib/check-comments.mjs and verify.mjs diff comment integration.
// Run: node --test scripts/tests/check-comments.test.mjs

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { addedRanges, checkChangedComments, commentProblems, langOf, MAX_CHARS } from '../lib/check-comments.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERIFY_CLI = join(REPO_ROOT, 'skills', 'verify', 'scripts', 'verify.mjs');

describe('commentProblems and CRLF safety', () => {
  it('flags >2-line comments, >140-char lines, dates, and issue numbers across languages (CRLF-safe)', () => {
    const crlf = [
      '// line one',
      '// line two',
      '// line three',
      'const a = 1;',
      `// ${'x'.repeat(MAX_CHARS + 5)}`,
      'const b = 2;',
      '// fixed for #1234 on 2026-12-01',
      'const c = 3;',
      '// eslint-disable-next-line no-console',
      'const d = 4;',
      '// see https://example.com/2026-12-01/#123',
      'const e = 5;',
    ].join('\r\n');

    const problems = commentProblems(crlf, 'js');
    assert.ok(problems.some((p) => p.line === 1 && p.problem.includes('3줄')));
    assert.ok(problems.some((p) => p.line === 5 && p.problem.includes(`${MAX_CHARS}자`)));
    assert.ok(problems.some((p) => p.line === 7 && p.problem.includes('#1234')));
    assert.ok(problems.some((p) => p.line === 7 && p.problem.includes('2026-12-01')));
    // Directive and URL lines are NOT flagged
    assert.equal(problems.some((p) => p.line === 9 || p.line === 11), false);

    // Python & Vue & langOf
    assert.equal(commentProblems('# fixed #99\r\nx = 1\r\n', 'py').length, 1);
    assert.equal(commentProblems('<template>\r\n<!-- 2026-05-01 -->\r\n</template>\r\n', 'vue').length, 1);
    assert.equal(langOf('types.d.ts'), null);
    assert.equal(langOf('app.ts'), 'js');
  });

  it('parses CRLF git diff hunks accurately', () => {
    const diff = '@@ -1,0 +5,3 @@\r\n+a\r\n+b\r\n+c\r\n@@ -10,2 +20 @@\r\n+z\r\n';
    assert.deepEqual(addedRanges(diff), [[5, 7], [20, 20]]);
  });
});

describe('checkChangedComments and verify.mjs integration', () => {
  it('ignores pre-existing violations on untouched lines and flags newly touched violations', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-comments-')));
    const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root });
    try {
      git(['init', '-q', '-b', 'main']);
      writeFileSync(
        join(root, 'app.mjs'),
        '// legacy 2026-01-01 comment\nexport const x = 1;\nexport const y = 2;\n',
      );
      writeFileSync(join(root, 'ok.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
      mkdirSync(join(root, '.claude', 'project-profile'), { recursive: true });
      writeFileSync(
        join(root, '.claude', 'project-profile', 'verify.json'),
        JSON.stringify({ steps: [{ name: 'unit', kind: 'test', run: `"${process.execPath}" --test ok.test.mjs` }] }),
      );
      git(['add', '.']);
      git(['commit', '-qm', 'base']);

      git(['switch', '-q', '-c', 'feat/clean']);
      // Touch only line 3 with a clean change — legacy line 1 violation must NOT fail
      writeFileSync(
        join(root, 'app.mjs'),
        '// legacy 2026-01-01 comment\nexport const x = 1;\nexport const y = 3;\n',
      );
      const clean = checkChangedComments(root, { base: 'main' });
      assert.deepEqual(clean.errors, []);
      assert.equal(clean.checked, 1);

      const vClean = spawnSync(process.execPath, [VERIFY_CLI, '--changed', 'main'], { cwd: root, encoding: 'utf8' });
      assert.equal(vClean.status, 0, vClean.stdout + vClean.stderr);
      assert.match(vClean.stdout, /comments: 됨/);

      // Now add a history comment on a new line — both checkChangedComments and verify.mjs must fail
      writeFileSync(
        join(root, 'app.mjs'),
        '// legacy 2026-01-01 comment\nexport const x = 1;\n// added for #777\nexport const y = 3;\n',
      );
      const dirty = checkChangedComments(root, { base: 'main' });
      assert.equal(dirty.errors.length, 1);
      assert.match(dirty.errors[0], /app\.mjs:3.*#777/);

      const vDirty = spawnSync(process.execPath, [VERIFY_CLI, '--changed', 'main'], { cwd: root, encoding: 'utf8' });
      assert.equal(vDirty.status, 1, vDirty.stdout + vDirty.stderr);
      assert.match(vDirty.stdout, /comments: 안 됨/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
