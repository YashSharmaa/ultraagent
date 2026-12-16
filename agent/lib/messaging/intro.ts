/**
 * The short way to get to know someone, on the path a message takes (decision OB3). An answer is
 * read before anything is stored, kept in what is remembered, and gets the next step with no model
 * at all. Anything else goes on as usual, and from then on this is over: it never holds up
 * something they came to do, and it does not come back. See `core/turn/intro.ts`. The welcome that
 * asks its question is `./welcome.ts`.
 */
import { productionComposition } from "@compose/production";
import { ageModeNow } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import { foundersOnly } from "@core/control-plane/everything";
import { isFounderAccount } from "@agent/lib/founders";
import type { ControlPlane } from "@core/control-plane/types";
import type { ChannelDoor } from "@compose/door";
import { channelIdSchema } from "@core/control-plane/types";
import type {
  ChannelEvent,
  ConversationRef,
  InboundMessage,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { fillName } from "@core/turn/entry";
import { cohortOf } from "@core/beta/window";
import {
  asksCheckinsApart,
  helpAfterTaskQuestion,
  introCopySchema,
  isHelpQuestionKey,
  isOpeningQuestionKey,
  introStageOf,
  isBareGreeting,
  openingQuestion,
  readIntroAnswer,
} from "@core/turn/intro";
import type { IntroCopy, IntroQuestion } from "@core/turn/intro";
import type { NewNote } from "@core/memory/edits";
import type { TurnAttributes } from "./attributes";
import { isUsMarket } from "@core/memory/moments";
import { occasionPhrase } from "@core/proactive/moments";
import { db } from "@db";
import { addMemoryNotes } from "@db/services/memory-documents";
import {
  findOutboundByProviderId,
  lastOutboundLine,
  newestMessageIn,
  quietTurnState,
  recentTranscript,
} from "@db/services/messaging";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { languageKeyOf } from "@core/turn/language";
import { standingOffers } from "@db/services/offers";
import { readConversationForProactive } from "@db/services/proactive";
import { jobUnderWay } from "@db/services/tasks";
import { lastMessageAsked } from "@core/turn/triage";
import { claimDoorEvent, releaseDoorEvent } from "@db/services/onboarding";
import { windowOfTester } from "@db/services/beta";
import { erasureUnderway, listConsent } from "@db/services/rights";
import { warmthHeldFor } from "@db/services/warmth-hold";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { publicConnectOrigin } from "@shared/environment/origin";
import { momentJustPassedFor } from "../memory/moments";
import { noteSpeakUpAnswer } from "../proactive/checkins";
import { helpIsOn } from "../proactive/switch";
import { provenOwnerOf } from "./board";
import { helloAskWords } from "./greetings";
import { sendOwed } from "./delivery";
import { oneReplyIn } from "./one-reply";
import { currentTrace, logFailure } from "./trace";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

function introCopyOf(plane: ControlPlane): IntroCopy {
  return introCopySchema.parse(
    Object.fromEntries(
      Object.entries(plane.copy.intro).map(([key, text]) => [
        key,
        fillName(plane, text),
      ])
    )
  );
}

const nothingMore = () => Promise.resolve();

/** Only where it is switched on, and only where there is a memory to put the answers in. */
function introIsOn(plane: ControlPlane, market: string) {
  const config = ownEntry(plane.markets, market);
  return (
    config?.features.introExchange === true &&
    ageModeNow(config, Date.now()) === "full"
  );
}

function ctlFor(market: string, subject: string): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(20_000),
    correlationHash: subject,
    trace: currentTrace(),
  };
}

interface Asking {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subject: string;
}

function ask(asking: Asking, question: IntroQuestion) {
  return sendOwed({
    conversationId: asking.conversationId,
    conversation: asking.conversation,
    market: asking.market,
    subjectHash: asking.subject,
    key: question.key,
    body: question.prompt,
    bubbles: [question.prompt],
    options: question.options,
  });
}

function say(asking: Asking, key: string, text: string) {
  return sendOwed({
    conversationId: asking.conversationId,
    conversation: asking.conversation,
    market: asking.market,
    subjectHash: asking.subject,
    key,
    body: text,
    bubbles: [text],
  });
}

async function keep(userId: string, note: NewNote) {
  const scope = accessScopeForUser(`better-auth:${userId}`);
  await ensureScope(scope);
  await addMemoryNotes(db, { workspaceId: scope.workspaceId, notes: [note] });
}

