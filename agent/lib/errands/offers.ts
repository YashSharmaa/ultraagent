/**
 * Offers from any source, kept as rows (decision ER6). A sender says what it offers as a draft (the
 * action a yes takes, the values it is bound to, its source and how long it stands) beside the
 * message that says it; the row is then what a yes, a number, a tap or a reaction is read against,
 * whichever message they answer and however late, inside its time. This is the interface later
 * bets reuse: 7C's watch alerts, help lines, a job's ending, 8C's forwards and voice notes, 8B's
 * automations.
 */
import { and, asc, eq, gt } from "drizzle-orm";
import { restartStandsMs } from "@core/errands/model";
import type { OfferDraft, OfferSource } from "@core/errands/model";
import { offerAnswerKey } from "@core/errands/model";
import type { ButtonRows } from "@core/ports/channel";
import type { OpenOffer } from "@core/turn/offer";
import { offerPickButtons } from "@core/living/keys";
import { db } from "@db";
import { conversationMessages, conversations } from "@db/schema/messaging";
import { errandOfSource, markErrandAfterPress } from "@db/services/errands";
import { attachTurnOffer, keepOffer, offerOfTurn } from "@db/services/offers";
import type { OfferRow } from "@db/services/offers";
import { readTask } from "@db/services/tasks";
import { logFailure, traceMetric } from "../messaging/trace";

/** A card's offer (CC1), as a draft: its picks bound, a yes taking the one it leads with. */
export function draftOfCard(
  offer: OpenOffer,
  input: {
    readonly source: OfferSource;
    readonly line: string;
    readonly errandId?: string | undefined;
    readonly standsMs?: number | undefined;
  }
): OfferDraft {
  return {
    source: input.source,
    action: offer.kind,
    label: offer.label,
    line: input.line,
    picks: offer.picks,
    pick: offer.pick,
    // The cap they named rides in the slots, so a yes's stage line can say a total over it (PO2).
    slots: offer.cap === undefined ? undefined : { cap: offer.cap },
    errandId: input.errandId,
    standsMs: input.standsMs,
  };
}

/**
 * Keeps an offer beside the message that says it, or the turn whose reply will. Never throws: an
 * offer that could not be kept leaves a yes to a model with tools on, which is what came before.
 */
export async function keepOfferFor(input: {
  readonly conversationId: string;
  readonly draft: OfferDraft;
  readonly messageKey?: string | undefined;
  readonly turnKey?: string | undefined;
  readonly now?: number | undefined;
}): Promise<OfferRow | undefined> {
  try {
    const [owner] = await db
      .select({
        userId: conversations.userId,
        market: conversations.market,
        channel: conversations.channel,
      })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .limit(1);
    if (!owner) return undefined;
    const row = await keepOffer(db, {
      ...input.draft,
      conversationId: input.conversationId,
      userId: owner.userId,
      market: owner.market,
      channel: owner.channel,
      messageKey: input.messageKey,
      turnKey: input.turnKey,
      now: input.now ?? Date.now(),
    });
    traceMetric("offer.kept", 1, {
      market: owner.market,
      kind: input.draft.source,
      id: input.draft.action,
    });
    return row;
  } catch (cause) {
    logFailure("offer kept", cause);
    return undefined;
  }
}

/**
 * The buttons an offer goes with (chat-native rule 3): its picks for a card, [Take #1] [#2]...; and
 * [Yes] [No] for any other, whose tap reads as the word would.
 */
export function offerButtonsOf(
  offer: Pick<OfferRow, "id" | "action" | "picks" | "pick">,
  copy: {
    readonly buttonPick: string;
    readonly buttonYes: string;
    readonly buttonNo: string;
  }
): ButtonRows {
  if (
    (offer.action === "checkout" || offer.action === "flight") &&
    offer.picks.length > 0
  ) {
    return offerPickButtons({
      picks: offer.picks.map(({ number }) => number),
      pick: offer.pick ?? offer.picks[0]?.number ?? 1,
      label: copy.buttonPick,
    });
  }
  return [
    [
      {
        kind: "callback",
        label: copy.buttonYes,
        value: offerAnswerKey(offer.id, "y"),
      },
      {
        kind: "callback",
        label: copy.buttonNo,
        value: offerAnswerKey(offer.id, "n"),
      },
    ],
  ];
}

/** A job's ending that offered to try again or keep going, with what it was asked kept for that. */
const restartLines = /\?\s*$/u;

/** What a restart offer asks where the line it rides on asks nothing. */
const keepGoingAsk = "Want me to keep going?";

/**
 * The question a restart offer adds to the words it rides on, or none where they ask one already
 * (decision LQC5). The sender puts it in the message itself, so its [Yes] [No] never go without the
 * words they answer: the live limit line of 2026-12-02 went with both buttons and no question, as
 * the row kept "Want me to keep going?" and the message went without it.
 */
