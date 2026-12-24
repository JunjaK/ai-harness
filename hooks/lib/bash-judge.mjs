// Unified zero-dependency Node.js Bash guardrails judge for Claude, Codex, Antigravity, and mcp/gate.mjs.
// Evaluates forbiddenCommands + branch/repo rules from `.claude/project-profile/guardrails.json`.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { agyPreToolOutput } from './agy-io.mjs';
import { memoGit } from './git-memo.mjs';

const VALID_DECISIONS = new Set(['allow', 'ask', 'deny']);
const ACTION_KEYS = ['commit', 'push', 'merge', 'forcePush', 'delete', 'destructive'];
const STRICT_ACTIONS = new Set(['forcePush', 'delete', 'delete_local', 'destructive']);
const HIGH_BRANCH_RE = /^(main|master|prod|prd|production)$/i;
const WORD_GIT_GH = /(^|[^A-Za-z0-9_-])(git|gh)([^A-Za-z0-9_-]|$)/;
const WRAPPERS = new Set([
  'env', 'command', 'exec', 'nohup', 'time', 'sudo', 'xargs',
  'timeout', 'nice', 'ionice', 'stdbuf', 'setsid', 'doas',
  'chronic', 'caffeinate',
]);

const COMMIT_RE = /(^|[^A-Za-z0-9_-])(commit|merge|rebase|cherry-pick|revert|am|pull)([^A-Za-z0-9_-]|$)/;
const PUSH_RE = /(^|[^A-Za-z0-9_-])push([^A-Za-z0-9_-]|$)/;
const FORCE_FLAG_RE = /(^|[^A-Za-z0-9_-])(-f|--force|--force-with-lease|--force-if-includes)([^A-Za-z0-9_-]|$)|push(\s+[^;&|]*)?\s+\+/;
const PUSH_DEL_RE = /(^|[^A-Za-z0-9_-])(-d|--delete)([^A-Za-z0-9_-]|$)|push(\s+[^;&|]*)?\s+:[^\s"']/;
const BRANCH_DEL_RE = /branch(\s+[^;&|]*)?\s+(-d|-D|--delete)([^A-Za-z0-9_-]|$)/;
const DESTRUCTIVE_RE = /reset(\s+[^;&|]*)?\s+--hard([^A-Za-z0-9_-]|$)|clean(\s+[^;&|]*)?\s+(-[A-Za-z]*f|--force)([^A-Za-z0-9_-]|$)/;

const SHELL_WRAP_RE = /(^|[;&|\s])([^\s;&|]*\/)?(bash|sh|zsh|dash|ksh)\s+(-[A-Za-z]*c|--command)(\s|$)/;
const EVAL_XARGS_RE = /(^|[;&|\s])(eval|xargs)(\s|$)/;
const SUBSHELL_NOSQ_RE = /\$\(|`|<\(/;
const SUBSHELL_NOQ_RE = /(^|[;&|\s])[({]/;

/** @typedef {'allow' | 'ask' | 'deny'} Decision */
/** @typedef {{ decision: 'ask' | 'deny', reason: string, strict: boolean }} Verdict */

/** @param {string} p */
function canonDir(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * Run a git command with memoization when safe.
 * @param {string} dir
 * @param {string[]} args
 * @returns {string | null}
 */
function runGitMemo(dir, args) {
  return memoGit(dir, args, () => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 5000 });
    if (r.error && /** @type {NodeJS.ErrnoException} */ (r.error).code === 'ETIMEDOUT') return undefined;
    return r.status === 0 ? r.stdout.trim() : null;
  });
}

/** @param {string} dir */
function gitCommonDir(dir) {
  const raw = runGitMemo(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return raw ? canonDir(raw) : null;
}

/** @param {string} dir */
function gitTopLevel(dir) {
  const raw = runGitMemo(dir, ['rev-parse', '--show-toplevel']);
  return raw ? canonDir(raw) : null;
}

/** @param {string} dir */
function gitCurrentBranch(dir) {
  return runGitMemo(dir, ['branch', '--show-current']) ?? '';
}

/** @param {string} dir @param {string} branch */
function gitBranchExists(dir, branch) {
  return runGitMemo(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]) !== null;
}

/**
 * Locate `.claude/project-profile/guardrails.json` from projectDir, ancestors of cwd, or primary checkout.
 * @param {string} cwd
 * @param {string} [projectDir]
 * @returns {{ project: string, config: string } | null}
 */
export function findGuardrailsConfig(cwd, projectDir = '') {
  const rel = join('.claude', 'project-profile', 'guardrails.json');
  if (projectDir) {
    const direct = join(projectDir, rel);
    if (existsSync(direct)) return { project: canonDir(projectDir) ?? resolve(projectDir), config: direct };
  }
  let dir = canonDir(cwd) ?? resolve(cwd);
  for (;;) {
    const candidate = join(dir, rel);
    if (existsSync(candidate)) return { project: dir, config: candidate };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const common = gitCommonDir(cwd);
  if (common) {
    const primary = dirname(common);
    const candidate = join(primary, rel);
    if (existsSync(candidate)) return { project: primary, config: candidate };
  }
  return null;
}

/**
 * Match a branch name against a bash-style glob pattern (`*`, `?`, `[...]`).
 * @param {string} value
 * @param {string} pattern
 * @returns {boolean}
 */
export function globMatch(value, pattern) {
  let re = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      re += '.*';
    } else if (ch === '?') {
      re += '.';
    } else if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close === -1) {
        re += '\\[';
      } else {
        let cls = pattern.slice(i + 1, close);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        re += `[${cls}]`;
        i = close;
      }
    } else {
      re += ch.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  re += '$';
  try {
    return new RegExp(re).test(value);
  } catch {
    return value === pattern;
  }
}

/**
 * Quote-aware split into shell segments on `;`, `&&`, `||`, `|`, `&`, and newlines.
 * Redirections (`2>&1`, `&>`, `>&2`) are preserved inside their segment.
 * @param {string} s
 * @returns {string[]}
 */
export function splitCmd(s) {
  /** @type {string[]} */
  const segs = [];
  let q = '';
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      cur += c;
      if (q === '"' && c === '\\' && i + 1 < s.length) {
        cur += s[i + 1];
        i += 1;
        continue;
      }
      if (c === q) q = '';
      continue;
    }
    const nxt = s[i + 1] ?? '';
    const prv = i > 0 ? s[i - 1] : '';
    if (c === "'" || c === '"') {
      q = c;
      cur += c;
    } else if (c === '\\') {
      cur += c + nxt;
      i += 1;
    } else if (c === ';' || c === '\n') {
      segs.push(cur);
      cur = '';
    } else if (c === '&') {
      if (prv === '>' || prv === '<' || nxt === '>') {
        cur += c;
      } else {
        segs.push(cur);
        cur = '';
        if (nxt === '&') i += 1;
      }
    } else if (c === '|') {
      segs.push(cur);
      cur = '';
      if (nxt === '|' || nxt === '&') i += 1;
    } else {
      cur += c;
    }
  }
  segs.push(cur);
  return segs;
}

/**
 * Tokenize one shell segment, stripping quotes and handling escapes.
 * @param {string} s
 * @returns {string[]}
 */
export function tokenize(s) {
  /** @type {string[]} */
  const tok = [];
  let q = '';
  let cur = '';
  let have = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      if (c === q) {
        q = '';
      } else if (q === '"' && c === '\\' && i + 1 < s.length) {
        i += 1;
        cur += s[i];
      } else {
        cur += c;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      have = true;
    } else if (c === '\\') {
      if (i + 1 < s.length) {
        i += 1;
        cur += s[i];
      }
      have = true;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      if (have) {
        tok.push(cur);
        cur = '';
        have = false;
      }
    } else {
      cur += c;
      have = true;
    }
  }
  if (have) tok.push(cur);
  return tok;
}

/**
 * Tokenize one shell segment while keeping raw quote characters on each token (for forbiddenCommands).
 * Throws on unclosed quotes so callers can fail closed.
 * @param {string} s
 * @returns {string[]}
 */
function rawShellWords(s) {
  /** @type {string[]} */
  const words = [];
  let q = '';
  let cur = '';
  let have = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      cur += c;
      if (q === '"' && c === '\\' && i + 1 < s.length) {
        i += 1;
        cur += s[i];
      } else if (c === q) {
        q = '';
      }
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      cur += c;
      have = true;
    } else if (c === '\\') {
      cur += c;
      if (i + 1 < s.length) {
        i += 1;
        cur += s[i];
      }
      have = true;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      if (have) {
        words.push(cur);
        cur = '';
        have = false;
      }
    } else {
      cur += c;
      have = true;
    }
  }
  if (q) throw new Error('unclosed quote');
  if (have) words.push(cur);
  return words;
}

/** @param {string} word */
function unquoteWord(word) {
  const parts = tokenize(word);
  return parts.length === 1 ? parts[0] : word;
}

/**
 * Extract backtick and `$(...)` subcommands outside single quotes (including inside double quotes).
 * @param {string} command
 * @returns {string[]}
 */
export function executableSubcommands(command) {
  /** @type {string[]} */
  const nested = [];
  let quote = '';
  let index = 0;
  while (index < command.length) {
    const ch = command[index];
    if (ch === '\\' && quote !== "'") {
      index += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (!quote) quote = ch;
      else if (quote === ch) quote = '';
      index += 1;
      continue;
    }
    if (quote !== "'" && ch === '`') {
      let end = index + 1;
      while (end < command.length && command[end] !== '`') {
        end += command[end] === '\\' ? 2 : 1;
      }
      if (end < command.length) {
        nested.push(command.slice(index + 1, end));
        index = end + 1;
        continue;
      }
    }
    if (quote !== "'" && command.startsWith('$(', index)) {
      const start = index + 2;
      let end = start;
      let depth = 1;
      let innerQuote = '';
      while (end < command.length && depth > 0) {
        const cur = command[end];
        if (cur === '\\' && innerQuote !== "'") {
          end += 2;
          continue;
        }
        if (cur === "'" || cur === '"') {
          if (!innerQuote) innerQuote = cur;
          else if (innerQuote === cur) innerQuote = '';
        } else if (!innerQuote && command.startsWith('$(', end)) {
          depth += 1;
          end += 2;
          continue;
        } else if (!innerQuote && cur === ')') {
          depth -= 1;
        }
        end += 1;
      }
      if (depth === 0) {
        nested.push(command.slice(start, end - 1));
        index = end;
        continue;
      }
    }
    index += 1;
  }
  return nested;
}

