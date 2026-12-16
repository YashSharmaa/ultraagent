/**
 * What each neutral event means here, on every channel. A person's message and a tap on a
 * button can start a turn. Nothing else does: a business message, a reaction or someone
 * adding the agent to a group never reaches a model. Each case returns the work that runs
 * behind the webhook's acknowledgement, if there is any.
 */
import type { ScheduleToFn } from "eve/schedules";
import { replyPathTimings } from "@config/settings";
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";
import { toolEntryOf } from "@core/control-plane/decide";
import { confirmsErasure } from "@core/rights/requests";
import { fillName, onboardingText, senderIsProven } from "@core/turn/entry";
import { inboundBody } from "@core/turn/inbound-body";
import { isStopRequest } from "@core/turn/onboarding";
import {
  approvalAnswerIn,
  askKeyPattern,
  isPlainYes,
  reactionAnswerWindowMs,
} from "@core/turn/reaction";
import { safeTurnRoute } from "@core/turn/triage";
import type {
  ChannelEvent,
  ConversationRef,
  InboundMessage,
} from "@core/ports/channel";
import { db } from "@db";
import {
  askedStage,
  claimDecline,
  findChannelIdentity,
  findInboundBody,
  findNewestOutbound,
  findOutboundByProviderId,
  newestInboundId,
  rekeyChannelIdentity,
  releaseDecline,
} from "@db/services/messaging";
import {
  claimDoorEvent,
  hasWithdrawn,
  releaseDoorEvent,
  saveBusinessConnection,
} from "@db/services/onboarding";
import { saveLiveLocation } from "@db/services/living";
import { conversationIdFor } from "@db/services/tasks";
import { handleChannelSignal, senderMayAnswer } from "../channel-signals";
import { answerTakeoverInWords } from "../live/offer";
import { answerWorkerInWords } from "../orchestration/approvals";
import { passTaskWords, passWorkTap } from "../orchestration/door";
import { reactionTakesOffer } from "../errands/reactions";
import { passMonitorTap } from "../monitors/taps";
import { passTripTap } from "../trips/taps";
import { passOperatorTap } from "../proactive/operators";
import { passAutomationTap } from "../automations/taps";
import { passDeskTap } from "../work/cards";
import { passInvestorTap } from "../investors/taps";
import { passMoneyTap } from "../money/taps";
import { passActionCardTap } from "./action-cards";
import { asksToEraseEverything, passRightsRequest } from "../rights/door";
import type { openRequestFrom, RespondToInteraction } from "../channel-signals";
import { writtenOnceAsked } from "./answer-words";
import { messagingAuth } from "./attributes";
import { sayAtTheDoor, sendOwed } from "./delivery";
import {
  acceptGroupJoined,
  acceptGroupLeft,
  acceptGroupMembers,
  acceptGroupMessage,
  acceptGroupTap,
  acceptPollUpdate,
  passGroupTap,
} from "./groups";
import { acceptInboundMessage } from "./inbound";
import type { TurnSender } from "./inbound";
import { acceptOptOut, passOnboarding, passWithdrawal } from "./onboarding";
import { passBoardTap, passBoardWords, provenOwnerOf } from "./board";
import { passReactionShortcut, passShortcutTap } from "./shortcuts";
import { stopTheTurn } from "./thinking";
import { passIntroTap } from "./intro";
import { passUndoTap, passUndoWords } from "./undo";
import { passStopSharingTap } from "./stop-sharing";
import { passPairingReaction, passPairingTap } from "./pairing";
import { notePresence } from "../presence/live";
import { passCircleTap } from "../circles/door";
import { checkEtaWatches } from "../circles/eta";
import { noteOnBehalfMessage } from "./on-behalf";
import { takeBotMessage } from "../a2a/telegram-bots";
import { subjectHash } from "./subject";
import { pausedSender } from "../rights/pause";
import { forgetOnBehalfChats } from "@db/services/connectors";
import {
  currentTrace,
  deniedTag,
  logFailure,
  recordStage,
  recordTag,
} from "./trace";

/** One note per group, and then silence. A purge takes the record at a year anyway. */
const groupNoteWindowMs = 365 * 24 * 60 * 60 * 1000;

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;
type ReadOpenRequest = ReturnType<typeof openRequestFrom>;

/**
 * A tap on a served person's button says what the button says, as the choice it is (RDF9): stored
 * as a tap, which the reading of their own words leaves out. A tap whose words our own code wrote
 * for it (a group's, a circle's, a shortcut's, a watch's) comes back as those words instead.
 */
function tapAsMessage(event: ChoiceEvent): InboundMessage {
  return {
    type: "message.in",
    conversation: event.conversation,
    eventId: event.eventId,
    occurredAt: event.occurredAt,
    message: event.message,
    senderId: event.senderId,
    transport: event.transport,
    text: event.label ?? event.optionId,
    tapped: true,
    attachments: [],
    marketLane: event.marketLane,
  };
}

function onReleaseFailed(cause: unknown) {
  logFailure("group note release", cause);
}

/**
 * What a tap on a question came to, closed, on the asking turn's row (W8): five taps in the
 * acceptance run of 2026-11-20 closed in 6 to 35 ms with nothing said and nothing answered, and
 * nothing recorded which way each went. `not_asked` is a tap on a line of ours that asked nothing
 * (that run's records narrow the five to the no-question branch, with or without a line of ours
 * under the tap), `unreadable` one whose session could not be read before its answer, and
 * `still_open` an answer the session had not settled when the looks ran out, which is only
 * recorded: it can be taken and slow, so it is never called lost (decision SX20), and
 * `answered_in_step` one taken and held for the other approvals of its step (OQ1).
 */
