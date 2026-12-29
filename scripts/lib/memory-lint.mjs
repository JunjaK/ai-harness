// Memory lint: detect recurring feedback memories (>= N recurrences) without a matching mechanical guard.
// Brain-agnostic, zero-dependency, read-only (proposals only — never auto-promotes).

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { findGuardrailsConfig, globMatch, tokenize } from '../../hooks/lib/bash-judge.mjs';
import { parseFrontmatter } from './frontmatter.mjs';

export const DEFAULT_THRESHOLD = 3;

const SKIP_FILENAMES = new Set(['memory.md', 'index.md', 'readme.md', 'schema.md', 'log.md']);
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const INACTIVE_STATUSES = new Set(['deprecated', 'archived', 'resolved', 'superseded']);

const GUARD_LABELS = /** @type {const} */ ({
  'branch-rule': '브랜치 규약',
  'forbidden-command': '금지 명령',
  'text-only': '표현 불가=텍스트 유지',
});

const PROTECTED_BRANCH_NAMES = ['main', 'master', 'prod', 'prd', 'production', 'stage', 'staging', 'dev', 'develop'];
const KNOWN_BRANCH_RE = /\b(main|master|prod|prd|production|stage|staging|dev|develop)\b/gi;
const GLOB_BRANCH_RE = /\b((?:release|hotfix|deploy)\/[A-Za-z0-9_*.-]+)\b/g;
const NON_BRANCH_FOLLOW_RE = /^\s+(?:reason|cause|file|page|function|component|thread|loop|entry|point|issue|problem|goal|idea|purpose|difference|focus|section|body|content|server|env|mode|dependency|dependencies|tools?|build)\b/i;

const GIT_BRANCH_CONTEXT_RE = /(?:브랜치|커밋|푸시|머지|워크트리|보호\s*브랜치|운영\s*브랜치|배포\s*브랜치|강제\s*푸시|하드\s*리셋|\bgit\s+(?:commit|push|merge|rebase|checkout|switch|reset|branch|pull|cherry-pick)\b|\bgh\s+pr\s+merge\b|\bbranch(?:es)?\b|\bworktree\b|\bforce[- ]?push\b|\bpr\s+merge\b)/i;
const GENERIC_BRANCH_GUARD_RE = /(?:보호\s*브랜치|운영\s*브랜치|배포\s*브랜치|브랜치\s*(?:미?확인|체크|상태|보호|규약)|현재\s*브랜치|직접\s*(?:커밋|푸시|머지)|protected\s+branch|check\s+(?:the\s+)?branch|wrong\s+branch|direct\s+(?:commit|push|merge))/i;