/**
 * Who their invite was for (P2), for the first question's wording (P5): an investor's or a business
 * tester's, read from the invite that let them in, and everyday for anyone else or where it cannot
 * be read. A label and nothing more.
 */
async function cohortOfSubject(subject: string | undefined) {
  if (subject === undefined) return "everyday";
  const window = await windowOfTester(db, subject).catch(() => undefined);
  const cohort = cohortOf(window?.cohort);
  return cohort === "investor" || cohort === "business" ? cohort : "everyday";
}

/**
 * The one get-to-know question, where it is on here, for the welcome to ask (OB3): with its reason
 * and its taps, in their cohort's terms where their invite had one (ON-2, P5).
 */
export async function introOpening(
  plane: ControlPlane,
  market: string,
  subject?: string
) {
  return introIsOn(plane, market)
    ? openingQuestion(introCopyOf(plane), false, await cohortOfSubject(subject))
    : undefined;
}

/** The same once their year is read, with the thanks for it (OB5). */
export async function introOpeningAfterAge(
  plane: ControlPlane,
  market: string,
  subject?: string
) {
  return introIsOn(plane, market)
    ? openingQuestion(introCopyOf(plane), true, await cohortOfSubject(subject))
    : undefined;
}

/**
 * Whether a link to connect their Google account would open and finish from their phone now, so
 * the first thing to do may offer it (decision OB4): the connector is up in their market and this
 * deployment has the fixed public address its sign-in sends them back to (RH3). A development run
 * has one behind a named tunnel or the droplet edge, and none on a quick tunnel.
 */
async function connectHelps(market: string, subject: string) {
  if (publicConnectOrigin() === undefined) return false;
  // Google's own connector: a CRM's key page or another provider's sign-in connects no calendar.
  return productionComposition
    .stackFor(market)
    .connectable("google", ctlFor(market, subject))
    .catch(() => false);
}

/**
 * An answer to the question we just asked, as the work to run behind the acknowledgement.
 * Undefined, it goes on to a turn like anything else, and that is the end of this.
 */
export async function passIntroStep(input: {
  readonly message: InboundMessage;
  readonly userId: string;
  /** A tap on a button, which has no message of theirs to react to. */
  readonly tapped: boolean;
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
}) {
  const { message, userId, market, subject, conversationId } = input;
  if (message.forwarded === true || message.attachments.length > 0) {
    return undefined;
  }
  const words = message.text.trim();
  if (words === "") return undefined;
  const { plane } = await productionComposition.source.effective();
  if (!introIsOn(plane, market)) return undefined;
  const channel = message.conversation.channel;
  const asking: Asking = {
    conversationId,
    conversation: message.conversation,
    market,
    subject,
  };
  const copy = introCopyOf(plane);
  const stage = introStageOf(await lastOutboundLine(db, conversationId), copy);
  if (stage === undefined) return undefined;
  const reading = readIntroAnswer(stage, words, copy, {
    askHelp: helpIsOn(plane, market),
    canConnect: await connectHelps(market, subject),
  });
  if (reading.kind === "not_an_answer") return undefined;
  if (await erasureUnderway(db, userId)) return undefined;
  if (!(await claimDoorEvent(db, channel, message.eventId))) {
    return nothingMore;
  }
  return async () => {
    try {
      if (reading.kind === "skipped") {
        await say(asking, "intro:skipped", reading.say);
        return;
      }
      if (reading.kind === "help") {
        // Their answer, yes or no, goes on the consent record and nowhere else: speaking up, and
        // check-ins where the words they answered named them (EQ7, EQ88).
        await noteSpeakUpAnswer({
          subject,
          channel,
          market,
          conversationId,
          askedKey: stage,
          reading,
          copy,
          source: input.tapped ? "onboarding_tap" : "natural_language",
        });
        // A key of its own for each answer, as a tap's thanks has: the intro's start line went
        // under "intro:done" in this conversation already, and a line is sent once per key, so
        // the thanks for a typed yes or no was taken as sent and never went (EQ75).
        await say(asking, `intro:done:${message.eventId}`, reading.next.say);
        return;
      }
      await keep(userId, reading.keep);
      if ("key" in reading.next) await ask(asking, reading.next);
      else await say(asking, "intro:done", reading.next.say);
      // They answered what it asked, and a reaction in the tone of their word says that was heard:
      // a heart on family, a thumb on the rest (ON-2, decision KB1).
      if (!input.tapped) {
        void productionComposition
          .stackFor(market)
          .channel.acknowledge(
            message.conversation,
            message.message,
            reading.react,
            ctlFor(market, subject)
          )
          .catch((cause: unknown) => {
            logFailure("intro reaction", cause);
          });
      }
    } catch (cause) {
      await releaseDoorEvent(db, channel, message.eventId).catch(
        () => undefined
      );
      throw cause;
    }
  };
}

