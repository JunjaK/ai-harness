// Diff-based comment hygiene checker (CRLF-safe):
// Flags comments exceeding 2 lines, lines over 140 chars, or history/issue/date commentary on touched lines.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const MAX_LINES = 2;
export const MAX_CHARS = 140;

const HISTORY = /** @type {[RegExp, string][]} */ ([
  [/(?<!&)#\d{1,5}\b/, '이슈·PR 번호'],
  [/\b20\d\d-\d\d-\d\d\b/, '날짜'],
  [/(?<![\d.\w-])(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\d\w-])/, '날짜'],
  [/사용자 (결정|요청|지시)/, '결정 경위'],
]);
const URL = /https?:\/\/\S+/g;
const DIRECTIVE = /^(@ts-|eslint-|c8 |istanbul |prettier-|biome-|noqa|type:|-\*-|!)/;
const REGEX_BEFORE = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const REGEX_KEYWORD = /(?:^|[^\w$.])(?:return|typeof|case|in|of|do|else|void|delete|throw|yield|await)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '_workspace', '.venv', '__pycache__', 'dist', 'build', 'generated', 'gen', '__generated__']);
const SKIP_FILES = /\.(d\.ts|min\.js)$/;
const LANGS = /** @type {Record<string, Lang>} */ ({
  mjs: 'js', js: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', kt: 'kt', kts: 'kt', py: 'py', vue: 'vue',
});

/**
 * @typedef {{ line: number, kind: 'line' | 'block' | 'jsdoc' | 'trailing', text: string[] }} Comment
 * @typedef {'js' | 'kt' | 'py' | 'vue'} Lang
 * @typedef {{ line: number, end: number, problem: string }} Problem
 */

/**
 * Determine scanner language from filename, or null if skipped.
 * @param {string} file
 * @returns {Lang | null}
 */
export function langOf(file) {
  if (SKIP_FILES.test(file)) return null;
  return LANGS[/\.([a-z]+)$/.exec(file)?.[1] ?? ''] ?? null;
}

/**
 * Scan JS/TS/Kotlin source for comments and stripped code (normalizes CRLF/CR to LF).
 * @param {string} rawSource
 * @param {{ tripleQuote?: boolean }} [options]
 * @returns {{ comments: Comment[], code: string }}
 */
export function scanJs(rawSource, { tripleQuote = false } = {}) {
  const source = rawSource.replace(/\r\n?/g, '\n');
  /** @type {Comment[]} */
  const comments = [];
  let code = '';
  let line = 1;
  let lineHasCode = false;
  /** @type {number[]} */
  const templates = [];
  let braces = 0;
  let i = 0;
  const n = source.length;
  const copy = (/** @type {number} */ end) => {
    for (let k = i; k < end; k += 1) {
      if (source[k] === '\n') {
        line += 1;
        lineHasCode = false;
      } else if (!/\s/.test(source[k])) lineHasCode = true;
    }
    code += source.slice(i, end);
    i = end;
  };
  const quoted = (/** @type {string} */ q) => {
    let k = i + 1;
    while (k < n && source[k] !== q && source[k] !== '\n') k += source[k] === '\\' ? 2 : 1;
    copy(Math.min(n, k + 1));
  };
  const templateText = () => {
    let k = i;
    while (k < n) {
      if (source[k] === '\\') k += 2;
      else if (source[k] === '`') return copy(k + 1);
      else if (source[k] === '$' && source[k + 1] === '{') {
        templates.push(braces);
        braces += 1;
        return copy(k + 2);
      } else k += 1;
    }
    copy(n);
  };
  const regexAllowed = () => {
    const before = code.replace(/\s+$/, '');
    return before === '' || REGEX_BEFORE.has(before.at(-1) ?? '') || REGEX_KEYWORD.test(before.slice(-12));
  };
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i) === -1 ? n : source.indexOf('\n', i);
      comments.push({ line, kind: lineHasCode ? 'trailing' : 'line', text: [source.slice(i + 2, end).trim()] });
      i = end;
    } else if (c === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      const body = source.slice(i + 2, close === -1 ? n : close);
      const jsdoc = body.startsWith('*');
      comments.push({
        line,
        kind: lineHasCode ? 'trailing' : jsdoc ? 'jsdoc' : 'block',
        text: body.split('\n').map((l) => l.replace(/^\s*\*+\s?/, '').trim()),
      });
      line += body.split('\n').length - 1;
      i = end;
    } else if (tripleQuote && source.startsWith('"""', i)) {
      const close = source.indexOf('"""', i + 3);
      copy(close === -1 ? n : close + 3);
    } else if (c === "'" || c === '"') quoted(c);
    else if (c === '`') {
      copy(i + 1);
      templateText();
    } else if (c === '/' && regexAllowed()) {
      let k = i + 1;
      let inClass = false;
      while (k < n && source[k] !== '\n' && (inClass || source[k] !== '/')) {
        if (source[k] === '\\') k += 1;
        else if (source[k] === '[') inClass = true;
        else if (source[k] === ']') inClass = false;
        k += 1;
      }
      copy(Math.min(n, k + 1));
    } else if (c === '{') {
      braces += 1;
      copy(i + 1);
    } else if (c === '}') {
      braces -= 1;
      copy(i + 1);
      if (templates.at(-1) === braces) {
        templates.pop();
        templateText();
      }
    } else copy(i + 1);
  }
  return { comments, code };
}