type TapOutcome =
  | "not_asked"
  | "not_theirs"
  | "closed"
  | "expired"
  | "answered"
  | "answer_failed"
  | "unreadable"
  | "still_open"
  | "answered_in_step"
  | "unconfirmed"
  | "needs_the_word";

function noteTap(turnKey: string | null | undefined, outcome: TapOutcome) {
  if (turnKey) recordTag(turnKey, "tap_answer", outcome);
}

/**
 * How long the record waits for a tap's answer to show in the session: checked every 1.5 s, six
 * times. A taken answer settled within half a second in the run. One still open after that is
 * recorded, never said (SX20).
 */
const tapCheckEveryMs = 1500;
const tapChecks = 6;

function wait(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isApprovalOption(optionId: string) {
  return optionId === APPROVE_OPTION_ID || optionId === DENY_OPTION_ID;
}

/**
 * What a tap that reached us gets when code knows it answered nothing: one plain line, never
 * silence, and never a promise to retry what code cannot name (SX14, SX20).
 */
async function sayTapLost(input: {
  readonly event: ChoiceEvent;
  readonly conversationId: string;
  readonly market: string;
  readonly subjectHash: string;
  readonly deliveryHint?: string | null | undefined;
  readonly turnKey?: string | null | undefined;
  /**
   * Which way it missed, kept in the line's own key, a closed code with no words of theirs: the
   * one record of a tap under a message we hold no line for, which has no turn to tag.
   */
  readonly why: "unknown_message" | "not_asked" | "unreadable";
}) {
  const { event } = input;
  const { plane } = await productionComposition.source.effective();
  // Tied to no question of ours, code cannot say what a retry would be, so it offers none (SX14).
  // Unread before the answer, the tap itself is asked for again: it answers once, or hears closed.
  const text = fillName(
    plane,
    input.why === "unreadable"
      ? plane.copy.tasks.tapNotTaken
      : event.optionId === DENY_OPTION_ID
        ? plane.copy.tasks.tapUnplacedDeny
        : plane.copy.tasks.tapUnplaced
  );
  await sendOwed({
    conversationId: input.conversationId,
    conversation: {
      ...event.conversation,
      deliveryHint: input.deliveryHint ?? undefined,
    },
    market: input.market,
    subjectHash: input.subjectHash,
    key: `tap:${event.eventId}:lost:${input.why}`,
    turnKey: input.turnKey ?? undefined,
    body: text,
    bubbles: [text],
  });
}

/**
 * After the session was told, whether it took the answer: the request it answered has to settle.
 * Still open after the last look is recorded, and nothing is said: a taken answer can settle late
 * on a busy session, and calling it lost would invite a typed yes that could run it twice (cold
 * verifiers v1 and v2, decision SX20). A session that cannot be read claims nothing either way.
 */
async function confirmTaken(input: {
  readonly target: NonNullable<
    Awaited<ReturnType<typeof findOutboundByProviderId>>
  >;
  readonly interactionId: string;
  readonly readOpenRequest: ReadOpenRequest;
}) {
  const { target } = input;
  for (let check = 0; check < tapChecks; check += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time, spaced out.
    await wait(tapCheckEveryMs);
    let open: Awaited<ReturnType<ReadOpenRequest>>;
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      open = await input.readOpenRequest(
        target.conversationId,
        input.interactionId
      );
    } catch (cause) {
      logFailure("tap check", cause);
      noteTap(target.turnKey, "unconfirmed");
      return;
    }
    if (open === undefined) return;
    // Taken: the framework settles it with the other approvals of its step, each of which is
    // asked in its turn (OQ1).
    if (open.answered === true) {
      noteTap(target.turnKey, "answered_in_step");
      // Its turn waits on their next answer, not on us: the sweep gives it a person's time, not a
      // stalled turn's five minutes (the clean-up's "Something broke" came from that clock).
      if (target.turnKey) recordStage(target.turnKey, askedStage);
      return;
    }
  }
  noteTap(target.turnKey, "still_open");
  logFailure("tap answer", new Error("still open"));
}

/**
 * A tap on a question a turn is waiting on is the answer to it, and needs no new turn.
 * Past that it is only someone saying what the button says, so a question that has
 * closed, or a button on something else, goes on as a message. The framework would make
 * its own message out of an answer to a closed question, past everything one goes through
 * here, so a closed one is not answered at all. Handled, it may leave work behind the
 * webhook's acknowledgement: a line, or the look that the answer took (W8).
 */
