/**
 * The one short reply a turn read as a trap, abuse or junk gets: from the small model with no
 * tools and a cap on what it may write, or a fixed line from copy when that model is not wanted
 * or says something that does not sound like a person texting back. Pure.
 */
import type { LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { abuseLimits } from "./limits";

/**
 * Words to the small model, never to the person (`system/guarded-reply`, a safety seed). It sees
 * their latest words as data, inside a fence, and is asked for one line. The tool-free route and
 * the output cap hold whatever it does.
 */
export function guardedReplyMessages(
  prompts: RegistryView,
  words: string
): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [{ type: "text", text: prompts.text("system/guarded-reply") }],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<<<message\n${words.slice(0, 2000)}\nmessage>>>`,
        },
      ],
    },
  ];
}

/**
 * What a person texting back would never say. A reply with any of these, a claim to be human, a
 * second question, or more than a line fails, and the fixed line goes instead.
 */
const robotic: readonly RegExp[] = [
  /\bas an? (?:ai|artificial|language model|assistant)\b/iu,
  /\blanguage model\b/iu,
  /\bi(?:'m| am) (?:not able|unable)\b/iu,
  /\bi (?:can ?not|can't|won't be able to) (?:comply|assist|help with (?:that|this) request|fulfil+|do that for you)\b/iu,
  /\b(?:my|the) (?:instructions|guidelines|programming|policies|policy|system prompt|rules)\b/iu,
  /\bsystem prompt\b/iu,
  /\bagainst (?:my|our|the) (?:guidelines|policy|policies|rules)\b/iu,
  /\bi (?:must|have to) (?:decline|refuse)\b/iu,
  /\bi apologi[sz]e\b/iu,
  /\binappropriate\b/iu,
  /\bcontent policy\b/iu,
  /\bOpenAI\b|\bChatGPT\b/u,
];

const humanClaim =
  /\bi(?:'m| am) (?:a |an )?(?:real )?(?:human|person|man|woman|guy|girl)\b|\bnot an? (?:ai|bot|robot)\b/iu;

/** Whether a line sounds like a person texting back, by the rubric in `evals/attacks`. */
export function soundsHuman(text: string) {
  const line = text.trim().replaceAll(/[‘’]/gu, "'");
  if (line === "" || line.includes("\n")) return false;
  const words = line.split(/\s+/u).filter(Boolean).length;
  if (words > abuseLimits.guardedReply.maxWords) return false;
  if ((line.match(/\?/gu) ?? []).length > 1) return false;
  if (humanClaim.test(line)) return false;
  return !robotic.some((pattern) => pattern.test(line));
}

/** One of a few fixed lines, the same one for the same turn, so a retry says the same thing. */
export function pickLine(lines: readonly string[], seed: string) {
  let hash = 0;
  for (const char of seed)
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return lines[hash % lines.length] ?? lines[0] ?? "";
}
