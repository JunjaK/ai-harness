// npm registry version advisor: picks the highest compatible stable version past its cool-down period
// (3 days default, 7 days across major bumps), checking peer dependencies and security advisories.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { compareVersions, diffType, isStable, satisfies, sortDescending } from './semver-lite.mjs';

export const REGISTRY = 'https://registry.npmjs.org';
export const WAIT_DAYS = { major: 7, other: 3 };
export const DEFAULT_CACHE_DIR = join(tmpdir(), 'ai-harness-deps-cache');
export const DEFAULT_CACHE_TTL_MS = 6 * 3_600_000;
const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const DAY = 86_400_000;
const CANDIDATE_LIMIT = 300;
const SEVERITY_ORDER = ['critical', 'high', 'moderate', 'low'];
const SEVERITY_LABEL = { critical: '심각', high: '높음', moderate: '중간', low: '낮음' };
const MANAGERS = { pnpm: ['add', 'install', 'i', 'update', 'up'], npm: ['install', 'i', 'add'], yarn: ['add'], bun: ['add', 'install', 'i'] };
const INSTALL_VALUE_FLAGS = new Set(['--filter', '-F', '-C', '--dir', '--prefix', '--registry', '--workspace', '--cwd', '--tag']);

/**
 * @typedef {{ name?: string, version?: string, dependencies?: Record<string, string>, peerDependencies?: Record<string, string>, peerDependenciesMeta?: Record<string, { optional?: boolean }>, deprecated?: string }} PackageJson
 * @typedef {{ ranges: Record<string, string>, installedOf: (name: string) => PackageJson | null, packageFiles: () => string[] }} Project
 * @typedef {{ severity: string, vulnerable_versions: string, url?: string, title?: string }} Advisory
 * @typedef {{ kind: 'age' | 'peer', text: string }} Blocker
 * @typedef {{ version: string, age: number | null, wait: number, blockers: Blocker[], unknown: string[] }} Evaluation
 * @typedef {(url: string, init?: object) => Promise<{ ok: boolean, status: number, json: () => Promise<any> }>} Fetch
 */

/** @param {string} name */
export const validName = (name) => typeof name === 'string' && name.length <= 214 && NAME.test(name);

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Walk upward from `start` for up to 8 levels to find `relative`.
 * @param {string} start
 * @param {string} relative
 */
function findUp(start, relative) {
  let dir = start;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, relative))) return join(dir, relative);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** @param {string} dir */
export function packageRootOf(dir) {
  const file = findUp(dir, 'package.json');
  return file ? dirname(file) : null;
}

/** @param {string} dir */
function list(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Enumerate installed `package.json` paths (pnpm store if present, else node_modules).
 * @param {string} root
 * @returns {string[]}
 */
export function installedPackageFiles(root) {
  const store = findUp(root, join('node_modules', '.pnpm'));
  if (store) {
    return list(store).flatMap((entry) => {
      const m = /^(@[^+@]+\+[^@]+|[^@]+)@/.exec(entry);
      return m ? [join(store, entry, 'node_modules', m[1].replace('+', '/'), 'package.json')] : [];
    });
  }
  const base = findUp(root, 'node_modules');
  if (!base) return [];
  return list(base)
    .filter((entry) => !entry.startsWith('.'))
    .flatMap((entry) =>
      entry.startsWith('@')
        ? list(join(base, entry)).map((sub) => join(base, entry, sub, 'package.json'))
        : [join(base, entry, 'package.json')],
    );
}

/**
 * Read project dependency ranges and installed package resolver from `root/package.json`.
 * @param {string} root
 * @returns {Project | null}
 */
export function readProject(root) {
  const manifest = readJson(join(root, 'package.json'));
  if (!manifest || typeof manifest !== 'object') return null;
  const ranges = { ...manifest.optionalDependencies, ...manifest.devDependencies, ...manifest.dependencies };
  return {
    ranges,
    installedOf: (name) => (validName(name) ? readJson(join(root, 'node_modules', name, 'package.json')) : null),
    packageFiles: () => installedPackageFiles(root),
  };
}

/**
 * Find installed packages that declare a `peerDependencies` range on `name`.
 * @param {Project} project
 * @param {string} name
 */
export function reversePeers(project, name) {
  /** @type {Map<string, { by: string, byVersion: string, range: string }>} */
  const found = new Map();
  for (const file of project.packageFiles()) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!text.includes(`"${name}"`)) continue;
    /** @type {PackageJson | null} */
    let pkg = null;
    try {
      pkg = JSON.parse(text);
    } catch {
      continue;
    }
    const range = pkg?.peerDependencies?.[name];
    if (typeof range !== 'string' || !pkg?.name || pkg.name === name) continue;
    found.set(`${pkg.name}@${pkg.version}@${range}`, { by: pkg.name, byVersion: pkg.version ?? '?', range });
  }
  return [...found.values()];
}

