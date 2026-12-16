/**
 * How often anything we carry may put a new message in front of someone (decision BD2, the master
 * plan's 7B cadence rules): at most one new message an errand every 5 minutes, and one a person every
 * 2 minutes, unless it asks or answers something. A result, a question, an answer and a failure always
 * go, as new messages that notify (GAP-74). An errand that has lasted more than a day says its
 * progress once a day instead, in the morning's board. Edits in place are not new messages, and
 * nothing here holds one back. Pure.
 */

export const cadenceLimits = {
  /** One new message an errand this often, at most. */
  perErrandMs: 5 * 60_000,
  /** One new message a person this often, at most, across all their errands. */
  perPersonMs: 2 * 60_000,
  /** Past this an errand's progress goes in the morning's digest, not as messages. */
  digestAfterMs: 24 * 60 * 60_000,
} as const;

/**
 * What a new message would be. `progress` is news nobody asked for: a stage, a count, something
 * found so far, a card moved down the chat. The others are always said.
 */
export type CadenceKind =
  | "progress"
  | "asks"
  | "answers"
  | "result"
  | "failure";

export type CadenceDecision =
  | { readonly go: true }
  | {
      readonly go: false;
      /** Epoch ms when it may go, if it still has news then. */
      readonly until: number;
      readonly held: "errand" | "person";
    }
  /** It belongs in the morning's digest (the board), and is not sent as a message. */
  | { readonly go: false; readonly digest: true };

export function cadenceFor(input: {
  readonly kind: CadenceKind;
  readonly now: number;
  /** Epoch ms the errand started. */
  readonly errandStartedAt?: number | undefined;
  /** Epoch ms of this errand's last new message, of any kind. */
  readonly lastForErrandAt?: number | undefined;
  /** Epoch ms of the last new progress message to this person, from any errand. */
  readonly lastForPersonAt?: number | undefined;
  /**
   * News of a standing errand they set up to tell them (a watch that goes on, a routine on a
   * rhythm): only spaced, never folded into the morning's digest, since it is what they asked for
   * however long the errand has stood (8B, AT14).
   */
  readonly standing?: boolean | undefined;
}): CadenceDecision {
  if (input.kind !== "progress") return { go: true };
  const { now } = input;
  if (
    input.standing !== true &&
    input.errandStartedAt !== undefined &&
    now - input.errandStartedAt >= cadenceLimits.digestAfterMs
  ) {
    return { go: false, digest: true };
  }
  if (
    input.lastForErrandAt !== undefined &&
    now - input.lastForErrandAt < cadenceLimits.perErrandMs
  ) {
    return {
      go: false,
      until: input.lastForErrandAt + cadenceLimits.perErrandMs,
      held: "errand",
    };
  }
  if (
    input.lastForPersonAt !== undefined &&
    now - input.lastForPersonAt < cadenceLimits.perPersonMs
  ) {
    return {
      go: false,
      until: input.lastForPersonAt + cadenceLimits.perPersonMs,
      held: "person",
    };
  }
  return { go: true };
}

/**
 * Where a reply on an errand watch came from, as the notify gate reads it (er-r4, EC2): a party
 * the mail went To, one it copied, someone else on the thread, or a mail claiming a party's name
 * with none of the proof that places a reply.
 */
export type ErrandReplyFrom = "to" | "cc" | "someone_else" | "claimed";

/**
 * The notify gate (er-r4, EC2; plan round 4, critic highs 2 and 3): whether one placed reply on an
 * errand watch is a message of its own, which notifies, or a quiet change the case card shows in
 * place (and, where the card cannot change, the next message carries as one line). An answer, part
 * of one, an ask, a refusal and a bounce always notify, and so does any reply the typed question
 * was unsure of, read as an answer (fail toward telling); a due chase is a line of its own as well.
 * Of acknowledgements and away notices only a To party's notifies, and only the first since the
 * question was asked, or one that carries a promise of when other than the one that party last
 * told (er-last, EJ2: a moved promise moves the chase, so it is said with its new date, never kept
 * quiet): a CC desk's auto-reply, a later acknowledgement with no new promise and someone else's
 * never do, so Booking.com's reply landing first never takes IndiGo's line. A mail claiming a
 * party's name notifies only where it asks them for something, as a warning that relays nothing of
 * it. Pure.
 */
export function errandReplyNotifies(input: {
  readonly kind:
    | "acknowledged"
    | "answer"
    | "partial"
    | "needs_you"
    | "declined"
    | "bounce"
    | "away";
  /** Whether the typed question was sure of the kind; a bounce code proves is sure. */
  readonly sure: boolean;
  readonly from: ErrandReplyFrom;
  /** No To party's acknowledgement has notified since this question was asked. */
  readonly firstToAck: boolean;
  /**
   * It carries a promise other than the one its party's last notified acknowledgement since the
   * question carried: a first promise, or a moved one (er-last, EJ2).
   */
  readonly newPromise: boolean;
}): boolean {
  if (input.from === "claimed") return input.kind === "needs_you";
  if (!input.sure) return true;
  if (input.kind !== "acknowledged" && input.kind !== "away") return true;
  return input.from === "to" && (input.firstToAck || input.newPromise);
}
