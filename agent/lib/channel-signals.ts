/**
 * Everything a provider tells us that is not a person's message: what they reacted to,
 * that a send never landed, how a line is doing. None of it is a turn. None of it reaches
 * a model, except a person answering an approval, and nothing here depends on which
 * replica a webhook landed on.
 */
import type { POST } from "eve/channels";
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { z } from "zod";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import type { ChannelId } from "@core/control-plane/types";
import { failureText, senderIsProven } from "@core/turn/entry";
import { decideReaction } from "@core/turn/reaction";
import { safeTurnRoute } from "@core/turn/triage";
import type { ChannelEvent } from "@core/ports/channel";
import { db } from "@db";
import {
  disclosureKey,
  findChannelIdentity,
  findIdentityForConversation,
  findOutboundByProviderId,
  forgetDisclosure,
  forgetNotice,
  markOutboundUndelivered,
  newestInboundId,
} from "@db/services/messaging";
import { asksToEraseEverything } from "./rights/door";
import { messagingAuth } from "./messaging/attributes";
import { stopOnDislikedFollowUp } from "./messaging/eq";
import { sendOwed } from "./messaging/delivery";
import { subjectHash } from "./messaging/subject";
import {
  currentTrace,
  deniedTag,
  logFailure,
  recordStage,
  recordTag,
  traceMetric,
} from "./messaging/trace";

/** How an approval gets its answer. The channel's `from(address).respond(...)`. */
export type RespondToInteraction = (
  address: string,
  answer: {
    readonly interactionId: string;
    readonly optionId: string;
    readonly auth: ReturnType<typeof messagingAuth>;
    readonly idempotencyKey: string;
  }
) => Promise<void>;

/** What a session is still waiting on, by the request's id, from the session itself. */
type ReadOpenRequest = (
  address: string,
  interactionId: string
) => Promise<
  | {
      readonly kind: string;
      readonly prompt: string;
      /** The tool it is about, when it is about one. */
      readonly tool?: string | undefined;
      /**
       * It has an answer, which the framework holds until the other approvals of its step have
       * theirs: taken, and settled with them (OQ1).
       */
      readonly answered?: boolean;
    }
  | undefined
>;

/** What a request can be about, when that is a tool call. */
const callSubject = z.object({ callId: z.string() });

/** Further back than anything a person could still answer, and short of a year of it. */
const recentSessionLines = 2000;
const sessionReadMs = 5000;

/**
 * Nothing we keep says what a request is or whether it is still open, and both matter.
 * The framework takes any option as the answer to a question that allows free text, so a
 * thumbs-up on "red or blue?" would tell the model they said "approve". And it turns an
 * answer to a closed request into a new message from them, so a thumbs-up on an approval
 * that has been settled would start a whole turn.
 */
export function openRequestFrom(
  resolveSession: Parameters<Parameters<typeof POST>[1]>[1]["resolveSession"]
): ReadOpenRequest {
  return async (address, interactionId) => {
    const session = await resolveSession(address);
    if (!session) return undefined;
    const lines = session.stream({
      follow: false,
      startIndex: -recentSessionLines,
      signal: AbortSignal.timeout(sessionReadMs),
    });
    let asked: Awaited<ReturnType<ReadOpenRequest>>;
    const toolsCalled = new Map<string, string>();
    for await (const event of lines) {
      if (event.type === "call.requested") {
        toolsCalled.set(event.data.callId, event.data.capability.name);
      }
      if (
        event.type === "interaction.opened" &&
        event.data.interactionId === interactionId
      ) {
        const about = callSubject.safeParse(event.data.subject);
        asked = {
          kind: event.data.request.kind,
          prompt: event.data.request.prompt,
          tool: about.success ? toolsCalled.get(about.data.callId) : undefined,
        };
      }
      if (
        asked !== undefined &&
        event.type === "response.submitted" &&
        event.data.interactionId === interactionId
      ) {
        asked = { ...asked, answered: true };
      }
      if (
        event.type === "interaction.settled" &&
        event.data.interactionId === interactionId
      ) {
        return undefined;
      }
    }
    return asked;
  };
}