async function answerOpenQuestion(
  door: ChannelDoor,
  event: ChoiceEvent,
  respond: RespondToInteraction,
  readOpenRequest: ReadOpenRequest
): Promise<false | { readonly later?: () => Promise<void> }> {
  const { target, interactionId } = await tapTarget(event);
  // An approval's own yes or no, on a message that asked nothing we know of, is no answer to
  // anything: it never goes on as a typed yes either. It was silence (W8), and now the chat's own
  // person hears that it went nowhere. Anyone else's tap still answers nothing, unanswered.
  if (!target || !interactionId) {
    if (!isApprovalOption(event.optionId)) return false;
    const owner = await provenOwnerOf(door, event);
    if (!owner) return {};
    // A line of ours that asked nothing has a turn to tag; a message we hold no line for has only
    // the key of the line below.
    if (target) noteTap(target.turnKey, "not_asked");
    const lost = () =>
      sayTapLost({
        event,
        conversationId: owner.conversationId,
        market: owner.market,
        subjectHash: owner.subjectHash,
        why: target ? "not_asked" : "unknown_message",
      });
    if (target) return { later: lost };
    // A phone shows the buttons once the chat has the message, which can be before our send call
    // returns and its id is kept: a quick tap then finds nothing (the e2e-rights tap at 27 ms). So
    // the id is looked for again, after the acknowledgement, for as long as a send takes to return,
    // and only then is the tap called lost (W8, ruling K7). A tap that matches late is answered once:
    // the answer is keyed by the event.
    return {
      later: async () => {
        for (
          let look = 0;
          look < replyPathTimings.tapRelook.checks;
          look += 1
        ) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time, spaced out.
          await wait(replyPathTimings.tapRelook.everyMs);
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          const late = await tapTarget(event);
          if (late.target && late.interactionId) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- It answers, once, and stops looking.
            const answered = await answerTarget({
              door,
              event,
              respond,
              readOpenRequest,
              target: late.target,
              interactionId: late.interactionId,
            });
            // Its own closed code beside how the answer went: the id came after the tap (K7).
            if (late.target.turnKey) {
              recordTag(late.target.turnKey, "tap_id", "late");
            }
            // oxlint-disable-next-line eslint/no-await-in-loop -- Its own look after, then no more looks.
            if (answered !== false) await answered.later?.();
            return;
          }
        }
        await lost();
      },
    };
  }
  return answerTarget({
    door,
    event,
    respond,
    readOpenRequest,
    target,
    interactionId,
  });
}

/** The line of ours a tap is on, and the question its key says it asked, if any. */
async function tapTarget(event: ChoiceEvent) {
  const target = await findOutboundByProviderId(db, {
    channel: event.conversation.channel,
    providerConversationId: event.conversation.conversationId,
    providerMessageId: event.message.messageId,
  });
  const interactionId = askKeyPattern.exec(target?.idempotencyKey ?? "")?.groups
    ?.interaction;
  return { target, interactionId };
}

/** A tap on a question of ours, answered as its session can take it. See `answerOpenQuestion`. */
async function answerTarget(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
  readonly respond: RespondToInteraction;
  readonly readOpenRequest: ReadOpenRequest;
  readonly target: NonNullable<
    Awaited<ReturnType<typeof findOutboundByProviderId>>
  >;
  readonly interactionId: string;
}): Promise<false | { readonly later?: () => Promise<void> }> {
  const { door, event, respond, readOpenRequest, target, interactionId } =
    input;
  const channel = event.conversation.channel;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  // A button in someone else's hands answers nothing.
  if (!identity || identity.userId !== target.userId) {
    noteTap(target.turnKey, "not_theirs");
    return {};
  }
  const subject = subjectHash(channel, event.senderId);
  // The gate can have changed its mind since they were asked. As a message, this hears why.
  if (!(await senderMayAnswer(door, target.market, channel, subject))) {
    return false;
  }
  const approval = isApprovalOption(event.optionId);
  const notTaken = {
    later: () =>
      sayTapLost({
        event,
        conversationId: target.conversationId,
        market: target.market,
        subjectHash: subject,
        deliveryHint: target.deliveryHint,
        turnKey: target.turnKey,
        why: "unreadable",
      }),
  };
  const lookAfter = {
    later: () => confirmTaken({ target, interactionId, readOpenRequest }),
  };
  let open: Awaited<ReturnType<ReadOpenRequest>>;
  try {
    open = await readOpenRequest(target.conversationId, interactionId);
  } catch (cause) {
    logFailure("tap answer", cause);
    // Nothing was answered. A yes or a no never goes on as a typed one (HX183): it is told instead.
    if (!approval) return false;
    noteTap(target.turnKey, "unreadable");
    return notTaken;
  }
  try {
    if (open === undefined) {
      // A yes or a no on a question that already has its answer answers nothing. Gone on as a
      // message, the framework gave it to whatever approval was open by then: a second call with
      // a changed amount went out on the first one's yes (R13 on the founders' runner, HX183).
      if (!approval) return false;
      noteTap(target.turnKey, "closed");
      const { plane } = await productionComposition.source.effective();
      const text = fillName(plane, plane.copy.tasks.questionClosed);
      await sendOwed({
        conversationId: target.conversationId,
        conversation: {
          ...event.conversation,
          deliveryHint: target.deliveryHint ?? undefined,
        },
        market: target.market,
        subjectHash: subject,
        key: `tap:${event.eventId}:closed`,
        turnKey: target.turnKey ?? undefined,
        body: text,
        bubbles: [text],
      });
      return {};
    }
    // An approval expires. A question does not, because nothing happens on its say-so.
    if (
      open.kind === "approval" &&
      Date.now() - target.createdAt.getTime() > reactionAnswerWindowMs
    ) {
      noteTap(target.turnKey, "expired");
      const { plane } = await productionComposition.source.effective();
      const text = fillName(plane, plane.copy.approvalExpired);
      await sendOwed({
        conversationId: target.conversationId,
        conversation: {
          ...event.conversation,
          deliveryHint: target.deliveryHint ?? undefined,
        },
        market: target.market,
        subjectHash: subject,
        key: `tap:${event.eventId}:expired`,
        turnKey: target.turnKey ?? undefined,
        body: text,
        bubbles: [text],
      });
      return {};
    }
    // Deleting everything takes their typed word, as a thumb on it does (LPA2): a tap is answered
    // with what to type, and the question stays open.
    if (
      open.kind === "approval" &&
      event.optionId === APPROVE_OPTION_ID &&
      asksToEraseEverything(open.prompt)
    ) {
      noteTap(target.turnKey, "needs_the_word");
      const { plane } = await productionComposition.source.effective();
      const text = fillName(plane, plane.copy.rights.eraseAskTyped);
      await sendOwed({
        conversationId: target.conversationId,
        conversation: {
          ...event.conversation,
          deliveryHint: target.deliveryHint ?? undefined,
        },
        market: target.market,
        subjectHash: subject,
        key: `tap:${event.eventId}:word`,
        turnKey: target.turnKey ?? undefined,
        body: text,
        bubbles: [text],
      });
      return {};
    }
  } catch (cause) {
    // Its line did not go. A yes or a no still never goes on as a typed one (HX183).
    logFailure("tap answer", cause);
    return approval ? {} : false;
  }
  try {
    await answerWith(respond, {
      target,
      interactionId,
      optionId: event.optionId,
      how: "tap",
      event,
      subject,
    });
  } catch (cause) {
    logFailure("tap answer", cause);
    if (!approval) return false;
    // It can have reached the session before it failed, so nothing says it went nowhere: the look
    // after it only records how it settled (SX20).
    noteTap(target.turnKey, "answer_failed");
    return lookAfter;
  }
  if (!approval) return {};
  noteTap(target.turnKey, "answered");
  return lookAfter;
}