const PROHIBITION_CUE_RE = /(?:금지|실행하지|실행\s*금지|돌리지|쓰지\s*마|사용\s*금지|호출\s*금지|차단|막아야|전체\s*테스트\s*실행|인자\s*없[이는]|do\s+not\s+run|don['’]?t\s+run|never\s+run|must\s+not\s+run|forbid(?:den)?|prohibit(?:ed)?|disallow(?:ed)?|avoid\s+running|ban(?:ned)?\s+command)/i;
const REPLACEMENT_CUE_RE = /(?:대신|대안|대체|권장|사용하[세라]|써야|instead|prefer|use\s+|recommended|run\s+`[^`]+`\s+instead)/i;

const CLI_BINARIES = new Set([
  'pnpm', 'npm', 'npx', 'bun', 'bunx', 'yarn', 'node',
  'python', 'python3', 'pytest', 'pip', 'uv',
  'cargo', 'go', 'make', 'gradle', 'mvn',
  'docker', 'kubectl', 'helm', 'terraform',
  'prisma', 'drizzle-kit', 'psql', 'mysql', 'mongosh', 'redis-cli',
  'rm', 'chmod', 'chown', 'dd', 'curl', 'wget',
  'aws', 'gcloud', 'az', 'gh', 'git',
  'vitest', 'jest', 'playwright', 'agent-browser',
  'eslint', 'tsc', 'biome', 'turbo', 'nx',
]);
const STANDALONE_BANNABLE = new Set(['agent-browser', 'pytest', 'vitest', 'jest']);

const PROSE_COMMAND_RE = /\b((?:pnpm|npm|bun|yarn)\s+(?:test|run\s+[A-Za-z0-9:_-]+|exec\s+[A-Za-z0-9:_-]+)|rm\s+-[A-Za-z]*r[A-Za-z]*f[A-Za-z]*|docker\s+compose\s+down(?:\s+-v)?|prisma\s+(?:migrate\s+reset|db\s+push)|kubectl\s+delete|terraform\s+destroy|cargo\s+test|go\s+test)\b/g;

// Threshold/conditional markers immediately before or after a recurrence number (false-positive guard)
const CONDITIONAL_BEFORE_RE = /(?:임계값|기준|최소|이상|초과|threshold|at\s+least|more\s+than|>=|<=|[<>]|\bif\s+(?:it\s+)?|\bwhen\s+)\s*[:=]?\s*$/i;
const CONDITIONAL_AFTER_RE = /^\s*(?:이상|이하|초과|미만|시(?:에|\s|$|[,.])|이면|하면|되면|경우|\+|or\s+more|and\s+above)/i;

// Recurrence count patterns (ordered/named; avoid generic retry/attempt/step counts)
const RECURRENCE_PATTERNS = [
  // Korean: 3회 재발, 9번째 재발, 4차 재발, 3회 반복, 3회 위반, 3번째 사고, 3회 누적
  /(\d+)\s*(?:회|번|번째|차)\s*(?:째\s*)?(?:재발|반복(?:\s*발생)?|위반|사고|누적)/g,
  // Korean keyword-first with colon/parens: 재발: 3회, 재발(4회), 재발 횟수: 5, 위반(3)
  /(?:재발|위반|사고)\s*(?:횟수|누적)?\s*[:(]\s*(?:총\s*)?(\d+)\s*(?:회|번|번째|차|건)?\s*\)?/g,
  // Korean keyword-first with unit: 재발 3회, 재발 누적 4회, 반복 3회, 누적 3회, 누적 4건
  /(?:재발(?:\s*누적)?|반복(?:\s*발생)?|위반|사고|누적)\s+(\d+)\s*(?:회|번|번째|차|건)/g,
  // Korean explicit count label: 재발 횟수 5
  /재발\s*횟수\s*[:=]?\s*(\d+)/g,
  // English: recurred 3 times / repeated 3 times / violated 3 times / occurred 3 times / recurred 4x
  /\b(?:recurred|repeated|violated|occurred)\s+(\d+)\s*(?:times?|x)\b/gi,
  // English: 3 recurrences / 4 violations / 3 incidents / 3 occurrences / 3x recurrences
  /\b(\d+)\s*(?:x\s*)?(?:recurrences?|violations?|incidents?|occurrences?)\b/gi,
  // English ordinal: 3rd recurrence / 4th violation / 2nd incident / 3rd occurrence
  /\b(\d+)(?:st|nd|rd|th)\s+(?:recurrence|violation|incident|occurrence)\b/gi,
  // English label: recurrence: 3 / recurrences: 4 / recurrence count: 5
  /\b(?:recurrence(?:\s+count)?|recurrences|violations|incidents)\s*[:=]\s*(\d+)\b/gi,
];

const HISTORY_HEADING_RE = /(?:재발|발생|위반|사고|반복)\s*(?:이력|기록|목록|사례|로그)|(?:recurrence|incident|violation|occurrence)s?\s*(?:history|log|list)\b/i;
const HISTORY_LABEL_RE = /^(?:\*\*|__)?\s*((?:(?:재발|발생|위반|사고|반복)\s*(?:이력|기록|목록|사례|로그)|(?:recurrence|incident|violation|occurrence)s?\s*(?:history|log|list)))\s*[:：]?\s*(?:\*\*|__)?\s*[:：]?\s*$/i;
const EMPTY_BULLET_RE = /^(?:없음|해당\s*없음|none|\(none\)|n\/a|-|—)$/i;

/** @param {string} p */
function safeRealpath(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
}

/**
 * Convert an absolute project path into candidate Claude Code project keys.
 * Matches `skills/brain-connect/template/setup.sh` (`[:\\/] -> -`) plus fallback replacing all non-[A-Za-z0-9-].
 * @param {string} projectPath
 * @returns {string[]}
 */
export function projectMemoryKeys(projectPath) {
  const keys = new Set();
  const normalized = projectPath.replace(/[\\/]+$/, '') || projectPath;
  keys.add(normalized.replace(/[:\\/]/g, '-'));
  keys.add(normalized.replace(/[^A-Za-z0-9-]/g, '-'));
  return [...keys];
}

/**
 * Auto-discover Claude Code's native per-project auto-memory directory (brain-agnostic).
 * Checks resolved path, git top-level, and primary checkout under `<claudeConfigDir>/projects/<key>/memory`.
 * @param {string} projectRoot
 * @param {{ claudeConfigDir?: string }} [options]
 * @returns {string | null}
 */
export function discoverMemoryDir(projectRoot, { claudeConfigDir } = {}) {
  const baseClaude = resolve(claudeConfigDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
  const projectsDir = join(baseClaude, 'projects');
  if (!existsSync(projectsDir)) return null;

  const candidates = new Set([resolve(projectRoot), safeRealpath(projectRoot)]);
  const top = spawnSync('git', ['-C', projectRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 3000 });
  if (top.status === 0 && top.stdout.trim()) {
    candidates.add(resolve(top.stdout.trim()));
    candidates.add(safeRealpath(top.stdout.trim()));
  }
  const common = spawnSync('git', ['-C', projectRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 3000 });
  if (common.status === 0 && common.stdout.trim()) {
    const primary = dirname(safeRealpath(common.stdout.trim()));
    candidates.add(primary);
  }

  for (const dir of candidates) {
    for (const key of projectMemoryKeys(dir)) {
      const memDir = join(projectsDir, key, 'memory');
      if (existsSync(memDir)) return memDir;
    }
  }
  return null;
}

/**
 * Strip fenced code blocks (preserving line count for heading parsing) and optionally inline code spans.
 * @param {string} text
 * @param {{ stripInline?: boolean }} [options]
 * @returns {string}
 */
export function stripCode(text, { stripInline = false } = {}) {
  let out = text.replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length));
  if (stripInline) {
    out = out.replace(/`[^`\n]+`/g, ' ');
  }
  return out;
}