/**
 * Scan Python `#` full-line comments (CRLF-safe). Docstrings stay code.
 * @param {string} rawSource
 * @returns {{ comments: Comment[], code: string }}
 */
export function scanPy(rawSource) {
  const source = rawSource.replace(/\r\n?/g, '\n');
  /** @type {Comment[]} */
  const comments = [];
  /** @type {string[]} */
  const code = [];
  source.split('\n').forEach((raw, index) => {
    const m = /^\s*#(.*)$/.exec(raw);
    if (m) comments.push({ line: index + 1, kind: 'line', text: [m[1].trim()] });
    else code.push(raw);
  });
  return { comments, code: code.join('\n') };
}

/**
 * Scan Vue SFC comments (`<script>` JS comments + template HTML comments, CRLF-safe).
 * @param {string} rawSource
 * @returns {{ comments: Comment[], code: string }}
 */
export function scanVue(rawSource) {
  const source = rawSource.replace(/\r\n?/g, '\n');
  const blank = (/** @type {string} */ s) => s.replace(/[^\n]/g, ' ');
  const script = source.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)|[\s\S]/gi, (m, open, body, close) =>
    open ? blank(open) + body + blank(close) : blank(m),
  );
  const { comments, code } = scanJs(script);
  const markup = source.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, blank);
  for (const m of markup.matchAll(/<!--([\s\S]*?)-->/g)) {
    comments.push({ line: markup.slice(0, m.index).split('\n').length, kind: 'block', text: m[1].split('\n').map((l) => l.trim()) });
  }
  return { comments: comments.sort((a, b) => a.line - b.line), code };
}

/**
 * Merge consecutive full-line comments into one block.
 * @param {Comment[]} comments
 * @returns {Comment[]}
 */
function groupRuns(comments) {
  /** @type {Comment[]} */
  const out = [];
  for (const c of comments) {
    const last = out.at(-1);
    if (c.kind === 'line' && last?.kind === 'line' && last.line + last.text.length === c.line) last.text.push(...c.text);
    else out.push({ ...c, text: [...c.text] });
  }
  return out;
}

/**
 * Split JSDoc prose lines from `@tag` descriptions so multi-line type signatures don't count as prose.
 * @param {string[]} lines
 * @returns {{ prose: string[], tagNotes: string[] }}
 */