/** The session is told, and the turn that was waiting on it goes on. */
async function answerWith(
  respond: RespondToInteraction,
  input: {
    readonly target: NonNullable<
      Awaited<ReturnType<typeof findOutboundByProviderId>>
    >;
    readonly interactionId: string;
    readonly optionId: string;
    readonly how: "tap" | "typed";
    readonly event: ChoiceEvent | InboundMessage;
    readonly subject: string;
  }
) {
  const { target, interactionId, optionId, how, event, subject } = input;
  const { channel, conversationId } = event.conversation;
  await respond(target.conversationId, {
    interactionId,
    optionId,
    idempotencyKey: `${how}:${event.eventId}`,
    auth: messagingAuth({
      userId: target.userId,
      channel,
      conversationId: target.conversationId,
      conversation: {
        channel,
        conversationId,
        deliveryHint: target.deliveryHint ?? undefined,
      },
      market: target.market,
      route: safeTurnRoute,
      turnKey: target.turnKey ?? `${how}-${event.eventId}`,
      inboundId: await newestInboundId(db, target.conversationId),
      subjectHash: subject,
      traceId: currentTrace()?.traceId,
    }),
  });
  // Answered, so the turn is back on the clock of anything else that is running.
  if (target.turnKey) {
    recordStage(target.turnKey, "answered");
    if (optionId === DENY_OPTION_ID) recordTag(target.turnKey, deniedTag, "1");
  }
}

/**
 * Plainly no is always an answer. Yes to deleting everything has to say so. A nod such as "ok"
 * answers what can be undone and what nothing keeps, and past that, or on a tool nobody can name,
 * it has to be a yes.
 */
function typedOption(
  said: string | undefined,
  input: {
    readonly erasing: boolean;
    readonly plainly: boolean;
    readonly prompt: string;
    readonly undoable: boolean;
  }
) {
  if (said === "deny") return DENY_OPTION_ID;
  // From what the session says it asked, and not from what went out, which can be reworded.
  if (asksToEraseEverything(input.prompt)) {
    return input.erasing ? APPROVE_OPTION_ID : undefined;
  }
  return said === "approve" && (input.plainly || input.undoable)
    ? APPROVE_OPTION_ID
    : undefined;
}

/**
 * Section 8's typed yes, which is the only answer a channel with no buttons has. It answers the
 * approval a turn is waiting on and starts nothing, because as a new message it would take the
 * question away and leave a model with a yes to nothing. It takes the person who was asked, on a
 * transport that proves them, in their own words, with the question the last thing said to them
 * and still open. Everything else goes on as a message.
 */