/**
 * Parse a markdown memory file's frontmatter (including nested `metadata.type`).
 * @param {string} text
 * @param {string} filePath
 */
export function parseMemoryDocument(text, filePath) {
  const fm = parseFrontmatter(text);
  const fields = fm?.fields ?? {};
  const str = (/** @type {string} */ k) => (typeof fields[k] === 'string' ? fields[k].trim() : '');

  let type = str('type') || str('kind');
  if (!type && fm?.raw) {
    const metaMatch = /^metadata:\s*\r?\n((?:[ \t]+.+\r?\n?)*)/m.exec(fm.raw);
    if (metaMatch) {
      const nestedType = /^[ \t]+type:\s*["']?([A-Za-z0-9_-]+)["']?/m.exec(metaMatch[1]);
      if (nestedType) type = nestedType[1];
    }
  }

  let explicitRecurrences = null;
  for (const key of ['recurrences', 'recurrence_count', 'recurrenceCount', 'occurrences']) {
    const raw = str(key);
    if (/^\d+$/.test(raw)) {
      explicitRecurrences = Number(raw);
      break;
    }
  }

  return {
    filePath,
    name: str('name') || basename(filePath, '.md'),
    description: str('description'),
    type: type.toLowerCase(),
    status: str('status').toLowerCase(),
    lint: str('lint').toLowerCase(),
    guard: str('guard').toLowerCase(),
    explicitRecurrences,
    body: fm ? fm.body : text,
    hasFrontmatter: fm !== null,
  };
}

/**
 * Determine whether a parsed document is a feedback memory.
 * Non-feedback types (`user`, `project`, `reference`) and index files are always excluded.
 * @param {ReturnType<typeof parseMemoryDocument>} doc
 * @returns {boolean}
 */
export function isFeedbackMemory(doc) {
  const base = basename(doc.filePath).toLowerCase();
  if (SKIP_FILENAMES.has(base)) return false;
  if (doc.type) return doc.type === 'feedback';
  return /^feedback[_-]/.test(base);
}

/**
 * Extract explicit numeric recurrence counts from prose text, filtering out conditional/threshold rules.
 * @param {string} prose
 * @param {string} label
 * @returns {{ max: number, matches: string[] }}
 */
function extractExplicitFromProse(prose, label) {
  let max = 0;
  /** @type {string[]} */
  const matches = [];
  const seen = new Set();

  for (const line of prose.split(/\r?\n/)) {
    for (const pattern of RECURRENCE_PATTERNS) {
      pattern.lastIndex = 0;
      let m;
      while ((m = pattern.exec(line)) !== null) {
        const n = Number(m[1]);
        if (!Number.isInteger(n) || n <= 0 || n > 9999) continue;
        const before = line.slice(Math.max(0, m.index - 24), m.index);
        const after = line.slice(m.index + m[0].length, m.index + m[0].length + 24);
        if (CONDITIONAL_BEFORE_RE.test(before) || CONDITIONAL_AFTER_RE.test(after)) continue;
        if (n > max) max = n;
        const snippet = m[0].trim();
        const tag = `${label}: "${snippet}"`;
        if (!seen.has(tag)) {
          seen.add(tag);
          matches.push(tag);
        }
      }
    }
  }
  return { max, matches };
}

/**
 * Count top-level bullet or numbered items under recurrence/incident history sections.
 * Ignores nested sub-bullets and regular non-history bullet lists (e.g. `## How to apply`).
 * @param {string} body
 * @returns {{ count: number, sources: string[] }}
 */
export function countHistoryEntries(body) {
  const cleaned = stripCode(body, { stripInline: false });
  const lines = cleaned.split(/\r?\n/);

  let inSection = false;
  let sectionLevel = 0;
  let sectionTitle = '';
  /** @type {number | null} */
  let baseIndent = null;
  let currentCount = 0;
  let sawBullet = false;

  let maxCount = 0;
  /** @type {string[]} */
  const sources = [];

  const flush = () => {
    if (inSection && currentCount > 0) {
      if (currentCount > maxCount) maxCount = currentCount;
      sources.push(`history(${sectionTitle}): ${currentCount} entries`);
    }
    inSection = false;
    sectionLevel = 0;
    sectionTitle = '';
    baseIndent = null;
    currentCount = 0;
    sawBullet = false;
  };

  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].trim();
      if (inSection && (sectionLevel === 0 || level <= sectionLevel)) {
        flush();
      }
      if (!inSection && HISTORY_HEADING_RE.test(title)) {
        inSection = true;
        sectionLevel = level;
        sectionTitle = title;
      }
      continue;
    }

    const label = HISTORY_LABEL_RE.exec(line.trim());
    if (label) {
      flush();
      inSection = true;
      sectionLevel = 0;
      sectionTitle = label[1].trim();
      continue;
    }

    if (!inSection) continue;

    if (/^\s*---+\s*$/.test(line)) {
      flush();
      continue;
    }

    const bullet = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+?)\s*$/.exec(line);
    if (bullet) {
      const indent = bullet[1].length;
      const itemText = bullet[2].trim();
      if (EMPTY_BULLET_RE.test(itemText)) continue;
      if (baseIndent === null) baseIndent = indent;
      if (indent <= baseIndent) {
        currentCount += 1;
        sawBullet = true;
      }
      continue;
    }

    // For inline bold labels (no `#` level), a non-empty non-list paragraph after bullets ends the list
    if (sectionLevel === 0 && sawBullet && line.trim() !== '' && !/^\s{2,}/.test(line)) {
      flush();
    }
  }
  flush();

  return { count: maxCount, sources };
}

