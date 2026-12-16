/**
 * A send you can undo for 20 seconds (decision BD3, bet 12, NT-05): after their yes to a mail or a
 * message sent as them, "Sending in 20 s." goes first with [Undo], and nothing leaves until the
 * window has passed. A tap on Undo, a thumbs down on that line, or "undo" typed inside the window
 * takes it back, and then nothing is sent at all. The words and who they are for never leave the
 * call that holds them: the row only says one send waits, and until when, so a tap on any replica
 * can stop it. A send nobody can stop is the worst kind of mistake; this one can be stopped.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { normalizedRequest } from "@core/turn/onboarding";
import { db } from "@db";
import {
  claimHeldSend,
  createSendHold,
  finishHeldSend,
  openSendHoldOf,
  sendHoldOf,
  undoSendHold,
} from "@db/services/board";
import { outboundByKey } from "@db/services/living";
import { claimDoorEvent } from "@db/services/onboarding";
import type { ChannelDoor } from "@compose/door";
import { turnAttributes } from "./attributes";
import type { TurnAttributes } from "./attributes";
import { provenOwnerOf } from "./board";
import { sendOwed } from "./delivery";
import { logFailure, traceMetric } from "./trace";

type SessionAuth = SessionContext["session"]["auth"];
type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** How long a send waits for an undo (BD3). */
const undoWindowMs = 20_000;
/** How often the waiting call looks to see whether it was taken back. */
const pollMs = 400;

/** The countdown's key, which a thumbs down on it is read against (`undoKeyPattern`). */
function countdownKey(holdId: string) {
  return `undo:${holdId}`;
}

/** [Undo]'s callback: `u:<hold>`, 38 bytes. */
function undoTapKey(holdId: string) {
  return `u:${holdId}`;
}

const undoTap = /^u:(?<hold>[0-9a-f-]{36})$/u;

export type HeldSend<T> =
  | {
      readonly sent: true;
      readonly result: T;
      /**
       * The words the countdown now shows in place of "Sending in 20 s.", where the send asked for
       * its own outcome there (`settledAs`) and the edit landed: that message is then the send's
       * answer, and nothing else need say it (PX16).
       */
      readonly saidAs?: string | undefined;
    }
  | { readonly sent: false; readonly undone: true };

/**
 * Where a held send's countdown is shown: a turn's own chat, or, for a send no session holds (a
 * chaser's [Send], tapped), the chat the tap came from.
 */
type HoldWhere = Pick<
  TurnAttributes,
  "conversationId" | "conversation" | "market" | "subjectHash"
> & {
  readonly turnKey?: string | undefined;
  readonly inGroup?: boolean | undefined;
};

function controlFor(turn: HoldWhere): Ctl {
  return {
    market: turn.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: turn.subjectHash,
  };
}

/** Where the countdown is, so its words can say how it ended. */
async function countdownMessage(turn: HoldWhere, holdId: string) {
  const row = await outboundByKey(db, {
    conversationId: turn.conversationId,
    key: countdownKey(holdId),
  });
  return row?.providerMessageId ?? undefined;
}

/**
 * The countdown says how it ended, with its button gone. A courtesy where it says only "Sent.":
 * nothing waits on it. True once the edit landed.
 */
async function settleCountdown(turn: HoldWhere, holdId: string, words: string) {
  const messageId = await countdownMessage(turn, holdId).catch(() => undefined);
  if (messageId === undefined) return false;
  return productionComposition
    .stackFor(turn.market)
    .channel.edit(
      { conversation: turn.conversation, messageId },
      words,
      controlFor(turn)
    )
    .then(() => true)
    .catch((cause: unknown) => {
      logFailure("undo countdown", cause);
      return false;
    });
}