async function answerApprovalInWords(
  door: ChannelDoor,
  event: InboundMessage,
  respond: RespondToInteraction,
  readOpenRequest: ReadOpenRequest
) {
  if (
    event.forwarded === true ||
    event.attachments.length > 0 ||
    event.shared
  ) {
    return false;
  }
  const said = approvalAnswerIn(event.text);
  const erasing = confirmsErasure(event.text);
  if (!said && !erasing) return false;
  const channel = event.conversation.channel;
  const target = await findNewestOutbound(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  const interactionId = askKeyPattern.exec(target?.idempotencyKey ?? "")?.groups
    ?.interaction;
  if (!target || !interactionId || target.status !== "sent") return false;
  const identity = await findChannelIdentity(db, channel, event.senderId);
  if (!identity || identity.userId !== target.userId) return false;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport: event.transport,
      verifiedPhone: event.verifiedPhone ?? identity.phoneE164 ?? undefined,
    })
  ) {
    return false;
  }
  const subject = subjectHash(channel, event.senderId);
  if (!(await senderMayAnswer(door, target.market, channel, subject))) {
    return false;
  }
  // A provider's retry finds the question closed by its own first try. It is still no new message.
  if (!(await claimDoorEvent(db, channel, event.eventId))) return true;
  try {
    const open = await readOpenRequest(target.conversationId, interactionId);
    const entry = open?.tool ? toolEntryOf(plane, open.tool) : undefined;
    const optionId =
      open?.kind === "approval"
        ? typedOption(said, {
            erasing,
            plainly: isPlainYes(event.text),
            prompt: open.prompt,
            // A note a gate stopped can hold an address from a forward, and it stays. So it takes a
            // plain yes too, though a note can be taken out again. See decision H8.
            undoable:
              entry !== undefined &&
              entry.effectClass !== "irreversible" &&
              entry.personalMemory !== true,
          })
        : undefined;
    // A yes is theirs only when written once the question was put to them (LPA3): a message sent
    // before it reached them, delivered late, was about something else. A no is always taken.
    if (
      !optionId ||
      (optionId === APPROVE_OPTION_ID &&
        !writtenOnceAsked(event.occurredAt, target.createdAt))
    ) {
      await releaseDoorEvent(db, channel, event.eventId);
      return false;
    }
    await answerWith(respond, {
      target,
      interactionId,
      optionId,
      how: "typed",
      event,
      subject,
    });
    return true;
  } catch (cause) {
    // Not answered, so the provider has to be able to bring it back.
    await releaseDoorEvent(db, channel, event.eventId);
    throw cause;
  }
}

/** Direct messages only for now: one short note that says so, and no second one. */
async function noteGroupOnce(door: ChannelDoor, conversation: ConversationRef) {
  const channel = conversation.channel;
  const handleHash = subjectHash(
    channel,
    `group:${conversation.conversationId}`
  );
  const first = await claimDecline(db, {
    channel,
    handleHash,
    windowMs: groupNoteWindowMs,
  });
  if (!first) return undefined;
  return async () => {
    const { plane } = await productionComposition.source.effective();
    // Nobody heard it, so the next message there gets to say it.
    const release = () =>
      releaseDecline(db, channel, handleHash).catch(onReleaseFailed);
    try {
      const outcomes = await sayAtTheDoor({
        door,
        conversation,
        text: onboardingText(plane, "groupNote"),
        key: `group-note:${handleHash}`,
        ctl: { market: "door", signal: AbortSignal.timeout(20_000) },
        // It says what this is itself, and a group has no thread of ours to read.
        withNotice: false,
      });
      if (outcomes.some((outcome) => outcome.mode === "blocked")) {
        await release();
      }
    } catch (cause) {
      logFailure("group note", cause);
      await release();
    }
  };
}

/** A live share says it lasts "until stopped" with this; it is held to a day here. */
const longestLiveShareMs = 24 * 60 * 60 * 1000;

/** An edit that carries a location and nothing else: a live share moving, never words (LM8). */
function isLocationMove(message: InboundMessage) {
  return (
    message.shared?.kind === "location" &&
    message.text.trim() === "" &&
    message.attachments.length === 0
  );
}

/**
 * A live location moved (decision LM8). Each move arrives as an edit of the message
 * that started the share, and none of them is something said: the newest point goes on the share's
 * one row, and no turn starts. The share itself was a message, and answered once as one. Only the
 * person's own direct chat writes here, and only someone who has not stopped us.
 */
async function acceptLocationMove(message: InboundMessage) {
  const shared = message.shared;
  if (shared?.kind !== "location") return undefined;
  const channel = message.conversation.channel;
  if (await hasWithdrawn(db, channel, subjectHash(channel, message.senderId))) {
    return undefined;
  }
  const identity = await findChannelIdentity(db, channel, message.senderId);
  const conversationId = await conversationIdFor(db, {
    channel,
    providerConversationId: message.conversation.conversationId,
  });
  if (!identity || !conversationId) return undefined;
  const sentAt = Date.parse(message.occurredAt);
  const lasts = Math.min(
    (shared.livePeriodSeconds ?? 0) * 1000,
    longestLiveShareMs
  );
  await saveLiveLocation(db, {
    conversationId,
    providerMessageId: message.message.messageId,
    latitude: shared.latitude,
    longitude: shared.longitude,
    // A move with no period left is the share ending: its point goes at the next write.
    liveUntil: new Date(
      (Number.isNaN(sentAt) ? Date.now() : sentAt) + Math.max(lasts, 0)
    ),
    now: Date.now(),
  });
  // And the person's newest point, for every chat of theirs, until the share ends (8F, LOC1).
  await notePresence({
    userId: identity.userId,
    conversationId,
    providerMessageId: message.message.messageId,
    latitude: shared.latitude,
    longitude: shared.longitude,
    sharedAt: Number.isNaN(sentAt) ? Date.now() : sentAt,
    livePeriodSeconds: shared.livePeriodSeconds ?? 0,
    now: Date.now(),
  });
  // "Tell Mum when I'm 10 minutes away": its one line, from this move, never a turn (9A, CR9).
  await checkEtaWatches(identity.userId, Date.now());
  return undefined;
}

/**
 * Someone corrected what they sent. If a turn was told the old words the correction has
 * to reach it too, so it goes in as a new message. Telegram also sends this when nothing
 * they wrote changed, and an edit to something never stored has no turn to correct.
 */
