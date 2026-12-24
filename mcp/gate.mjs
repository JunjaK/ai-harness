#!/usr/bin/env node
// Resident stdio MCP Gate server: serves `pre_bash` (git-memo cached) and opt-in `narration_language`.
// Uses LF-only line splitting so U+2028/U+2029 inside JSON payloads never splits a message.

import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

import { judgeBash, judgeFailure } from '../hooks/lib/bash-judge.mjs';
import { enableGitMemo } from '../hooks/lib/git-memo.mjs';
import { narrationCheck } from '../hooks/lib/narration-language.mjs';

const PRE_BASH_TOOL = {
  name: 'pre_bash',
  description: 'ai-harness hook internal: evaluate a Bash command against project guardrails before execution.',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      cwd: { type: 'string' },
      permission_mode: { type: 'string' },
    },
    required: ['command', 'cwd'],
  },
};

const NARRATION_TOOL = {
  name: 'narration_language',
  description: 'ai-harness hook internal: emit a non-blocking Korean reminder when pre-tool narration is written in English (opt-in).',
  inputSchema: {
    type: 'object',
    properties: {
      transcript_path: { type: 'string' },
      tool_use_id: { type: 'string' },
      cwd: { type: 'string' },
    },
    required: ['transcript_path', 'tool_use_id', 'cwd'],
  },
};

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/** @param {string} why */
function refuse(why) {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[guardrails] deny — gate hook ${why}. Ask the user to run the command directly.`,
    },
  });
}

/**
 * Evaluate `pre_bash` MCP tool call and return hook JSON string ('{}' when allowed).
 * @param {any} args
 * @param {{ projectDir?: string, ghBase?: (dir: string, sel: string) => string | null }} [options]
 * @returns {string}
 */
export function preBash(args, options = {}) {
  if (typeof args?.command !== 'string' || !args.command.trim()) return refuse('did not receive a command');
  if (typeof args?.cwd !== 'string' || !isAbsolute(args.cwd) || !existsSync(args.cwd)) {
    return refuse('received a missing or non-existent working directory');
  }
  const input = {
    tool_name: 'Bash',
    tool_input: { command: args.command },
    cwd: args.cwd,
    ...(typeof args.permission_mode === 'string' ? { permission_mode: args.permission_mode } : {}),
  };
  try {
    return judgeBash(input, options) || '{}';
  } catch (error) {
    return judgeFailure(error, input) || '{}';
  }
}

/**
 * Evaluate `narration_language` MCP tool call. Never throws or blocks; returns '{}' when clean/disabled.
 * @param {any} args
 * @param {{ env?: Record<string, string | undefined>, read?: (path: string) => string }} [options]
 * @returns {string}
 */
export function narrationLanguage(args, options = {}) {
  try {
    if (typeof args?.cwd !== 'string' || !isAbsolute(args.cwd) || !existsSync(args.cwd)) return '{}';
    return narrationCheck(args, options);
  } catch {
    return '{}';
  }
}

/**
 * Handle one JSON-RPC 2.0 request. Returns null for notifications (no id).
 * @param {any} message
 * @param {{ env?: Record<string, string | undefined>, projectDir?: string, ghBase?: (dir: string, sel: string) => string | null, read?: (path: string) => string }} [options]
 */
export function handle(message, options = {}) {
  const { id, method, params } = message ?? {};
  if (id === undefined || id === null) return null;
  const ok = (/** @type {unknown} */ result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    const asked = params?.protocolVersion;
    return ok({
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'ai-harness-gate', version: '1' },
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: [PRE_BASH_TOOL, NARRATION_TOOL] });
  if (method === 'tools/call') {
    if (params?.name === PRE_BASH_TOOL.name) {
      return ok({ content: [{ type: 'text', text: preBash(params?.arguments, options) }], isError: false });
    }
    if (params?.name === NARRATION_TOOL.name) {
      return ok({ content: [{ type: 'text', text: narrationLanguage(params?.arguments, options) }], isError: false });
    }
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } };
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } };
}

/**
 * Split incoming stream strictly on LF (`\n`), stripping trailing `\r`.
 * Unlike Node's `readline`, U+2028 (Line Separator) and U+2029 (Paragraph Separator) stay intact.
 * @param {(line: string) => void} onLine
 * @returns {(chunk: string) => void}
 */
export function lineSplitter(onLine) {
  let rest = '';
  return (chunk) => {
    rest += chunk;
    for (let at = rest.indexOf('\n'); at !== -1; at = rest.indexOf('\n')) {
      const line = rest.slice(0, at).replace(/\r$/, '');
      rest = rest.slice(at + 1);
      if (line !== '') onLine(line);
    }
  };
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  enableGitMemo();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', lineSplitter((line) => {
    /** @type {unknown} */
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const reply = handle(message);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }));
}