/**
 * Strip quoted text. When `keepDoubleQuoted` is true, double-quoted body stays (for `$(...)`/backtick detection).
 * @param {string} s
 * @param {boolean} keepDoubleQuoted
 */
function stripQuotes(s, keepDoubleQuoted) {
  let q = '';
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      if (c === q) {
        q = '';
      } else if (q === '"' && keepDoubleQuoted) {
        out += c;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      out += ' ';
    } else if (c === '\\') {
      i += 1;
    } else {
      out += c;
    }
  }
  return out;
}

/**
 * Check one raw segment against configured `forbiddenCommands` patterns.
 * @param {string[]} words
 * @param {[string, string[]][]} patterns
 * @returns {string | null}
 */
function forbiddenInSegment(words, patterns) {
  const plain = words.map(unquoteWord);
  let first = 0;
  while (first < plain.length && /^[A-Za-z_][A-Za-z_0-9]*=/.test(plain[first])) first += 1;
  const wrapped = first < plain.length && WRAPPERS.has(basename(plain[first]));

  for (let index = 0; index < words.length; index += 1) {
    const raw = words[index];
    if (index === 0 || (!raw.startsWith("'") && !raw.startsWith('"'))) {
      for (const [name, pattern] of patterns) {
        if (pattern.length <= plain.length - index && pattern.every((p, offset) => plain[index + offset] === p)) {
          return name;
        }
      }
    }
    const dynamic =
      raw.startsWith('$') ||
      raw.startsWith('`') ||
      (raw.startsWith('"') && plain[index].startsWith('$') && (index === first || wrapped));
    if (dynamic) {
      let end = index;
      if (raw.startsWith('`') && !raw.endsWith('`')) {
        while (end + 1 < words.length && !words[end].endsWith('`')) end += 1;
      } else if (raw.startsWith('$(') && !raw.endsWith(')')) {
        while (end + 1 < words.length && !words[end].endsWith(')')) end += 1;
      }
      for (const [name, pattern] of patterns) {
        const rest = pattern.slice(1);
        if (rest.length > 0 && rest.length <= plain.length - (end + 1) && rest.every((p, offset) => plain[end + 1 + offset] === p)) {
          return name;
        }
      }
    }
  }
  return null;
}

