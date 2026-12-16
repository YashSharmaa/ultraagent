/**
 * The chat-style layer for Claude models through OpenRouter (KC10). On the model test of
 * 2026-11-14 Opus 5.5 wrote markdown lists, long replies and
 * unasked emoji, and once sent its own planning note ("Need current facts; search.") as a bubble.
 * The product prompt already says plain text, short, and an emoji only where a person would use
 * one; the layer says it again in the terms this family follows, as the last system line of a
 * call that writes to a person. Other models get nothing, so the reply route on today's model is
 * unchanged byte for byte.
 *
 * The words are the prompt registry's (`wire-note/chat-style`, registry batch 6, decision PRG191),
 * byte for byte the ones this file held, put on the call by the route model (`withChatStyle`):
 * this adapter says only which of its models take them.
 */

/** The family the layer is for, by OpenRouter's own model ids. */
const family = /^anthropic\//u;

/** Whether a model takes the chat-style note: the family's, and no other. */
export function takesChatStyle(modelId: string) {
  return family.test(modelId);
}
