/**
 * A reply to a relayed line, routed back to whoever sent it (people messaging, PX7; plan 1.3; review
 * A10, R3). Two routes: the channel's own reply-to (a Telegram swipe on the line or on a thing it
 * carried), and, with no reply-to, a window after the newest line that reached this person on any
 * chat of theirs (`people.reply.windowMs`). Either goes only on a positive Jev reading at
 * `people.reply.readAt` that the words are written to the sender; a reading that is negative,
 * unsure or failed sends nothing, and the message goes on to their own turn as today.
 *
 * It never takes an answer to us (A10): a yes or a no, a stop, an undo, or anything at all while a
 * question, an undo countdown or an offer of ours is open in that chat. Never in a group chat (the
 * caller's rule too), never a forward, never an attachment. Wired after `passCircleWords` by the
 * receiving side (`agent/lib/messaging/inbound.ts`).
 */
import { productionComposition } from "@compose/production";
import { people as settings } from "@config/settings";
import { isProactiveStop } from "@core/proactive/words";
import {
  readReply,
  relayGuardOf,
  relayRowPrefix,
  relayWords,
  replyQuestion,
  replyQuestionId,
} from "@core/circles/relay";
import type { RelayGuard } from "@core/circles/relay";
import { cardRefusalText } from "@core/safety/card-guard";
import { approvalAnswerIn, askKeyPattern } from "@core/turn/reaction";
import { normalizedRequest } from "@core/turn/onboarding";
import { db } from "@db";
import { openSendHoldOf } from "@db/services/board";
import { findOutboundByProviderId } from "@db/services/messaging";
import { openOfferBefore } from "@db/services/offers";
import { claimDoorEvent } from "@db/services/onboarding";
import { listById } from "@db/services/people";
import {
  lineBodyOf,
  newestOwnKeys,
  newestRelayTo,
  relayByKey,
} from "@db/services/relays";
import type { RelayRow } from "@db/services/relays";
import { logFailure, traceMetric } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import { withUndoIn } from "../messaging/undo";
import type { CircleStep } from "./door";
import { peopleCopy, peopleOn } from "./people";
import { chatOf, sayIn } from "./reach";
import { labelOf, relaySendKey, relayToPerson } from "./relay";

/** A question of ours this recent, still the last thing we said, is still open. */
const askOpenMs = 30 * 60_000;
const readMs = 8000;

/**
 * "undo", "don't send", "cancel", "stop", as the whole message: words for us, however a line from
 * someone came before. A yes or a no is `approvalAnswerIn`'s; one word alone is never a reply.
 */
const forUs =
  /^(?:undo(?: it| that| send| the send)?|(?:wait )?don'?t send(?: it)?|do not send(?: it)?|cancel(?: it| that| the send| sending)?|stop(?: it| sending| the send)?|wait)$/u;

/** Whether these words answer us, by rule, with no model (A10). */
function answersUs(text: string) {
  const said = normalizedRequest(text).replaceAll("’", "'");
  return (
    approvalAnswerIn(text) !== undefined ||
    isProactiveStop(text) ||
    forUs.test(said) ||
    said.split(" ").length <= 1
  );
}

/** Whether a question, an undo countdown or an offer of ours is open in this chat (A10). */
async function askOpenIn(conversationId: string, now: number) {
  const hold = await openSendHoldOf(db, { conversationId, now });
  if (hold) return true;
  const [newest] = await newestOwnKeys(db, conversationId, 1);
  if (
    newest?.key !== null &&
    newest?.key !== undefined &&
    askKeyPattern.test(newest.key) &&
    now - newest.createdAt.getTime() < askOpenMs
  ) {
    return true;
  }
  const offer = await openOfferBefore(db, {
    conversationId,
    beforeId: BigInt(Number.MAX_SAFE_INTEGER),
    now,
  });
  return offer !== undefined;
}

/** A relay's own key from the transcript key of its line or of a thing it carried. */
function relayKeyOfRow(rowKey: string) {
  if (!rowKey.startsWith(relayRowPrefix)) return undefined;
  return rowKey.slice("proactive:".length).replace(/:t\d+$/u, "");
}

/** The line they replied to by the channel's reply-to, if it is a relayed one. */
async function repliedTo(step: CircleStep) {
  const messageId = step.message.repliesToMessageId;
  if (messageId === undefined) return undefined;
  const target = await findOutboundByProviderId(db, {
    channel: step.message.conversation.channel,
    providerConversationId: step.message.conversation.conversationId,
    providerMessageId: messageId,
  });
  const key = relayKeyOfRow(target?.idempotencyKey ?? "");
  if (key === undefined) return undefined;
  const row = await relayByKey(db, key);
  return row?.receiverUserId === step.identity.userId ? row : undefined;
}

/** Jev's reading of whether these words are written to the sender. */
async function readIt(
  step: CircleStep,
  row: RelayRow,
  senderLabel: string
): Promise<"relayed" | "to_agent" | "read_failed"> {
  const theirLine =
    (await lineBodyOf(db, row.receiverConversationId, row.messageKey)) ?? "";
  try {
    // The words are the registry's view for the market: one this process cannot read fails as the
    // call does (decision PRG80).
    const prompts = await turnPrompts({ market: step.market });
    const question = replyQuestion(prompts, {
      senderLabel,
      theirLine,
      reply: step.message.text,
    });
    const result = await productionComposition.stackFor(step.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: step.message.conversation.channel,
        input: [
          {
            role: "user",
            content: [
              // That its two messages are data, the registry's words (PRG214).
              {
                type: "text",
                text: prompts.text("note/circles.reply-as-data").text,
              },
            ],
          },
        ],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: "people-reply-v1",
      },
      {
        market: step.market,
        signal: AbortSignal.timeout(readMs),
        correlationHash: step.subject,
      }
    );
    const answer = result.answers.find((each) => each.id === replyQuestionId);
    return readReply(answer, settings.reply.readAt);
  } catch (cause) {
    logFailure("people reply", cause);
    return "read_failed";
  }
}