/**
 * Check whether `command` (or any nested/wrapped subcommand) invokes a forbidden command prefix.
 * @param {string} command
 * @param {[string, string[]][]} patterns
 * @param {number} [depth]
 * @returns {string | null}
 */
export function forbiddenMatch(command, patterns, depth = 0) {
  if (patterns.length === 0) return null;
  if (depth > 8) return patterns.find(([name]) => command.includes(name))?.[0] ?? null;
  for (const nested of executableSubcommands(command)) {
    const hit = forbiddenMatch(nested, patterns, depth + 1);
    if (hit) return hit;
  }
  for (const seg of splitCmd(command)) {
    /** @type {string[]} */
    let words;
    try {
      words = rawShellWords(seg);
    } catch {
      return patterns.find(([name]) => command.includes(name))?.[0] ?? null;
    }
    if (words.length === 0) continue;
    const hit = forbiddenInSegment(words, patterns);
    if (hit) return hit;
    for (let i = 0; i < words.length; i += 1) {
      const token = unquoteWord(words[i]);
      if ((token === '--command' || /^-[A-Za-z]*c$/.test(token)) && i + 1 < words.length) {
        const nested = forbiddenMatch(unquoteWord(words[i + 1]), patterns, depth + 1);
        if (nested) return nested;
      }
      if (token === 'eval' && i + 1 < words.length) {
        const body = words.slice(i + 1).map(unquoteWord).join(' ');
        const nested = forbiddenMatch(body, patterns, depth + 1);
        if (nested) return nested;
      }
    }
  }
  return null;
}

