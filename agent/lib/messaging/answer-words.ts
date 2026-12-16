/**
 * A person's message reaches their session as words, never as an answer to an approval (LPA1).
 *
 * The framework answers the oldest open approval from any plain-text message that reads as one of
 * its options: their ids, their labels or their numbers ("approve", "Deny", "1"), past every check
 * of ours. That is a yes bound to no question: a reply to something else, or a line sent before the
 * question reached them. Every answer a person gives an approval is taken in our own code, bound to
 * the question it answers (`events.ts`, `channel-signals.ts`, `app/approvals.ts`), so a plain-text
 * message that would read as one goes as a text part instead, which the framework reads as words.
 */
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { z } from "zod";

/** An approval's options as the framework makes them, in its order: their ids are their labels. */
const approvalOptions: readonly string[] = [APPROVE_OPTION_ID, DENY_OPTION_ID];

/** The framework's own reading of typed text against an approval's options, exactly. */
function readsAsApprovalAnswer(text: string) {
  const said = text.trim().toLowerCase();
  if (said === "") return false;
  if (approvalOptions.includes(said)) return true;
  const place = Number(said);
  return (
    Number.isInteger(place) && place > 0 && place <= approvalOptions.length
  );
}

/**
 * A yes is an answer to a question only when written once it was put to them (LPA3, LPX1): one
 * sent before it reached them, delivered late, was about something else. When they sent it is
 * their channel's clock, and a time that cannot be read is not after.
 */
export function writtenOnceAsked(occurredAt: string, askedAt: Date) {
  const sent = Date.parse(occurredAt);
  return Number.isFinite(sent) && sent >= askedAt.getTime();
}

/** A message that is plain text, the one kind the framework reads as an answer. */
const plainText = z.string();

/** What goes to the session: the same words, as a part where plain text would be an answer. */
export function asWordsOnly<T>(
  message: T
): T | { type: "text"; text: string }[] {
  const text = plainText.safeParse(message);
  return text.success && readsAsApprovalAnswer(text.data)
    ? [{ type: "text", text: text.data }]
    : message;
}