function jsdocProse(lines) {
  /** @type {string[]} */
  const prose = [];
  /** @type {string[]} */
  const tagNotes = [];
  let depth = 0;
  for (const text of lines) {
    if (text === '') continue;
    const tag = text.startsWith('@');
    if (!tag && depth === 0) prose.push(text);
    const before = depth;
    for (const ch of text) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
    depth = Math.max(0, depth);
    if (tag || before > 0) {
      let level = before;
      let note = '';
      for (const ch of tag ? text.replace(/^@\w+\s*/, '') : text) {
        if (ch === '{') level += 1;
        else if (ch === '}') level -= 1;
        else if (level === 0) note += ch;
      }
      tagNotes.push(note.trim().replace(/^\[?[\w$.]+(=[^\]]*)?\]?\s*/, ''));
    }
  }
  return { prose, tagNotes };
}

/**
 * Evaluate comment hygiene problems in one source string.
 * @param {string} source
 * @param {Lang} lang
 * @returns {Problem[]}
 */
export function commentProblems(source, lang) {
  /** @type {Problem[]} */
  const problems = [];
  const { comments } = lang === 'py' ? scanPy(source) : lang === 'vue' ? scanVue(source) : scanJs(source, { tripleQuote: lang === 'kt' });
  for (const c of groupRuns(comments)) {
    if (c.text.every((t) => t === '' || DIRECTIVE.test(t))) continue;
    const at = { line: c.line, end: c.line + c.text.length - 1 };
    const { prose, tagNotes } = c.kind === 'jsdoc' ? jsdocProse(c.text) : { prose: c.text.filter((t) => t !== ''), tagNotes: [] };
    if (prose.length > MAX_LINES) {
      problems.push({ ...at, problem: `설명 주석이 ${prose.length}줄입니다(${MAX_LINES}줄까지). 블록의 역할만 남기고 세부는 코드로 읽게 하세요` });
    }
    for (const t of [...prose, ...tagNotes]) {
      if (t.length > MAX_CHARS) {
        problems.push({ ...at, problem: `주석 한 줄이 ${t.length}자입니다(${MAX_CHARS}자까지). 역할만 남기고 줄이세요` });
      }
    }
    for (const [pattern, name] of HISTORY) {
      const hit = c.text.map((t) => pattern.exec(t.replace(URL, ''))?.[0]).find(Boolean);
      if (hit) {
        problems.push({ ...at, problem: `주석에 ${name}(${hit})가 있습니다. 이력은 커밋·PR·이슈에 남기고 주석에서 지우세요` });
      }
    }
  }
  return problems;
}

/**
 * True when a repo-relative path should be skipped.
 * @param {string} rel
 * @param {string[]} [exclude]
 */
export function excludedPath(rel, exclude = []) {
  const dirs = rel.split('/').slice(0, -1);
  if (dirs.some((d) => SKIP_DIRS.has(d) || d.startsWith('.'))) return true;
  return exclude.some((p) => {
    const prefix = p.replace(/\/+$/, '');
    return prefix !== '' && (rel === prefix || rel.startsWith(`${prefix}/`));
  });
}

/**
 * Collect all scannable code files under `root`.
 * @param {string} root
 * @param {string[]} [exclude]
 * @returns {string[]}
 */
export function codeFiles(root, exclude = []) {
  /** @type {string[]} */
  const out = [];
  const walk = (/** @type {string} */ dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      const rel = relative(root, path).split(sep).join('/');
      if (e.isDirectory()) {
        if (!excludedPath(`${rel}/-`, exclude)) walk(path);
      } else if (langOf(e.name) && !excludedPath(rel, exclude)) out.push(path);
    }
  };
  if (existsSync(root)) walk(root);
  return out.sort();
}

/**
 * Scan every code file under `root`.
 * @param {string} root
 * @param {{ exclude?: string[] }} [options]
 * @returns {{ errors: string[], checked: number }}
 */
export function checkComments(root, { exclude = [] } = {}) {
  const files = codeFiles(root, exclude);
  /** @type {string[]} */
  const errors = [];
  for (const file of files) {
    const where = relative(root, file).split(sep).join('/');
    for (const p of commentProblems(readFileSync(file, 'utf8'), /** @type {Lang} */ (langOf(file)))) {
      errors.push(`${where}:${p.line}: ${p.problem}`);
    }
  }
  return { errors, checked: files.length };
}