/** What we just asked them, when that is one of these, for a model reading what they said next. */
export async function introQuestionOpen(
  conversationId: string,
  market: string
) {
  const { plane } = await productionComposition.source.effective();
  if (!introIsOn(plane, market)) return undefined;
  const last = await lastOutboundLine(db, conversationId);
  return introStageOf(last, introCopyOf(plane)) === undefined
    ? undefined
    : last?.body;
}

/**
 * Where there is no consent step, a first message that only says hello gets the question from
 * whichever model answers it, because a person there has given us nothing else to go on. The
 * words of it, for that model, when that is what this is.
 */
export async function introOnFirstHello(input: {
  readonly market: string;
  readonly firstMessage: boolean;
  readonly words: string;
}) {
  if (!input.firstMessage || !isBareGreeting(input.words)) return undefined;
  const { plane } = await productionComposition.source.effective();
  return (await introOpening(plane, input.market))?.prompt;
}

/**
 * The later hello's question, or wish, about a moment that has just happened, where the EQ read is
 * on: "How did the interview go?" in place of "What's on your plate today?" (XB9's question;
 * section 4.3). In US markets above `internal` it is a wish until counsel answers (gate 7), and
 * while unasked warmth waits (EQ19) it stays the plain question. Only a moment that kept its words
 * is named, and only by its noun from the closed list (EQ6), never by those words.
 */
async function momentHelloFor(input: {
  readonly plane: ControlPlane;
  readonly userId: string;
  readonly market: string;
  readonly zone: string | undefined;
  readonly now: number;
}) {
  const [passed, hold] = await Promise.all([
    momentJustPassedFor({
      userId: input.userId,
      now: input.now,
      zone: input.zone,
    }),
    warmthHeldFor(db, { userId: input.userId, now: input.now }),
  ]);
  // Unasked warmth waits, so nothing from the sets either (EQ19, PSB2).
  if (hold.held) return { held: true } as const;
  if (!passed) return undefined;
  // Copy (`copy.eq`), which validation holds to naming the moment by its noun alone, and the wish
  // to asking nothing (EQ70).
  const { laterHelloMoment, laterHelloMomentWish } = input.plane.copy.eq;
  // Wish-only care holds for a closed-beta tester at `internal`, and not for a founder (CBT2).
  const wishOnly =
    isUsMarket(input.market) &&
    !(
      foundersOnly(ownEntry(input.plane.markets, input.market)?.status, true) &&
      (await isFounderAccount(input.userId))
    );
  const line = wishOnly ? laterHelloMomentWish : laterHelloMoment;
  return {
    line: line.replaceAll(
      "{{occasion}}",
      occasionPhrase(input.plane, passed.kind)
    ),
  };
}

/**
 * A later message that only says hello, with nothing of theirs under way, gets the welcome's own
 * question after the reply's hello, in our words: a bare "Hey!" back left them nothing to answer,
 * as the founders' "hi" after the welcome got 1 time in 7 (XB9). Where the EQ read is on and a
 * moment of theirs has just happened, it asks about that instead. Undefined for anything else.
 */