/**
 * Extract recurrence count and evidence sources from a parsed feedback memory.
 * @param {ReturnType<typeof parseMemoryDocument>} doc
 * @returns {{ count: number, sources: string[] }}
 */
export function extractRecurrence(doc) {
  /** @type {string[]} */
  const sources = [];
  let count = 0;

  if (doc.explicitRecurrences !== null && doc.explicitRecurrences > 0) {
    count = Math.max(count, doc.explicitRecurrences);
    sources.push(`frontmatter: recurrences=${doc.explicitRecurrences}`);
  }

  const descRes = extractExplicitFromProse(stripCode(doc.description, { stripInline: true }), 'description');
  if (descRes.max > 0) {
    count = Math.max(count, descRes.max);
    sources.push(...descRes.matches);
  }

  const bodyRes = extractExplicitFromProse(stripCode(doc.body, { stripInline: true }), 'body');
  if (bodyRes.max > 0) {
    count = Math.max(count, bodyRes.max);
    sources.push(...bodyRes.matches);
  }

  const histRes = countHistoryEntries(doc.body);
  if (histRes.count > 0) {
    count = Math.max(count, histRes.count);
    sources.push(...histRes.sources);
  }

  return { count, sources };
}

/**
 * Normalize a raw candidate shell command string into a clean literal prefix.
 * Drops trailing placeholder arguments like `<path>` or `...`.
 * @param {string} raw
 * @returns {string | null}
 */
