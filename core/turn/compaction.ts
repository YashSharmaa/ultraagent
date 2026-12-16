/**
 * When the channel asks for a conversation to be summarised, and what a summarised one must not
 * send again (decision XD5). Pure.
 *
 * The channel compacts between turns, so nobody waits through it (IC6). It used to ask whenever a
 * call cost 3% of the window by the vendor's count, but a founder's every-feature tool list and
 * system text alone are about 34,000 tokens, so every one of their calls crossed the line and their
 * conversation was summarised after every turn, two messages in. Now what was said has to be past
 * a floor of its own as well.
 *
 * A summary is followed by a copy of the last thing they sent, files included, so the agent can go
 * on with it (the framework's resumption replay). On the next turn that copy reads as their newest
 * message with no answer after it, which is what marks a document as the turn's own, so a PDF from
 * the turn before went again with a message that never carried it (H10 says a document goes once).
 */
import type { ModelObservation } from "../ports/llm";
import { toolResultBound } from "./tool-results";

/**
 * A share of the context window. Past this, the next time the person is not waiting the
 * conversation gets compacted: about 31,500 tokens on a one million token window, counted as the
 * framework counts them, with any tool list a route left off the wire (IC1, IC6). At this share
 * there is still a page's room before the framework would compact while someone waits.
 */
const compactSoonAt = 0.03;

/**
 * Below this share of the window what was said is short, whatever the call cost: about 10,000
 * tokens of conversation on a one million token window.
 */
const shortConversationBelow = 0.01;

/**
 * The framework's own line, as a share of the window: past it, it compacts inside a turn while
 * the person waits, 99,750 tokens on OpenAI's 1,050,000 (decision XI2). The agent sets it from
 * here (`compaction.threshold`), so the two cannot drift apart.
 */
export const inTurnCompactionShare = 0.095;

/**
 * Room kept for one more tool result at the bound every result is held to on the wire, about
 * 8,000 tokens. The framework counts a new result whole, before that bound, so one larger than
 * the bound can still take it past its line: this is a floor, not a guarantee (CS4).
 */
const nextResultTokens = Math.ceil(toolResultBound.chars / 4);

/**
 * How long a conversation must be quiet before the channel compacts it (decision CS4). People
 * write in bursts, and a message sent while a summary is being written waits behind it: a few
 * minutes of quiet means the burst is over, and from there the person is almost never waiting.
 */
export const quietSpellMs = 5 * 60_000;

/**
 * What the channel asks for once this turn has settled (IC6, XD5, CS4): nothing for a short
 * conversation; `soon` at the usual line, which waits for a quiet spell; `now` once one more turn
 * with a full-size tool result could take the framework's own count past its line, where it would
 * compact while they wait, so at the cap the channel compacts at once, as it always did.
 */
export function compactionAsk(
  observation: Extract<ModelObservation, { readonly type: "finished" }>,
  window: number
): "none" | "soon" | "now" {
  const sent = observation.inputTokens ?? 0;
  const conversation = sent - (observation.fixedTokens ?? 0);
  const counted = sent + (observation.unsentToolTokens ?? 0);
  if (
    counted < window * compactSoonAt ||
    conversation < window * shortConversationBelow
  ) {
    return "none";
  }
  return counted + nextResultTokens >= window * inTurnCompactionShare
    ? "now"
    : "soon";
}

/** A message of a call, read only as far as finding a summary's replay needs. */
interface MessageRead {
  readonly role: string;
  /** Its words, its text parts joined. */
  readonly text: string;
  readonly hasDocument: boolean;
}

/**
 * Where a summary's replay of an earlier turn is, when it carries a document that must not go
 * again, or undefined. The replay is the first message of theirs after the summary (the framework
 * keeps only what came after their last message, then adds the copy); it is an earlier turn's when
 * a message of theirs comes after it, which is the turn being answered. Where nothing comes after
 * it, it is the turn being answered itself, after a compaction mid-turn, and keeps everything.
 * `head` is the framework's own words at the head of a summary, which the caller pins.
 */
export function replayedTurnAt(
  messages: readonly MessageRead[],
  head: string
): number | undefined {
  const first = messages.findIndex((message) => message.role !== "system");
  const marker = messages[first];
  if (
    marker?.role !== "user" ||
    marker.text.trim() !== head ||
    messages[first + 1]?.role !== "assistant"
  ) {
    return undefined;
  }
  const replay = messages.findIndex(
    (message, index) => index > first + 1 && message.role === "user"
  );
  if (replay === -1 || messages[replay]?.hasDocument !== true) return undefined;
  const answered = messages.some(
    (message, index) => index > replay && message.role === "user"
  );
  return answered ? replay : undefined;
}
