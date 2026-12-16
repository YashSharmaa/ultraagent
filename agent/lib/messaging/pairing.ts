/**
 * One person across channels, at the door, in fixed words with no model (wave 8, 8F; decisions ID1
 * to ID6). "link my iMessage" in a chat of theirs makes a code; the code, sent from iMessage, makes
 * a question in the first chat that names the new one; a yes there (a tap, the words, or a thumbs
 * up) links them, and from then on both chats read one memory, one board and one set of errands. A
 * yes with no code, or a code with no yes, links nothing. "move #2 to iMessage" hands one errand to
 * another of their chats. None of it runs in a group, and none of it is a turn, but for a yes to the
 * one offer of iMessage on Telegram, whose code is that turn's answer (IMO5).
 */
import type { ChannelDoor } from "@compose/door";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId } from "@core/control-plane/types";
import { channelName, fillChannelsCopy } from "@core/identity/copy";
import type { ChannelsCopy } from "@core/identity/copy";
import {
  decideLink,
  handOverIn,
  joinerShown,
  linkAskIn,
  pairCodeIn,
  pairingAnswerIn,
  pairingKey,
  pairingOfQuestionKey,
  pairingQuestionKey,
  pairStartPayload,
  readPairingKey,
  shownPairCode,
} from "@core/identity/pairing";
import type {
  LinkableChannel,
  LinkAsk,
  LinkRefusal,
} from "@core/identity/pairing";
import type {
  ButtonRows,
  ChannelEvent,
  ConversationRef,
  InboundMessage,
} from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  claimLinkOffer,
  directChatsOf,
  handOverErrand,
  holdsAnythingOwn,
  identitiesOfAccount,
  identityOn,
  linkPairing,
  missedTooOften,
  notePairingQuestion,
  noteMissedCode,
  presentedPairingAt,
  presentPairing,
  readPairing,
  retireSessionOf,
  settlePairing,
  startPairing,
  waitingPairingFor,
} from "@db/services/channel-links";
import {
  findChannelIdentity,
  findOutboundByProviderId,
  lastOutboundKey,
} from "@db/services/messaging";
import { claimDoorEvent } from "@db/services/onboarding";
import { readConversationForProactive } from "@db/services/proactive";
import { refreshAutomationCardSoon } from "../automations/card";
import { reaskMovedChainQuestions } from "../errands/moved-questions";
import { provenOwnerOf } from "./board";
import { sendOwed } from "./delivery";
import { subjectHash } from "./subject";
import { consentCarriedByLink } from "./text-first";
import { auditLater, logFailure } from "./trace";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;
type ReactionEvent = Extract<ChannelEvent, { readonly type: "reaction.in" }>;
type Identity = NonNullable<Awaited<ReturnType<typeof findChannelIdentity>>>;

/** What the door knows about a message once it is let in. */
export interface ChannelStep {
  readonly door: ChannelDoor;
  readonly message: InboundMessage;
  readonly identity: Identity;
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
}

async function channelsCopy(): Promise<{
  readonly copy: ChannelsCopy;
  readonly fill: (text: string, values?: Record<string, string>) => string;
}> {
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.channels;
  return {
    copy,
    fill: (text, values = {}) =>
      fillName(plane, fillChannelsCopy(text, values)),
  };
}

