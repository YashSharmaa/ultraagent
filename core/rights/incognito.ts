/**
 * Incognito, pure (TS-08, decision RR13). While a direct chat is in incognito nothing said in it is
 * remembered (no new memory is written; what is kept may still be read and forgotten), nothing is
 * filed from their inbox, and no file or voice
 * note of it is kept for code. Its words are kept only while it lasts, because a conversation needs
 * them, and when it ends they go with its session and with what was made or set up in it.
 *
 * It ends when they say so, or a day after their last message in it, and their next message then
 * says so, so nobody goes on believing it is still on. What still has to be kept is said plainly
 * when it starts: the ledger's record of what was done (with no words in it), what they agreed to,
 * and counts with no words; and where a market's floor keeps messages, those are sealed under it
 * as every deletion seals them.
 */
import type { RightsCopy } from "./copy";

export const incognitoLimits = {
  /** A day after their last message in it, it ends by itself. */
  quietHours: 24,
  /** A window that ended by itself waits this long for their next message to say so. */
  toldWithinDays: 30,
} as const;

const hourMs = 60 * 60 * 1000;

/** What its end deletes, in the order the line says them. */
const incognitoStores = [
  "messages",
  "session",
  "made",
  "set_up",
  "work",
] as const;
type IncognitoStore = (typeof incognitoStores)[number];
export type IncognitoCounts = Readonly<Partial<Record<IncognitoStore, number>>>;

/**
 * Whether a window has gone a day without a message from them: from its start, or from their
 * newest message in it, whichever is later.
 */
export function incognitoLapsed(input: {
  readonly startedAt: number;
  readonly lastMessageAt: number | undefined;
  readonly now: number;
}) {
  const last = Math.max(input.startedAt, input.lastMessageAt ?? 0);
  return input.now - last >= incognitoLimits.quietHours * hourMs;
}

const storeWords = {
  messages: "incognitoMessages",
  session: "incognitoSession",
  made: "incognitoMade",
  set_up: "incognitoSetUp",
  work: "incognitoWork",
} as const satisfies Readonly<Record<IncognitoStore, keyof RightsCopy>>;

function fill(template: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{{${key}}}`, value),
    template
  );
}

function inARow(items: readonly string[], and: string) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1) ?? ""}`;
}

/** The two lines that start it: what it does, and what still has to be kept. */
export function incognitoStartLines(copy: RightsCopy) {
  return [copy.incognitoOn, copy.incognitoStillKept];
}

/** The line that ends it, naming what went by store and count. */
export function incognitoEndLine(copy: RightsCopy, counts: IncognitoCounts) {
  const went = incognitoStores.flatMap((store) => {
    const count = counts[store] ?? 0;
    return count > 0
      ? [fill(copy[storeWords[store]], { count: String(count) })]
      : [];
  });
  return went.length === 0
    ? copy.incognitoOffNothing
    : fill(copy.incognitoOff, { deleted: inARow(went, copy.shortAnd) });
}