/**
 * @param {string} url
 * @param {{ fetch: Fetch, timeout: number, init?: object }} o
 * @returns {Promise<{ ok: true, data: any } | { ok: false, reason: string }>}
 */
async function getJson(url, { fetch, timeout, init = {} }) {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return { ok: false, reason: response.status === 404 ? '레지스트리에 없는 이름' : `레지스트리 응답 ${response.status}` };
    return { ok: true, data: await response.json() };
  } catch (error) {
    return { ok: false, reason: `레지스트리에 닿지 못함(${error instanceof Error ? error.name : 'error'})` };
  }
}

/**
 * Query npm bulk advisories endpoint for known vulnerabilities on `name@version`.
 * Returns null if the lookup failed (distinct from empty array).
 * @param {string} name
 * @param {string} version
 * @param {{ fetch: Fetch, timeout: number, registry: string }} o
 * @returns {Promise<Advisory[] | null>}
 */
async function fetchAdvisories(name, version, { fetch, timeout, registry }) {
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [name]: [version] }) };
  const result = await getJson(`${registry}/-/npm/v1/security/advisories/bulk`, { fetch, timeout, init });
  if (!result.ok || !result.data || typeof result.data !== 'object') return null;
  const listData = result.data[name];
  return Array.isArray(listData) ? listData.filter((a) => a && typeof a.vulnerable_versions === 'string') : [];
}

/** @param {Advisory[]} advisories @param {string} version */
const affecting = (advisories, version) => advisories.filter((a) => satisfies(version, a.vulnerable_versions) === true);

/** @param {Advisory[]} advisories */
export function severityCounts(advisories) {
  const known = SEVERITY_ORDER.filter((s) => advisories.some((a) => a.severity === s));
  const parts = known.map((s) => `${SEVERITY_LABEL[/** @type {keyof typeof SEVERITY_LABEL} */ (s)]} ${advisories.filter((a) => a.severity === s).length}`);
  const other = advisories.filter((a) => !SEVERITY_ORDER.includes(a.severity)).length;
  return [...parts, ...(other > 0 ? [`기타 ${other}`] : [])].join(' · ');
}

/** @param {unknown} repository */
function repositoryUrl(repository) {
  const raw = typeof repository === 'string' ? repository : /** @type {{ url?: unknown }} */ (repository)?.url;
  const m = typeof raw === 'string' ? /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/].*)?$/.exec(raw) : null;
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

/**
 * Offline selection logic: choose the highest compatible version past its cool-down period.
 * @param {{ name: string, doc: any, project: Project | null, current?: string | null, advisories?: Advisory[] | null, now?: number }} o
 */