/**
 * Whether the gate still serves this person on this channel. Being asked something does
 * not outlast that: a market can close, and someone can come off a list, while a question
 * sits on their screen.
 */
export async function senderMayAnswer(
  door: Pick<ChannelDoor, "adapter">,
  market: string,
  channel: ChannelId,
  subject: string
) {
  const decision = await productionComposition
    .stackFor(market)
    .authorize(
      { port: "channel", channel, adapter: door.adapter },
      { market, signal: AbortSignal.timeout(10_000), correlationHash: subject }
    );
  return decision.outcome === "allow";
}

async function answerOrNote(
  door: ChannelDoor,
  event: Extract<ChannelEvent, { type: "reaction.in" }>,
  respond: RespondToInteraction,
  readOpenRequest: ReadOpenRequest
) {
  const channel = event.conversation.channel;
  const target = await findOutboundByProviderId(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
    providerMessageId: event.message.messageId,
  });
  const identity = target
    ? await findChannelIdentity(db, channel, event.senderId)
    : undefined;
  const { plane } = await productionComposition.source.effective();
  const decision = decideReaction({
    op: event.op,
    emoji: event.emoji,
    senderProven:
      event.transport !== undefined &&
      senderIsProven(plane, {
        channel,
        transport: event.transport,
        verifiedPhone: identity?.phoneE164 ?? undefined,
      }),
    senderIsOwner: identity !== undefined && identity.userId === target?.userId,
    target: target
      ? {
          idempotencyKey: target.idempotencyKey,
          sentAt: target.createdAt.getTime(),
        }
      : undefined,
    now: Date.now(),
  });
  if (decision.action === "ignore" || !target) return;
  const note = (tag: string) => {
    if (target.turnKey) recordTag(target.turnKey, "reaction_in", tag);
  };
  if (decision.action === "signal") {
    note(decision.tag);
    // A 👎 on a follow-up after a moment, within a day, takes check-ins back (EQ7, section 3.6).
    await stopOnDislikedFollowUp({
      tag: decision.tag,
      target,
      now: Date.now(),
    }).catch((cause: unknown) => {
      logFailure("check-ins objection", cause);
    });
    return;
  }
  // A shortcut or an undo is read before this, at the door (decisions BD3 and BD4).
  if (decision.action !== "answer") {
    note(decision.action);
    return;
  }
  if (
    !(await senderMayAnswer(
      door,
      target.market,
      channel,
      subjectHash(channel, event.senderId)
    ))
  ) {
    note("not_served");
    return;
  }
  // Outside the attempt below, so a read that failed asks for the webhook again.
  const open = await readOpenRequest(
    target.conversationId,
    decision.interactionId
  );
  if (open?.kind !== "approval") {
    note("not_an_open_approval");
    return;
  }
  // Deleting everything takes the word as well. A thumb on the question keeps it open.
  if (decision.answer === "approve" && asksToEraseEverything(open.prompt)) {
    note("needs_the_word");
    return;
  }
  const turnKey = target.turnKey ?? `reaction-${event.message.messageId}`;
  try {
    await respond(target.conversationId, {
      interactionId: decision.interactionId,
      optionId:
        decision.answer === "approve" ? APPROVE_OPTION_ID : DENY_OPTION_ID,
      idempotencyKey: `reaction:${event.eventId}`,
      auth: messagingAuth({
        userId: target.userId,
        channel,
        conversationId: target.conversationId,
        conversation: {
          channel,
          conversationId: event.conversation.conversationId,
          deliveryHint: target.deliveryHint ?? undefined,
        },
        market: target.market,
        route: safeTurnRoute,
        turnKey,
        inboundId: await newestInboundId(db, target.conversationId),
        subjectHash: subjectHash(channel, event.senderId),
        traceId: currentTrace()?.traceId,
      }),
    });
    note(decision.answer);
    // Answered, so the turn is back on the clock of anything else that is running.
    if (target.turnKey) {
      recordStage(target.turnKey, "answered");
      if (decision.answer === "deny") {
        recordTag(target.turnKey, deniedTag, "1");
      }
    }
  } catch (cause) {
    // Closed, or not an approval after all. A thumbs-up on it still says something.
    logFailure("reaction answer", cause);
    note("answer_refused");
  }
}

