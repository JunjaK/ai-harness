// Manifest, hook, preset, and MCP reference consistency checks for Claude & Codex adapters.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const CLAUDE_ROOT_RE = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"'\s]+)/g;
const CODEX_ROOT_RE = /\$\{PLUGIN_ROOT\}\/([^"'\s]+)/g;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

/**
 * @param {string} root
 * @param {string} relPath
 * @param {string[]} errors
 */
function readJson(root, relPath, errors) {
  const file = join(root, relPath);
  if (!existsSync(file)) {
    errors.push(`${relPath}: file not found`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    errors.push(`${relPath}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}

/**
 * Resolve the Codex plugin root declared by `.agents/plugins/marketplace.json`.
 * @param {string} root
 * @param {any} codexMarketplace
 * @param {string[]} errors
 * @returns {{ pluginRoot: string, relPrefix: string }}
 */
export function resolveCodexPluginRoot(root, codexMarketplace, errors) {
  const raw = codexMarketplace?.plugins?.[0]?.source?.path;
  if (typeof raw !== 'string' || !raw.trim()) {
    errors.push('.agents/plugins/marketplace.json: missing plugins[0].source.path');
    return { pluginRoot: root, relPrefix: '' };
  }
  if (!raw.startsWith('./') && raw !== '.') {
    errors.push(`.agents/plugins/marketplace.json: source.path must be "." or start with "./" (got ${JSON.stringify(raw)})`);
  }
  const absRoot = resolve(root);
  const pluginRoot = resolve(absRoot, raw);
  const rel = relative(absRoot, pluginRoot);
  if (rel.startsWith('..') || rel === '..') {
    errors.push(`.agents/plugins/marketplace.json: source.path escapes repo root (${JSON.stringify(raw)})`);
    return { pluginRoot: absRoot, relPrefix: '' };
  }
  if (!existsSync(pluginRoot)) {
    errors.push(`.agents/plugins/marketplace.json: source.path does not exist (${JSON.stringify(raw)})`);
  }
  return { pluginRoot, relPrefix: rel ? `${rel.replace(/\\/g, '/')}/` : '' };
}

/**
 * Validate manifests, versions, metadata, hook scripts, MCP entrypoints, and guardrails presets.
 * @param {string} root
 * @returns {{ errors: string[], checked: number }}
 */
export function checkManifests(root) {
  /** @type {string[]} */
  const errors = [];
  const claudePlugin = readJson(root, '.claude-plugin/plugin.json', errors);
  const claudeMarketplace = readJson(root, '.claude-plugin/marketplace.json', errors);
  const codexMarketplace = readJson(root, '.agents/plugins/marketplace.json', errors);
  const { pluginRoot: codexRoot, relPrefix: codexPrefix } = resolveCodexPluginRoot(root, codexMarketplace, errors);
  const codexPluginRel = `${codexPrefix}.codex-plugin/plugin.json`;
  const codexPlugin = readJson(root, codexPluginRel, errors);
  const claudeHooks = readJson(root, 'hooks/hooks.json', errors);

  const codexHooksRaw = typeof codexPlugin?.hooks === 'string' ? codexPlugin.hooks : './hooks/hooks.json';
  const codexHooksRel = `${codexPrefix}${codexHooksRaw.replace(/^\.\//, '')}`;
  const codexHooks = readJson(root, codexHooksRel, errors);
  let checked = 6;

  // 1. Version & metadata consistency across the 3 plugin manifests
  const marketEntry = claudeMarketplace?.plugins?.find((/** @type {{ source?: unknown }} */ p) => p.source === './');
  if (claudeMarketplace && !marketEntry) {
    errors.push('.claude-plugin/marketplace.json: missing plugin entry with source "./"');
  }

  const versions = {
    '.claude-plugin/plugin.json': claudePlugin?.version,
    '.claude-plugin/marketplace.json': marketEntry?.version,
    [codexPluginRel]: codexPlugin?.version,
  };
  for (const [where, ver] of Object.entries(versions)) {
    if (typeof ver !== 'string' || !SEMVER_RE.test(ver)) {
      errors.push(`${where}: version must be X.Y.Z (got ${JSON.stringify(ver)})`);
    }
  }
  if (new Set(Object.values(versions)).size !== 1) {
    errors.push(`manifest versions do not match: ${JSON.stringify(versions)}`);
  }

  if (typeof claudePlugin?.version === 'string' && SEMVER_RE.test(claudePlugin.version)) {
    checked += 1;
    const changelogPath = join(root, 'CHANGELOG.md');
    if (existsSync(changelogPath)) {
      const changelog = readFileSync(changelogPath, 'utf8');
      if (!changelog.includes(`## v${claudePlugin.version}`)) {
        errors.push(`CHANGELOG.md: missing section for v${claudePlugin.version}`);
      }
    }
  }

  const codexMarketEntry = codexMarketplace?.plugins?.[0];
  const names = {
    '.claude-plugin/plugin.json': claudePlugin?.name,
    '.claude-plugin/marketplace.json': marketEntry?.name,
    [codexPluginRel]: codexPlugin?.name,
    '.agents/plugins/marketplace.json': codexMarketEntry?.name,
  };
  if (new Set(Object.values(names)).size !== 1) {
    errors.push(`plugin names do not match: ${JSON.stringify(names)}`);
  }

  if (claudePlugin && codexPlugin) {
    checked += 1;
    for (const field of ['homepage', 'repository', 'license']) {
      if (claudePlugin[field] !== codexPlugin[field]) {
        errors.push(`manifest metadata mismatch for "${field}": claude=${JSON.stringify(claudePlugin[field])} vs codex=${JSON.stringify(codexPlugin[field])}`);
      }
    }
    if (claudePlugin.author?.name !== codexPlugin.author?.name) {
      errors.push(`manifest metadata mismatch for "author.name": claude=${JSON.stringify(claudePlugin.author?.name)} vs codex=${JSON.stringify(codexPlugin.author?.name)}`);
    }
  }

  // 2. Claude hooks & MCP server references
  if (claudeHooks) {
    for (const [event, groups] of Object.entries(claudeHooks.hooks ?? {})) {
      for (const group of /** @type {{ hooks?: { type?: string, command?: string, args?: string[], server?: string }[] }[]} */ (groups)) {
        for (const handler of group.hooks ?? []) {
          checked += 1;
          if (handler.type === 'mcp_tool') {
            checkMcpHookRef(root, claudePlugin, event, handler.server, errors);
            continue;
          }
          if (handler.type !== 'command') continue;
          const texts = [handler.command, ...(Array.isArray(handler.args) ? handler.args : [])].filter((v) => typeof v === 'string');
          for (const text of texts) {
            for (const m of text.matchAll(CLAUDE_ROOT_RE)) {
              const target = m[1];
              if (!existsSync(join(root, target))) {
                errors.push(`hooks/hooks.json (${event}): referenced file does not exist: ${target}`);
              }
            }
          }
        }
      }
    }
  }

  if (claudePlugin?.mcpServers && typeof claudePlugin.mcpServers === 'object') {
    for (const [serverName, cfg] of Object.entries(claudePlugin.mcpServers)) {
      checked += 1;
      for (const arg of Array.isArray(cfg?.args) ? cfg.args : []) {
        if (typeof arg !== 'string') continue;
        for (const m of arg.matchAll(CLAUDE_ROOT_RE)) {
          const target = m[1];
          if (!existsSync(join(root, target))) {
            errors.push(`.claude-plugin/plugin.json mcpServers.${serverName}: referenced file does not exist: ${target}`);
          }
        }
      }
    }
  }
  if (existsSync(join(root, 'mcp', 'jev.mjs')) && !existsSync(join(root, 'mcp', 'jev_server.py'))) {
    errors.push('mcp/jev.mjs: companion server file mcp/jev_server.py is missing');
  }

  // 3. Codex plugin skills/hooks paths & hook script references inside the packaged plugin root
  for (const field of /** @type {const} */ (['skills', 'hooks'])) {
    if (codexPlugin?.[field] !== undefined) {
      checked += 1;
      const val = codexPlugin[field];
      if (typeof val !== 'string' || !val.startsWith('./') || val.includes('..')) {
        errors.push(`${codexPluginRel} ${field}: must start with "./" and contain no ".." (got ${JSON.stringify(val)})`);
      } else if (!existsSync(join(codexRoot, val))) {
        errors.push(`${codexPluginRel} ${field}: path does not exist: ${codexPrefix}${val.slice(2)}`);
      }
    }
  }

  if (codexHooks) {
    for (const [event, groups] of Object.entries(codexHooks.hooks ?? {})) {
      for (const group of /** @type {{ hooks?: { command?: string, commandWindows?: string }[] }[]} */ (groups)) {
        for (const handler of group.hooks ?? []) {
          checked += 1;
          for (const cmd of [handler.command, handler.commandWindows]) {
            if (typeof cmd !== 'string') continue;
            for (const m of cmd.matchAll(CODEX_ROOT_RE)) {
              const target = m[1];
              if (!existsSync(join(codexRoot, target))) {
                errors.push(`${codexHooksRel} (${event}): referenced file does not exist: ${codexPrefix}${target}`);
              }
            }
          }
        }
      }
    }
  }

  // 4. Guardrails presets (canonical hooks/guardrails/presets/, plus parity check if codex/hooks/presets/ exists)
  const claudePresetsDir = join(root, 'hooks', 'guardrails', 'presets');
  const codexPresetsDir = join(root, 'codex', 'hooks', 'presets');
  if (existsSync(claudePresetsDir)) {
    const claudeFiles = readdirSync(claudePresetsDir).filter((f) => f.endsWith('.json')).sort();
    checked += 1;
    if (claudeFiles.length === 0) {
      errors.push('hooks/guardrails/presets/: contains 0 preset JSON files');
    }
    for (const file of claudeFiles) {
      checked += 1;
      readJson(root, `hooks/guardrails/presets/${file}`, errors);
    }
    if (existsSync(codexPresetsDir)) {
      const codexFiles = readdirSync(codexPresetsDir).filter((f) => f.endsWith('.json')).sort();
      checked += 1;
      if (JSON.stringify(claudeFiles) !== JSON.stringify(codexFiles)) {
        errors.push(`guardrails presets mismatch: hooks/guardrails/presets=[${claudeFiles.join(', ')}] vs codex/hooks/presets=[${codexFiles.join(', ')}]`);
      }
      for (const file of claudeFiles) {
        const a = readJson(root, `hooks/guardrails/presets/${file}`, errors);
        const b = codexFiles.includes(file) ? readJson(root, `codex/hooks/presets/${file}`, errors) : null;
        if (a && b && JSON.stringify(a) !== JSON.stringify(b)) {
          errors.push(`guardrails preset "${file}" differs between hooks/guardrails/presets/ and codex/hooks/presets/`);
        }
      }
    }
  } else {
    errors.push('hooks/guardrails/presets/: directory not found');
  }

  return { errors, checked };
}

/**
 * @param {string} root
 * @param {any} plugin
 * @param {string} event
 * @param {unknown} server
 * @param {string[]} errors
 */
function checkMcpHookRef(root, plugin, event, server, errors) {
  if (!plugin) return;
  const m = typeof server === 'string' ? /^plugin:([^:]+):([^:]+)$/.exec(server) : null;
  if (!m || m[1] !== plugin.name) {
    errors.push(`hooks/hooks.json (${event}): mcp_tool server must be "plugin:${plugin.name}:<server>" (got ${JSON.stringify(server)})`);
    return;
  }
  const entry = plugin.mcpServers?.[m[2]];
  if (!entry) {
    errors.push(`hooks/hooks.json (${event}): mcp_tool server "${m[2]}" is not declared in .claude-plugin/plugin.json mcpServers`);
    return;
  }
  for (const arg of Array.isArray(entry.args) ? entry.args : []) {
    if (typeof arg !== 'string') continue;
    for (const match of arg.matchAll(CLAUDE_ROOT_RE)) {
      const target = match[1];
      if (!existsSync(join(root, target))) {
        errors.push(`hooks/hooks.json (${event}): MCP server "${m[2]}" target does not exist: ${target}`);
      }
    }
  }
}
