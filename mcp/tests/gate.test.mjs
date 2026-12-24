// Unit tests for mcp/gate.mjs (resident stdio MCP Gate server).
// Run: node --test mcp/tests/gate.test.mjs

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { handle, lineSplitter, narrationLanguage, preBash } from '../gate.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE_SCRIPT = join(REPO_ROOT, 'mcp', 'gate.mjs');
const PRESETS = join(REPO_ROOT, 'hooks', 'guardrails', 'presets');

describe('mcp/gate.mjs protocol and lineSplitter', () => {
  it('negotiates protocol version, responds to ping & tools/list, ignores notifications', () => {
    assert.equal(handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    const init = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(init?.result.protocolVersion, '2025-03-26');
    assert.equal(init?.result.serverInfo.name, 'ai-harness-gate');
    assert.deepEqual(handle({ jsonrpc: '2.0', id: 2, method: 'ping' })?.result, {});
    const tools = handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })?.result.tools.map((t) => t.name);
    assert.deepEqual(tools, ['pre_bash', 'narration_language']);
    assert.equal(handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } })?.error.code, -32602);
    assert.equal(handle({ jsonrpc: '2.0', id: 5, method: 'unknown/method' })?.error.code, -32601);
  });

  it('splits strictly on LF and keeps U+2028 / U+2029 intact inside a single JSON message', () => {
    /** @type {string[]} */
    const lines = [];
    const feed = lineSplitter((line) => lines.push(line));
    const msg1 = JSON.stringify({ text: 'line\u2028sep\u2029para' });
    const msg2 = JSON.stringify({ ok: true });
    feed(msg1.slice(0, 10));
    feed(`${msg1.slice(10)}\r\n${msg2}\n`);
    assert.equal(lines.length, 2);
    assert.deepEqual(JSON.parse(lines[0]), { text: 'line\u2028sep\u2029para' });
    assert.deepEqual(JSON.parse(lines[1]), { ok: true });
  });
});

describe('mcp/gate.mjs pre_bash and narration_language', () => {
  it('fails closed on missing command or non-existent cwd and enforces guardrails via stdio', () => {
    const missingCmd = JSON.parse(preBash({ command: '  ', cwd: REPO_ROOT }));
    assert.equal(missingCmd.hookSpecificOutput.permissionDecision, 'deny');
    const missingCwd = JSON.parse(preBash({ command: 'git status', cwd: '/nonexistent/path/for/gate' }));
    assert.equal(missingCwd.hookSpecificOutput.permissionDecision, 'deny');

    const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-gate-')));
    try {
      execFileSync('git', ['init', '-q', '-b', 'main', root]);
      execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
      mkdirSync(join(root, '.claude', 'project-profile'), { recursive: true });
      copyFileSync(join(PRESETS, 'solo-pr.json'), join(root, '.claude', 'project-profile', 'guardrails.json'));

      const requests = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pre_bash', arguments: { command: 'git status', cwd: root } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pre_bash', arguments: { command: 'git push --force origin main', cwd: root } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pre_bash', arguments: { command: 'echo "safe\u2028line"', cwd: root } } }),
      ].join('\n') + '\n';

      const res = spawnSync(process.execPath, [GATE_SCRIPT], { input: requests, encoding: 'utf8', timeout: 10_000 });
      assert.equal(res.status, 0, res.stderr);
      const replies = res.stdout.trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(replies.length, 4);
      assert.equal(replies[1].result.content[0].text, '{}');
      assert.equal(JSON.parse(replies[2].result.content[0].text).hookSpecificOutput.permissionDecision, 'deny');
      assert.equal(replies[3].result.content[0].text, '{}');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('narration_language respects opt-in setting and returns reminder when enabled', () => {
    const transcript = JSON.stringify({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [
          { type: 'text', text: 'Let me check all the tests before reporting completion.' },
          { type: 'tool_use', id: 'tu1', name: 'Bash' },
        ],
      },
    });
    assert.equal(narrationLanguage({ transcript_path: '/x', tool_use_id: 'tu1', cwd: REPO_ROOT }, { env: {}, read: () => transcript }), '{}');
    const out = narrationLanguage(
      { transcript_path: '/x', tool_use_id: 'tu1', cwd: REPO_ROOT },
      { env: { CLAUDE_PLUGIN_OPTION_KOREAN_REPLY: 'true' }, read: () => transcript },
    );
    assert.match(out, /PostToolUse/);
    assert.match(out, /한글/);
  });
});