function normalizeCommandPrefix(raw) {
  const cleaned = raw.trim().replace(/^\$\s+/, '');
  if (!cleaned || /[;&|\n]/.test(cleaned)) return null;
  const tokens = tokenize(cleaned);
  if (tokens.length === 0) return null;
  const bin = tokens[0];
  if (!CLI_BINARIES.has(bin)) return null;
  if (tokens.length === 1 && !STANDALONE_BANNABLE.has(bin)) return null;

  /** @type {string[]} */
  const kept = [bin];
  for (let i = 1; i < tokens.length && kept.length < 4; i += 1) {
    const t = tokens[i];
    if (/^[<[.]|^\$\{|^--$/.test(t) || t === '...') break;
    kept.push(t);
  }
  if (kept.length === 1 && !STANDALONE_BANNABLE.has(bin)) return null;
  return kept.join(' ');
}

/**
 * Extract forbidden-command candidates from backticks and prose, skipping positive replacement suggestions.
 * @param {string} text
 * @returns {string[]}
 */
function extractForbiddenCommands(text) {
  const noFences = stripCode(text, { stripInline: false });
  if (!PROHIBITION_CUE_RE.test(noFences)) return [];

  /** @type {Set<string>} */
  const found = new Set();

  // 1. Inline code spans (`pnpm test`, `rm -rf`, ...)
  const inlineRe = /`([^`\n]+)`/g;
  let m;
  while ((m = inlineRe.exec(noFences)) !== null) {
    const candidate = normalizeCommandPrefix(m[1]);
    if (!candidate) continue;
    // Skip git/gh branch-write commands (handled by branch-rule)
    if (/^(?:git\s+(?:commit|push|merge|rebase|checkout|switch|branch|pull|cherry-pick|reset)|gh\s+pr\s+merge)\b/.test(candidate)) {
      continue;
    }
    // Check immediate sentence/clause context to skip replacement examples ("대신 `pnpm test -- foo` 사용")
    const lineStart = noFences.lastIndexOf('\n', m.index) + 1;
    const lineEndIdx = noFences.indexOf('\n', m.index + m[0].length);
    const lineEnd = lineEndIdx === -1 ? noFences.length : lineEndIdx;
    const beforeInLine = noFences.slice(lineStart, m.index);
    const afterInLine = noFences.slice(m.index + m[0].length, lineEnd);
    const beforeClause = beforeInLine.split(/[.!?;]/).pop() ?? beforeInLine;
    const afterClause = afterInLine.split(/[.!?;]/)[0] ?? afterInLine;
    const clause = `${beforeClause} ${afterClause}`;
    if (REPLACEMENT_CUE_RE.test(clause) && !PROHIBITION_CUE_RE.test(clause)) continue;
    found.add(candidate);
  }

  // 2. Plain prose multi-word command patterns if backticks yielded none
  if (found.size === 0) {
    PROSE_COMMAND_RE.lastIndex = 0;
    let pm;
    while ((pm = PROSE_COMMAND_RE.exec(noFences)) !== null) {
      const candidate = normalizeCommandPrefix(pm[1]);
      if (candidate) found.add(candidate);
    }
  }

  return [...found];
}

/**
 * Classify what kind of guard can express a feedback memory and extract its targets.
 * @param {ReturnType<typeof parseMemoryDocument>} doc
 * @returns {{
 *   kind: 'branch-rule' | 'forbidden-command' | 'text-only',
 *   label: string,
 *   branches: string[],
 *   actions: string[],
 *   commands: string[],
 * }}
 */
export function classifyGuard(doc) {
  const combined = `${doc.name}\n${doc.description}\n${stripCode(doc.body, { stripInline: false })}`;

  // 1. Check branch-rule signals
  if (GIT_BRANCH_CONTEXT_RE.test(combined)) {
    /** @type {Set<string>} */
    const branches = new Set();
    KNOWN_BRANCH_RE.lastIndex = 0;
    let bm;
    while ((bm = KNOWN_BRANCH_RE.exec(combined)) !== null) {
      const after = combined.slice(bm.index + bm[0].length, bm.index + bm[0].length + 24);
      if (NON_BRANCH_FOLLOW_RE.test(after)) continue;
      branches.add(bm[1].toLowerCase());
    }
    GLOB_BRANCH_RE.lastIndex = 0;
    let gm;
    while ((gm = GLOB_BRANCH_RE.exec(combined)) !== null) {
      branches.add(gm[1]);
    }

    /** @type {Set<string>} */
    const actions = new Set();
    if (/(?:force[- ]?push|--force\b|-f\b[^\n]*push|push[^\n]*(?:-f\b|--force\b)|강제\s*푸시|포스\s*푸시)/i.test(combined)) {
      actions.add('forcePush');
    }
    if (/(?:reset\s+--hard|clean\s+-[A-Za-z]*f|하드\s*리셋)/i.test(combined)) {
      actions.add('destructive');
    }
    if (/(?:branch\s+-[dD]|push[^\n]*--delete|브랜치\s*삭제)/i.test(combined)) {
      actions.add('delete');
    }
    if (/(?:gh\s+pr\s+merge|pr\s*머지|\bmerge\b|머지)/i.test(combined)) {
      actions.add('merge');
    }
    if (/(?:git\s+push|\bpush\b|푸시)/i.test(combined) && !actions.has('forcePush')) {
      actions.add('push');
    }
    if (/(?:git\s+commit|\bcommit\b|커밋)/i.test(combined)) {
      actions.add('commit');
    }

    const isBranchRule =
      branches.size > 0 ||
      actions.has('forcePush') ||
      actions.has('destructive') ||
      actions.has('delete') ||
      (GENERIC_BRANCH_GUARD_RE.test(combined) && (actions.size > 0 || /브랜치|branch/i.test(combined)));

    if (isBranchRule) {
      const resolvedActions = actions.size > 0 ? [...actions] : ['commit', 'push'];
      return {
        kind: 'branch-rule',
        label: GUARD_LABELS['branch-rule'],
        branches: [...branches],
        actions: resolvedActions,
        commands: [],
      };
    }
  }

  // 2. Check forbidden-command signals
  const commands = extractForbiddenCommands(combined);
  if (commands.length > 0) {
    return {
      kind: 'forbidden-command',
      label: GUARD_LABELS['forbidden-command'],
      branches: [],
      actions: [],
      commands,
    };
  }

  // 3. Fallback: text-only (judgment call / non-mechanical rule)
  return {
    kind: 'text-only',
    label: GUARD_LABELS['text-only'],
    branches: [],
    actions: [],
    commands: [],
  };
}

/**
 * Load `.claude/project-profile/guardrails.json` and `.claude/settings*.json` `permissions.deny` Bash rules.
 * @param {string} projectRoot
 * @param {{ guardrailsPath?: string }} [options]
 * @returns {{
 *   ok: true,
 *   guardrailsPath: string | null,
 *   guardrails: any | null,
 *   settingsDenyBash: string[],
 * } | { ok: false, error: string }}
 */
export function loadProjectGuards(projectRoot, { guardrailsPath } = {}) {
  /** @type {string | null} */
  let resolvedGuardrails = null;
  if (guardrailsPath) {
    resolvedGuardrails = resolve(guardrailsPath);
    if (!existsSync(resolvedGuardrails)) {
      return { ok: false, error: `Guardrails file not found: ${resolvedGuardrails}` };
    }
  } else {
    const found = findGuardrailsConfig(projectRoot, projectRoot);
    if (found) resolvedGuardrails = found.config;
  }

  let guardrails = null;
  if (resolvedGuardrails) {
    try {
      guardrails = JSON.parse(readFileSync(resolvedGuardrails, 'utf8'));
    } catch (error) {
      return { ok: false, error: `Invalid guardrails JSON at ${resolvedGuardrails}: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!guardrails || typeof guardrails !== 'object' || guardrails.version !== 1 || !guardrails.repos || typeof guardrails.repos !== 'object') {
      return { ok: false, error: `Invalid guardrails schema at ${resolvedGuardrails}: expected version=1 and repos object` };
    }
  }

  /** @type {string[]} */
  const settingsDenyBash = [];
  for (const rel of ['.claude/settings.json', '.claude/settings.local.json']) {
    const p = join(projectRoot, rel);
    if (!existsSync(p)) continue;
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      const denyList = parsed?.permissions?.deny;
      if (!Array.isArray(denyList)) continue;
      for (const entry of denyList) {
        if (typeof entry !== 'string') continue;
        const m = /^Bash\((.+)\)$/.exec(entry.trim());
        if (!m) continue;
        const inner = m[1].replace(/[:\s]+\*$/, '').trim();
        if (inner) settingsDenyBash.push(inner);
      }
    } catch {
      // Ignore malformed optional settings files
    }
  }

  return { ok: true, guardrailsPath: resolvedGuardrails, guardrails, settingsDenyBash };
}