export function choose({ name, doc, project, current, advisories = null, now = Date.now() }) {
  const versions = doc?.versions && typeof doc.versions === 'object' ? doc.versions : {};
  const time = doc?.time && typeof doc.time === 'object' ? doc.time : {};
  const stable = sortDescending(Object.keys(versions).filter((v) => isStable(v) && !versions[v]?.deprecated));
  const tagged = doc?.['dist-tags']?.latest;
  const latest = typeof tagged === 'string' && isStable(tagged) ? tagged : (stable[0] ?? null);
  const installed = current ?? project?.installedOf(name)?.version ?? null;
  const peers = project ? reversePeers(project, name) : [];

  /** @param {string} version @returns {Evaluation} */
  const evaluate = (version) => {
    const published = Date.parse(time[version]);
    const age = Number.isFinite(published) ? Math.floor((now - published) / DAY) : null;
    const wait = installed && diffType(installed, version) === 'major' ? WAIT_DAYS.major : WAIT_DAYS.other;
    /** @type {Blocker[]} */
    const blockers = [];
    /** @type {string[]} */
    const unknown = [];
    if (age === null) unknown.push('배포일을 읽지 못함');
    else if (age < wait) blockers.push({ kind: 'age', text: `나온 지 ${age}일(대기 ${wait}일)` });
    const meta = /** @type {PackageJson} */ (versions[version] ?? {});
    for (const peer of peers) {
      if (meta.dependencies?.[peer.by]) continue;
      const ok = satisfies(version, peer.range);
      if (ok === false) blockers.push({ kind: 'peer', text: `${peer.by} ${peer.byVersion}이 ${name} \`${peer.range}\`만 받음` });
      else if (ok === null) unknown.push(`${peer.by}의 범위 \`${peer.range}\`를 해석하지 못함`);
    }
    for (const [peer, range] of Object.entries(meta.peerDependencies ?? {})) {
      const have = project?.installedOf(peer)?.version;
      if (!have || meta.peerDependenciesMeta?.[peer]?.optional) continue;
      const ok = satisfies(have, range);
      if (ok === false) blockers.push({ kind: 'peer', text: `${peer} \`${range}\` 필요(지금 ${have})` });
      else if (ok === null) unknown.push(`${peer}의 범위 \`${range}\`를 해석하지 못함`);
    }
    return { version, age, wait, blockers, unknown };
  };

  const candidates = latest ? stable.filter((v) => (compareVersions(v, latest) ?? 1) <= 0).slice(0, CANDIDATE_LIMIT) : [];
  const evaluated = candidates.map(evaluate);
  const best = evaluated.find((e) => e.blockers.length === 0) ?? null;
  const keep = Boolean(installed && best && (compareVersions(best.version, installed) ?? 0) < 0);
  const recommended = keep && installed ? evaluate(installed) : best;

  const known = advisories ?? [];
  const remaining = recommended ? affecting(known, recommended.version) : known;
  const fix =
    remaining.length > 0
      ? ([...evaluated].reverse().find(
          (e) =>
            (!recommended || (compareVersions(e.version, recommended.version) ?? 0) > 0) &&
            e.blockers.every((b) => b.kind === 'age') &&
            affecting(known, e.version).length === 0,
        ) ?? null)
      : null;

  return {
    name,
    installed,
    declared: project?.ranges[name] ?? null,
    latest: latest ? evaluate(latest) : null,
    recommended,
    best,
    keep,
    jump: installed && recommended ? diffType(installed, recommended.version) : null,
    advisories,
    remaining,
    fix,
    releases: repositoryUrl(doc?.repository),
  };
}

/**
 * Compute cache file path for a package name inside `cacheDir`.
 * @param {string} cacheDir
 * @param {string} name
 */
export function cacheFilePath(cacheDir, name) {
  return join(cacheDir, `${encodeURIComponent(name)}.json`);
}

/**
 * Read a cached registry document if present and younger than `ttlMs`.
 * @param {string} cacheDir
 * @param {string} name
 * @param {{ now?: number, ttlMs?: number }} [o]
 * @returns {any | null}
 */
export function readCachedDoc(cacheDir, name, { now = Date.now(), ttlMs = DEFAULT_CACHE_TTL_MS } = {}) {
  const entry = readJson(cacheFilePath(cacheDir, name));
  if (!entry || typeof entry !== 'object' || typeof entry.fetchedAt !== 'number' || !entry.doc) return null;
  if (now - entry.fetchedAt > ttlMs) return null;
  return entry.doc;
}

/**
 * Persist a minimal registry document (versions/time/dist-tags/repository) atomically to `cacheDir`.
 * @param {string} cacheDir
 * @param {string} name
 * @param {any} doc
 * @param {number} [now]
 */
