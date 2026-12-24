// Shared sentence-language counter and Stop hook decision logic for Claude, Codex, and Antigravity.

import { agyStopAlreadyContinued, agyStopOutput } from './agy-io.mjs';

/** Minimum words for a line to count as an English sentence (skips "Done." / "All tests pass."). */
const MIN_WORDS = 4;
/** Minimum English sentences before a final reply is sent back for rewrite. */
const MIN_SENTENCES = 2;

export const REWRITE_REASON =
  '[harness] The reply you just wrote is in English sentences, but replies to this user are in Korean. Rewrite the same content as Korean sentences and end the turn. Keep developer terms, code identifiers, paths and commands in English. If the user explicitly asked for this reply in English, do not rewrite — end the turn as it is.';

/**
 * Count Korean and English prose sentences after stripping code blocks, inline code, URLs, and paths.
 * @param {unknown} text
 * @returns {{ english: number, korean: number }}
 */
export function countSentences(text) {
  if (typeof text !== 'string') return { english: 0, korean: 0 };
  const prose = text
    .replace(/(```|~~~)[\s\S]*?\1/g, '\n')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:[\w.~-]*[\\/])+[\w.-]+/g, ' ');
  let english = 0;
  let korean = 0;
  for (const sentence of prose.split(/\n+|(?<=[.!?])\s+/)) {
    if (/[가-힣]/.test(sentence)) korean += 1;
    else if ((sentence.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).length >= MIN_WORDS) english += 1;
  }
  return { english, korean };
}

/**
 * Judge whether a final assistant reply should be rewritten in Korean.
 * @param {unknown} text
 * @returns {{ english: number, korean: number, block: boolean }}
 */
export function judgeReply(text) {
  const { english, korean } = countSentences(text);
  return { english, korean, block: english >= MIN_SENTENCES && english > korean };
}

/**
 * Check whether opt-in Korean reply / narration checking is enabled in env.
 * @param {Record<string, string | undefined>} env
 * @returns {boolean}
 */
export function isKoreanReplyEnabled(env) {
  return env?.CLAUDE_PLUGIN_OPTION_KOREAN_REPLY === 'true' || env?.AI_HARNESS_KOREAN_REPLY === 'true';
}

/**
 * Compute Stop hook stdout across Claude, Codex, and Antigravity.
 * @param {Record<string, unknown>} input
 * @param {Record<string, string | undefined>} env
 * @param {{ agy?: boolean }} [options]
 * @returns {string}
 */
export function decide(input, env, { agy = false } = {}) {
  if (!isKoreanReplyEnabled(env)) return agy ? agyStopOutput('') : '';
  if (agy) {
    if (agyStopAlreadyContinued(input)) return agyStopOutput('');
    const reply = input?.last_assistant_message ?? input?.assistantMessage;
    return judgeReply(reply).block ? agyStopOutput(REWRITE_REASON) : agyStopOutput('');
  }
  if (input?.stop_hook_active === true || input?.stop_hook_active === 'true') return '';
  if (!judgeReply(input?.last_assistant_message).block) return '';
  return JSON.stringify({ decision: 'block', reason: REWRITE_REASON });
}