export function restartAskOf(line: string) {
  return restartLines.test(line) ? undefined : keepGoingAsk;
}

/**
 * The words a restart offer's [Yes] [No] go under: the words as screened, with its question added
 * where they ask none (LQC5). Never the offer's own line in their place: that line is made from the
 * words before any screen reads them, so a sentence a screen took off their end would come back
 * through it.
 */
export function withRestartAsk(text: string) {
  const ask = restartAskOf(text);
  return ask === undefined ? text : `${text} ${ask}`;
}

/** A line of ours or theirs that asks, by its last mark in any script's question mark. */
const endsAsking = /[?\u061f\uff1f]\s*$/u;

/** A line that ends a sentence, which a question may follow on the same line. */
const endsSentence = /[.!\u3002\uff01]\s*$/u;

/** Whether a line is one of ours asking for the rest of a reply cut short. */
const isHintLine = (line: string, hints: readonly string[]) =>
  hints.some((hint) => hint.trim() !== "" && line.trim() === hint.trim());

/** The last sentence of a line, where it ends one. */
function lastSentenceOf(line: string) {
  return (
    line
      .split(/(?<=[.!?\u061f\uff1f\u3002\uff01])\s+/u)
      .at(-1)
      ?.trim() ?? ""
  );
}

/**
 * The question a job's restart offer asks in its words (LQC5, LQC11): their own last question where
 * they end on one, never a line of ours that asks for the rest (`hints`), else "Want me to keep
 * going?", which the sender adds.
 */
export function restartQuestionOf(words: string, hints: readonly string[]) {
  const lines = words.split("\n").map((line) => line.trim());
  while (lines.length > 0 && isHintLine(lines.at(-1) ?? "", hints)) lines.pop();
  const last = lines.findLast((line) => line !== "") ?? "";
  return endsAsking.test(last) ? lastSentenceOf(last) : keepGoingAsk;
}

/** The message an offer's keyboard would ride on, and whether it may. */
export interface OfferKeyboard {
  readonly bubbles: readonly string[];
  readonly rides: boolean;
}

/**
 * Whether an offer's keyboard may ride on a message, and the message it rides on (decision LQC11):
 * its buttons answer exactly the question the message ends on, and that question is the offer's
 * own. Every source of an offer's buttons asks this one function before they go (a job's result,
 * its resend, a reach, a turn's own offer, an automation's card), on every channel, since each
 * draws its keyboard under the last bubble it is handed.
 *
 * - The offer's own `question`, where its sender writes it (a job's restart offer): where the
 *   message's last line ends on it, it rides as it is. Where the last line is a line of ours asking
 *   for the rest ("Want the rest?", which a long result's cut ends on), that line is said as a
 *   statement (`hintSaid`) and the question goes after it as the last line, so [Yes] answers the
 *   offer and never the rest: the cut put the offer's question in the part held back, and a tap on
 *   Yes for the rest restarted the job. After a sentence the question joins its line; after
 *   anything else (a link) it is a line of its own.
 * - No `question` (an offer the words make themselves: a turn's `offer_next`, a card's pick, a
 *   watch's hit): the words' own last line is the offer's, and the keyboard rides unless that line
 *   is ours asking for the rest, where it never does.
 */
export function keyboardOn(input: {
  readonly bubbles: readonly string[];
  readonly question?: string | undefined;
  /** Our lines that ask for the rest, in each language the sender may have used. */
  readonly hints: readonly string[];
  /** `hints` said as a statement, for a message whose offer question goes after it. */
  readonly hintSaid?: string | undefined;
}): OfferKeyboard {
  const at = input.bubbles.findLastIndex((bubble) => bubble.trim() !== "");
  if (at === -1) return { bubbles: input.bubbles, rides: false };
  const lines = (input.bubbles[at] ?? "").split("\n");
  const last = lines.at(-1)?.trim() ?? "";
  const hinted = isHintLine(last, input.hints);
  const question = input.question?.trim();
  if (question === undefined || question === "") {
    return { bubbles: input.bubbles, rides: !hinted };
  }
  if (!hinted && (last === question || last.endsWith(` ${question}`))) {
    return { bubbles: input.bubbles, rides: true };
  }
  const placed = hinted
    ? [
        ...lines.slice(0, -1),
        ...(input.hintSaid === undefined || input.hintSaid.trim() === ""
          ? []
          : [input.hintSaid]),
        question,
      ].join("\n")
    : endsSentence.test(last)
      ? `${(input.bubbles[at] ?? "").trimEnd()} ${question}`
      : [...lines, question].join("\n");
  return { bubbles: input.bubbles.with(at, placed), rides: true };
}

/**
 * A message's buttons once `keyboardOn` has ruled (LQC11): all of them where the keyboard rides,
 * and none of its taps where it does not, a link's button kept, since a link answers no question.
 */