/**
 * Validate guardrails.json structure and extract parsed forbidden command patterns.
 * @param {unknown} raw
 * @param {string} configPath
 * @returns {{ ok: true, policy: any, forbidden: [string, string[]][] } | { ok: false, error: string }}
 */
export function validatePolicy(raw, configPath) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `[guardrails] deny — ${configPath} is invalid (expected JSON object).` };
  }
  const p = /** @type {Record<string, any>} */ (raw);
  const badShape = `[guardrails] deny — ${configPath} is invalid (expected {"version": 1, "repos": {"<path>": {"branches": [{"pattern": "<glob>", "commit|push|merge|forcePush|delete|destructive": "allow|ask|deny"}]}}}). Fix the file, or ask the user to run the command.`;
  if (p.version !== 1 || !p.repos || typeof p.repos !== 'object' || Array.isArray(p.repos)) {
    return { ok: false, error: badShape };
  }
  for (const repoVal of Object.values(p.repos)) {
    if (!repoVal || typeof repoVal !== 'object' || Array.isArray(repoVal)) return { ok: false, error: badShape };
    const branches = repoVal.branches ?? [];
    if (!Array.isArray(branches)) return { ok: false, error: badShape };
    for (const row of branches) {
      if (!row || typeof row !== 'object' || typeof row.pattern !== 'string') return { ok: false, error: badShape };
      for (const k of ACTION_KEYS) {
        if (row[k] !== undefined && row[k] !== null && !VALID_DECISIONS.has(row[k])) return { ok: false, error: badShape };
      }
    }
  }
  /** @type {[string, string[]][]} */
  const forbidden = [];
  if (p.forbiddenCommands !== undefined) {
    if (!Array.isArray(p.forbiddenCommands) || p.forbiddenCommands.some((item) => typeof item !== 'string' || !item.trim())) {
      return { ok: false, error: `[guardrails] deny — invalid ${configPath}: forbiddenCommands must be an array of nonempty command prefixes` };
    }
    for (const item of p.forbiddenCommands) {
      const words = tokenize(item);
      if (words.length === 0) {
        return { ok: false, error: `[guardrails] deny — invalid ${configPath}: forbiddenCommands contains an empty command prefix` };
      }
      forbidden.push([item, words]);
    }
  }
  return { ok: true, policy: p, forbidden };
}

/** @param {Record<string, any>} row @param {string} action @returns {Decision} */
function actionValue(row, action) {
  if (action === 'forcePush') return row.forcePush ?? row.push ?? 'allow';
  if (action === 'delete') return row.delete ?? row.push ?? 'allow';
  if (action === 'delete_local') return row.delete ?? 'allow';
  return row[action] ?? 'allow';
}

/** @param {Decision} d */
const sev = (d) => (d === 'deny' ? 2 : d === 'ask' ? 1 : 0);

