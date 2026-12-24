// Manifest, hook, preset, and MCP reference consistency checks for Claude & Codex adapters.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
 * Validate manifests, versions, metadata, hook scripts, MCP entrypoints, and guardrails preset parity.
 * @param {string} root
 * @returns {{ errors: string[], checked: number }}
 */
export function checkManifests(root) {
  /** @type {string[]} */
  const errors = [];
  const claudePlugin = readJson(root, '.claude-plugin/plugin.json', errors);
  const claudeMarketplace = readJson(root, '.claude-plugin/marketplace.json', errors);
  const codexPlugin = readJson(root, 'codex/.codex-plugin/plugin.json', errors);
  const codexMarketplace = readJson(root, '.agents/plugins/marketplace.json', errors);
  const claudeHooks = readJson(root, 'hooks/hooks.json', errors);
  const codexHooks = readJson(root, 'codex/hooks/hooks.json', errors);
  let checked = 6;

  // 1. Version & metadata consistency across the 3 plugin manifests
  const marketEntry = claudeMarketplace?.plugins?.find((/** @type {{ source?: unknown }} */ p) => p.source === './');
  if (claudeMarketplace && !marketEntry) {
    errors.push('.claude-plugin/marketplace.json: missing plugin entry with source "./"');
  }

  const versions = {
    '.claude-plugin/plugin.json': claudePlugin?.version,
    '.claude-plugin/marketplace.json': marketEntry?.version,
    'codex/.codex-plugin/plugin.json': codexPlugin?.version,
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
    'codex/.codex-plugin/plugin.json': codexPlugin?.name,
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

  // Verify every mcpServers entry points to existing files (and mcp/jev_server.py exists alongside mcp/jev.mjs)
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

  // 3. Codex plugin skills path & codex/hooks/hooks.json references
  if (codexPlugin?.skills !== undefined) {
    checked += 1;
    const s = codexPlugin.skills;
    if (typeof s !== 'string' || !s.startsWith('./') || s.includes('..')) {
      errors.push(`codex/.codex-plugin/plugin.json skills: must start with "./" and contain no ".." (got ${JSON.stringify(s)})`);
    } else if (!existsSync(join(root, 'codex', s))) {
      errors.push(`codex/.codex-plugin/plugin.json skills: path does not exist: codex/${s.slice(2)}`);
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
              if (!existsSync(join(root, 'codex', target))) {
                errors.push(`codex/hooks/hooks.json (${event}): referenced file does not exist: codex/${target}`);
              }
            }
          }
        }
      }
    }
  }

  // 4. Guardrails preset parity between Claude (hooks/guardrails/presets/) and Codex (codex/hooks/presets/)
  const claudePresetsDir = join(root, 'hooks', 'guardrails', 'presets');
  const codexPresetsDir = join(root, 'codex', 'hooks', 'presets');
  if (existsSync(claudePresetsDir) && existsSync(codexPresetsDir)) {
    const claudeFiles = readdirSync(claudePresetsDir).filter((f) => f.endsWith('.json')).sort();
    const codexFiles = readdirSync(codexPresetsDir).filter((f) => f.endsWith('.json')).sort();
    checked += 1;
    if (JSON.stringify(claudeFiles) !== JSON.stringify(codexFiles)) {
      errors.push(`guardrails presets mismatch: hooks/guardrails/presets=[${claudeFiles.join(', ')}] vs codex/hooks/presets=[${codexFiles.join(', ')}]`);
    }
    for (const file of claudeFiles) {
      checked += 1;
      const a = readJson(root, `hooks/guardrails/presets/${file}`, errors);
      const b = codexFiles.includes(file) ? readJson(root, `codex/hooks/presets/${file}`, errors) : null;
      if (a && b && JSON.stringify(a) !== JSON.stringify(b)) {
        errors.push(`guardrails preset "${file}" differs between hooks/guardrails/presets/ and codex/hooks/presets/`);
      }
    }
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