/** @typedef {(dir: string, args: string[]) => { ok: boolean, out: string }} Git */

/** @type {Git} */
const runGit = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, out: r.stdout ?? '' };
};

/**
 * Extract added/modified line ranges from `git diff -U0` output (CRLF-safe).
 * @param {string} diff
 * @returns {[number, number][]}
 */
export function addedRanges(diff) {
  /** @type {[number, number][]} */
  const ranges = [];
  for (const m of diff.replace(/\r\n?/g, '\n').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count > 0) ranges.push([Number(m[1]), Number(m[1]) + count - 1]);
  }
  return ranges;
}

/**
 * Check comments ONLY on lines touched since `base` (committed + unstaged + untracked code files).
 * Pre-existing violations on untouched lines are ignored.
 * @param {string} root
 * @param {{ base: string, exclude?: string[], repos?: { name: string, path: string }[], git?: Git }} options
 * @returns {{ errors: string[], checked: number, skipped: string[] }}
 */
export function checkChangedComments(root, { base, exclude = [], repos, git = runGit }) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const skipped = [];
  let checked = 0;
  if (!/^[\w./@~^-]+$/.test(base) || base.startsWith('-') || base.includes('..')) {
    return { errors: [`base ref가 올바르지 않습니다: ${JSON.stringify(base)}`], checked, skipped };
  }
  const all = repos ?? defaultRepos(root, git);
  const exists = (/** @type {string} */ dir, /** @type {string} */ r) =>
    r !== '' && git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${r}^{commit}`]).ok;

  for (const repo of all) {
    const candidates = base.includes('/') ? [base] : [base, `origin/${base}`];
    const own = repo.name === '.' && all.length > 1
      ? git(repo.path, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).out.trim()
      : '';
    const ref = candidates.find((c) => exists(repo.path, c)) ?? (own && exists(repo.path, own) ? own : null);
    if (ref === null) {
      skipped.push(`${repo.name}: 비교할 ${base}가 없습니다(git fetch 뒤 다시 실행하세요)`);
      continue;
    }
    const from = git(repo.path, ['merge-base', ref, 'HEAD']).out.trim() || ref;
    const names = (/** @type {string[]} */ args) =>
      git(repo.path, args).out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const untracked = new Set(names(['ls-files', '--others', '--exclude-standard']));
    for (const name of new Set([...names(['diff', '--name-only', '--diff-filter=ACMR', from]), ...untracked])) {
      const lang = langOf(name);
      const file = join(repo.path, name);
      const where = repo.name === '.' ? name : `${repo.name}/${name}`;
      if (!lang || excludedPath(where, exclude) || !existsSync(file)) continue;
      checked += 1;
      const ranges = untracked.has(name) ? null : addedRanges(git(repo.path, ['diff', '-U0', '--no-color', from, '--', name]).out);
      for (const p of commentProblems(readFileSync(file, 'utf8'), lang)) {
        if (ranges === null || ranges.some(([a, b]) => a <= p.end && b >= p.line)) {
          errors.push(`${where}:${p.line}: ${p.problem}`);
        }
      }
    }
  }
  return { errors, checked, skipped };
}

/** @param {string} root @param {Git} git */
function defaultRepos(root, git) {
  const top = git(root, ['rev-parse', '--show-toplevel']).out.trim();
  if (!top) return [{ name: '.', path: root }];
  const paths = git(top, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'])
    .out.split(/\r?\n/)
    .map((l) => l.split(/\s+/)[1])
    .filter(Boolean);
  const inside = relative(realpathSync.native(top), realpathSync.native(root)) === '';
  return [
    { name: '.', path: top },
    ...(inside ? paths.filter((p) => existsSync(join(top, p, '.git'))).map((p) => ({ name: p, path: join(top, p) })) : []),
  ];
}
