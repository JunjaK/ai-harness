// Minimal zero-dependency YAML frontmatter parser for SKILL.md and Markdown documents.

const OPEN = /^---\r?\n/;

/**
 * Parse YAML frontmatter block (`--- ... ---`).
 * @param {string} text
 * @returns {{ fields: Record<string, string | string[]>, order: string[], body: string, raw: string } | null}
 */
export function parseFrontmatter(text) {
  if (!OPEN.test(text)) return null;
  const lines = text.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  if (end === -1) return null;
  /** @type {Record<string, string | string[]>} */
  const fields = {};
  /** @type {string[]} */
  const order = [];
  /** @type {string | null} */
  let listKey = null;

  for (const line of lines.slice(1, end)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && listKey) {
      /** @type {string[]} */ (fields[listKey]).push(unquote(item[1]));
      continue;
    }
    const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!field) continue;
    const [, key, rawValue] = field;
    order.push(key);
    const value = stripComment(rawValue).trim();
    listKey = null;
    if (value === '') {
      fields[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim();
      fields[key] = inner === '' ? [] : splitInline(inner).map(unquote);
    } else {
      fields[key] = unquote(value);
    }
  }
  return {
    fields,
    order,
    raw: lines.slice(1, end).join('\n'),
    body: lines.slice(end + 1).join('\n'),
  };
}

/**
 * Convenience reader returning string values for SKILL.md frontmatter checks.
 * @param {string} text
 * @returns {Record<string, string> | null}
 */
export function readFrontmatter(text) {
  const fm = parseFrontmatter(text);
  if (!fm) return null;
  /** @type {Record<string, string>} */
  const flat = {};
  for (const [key, value] of Object.entries(fm.fields)) {
    flat[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  return flat;
}

/** @param {string} value */
function stripComment(value) {
  const v = value.trim();
  if (v.startsWith('"') || v.startsWith("'")) {
    const end = closingQuote(v);
    return end === -1 ? v : v.slice(0, end + 1);
  }
  return v.replace(/\s+#.*$/, '');
}

/** @param {string} v */
function closingQuote(v) {
  const q = v[0];
  for (let i = 1; i < v.length; i += 1) {
    if (q === '"' && v[i] === '\\') {
      i += 1;
    } else if (v[i] === q) {
      if (q === "'" && v[i + 1] === "'") i += 1;
      else return i;
    }
  }
  return -1;
}

/** @param {string} value */
function unquote(value) {
  const v = value.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/** @param {string} inner */
function splitInline(inner) {
  /** @type {string[]} */
  const parts = [];
  let current = '';
  /** @type {string | null} */
  let quote = null;
  for (const c of inner) {
    if (quote) {
      current += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      current += c;
    } else if (c === ',') {
      parts.push(current.trim());
      current = '';
    } else {
      current += c;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}
