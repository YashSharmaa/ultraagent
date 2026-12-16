/**
 * The rights someone can use by simply asking, with no model, ahead of everything else at the
 * door. Someone who stopped us, or whose market has closed, still has every right to know what
 * we hold and to have it gone, so this comes before those gates. Nothing they say here goes in
 * the transcript or reaches a model. What it reads is a whole message from a short list, from a
 * sender the channel proves, who already has an account: anyone else goes on as usual.
 */
import { openDoor } from "@compose/door";
import type { ChannelDoor } from "@compose/door";
import { ledgerKeyring, productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { e164Of } from "@core/control-plane/market-resolution";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { consentWithdrawalIn } from "@core/rights/consent";
import { channelNameOf } from "@core/rights/copy";
import { receiptLines } from "@core/rights/receipt";
import {
  asksForReceipt,
  confirmsErasure,
  eraseAskWindowMs,
  eraseNoOption,
  eraseYesOption,
  keepsEverything,
  pauseRequestIn,
  privacyRequestIn,
  receiptIdAskedFor,
  rightsRequestIn,
} from "@core/rights/requests";
import type {
  PrivacyRequestKind,
  RightsRequestKind,
} from "@core/rights/requests";
import { fillName, senderIsProven } from "@core/turn/entry";
import { isStopRequest } from "@core/turn/onboarding";
import { db } from "@db";
import {
  conversationOwner,
  ensureConversation,
  findChannelIdentity,
  findNewestOutbound,
} from "@db/services/messaging";
import { lapsedUntold } from "@db/services/incognito";
import { claimDoorEvent } from "@db/services/onboarding";
import { leaveWaitlistByChat } from "@db/services/waitlist";
import {
  approveAskedErasure,
  claimRightsAnswersDue,
  closeRightsRequest,
  findAskedErasure,
  holdRightsAnswer,
  latestReceiptOf,
  listAskedErasures,
  readErasureReceipt,
  settleRightsAnswer,
} from "@db/services/rights";
import { writtenOnceAsked } from "@agent/lib/messaging/answer-words";
import { withNoticeIfDue } from "@agent/lib/messaging/delivery";
import type { DoorGate } from "@agent/lib/messaging/onboarding";
import type { TurnSender } from "@agent/lib/messaging/inbound";
import { subjectHash } from "@agent/lib/messaging/subject";
import { currentTrace, logFailure } from "@agent/lib/messaging/trace";
import {
  closeRequest,
  makeExportLink,
  openRequest,
  personFromIdentity,
  tellPerson,
  whatWeDidText,
  whatWeHoldText,
  whatWeRememberText,
  withdrawHealthConsent,
} from "./desk";
import type { RightsPerson } from "./desk";
import { endWith, receiptUrl, runDueErasures } from "./erasure";
import { exportGoesAsFile, sendExportInChat } from "./export-chat";
import { endIncognito, sayLapsedIncognito, startIncognito } from "./incognito";
import { answerVoiceAsk } from "./voice";
import { answerPause, pausedSender, pauseHeldLine } from "./pause";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

const passing: DoorGate = { outcome: "pass" };
const handled: DoorGate = { outcome: "handled" };

function copyLine(text: string) {
  return fillName(controlPlane, text);
}

const copy = () => controlPlane.copy.rights;

/** Whether this is what deleting everything asks. A plain yes answers nothing that says this. */
export function asksToEraseEverything(said: string) {
  return said.includes(copyLine(copy().eraseAsk));
}

/** Longer than one send takes. Past this whoever claimed a held answer has gone. */
const answerLeaseMs = 2 * 60 * 1000;
const answersPerSweep = 25;

/**
 * Comes back when a provider says it can, on this process, and the sweep does it if this one has
 * gone. Nothing a person asked for waits anywhere: the answer is worked out again then, and a
 * link is a new link, so no words and no token sit on the row.
 */
async function holdForTheWait(
  id: string,
  askedAs: RightsRequestKind,
  retryAfter: string
) {
  const at = Date.parse(retryAfter);
  const retryAt = new Date(Number.isNaN(at) ? Date.now() + 60_000 : at);
  await holdRightsAnswer(db, id, { retryAt, askedAs });
  const timer = setTimeout(
    () => {
      void retryRightsAnswers(Date.now()).catch((cause: unknown) => {
        logFailure("rights retry", cause);
      });
    },
    Math.max(0, retryAt.getTime() - Date.now())
  );
  timer.unref();
}

/** The question, for a request that is already on the record. */
async function putTheQuestion(
  door: Pick<ChannelDoor, "ask">,
  person: RightsPerson,
  id: string
) {
  const { text: prompt, landed } = await withNoticeIfDue(
    person.conversation,
    `${copyLine(copy().eraseAsk)}\n${copyLine(copy().eraseAskTyped)}`,
    "say_so",
    person.market
  );
  const outcome = await door.ask(
    person.conversation,
    prompt,
    // A button may keep their data, never delete it: their typed DELETE is the only yes (LPL1).
    [{ id: eraseNoOption, label: copyLine(copy().eraseNo) }],
    `rights:${id}:ask`,
    {
      market: "door",
      signal: AbortSignal.timeout(20_000),
      correlationHash: person.subject,
      trace: currentTrace(),
    }
  );
  if (outcome.mode !== "blocked") {
    landed();
    await settleRightsAnswer(db, id);
    return;
  }
  // It can still go, and their "delete everything" is not lost to a provider's minute.
  if (outcome.reason === "rate" && outcome.retryAfter) {
    await holdForTheWait(id, "erase", outcome.retryAfter);
    return;
  }
  // Nobody heard it, so nobody can say yes to it, and it is not left waiting.
  await closeRightsRequest(db, id, { outcome: "not_asked", at: new Date() });
}

async function askToErase(door: ChannelDoor, person: RightsPerson) {
  await putTheQuestion(
    door,
    person,
    await openRequest(person, "erase", "asked")
  );
}

/**
 * Their typed DELETE. A deletion runs on what they agreed to here, so one that has lapsed tells
 * them, and one with a row under it goes straight to work behind the acknowledgement. It counts
 * only when written once the question was put to them (LPL1, the rule LPA3 and LPX1 hold for the
 * agent's approvals): one sent before it, or while a provider still holds it back, was not an
 * answer to it, so they are told again what to type and it stays open.
 */
async function eraseOnTheirWord(input: {
  readonly person: RightsPerson;
  readonly key: string;
  readonly sender: (conversationId: string) => TurnSender;
  readonly writtenAt: string;
}) {
  const { person, key, sender, writtenAt } = input;
  const asked = await findAskedErasure(db, {
    subjectHash: person.subject,
    since: new Date(Date.now() - eraseAskWindowMs),
  });
  if (
    asked &&
    (asked.retryAt !== null || !writtenOnceAsked(writtenAt, asked.openedAt))
  ) {
    await tellPerson(person, `${key}:typed`, copyLine(copy().eraseAskTyped));
    return;
  }
  if (!asked || !(await approveAskedErasure(db, asked.id))) {
    await tellPerson(person, `${key}:expired`, copyLine(copy().eraseExpired));
    return;
  }
  await tellPerson(person, `${key}:started`, copyLine(copy().eraseStarted));
  await runDueErasures({ end: endWith(sender), onlyId: asked.id });
}

/**
 * A tap on [Delete everything], which only a question asked before LPL1 still carries: it deletes
 * nothing. With the question open they are told what to type; with none, that it has lapsed.
 */
async function eraseTapped(person: RightsPerson, key: string) {
  const asked = await findAskedErasure(db, {
    subjectHash: person.subject,
    since: new Date(Date.now() - eraseAskWindowMs),
  });
  await tellPerson(
    person,
    `${key}:typed`,
    copyLine(asked ? copy().eraseAskTyped : copy().eraseExpired)
  );
}

/** What the request asks for, worked out from the record each time it is said. */
function answerText(kind: RightsRequestKind, person: RightsPerson) {
  if (kind === "know") return whatWeHoldText(person);
  return kind === "remember"
    ? whatWeRememberText(person)
    : whatWeDidText(person);
}

/** Says it, and if a provider said to wait, comes back and says it then. */
async function tellAnswer(input: {
  readonly person: RightsPerson;
  readonly id: string;
  readonly kind: RightsRequestKind;
  readonly text: string;
}) {
  const { person, id, kind, text } = input;
  const told = await tellPerson(person, `rights:${id}:answer`, text);
  if (told.landed) {
    await settleRightsAnswer(db, id);
    // An export is still open: it comes to something when the link is used, or runs out.
    if (kind !== "export") {
      await closeRequest(
        person,
        id,
        kind === "did" ? "did" : "know",
        "answered"
      );
    }
    return;
  }
  if (told.retryAfter) {
    await holdForTheWait(id, kind, told.retryAfter);
    return;
  }
  // One that did not land and will not stays open, on its clock, where an operator can see it.
  await settleRightsAnswer(db, id);
}

async function answer(input: {
  readonly kind: RightsRequestKind;
  readonly door: ChannelDoor;
  readonly person: RightsPerson;
}) {
  const { kind, door, person } = input;
  if (kind === "erase") {
    await askToErase(door, person);
    return;
  }
  if (kind === "export") {
    // No address a phone can open: the file itself, in their chat (decision LK4).
    if (exportGoesAsFile()) {
      const id = await openRequest(person, "export", "running");
      await sendExportInChat({
        person,
        requestId: id,
        key: `rights:${id}:answer`,
      });
      await settleRightsAnswer(db, id);
      return;
    }
    const { requestId, text } = await makeExportLink(person);
    await tellAnswer({ person, id: requestId, kind, text });
    return;
  }
  // Either way they asked what we know, and it goes on the record as that.
  const id = await openRequest(
    person,
    kind === "did" ? "did" : "know",
    "running"
  );
  await tellAnswer({ person, id, kind, text: await answerText(kind, person) });
}

/** One held answer, again. Whatever is still owed then is worked out from the record then. */
async function tryAgain(
  row: Awaited<ReturnType<typeof claimRightsAnswersDue>>[number]
) {
  const channel = channelIdSchema.safeParse(row.channel);
  const { id, askedAs, userId, workspaceId, subjectHash: subject } = row;
  if (
    !channel.success ||
    !row.providerConversationId ||
    !userId ||
    !workspaceId ||
    !subject
  ) {
    await settleRightsAnswer(db, id);
    return;
  }
  const person: RightsPerson = {
    userId,
    workspaceId,
    subject,
    channel: channel.data,
    market: row.market,
    conversation: {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
  };
  if (askedAs === "erase") {
    const door = await openDoor(productionComposition, channel.data);
    if (door) await putTheQuestion(door, person, id);
    return;
  }
  if (askedAs === "export") {
    if (exportGoesAsFile()) {
      await sendExportInChat({
        person,
        requestId: id,
        key: `rights:${id}:answer`,
      });
      await settleRightsAnswer(db, id);
      return;
    }
    const { text } = await makeExportLink(person, id);
    await tellAnswer({ person, id, kind: "export", text });
    return;
  }
  if (askedAs === "know" || askedAs === "remember" || askedAs === "did") {
    await tellAnswer({
      person,
      id,
      kind: askedAs,
      text: await answerText(askedAs, person),
    });
    return;
  }
  await settleRightsAnswer(db, id);
}

/**
 * What a provider told us to hold, once it has had its wait. Section 6 says a failure is never
 * silent, and someone asking for their data during a flood wait heard nothing and it was gone.
 */
export async function retryRightsAnswers(now: number) {
  const due = await claimRightsAnswersDue(db, {
    now: new Date(now),
    leaseMs: answerLeaseMs,
    limit: answersPerSweep,
  });
  /* oxlint-disable eslint/no-await-in-loop -- One at a time: each is a message to a person. */
  for (const row of due) {
    await tryAgain(row).catch((cause: unknown) => {
      logFailure("rights retry", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return due.length;
}

/**
 * The question says that anything else they say keeps it, and so it has to. A question left
 * open for the hour meant "keep it all" followed by "delete" to something else entirely erased
 * everything they had just said to keep. Nothing here runs for someone nothing is waiting on.
 */
async function keepWhatWasAsked(event: InboundMessage | ChoiceEvent) {
  const channel = event.conversation.channel;
  const waiting = await listAskedErasures(
    db,
    subjectHash(channel, event.senderId)
  );
  if (waiting.length === 0) return undefined;
  const person = await whoIsAsking(event);
  if (!person || person === "not_theirs") return undefined;
  await Promise.all(
    waiting.map((id) => closeRequest(person, id, "erase", "cancelled"))
  );
  return person;
}

/**
 * Whether a line of ours reached this chat after the open erase question went out. Their
 * DELETE answers the question only while it is the last thing we said there, as a typed yes to
 * an approval does (`answerApprovalInWords`): a "delete it" written under a reminder or a draft
 * of ours answers that, so it keeps everything, as anything else said over the question does, and
 * goes on as a message (LPZ1). The door's own lines leave no row, so one read finds what came
 * after.
 */
async function weSaidMoreSinceTheErase(event: InboundMessage | ChoiceEvent) {
  const channel = event.conversation.channel;
  const asked = await findAskedErasure(db, {
    subjectHash: subjectHash(channel, event.senderId),
    since: new Date(Date.now() - eraseAskWindowMs),
  });
  if (!asked) return false;
  const newest = await findNewestOutbound(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
  });
  return newest !== undefined && newest.createdAt >= asked.openedAt;
}

async function whoIsAsking(event: InboundMessage | ChoiceEvent) {
  const { conversation, senderId, transport } = event;
  const channel = conversation.channel;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport,
      verifiedPhone:
        event.type === "choice.in" ? undefined : event.verifiedPhone,
    })
  ) {
    return undefined;
  }
  const identity = await findChannelIdentity(db, channel, senderId);
  if (!identity) return undefined;
  const owner = await conversationOwner(
    db,
    channel,
    conversation.conversationId
  );
  // A thread that belongs to someone else is not where anyone uses their rights over theirs.
  if (owner !== undefined && owner !== identity.userId) return "not_theirs";
  await ensureConversation(db, {
    channel,
    providerConversationId: conversation.conversationId,
    deliveryHint: conversation.deliveryHint,
    userId: identity.userId,
    market: identity.market,
  });
  return personFromIdentity({
    userId: identity.userId,
    channel,
    senderId,
    market: identity.market,
    conversation,
  });
}

/**
 * "Send my receipt", from someone whose deletion has one. Their account is gone, so this goes by
 * who the channel proves is writing, and answers with all of it: what went, what stays and why,
 * who outside has a copy, and how to check the signature. Anyone with none goes on as usual.
 */
async function receiptAsked(
  event: InboundMessage | ChoiceEvent,
  byId?: string
): Promise<DoorGate | undefined> {
  const { conversation, senderId, transport } = event;
  const channel = conversation.channel;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport,
      verifiedPhone:
        event.type === "choice.in" ? undefined : event.verifiedPhone,
    })
  ) {
    return undefined;
  }
  const subject = subjectHash(channel, senderId);
  // By the id its line named, from any chat (C3A4); else the latest of the one asking, which their
  // request links them to for 30 days after it closed.
  const receiptId = byId ?? (await latestReceiptOf(db, subject));
  const saved = receiptId && (await readErasureReceipt(db, receiptId));
  if (!saved) {
    if (byId === undefined) return undefined;
    // An id nobody's kept receipt has: said plainly, to someone a market can answer for.
    const identity = await findChannelIdentity(db, channel, senderId);
    if (!identity) return undefined;
    if (!(await claimDoorEvent(db, channel, event.eventId))) return handled;
    return {
      outcome: "handled",
      answer: async () => {
        await tellPerson(
          { channel, market: identity.market, subject, conversation },
          `rights:${event.eventId}:receipt`,
          copyLine(copy().receiptNotFound)
        );
      },
    };
  }
  if (!(await claimDoorEvent(db, channel, event.eventId))) return handled;
  const lines = receiptLines({
    copy: copy(),
    receipt: saved.body,
    channelName: channelNameOf(channel),
    url: receiptUrl(saved.body.id),
    keyId: saved.keyId,
  });
  return {
    outcome: "handled",
    answer: async () => {
      await tellPerson(
        { channel, market: saved.body.market, subject, conversation },
        `rights:${event.eventId}:receipt`,
        copyLine(lines.join("\n"))
      );
    },
  };
}