/**
 * A reply to a relayed line, read and, on a positive reading only, sent back to its sender behind
 * the undo in the replier's own chat. Undefined leaves the message to their own turn.
 */
export async function passPeopleReply(
  step: CircleStep
): Promise<(() => Promise<void>) | undefined> {
  const { message } = step;
  if (
    message.forwarded === true ||
    message.attachments.length > 0 ||
    message.shared
  ) {
    return undefined;
  }
  const text = message.text.trim();
  if (text === "" || answersUs(text)) return undefined;
  if (!peopleOn(step.market)) return undefined;
  const now = Date.now();
  try {
    const swiped = await repliedTo(step);
    // A reply-to that is not a relayed line is a reply to something else, never the window's.
    const row =
      swiped ??
      (message.repliesToMessageId === undefined &&
      message.repliesTo === undefined
        ? await newestRelayTo(db, {
            receiverUserId: step.identity.userId,
            since: new Date(now - settings.reply.windowMs),
          })
        : undefined);
    if (!row) return undefined;
    if (await askOpenIn(step.conversationId, now)) return undefined;
    const via = swiped ? "reply_to" : "window";
    const senderLabel = await labelOf(step.identity.userId, row.senderUserId);
    const reading = await readIt(step, row, senderLabel);
    traceMetric("people.reply", 1, { via, outcome: reading });
    if (reading !== "relayed") return undefined;
    if (
      !(await claimDoorEvent(db, message.conversation.channel, message.eventId))
    ) {
      return () => Promise.resolve();
    }
    return () => sendBack(step, row, senderLabel);
  } catch (cause) {
    logFailure("people reply", cause);
    return undefined;
  }
}

/** A guard's refusal in the replier's chat, in its own words, never the value (PXY8). */
async function guardLineOf(guard: RelayGuard) {
  const { copy } = await peopleCopy();
  if (guard === "code") return copy.refusedCode;
  if (guard === "key") return copy.refusedKey;
  const { plane } = await productionComposition.source.effective();
  return cardRefusalText(plane);
}

/** The reply itself, behind the 20 s undo in the replier's chat, and what they hear. */
async function sendBack(step: CircleStep, row: RelayRow, senderLabel: string) {
  try {
    const here = await chatOf(step.conversationId);
    if (!here) return;
    // A card, a code or a key never starts a countdown for a send that can't go, and the replier
    // hears why, not that it was lost (PXY8).
    const guard = relayGuardOf(
      relayWords(step.message.text, settings.lines.maxChars)
    );
    if (guard) {
      traceMetric("people.guard", 1, { guard, outcome: "refused" });
      await sayIn(
        here,
        `people-reply:${step.message.eventId}`,
        await guardLineOf(guard)
      );
      return;
    }
    const list =
      row.listId === null ? undefined : await listById(db, row.listId);
    const held = await withUndoIn({
      where: here,
      kind: "message",
      send: () =>
        relayToPerson({
          from: {
            userId: step.identity.userId,
            market: step.market,
            subjectHash: step.subject,
          },
          receiverUserId: row.senderUserId,
          words: step.message.text,
          things: [],
          send: relaySendKey(`reply:${step.message.eventId}`, row.messageKey),
          list: list ? { id: list.id, name: list.name } : undefined,
          reply: true,
          now: Date.now(),
        }),
    });
    if (!held.sent) return;
    const { copy, fill } = await peopleCopy();
    const outcome = held.result.outcome;
    const line =
      outcome === "sent"
        ? fill(copy.sent, { who: senderLabel })
        : outcome === "held"
          ? fill(copy.heldLater, { who: senderLabel })
          : outcome === "may_have_reached"
            ? fill(copy.mayHaveReached, { who: senderLabel })
            : outcome === "too_many"
              ? fill(copy.tooMany, { who: senderLabel })
              : outcome === "not_connected"
                ? fill(copy.notConnectedAnymore, { who: senderLabel })
                : fill(copy.couldNotReach, { who: senderLabel });
    await sayIn(here, `people-reply:${step.message.eventId}`, line);
  } catch (cause) {
    logFailure("people reply", cause);
  }
}
