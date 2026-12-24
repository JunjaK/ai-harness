// Unit tests for scripts/lib/semver-lite.mjs and scripts/lib/deps-latest.mjs.
// Run: node --test scripts/tests/deps-latest.test.mjs

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { choose, formatReport, lookup, validName } from '../lib/deps-latest.mjs';
import { compareVersions, diffType, parseVersion, satisfies, sortDescending } from '../lib/semver-lite.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T00:00:00Z');
const daysAgo = (d) => new Date(NOW - d * DAY).toISOString();

describe('semver-lite', () => {
  it('parses, compares, diffs, sorts, and evaluates npm ranges', () => {
    assert.deepEqual(parseVersion('1.2.3-rc.1'), { major: 1, minor: 2, patch: 3, pre: ['rc', '1'] });
    assert.equal(compareVersions('1.2.3', '1.2.3-rc.1'), 1);
    assert.equal(diffType('1.2.3', '2.0.0'), 'major');
    assert.equal(diffType('1.2.3', '1.3.0'), 'minor');
    assert.equal(diffType('1.2.3', '1.2.4'), 'patch');
    assert.deepEqual(sortDescending(['1.0.0', '2.1.0', '1.9.0', 'bad']), ['2.1.0', '1.9.0', '1.0.0']);
    assert.equal(satisfies('2.3.1', '^2.0.0'), true);
    assert.equal(satisfies('3.0.0', '^2.0.0'), false);
    assert.equal(satisfies('1.2.5', '~1.2.0'), true);
    assert.equal(satisfies('1.5.0', '1.0.0 - 2.0.0'), true);
    assert.equal(satisfies('1.0.0', 'workspace:*'), null);
  });
});

describe('deps-latest choose, lookup, and formatReport', () => {
  const baseDoc = {
    'dist-tags': { latest: '2.0.0' },
    repository: { url: 'git+https://github.com/example/pkg.git' },
    versions: {
      '1.0.0': {},
      '1.1.0': {},
      '1.2.0': {},
      '2.0.0': { peerDependencies: { react: '^19.0.0' } },
    },
    time: {
      '1.0.0': daysAgo(60),
      '1.1.0': daysAgo(10),
      '1.2.0': daysAgo(1), // inside 3-day cool-down
      '2.0.0': daysAgo(5), // inside 7-day major cool-down AND peer conflict with react 18
    },
  };

  it('enforces 3-day minor and 7-day major cool-down plus peer compatibility', () => {
    const project = {
      ranges: { foo: '^1.0.0', react: '^18.2.0' },
      installedOf: (name) => (name === 'foo' ? { name: 'foo', version: '1.0.0' } : name === 'react' ? { name: 'react', version: '18.2.0' } : null),
      packageFiles: () => [],
    };
    const r = choose({ name: 'foo', doc: baseDoc, project, now: NOW });
    assert.equal(r.latest?.version, '2.0.0');
    assert.equal(r.recommended?.version, '1.1.0');
    assert.ok(r.latest?.blockers.some((b) => b.kind === 'age' && b.text.includes('대기 7일')));
    assert.ok(r.latest?.blockers.some((b) => b.kind === 'peer' && b.text.includes('react')));
    const lines = formatReport(r).join('\n');
    assert.match(lines, /권장 1\.1\.0/);
    assert.match(lines, /최신을 권하지 않는 이유/);
  });

  it('surfaces security advisories and identifies a security fix inside cool-down', () => {
    const r = choose({
      name: 'foo',
      doc: baseDoc,
      project: null,
      current: '1.0.0',
      advisories: [{ severity: 'high', vulnerable_versions: '<1.2.0' }],
      now: NOW,
    });
    assert.equal(r.recommended?.version, '1.1.0');
    assert.equal(r.remaining.length, 1);
    assert.equal(r.fix?.version, '1.2.0');
    const lines = formatReport(r).join('\n');
    assert.match(lines, /보안 수정판 1\.2\.0/);
  });

  it('validates names and performs lookup via injectable fetch', async () => {
    assert.equal(validName('lodash'), true);
    assert.equal(validName('@tanstack/react-query'), true);
    assert.equal(validName('BAD NAME!'), false);

    const bad = await lookup('INVALID!');
    assert.ok('error' in bad);

    const mockFetch = async (url) => {
      if (url.includes('advisories')) return { ok: true, status: 200, json: async () => ({ foo: [] }) };
      return { ok: true, status: 200, json: async () => baseDoc };
    };
    const res = await lookup('foo', { current: '1.0.0', fetch: mockFetch, now: NOW });
    assert.equal('error' in res, false);
    if (!('error' in res) && !('alias' in res)) {
      assert.equal(res.recommended?.version, '1.1.0');
      assert.equal(res.releases, 'https://github.com/example/pkg');
    }
  });
});