/**
 * "stop", from the chat a place was held from (C3A1, the founders' answer F13): the place goes at
 * once and they are told so, which is what the line that held it promised ("Say stop any time and
 * I'll forget your number"). Someone turned away has no account, and a stop from them is otherwise
 * swallowed at the door, so this is read first, by the chat (a Telegram stop carries no number) or
 * by the number where the chat's sender is one. Anyone with an account, or no row, goes on as usual.
 */
async function heldPlaceForgotten(
  event: InboundMessage
): Promise<DoorGate | undefined> {
  const { conversation, senderId, transport } = event;
  const channel = conversation.channel;
  if (channel !== "telegram" && channel !== "imessage") return undefined;
  const { plane } = await productionComposition.source.effective();
  if (
    !senderIsProven(plane, {
      channel,
      transport,
      verifiedPhone: event.verifiedPhone,
    })
  ) {
    return undefined;
  }
  if (await findChannelIdentity(db, channel, senderId)) return undefined;
  const subject = subjectHash(channel, senderId);
  // The page's forms of the number, as its leave route takes them: the canonical one and as given.
  const phone =
    event.verifiedPhone ??
    (channel === "imessage" && /^\+[1-9]\d{6,14}$/u.test(senderId)
      ? senderId
      : undefined);
  const canonical = phone === undefined ? undefined : e164Of(phone);
  const left = await leaveWaitlistByChat(db, {
    chatHash: subject,
    numberHashes: [
      ...(canonical === undefined ? [] : [subjectHash("waitlist", canonical)]),
      ...(phone === undefined ? [] : [subjectHash("waitlist", phone)]),
    ],
    channel,
    now: Date.now(),
    keyring: () => ledgerKeyring(),
    // Claimed with the delete (R14, C3V23): a failure anywhere in the stop throws, keeps the place and
    // leaves the message for the provider's retry, which the channel asks for and says it broke.
    event: { channel, eventId: event.eventId },
  });
  const [market] = left.markets;
  if (market === undefined) return undefined;
  if (!left.first) return handled;
  return {
    outcome: "handled",
    answer: async () => {
      await tellPerson(
        { channel, market, subject, conversation },
        `waitlist-left:${subject}`,
        copyLine(plane.copy.onboarding.placeForgotten)
      );
    },
  };
}