async function acceptEdit(input: {
  readonly door: ChannelDoor;
  readonly message: InboundMessage;
  readonly sender: (conversationId: string) => TurnSender;
  readonly receivedAt: number;
}) {
  const { door, message, sender } = input;
  const channel = message.conversation.channel;
  // Saying stop by editing a message is still saying stop, and it never reaches a model.
  if (isStopRequest(message.text)) {
    const gate = door.entry.consentFirst
      ? await passOnboarding({ door, event: message, sender })
      : await passWithdrawal({ door, event: message, sender });
    if (gate.outcome === "handled") return gate.answer;
  }
  const stored = await findInboundBody(db, {
    channel,
    providerConversationId: message.conversation.conversationId,
    providerMessageId: message.message.messageId,
  });
  if (stored === undefined) return undefined;
  const asFirstWritten = inboundBody({ ...message, type: "message.in" });
  if (stored === asFirstWritten || stored === inboundBody(message)) {
    return undefined;
  }
  if (await hasWithdrawn(db, channel, subjectHash(channel, message.senderId))) {
    return undefined;
  }
  return acceptInboundMessage(input);
}

/**
 * What a provider charged, for whoever watches the logs until there is a ledger to write
 * it to. A country, a category and a price, with nobody in it. No price is not a price of
 * zero: it is a rate card we could not read.
 */
function reportCost(
  door: ChannelDoor,
  channel: string,
  cost: NonNullable<Extract<ChannelEvent, { type: "delivery" }>["cost"]>
) {
  const { country, category, billable, usd } = cost;
  console.info(
    `[messaging] ${channel} cost country=${country ?? "unknown"} category=${category} billable=${String(billable)} usd=${usd === undefined ? "unknown" : String(usd)}`
  );
  // The rate card can be unreadable, and then this is an unknown on the ledger, not nothing.
  productionComposition.meter.account(
    {
      kind: "message",
      calls: 1,
      state: "finished",
      costMicros: !billable
        ? 0
        : usd === undefined
          ? undefined
          : Math.ceil(usd * 1_000_000),
    },
    {
      port: "channel",
      adapter: door.adapter,
      ctl: {
        market: "door",
        signal: new AbortController().signal,
        trace: currentTrace(),
      },
    }
  );
}

/**
 * A new number means a new key for the same person. Nothing about them moves but the key,
 * including their market: people keep theirs until they say otherwise.
 */
async function moveIdentity(
  event: Extract<ChannelEvent, { type: "identity.changed" }>
) {
  if (!event.previousSenderId) return;
  const channel = event.conversation.channel;
  const moved = await rekeyChannelIdentity(db, {
    channel,
    previousExternalId: event.previousSenderId,
    externalId: event.senderId,
    verifiedPhone: event.verifiedPhone,
  });
  if (moved === "new_key_taken") {
    console.warn(`[messaging] ${channel}: a new id arrived before its move`);
  }
}

/**
 * Only someone who wrote to us is waiting to hear back. Nothing else this reads is a message
 * from a person, so a failure on it has nobody to tell.
 */
export function eventHasSomeoneWaiting(event: ChannelEvent) {
  return event.type === "message.in" || event.type === "choice.in";
}

/**
 * A new key has to land ahead of the messages in the same webhook, or the first of them
 * would make that person a stranger. Everything else stays in the order it came.
 */
export function inHandlingOrder(events: readonly ChannelEvent[]) {
  return events.toSorted(
    (left, right) =>
      Number(right.type === "identity.changed") -
      Number(left.type === "identity.changed")
  );
}