/** One of their chats, by its row, as a send needs it. */
async function chatOf(conversationId: string) {
  const row = await readConversationForProactive(db, conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const conversation: ConversationRef = {
    channel: channel.data,
    conversationId: row.providerConversationId,
    deliveryHint: row.deliveryHint ?? undefined,
  };
  return {
    conversationId,
    conversation,
    market: row.market,
    subjectHash: subjectHash(channel.data, row.externalId),
    userId: row.userId,
  };
}

type Chat = NonNullable<Awaited<ReturnType<typeof chatOf>>>;

/** The turn a line answers, where it is one: a yes to the one offer of another chat (IMO5). */
interface AnsweredTurn {
  readonly turnKey: string;
  readonly inboundId: bigint;
}

async function say(
  chat: Chat,
  key: string,
  text: string,
  extra: {
    readonly buttons?: ButtonRows | undefined;
    readonly options?:
      | readonly { readonly id: string; readonly label: string }[]
      | undefined;
    readonly turn?: AnsweredTurn | undefined;
  } = {}
) {
  return sendOwed({
    conversationId: chat.conversationId,
    conversation: chat.conversation,
    market: chat.market,
    subjectHash: chat.subjectHash,
    turnKey: extra.turn?.turnKey,
    inboundId: extra.turn?.inboundId,
    key,
    body: text,
    bubbles: [text],
    buttons: extra.buttons,
    options: extra.options,
  });
}

/** The chat this message came in on, as `say` needs it. */
function hereOf(step: ChannelStep): Chat {
  return {
    conversationId: step.conversationId,
    conversation: step.message.conversation,
    market: step.market,
    subjectHash: step.subject,
    userId: step.identity.userId,
  };
}

/** Claimed for this event first, so a provider's retry never runs it twice. */
async function claimed(
  step: ChannelStep,
  work: () => Promise<void>
): Promise<() => Promise<void>> {
  const channel = step.message.conversation.channel;
  if (!(await claimDoorEvent(db, channel, step.message.eventId))) {
    return () => Promise.resolve();
  }
  return async () => {
    try {
      await work();
    } catch (cause) {
      logFailure("channel words", cause);
    }
  };
}

/**
 * The door's step for these words, after the person is let in and before anything is stored. A
 * code, a typed answer to a question this chat is waiting on, "link my …", "move my …" or
 * "move #n to …". Anything else is not ours, and goes on as a message.
 */
export async function passChannelWords(
  step: ChannelStep
): Promise<(() => Promise<void>) | undefined> {
  const { message } = step;
  if (
    message.forwarded === true ||
    message.attachments.length > 0 ||
    message.shared !== undefined
  ) {
    return undefined;
  }
  const text = message.text.trim();
  if (text === "" || text.length > 80) return undefined;
  const answer = pairingAnswerIn(text);
  if (answer !== undefined) {
    const open = await openQuestionHere(step.conversationId);
    if (open) {
      return claimed(step, () => answerPairing(open, answer));
    }
  }
  const ask = linkAskIn(text);
  if (ask) return claimed(step, () => startPairingFor(step, ask));
  const handOver = handOverIn(text);
  if (handOver) return claimed(step, () => handOverFrom(step, handOver));
  return undefined;
}

/**
 * A pairing code, read before anything else the door does with a message, because the chat that
 * sends it may be new here and has said yes to nothing yet: a code asks nothing of a model, and
 * what it starts is the yes in their other chat (ID2).
 */
export async function passPairingCode(
  step: ChannelStep
): Promise<(() => Promise<void>) | undefined> {
  const { message } = step;
  if (message.forwarded === true || message.attachments.length > 0) {
    return undefined;
  }
  const code = pairCodeIn(message.text);
  return code === undefined
    ? undefined
    : claimed(step, () => presentCode(step, code));
}

/** A pairing question here, still open, and still the newest thing said here. */
async function openQuestionHere(conversationId: string) {
  const now = Date.now();
  const pairing = await presentedPairingAt(db, {
    homeConversationId: conversationId,
    now,
  });
  if (!pairing?.questionKey) return undefined;
  const newest = await lastOutboundKey(db, conversationId);
  return newest === pairing.questionKey ? pairing.id : undefined;
}

// Making a code ----------------------------------------------------------------------------------

/**
 * Where a code is made and what its lines go with: the chat and its identity, the key a refusal
 * goes with, the key the code's line goes with, and the turn they answer, where there is one.
 */
interface CodeHome {
  readonly here: Chat;
  readonly homeChannel: ChannelId;
  readonly homeExternalId: string;
  readonly refusalKey: string;
  readonly startKey: (pairingId: string) => string;
  readonly turn?: AnsweredTurn | undefined;
}

/**
 * The code for their chat on another channel, made in this one, and the one line that says where
 * to send it; or the line that says why not. Nothing reaches the other channel: they send the code
 * from there themselves, and their yes here links the two (ID1 to ID3).
 */
async function startCodeAt(home: CodeHome, ask: LinkAsk) {
  const { copy, fill } = await channelsCopy();
  const { here, turn } = home;
  const forChannel: ChannelId = ask.channel;
  const named = channelName(copy, forChannel);
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, here.market);
  const door =
    market?.channels[forChannel]?.enabled === true
      ? await openDoor(productionComposition, forChannel)
      : undefined;
  if (!door) {
    await say(
      here,
      home.refusalKey,
      fill(copy.pairChannelOff, { channel: named }),
      { turn }
    );
    return;
  }
  const existing = await identityOn(db, {
    userId: here.userId,
    channel: forChannel,
  });
  if (ask.kind === "link" && existing) {
    await say(
      here,
      home.refusalKey,
      fill(copy.pairAlreadyLinked, { channel: named }),
      { turn }
    );
    return;
  }
  const { id, code } = await startPairing(db, {
    homeUserId: here.userId,
    homeChannel: home.homeChannel,
    homeExternalId: home.homeExternalId,
    homeConversationId: here.conversationId,
    market: here.market,
    forChannel,
    now: Date.now(),
  });
  // Shown the way to iMessage on Telegram, by asking or by a yes, they are not offered it again.
  if (forChannel === "imessage" && home.homeChannel === "telegram") {
    await claimLinkOffer(db, {
      channel: home.homeChannel,
      externalId: home.homeExternalId,
    }).catch((cause: unknown) => {
      logFailure("link offer told", cause);
    });
  }
  const reach = await door
    .reachLink?.({ market: "door", signal: AbortSignal.timeout(5000) })
    .catch(() => undefined);
  const shown = shownPairCode(code);
  const number = reach?.startsWith("sms:") ? reach.slice(4) : undefined;
  const text =
    forChannel === "imessage" && number !== undefined
      ? fill(copy.pairStartImessage, { number, code: shown })
      : forChannel === "telegram" && reach !== undefined
        ? fill(copy.pairStartTelegram, {
            link: `${reach}?start=${pairStartPayload(code)}`,
            code: shown,
          })
        : fill(copy.pairStartAny, { channel: named, code: shown });
  await say(here, home.startKey(id), text, {
    buttons: [[{ kind: "copy", label: copy.pairCopyButton, value: shown }]],
    turn,
  });
}