/**
 * Keeping less, on their word: incognito on or off, and their voice notes' sound (RR13, RR14).
 * The chat's door and the Mini App's privacy screen (F41) both run this, so a tap and the words do
 * the same thing; each is told in their chat, in the same fixed words.
 */
export function answerKeepingLess(input: {
  readonly kind: PrivacyRequestKind;
  readonly person: RightsPerson;
  readonly key: string;
  /** Ends this chat's session, by our own id for the chat, as the caller can. */
  readonly endSession: (conversationId: string) => Promise<void>;
}) {
  const { kind, person, key } = input;
  switch (kind) {
    case "incognito_on":
      return startIncognito(person, key).then(() => undefined);
    case "incognito_off":
      return endIncognito({
        person,
        key,
        endSession: input.endSession,
      }).then(() => undefined);
    default:
      return answerVoiceAsk({ person, key, ask: kind });
  }
}

/**
 * A window of theirs that ended by itself is said once, before this message is answered as usual,
 * so nobody goes on believing it is still on. One read by their keyed hash, made beside the door's
 * own; nothing else runs unless there is one.
 */
async function sayWhatEndedOnItsOwn(
  event: InboundMessage | ChoiceEvent,
  read: Promise<readonly unknown[]>
) {
  const lapsed = await read;
  if (lapsed.length === 0) return;
  const person = await whoIsAsking(event);
  if (!person || person === "not_theirs") return;
  await sayLapsedIncognito(person, `rights:${event.eventId}`).catch(
    (cause: unknown) => {
      logFailure("incognito lapsed", cause);
    }
  );
}