/** What is said about a line that never landed, which is never itself said about. */
const undeliveredPrefix = "undelivered:";

/**
 * The provider says a message we recorded as sent never landed. It can still arrive in
 * rare cases, which is why this says so only once, and why a row marked already stays
 * silent. The failure line never gets a failure line of its own, or a line that keeps
 * failing would go round for good. And if what never landed is the first bubble, they have
 * not been told what this is, so nothing goes out ahead of telling them on their next turn.
 */
async function tellOfUndelivered(
  event: Extract<ChannelEvent, { type: "delivery" }>
) {
  if (event.state !== "failed") return;
  const channel = event.conversation.channel;
  const target = await findOutboundByProviderId(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
    providerMessageId: event.message.messageId,
    byIdWhenNoChat: true,
  });
  if (!target) {
    // Nothing of ours by that id (or, with no chat named, more than one): said in the log, with
    // no id or words, where it went unseen (cold audit 168).
    logFailure("undelivered line", new Error("no outbound line matched"));
    return;
  }
  if (target.turnKey && event.failureCode) {
    recordTag(target.turnKey, "delivery_failed", event.failureCode);
  }
  if (!(await markOutboundUndelivered(db, target.id))) return;
  const key = target.idempotencyKey ?? "";
  if (key === disclosureKey) {
    await forgetDisclosure(db, {
      id: target.id,
      conversationId: target.conversationId,
      channel,
      userId: target.userId,
    });
    return;
  }
  // Whatever else happens next, it goes out carrying what this one did not get across.
  if (target.carriedNotice) await forgetNotice(db, target.conversationId);
  if (key.startsWith(undeliveredPrefix) || key.endsWith(":failure")) return;
  const identity = await findIdentityForConversation(
    db,
    channel,
    target.userId
  );
  if (!identity) return;
  const { plane } = await productionComposition.source.effective();
  const text = failureText(plane, "turn_failed");
  await sendOwed({
    conversationId: target.conversationId,
    conversation: {
      ...event.conversation,
      // The chat the line was in, from our record: an event may name none (cold audit 168).
      conversationId: target.providerConversationId,
      deliveryHint: target.deliveryHint ?? undefined,
    },
    market: target.market,
    subjectHash: subjectHash(channel, identity.externalId),
    key: `${undeliveredPrefix}${event.message.messageId}`,
    turnKey: target.turnKey ?? undefined,
    body: text,
    bubbles: [text],
  });
}

export async function handleChannelSignal(input: {
  readonly door: ChannelDoor;
  readonly event: ChannelEvent;
  readonly respond: RespondToInteraction;
  /** `openRequestFrom(resolveSession)`: a thumb only ever answers what is really open. */
  readonly readOpenRequest: ReadOpenRequest;
}) {
  const { door, event, respond, readOpenRequest } = input;
  switch (event.type) {
    case "reaction.in":
      await answerOrNote(door, event, respond, readOpenRequest);
      return;
    case "delivery":
      await tellOfUndelivered(event);
      return;
    case "line.health":
      traceMetric("channel.line_health", 1, {
        channel: event.conversation.channel,
        state: event.health,
      });
      // No person in this. A closed set, for whoever watches the logs. What a flagged line
      // holds back is each channel's `policy`, which `deliverText` reads.
      if (event.health !== "healthy") {
        console.warn(`[messaging] line health is ${event.health}`);
      }
      return;
    default:
      return;
  }
}