async function startPairingFor(step: ChannelStep, ask: LinkAsk) {
  await startCodeAt(
    {
      here: hereOf(step),
      homeChannel: step.message.conversation.channel,
      homeExternalId: step.message.senderId,
      refusalKey: `pair-start:${step.message.eventId}`,
      startKey: (pairingId) => `pairing:${pairingId}:start`,
    },
    ask
  );
}

/**
 * A yes to the one offer of another chat (IMO5): the same code and line a "link my iMessage" gets,
 * or the line that says why not, as this turn's answer, in fixed words. False where the chat or
 * its identity cannot be read, so nothing was said and the turn goes on.
 */
export async function startCodeForOffer(input: {
  readonly conversationId: string;
  readonly channel: LinkableChannel;
  readonly turnKey: string;
  readonly inboundId: bigint;
}) {
  const here = await chatOf(input.conversationId);
  if (!here) return false;
  const identity = await identityOn(db, {
    userId: here.userId,
    channel: here.conversation.channel,
  });
  if (!identity) return false;
  const key = `${input.turnKey}:reply:link-${input.channel}`;
  await startCodeAt(
    {
      here,
      homeChannel: here.conversation.channel,
      homeExternalId: identity.externalId,
      refusalKey: key,
      startKey: () => key,
      turn: { turnKey: input.turnKey, inboundId: input.inboundId },
    },
    { kind: "link", channel: input.channel }
  );
  return true;
}

