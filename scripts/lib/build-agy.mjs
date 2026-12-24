// Antigravity (agy) native plugin bundle builder & atomic installer.
// Enforces the 24KB skill cap, maps agent model aliases, and emits agy-native hooks.json.

import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_AGY_SKILL_BYTES = 24 * 1024;
export const DEFAULT_AGY_PLUGINS_DIR = join(homedir(), '.gemini', 'config', 'plugins');
export const DEFAULT_AGY_INSTALL_DIR = join(DEFAULT_AGY_PLUGINS_DIR, 'junjak-ai-harness');

const DEFAULT_SOURCE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const MAC_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc']);

const MODEL_MAP = /** @type {Record<string, string>} */ ({
  opus: 'pro',
  sonnet: 'pro',
  fable: 'pro',
  haiku: 'flash',
  pro: 'pro',
  flash: 'flash',
  flash_lite: 'flash_lite',
  inherit: 'inherit',
});

/**
 * Map a Claude model alias to an Antigravity model tier.
 * @param {string} model
 * @returns {string}
 */
export function mapAgentModel(model) {
  const key = String(model ?? '').trim();
  if (!(key in MODEL_MAP)) {
    throw new Error(`Unsupported agent model alias for agy adapter: ${key || '(empty)'}`);
  }
  return MODEL_MAP[key];
}

/**
 * Rewrite only the `model:` field in an agent markdown file's YAML frontmatter; keep the body intact.
 * @param {string} text
 * @param {string} fileName
 * @returns {string}
 */
export function transformAgentMarkdown(text, fileName) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const match = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n[\s\S]*)$/.exec(text);
  if (!match) throw new Error(`agents/${fileName}: missing YAML frontmatter`);
  const [, rawFm, rest] = match;
  let mapped = false;
  const fmLines = rawFm.split(/\r?\n/).map((line) => {
    const modelLine = /^model:\s*(.+?)\s*$/.exec(line);
    if (!modelLine) return line;
    mapped = true;
    return `model: ${mapAgentModel(modelLine[1])}`;
  });
  if (!mapped) throw new Error(`agents/${fileName}: missing model field`);
  return `---${eol}${fmLines.join(eol)}${eol}---${rest}`;
}

/**
 * Reject symlinked ancestors along target path (ignoring macOS /tmp, /var, /etc).
 * @param {string} target
 */
function assertNoSymlinkAncestors(target) {
  const resolved = resolve(target);
  const parent = dirname(resolved);
  if (parent !== resolved) assertNoSymlinkAncestors(parent);
  if (process.platform === 'darwin' && MAC_SYSTEM_SYMLINKS.has(resolved)) return;
  try {
    if (lstatSync(resolved).isSymbolicLink()) throw new Error(`Symlink path is not allowed: ${resolved}`);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
  }
}

/**
 * Reject symlinks anywhere inside an existing target directory tree.
 * @param {string} target
 */
function assertNoSymlinkTree(target) {
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) throw new Error(`Symlink path is not allowed: ${target}`);
  if (stat.isDirectory()) {
    for (const name of readdirSync(target)) assertNoSymlinkTree(join(target, name));
  }
}

/**
 * Recursively copy a directory, skipping entries where `skip(relPath, entry)` returns true.
 * @param {string} from
 * @param {string} to
 * @param {(relPath: string, entry: import('node:fs').Dirent) => boolean} [skip]
 * @param {string} [prefix]
 */
function copyDir(from, to, skip = () => false, prefix = '') {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`Source contains symlink: ${join(from, entry.name)}`);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (skip(rel, entry)) continue;
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst, skip, rel);
    else if (entry.isFile()) copyFileSync(src, dst);
  }
}

/**
 * Build the Antigravity-native `hooks.json` object for `pluginName`.
 * @param {string} [pluginName]
 */
