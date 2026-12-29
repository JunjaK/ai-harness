// Unit tests for scripts/lib/memory-lint.mjs and `scripts/harness.mjs memory:lint`.
// Run: node --test scripts/tests/memory-lint.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkGuardCoverage,
  classifyGuard,
  countHistoryEntries,
  discoverMemoryDir,
  extractRecurrence,
  formatLintReport,
  lintMemory,
  parseMemoryDocument,
  projectMemoryKeys,
} from '../lib/memory-lint.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_CLI = join(REPO_ROOT, 'scripts', 'harness.mjs');
const PRESETS = join(REPO_ROOT, 'hooks', 'guardrails', 'presets');

function makeScratch(prefix = 'harness-memlint-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [HARNESS_CLI, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    env: opts.env ?? process.env,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

describe('extractRecurrence & countHistoryEntries', () => {
  it('extracts Korean and English explicit recurrence counts and frontmatter counts', () => {
    const cases = [
      { text: '---\nname: a\ndescription: "커밋 전 브랜치 미확인 (9번째 재발)"\ntype: feedback\n---\n본문\n', expected: 9 },
      { text: '---\nname: b\ndescription: "3회 재발 — main 머지"\ntype: feedback\n---\n', expected: 3 },
      { text: '---\nname: c\ntype: feedback\n---\n재발: 4회 발생\n', expected: 4 },
      { text: '---\nname: d\ntype: feedback\n---\n재발 횟수: 5\n', expected: 5 },
      { text: '---\nname: e\ntype: feedback\n---\n누적 4건 위반\n', expected: 4 },
      { text: '---\nname: f\ntype: feedback\n---\nThis rule recurred 6 times across sprints.\n', expected: 6 },
      { text: '---\nname: g\ntype: feedback\n---\n4th violation of branch policy.\n', expected: 4 },
      { text: '---\nname: h\ntype: feedback\n---\nRecurrence count: 5\n', expected: 5 },
      { text: '---\nname: i\ntype: feedback\nrecurrences: 7\n---\nNo numbers in body.\n', expected: 7 },
    ];

    for (const c of cases) {
      const doc = parseMemoryDocument(c.text, 'feedback_case.md');
      const res = extractRecurrence(doc);
      assert.equal(res.count, c.expected, `expected ${c.expected} for ${doc.name}, got ${JSON.stringify(res)}`);
      assert.ok(res.sources.length > 0);
    }
  });

  it('counts top-level recurrence history list items and ignores nested sub-bullets and regular lists', () => {
    const body = [
      '## How to apply',
      '- Always check branch first',
      '- Never chain checkout and commit',
      '- Verify PR base branch',
      '- Ask before deploying',
      '',
      '## 재발 이력',
      '- 2026-07-01: stage 직접 커밋',
      '  - sub-note: forgot git status',
      '  - sub-note 2: hotfix rush',
      '- 2026-08-10: && 체인으로 커밋',
      '- 2026-09-15: 워크트리에서 stage push',
      '',
      '## Next steps',
      '- Keep watching',
      '- Maybe add hook',
    ].join('\n');

    const hist = countHistoryEntries(body);
    assert.equal(hist.count, 3);
    assert.match(hist.sources[0], /재발 이력.*3 entries/);

    // Inline bold label with numbered list
    const inlineBody = [
      '**Recurrence History:**',
      '1. 2026-05-01 first incident',
      '2. 2026-06-02 second incident',
      '3. 2026-07-03 third incident',
      '4. 2026-08-04 fourth incident',
      '',
      'Regular paragraph ends the inline list.',
      '- unrelated bullet should not count',
    ].join('\n');
    const inlineHist = countHistoryEntries(inlineBody);
    assert.equal(inlineHist.count, 4);
  });

  it('takes the maximum between explicit count and history list count', () => {
    const doc = parseMemoryDocument(
      [
        '---',
        'name: stage-push',
        'description: "stage 브랜치 직접 push (2회 재발)"',
        'type: feedback',
        '---',
        '## 재발 이력',
        '- 2026-01-01: first',
        '- 2026-02-01: second',
        '- 2026-03-01: third',
        '- 2026-04-01: fourth',
      ].join('\n'),
      'feedback_stage.md',
    );
    const res = extractRecurrence(doc);
    assert.equal(res.count, 4);
    assert.ok(res.sources.some((s) => s.includes('description')));
    assert.ok(res.sources.some((s) => s.includes('history')));
  });

  it('avoids false positives on retries, conditional thresholds, zero counts, code blocks, and inline code', () => {
    const falsePositiveDocs = [
      '---\nname: retries\ndescription: "API 요청은 최대 3회 재시도하고 5초 대기"\ntype: feedback\n---\nRetry 3 times with backoff. 4 attempts max.\n',
      '---\nname: threshold-rule\ndescription: "임계값 3회 이상 재발 시 훅 승격 후보 경고"\ntype: feedback\n---\n재발 3회 이상이면 경고한다. 3회 재발 시 검토. If recurred 3 times or >= 3 recurrences, warn.\n',
      '---\nname: zero-count\ndescription: "재발 0회 (안정)"\ntype: feedback\n---\n0회 재발, 0 recurrences, no recurrences.\n## 재발 이력\n- 없음\n',
      '---\nname: code-example\ndescription: "lint format note"\ntype: feedback\n---\nExample pattern: `5회 재발` or `recurred 8 times`.\n```md\n## 재발 이력\n- 1\n- 2\n- 3\n- 4\n9번째 재발\n```\n',
      '---\nname: regular-bullets\ndescription: "PR checklist"\ntype: feedback\n---\n## Rules\n- item 1\n- item 2\n- item 3\n- item 4\n- item 5\n',
    ];

    for (const raw of falsePositiveDocs) {
      const doc = parseMemoryDocument(raw, 'feedback_fp.md');
      const res = extractRecurrence(doc);
      assert.equal(res.count, 0, `false positive on ${doc.name}: ${JSON.stringify(res)}`);
    }
  });
});

describe('classifyGuard & checkGuardCoverage', () => {
  it('classifies branch rules and verifies coverage against guardrails presets', () => {
    const stageDoc = parseMemoryDocument(
      '---\nname: stage-commit\ndescription: "커밋 전 브랜치 미확인 → stage 직접 커밋·push (9번째 재발)"\ntype: feedback\n---\n보호 브랜치 stage 에서 직접 git commit 및 git push 금지.\n',
      'feedback_stage_commit.md',
    );
    const cls = classifyGuard(stageDoc);
    assert.equal(cls.kind, 'branch-rule');
    assert.deepEqual(cls.branches, ['stage']);
    assert.ok(cls.actions.includes('commit'));
    assert.ok(cls.actions.includes('push'));

    // No guardrails -> uncovered
    const noGuard = checkGuardCoverage(cls, { guardrails: null, settingsDenyBash: [] });
    assert.equal(noGuard.covered, false);
    assert.deepEqual(noGuard.uncovered.sort(), ['stage:commit', 'stage:push']);

    // light.json only guards main/prod -> stage still uncovered
    const light = JSON.parse(readFileSync(join(PRESETS, 'light.json'), 'utf8'));
    const lightCov = checkGuardCoverage(cls, { guardrails: light, settingsDenyBash: [] });
    assert.equal(lightCov.covered, false);
    assert.deepEqual(lightCov.uncovered.sort(), ['stage:commit', 'stage:push']);

    // strict.json guards stage commit=ask, push=ask -> covered
    const strict = JSON.parse(readFileSync(join(PRESETS, 'strict.json'), 'utf8'));
    const strictCov = checkGuardCoverage(cls, { guardrails: strict, settingsDenyBash: [] });
    assert.equal(strictCov.covered, true);
    assert.deepEqual(strictCov.uncovered, []);

    // toy.json has empty repos -> uncovered
    const toy = JSON.parse(readFileSync(join(PRESETS, 'toy.json'), 'utf8'));
    const toyCov = checkGuardCoverage(cls, { guardrails: toy, settingsDenyBash: [] });
    assert.equal(toyCov.covered, false);
  });

  it('classifies forbidden commands, ignores replacement commands, and checks guardrails + settings.json deny', () => {
    const cmdDoc = parseMemoryDocument(
      [
        '---',
        'name: no-full-pnpm-test',
        'description: "금지된 전체 테스트 실행 (`pnpm test` 인자 없음) — 3회 재발"',
        'type: feedback',
        '---',
        '`pnpm test` 전체 실행 금지. 대신 `vitest run src/foo.test.ts` 사용.',
      ].join('\n'),
      'feedback_pnpm_test.md',
    );
    const cls = classifyGuard(cmdDoc);
    assert.equal(cls.kind, 'forbidden-command');
    assert.deepEqual(cls.commands, ['pnpm test']);

    // Uncovered without config
    assert.equal(checkGuardCoverage(cls, { guardrails: null, settingsDenyBash: [] }).covered, false);

    // Covered by guardrails.json forbiddenCommands
    const withForbidden = checkGuardCoverage(cls, {
      guardrails: { version: 1, repos: {}, forbiddenCommands: ['pnpm test'] },
      settingsDenyBash: [],
    });
    assert.equal(withForbidden.covered, true);

    // Covered by .claude/settings.json permissions.deny Bash(pnpm test)
    const withSettings = checkGuardCoverage(cls, {
      guardrails: null,
      settingsDenyBash: ['pnpm test'],
    });
    assert.equal(withSettings.covered, true);
  });

  it('classifies non-mechanical feedback as text-only without false branch/command classification', () => {
    const textDoc = parseMemoryDocument(
      [
        '---',
        'name: no-db-mock',
        'description: "통합 테스트에서 DB 모킹 금지 (4회 재발)"',
        'type: feedback',
        '---',
        'The main reason is mock drift. Always use `prisma` test client in integration tests.',
      ].join('\n'),
      'feedback_no_db_mock.md',
    );
    const cls = classifyGuard(textDoc);
    assert.equal(cls.kind, 'text-only');
    assert.equal(cls.label, '표현 불가=텍스트 유지');
  });
});

describe('lintMemory end-to-end (filtering, threshold, metadata.type, auto-discovery, read-only)', () => {
  it('filters non-feedback/inactive/ignored files, respects threshold N, and never modifies files', () => {
    const scratch = makeScratch('harness-memlint-e2e-');
    try {
      const projectDir = join(scratch, 'project');
      const memDir = join(scratch, 'memory');
      mkdirSync(join(projectDir, '.claude', 'project-profile'), { recursive: true });
      mkdirSync(memDir, { recursive: true });

      // Copy strict preset (guards main & stage, NOT forbiddenCommands)
      copyFileSync(join(PRESETS, 'strict.json'), join(projectDir, '.claude', 'project-profile', 'guardrails.json'));

      const files = {
        // 1. Index file (must be skipped even with 9회 재발)
        'MEMORY.md': '- [stage](feedback_stage.md): 9회 재발\n',
        // 2. Non-feedback type (must be skipped)
        'project_incident.md': '---\nname: incident\ntype: project\n---\n9회 재발 기록.\n',
        // 3. Inactive feedback (must be skipped)
        'feedback_old.md': '---\nname: old\ntype: feedback\nstatus: deprecated\n---\n5회 재발\n',
        // 4. Human-acknowledged text-only (must be ignored)
        'feedback_ack.md': '---\nname: ack\ntype: feedback\nguard: text-only\n---\nPR 요약을 짧게 (6회 재발)\n',
        // 5. Below default threshold (2 < 3)
        'feedback_minor.md': '---\nname: minor\ntype: feedback\n---\n2회 재발한 사소한 스타일 메모\n',
        // 6. Covered by strict.json (stage commit/push -> covered!)
        'feedback_stage_covered.md': '---\nname: stage\ntype: feedback\n---\nstage 브랜치 직접 커밋·푸시 9번째 재발\n',
        // 7. Unguarded forbidden command (3x, nested metadata.type)
        'cmd_ban.md': '---\nname: ban-pnpm-test\ndescription: "전체 테스트 금지"\nmetadata:\n  type: feedback\n---\n`pnpm test` 실행 금지 (3회 재발)\n',
        // 8. Unguarded text-only (4x, filename fallback without type)
        'feedback_concise.md': '---\nname: concise\n---\n응답은 간결하게 (4회 재발)\n',
      };

      const snapshots = new Map();
      for (const [name, content] of Object.entries(files)) {
        const p = join(memDir, name);
        writeFileSync(p, content);
        snapshots.set(p, content);
      }

      // Default threshold = 3
      const res3 = lintMemory({ memoryDir: memDir, projectRoot: projectDir });
      assert.equal(res3.ok, true);
      assert.equal(res3.scanned, 5); // ack + minor + stage_covered + cmd_ban + concise
      assert.equal(res3.skipped, 3); // MEMORY.md + project_incident + feedback_old
      assert.equal(res3.ignored, 1); // feedback_ack
      assert.equal(res3.belowThreshold, 1); // feedback_minor
      assert.equal(res3.covered.length, 1);
      assert.equal(res3.covered[0].file, 'feedback_stage_covered.md');
      assert.equal(res3.candidates.length, 2);
      // Sorted descending by recurrences: concise (4) then cmd_ban (3)
      assert.equal(res3.candidates[0].file, 'feedback_concise.md');
      assert.equal(res3.candidates[0].hint, 'text-only');
      assert.equal(res3.candidates[1].file, 'cmd_ban.md');
      assert.equal(res3.candidates[1].hint, 'forbidden-command');
      assert.deepEqual(res3.candidates[1].uncovered, ['pnpm test']);

      // Higher threshold = 4 -> only feedback_concise remains
      const res4 = lintMemory({ memoryDir: memDir, projectRoot: projectDir, threshold: 4 });
      assert.equal(res4.ok, true);
      assert.equal(res4.candidates.length, 1);
      assert.equal(res4.candidates[0].file, 'feedback_concise.md');

      // Higher threshold = 5 -> 0 candidates (stage_covered is 9x but covered!)
      const res5 = lintMemory({ memoryDir: memDir, projectRoot: projectDir, threshold: 5 });
      assert.equal(res5.ok, true);
      assert.equal(res5.candidates.length, 0);
      assert.equal(res5.covered.length, 1);

      // Verify read-only: no file was altered
      for (const [p, before] of snapshots.entries()) {
        assert.equal(readFileSync(p, 'utf8'), before);
      }

      // Report formatting contains key sections and proposal-only notice
      const report = formatLintReport(res3).join('\n');
      assert.match(report, /\[WARN\] feedback_concise\.md — 4x recurrence/);
      assert.match(report, /\[WARN\] cmd_ban\.md — 3x recurrence/);
      assert.match(report, /forbidden-command \(금지 명령\)/);
      assert.match(report, /Proposals only — no files were modified/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('auto-discovers Claude native per-project memory dir (including symlinked brain memory)', () => {
    const scratch = makeScratch('harness-memlint-discover-');
    try {
      const projectDir = join(scratch, 'my.app');
      const claudeDir = join(scratch, 'claude-home');
      const brainMem = join(scratch, 'brain-store', 'my-app');
      mkdirSync(projectDir, { recursive: true });
      mkdirSync(brainMem, { recursive: true });
      writeFileSync(
        join(brainMem, 'feedback_main_merge.md'),
        '---\nname: no-main-merge\ntype: feedback\n---\nmain 브랜치 직접 머지 금지 (3회 재발)\n',
      );

      const key = projectMemoryKeys(projectDir)[0];
      const projectMemParent = join(claudeDir, 'projects', key);
      mkdirSync(projectMemParent, { recursive: true });
      symlinkSync(brainMem, join(projectMemParent, 'memory'));

      const discovered = discoverMemoryDir(projectDir, { claudeConfigDir: claudeDir });
      assert.equal(discovered, join(projectMemParent, 'memory'));

      const res = lintMemory({ projectRoot: projectDir, claudeConfigDir: claudeDir });
      assert.equal(res.ok, true);
      assert.equal(res.candidates.length, 1);
      assert.equal(res.candidates[0].hint, 'branch-rule');
      assert.deepEqual(res.candidates[0].uncovered, ['main:merge']);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('scripts/harness.mjs memory:lint CLI output and exit codes', () => {
  it('returns exit 1 on unguarded candidates, exit 0 with --warn-only or higher threshold, and exit 2 on invalid args', () => {
    const scratch = makeScratch('harness-memlint-cli-');
    try {
      const projectDir = join(scratch, 'proj');
      const memDir = join(scratch, 'mem');
      mkdirSync(projectDir, { recursive: true });
      mkdirSync(memDir, { recursive: true });

      writeFileSync(
        join(memDir, 'feedback_branch.md'),
        '---\nname: branch-check\ndescription: "커밋 전 브랜치 확인 (4회 재발)"\ntype: feedback\n---\nstage 브랜치 직접 커밋 금지.\n',
      );

      // Help -> exit 0
      const help = runCli(['memory:lint', '--help']);
      assert.equal(help.status, 0);
      assert.match(help.stdout, /Usage: harness memory:lint/);

      // Unguarded candidate -> exit 1
      const warn = runCli(['memory:lint', memDir, '--root', projectDir]);
      assert.equal(warn.status, 1, warn.stdout + warn.stderr);
      assert.match(warn.stdout, /\[WARN\] feedback_branch\.md — 4x recurrence/);
      assert.match(warn.stdout, /branch-rule \(브랜치 규약\)/);

      // --json still returns exit 1 when candidates exist
      const warnJson = runCli(['memory:lint', memDir, '--root', projectDir, '--json']);
      assert.equal(warnJson.status, 1);
      const parsed = JSON.parse(warnJson.stdout);
      assert.equal(parsed.candidates.length, 1);
      assert.equal(parsed.candidates[0].recurrences, 4);

      // --warn-only returns exit 0 even when candidates exist
      const advisory = runCli(['memory:lint', memDir, '--root', projectDir, '--warn-only']);
      assert.equal(advisory.status, 0, advisory.stdout + advisory.stderr);
      assert.match(advisory.stdout, /\[WARN\] feedback_branch\.md/);

      // --threshold 5 -> 0 candidates -> exit 0
      const cleanThreshold = runCli(['memory:lint', memDir, '--root', projectDir, '--threshold', '5']);
      assert.equal(cleanThreshold.status, 0, cleanThreshold.stdout + cleanThreshold.stderr);
      assert.match(cleanThreshold.stdout, /0 promotion candidate\(s\)/);

      // With strict guardrails -> covered -> exit 0
      const covered = runCli(['memory:lint', memDir, '--root', projectDir, '--guardrails', join(PRESETS, 'strict.json')]);
      assert.equal(covered.status, 0, covered.stdout + covered.stderr);
      assert.match(covered.stdout, /0 promotion candidate\(s\), 1 covered/);

      // Auto-discovery with no memory dir -> clean exit 0
      const emptyAuto = runCli(['memory:lint', '--root', projectDir], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: join(scratch, 'empty-claude') },
      });
      assert.equal(emptyAuto.status, 0, emptyAuto.stdout + emptyAuto.stderr);
      assert.match(emptyAuto.stdout, /no auto-memory directory found/);

      // Invalid threshold -> exit 2
      const badThreshold = runCli(['memory:lint', memDir, '--threshold', '0']);
      assert.equal(badThreshold.status, 2);
      assert.match(badThreshold.stderr, /positive integer/);

      // Missing explicit memory dir -> exit 2
      const missingDir = runCli(['memory:lint', join(scratch, 'does-not-exist')]);
      assert.equal(missingDir.status, 2);
      assert.match(missingDir.stderr, /Memory directory not found/);

      // Unknown option -> exit 2
      const unknownOpt = runCli(['memory:lint', '--bogus']);
      assert.equal(unknownOpt.status, 2);
      assert.match(unknownOpt.stderr, /Unknown option/);

      // Malformed guardrails file -> exit 2
      const badGuard = join(scratch, 'bad-guardrails.json');
      writeFileSync(badGuard, '{not-json');
      const malformed = runCli(['memory:lint', memDir, '--guardrails', badGuard]);
      assert.equal(malformed.status, 2);
      assert.match(malformed.stderr, /Invalid guardrails JSON/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