// A code comes back ------------------------------------------------------------------------------

const refusalLine: Readonly<Record<LinkRefusal, keyof ChannelsCopy>> = {
  same_identity: "pairSameChat",
  already_one: "pairAlreadyOne",
  other_market: "pairOtherMarket",
  wrong_channel: "pairSameChat",
  holds_own: "pairHoldsOwn",
};

async function presentCode(step: ChannelStep, code: string) {
  const { copy, fill } = await channelsCopy();
  const here = hereOf(step);
  const channel = step.message.conversation.channel;
  const key = `pair-code:${step.message.eventId}`;
  const now = Date.now();
  if (await missedTooOften(db, { channel, subjectHash: step.subject, now })) {
    await say(here, key, copy.pairTooManyTries);
    return;
  }
  const pairing = await waitingPairingFor(db, {
    forChannel: channel,
    code,
    now,
  });
  if (!pairing) {
    await noteMissedCode(db, { channel, subjectHash: step.subject, now });
    await say(
      here,
      key,
      fill(copy.pairWrongCode, { channel: channelName(copy, channel) })
    );
    return;
  }
  const home = await findChannelIdentity(
    db,
    pairing.homeChannel,
    pairing.homeExternalId
  );
  const homeChat = await chatOf(pairing.homeConversationId);
  if (!home || !homeChat || home.userId !== pairing.homeUserId) {
    await settlePairing(db, { id: pairing.id, state: "expired", now });
    await say(
      here,
      key,
      fill(copy.pairRanOut, { channel: channelName(copy, channel) })
    );
    return;
  }
  const homeIdentities = await identitiesOfAccount(db, home.userId);
  const decision = decideLink({
    home,
    joiner: step.identity,
    forChannel: pairing.forChannel,
    homeIdentities,
    joinerHoldsOwn: await holdsAnythingOwn(db, step.identity.userId),
  });
  if (decision.outcome === "refuse") {
    // A chat that holds things of its own can be emptied and send the code again; the rest end here.
    if (decision.reason !== "holds_own") {
      await settlePairing(db, { id: pairing.id, state: "declined", now });
    }
    await say(
      here,
      key,
      fill(copy[refusalLine[decision.reason]], {
        channel: channelName(copy, pairing.forChannel),
      })
    );
    return;
  }
  const presented = await presentPairing(db, {
    id: pairing.id,
    joinerExternalId: step.message.senderId,
    joinerUserId: step.identity.userId,
    joinerConversationId: step.conversationId,
    replacesExternalId:
      decision.outcome === "move" ? decision.replaces.externalId : undefined,
    now,
  });
  if (!presented) return;
  const homeName = channelName(copy, pairing.homeChannel);
  await say(here, key, fill(copy.pairWaitingHome, { home: homeName }));
  const who = joinerShown(channel, step.message.senderId);
  const question = fill(
    decision.outcome === "move" ? copy.pairQuestionMove : copy.pairQuestion,
    { channel: channelName(copy, channel), who }
  );
  const questionKey = pairingQuestionKey(pairing.id);
  await notePairingQuestion(db, { id: pairing.id, questionKey });
  await say(homeChat, questionKey, question, {
    options: [
      {
        id: pairingKey(pairing.id, "y"),
        label:
          decision.outcome === "move"
            ? copy.pairMoveButton
            : copy.pairYesButton,
      },
      { id: pairingKey(pairing.id, "n"), label: copy.pairNoButton },
    ],
  });
}

// The yes at home --------------------------------------------------------------------------------

/**
 * Their answer to the question in the home chat, whichever way it came. Only an open pairing moves,
 * so a second tap, a late tap or a tap on an old question changes nothing.
 */
