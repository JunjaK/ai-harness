// Unit tests for hooks/lib/narration-language.mjs.
// Run: node --test hooks/tests/narration-language.test.mjs

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { englishNarration, NARRATION_REMINDER, narrationCheck, narrationFor } from '../lib/narration-language.mjs';

function makeTranscript(entries) {
  return entries.map((e) => JSON.stringify(e)).join('\n');
}

describe('narrationFor', () => {
  it('extracts narration only for the first tool_use block in an assistant message', () => {
    const transcript = makeTranscript([
      {
        type: 'assistant',
        message: {
          id: 'msg_1',
          content: [
            { type: 'text', text: 'Let me inspect the repository configuration files right now.' },
            { type: 'tool_use', id: 'tool_a', name: 'Read' },
            { type: 'tool_use', id: 'tool_b', name: 'Read' },
          ],
        },
      },
    ]);
    assert.equal(narrationFor(transcript, 'tool_a'), 'Let me inspect the repository configuration files right now.');
    assert.equal(narrationFor(transcript, 'tool_b'), null);
    assert.equal(narrationFor(transcript, 'tool_missing'), null);
  });
});

describe('englishNarration', () => {
  it('flags English prose narration and allows Korean narration with developer terms', () => {
    assert.equal(englishNarration('Now I will inspect the package configuration before making edits.'), true);
    assert.equal(englishNarration('먼저 package.json과 git status를 확인하겠습니다.'), false);
    assert.equal(englishNarration('```ts\nconst answer = "This is English inside code";\n```'), false);
    assert.equal(englishNarration('Done.'), false);
    assert.equal(englishNarration(null), false);
  });
});

describe('narrationCheck', () => {
  const transcript = makeTranscript([
    {
      type: 'assistant',
      message: {
        id: 'msg_2',
        content: [
          { type: 'text', text: 'Checking the test suite and build pipeline now.' },
          { type: 'tool_use', id: 'tool_1', name: 'Bash' },
        ],
      },
    },
  ]);

  it('stays silent unless opt-in korean_reply env var is enabled', () => {
    assert.equal(
      narrationCheck({ transcript_path: '/fake/t.jsonl', tool_use_id: 'tool_1' }, { env: {}, read: () => transcript }),
      '{}',
    );
  });

  it('emits non-blocking PostToolUse additionalContext when opt-in is enabled and narration is English', () => {
    const out = narrationCheck(
      { transcript_path: '/fake/t.jsonl', tool_use_id: 'tool_1' },
      { env: { CLAUDE_PLUGIN_OPTION_KOREAN_REPLY: 'true' }, read: () => transcript },
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.equal(parsed.hookSpecificOutput.additionalContext, NARRATION_REMINDER);
  });

  it('returns empty JSON cleanly when transcript cannot be read', () => {
    const out = narrationCheck(
      { transcript_path: '/missing.jsonl', tool_use_id: 'tool_1' },
      { env: { AI_HARNESS_KOREAN_REPLY: 'true' }, read: () => { throw new Error('ENOENT'); } },
    );
    assert.equal(out, '{}');
  });
});