export function writeCachedDoc(cacheDir, name, doc, now = Date.now()) {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const file = cacheFilePath(cacheDir, name);
    const tmp = `${file}.${process.pid}.tmp`;
    const slim = {
      'dist-tags': doc?.['dist-tags'],
      repository: doc?.repository,
      time: doc?.time,
      versions: doc?.versions,
    };
    writeFileSync(tmp, JSON.stringify({ fetchedAt: now, doc: slim }));
    renameSync(tmp, file);
  } catch {
    // Cache writes are best-effort and never fail a lookup
  }
}

/**
 * Look up a package on the npm registry (or local cache) and compute the recommended version.
 * @param {string} name
 * @param {{ root?: string, current?: string | null, fetch?: Fetch, now?: number, timeout?: number, registry?: string, cacheDir?: string | null, cacheTtlMs?: number, cacheOnly?: boolean }} [o]
 */
export async function lookup(
  name,
  {
    root,
    current,
    fetch = /** @type {Fetch} */ (globalThis.fetch),
    now = Date.now(),
    timeout = 8000,
    registry = REGISTRY,
    cacheDir = null,
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    cacheOnly = false,
  } = {},
) {
  if (!validName(name)) return { name, error: 'npm 패키지 이름 형식이 아님' };
  const project = root ? readProject(root) : null;
  const real = project?.installedOf(name) ?? null;
  const declared = project?.ranges[name];
  if ((typeof declared === 'string' && declared.startsWith('npm:')) || (real?.name && real.name !== name)) {
    return { name, alias: { target: real?.name ?? String(declared).slice(4).replace(/@[^@]*$/, ''), version: real?.version ?? null } };
  }
  const cached = cacheDir ? readCachedDoc(cacheDir, name, { now, ttlMs: cacheTtlMs }) : null;
  let doc = cached;
  if (!doc) {
    if (cacheOnly) return { name, error: '로컬 캐시에 없음' };
    const found = await getJson(`${registry}/${name.replace('/', '%2F')}`, { fetch, timeout });
    if (!found.ok) return { name, error: found.reason };
    doc = found.data;
    if (cacheDir) writeCachedDoc(cacheDir, name, doc, now);
  }
  const installed = current ?? project?.installedOf(name)?.version ?? null;
  const advisories = installed && !cacheOnly ? await fetchAdvisories(name, installed, { fetch, timeout, registry }) : [];
  return choose({ name, doc, project, current: installed, advisories, now });
}

/** @param {Evaluation} e */
const aged = (e) => (e.age === null ? '배포일 미확인' : `나온 지 ${e.age}일`);

/** @param {Blocker[]} blockers */
function reasons(blockers) {
  const shown = blockers.slice(0, 4).map((b) => b.text);
  return blockers.length > shown.length ? `${shown.join(' / ')} 외 ${blockers.length - shown.length}건` : shown.join(' / ');
}

/**
 * Format a lookup result into human- and agent-readable summary lines.
 * @param {Awaited<ReturnType<typeof lookup>>} result
 * @returns {string[]}
 */