function wait(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Hold this send for its window, then make it, unless they took it back. Where the market has the
 * undo off, or there is no chat of theirs to show the countdown in, it goes at once, as before. A
 * countdown that could not be shown goes at once too: a window nobody can see is only a delay.
 */
export function withUndo<T>(input: {
  readonly auth: SessionAuth;
  readonly kind: "mail" | "message";
  readonly signal?: AbortSignal | undefined;
  readonly send: () => Promise<T>;
  /**
   * What the countdown says once the send went, in place of "Sent.": the send's own fixed outcome
   * ("Sent to dhruv."), so the countdown is its one message (PX16). Left out, or empty, "Sent.".
   */
  readonly settledAs?: ((result: T) => string) | undefined;
}): Promise<HeldSend<T>> {
  return held(turnAttributes(input.auth), input);
}

/**
 * The same 20 s for a send in their name that no session holds: a chaser's [Send], tapped under
 * the chaser that showed its words (decision KT7). The countdown goes to the chat the tap came from.
 */
export function withUndoIn<T>(input: {
  readonly where: HoldWhere;
  readonly kind: "mail" | "message";
  readonly signal?: AbortSignal | undefined;
  readonly send: () => Promise<T>;
}): Promise<HeldSend<T>> {
  return held(input.where, input);
}

async function held<T>(
  turn: HoldWhere | undefined,
  input: {
    readonly kind: "mail" | "message";
    readonly signal?: AbortSignal | undefined;
    readonly send: () => Promise<T>;
    readonly settledAs?: ((result: T) => string) | undefined;
  }
): Promise<HeldSend<T>> {
  const { plane } = await productionComposition.source.effective();
  if (
    !turn ||
    turn.inGroup === true ||
    ownEntry(plane.markets, turn.market)?.features.sendUndo !== true
  ) {
    return { sent: true, result: await input.send() };
  }
  const now = Date.now();
  const holdId = await createSendHold(db, {
    conversationId: turn.conversationId,
    kind: input.kind,
    until: now + undoWindowMs,
    now,
  });
  const capabilities = await productionComposition
    .stackFor(turn.market)
    .channel.capabilities(turn.conversation, controlFor(turn))
    .catch(() => undefined);
  const taps =
    capabilities !== undefined && capabilities.buttons.callback !== "none";
  const seconds = String(Math.round(undoWindowMs / 1000));
  const copy = plane.copy.touches;
  const words = (
    taps ? copy.undoCountdown : copy.undoCountdownWords
  ).replaceAll("{{seconds}}", seconds);
  const shown = await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key: countdownKey(holdId),
    body: words,
    bubbles: [words],
    buttons: taps
      ? [
          [
            {
              kind: "callback",
              label: copy.undoButton,
              value: undoTapKey(holdId),
            },
          ],
        ]
      : undefined,
  }).catch((cause: unknown) => {
    logFailure("undo countdown", cause);
    return "refused" as const;
  });
  if (shown !== "landed") {
    await claimHeldSend(db, { id: holdId, now: Date.now() });
    const result = await input.send();
    // It went: as below, a hold row that cannot be marked never makes a sent mail read as failed
    // (AE152, the countdown that did not land too: core-cold3).
    await finishHeldSend(db, {
      id: holdId,
      status: "sent",
      now: Date.now(),
    }).catch((cause: unknown) => {
      logFailure("undo hold", cause);
    });
    return { sent: true, result };
  }
  /* oxlint-disable eslint/no-await-in-loop -- Watching one row until its window has passed. */
  while (Date.now() < now + undoWindowMs) {
    await wait(pollMs, input.signal);
    const hold = await sendHoldOf(db, holdId).catch(() => undefined);
    if (hold?.status === "undone") {
      traceMetric("send.held", 1, { kind: input.kind, outcome: "undone" });
      return { sent: false, undone: true };
    }
    if (input.signal?.aborted === true) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // An undo that lands now, at the very end, still wins: only one of the two can take the row.
  if (!(await claimHeldSend(db, { id: holdId, now: Date.now() }))) {
    traceMetric("send.held", 1, { kind: input.kind, outcome: "undone" });
    return { sent: false, undone: true };
  }
  let result: T;
  try {
    result = await input.send();
  } catch (cause) {
    await finishHeldSend(db, {
      id: holdId,
      status: "failed",
      now: Date.now(),
    }).catch(() => undefined);
    traceMetric("send.held", 1, { kind: input.kind, outcome: "failed" });
    throw cause;
  }
  // It went: a hold row that cannot be marked never makes a sent mail read as failed (AE152).
  await finishHeldSend(db, {
    id: holdId,
    status: "sent",
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("undo hold", cause);
  });
  traceMetric("send.held", 1, { kind: input.kind, outcome: "sent" });
  const outcome = input.settledAs?.(result) ?? "";
  if (outcome !== "") {
    // Waited for: where the edit did not land, the caller says its outcome as a line of its own.
    const edited = await settleCountdown(turn, holdId, outcome);
    return { sent: true, result, saidAs: edited ? outcome : undefined };
  }
  void settleCountdown(turn, holdId, copy.undoSent);
  return { sent: true, result };
}

