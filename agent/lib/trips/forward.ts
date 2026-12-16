/**
 * A forwarded ticket that comes with nothing of theirs but a nod becomes a trip, as the turn's one
 * reply and with no other model (decisions TR2 and AC5): code reads it as a ticket first, one model
 * call on the memory route reads its flights as data, and code keeps what it says word for word.
 * Anything that is not a ticket, or where the copilot is off, goes on to 8C's card as before.
 */
import { looksLikeTicket } from "@core/trips/ticket";
import { db } from "@db";
import {
  markBurstDispatched,
  openConversationTurn,
  settleConversationTurn,
} from "@db/services/messaging";
import type { CardBurst } from "../messaging/action-cards";
import { sendOwed, sendRiders } from "../messaging/delivery";
import { logFailure } from "../messaging/trace";
import { tripsOn } from "./context";
import { tripFromTicket } from "./intake";

export async function answerTicketForward(
  input: CardBurst & { readonly forwarded: string }
): Promise<"answered" | "not_mine"> {
  if (!looksLikeTicket(input.forwarded)) return "not_mine";
  if (!(await tripsOn(input.market))) return "not_mine";
  const now = Date.now();
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "card", triage: "trip", card: "forward" },
  });
  const made = await tripFromTicket({
    maker: {
      conversationId: input.conversationId,
      conversation: input.conversation,
      userId: input.userId,
      market: input.market,
      subjectHash: input.subject,
      zone: input.zone ?? "UTC",
    },
    text: input.forwarded,
    source: "forward",
    status: "active",
    stack: input.stack,
    ctl: input.ctl,
    now,
  });
  if (made.outcome === "off") return "not_mine";
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
    key: `trip:forward:${input.turnKey}`,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    body: made.line,
    bubbles: [made.line],
    threadTo: input.threadTo,
  });
  await markBurstDispatched(db, input.turnKey);
  await settleConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("trip turn", cause);
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
  return "answered";
}