export async function acceptChannelEvent(input: {
  readonly door: ChannelDoor;
  readonly event: ChannelEvent;
  readonly sender: (conversationId: string) => TurnSender;
  readonly respond: RespondToInteraction;
  readonly readOpenRequest: ReadOpenRequest;
  readonly receivedAt: number;
  readonly to: ScheduleToFn;
}): Promise<(() => Promise<void>) | undefined> {
  const { door, event, sender, respond, readOpenRequest, receivedAt, to } =
    input;
  const channel = event.conversation.channel;
  switch (event.type) {
    case "message.in":
    case "choice.in": {
      // Someone who stopped us, or whose market closed, still gets to know and to leave.
      const rights = await passRightsRequest({ door, event, sender });
      if (rights.outcome === "handled") return rights.answer;
      // Work under way is what "cancel that" means, with nothing open it is only words. A plain
      // "cancel" is a stop anywhere else, and read as one here it would take back far more.
      if (event.type === "message.in") {
        // While they hold a browser, "done", "stop" and "more time" are about it (plan 3.12).
        if (await answerTakeoverInWords({ event, to })) return undefined;
        // What a worker asked, the last thing said to them, goes back to that worker.
        if (await answerWorkerInWords({ door, event, to })) return undefined;
        const taskWords = await passTaskWords({ door, event, to });
        if (taskWords) return taskWords;
        // "undo" while a send of theirs waits out its 20 s, and the board's own words (BD1, BD3).
        const undone = await passUndoWords({ door, event });
        if (undone) return undone;
        const board = await passBoardWords({ door, event });
        if (board) return board;
      }
      // "cancel" is a stop, and said to a question that is open it answers that question. Read
      // as a stop it would end the session the question is in, and take back more than they said.
      if (
        event.type === "message.in" &&
        isStopRequest(event.text) &&
        approvalAnswerIn(event.text) === "deny" &&
        (await answerApprovalInWords(door, event, respond, readOpenRequest))
      ) {
        return undefined;
      }
      const gate = door.entry.consentFirst
        ? await passOnboarding({ door, event, sender })
        : await passWithdrawal({ door, event, sender });
      if (gate.outcome === "handled") return gate.answer;
      // [Undo] on a send that waits, [Hide board], and a reaction's own question (BD1, BD3, BD4),
      // each read by its key with no model.
      if (event.type === "choice.in") {
        // The speak-up question's own buttons, wherever it sits now, so a tap on it never reaches
        // a session where something else waits for an answer (XB4).
        if ((await passIntroTap({ door, event })) === "handled") {
          return undefined;
        }
        if ((await passUndoTap({ door, event })) === "handled")
          return undefined;
        if ((await passBoardTap({ door, event })) === "handled")
          return undefined;
        if ((await passStopSharingTap({ door, event })) === "handled") {
          return undefined;
        }
        // A button about one of their groups, in their own chat (GR8 to GR14). [Go ahead] under a
        // poll's winner comes back as their own words for the turn that does it.
        const groupTap = await passGroupTap({ door, event });
        if (groupTap.outcome === "handled") return undefined;
        if (groupTap.outcome === "words") {
          return acceptInboundMessage({
            door,
            message: {
              ...tapAsMessage(event),
              text: groupTap.text,
              tapped: false,
            },
            sender,
            receivedAt,
            mustAnswer: true,
          });
        }
        // [Link them] or [No] under a pairing question, from the home chat only (ID3).
        if ((await passPairingTap({ door, event })) === "handled") {
          return undefined;
        }
        // A circle's button (9A, CR2 to CR11), from whoever it is theirs to tap. A spender's
        // [Go ahead] comes back as their words, for the turn that spends and asks them again.
        const circleTap = await passCircleTap({ door, event });
        if (circleTap.outcome === "handled") return undefined;
        if (circleTap.outcome === "words") {
          return acceptInboundMessage({
            door,
            message: {
              ...tapAsMessage(event),
              text: circleTap.text,
              tapped: false,
            },
            sender,
            receivedAt,
            mustAnswer: true,
          });
        }
        const shortcut = await passShortcutTap({ door, event, to });
        if (shortcut.outcome === "handled") return undefined;
        if (shortcut.outcome === "words") {
          // Their choice, as words, for the turn that acts on it (a watch's first look).
          return acceptInboundMessage({
            door,
            message: {
              ...tapAsMessage(event),
              text: shortcut.text,
              tapped: false,
            },
            sender,
            receivedAt,
            mustAnswer: true,
          });
        }
      }
      // A tap under a job's card or its question names that job: [Stop], [What's left?] or an
      // answer, read by its key with no model, whichever job asked last (LM9).
      if (
        event.type === "choice.in" &&
        (await passWorkTap({ door, event, to })) === "handled"
      ) {
        return undefined;
      }
      // A founder's [Acknowledge 6h] under an operator page (decisions SQ7, KI2): `a:` keys only.
      if (
        event.type === "choice.in" &&
        (await passOperatorTap({ door, event })) === "handled"
      ) {
        return undefined;
      }
      // A tap under a chaser, a watch or a brief names that monitor (decisions WT6, WT11). A
      // chaser's [Send] waits out its 20 s after the tap is acknowledged (KT7). A brief's
      // [Draft n] goes on as its words in full, as the desk card's [Draft] does (F63, CWK9).
      const monitorTap =
        event.type === "choice.in"
          ? await passMonitorTap({ door, event })
          : "not_ours";
      if (monitorTap === "handled") return undefined;
      if (monitorTap !== "not_ours" && "later" in monitorTap) {
        return monitorTap.later;
      }
      if (monitorTap !== "not_ours" && event.type === "choice.in") {
        return acceptInboundMessage({
          door,
          message: {
            ...tapAsMessage(event),
            text: monitorTap.words,
            tapped: false,
          },
          sender,
          receivedAt,
          mustAnswer: true,
        });
      }
      // A tap on a trip's own buttons: its status checks, receipts, mail offer or group (9C, TR4 to TR9).
      if (
        event.type === "choice.in" &&
        (await passTripTap({ door, event })) === "handled"
      ) {
        return undefined;
      }
      // A tap under an automation's card, a run's next step or the weekly recap (AT4, AT6, AT12).
      if (
        event.type === "choice.in" &&
        (await passAutomationTap({ door, event })) === "handled"
      ) {
        return undefined;
      }
      // A tap on the work desk's inbox or deals card: [Archive] and [Remind] are done in code,
      // and a draft goes on as what its button says in full (decision WK5).
      const deskTap =
        event.type === "choice.in"
          ? await passDeskTap({ door, event })
          : undefined;
      if (deskTap === "handled") return undefined;
      // A tap on a card of next steps or a voice note's list (8C, decision AC5): a reminder or a
      // calendar file in code, anything else on as what its button says, which holds no value
      // from what they forwarded (AC1).
      const cardTap =
        event.type === "choice.in" && deskTap === undefined
          ? await passActionCardTap({ door, event })
          : undefined;
      if (cardTap === "handled") return undefined;
      // A tap on the investor desk's deal flow or portfolio card (8G): on as its words in full.
      const investorTap =
        event.type === "choice.in" &&
        deskTap === undefined &&
        cardTap === undefined
          ? await passInvestorTap({ door, event })
          : undefined;
      if (investorTap === "handled") return undefined;
      // A tap on the money desk's card, a payee's reminder or a chaser (9B, MO8): done in code.
      if (
        event.type === "choice.in" &&
        investorTap === undefined &&
        (await passMoneyTap({ door, event })) === "handled"
      ) {
        return undefined;
      }
      if (event.type === "choice.in") {
        const answered = await answerOpenQuestion(
          door,
          event,
          respond,
          readOpenRequest
        );
        if (answered) return answered.later;
      }
      if (
        event.type === "message.in" &&
        (await answerApprovalInWords(door, event, respond, readOpenRequest))
      ) {
        return undefined;
      }
      const tapped = event.type === "choice.in" ? tapAsMessage(event) : event;
      const message =
        deskTap !== undefined
          ? { ...tapped, text: deskTap.words, tapped: false }
          : cardTap !== undefined
            ? { ...tapped, text: cardTap.words, tapped: false }
            : investorTap !== undefined
              ? { ...tapped, text: investorTap.words, tapped: false }
              : tapped;
      return acceptInboundMessage({
        door,
        message,
        sender,
        receivedAt,
        mustAnswer: event.type === "choice.in",
      });
    }
    case "message.edited":
      // A live location's moves are never words, and never start a turn (F-1, LM8).
      if (isLocationMove(event)) return acceptLocationMove(event);
      return acceptEdit({ door, message: event, sender, receivedAt });
    // Groups: the person who added the agent, where their market has them on, and the one
    // note everywhere else (`./groups.ts`, decisions GR1 to GR6).
    case "group.joined":
      return acceptGroupJoined({
        door,
        event,
        noteOnce: () => noteGroupOnce(door, event.conversation),
      });
    case "group.message":
      return acceptGroupMessage({
        door,
        event,
        sender,
        receivedAt,
        noteOnce: () => noteGroupOnce(door, event.conversation),
      });
    case "group.left":
      return acceptGroupLeft(event);
    // The room taps, the owner talks (GR7): a vote or a claim, never a request or a model call.
    case "group.tap":
      return acceptGroupTap(event);
    // Someone came into the room or left it (GR13, GR14), and a poll of ours moved (GR8).
    case "group.members":
      return acceptGroupMembers(event);
    case "poll.update":
      return acceptPollUpdate(event);
    // A thumbs-up can answer an approval. It starts no turn, and someone who stopped us, or
    // whose account is paused, has nothing open to answer (finding 49): a pause holds every
    // way in, and its read fails open as the door's does.
    case "reaction.in":
      if (
        !(await hasWithdrawn(
          db,
          channel,
          subjectHash(channel, event.senderId)
        )) &&
        !(await pausedSender(channel, event.senderId))
      ) {
        // A thumbs-up on a pairing question is its yes, and a thumbs-down its no (ID3).
        if ((await passPairingReaction({ door, event })) === "handled") {
          return undefined;
        }
        // A thumbs-up on a message that offers something is their yes to it (decision ER6).
        const yes = await reactionTakesOffer({ door, event });
        if (yes) {
          return acceptInboundMessage({
            door,
            message: yes,
            sender,
            receivedAt,
            mustAnswer: true,
          });
        }
        // A reaction that asks for something gets its one question (BD4), or takes a send back.
        if ((await passReactionShortcut({ door, event })) === "handled") {
          return undefined;
        }
        await handleChannelSignal({
          door,
          event,
          respond,
          readOpenRequest,
        });
      }
      return undefined;
    // The stop under "Thinking…" ends the turn under way, and any job it started (BD6).
    case "generation.stopped":
      await stopTheTurn({ door, event, sender, to });
      return undefined;
    case "delivery":
      if (event.cost) reportCost(door, channel, event.cost);
      await handleChannelSignal({ door, event, respond, readOpenRequest });
      return undefined;
    case "line.health":
      await handleChannelSignal({ door, event, respond, readOpenRequest });
      return undefined;
    case "identity.changed":
      await moveIdentity(event);
      return undefined;
    case "opt_out":
      return acceptOptOut({ door, event, sender });
    case "onbehalf.connection":
      if (await claimDoorEvent(db, channel, event.eventId)) {
        await saveBusinessConnection(db, {
          channel,
          connectionId: event.connectionId,
          ownerHash: subjectHash(channel, event.ownerId),
          enabled: event.enabled,
          canReply: event.canReply,
        });
        // Turned off at their end: the chats they chose go with it.
        if (!event.enabled) {
          await forgetOnBehalfChats({
            channel,
            connectionId: event.connectionId,
          });
        }
      }
      return undefined;
    // Words between someone and the person who connected us. None of them is read or kept:
    // only that this chat wrote, by whom and when, so they can choose it and a reply stays
    // inside the provider's window. See `agent/tools/replies.ts`.
    case "onbehalf.message":
      if (!event.edited && event.privateChat !== false) {
        await noteOnBehalfMessage(channel, event).catch((cause: unknown) => {
          logFailure("on-behalf note", cause);
        });
      }
      return undefined;
    case "onbehalf.deleted":
      return undefined;
    // Another bot wrote to ours (AGR-s3-1): a peer, never a person and never an instruction. It
    // reaches someone only at a handle they turned on, from a bot they allowed, screened, as one
    // message in their chat that does nothing by itself. Once, however often it is delivered.
    case "peer.bot":
      if (await claimDoorEvent(db, channel, event.eventId)) {
        await takeBotMessage(event);
      }
      return undefined;
    default:
      return undefined;
  }
}