/** What a tool tells the model when they took a send back in time. */
export const undoneNote =
  "They took it back within 20 seconds, so nothing was sent. Say so in a few words, and offer to change it or send it later.";

/**
 * Take a held send back for the person whose chat it is in: the countdown says so at once, and the
 * waiting call sends nothing. Too late, a line says it has gone.
 */
async function takeBack(input: {
  readonly holdId: string;
  readonly conversationId: string;
  readonly turnLike: Pick<
    TurnAttributes,
    "conversationId" | "conversation" | "market" | "subjectHash"
  >;
  readonly key: string;
}) {
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.touches;
  const taken = await undoSendHold(db, {
    id: input.holdId,
    conversationId: input.conversationId,
    now: Date.now(),
  });
  if (taken) {
    const messageId = (
      await outboundByKey(db, {
        conversationId: input.conversationId,
        key: countdownKey(input.holdId),
      })
    )?.providerMessageId;
    if (messageId !== null && messageId !== undefined) {
      await productionComposition
        .stackFor(input.turnLike.market)
        .channel.edit(
          { conversation: input.turnLike.conversation, messageId },
          copy.undoUndone,
          {
            market: input.turnLike.market,
            signal: AbortSignal.timeout(15_000),
            correlationHash: input.turnLike.subjectHash,
          }
        )
        .catch((cause: unknown) => {
          logFailure("undo", cause);
        });
    }
    return true;
  }
  const hold = await sendHoldOf(db, input.holdId);
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.turnLike.conversation,
    market: input.turnLike.market,
    subjectHash: input.turnLike.subjectHash,
    key: input.key,
    body: hold ? copy.undoTooLate : copy.undoNothing,
    bubbles: [hold ? copy.undoTooLate : copy.undoNothing],
  });
  return false;
}

/** [Undo], tapped (BD3). Anything else is left for the next reader. */
export async function passUndoTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const holdId = undoTap.exec(input.event.optionId)?.groups?.hold;
  if (holdId === undefined) return "not_ours";
  const owner = await provenOwnerOf(input.door, input.event);
  if (!owner) return "not_ours";
  if (
    !(await claimDoorEvent(
      db,
      input.event.conversation.channel,
      input.event.eventId
    ))
  ) {
    return "handled";
  }
  await takeBack({
    holdId,
    conversationId: owner.conversationId,
    turnLike: { ...owner, conversation: input.event.conversation },
    key: `undo-tap:${input.event.eventId}`,
  });
  return "handled";
}

/** A thumbs down on the countdown, read by `decideReaction` as an undo (BD3). */
export async function undoFromReaction(input: {
  readonly holdId: string;
  readonly owner: {
    readonly conversationId: string;
    readonly market: string;
    readonly subjectHash: string;
  };
  readonly conversation: InboundMessage["conversation"];
  readonly eventId: string;
}) {
  await takeBack({
    holdId: input.holdId,
    conversationId: input.owner.conversationId,
    turnLike: { ...input.owner, conversation: input.conversation },
    key: `undo-reaction:${input.eventId}`,
  });
}

const undoWords: ReadonlySet<string> = new Set([
  "undo",
  "undo it",
  "undo that",
  "undo send",
  "undo the send",
  "dont send",
  "don't send",
  "dont send it",
  "don't send it",
  "do not send",
  "do not send it",
  "wait dont send",
  "wait don't send",
  "stop sending",
  "stop the send",
  "cancel the send",
  "cancel sending",
]);

/**
 * "undo" typed while a send of theirs is inside its window, which a channel with no buttons only
 * has (BD3). With nothing held, the words are only words, and go on as a message.
 */
export async function passUndoWords(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage;
}): Promise<(() => Promise<void>) | undefined> {
  const { event } = input;
  if (
    event.forwarded === true ||
    event.attachments.length > 0 ||
    event.shared
  ) {
    return undefined;
  }
  if (!undoWords.has(normalizedRequest(event.text).replaceAll("’", "'"))) {
    return undefined;
  }
  const owner = await provenOwnerOf(input.door, event);
  if (!owner) return undefined;
  const hold = await openSendHoldOf(db, {
    conversationId: owner.conversationId,
    now: Date.now(),
  });
  if (!hold) return undefined;
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return () => Promise.resolve();
  }
  return async () => {
    await takeBack({
      holdId: hold.id,
      conversationId: owner.conversationId,
      turnLike: { ...owner, conversation: event.conversation },
      key: `undo-words:${event.eventId}`,
    });
  };
}
