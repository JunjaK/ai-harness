// Minimal dependency-free semver parser, comparator, and npm range evaluator.
// Returns null for unparseable versions or ranges so callers treat them as unknown rather than passing.

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * @typedef {{ major: number, minor: number, patch: number, pre: string[] }} Version
 * @typedef {{ op: '>=' | '>' | '<' | '<=' | '=', version: Version }} Comparator
 */

/**
 * @param {string} text
 * @returns {Version | null}
 */
export function parseVersion(text) {
  const m = VERSION.exec(String(text).trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

/** @param {string} v */
export const isStable = (v) => parseVersion(v)?.pre.length === 0;

/**
 * @param {Version} a
 * @param {Version} b
 * @returns {-1 | 0 | 1}
 */
function compareParsed(a, b) {
  for (const key of /** @type {const} */ (['major', 'minor', 'patch'])) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.pre.length === 0 || b.pre.length === 0) return a.pre.length === b.pre.length ? 0 : a.pre.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1 | null}
 */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  return x && y ? compareParsed(x, y) : null;
}

/**
 * @param {string} from
 * @param {string} to
 * @returns {'major' | 'minor' | 'patch' | 'same' | null}
 */
export function diffType(from, to) {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b) return null;
  if (a.major !== b.major) return 'major';
  if (a.minor !== b.minor) return 'minor';
  if (a.patch !== b.patch || a.pre.join('.') !== b.pre.join('.')) return 'patch';
  return 'same';
}

/** @param {number} major @param {number} minor @param {number} patch @param {string[]} [pre] @returns {Version} */
const at = (major, minor, patch, pre = []) => ({ major, minor, patch, pre });

/**
 * Expand one range token (`^1.2.3`, `>=1.2`, `1.x`) into comparator predicates.
 * @param {string} token
 * @returns {Comparator[] | null}
 */
function expand(token) {
  const m = /^(\^|~>?|>=|<=|>|<|=)?(.*)$/.exec(token);
  if (!m) return null;
  const op = m[1] === '~>' ? '~' : (m[1] ?? '');
  const p = PARTIAL.exec(m[2]);
  if (!p) return null;
  const wild = (/** @type {string | undefined} */ s) => s === undefined || /^[xX*]$/.test(s);
  const pre = p[4] ? p[4].split('.') : [];
  if (wild(p[1])) return op === '<' || op === '>' ? null : [{ op: '>=', version: at(0, 0, 0) }];
  const major = Number(p[1]);
  const hasMinor = !wild(p[2]);
  const hasPatch = hasMinor && !wild(p[3]);
  const minor = hasMinor ? Number(p[2]) : 0;
  const patch = hasPatch ? Number(p[3]) : 0;
  const low = at(major, minor, patch, hasPatch ? pre : []);
  const next = !hasMinor ? at(major + 1, 0, 0) : !hasPatch ? at(major, minor + 1, 0) : null;
  switch (op) {
    case '^': {
      const high = major > 0 || !hasMinor ? at(major + 1, 0, 0) : minor > 0 || !hasPatch ? at(0, minor + 1, 0) : at(0, 0, patch + 1);
      return [{ op: '>=', version: low }, { op: '<', version: high }];
    }
    case '~':
      return [{ op: '>=', version: low }, { op: '<', version: hasMinor ? at(major, minor + 1, 0) : at(major + 1, 0, 0) }];
    case '>=':
      return [{ op: '>=', version: low }];
    case '>':
      return next ? [{ op: '>=', version: next }] : [{ op: '>', version: low }];
    case '<':
      return [{ op: '<', version: low }];
    case '<=':
      return next ? [{ op: '<', version: next }] : [{ op: '<=', version: low }];
    default:
      return next ? [{ op: '>=', version: low }, { op: '<', version: next }] : [{ op: '=', version: low }];
  }
}

/**
 * Parse an npm range expression (`||` union of space-separated comparator sets).
 * @param {string} range
 * @returns {Comparator[][] | null}
 */
export function parseRange(range) {
  if (typeof range !== 'string') return null;
  /** @type {Comparator[][]} */
  const sets = [];
  for (const raw of range.split('||')) {
    const part = raw.trim().replace(/(\^|~>?|>=|<=|>|<|=)\s+/g, '$1');
    if (part === '') {
      sets.push([{ op: '>=', version: at(0, 0, 0) }]);
      continue;
    }
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(part);
    const tokens = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : part.split(/\s+/);
    /** @type {Comparator[]} */
    const set = [];
    for (const token of tokens) {
      const comparators = expand(token);
      if (!comparators) return null;
      set.push(...comparators);
    }
    sets.push(set);
  }
  return sets.length > 0 ? sets : null;
}

/** @param {Version} v @param {Comparator} c */
function testComparator(v, c) {
  const order = compareParsed(v, c.version);
  if (c.op === '>=') return order >= 0;
  if (c.op === '>') return order > 0;
  if (c.op === '<') return order < 0;
  if (c.op === '<=') return order <= 0;
  return order === 0;
}

/**
 * Return whether `version` satisfies `range`, or null if either cannot be parsed.
 * @param {string} version
 * @param {string} range
 * @returns {boolean | null}
 */
export function satisfies(version, range) {
  const v = parseVersion(version);
  const sets = parseRange(range);
  if (!v || !sets) return null;
  return sets.some((set) => set.every((c) => testComparator(v, c)));
}

/**
 * Sort valid semver strings in descending order (highest first).
 * @param {string[]} versions
 */
export function sortDescending(versions) {
  return versions.filter((v) => parseVersion(v)).sort((a, b) => compareVersions(b, a) ?? 0);
}