async function answerPairing(pairingId: string, answer: "yes" | "no") {
  const { copy, fill } = await channelsCopy();
  const now = Date.now();
  const pairing = await readPairing(db, pairingId);
  if (!pairing) return;
  const homeChat = await chatOf(pairing.homeConversationId);
  const joinerChat = pairing.joinerConversationId
    ? await chatOf(pairing.joinerConversationId)
    : undefined;
  if (!homeChat) return;
  const named = channelName(copy, pairing.forChannel);
  const homeName = channelName(copy, pairing.homeChannel);
  const key = `pairing:${pairing.id}:${answer}`;
  if (pairing.state !== "presented" || pairing.expiresAt.getTime() <= now) {
    if (pairing.state === "presented" || pairing.state === "waiting") {
      await settlePairing(db, { id: pairing.id, state: "expired", now });
    }
    if (pairing.state !== "linked" && pairing.state !== "declined") {
      await say(homeChat, key, fill(copy.pairRanOut, { channel: named }));
    }
    return;
  }
  if (answer === "no") {
    if (
      !(await settlePairing(db, { id: pairing.id, state: "declined", now }))
    ) {
      return;
    }
    await say(homeChat, key, copy.pairDeclinedHome);
    if (joinerChat) {
      await say(joinerChat, `${key}:joiner`, copy.pairDeclinedJoiner);
    }
    return;
  }
  const joinerSubject =
    pairing.joinerExternalId === null
      ? undefined
      : subjectHash(pairing.forChannel, pairing.joinerExternalId);
  if (joinerSubject === undefined) return;
  const result = await linkPairing(db, {
    id: pairing.id,
    joinerSubjectHash: joinerSubject,
    now,
  });
  if (result.outcome === "refused") {
    const line =
      result.reason === "not_open" || result.reason === "moved_since"
        ? copy.pairRanOut
        : copy[refusalLine[result.reason]];
    await say(homeChat, key, fill(line, { channel: named }));
    return;
  }
  // The chat that joined starts a new session, under the account it now belongs to.
  if (pairing.joinerConversationId) {
    await retireSessionOf(db, {
      conversationId: pairing.joinerConversationId,
      reason: "linked",
    }).catch((cause: unknown) => {
      logFailure("linked session", cause);
    });
  }
  // The yes at home named this chat and what it shares, so it stands for this chat's consent (ID11).
  await consentCarriedByLink({
    channel: pairing.forChannel,
    subject: joinerSubject,
    market: pairing.market,
    question: pairing.questionKey ?? pairing.id,
  }).catch((cause: unknown) => {
    logFailure("linked consent", cause);
  });
  auditLater({
    type: "identity.linked",
    actor: { kind: "user" },
    subject: joinerSubject,
    market: pairing.market,
    channel: pairing.forChannel,
    reasonCode: result.outcome === "moved" ? "pairing_move" : "pairing",
  });
  if (result.outcome === "moved" && pairing.replacesExternalId) {
    auditLater({
      type: "identity.unlinked",
      actor: { kind: "user" },
      subject: subjectHash(pairing.forChannel, pairing.replacesExternalId),
      market: pairing.market,
      channel: pairing.forChannel,
      reasonCode: "moved",
    });
  }
  await say(
    homeChat,
    key,
    fill(result.outcome === "moved" ? copy.movedHome : copy.linkedHome, {
      channel: named,
    })
  );
  if (joinerChat) {
    await say(
      { ...joinerChat, userId: pairing.homeUserId },
      `${key}:joiner`,
      fill(copy.linkedJoiner, { home: homeName })
    );
  }
}