export function buildAgyHooksJson(pluginName = 'junjak-ai-harness') {
  return {
    [pluginName]: {
      SessionStart: [
        { type: 'command', command: 'node ./hooks/session-start.mjs --agy', timeout: 15 },
      ],
      PreToolUse: [
        {
          matcher: 'run_command',
          hooks: [
            { type: 'command', command: 'node ./hooks/pre-bash.mjs --agy', timeout: 15 },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: 'run_command',
          hooks: [
            { type: 'command', command: 'node ./hooks/post-bash.mjs --agy', timeout: 10 },
          ],
        },
      ],
      Stop: [
        { type: 'command', command: 'node ./hooks/stop.mjs --agy', timeout: 15 },
      ],
    },
  };
}

/**
 * Assemble an Antigravity native plugin bundle from `sourceRoot` and swap it atomically into `outDir`.
 * @param {{ sourceRoot?: string, outDir?: string, installPath?: string }} [options]
 * @returns {{ outDir: string, name: string, version: string, skills: number, agents: number }}
 */
export function buildAgyBundle({
  sourceRoot = DEFAULT_SOURCE_ROOT,
  outDir = DEFAULT_AGY_INSTALL_DIR,
  installPath,
} = {}) {
  const srcRoot = resolve(sourceRoot);
  const targetDir = resolve(outDir);
  const tokenPath = (installPath ? resolve(installPath) : targetDir).replace(/\\/g, '/');

  assertNoSymlinkAncestors(targetDir);
  assertNoSymlinkTree(targetDir);

  const manifestFile = join(srcRoot, '.claude-plugin', 'plugin.json');
  if (!existsSync(manifestFile)) throw new Error(`Source manifest not found: ${manifestFile}`);
  const srcManifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  if (typeof srcManifest.name !== 'string' || !srcManifest.name.trim() || typeof srcManifest.version !== 'string' || !SEMVER_RE.test(srcManifest.version)) {
    throw new Error('Source .claude-plugin/plugin.json must have a valid name and X.Y.Z version');
  }

  const parentDir = dirname(targetDir);
  mkdirSync(parentDir, { recursive: true });
  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const staging = join(parentDir, `.${srcManifest.name}-agy-staging-${token}`);
  const backup = join(parentDir, `.${srcManifest.name}-agy-backup-${token}`);

  try {
    mkdirSync(staging, { recursive: true });

    // 1. plugin.json and hooks.json
    const agyManifest = {
      name: srcManifest.name,
      displayName: srcManifest.displayName ?? 'AI Harness',
      version: srcManifest.version,
      description: srcManifest.description ?? '',
      ...(srcManifest.author ? { author: srcManifest.author } : {}),
      ...(srcManifest.homepage ? { homepage: srcManifest.homepage } : {}),
      ...(srcManifest.repository ? { repository: srcManifest.repository } : {}),
      ...(srcManifest.license ? { license: srcManifest.license } : {}),
    };
    writeFileSync(join(staging, 'plugin.json'), `${JSON.stringify(agyManifest, null, 2)}\n`);
    writeFileSync(join(staging, 'hooks.json'), `${JSON.stringify(buildAgyHooksJson(srcManifest.name), null, 2)}\n`);

    // 2. skills/ — substitute ${CLAUDE_PLUGIN_ROOT} and enforce the 24KB Antigravity limit
    let skillCount = 0;
    const skillsSrc = join(srcRoot, 'skills');
    const skillsDst = join(staging, 'skills');
    mkdirSync(skillsDst, { recursive: true });
    for (const entry of readdirSync(skillsSrc, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const fromDir = join(skillsSrc, entry.name);
      const toDir = join(skillsDst, entry.name);
      copyDir(fromDir, toDir, (rel) => /(^|\/)tests(\/|$)/.test(rel) || /\.test\.m?js$/.test(rel));
      const skillMd = join(toDir, 'SKILL.md');
      if (existsSync(skillMd)) {
        const rendered = readFileSync(skillMd, 'utf8').replaceAll('${CLAUDE_PLUGIN_ROOT}', tokenPath);
        const bytes = Buffer.byteLength(rendered, 'utf8');
        if (bytes > MAX_AGY_SKILL_BYTES) {
          throw new Error(`skills/${entry.name}/SKILL.md: rendered size ${bytes} bytes exceeds ${MAX_AGY_SKILL_BYTES}-byte (24KB) Antigravity cap`);
        }
        writeFileSync(skillMd, rendered);
        skillCount += 1;
      }
    }
    if (skillCount === 0) throw new Error('Bundle contains 0 skills');

    // 3. Optional agents/*.md with model alias mapping (omitted if source has no agents/ directory)
    let agentCount = 0;
    const agentsSrc = join(srcRoot, 'agents');
    const agentsDst = join(staging, 'agents');
    const hasAgents = existsSync(agentsSrc);
    if (hasAgents) {
      const mdFiles = readdirSync(agentsSrc, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md'));
      if (mdFiles.length > 0) {
        mkdirSync(agentsDst, { recursive: true });
        for (const entry of mdFiles) {
          const raw = readFileSync(join(agentsSrc, entry.name), 'utf8');
          writeFileSync(join(agentsDst, entry.name), transformAgentMarkdown(raw, entry.name));
          agentCount += 1;
        }
      }
    }

    // 4. Runtime files (exclude Claude hooks.json and test suites)
    const isTest = (/** @type {string} */ rel) => /(^|\/)tests(\/|$)/.test(rel) || /\.test\.m?js$/.test(rel);
    copyDir(join(srcRoot, 'hooks'), join(staging, 'hooks'), (rel) => rel === 'hooks.json' || isTest(rel));
    copyDir(join(srcRoot, 'scripts'), join(staging, 'scripts'), isTest);
    copyDir(join(srcRoot, 'templates'), join(staging, 'templates'));
    copyDir(join(srcRoot, 'reference'), join(staging, 'reference'));

    // 5. Atomic swap with rollback on failure
    const hadTarget = existsSync(targetDir);
    if (hadTarget) renameSync(targetDir, backup);
    try {
      renameSync(staging, targetDir);
    } catch (swapError) {
      if (hadTarget && existsSync(backup) && !existsSync(targetDir)) renameSync(backup, targetDir);
      throw swapError;
    }
    if (hadTarget) rmSync(backup, { recursive: true, force: true });

    return { outDir: targetDir, name: srcManifest.name, version: srcManifest.version, skills: skillCount, agents: agentCount };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Verify a built Antigravity bundle directory: manifest, hooks.json targets, and <=24KB SKILL.md files.
 * @param {string} bundleDir
 * @returns {{ errors: string[], checked: number }}
 */
export function verifyAgyBundle(bundleDir) {
  /** @type {string[]} */
  const errors = [];
  let checked = 0;

  const pluginPath = join(bundleDir, 'plugin.json');
  const hooksPath = join(bundleDir, 'hooks.json');
  if (!existsSync(pluginPath)) {
    errors.push('agy bundle: missing plugin.json');
    return { errors, checked };
  }
  checked += 1;
  const manifest = JSON.parse(readFileSync(pluginPath, 'utf8'));
  if (!manifest.name || !SEMVER_RE.test(manifest.version ?? '')) {
    errors.push('agy bundle: plugin.json has invalid name or version');
  }

  if (!existsSync(hooksPath)) {
    errors.push('agy bundle: missing hooks.json');
  } else {
    checked += 1;
    const hooksRoot = JSON.parse(readFileSync(hooksPath, 'utf8'));
    const entry = hooksRoot[manifest.name];
    if (!entry || typeof entry !== 'object') {
      errors.push(`agy bundle: hooks.json missing top-level key "${manifest.name}"`);
    } else {
      const commands = [];
      for (const [ev, list] of Object.entries(entry)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (typeof item?.command === 'string') commands.push([ev, item.command]);
          if (Array.isArray(item?.hooks)) {
            for (const sub of item.hooks) {
              if (typeof sub?.command === 'string') commands.push([ev, sub.command]);
            }
          }
        }
      }
      for (const [ev, cmd] of commands) {
        checked += 1;
        for (const m of cmd.matchAll(/\.\/([^\s"']+)/g)) {
          if (!existsSync(join(bundleDir, m[1]))) {
            errors.push(`agy bundle hooks.json (${ev}): missing script ${m[1]}`);
          }
        }
      }
    }
  }

  const skillsDir = join(bundleDir, 'skills');
  if (!existsSync(skillsDir)) {
    errors.push('agy bundle: missing skills/ directory');
  } else {
    const dirs = readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    if (dirs.length === 0) errors.push('agy bundle: 0 skills found');
    for (const d of dirs) {
      checked += 1;
      const md = join(skillsDir, d.name, 'SKILL.md');
      if (!existsSync(md)) {
        errors.push(`agy bundle: skills/${d.name}/SKILL.md missing`);
        continue;
      }
      const text = readFileSync(md, 'utf8');
      if (text.includes('${CLAUDE_PLUGIN_ROOT}')) {
        errors.push(`agy bundle: skills/${d.name}/SKILL.md still contains unexpanded \${CLAUDE_PLUGIN_ROOT}`);
      }
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > MAX_AGY_SKILL_BYTES) {
        errors.push(`agy bundle: skills/${d.name}/SKILL.md (${bytes} bytes) exceeds 24KB cap`);
      }
    }
  }

  return { errors, checked };
}