/**
 * Check whether a classified feedback memory is already protected by existing guardrails or settings deny rules.
 * @param {ReturnType<typeof classifyGuard>} classification
 * @param {{ guardrails: any | null, settingsDenyBash: string[] }} guards
 * @returns {{ covered: boolean, uncovered: string[], matchedRules: string[] }}
 */
export function checkGuardCoverage(classification, guards) {
  if (classification.kind === 'branch-rule') {
    /** @type {any[]} */
    const branchRules = [];
    const repos = guards.guardrails?.repos;
    if (repos && typeof repos === 'object') {
      for (const [repoKey, repoCfg] of Object.entries(repos)) {
        if (!Array.isArray(repoCfg?.branches)) continue;
        for (const rule of repoCfg.branches) {
          if (rule && typeof rule.pattern === 'string') {
            branchRules.push({ repoKey, ...rule });
          }
        }
      }
    }

    /** @type {string[]} */
    const uncovered = [];
    /** @type {string[]} */
    const matchedRules = [];

    if (classification.branches.length > 0) {
      for (const branch of classification.branches) {
        for (const action of classification.actions) {
          const hit = branchRules.find(
            (r) => globMatch(branch, r.pattern) && (r[action] === 'ask' || r[action] === 'deny'),
          );
          if (hit) {
            matchedRules.push(`${hit.repoKey}:${hit.pattern} ${action}=${hit[action]}`);
          } else {
            uncovered.push(`${branch}:${action}`);
          }
        }
      }
      return { covered: uncovered.length === 0, uncovered, matchedRules };
    }

    // Generic protected-branch or wildcard action rule (e.g. forcePush / destructive / "protected branch commit")
    for (const action of classification.actions) {
      const hit = branchRules.find((r) => {
        if (r[action] !== 'ask' && r[action] !== 'deny') return false;
        if (r.pattern === '*') return true;
        return PROTECTED_BRANCH_NAMES.some((b) => globMatch(b, r.pattern));
      });
      if (hit) {
        matchedRules.push(`${hit.repoKey}:${hit.pattern} ${action}=${hit[action]}`);
      } else {
        uncovered.push(`protected:${action}`);
      }
    }
    return { covered: uncovered.length === 0, uncovered, matchedRules };
  }

  if (classification.kind === 'forbidden-command') {
    const configured = [
      ...(Array.isArray(guards.guardrails?.forbiddenCommands) ? guards.guardrails.forbiddenCommands : []).map((c) => ({ source: 'guardrails.forbiddenCommands', raw: c, tokens: tokenize(c) })),
      ...guards.settingsDenyBash.map((c) => ({ source: 'settings.permissions.deny', raw: c, tokens: tokenize(c) })),
    ].filter((c) => c.tokens.length > 0);

    /** @type {string[]} */
    const uncovered = [];
    /** @type {string[]} */
    const matchedRules = [];

    for (const cmd of classification.commands) {
      const cmdTokens = tokenize(cmd);
      const hit = configured.find(
        (cfg) => cfg.tokens.length <= cmdTokens.length && cfg.tokens.every((tok, idx) => cmdTokens[idx] === tok),
      );
      if (hit) {
        matchedRules.push(`${hit.source}: "${hit.raw}"`);
      } else {
        uncovered.push(cmd);
      }
    }
    return { covered: classification.commands.length > 0 && uncovered.length === 0, uncovered, matchedRules };
  }

  return { covered: false, uncovered: ['text-only'], matchedRules: [] };
}