export function keyboardRows(
  buttons: ButtonRows | undefined,
  rides: boolean
): ButtonRows | undefined {
  if (buttons === undefined || rides) return buttons;
  const kept = buttons.filter((row) =>
    row.every((button) => button.kind !== "callback")
  );
  return kept.length === 0 ? undefined : kept;
}

/**
 * The offer a job's ending makes when it stopped short (a limit, a fault, a question left for a
 * day): a yes, "keep going" or its button starts it again from its plan, in the same errand, so its
 * #n stays (decision ER8). Nothing when the job finished, was stopped by them, or has no plan, or
 * after a press that commits them, confirmed or not: it went through or may have, and a redo could
 * order twice (decisions TF2, TF12, TF17).
 */
export async function restartOfferOf(input: {
  readonly rootId: string;
  readonly line: string;
  /** A worker of it pressed something that commits them, confirmed or not (VC1, NL2, TF17). */
  readonly afterPress?: true | undefined;
}): Promise<OfferDraft | undefined> {
  if (input.afterPress) {
    // Kept on its errand, since the job's evidence goes with its result: the note a chat model is
    // handed after this invites no restart either (TF25).
    await markErrandAfterPress(db, input.rootId).catch((cause: unknown) => {
      logFailure("errand after press", cause);
    });
    return undefined;
  }
  const root = await readTask(db, input.rootId);
  if (!root || root.status === "done") return undefined;
  if (root.stopReason === "asked" || root.stopReason === "stopped")
    return undefined;
  if (
    root.stopReason === "erased" ||
    root.stopReason === "crisis" ||
    root.stopReason === "age" ||
    // Held by the content screen: a try again would be refused the same way (S18).
    root.stopReason === "screen_hold" ||
    // Its own turn answered it (OJ-1): there is nothing to keep going on.
    root.stopReason === "answered_in_turn" ||
    // Its work needed the network its machine never has (PPR6).
    root.stopReason === "no_network" ||
    // Handed to a research job, which carries its errand on (ONP5).
    root.stopReason === "handed_on"
  ) {
    return undefined;
  }
  const errand = await errandOfSource(db, { kind: "job", sourceId: root.id });
  if (!errand?.plan) return undefined;
  const found =
    root.stopReason === "deadline" ||
    root.stopReason === "steps" ||
    root.stopReason === "budget";
  return {
    source: "failure",
    action: found ? "keep_going" : "restart",
    label: errand.label,
    line: withRestartAsk(input.line),
    errandId: errand.id,
    slots: { errand: errand.handle },
    standsMs: restartStandsMs,
  };
}

/** A line of ours that answered them: a reply or a question, never a status line or a job's end. */
const answeredThem = /:reply:|:ask:/u;
/** How far after an offer its lapse is looked for. */
const lapseLookRows = 200;

/**
 * Whether a job's offer to keep going or try again has lapsed (OJ-4): after it, a message of theirs
 * was answered by a turn of ours, so a later "yes" or "that one" is about that, not this. Until then
 * it stands for its time, as before. A read that fails is lapsed: nothing restarts on a guess.
 */
export async function restartOfferLapsed(input: {
  readonly conversationId: string;
  readonly offer: Pick<OfferRow, "createdAt">;
}) {
  try {
    const rows = await db
      .select({
        direction: conversationMessages.direction,
        idempotencyKey: conversationMessages.idempotencyKey,
      })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, input.conversationId),
          gt(conversationMessages.createdAt, input.offer.createdAt)
        )
      )
      .orderBy(asc(conversationMessages.id))
      .limit(lapseLookRows);
    const theirs = rows.findIndex(({ direction }) => direction === "in");
    if (theirs === -1) return false;
    return rows
      .slice(theirs + 1)
      .some(
        ({ direction, idempotencyKey }) =>
          direction === "out" &&
          idempotencyKey !== null &&
          answeredThem.test(idempotencyKey)
      );
  } catch (cause) {
    logFailure("offer lapse", cause);
    return true;
  }
}

/**
 * The buttons a reply goes with when its turn kept an offer of its own (`offer_next`): [Yes] [No]
 * under the last bubble, the offer keyed to that very message. Nothing otherwise. Never throws.
 */
export async function turnOfferButtons(input: {
  readonly turnKey: string;
  readonly replyKey: string;
  readonly copy: {
    readonly buttonPick: string;
    readonly buttonYes: string;
    readonly buttonNo: string;
  };
}): Promise<ButtonRows | undefined> {
  try {
    const row = await offerOfTurn(db, {
      turnKey: input.turnKey,
      now: Date.now(),
    });
    if (!row) return undefined;
    await attachTurnOffer(db, {
      turnKey: input.turnKey,
      messageKey: input.replyKey,
    });
    return offerButtonsOf(row, input.copy);
  } catch (cause) {
    logFailure("turn offer", cause);
    return undefined;
  }
}