export function formatReport(result) {
  if ('error' in result) return [`${result.name}: 판정 불가 — ${result.error}`];
  if ('alias' in result) {
    return [`${result.name}: 별칭으로 설치됨(실제 ${result.alias.target}${result.alias.version ? ` ${result.alias.version}` : ''}) — 실제 이름으로 조회하세요`];
  }
  const { name, installed, declared, latest, recommended } = result;
  if (!latest) return [`${name}: 판정 불가 — 정식 버전이 없음`];
  const nowText = installed ? `지금 ${installed}` : declared ? `지금 미설치(package.json \`${declared}\`)` : '지금 없음';
  const pick = !recommended
    ? '권장할 버전 없음'
    : result.keep
      ? '지금 버전 유지'
      : `권장 ${recommended.version}${recommended.version === latest.version ? '(최신)' : `(${aged(recommended)})`}`;
  const lines = [`${name}: ${nowText} · 최신 ${latest.version}(${aged(latest)}) · ${pick}`];
  if ((!recommended || recommended.version !== latest.version) && latest.blockers.length > 0) {
    lines.push(`  - 최신을 권하지 않는 이유: ${reasons(latest.blockers)}`);
  }
  const unknown = [...new Set([...(recommended?.unknown ?? []), ...latest.unknown])];
  if (unknown.length > 0) lines.push(`  - 확인하지 못한 것: ${unknown.join(' / ')}`);
  if (result.advisories === null) lines.push('  - 지금 버전의 취약점: 조회하지 못함');
  else if (result.advisories.length > 0) {
    const after = result.remaining.length === 0 ? '권장 버전에서 모두 해소' : `권장 버전에도 ${result.remaining.length}건 남음`;
    lines.push(`  - 지금 버전의 알려진 취약점: ${severityCounts(result.advisories)} → ${after}`);
  }
  if (result.fix) {
    lines.push(`  - 보안 수정판 ${result.fix.version}(${aged(result.fix)}, 대기 ${result.fix.wait}일): 대기 예외 후보 — 사용자가 직접 결정`);
  } else if (result.remaining.length > 0) {
    lines.push('  - 취약점을 모두 고친 호환 버전을 찾지 못함: 막는 패키지부터 올려야 하는지 확인하세요');
  }
  if (result.jump === 'major' && recommended) {
    lines.push(`  - major가 바뀝니다: 올리기 전에 릴리스 글·마이그레이션 가이드를 읽으세요${result.releases ? ` ${result.releases}/releases` : ''}`);
  }
  return lines;
}

/**
 * Extract explicitly named npm packages from shell install commands (`pnpm add`, `npm install`, `yarn add`, `bun add`).
 * @param {string} command
 * @returns {{ name: string, spec: string | null }[]}
 */
export function findInstalls(command) {
  /** @type {Map<string, string | null>} */
  const found = new Map();
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const tokens = segment.trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, ''));
    const at = tokens.findIndex((t) => Object.hasOwn(MANAGERS, t));
    if (at === -1) continue;
    const verbs = MANAGERS[/** @type {keyof typeof MANAGERS} */ (tokens[at])];
    const verb = tokens.findIndex((t, i) => i > at && verbs.includes(t));
    if (verb === -1) continue;
    for (let i = verb + 1; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (INSTALL_VALUE_FLAGS.has(token)) {
        i += 1;
        continue;
      }
      if (token.startsWith('-') || token === '') continue;
      const cut = token.lastIndexOf('@');
      const name = cut > 0 ? token.slice(0, cut) : token;
      const spec = cut > 0 ? token.slice(cut + 1) : null;
      if (validName(name) && (spec === null || !/[:/]/.test(spec))) found.set(name, spec);
    }
  }
  return [...found].map(([name, spec]) => ({ name, spec }));
}

/**
 * Build a concise non-blocking advisory when an installed version violates cool-down, trails a major bump, or has advisories.
 * @param {Awaited<ReturnType<typeof lookup>>} result
 * @returns {string | null}
 */
export function installNotice(result) {
  if ('error' in result || 'alias' in result || !result.installed || !result.latest) return null;
  const { installed, recommended, best, latest } = result;
  const tooNew = Boolean(best && (compareVersions(installed, best.version) ?? 0) > 0);
  const behind = Boolean(recommended && (compareVersions(installed, recommended.version) ?? 0) < 0 && result.jump === 'major');
  const vulnerable = (result.advisories ?? []).length > 0;
  if (!tooNew && !behind && !vulnerable) return null;
  const parts = [`${result.name} ${installed}을 설치했습니다`];
  if (tooNew) {
    const self = latest.version === installed ? latest : null;
    parts.push(`권장은 ${best?.version}입니다${self && self.blockers.length > 0 ? `(${reasons(self.blockers)})` : ''}`);
  }
  if (behind) parts.push(`최신은 ${latest.version}이고 호환되는 권장은 ${recommended?.version}입니다`);
  if (vulnerable) parts.push(`이 버전에 알려진 취약점이 있습니다(${severityCounts(result.advisories ?? [])})`);
  return `${parts.join('. ')}. \`harness.mjs deps:latest ${result.name}\`로 이유를 확인하세요`;
}