/** @param {string} dir @param {string} sel */
function defaultGhBase(dir, sel) {
  const args = ['pr', 'view', ...(sel ? [sel] : []), '--json', 'baseRefName', '-q', '.baseRefName'];
  const r = spawnSync('gh', args, {
    cwd: dir,
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  if (r.error || r.status !== 0) return null;
  const base = (r.stdout ?? '').trim();
  return base || null;
}

/**
 * Evaluate a Bash command against guardrails policy and return a structured verdict (or null if allowed).
 * @param {{ command: string, cwd: string, projectDir?: string, ghBase?: (dir: string, sel: string) => string | null }} input
 * @returns {Verdict | null}
 */
export function evaluateCommand({ command, cwd, projectDir = '', ghBase = defaultGhBase }) {
  const found = findGuardrailsConfig(cwd, projectDir);
  if (!found) return null;
  const { project, config } = found;

  let rawPolicy;
  try {
    rawPolicy = JSON.parse(readFileSync(config, 'utf8'));
  } catch (error) {
    return {
      decision: 'deny',
      strict: true,
      reason: `[guardrails] deny — invalid ${config}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const validated = validatePolicy(rawPolicy, config);
  if (!validated.ok) return { decision: 'deny', strict: true, reason: validated.error };
  const { policy, forbidden } = validated;

  // 1. forbiddenCommands check (runs even for non-git/gh commands)
  const hitForbidden = forbiddenMatch(command, forbidden);
  if (hitForbidden) {
    return {
      decision: 'deny',
      strict: true,
      reason: `[guardrails] deny — forbidden command prefix ${JSON.stringify(hitForbidden)} in ${config}. Ask the user to run it or change the policy.`,
    };
  }

  // 2. Fast-path exit when command mentions neither git nor gh
  if (!WORD_GIT_GH.test(command)) return null;

  /** @type {number} */
  let finalSev = 0;
  let finalReason = '';
  let finalStrict = false;

  /** @param {Decision} decision @param {string} reason @param {boolean} isStrict */
  const record = (decision, reason, isStrict) => {
    const s = sev(decision);
    if (s > finalSev) {
      finalSev = s;
      finalReason = reason;
      finalStrict = isStrict;
    } else if (s === finalSev && s > 0 && isStrict) {
      finalStrict = true;
    }
  };

  /** @param {string} key @param {string} action @returns {Decision} */
  const strictestRepo = (key, action) => {
    let best = 0;
    for (const row of policy.repos[key]?.branches ?? []) {
      const s = sev(actionValue(row, action));
      if (s > best) best = s;
    }
    return best === 2 ? 'deny' : best === 1 ? 'ask' : 'allow';
  };

  /** @param {string} action @returns {Decision} */
  const strictestAll = (action) => {
    let best = 0;
    for (const repo of Object.values(policy.repos)) {
      for (const row of /** @type {any} */ (repo).branches ?? []) {
        const s = sev(actionValue(row, action));
        if (s > best) best = s;
      }
    }
    return best === 2 ? 'deny' : best === 1 ? 'ask' : 'allow';
  };

  /** @param {string} key @param {string} action @param {string} br */
  const lookup = (key, action, br) => {
    /** @type {Decision} */
    let rv = 'allow';
    let rp = '';
    let best = 0;
    for (const row of policy.repos[key]?.branches ?? []) {
      if (!row.pattern) continue;
      if (globMatch(br, row.pattern)) {
        const val = actionValue(row, action);
        const s = sev(val);
        if (!rp || s > best) {
          best = s;
          rv = val;
          rp = row.pattern;
        }
      }
    }
    return { rv, rp };
  };

  // Map each configured repo key to its canonical git common dir
  /** @type {Map<string, string>} */
  const keyMap = new Map();
  for (const k of Object.keys(policy.repos)) {
    const c = gitCommonDir(resolve(project, k));
    if (c && !keyMap.has(c)) keyMap.set(c, k);
  }
  /** @param {string} dir */
  const keyOf = (dir) => {
    const c = gitCommonDir(dir);
    return c ? (keyMap.get(c) ?? null) : null;
  };

  /** @type {Map<string, string>} */
  const branchOverrides = new Map();

  /** @param {string} dir @param {string} action @param {string} br @param {string} label */
  const judgeAction = (dir, action, br, label) => {
    const key = keyOf(dir);
    if (key === null) return;
    let effective = br;
    if (!effective) {
      const top = gitTopLevel(dir);
      effective = (top && branchOverrides.has(top)) ? /** @type {string} */ (branchOverrides.get(top)) : gitCurrentBranch(dir);
    }
    if (!effective || effective === '__unknown__') {
      const v = strictestRepo(key, action);
      if (v === 'allow') return;
      record(v, `[guardrails] ${v} — ${label} in repo "${key}": branch unknown (detached HEAD or unresolved switch), so the strictest ${action} rule applies.`, true);
      return;
    }
    const { rv, rp } = lookup(key, action, effective);
    if (rv === 'allow') return;
    const isStrict = STRICT_ACTIONS.has(action) || HIGH_BRANCH_RE.test(effective);
    record(rv, `[guardrails] ${rv} — ${label} → repo "${key}" branch "${effective}" (pattern "${rp}", ${action}=${rv}).`, isStrict);
  };

  /** @param {string} action @param {string} why */
  const strictAll = (action, why) => {
    const v = strictestAll(action);
    if (v === 'allow') return;
    record(v, `[guardrails] ${v} — ${why}: the target repository or branch cannot be resolved statically, so the strictest ${action} rule applies.`, true);
  };

  /** @param {string} text */
  const hasGhMerge = (text) =>
    /(^|[^A-Za-z0-9_-])gh([^A-Za-z0-9_-]|$)/.test(text) &&
    /(^|[^A-Za-z0-9_-])pr([^A-Za-z0-9_-]|$)/.test(text) &&
    /(^|[^A-Za-z0-9_-])merge([^A-Za-z0-9_-]|$)/.test(text);

  /** @param {string} text @param {string} why */
  const checkNestedVerbs = (text, why) => {
    if (COMMIT_RE.test(text)) strictAll('commit', why);
    if (PUSH_RE.test(text)) {
      strictAll('push', why);
      if (FORCE_FLAG_RE.test(text)) strictAll('forcePush', why);
      if (PUSH_DEL_RE.test(text)) strictAll('delete', why);
    }
    if (BRANCH_DEL_RE.test(text)) strictAll('delete_local', why);
    if (DESTRUCTIVE_RE.test(text)) strictAll('destructive', why);
    if (hasGhMerge(text)) strictAll('merge', why);
  };

  // Nested or wrapped commands
  const nosq = stripQuotes(command, true);
  const noq = stripQuotes(command, false);
  const shellWrap = SHELL_WRAP_RE.test(noq) || EVAL_XARGS_RE.test(noq);
  const subshell = SUBSHELL_NOSQ_RE.test(nosq) || SUBSHELL_NOQ_RE.test(noq);
  const nestedWhy = 'nested or wrapped command ($(...), backticks, sh -c, eval, xargs, or a subshell)';
  if (shellWrap) checkNestedVerbs(command, nestedWhy);
  else if (subshell) checkNestedVerbs(nosq, nestedWhy);

  let loc = canonDir(cwd) ?? resolve(cwd);
  let locKnown = true;

  /** @param {string} dir @param {string[]} args */
  const doSwitch = (dir, args) => {
    let newb = '';
    let first = '';
    let dd = false;
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === '--') {
        dd = true;
      } else if (a === '-b' || a === '-B' || a === '-c' || a === '-C' || a === '--orphan') {
        newb = args[i + 1] || '__unknown__';
        i += 1;
      } else if (a === '-d' || a === '--detach') {
        newb = '__unknown__';
      } else if (!a.startsWith('-')) {
        if (!first) first = a;
      }
    }
    if (!newb) {
      if (dd) return;
      if (first === '-') newb = '__unknown__';
      else if (first && gitBranchExists(dir, first)) newb = first;
      else return;
    }
    const top = gitTopLevel(dir);
    if (top) branchOverrides.set(top, newb);
  };

  /** @param {string} dir @param {string[]} args */
  const doPush = (dir, args) => {
    let remoteSet = false;
    let all = false;
    let tags = false;
    let forced = false;
    let deleting = false;
    /** @type {string[]} */
    const refs = [];
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === '--all' || a === '--mirror') all = true;
      else if (a === '--tags') tags = true;
      else if (a === '-f' || a === '--force' || a === '--force-with-lease' || a.startsWith('--force-with-lease=') || a === '--force-if-includes') forced = true;
      else if (a === '-d' || a === '--delete') deleting = true;
      else if (a === '-o' || a === '--push-option' || a === '--repo' || a === '--receive-pack' || a === '--exec') i += 1;
      else if (a.startsWith('-')) continue;
      else if (a.endsWith('>') || a.endsWith('<')) i += 1;
      else if (a.includes('>') || a.includes('<')) continue;
      else if (!remoteSet) remoteSet = true;
      else refs.push(a);
    }
    if (all) {
      const key = keyOf(dir);
      if (key === null) return;
      const vp = strictestRepo(key, 'push');
      if (vp !== 'allow') record(vp, `[guardrails] ${vp} — git push --all/--mirror in repo "${key}" pushes every branch, so the strictest push rule applies.`, true);
      if (forced) {
        const vf = strictestRepo(key, 'forcePush');
        if (vf !== 'allow') record(vf, `[guardrails] ${vf} — git push --force --all/--mirror in repo "${key}" applies the strictest forcePush rule.`, true);
      }
      return;
    }
    if (refs.length === 0) {
      if (deleting) {
        judgeAction(dir, 'delete', '', 'git push --delete');
        return;
      }
      if (forced) {
        judgeAction(dir, 'forcePush', '', 'git push --force');
        judgeAction(dir, 'push', '', 'git push');
        return;
      }
      if (tags) return;
      judgeAction(dir, 'push', '', 'git push');
      return;
    }
    for (const rawRef of refs) {
      let r = rawRef;
      let refForced = false;
      let refDel = false;
      if (r.startsWith('+')) {
        refForced = true;
        r = r.slice(1);
      }
      let dst;
      if (deleting) {
        refDel = true;
        dst = r;
      } else if (r.startsWith(':')) {
        refDel = true;
        dst = r.slice(1);
      } else if (r.includes(':')) {
        dst = r.slice(r.indexOf(':') + 1);
      } else {
        dst = r;
      }
      if (!dst) continue;
      if (dst === 'HEAD') dst = '';
      dst = dst.replace(/^refs\/heads\//, '');
      if (dst.startsWith('refs/')) continue;
      if (refDel) {
        judgeAction(dir, 'delete', dst, `git push delete ${dst}`);
      } else if (forced || refForced) {
        judgeAction(dir, 'forcePush', dst, `git push --force ${r}`);
        judgeAction(dir, 'push', dst, `git push ${r}`);
      } else {
        judgeAction(dir, 'push', dst, `git push ${r}`);
      }
    }
  };

  /** @param {string} dir @param {boolean} unresolved @param {string[]} args */
  const doBranch = (dir, unresolved, args) => {
    let del = false;
    /** @type {string[]} */
    const targets = [];
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === '--') {
        targets.push(...args.slice(i + 1));
        break;
      }
      if (a === '-d' || a === '-D' || a === '--delete') del = true;
      else if (!a.startsWith('-')) targets.push(a);
    }
    if (!del) return;
    if (unresolved || !locKnown || targets.length === 0) {
      strictAll('delete_local', 'git branch --delete');
      return;
    }
    for (const b of targets) judgeAction(dir, 'delete_local', b, `git branch --delete ${b}`);
  };

  /** @param {string[]} args */
  const handleGit = (args) => {
    let dir = loc;
    let unresolved = false;
    let i = 0;
    while (i < args.length) {
      const a = args[i];
      if (a === '-C') {
        const nd = args[i + 1] ?? '';
        if (!nd || nd.includes('$')) unresolved = true;
        else dir = isAbsolute(nd) ? nd : join(dir, nd);
        i += 2;
        continue;
      }
      if (a === '-c') {
        i += 2;
        continue;
      }
      if (a === '--git-dir' || a === '--work-tree' || a === '--namespace') {
        unresolved = true;
        i += 2;
        continue;
      }
      if (a.startsWith('--git-dir=') || a.startsWith('--work-tree=')) {
        unresolved = true;
        i += 1;
        continue;
      }
      if (a.startsWith('-')) {
        i += 1;
        continue;
      }
      break;
    }
    const sub = args[i] ?? '';
    const rest = args.slice(i + 1);
    if (!unresolved) {
      const canon = canonDir(dir);
      if (canon) dir = canon;
      else unresolved = true;
    }
    if (sub === 'checkout' || sub === 'switch') {
      if (!unresolved && locKnown) doSwitch(dir, rest);
    } else if (['commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'pull'].includes(sub)) {
      if (rest.includes('--abort') || rest.includes('--quit')) return;
      if (unresolved || !locKnown) strictAll('commit', `git ${sub}`);
      else judgeAction(dir, 'commit', '', `git ${sub}`);
    } else if (sub === 'push') {
      if (unresolved || !locKnown) {
        const joined = ` ${rest.join(' ')} `;
        strictAll('push', 'git push');
        if (FORCE_FLAG_RE.test(joined)) strictAll('forcePush', 'git push --force');
        if (PUSH_DEL_RE.test(joined)) strictAll('delete', 'git push --delete');
      } else {
        doPush(dir, rest);
      }
    } else if (sub === 'branch') {
      doBranch(dir, unresolved, rest);
    } else if (sub === 'reset') {
      if (rest.includes('--hard')) {
        if (unresolved || !locKnown) strictAll('destructive', 'git reset --hard');
        else judgeAction(dir, 'destructive', '', 'git reset --hard');
      }
    } else if (sub === 'clean') {
      let forceClean = false;
      for (const a of rest) {
        if (a === '--') break;
        if (a === '--force') forceClean = true;
        else if (!a.startsWith('--') && a.startsWith('-') && a.includes('f')) forceClean = true;
      }
      if (forceClean) {
        if (unresolved || !locKnown) strictAll('destructive', 'git clean -f');
        else judgeAction(dir, 'destructive', '', 'git clean -f');
      }
    }
  };

  /** @param {string[]} args */
  const handleGh = (args) => {
    let repo = '';
    /** @type {string[]} */
    const words = [];
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === '-R' || a === '--repo') {
        repo = args[i + 1] ?? '';
        i += 1;
      } else if (a.startsWith('--repo=')) {
        repo = a.slice('--repo='.length);
      } else if (['-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit'].includes(a)) {
        i += 1;
      } else if (!a.startsWith('-')) {
        words.push(a);
      }
    }
    if (words[0] !== 'pr' || words[1] !== 'merge') return;
    const sel = words[2] ?? '';
    if (!locKnown) {
      strictAll('merge', 'gh pr merge');
      return;
    }
    if (repo) {
      strictAll('merge', `gh pr merge -R ${repo} (repository outside the configured paths)`);
      return;
    }
    const key = keyOf(loc);
    if (key === null) return;
    const base = ghBase(loc, sel);
    if (base) {
      judgeAction(loc, 'merge', base, `gh pr merge${sel ? ` ${sel}` : ''}`);
    } else {
      const v = strictestRepo(key, 'merge');
      if (v !== 'allow') {
        record(v, `[guardrails] ${v} — gh pr merge${sel ? ` ${sel}` : ''} in repo "${key}": could not read the PR's base branch within 5 s, so the strictest merge rule applies.`, true);
      }
    }
  };

  /** @param {string} seg @param {string} why @param {boolean} needWord */
  const failClosedSegment = (seg, why, needWord) => {
    const t = stripQuotes(seg, false);
    if (needWord && !WORD_GIT_GH.test(t)) return;
    checkNestedVerbs(t, why);
  };

  for (const seg of splitCmd(command)) {
    const tok = tokenize(seg);
    if (tok.length === 0) continue;
    let j = 0;
    while (j < tok.length && /^[A-Za-z_][A-Za-z_0-9]*=/.test(tok[j])) j += 1;
    if (j >= tok.length) continue;
    let prog = tok[j];
    const baseProg = basename(prog);
    if (WRAPPERS.has(baseProg)) {
      for (let k = j + 1; k < tok.length; k += 1) {
        const inner = basename(tok[k]);
        if (inner === 'git' || inner === 'gh') {
          j = k;
          prog = tok[k];
          break;
        }
      }
    }
    if (prog.includes('$') || prog.includes('`')) {
      failClosedSegment(seg, 'the program name comes from a variable', false);
      continue;
    }
    const name = basename(prog);
    if (name === 'cd' || name === 'pushd') {
      let arg = tok[j + 1] ?? '';
      if (!arg || arg === '-' || arg.includes('$')) {
        locKnown = false;
      } else {
        if (arg === '~') arg = homedir();
        else if (arg.startsWith('~/')) arg = join(homedir(), arg.slice(2));
        const target = isAbsolute(arg) ? arg : join(loc, arg);
        const canon = canonDir(target);
        if (canon) loc = canon;
        else locKnown = false;
      }
    } else if (name === 'popd') {
      locKnown = false;
    } else if (name === 'git') {
      handleGit(tok.slice(j + 1));
    } else if (name === 'gh') {
      handleGh(tok.slice(j + 1));
    } else {
      failClosedSegment(seg, `git/gh write inside '${name}', which the hook does not follow`, true);
    }
  }

  if (finalSev === 0) return null;
  if (finalSev === 2) {
    return {
      decision: 'deny',
      strict: true,
      reason: `${finalReason} Ask the user to run it, or change .claude/project-profile/guardrails.json.`,
    };
  }
  return {
    decision: 'ask',
    strict: finalStrict,
    reason: finalReason,
  };
}

/**
 * Judge a Bash PreToolUse hook payload and serialize the output for Claude, Codex, or Antigravity.
 * @param {any} input
 * @param {{
 *   codex?: boolean,
 *   agy?: boolean,
 *   agySkipPermissions?: boolean,
 *   projectDir?: string,
 *   ghBase?: (dir: string, sel: string) => string | null,
 * }} [options]
 * @returns {string}
 */
export function judgeBash(input, {
  codex = false,
  agy = false,
  agySkipPermissions = true,
  projectDir = process.env.CLAUDE_PROJECT_DIR ?? '',
  ghBase = defaultGhBase,
} = {}) {
  const command = input?.tool_name === 'Bash' ? input?.tool_input?.command : undefined;
  if (typeof command !== 'string') return agy ? agyPreToolOutput(null) : '';
  const cwd = typeof input?.cwd === 'string' && input.cwd.trim() ? input.cwd : (projectDir || process.cwd());
  const permissionMode = typeof input?.permission_mode === 'string' ? input.permission_mode : 'default';

  let verdict = evaluateCommand({ command, cwd, projectDir, ghBase });
  if (!verdict) return agy ? agyPreToolOutput(null) : '';

  if (codex && verdict.decision === 'ask') {
    verdict = {
      decision: 'deny',
      strict: true,
      reason: `${verdict.reason} Codex PreToolUse cannot prompt for this rule; ask the user to run it.`,
    };
  } else if (agy) {
    if (agySkipPermissions && verdict.decision === 'ask' && verdict.strict) {
      verdict = {
        decision: 'deny',
        strict: true,
        reason: `${verdict.reason} Antigravity(agy) is running with auto-approve or an undetermined permission mode where force_ask may be bypassed; high-risk operations are denied safely.`,
      };
    }
    return agyPreToolOutput(verdict);
  } else if (verdict.decision === 'ask' && (permissionMode === 'bypassPermissions' || permissionMode === 'dontAsk')) {
    verdict = {
      decision: 'deny',
      strict: true,
      reason: `${verdict.reason} This needs human confirmation, but permission_mode=${permissionMode} cannot show a prompt — ask the user to run it.`,
    };
  }

  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: verdict.decision,
      permissionDecisionReason: verdict.reason,
    },
  });
}

/**
 * Fail-closed output when judging throws an unexpected error. Never leaks secrets or raw command text.
 * @param {unknown} error
 * @param {any} input
 * @param {{ agy?: boolean }} [options]
 * @returns {string}
 */
export function judgeFailure(error, input, { agy = false } = {}) {
  if (agy) {
    return JSON.stringify({
      decision: 'deny',
      reason: '[ai-harness] Command guard check failed. Verify the input, guardrails config, and runtime environment before retrying.',
    });
  }
  const command = typeof input?.tool_input?.command === 'string' ? input.tool_input.command : '';
  if (!WORD_GIT_GH.test(command)) return '';
  const message = error instanceof Error ? error.message : 'unexpected error';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[guardrails] deny — evaluation failed (${message}). Ask the user to run it.`,
    },
  });
}