/**
 * Whether this was a rights request, and if so what answers it. Reading it costs a regular
 * expression. An ordinary message also costs one small read, because anything said over an open
 * "delete everything" question keeps what it asked about: see `keepWhatWasAsked`.
 */
export async function passRightsRequest(input: {
  readonly door: ChannelDoor;
  readonly event: InboundMessage | ChoiceEvent;
  readonly sender: (conversationId: string) => TurnSender;
}): Promise<DoorGate> {
  const { door, event, sender } = input;
  const tap = event.type === "choice.in" ? event.optionId : undefined;
  const isTap = tap === eraseYesOption || tap === eraseNoOption;
  const typed =
    event.type === "message.in" &&
    event.forwarded !== true &&
    event.attachments.length === 0
      ? event.text
      : undefined;
  // A held place's stop comes before everything else: it is the one thing they asked there.
  if (
    typed !== undefined &&
    event.type === "message.in" &&
    isStopRequest(typed)
  ) {
    const forgotten = await heldPlaceForgotten(event);
    if (forgotten) return forgotten;
  }
  const kind = typed === undefined ? undefined : rightsRequestIn(typed);
  const privacy = typed === undefined ? undefined : privacyRequestIn(typed);
  const pause = typed === undefined ? undefined : pauseRequestIn(typed);
  const typedYes =
    typed !== undefined &&
    confirmsErasure(typed) &&
    !(await weSaidMoreSinceTheErase(event));
  const withdrawal =
    typed === undefined ? undefined : consentWithdrawalIn(typed);
  // Stopping being messaged first is someone else's, in `passProactiveWords`.
  const healthWithdrawal = withdrawal === "health_facts";
  const channel = event.conversation.channel;
  // Started beside the erase question's own read, so an ordinary message waits on no extra query.
  const lapsedWindows = lapsedUntold(
    db,
    subjectHash(channel, event.senderId)
  ).catch(() => []);
  // Anything that does not answer it, including a request of another kind or a file.
  const answersTheQuestion = isTap || typedYes || kind === "erase";
  if (!answersTheQuestion) {
    const kept = await keepWhatWasAsked(event);
    if (kept) {
      const said = typed !== undefined && keepsEverything(typed);
      // A model has never heard this question, so one who said only "no" is answered here.
      if (said) {
        return (await claimDoorEvent(db, channel, event.eventId))
          ? {
              outcome: "handled",
              answer: async () => {
                await tellPerson(
                  kept,
                  `rights:${event.eventId}:kept`,
                  copyLine(copy().eraseKept)
                );
              },
            }
          : handled;
      }
      void tellPerson(
        kept,
        `rights:${event.eventId}:kept`,
        copyLine(copy().eraseKept)
      ).catch((cause: unknown) => {
        logFailure("rights kept", cause);
      });
    }
  }
  if (typed !== undefined && asksForReceipt(typed)) {
    const receipt = await receiptAsked(event);
    if (receipt) return receipt;
  }
  const receiptId = typed === undefined ? undefined : receiptIdAskedFor(typed);
  if (receiptId !== undefined) {
    const receipt = await receiptAsked(event, receiptId);
    if (receipt) return receipt;
  }
  if (privacy !== undefined && !kind) {
    const person = await whoIsAsking(event);
    if (!person) return passing;
    if (person === "not_theirs") return handled;
    if (!(await claimDoorEvent(db, channel, event.eventId))) return handled;
    return {
      outcome: "handled",
      answer: () =>
        answerKeepingLess({
          kind: privacy,
          person,
          key: `rights:${event.eventId}`,
          endSession: (conversationId) => sender(conversationId).restart(),
        }),
    };
  }
  // "pause my account" and "resume my account" (F51), from their own chat, with no model.
  if (pause !== undefined && !kind) {
    const person = await whoIsAsking(event);
    if (!person) return passing;
    if (person === "not_theirs") return handled;
    if (!(await claimDoorEvent(db, channel, event.eventId))) return handled;
    const identity = await findChannelIdentity(db, channel, event.senderId);
    return {
      outcome: "handled",
      answer: () =>
        answerPause({
          person,
          kind: pause,
          key: `rights:${event.eventId}`,
          phoneE164: identity?.phoneE164,
        }),
    };
  }
  // While their account is paused, nothing else they send runs anything, on any channel (F51):
  // one fixed line, and only the rights above still answer.
  if (
    !kind &&
    !isTap &&
    !typedYes &&
    !healthWithdrawal &&
    (await pausedSender(channel, event.senderId))
  ) {
    const person = await whoIsAsking(event);
    if (!person || person === "not_theirs") return handled;
    if (!(await claimDoorEvent(db, channel, event.eventId))) return handled;
    return {
      outcome: "handled",
      answer: async () => {
        await tellPerson(
          person,
          `rights:${event.eventId}:paused`,
          pauseHeldLine()
        );
      },
    };
  }
  if (!isTap && !kind && !typedYes && !healthWithdrawal) {
    await sayWhatEndedOnItsOwn(event, lapsedWindows);
    return passing;
  }

  // A typed DELETE means nothing with no question open, and goes on as any other message.
  if (typedYes && !isTap && !kind) {
    const open = await findAskedErasure(db, {
      subjectHash: subjectHash(channel, event.senderId),
      since: new Date(Date.now() - eraseAskWindowMs),
    });
    if (!open) return passing;
  }
  const person = await whoIsAsking(event);
  if (!person) return passing;
  if (person === "not_theirs") return handled;
  if (!(await claimDoorEvent(db, channel, event.eventId))) return handled;
  const key = `rights:${event.eventId}`;
  if (healthWithdrawal) {
    return {
      outcome: "handled",
      answer: async () => {
        const text = await withdrawHealthConsent(person, "natural_language");
        await tellPerson(person, `${key}:health`, text);
      },
    };
  }
  if (tap === eraseNoOption) {
    return {
      outcome: "handled",
      answer: async () => {
        // Every one of them: asking twice and then saying no leaves nothing to say yes to.
        const asked = await listAskedErasures(db, person.subject);
        await Promise.all(
          asked.map((id) => closeRequest(person, id, "erase", "cancelled"))
        );
        await tellPerson(person, `${key}:kept`, copyLine(copy().eraseKept));
      },
    };
  }
  if (tap === eraseYesOption) {
    return { outcome: "handled", answer: () => eraseTapped(person, key) };
  }
  if (typedYes && !kind && event.type === "message.in") {
    return {
      outcome: "handled",
      answer: () =>
        eraseOnTheirWord({
          person,
          key,
          sender,
          writtenAt: event.occurredAt,
        }),
    };
  }
  return kind
    ? {
        outcome: "handled",
        answer: () => answer({ kind, door, person }),
      }
    : passing;
}