export async function askOnLaterHello(input: {
  readonly firstMessage: boolean;
  readonly words: string;
  /** Something of theirs is carried now, a job, a watch or a question, which a reply may name. */
  readonly carrying: boolean;
  /**
   * Whose moments may be asked about: only where the EQ read is on, with the persona on, outside a
   * group and off a crisis turn. Left out, the plain question goes.
   */
  readonly moments?:
    | {
        readonly userId: string;
        readonly market: string;
        readonly zone: string | undefined;
      }
    | undefined;
}) {
  if (input.firstMessage || input.carrying || !isBareGreeting(input.words)) {
    return undefined;
  }
  const { plane } = await productionComposition.source.effective();
  const now = Date.now();
  const moment = input.moments
    ? await momentHelloFor({
        plane,
        ...input.moments,
        now,
      }).catch((cause: unknown) => {
        logFailure("moment hello", cause);
        // Unknown is a hold: the plain question, never a line from the sets.
        return { held: true } as const;
      })
    : undefined;
  if (moment !== undefined && "line" in moment) return moment.line;
  // A line from the set, never the one in our recent replies, where the character may speak: the
  // read on, the persona on, outside a group and off a crisis turn (the same gate as a moment's),
  // with no warmth hold, `characterVoice` on and their dial not plain (R2, PSB4).
  const fromTheSet =
    input.moments && moment === undefined
      ? await helloAskWords({
          plane,
          ...input.moments,
          words: input.words,
          now,
        }).catch((cause: unknown) => {
          logFailure("hello ask", cause);
          return undefined;
        })
      : undefined;
  return fromTheSet ?? fillName(plane, plane.copy.onboarding.welcomeAsk);
}

/**
 * Whether a question of ours may go now, as the last thing on their screen: the newest message here
 * is ours and asks nothing, no turn is running or waiting on their answer, nothing of theirs waits
 * to be read, and no job of theirs is under way. Otherwise it would land in the middle of what they
 * are doing, and their yes would be read against the wrong thing: in `e2e-booking` it went between
 * "buy the two blue mugs" and that purchase's approval, and the tap on it set the approval aside
 * unanswered; on the live cot it went 9 s after the yes that started the browser (XB4). An offer
 * that still stands is a question too, however it was asked: a chain's plan asks only with [Start].
 */
async function questionMayGo(conversationId: string, turnKey: string) {
  const newest = await newestMessageIn(db, conversationId);
  if (!newest || newest.direction === "in" || lastMessageAsked(newest)) {
    return false;
  }
  const state = await quietTurnState(db, { conversationId, turnKey });
  if (state.turnOpen || state.otherMessageWaiting) return false;
  // A question of ours that still stands, even one asked only by its buttons (a plan's [Start]):
  // their typed yes would be read as this one's answer instead (XB4, XD8).
  const standing = await standingOffers(db, {
    conversationId,
    now: Date.now(),
  });
  if (standing.length > 0) return false;
  return !(await jobUnderWay(db, conversationId));
}

/**
 * Whether an unasked question or offer of ours waits after a reply (a ruling of 2026-11-17;
 * decision PSV7): on a crisis pause, a health yes, a `care`, `heard`, `steady` or `held` read, and
 * wherever unasked warmth waits after grave news, read fresh once the reply is done, since a read
 * that was late for the reply's note has landed by then and started the hold. The speak-up question
 * went straight under the line of care for the hard-moment GIF line on the real stack, twice: once
 * on a `care` read, once on a read late for the note. A hold that cannot be read waits.
 */
export async function offersWait(
  turn: Pick<TurnAttributes, "crisis" | "warmthHeld" | "health" | "eqMode">,
  userId: string,
  now = Date.now()
) {
  if (
    turn.crisis === true ||
    turn.warmthHeld === true ||
    turn.health === "yes" ||
    turn.eqMode === "care" ||
    turn.eqMode === "heard" ||
    turn.eqMode === "steady" ||
    turn.eqMode === "held"
  ) {
    return true;
  }
  return warmthHeldFor(db, { userId, now }).then(
    ({ held }) => held,
    () => true
  );
}

/**
 * Whether their newest words read as a language other than English, as every fixed line reads it
 * (`languageKeyOf`). A failed read is no, and the question goes as it always did.
 */
async function writesInAnotherLanguage(conversationId: string) {
  const rows = await recentTranscript(db, conversationId, 20).catch(
    (): Awaited<ReturnType<typeof recentTranscript>> => []
  );
  const theirs = rows.findLast((row) => row.direction === "in");
  return (
    theirs !== undefined &&
    languageKeyOf(ownWordsOfBody(theirs.body)) !== undefined
  );
}

/**
 * The speak-up question, once, after their first finished task (design SU9, decision FI7), where
 * the agent may speak up here at all and they have never said yes or no to it. It goes last, so
 * their yes or no is read as its answer, and only when nothing else is going on (XB4). Whether it
 * went.
 */