/**
 * Build an actionable, human-readable promotion suggestion for an unguarded candidate.
 * @param {ReturnType<typeof classifyGuard>} classification
 * @param {string[]} uncovered
 * @param {string | null} guardrailsPath
 * @returns {string}
 */
function buildSuggestion(classification, uncovered, guardrailsPath) {
  if (classification.kind === 'branch-rule') {
    const target = guardrailsPath ? '.claude/project-profile/guardrails.json' : '.claude/project-profile/guardrails.json (create via /team-init or copy a preset)';
    return `Add branch rule(s) for [${uncovered.join(', ')}] in ${target} under repos["."].branches with "ask" or "deny".`;
  }
  if (classification.kind === 'forbidden-command') {
    const quoted = uncovered.map((c) => JSON.stringify(c)).join(', ');
    return `Add ${quoted} to .claude/project-profile/guardrails.json ("forbiddenCommands") or .claude/settings.json ("permissions.deny": ["Bash(...)"]).`;
  }
  return 'Cannot be enforced by a Bash guardrail hook — keep as text, harden into CLAUDE.md, move up the `correct` ladder (design/types/lint/tests), or add `guard: text-only` in frontmatter to silence.';
}

/**
 * Recursively collect `.md` files under `dir` while preventing symlink cycles.
 * @param {string} dir
 * @param {Set<string>} [visited]
 * @returns {string[]}
 */
function collectMarkdownFiles(dir, visited = new Set()) {
  const real = safeRealpath(dir);
  if (visited.has(real)) return [];
  visited.add(real);

  /** @type {string[]} */
  const files = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectMarkdownFiles(full, visited));
    } else if (entry.isSymbolicLink()) {
      try {
        const targetReal = realpathSync.native(full);
        const st = statSync(targetReal);
        if (st.isDirectory()) files.push(...collectMarkdownFiles(full, visited));
        else if (st.isFile() && entry.name.endsWith('.md')) files.push(full);
      } catch {
        // Skip broken symlinks
      }
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(full);
    }
  }
  return files.sort();
}

/**
 * Lint feedback memory files for recurring patterns (`>= threshold`) lacking mechanical guards.
 * Read-only: never modifies any memory or guardrails file.
 * @param {{
 *   memoryDir?: string | null,
 *   projectRoot?: string,
 *   guardrailsPath?: string,
 *   claudeConfigDir?: string,
 *   threshold?: number,
 * }} [options]
 */
