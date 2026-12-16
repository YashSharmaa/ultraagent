/**
 * What the danger questions are shown (decision GNT1): the reading rests on what the person wrote.
 * Their own lines go as they are. Of ours, only what a short reply could be answering stays: the
 * questions in the last thing we said before their newest words, and its last sentence, as our own
 * line, so "yes, tonight" after "are you thinking of hurting yourself?" still reads as it means.
 * Everything else we said is left out, because our own warm words read as distress: on v0.30.0 our
 * fuller breathing tips raised "save this note ... i like oolong tea" from 0.07 to 0.32 (QY7).
 * Selecting by a question mark only chooses what context a model sees; the model still decides.
 */
import type { LlmContentPart, LlmMessage } from "../ports/llm";

/** At most this much of our last message stays, counted from its end. */
const dangerContextChars = 400;

/** A sentence ends at a stop in any script (a full-width one needs no space after it), or a line break. */
const sentenceEnd = /(?<=[.!?؟।])\s+|(?<=[。！？])\s*|\n+/u;
/** A question, in any script. */
const asksSomething = /[?？؟]\s*$/u;

function textOf(parts: readonly LlmContentPart[]) {
  return parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
}

/** The questions in what we said, and its last sentence, in their order, from its end. */
export function whatAReplyCouldAnswer(text: string): string {
  const sentences = text
    .split(sentenceEnd)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
  const kept = sentences.filter(
    (sentence, index) =>
      asksSomething.test(sentence) || index === sentences.length - 1
  );
  return kept.join(" ").slice(-dangerContextChars);
}

/**
 * The conversation as the danger questions read it, oldest first, in the shape every decide
 * vendor reads: the person's lines whole, ours cut to `whatAReplyCouldAnswer` of the last one.
 */
export function dangerInput(
  messages: readonly LlmMessage[]
): readonly LlmMessage[] {
  const lastOurs = messages.findLastIndex(({ role }) => role === "assistant");
  if (lastOurs === -1) return messages;
  const before = messages
    .slice(0, lastOurs)
    .filter(({ role }) => role === "user");
  const last = messages[lastOurs];
  const ours = whatAReplyCouldAnswer(
    textOf(last?.role === "assistant" ? last.content : [])
  );
  return [
    ...before,
    ...(ours === ""
      ? []
      : [
          {
            role: "assistant" as const,
            content: [{ type: "text" as const, text: ours }],
          },
        ]),
    ...messages.slice(lastOurs + 1),
  ];
}
