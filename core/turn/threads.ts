/**
 * Several unrelated messages sent together each get their own answer, threaded to the message it
 * answers, where a channel can do that. A model marks which answer is which at the start of a line,
 * and this takes the marks out, so a person never reads one and a burst that was one thought, with
 * no marks, goes out as one reply as it always did. Pure.
 */
import { joinRegistered } from "../control-plane/registry/join";
import type { RegistryView } from "../control-plane/registry/snapshot";

/** A fresh one each time, because a global pattern keeps its place between callers. */
const markerAtLineStart = () => /^\s*\[\[to:(\d{1,2})\]\]\s*/gmu;

export interface ThreadedPart {
  /** Which of their messages this answers, counting from 1. */
  readonly message: number;
  readonly text: string;
}

/** What is not marked goes with what comes after it, because a model writes a lead-in first. */
export function threadedParts(
  text: string
): readonly ThreadedPart[] | undefined {
  const marks = [...text.matchAll(markerAtLineStart())];
  if (marks.length === 0) return undefined;
  return marks.map((mark, index) => ({
    message: Number(mark[1]),
    text: text
      .slice(
        index === 0 ? 0 : mark.index + mark[0].length,
        marks[index + 1]?.index ?? text.length
      )
      .replaceAll(markerAtLineStart(), "")
      .trim(),
  }));
}

/** The mark itself, for anything that reads a reply without acting on what it says. */
export function withoutThreadMarks(text: string) {
  return text.replaceAll(markerAtLineStart(), "");
}

/** The words of `burstNote` that ask for the marks, so a reader can tell a turn was asked. */
export const threadMarkAsk = "start each answer with [[to:n]]";

/**
 * Told to a turn whose burst holds several messages, each by its number. Its last line is
 * `note/burst.marks`, whose words hold `threadMarkAsk`.
 */
export function burstNote(prompts: RegistryView, messages: readonly string[]) {
  if (messages.length < 2) return undefined;
  const listed = messages.map(
    (message, index) => `(${String(index + 1)}) ${message.slice(0, 120)}`
  );
  return joinRegistered(
    [
      prompts.text("note/burst.messages", { messages: listed.join("\n") }),
      prompts.text("note/burst.marks"),
    ],
    "\n"
  );
}

/**
 * Whether these words carry `burstNote`'s ask for thread marks: the reply may answer each message
 * on its own, threaded to it, with a lead-in before the first mark (decision BOV12).
 */
export function asksForThreadMarks(text: string) {
  return text.includes(threadMarkAsk);
}
