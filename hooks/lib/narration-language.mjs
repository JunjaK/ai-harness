// PostToolUse narration-language check: non-blocking Korean reminder when pre-tool narration is English.
// Respects the opt-in Korean reply setting (CLAUDE_PLUGIN_OPTION_KOREAN_REPLY / AI_HARNESS_KOREAN_REPLY).

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

import { countSentences, isKoreanReplyEnabled } from './reply-language.mjs';

const TAIL_BYTES = 512 * 1024;

export const NARRATION_REMINDER =
  '[ai-harness] 방금 도구 호출 앞에 쓴 진행 안내가 영어 문장이었습니다. 사용자에게 보이는 진행 안내는 한글 문장으로 씁니다. 개발 용어·코드 식별자·경로·명령은 영어 그대로 둡니다. 다음 안내부터 한글로 씁니다.';

/**
 * Read the last `maxBytes` of a transcript file, dropping a potentially partial leading line.
 * @param {string} path
 * @param {number} maxBytes
 */
function readTail(path, maxBytes) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    return start === 0 ? text : text.slice(text.indexOf('\n') + 1);
  } finally {
    closeSync(fd);
  }
}

/**
 * Extract the text narration paired with `toolUseId` in the same assistant message.
 * Only triggers on the first `tool_use` block of that message to avoid duplicate reminders.
 * @param {string} transcript
 * @param {string} toolUseId
 * @returns {string | null}
 */
export function narrationFor(transcript, toolUseId) {
  /** @type {string | null} */
  let messageId = null;
  /** @type {Map<string, { type: string, id?: string, text?: string }[]>} */
  const byMessage = new Map();
  for (const line of transcript.split(/\r?\n/)) {
    if (!line.includes('"assistant"')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const message = entry?.message;
    if (entry?.type !== 'assistant' || typeof message?.id !== 'string' || !Array.isArray(message.content)) continue;
    const list = byMessage.get(message.id) ?? [];
    list.push(...message.content);
    byMessage.set(message.id, list);
    if (message.content.some((/** @type {any} */ b) => b?.type === 'tool_use' && b.id === toolUseId)) messageId = message.id;
  }
  if (!messageId) return null;
  const blocks = byMessage.get(messageId) ?? [];
  const firstTool = blocks.find((b) => b?.type === 'tool_use');
  if (firstTool?.id !== toolUseId) return null;
  const text = blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
  return text || null;
}

/**
 * Return true when English sentences outnumber Korean sentences (at least 1 English sentence).
 * @param {string | null} text
 */
export function englishNarration(text) {
  const { english, korean } = countSentences(text);
  return english >= 1 && english > korean;
}

/**
 * Run PostToolUse narration check. Returns '{}' when opt-in is off, clean, or unreadable.
 * @param {{ transcript_path?: unknown, tool_use_id?: unknown }} args
 * @param {{ env?: Record<string, string | undefined>, read?: (path: string) => string }} [options]
 * @returns {string}
 */
export function narrationCheck(args, { env = process.env, read = (path) => readTail(path, TAIL_BYTES) } = {}) {
  if (!isKoreanReplyEnabled(env)) return '{}';
  const { transcript_path: path, tool_use_id: id } = args ?? {};
  if (typeof path !== 'string' || !path || typeof id !== 'string' || !id) return '{}';
  let transcript;
  try {
    transcript = read(path);
  } catch {
    return '{}';
  }
  if (!englishNarration(narrationFor(transcript, id))) return '{}';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: NARRATION_REMINDER,
    },
  });
}