export function lintMemory({
  memoryDir,
  projectRoot = process.cwd(),
  guardrailsPath,
  claudeConfigDir,
  threshold = DEFAULT_THRESHOLD,
} = {}) {
  if (!Number.isInteger(threshold) || threshold < 1) {
    return { ok: false, error: `threshold must be a positive integer (got ${threshold})` };
  }

  const resolvedProject = resolve(projectRoot);
  const guardsRes = loadProjectGuards(resolvedProject, { guardrailsPath });
  if (!guardsRes.ok) return guardsRes;

  let targetMemoryDir = null;
  if (memoryDir !== undefined && memoryDir !== null) {
    targetMemoryDir = resolve(memoryDir);
    if (!existsSync(targetMemoryDir)) {
      return { ok: false, error: `Memory directory not found: ${targetMemoryDir}` };
    }
  } else {
    targetMemoryDir = discoverMemoryDir(resolvedProject, { claudeConfigDir });
  }

  /** @type {any[]} */
  const candidates = [];
  /** @type {any[]} */
  const covered = [];
  let scanned = 0;
  let skipped = 0;
  let ignored = 0;
  let belowThreshold = 0;

  if (targetMemoryDir) {
    const mdFiles = collectMarkdownFiles(targetMemoryDir);
    for (const file of mdFiles) {
      let text;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        skipped += 1;
        continue;
      }
      const doc = parseMemoryDocument(text, file);
      if (!isFeedbackMemory(doc)) {
        skipped += 1;
        continue;
      }
      if (INACTIVE_STATUSES.has(doc.status)) {
        skipped += 1;
        continue;
      }
      scanned += 1;

      if (doc.lint === 'ignore' || doc.lint === 'off' || doc.guard === 'text-only') {
        ignored += 1;
        continue;
      }

      const recurrence = extractRecurrence(doc);
      if (recurrence.count < threshold) {
        belowThreshold += 1;
        continue;
      }

      const classification = classifyGuard(doc);
      const coverage = checkGuardCoverage(classification, guardsRes);
      const relFile = relative(targetMemoryDir, file).replace(/\\/g, '/');

      const record = {
        file: relFile,
        absolutePath: file,
        name: doc.name,
        description: doc.description,
        recurrences: recurrence.count,
        sources: recurrence.sources,
        hint: classification.kind,
        hintLabel: classification.label,
        targets: {
          branches: classification.branches,
          actions: classification.actions,
          commands: classification.commands,
        },
      };

      if (coverage.covered) {
        covered.push({ ...record, matchedRules: coverage.matchedRules });
      } else {
        candidates.push({
          ...record,
          uncovered: coverage.uncovered,
          suggestion: buildSuggestion(classification, coverage.uncovered, guardsRes.guardrailsPath),
        });
      }
    }
  }

  // Sort candidates by highest recurrence count first, then filename
  candidates.sort((a, b) => b.recurrences - a.recurrences || a.file.localeCompare(b.file));
  covered.sort((a, b) => b.recurrences - a.recurrences || a.file.localeCompare(b.file));

  return {
    ok: true,
    memoryDir: targetMemoryDir,
    projectRoot: resolvedProject,
    guardrailsPath: guardsRes.guardrailsPath,
    threshold,
    scanned,
    skipped,
    ignored,
    belowThreshold,
    covered,
    candidates,
  };
}

/**
 * Format a `lintMemory()` result into human-readable CLI output lines.
 * @param {Extract<ReturnType<typeof lintMemory>, { ok: true }>} result
 * @returns {string[]}
 */
export function formatLintReport(result) {
  /** @type {string[]} */
  const lines = [];
  if (!result.memoryDir) {
    lines.push(`memory:lint: no auto-memory directory found for ${result.projectRoot} (0 files scanned, threshold >= ${result.threshold})`);
    return lines;
  }

  const summaryParts = [
    `${result.candidates.length} promotion candidate(s)`,
    `${result.covered.length} covered`,
    `${result.belowThreshold} below threshold`,
  ];
  if (result.ignored > 0) summaryParts.push(`${result.ignored} ignored`);
  lines.push(`memory:lint: ${result.scanned} feedback file(s) scanned in ${result.memoryDir} (threshold >= ${result.threshold}) — ${summaryParts.join(', ')}`);
  lines.push(`Guardrails: ${result.guardrailsPath ?? 'none (.claude/project-profile/guardrails.json not found)'}`);

  if (result.candidates.length === 0) {
    return lines;
  }

  for (const item of result.candidates) {
    lines.push('');
    lines.push(`[WARN] ${item.file} — ${item.recurrences}x recurrence (threshold ${result.threshold})`);
    if (item.description) lines.push(`  Description: ${item.description}`);
    if (item.sources.length > 0) lines.push(`  Evidence: ${item.sources.join(' | ')}`);
    const detail = item.hint === 'text-only' ? '' : ` — unguarded: ${item.uncovered.join(', ')}`;
    lines.push(`  Hint: ${item.hint} (${item.hintLabel})${detail}`);
    lines.push(`  Suggestion: ${item.suggestion}`);
  }

  lines.push('');
  lines.push('Note: Proposals only — no files were modified. Review each candidate and decide whether to promote.');
  return lines;
}