export async function askSpeakUpAfterTask(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subject: string;
  /** The turn that finished the task, which is over. A job's result has none. */
  readonly turnKey?: string | undefined;
}) {
  const { plane } = await productionComposition.source.effective();
  if (!introIsOn(plane, input.market) || !helpIsOn(plane, input.market)) {
    return false;
  }
  const answered = (await listConsent(db, input.subject)).some(
    (row) => row.scope === "proactive_help"
  );
  if (answered) return false;
  // Its words are the founders' reviewed English, and a yes covers what they name (EQ7): it waits
  // while they write in another language (OH4).
  if (await writesInAnotherLanguage(input.conversationId)) return false;
  if (!(await questionMayGo(input.conversationId, input.turnKey ?? ""))) {
    return false;
  }
  // Above `internal` it asks about check-ins apart, with three answers (gate 4).
  const sent = await ask(
    input,
    helpAfterTaskQuestion(introCopyOf(plane), {
      checkinsApart: asksCheckinsApart(
        ownEntry(plane.markets, input.market)?.status
      ),
    })
  );
  return sent === "landed";
}

/**
 * The speak-up question after a job's result has landed: a job is a finished task once its result
 * is said, not when it starts (XA4's revisit, XB4). Nothing goes if anything else is going on.
 */
export async function askSpeakUpAfterJob(input: {
  readonly conversationId: string;
  readonly market: string;
  readonly subject: string;
}) {
  // A job's hand-back is the one message its ask gets, and nothing unasked follows it (ONR8).
  if (oneReplyIn(input.market)) return false;
  const row = await readConversationForProactive(db, input.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return false;
  return askSpeakUpAfterTask({
    conversationId: input.conversationId,
    conversation: {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
    market: input.market,
    subject: input.subject,
  });
}

/**
 * [Yes, speak up] or [No] under the speak-up question, read by the message it is under with no
 * model, wherever that now sits in the chat. Read as a message, a tap on it after something newer
 * had gone below it reached their session as a new message, and a purchase's approval waiting there
 * was set aside unanswered (XB4). Their answer goes on the consent record, and is thanked in a line.
 */
export async function passIntroTap(input: {
  readonly door: ChannelDoor;
  readonly event: ChoiceEvent;
}): Promise<"handled" | "not_ours"> {
  const { event } = input;
  const channel = event.conversation.channel;
  const asked = await findOutboundByProviderId(db, {
    channel,
    providerConversationId: event.conversation.conversationId,
    providerMessageId: event.message.messageId,
  });
  const key = asked?.idempotencyKey;
  if (
    key === undefined ||
    key === null ||
    !(isHelpQuestionKey(key) || isOpeningQuestionKey(key))
  ) {
    return "not_ours";
  }
  const owner = await provenOwnerOf(input.door, event);
  if (!owner) return "not_ours";
  const { plane } = await productionComposition.source.effective();
  if (!introIsOn(plane, owner.market)) return "not_ours";
  const copy = introCopyOf(plane);
  const answering = isOpeningQuestionKey(key);
  const reading = readIntroAnswer(key, event.optionId, copy, {
    askHelp: helpIsOn(plane, owner.market),
    canConnect: answering
      ? await connectHelps(owner.market, owner.subjectHash)
      : false,
  });
  if (reading.kind === "answered" || reading.kind === "skipped") {
    // A tap on the first question's own buttons (ON-2): only while it is still the last thing we
    // said, as a typed word is, so a tap on an old one never moves on from something newer.
    const last = await lastOutboundLine(db, owner.conversationId);
    if (last?.key !== key) return "not_ours";
    if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
    const asking: Asking = {
      conversationId: owner.conversationId,
      conversation: event.conversation,
      market: owner.market,
      subject: owner.subjectHash,
    };
    if (reading.kind === "skipped") {
      await say(asking, "intro:skipped", reading.say);
      return "handled";
    }
    await keep(owner.userId, reading.keep);
    if ("key" in reading.next) await ask(asking, reading.next);
    else await say(asking, "intro:done", reading.next.say);
    return "handled";
  }
  if (reading.kind !== "help") return "not_ours";
  if (!(await claimDoorEvent(db, channel, event.eventId))) return "handled";
  await noteSpeakUpAnswer({
    subject: owner.subjectHash,
    channel,
    market: owner.market,
    conversationId: owner.conversationId,
    askedKey: key,
    reading,
    copy,
    source: "onboarding_tap",
  });
  await say(
    {
      conversationId: owner.conversationId,
      conversation: event.conversation,
      market: owner.market,
      subject: owner.subjectHash,
    },
    `intro:done:${event.eventId}`,
    reading.next.say
  );
  return "handled";
}