/** [Link them] or [No], tapped under the question. Only the home chat's own tap counts. */
export async function passPairingTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const key = readPairingKey(input.event.optionId);
  if (!key) return "not_ours";
  const proven = await provenOwnerOf(input.door, input.event);
  if (!proven) return "handled";
  const pairing = await readPairing(db, key.id);
  if (!pairing || pairing.homeConversationId !== proven.conversationId) {
    return "handled";
  }
  if (
    !(await claimDoorEvent(
      db,
      input.event.conversation.channel,
      input.event.eventId
    ))
  ) {
    return "handled";
  }
  await answerPairing(pairing.id, key.answer).catch((cause: unknown) => {
    logFailure("pairing tap", cause);
  });
  return "handled";
}

const yesReactions = new Set(["👍", "❤️", "❤", "👌", "✅"]);
const noReactions = new Set(["👎"]);

/** A thumbs up on the question is its yes, and a thumbs down its no (rule 3). */
export async function passPairingReaction(input: {
  readonly door: ChannelDoor;
  readonly event: ReactionEvent;
}): Promise<"handled" | "not_ours"> {
  const { event } = input;
  if (event.op !== "add") return "not_ours";
  const answer = yesReactions.has(event.emoji)
    ? "yes"
    : noReactions.has(event.emoji)
      ? "no"
      : undefined;
  if (!answer) return "not_ours";
  const target = await findOutboundByProviderId(db, {
    channel: event.conversation.channel,
    providerConversationId: event.conversation.conversationId,
    providerMessageId: event.message.messageId,
  });
  const pairingId = pairingOfQuestionKey(target?.idempotencyKey);
  if (!target || !pairingId) return "not_ours";
  const proven = await provenOwnerOf(input.door, event);
  if (!proven || proven.conversationId !== target.conversationId) {
    return "handled";
  }
  if (!(await claimDoorEvent(db, event.conversation.channel, event.eventId))) {
    return "handled";
  }
  await answerPairing(pairingId, answer).catch((cause: unknown) => {
    logFailure("pairing reaction", cause);
  });
  return "handled";
}

// Handing an errand over -------------------------------------------------------------------------

async function handOverFrom(
  step: ChannelStep,
  ask: { readonly handle: number; readonly channel: ChannelId }
) {
  const { copy, fill } = await channelsCopy();
  const here = hereOf(step);
  const key = `hand-over:${step.message.eventId}`;
  const handle = `#${String(ask.handle)}`;
  const named = channelName(copy, ask.channel);
  const chats = await directChatsOf(db, step.identity.userId);
  const target = chats.find((chat) => chat.channel === ask.channel);
  const identity = await identityOn(db, {
    userId: step.identity.userId,
    channel: ask.channel,
  });
  if (!target || !identity) {
    await say(here, key, fill(copy.handOverNotLinked, { channel: named }));
    return;
  }
  const result = await handOverErrand(db, {
    userId: step.identity.userId,
    handle: ask.handle,
    toConversationId: target.id,
    toChannel: ask.channel,
    toSubjectHash: subjectHash(ask.channel, identity.externalId),
  });
  if (result.outcome === "none") {
    await say(here, key, fill(copy.handOverNone, { handle }));
    return;
  }
  if (result.outcome === "already_there") {
    await say(here, key, fill(copy.handOverAlreadyThere, { handle }));
    return;
  }
  await say(here, key, fill(copy.handOverDone, { handle, channel: named }));
  const there = await chatOf(target.id);
  if (there) {
    await say(
      there,
      `${key}:there`,
      fill(copy.handOverArrived, {
        handle,
        label: result.errand.label,
        from: channelName(copy, step.message.conversation.channel),
      })
    );
  }
  // An automation's card was settled where it was; it is drawn again in the chat it went to.
  if (result.errand.kind === "automation") {
    refreshAutomationCardSoon(result.errand.sourceId, { mayStart: true });
  }
  // A chain's open questions are asked again where it went, still answerable where asked (PO4).
  if (result.errand.kind === "chain") {
    await reaskMovedChainQuestions({
      chainId: result.errand.sourceId,
      conversationId: target.id,
    });
  }
}
