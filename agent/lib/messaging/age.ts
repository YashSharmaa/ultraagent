/**
 * What a person's age does to what they get, in proportion to how sure anyone can be. A plain
 * statement, read by a model on the triage call, or an answer to the question, stops service with
 * one short line, whatever a market asks for, and they can correct it as their market allows.
 * Something that only suggests it gets one neutral question. Nothing here deletes what they said,
 * saved or made: only they or an operator can do that, and an operator gets a case for someone
 * young enough to need one. Their usage counts go at the pause, as no count of them is kept
 * (observability plan D14); those hold no word of theirs, only counts. Someone in a market that takes a neutral self-declaration is asked once, after their first
 * answer has landed, so it holds nothing up. A market that asks for more is not asked anything,
 * because nothing can answer it yet: the stub fails closed. See docs/architecture.md section 13.
 */
import { productionComposition } from "@compose/production";
import { forgetCounts } from "../usage/count";
import { ageResultCounts, ageStopKind } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import {
  afterSecondReading,
  decideAgeStep,
  sentenceStopMethod,
} from "@core/safety/age";
import type { AgeSignal } from "@core/safety/age";
import { declineText, fillName } from "@core/turn/entry";
import type { ConversationRef, InboundMessage } from "@core/ports/channel";
import { db } from "@db";
import {
  askAgainOnASign,
  claimAgeQuestion,
  correctMinorStatus,
  markPersonMinor,
  restateMinorAnswer,
  setAgeStatus,
} from "@db/services/age";
import {
  claimDecline,
  deleteInboundPieces,
  ensureConversation,
  findChannelIdentity,
  lastOutboundKey,
} from "@db/services/messaging";
import { openComplianceCase } from "@db/services/cases";
import { closeAppSessions } from "@db/services/app";
import { pauseSchedulesOf } from "@db/services/proactive";
import { markStoppedInTranscript } from "@db/services/onboarding";
import { declineWindowFor } from "./admission";
import { introOpeningAfterAge } from "./intro";
import { firstGreetingWords } from "./greetings";
import { secondReadingOfAge } from "./reacting";
import type { TurnAttributes } from "./attributes";
import { sendOwed } from "./delivery";
import { answerWaits, forgetFirstWords } from "./first-words";
import type { TurnSender } from "./inbound";
import { endWorkOf } from "../orchestration/ending";
import { auditLater, logFailure, traceMetric } from "./trace";

export const ageQuestionKey = "age:question";
/** The one question a sign gets, for someone who has had the first one. */
const askedAgainKey = "age:question:again";
/** The first question asked in the welcome itself, which the get-to-know question follows (OB5). */
const welcomeAgeKey = "age:question:welcome";

/** How long an operator has to look at someone young enough for a deletion to be a question. */
const caseClockDays = 30;
const dayMs = 24 * 60 * 60 * 1000;

/** What a statement or an answer put on their words. What they said about it is not kept. */
const ageWordsRemoved = "[said something about their age. Not kept.]";

type Identity = NonNullable<Awaited<ReturnType<typeof findChannelIdentity>>>;

function controlFor(market: string, subject: string) {
  return {
    market,
    signal: new AbortController().signal,
    correlationHash: subject,
  };
}

function recordResult(input: {
  readonly subject: string;
  readonly market: string;
  readonly channel: string;
  readonly method: string;
  readonly status: "adult" | "minor";
}) {
  const { subject, market, channel, method, status } = input;
  const fields = {
    actor: { kind: "user" as const },
    subject,
    market,
    channel,
    reasonCode: method,
  };
  auditLater({ ...fields, type: "age.attempted" });
  auditLater({ ...fields, type: "age.status_set", decision: status });
  traceMetric("age.attempt", 1, { method, result: status, market });
  if (status === "adult") traceMetric("age.success", 1, { method, market });
}

/**
 * On the record as under age, with their work paused, and an operator told if this market's line
 * says someone this young is theirs to decide about. Deleting is theirs or the person's to ask
 * for, and never follows from a sentence, because a reading can be wrong. See decision H2.
 */
async function recordStop(input: {
  readonly identity: Identity;
  readonly channel: string;
  readonly market: string;
  readonly subject: string;
  readonly method: string;
  readonly belowTheLine: boolean;
}) {
  const { identity, channel, market, subject, method } = input;
  const set = await setAgeStatus(db, {
    channel,
    externalId: identity.externalId,
    status: "minor",
    method,
  });
  if (!set) return false;
  recordResult({ subject, market, channel, method, status: "minor" });
  auditLater({
    type: "age.minor_signal",
    actor: { kind: "user" },
    subject,
    market,
    channel,
    reasonCode: method,
  });
  // From here they are stopped whatever else fails: each step is its own, and a throw in one
  // never turns the stop back into a pass, which would store their words and run a turn (A2B2).
  // One person has one age (A2B1): every chat that is them, by a link or by their number, is
  // under age now too, and what runs for any of those accounts stops with this one.
  const userIds = await markPersonMinor(db, {
    userId: identity.userId,
    phoneE164: identity.phoneE164,
    method,
  }).catch((cause: unknown) => {
    logFailure("age stop other chats", cause);
    return [identity.userId];
  });
  await pauseSchedulesOf(db, userIds).catch((cause: unknown) => {
    logFailure("age stop schedules", cause);
  });
  // Work they started goes too, and no worker carries on for someone we have stopped.
  await endWorkOf({ userIds, reason: "age" }).catch((cause: unknown) => {
    logFailure("age stop work", cause);
  });
  // A Mini App session of theirs opens nothing more (A2B6): `sessionOf` reads the door as well.
  await Promise.all(
    userIds.map((userId) => closeAppSessions(db, { userId }))
  ).catch((cause: unknown) => {
    logFailure("age stop app sessions", cause);
  });
  // So do their usage counts: an age pause keeps no count of them (observability plan, D14).
  try {
    forgetCounts({ subject, userId: identity.userId });
  } catch (cause) {
    logFailure("age stop counts", cause);
  }
  if (input.belowTheLine) {
    const opened = await openComplianceCase(db, {
      signal: "age_below_line",
      subjectHash: subject,
      market,
      channel,
      dueAt: new Date(Date.now() + caseClockDays * dayMs),
    }).catch((cause: unknown) => {
      logFailure("age case", cause);
      return undefined;
    });
    if (opened) {
      auditLater({
        type: "case.opened",
        actor: { kind: "system" },
        subject,
        market,
        channel,
        reasonCode: "age_below_line",
      });
    }
  }
  return true;
}

export type AgeStep =
  /** Nothing to do with their age. This goes on to a turn. */
  | { readonly outcome: "pass" }
  /** They are now under age on the record. They hear the decline, and nothing else happens. */
  | {
      readonly outcome: "stopped";
      readonly kind: "age_minor" | "age_minor_final";
    }
  /**
   * A plain answer to the question, which is not kept. What answering it says back: whether their
   * first message asked for something and waits, to be their first turn now (SXS2-8), which is
   * then the only reply to their year (SXR3I-74).
   */
  | {
      readonly outcome: "answered";
      readonly answer: () => Promise<{ readonly firstWordsWait: boolean }>;
    };

/**
 * Their answer to the question, read before anything is stored, because a year of birth is the
 * one thing here that is never kept. A bare answer counts only straight after the question,
 * because "2012" means nothing on its own. Anything else they say about their age is for triage,
 * which reads it in context once it is stored: see `answerAgeSign`.
 */
export async function passAgeStep(input: {
  readonly message: InboundMessage;
  readonly identity: Identity;
  readonly market: string;
  readonly subject: string;
  readonly conversationId: string;
  readonly sender: (conversationId: string) => TurnSender;
}): Promise<AgeStep> {
  const { message, identity, market, subject, conversationId, sender } = input;
  // Someone else's words say nothing about how old this person is.
  if (message.forwarded === true || message.text.trim() === "") {
    return { outcome: "pass" };
  }
  // Only someone with a question open can be answering one, which saves everyone else a read.
  const canBeAnswering =
    identity.ageAskedAt !== null &&
    (identity.ageStatus === "unknown" ||
      (identity.ageStatus === "adult" && identity.ageAskedAgainAt !== null));
  if (!canBeAnswering) return { outcome: "pass" };
  const last = await lastOutboundKey(db, conversationId);
  if (
    last !== ageQuestionKey &&
    last !== askedAgainKey &&
    last !== welcomeAgeKey
  ) {
    return { outcome: "pass" };
  }
  const channel = message.conversation.channel;
  const { plane } = await productionComposition.source.effective();
  const config = ownEntry(plane.markets, market);
  if (!config) return { outcome: "pass" };
  const now = Date.now();
  const result = await productionComposition
    .stackFor(market)
    .age.read(
      { text: message.text, legalAge: config.age.legal, now },
      controlFor(market, subject)
    )
    .catch((cause: unknown) => {
      logFailure("age read", cause);
      return { status: "unavailable" as const };
    });
  if (result.status !== "adult" && result.status !== "minor") {
    return { outcome: "pass" };
  }
  if (result.status === "minor") {
    // Nothing they wrote before is answered or kept for someone under age (SXS2-8).
    forgetFirstWords(channel, subject);
    await recordStop({
      identity,
      channel,
      market,
      subject,
      method: result.method,
      belowTheLine:
        result.ageAtMost !== undefined &&
        result.ageAtMost < config.age.deleteBelow,
    });
    await markStoppedInTranscript(db, {
      channel,
      providerConversationId: message.conversation.conversationId,
      providerEventId: `${channel}:${message.eventId}`,
      userId: identity.userId,
    }).catch((cause: unknown) => {
      logFailure("age stop transcript", cause);
    });
    await Promise.resolve()
      .then(() => sender(conversationId).restart())
      .catch((cause: unknown) => {
        logFailure("age stop session", cause);
      });
    return {
      outcome: "stopped",
      kind: ageStopKind(
        config,
        { ageMethod: result.method, ageCorrectedAt: identity.ageCorrectedAt },
        now
      ),
    };
  }
  if (!ageResultCounts(config, result, now)) return { outcome: "pass" };
  await setAgeStatus(db, {
    channel,
    externalId: identity.externalId,
    status: "adult",
    method: result.method,
  });
  recordResult({
    subject,
    market,
    channel,
    method: result.method,
    status: "adult",
  });
  return {
    outcome: "answered",
    // Behind the acknowledgement, since whether their first message asks for something is read
    // on the decision layer.
    answer: async () => {
      // Where their first message asked for something, it is answered now as their first turn,
      // and what that turn says is the reply to their year: no thanks goes with it or after it
      // (SXS2-8, SXR3I-74). No message is going out yet that a thanks could ride, and the turn's
      // first may be a question, which carries nothing (ONR12, RBC5): held to wait for one, the
      // thanks went alone once `sendBudget.rideMs` was out (RBC3), asking what needed doing of
      // someone whose ask was being answered.
      if (
        last === welcomeAgeKey &&
        (await answerWaits({ market, channel, subject }))
      ) {
        return { firstWordsWait: true };
      }
      // Asked in the welcome, it is thanked at once with the one get-to-know question where that
      // is on here, so the next thing they send is a word about themselves (decision OB5).
      const next =
        last === welcomeAgeKey
          ? await introOpeningAfterAge(plane, market, subject)
          : undefined;
      // A line of the set where they may hear one (persona round R2, PSB4), else today's thanks.
      const thanks =
        next?.prompt ??
        (await firstGreetingWords({
          plane,
          part: "ageThanks",
          plainLine: plane.copy.age.thanks,
          userId: identity.userId,
          market,
          zone: identity.timezone,
          eventId: message.eventId,
          words: message.text,
          now,
        }).catch(() => fillName(plane, plane.copy.age.thanks)));
      await sendOwed({
        conversationId,
        conversation: message.conversation,
        market,
        subjectHash: subject,
        key: next?.key ?? `age:thanks:${message.eventId}`,
        body: thanks,
        bubbles: [thanks],
        // Its taps, where the get-to-know question is what thanks them (ON-2).
        options: next?.options,
      });
      return { firstWordsWait: false };
    },
  };
}

/**
 * What triage read about their age, once a burst is claimed. A plain statement stops them, and
 * what they said about it goes from the transcript. Anything less asks the one neutral question,
 * after this turn's answer has landed like the first one. Under a reading of a child, whatever
 * the market's line says is an operator's to decide, with a clock on it.
 */
export async function answerAgeSign(input: {
  readonly signal: AgeSignal | undefined;
  readonly senderId: string;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly rowIds: readonly bigint[];
  readonly sender: TurnSender;
}): Promise<"stopped" | "going_on"> {
  const { conversation, market, subject, conversationId } = input;
  if (!input.signal) return "going_on";
  const channel = conversation.channel;
  const identity = await findChannelIdentity(db, channel, input.senderId);
  if (!identity || identity.ageStatus === "minor") return "going_on";
  // Nobody is stopped on one reading: a second question has to agree, and with none, they are asked.
  const signal =
    input.signal.kind === "stated"
      ? afterSecondReading(
          input.signal,
          await secondReadingOfAge({
            conversationId,
            channel,
            ctl: controlFor(market, subject),
          }).catch((cause: unknown) => {
            logFailure("age second reading", cause);
            return false;
          })
        )
      : input.signal;
  const step = decideAgeStep({
    signal,
    status: identity.ageStatus,
    firstQuestionDue:
      identity.ageStatus === "unknown" && identity.ageAskedAt === null,
    askedAgain: identity.ageAskedAgainAt !== null,
  });
  if (step === "nothing") return "going_on";
  const { plane } = await productionComposition.source.effective();
  const config = ownEntry(plane.markets, market);
  if (!config) return "going_on";
  if (step === "ask") {
    const asking = await askAgainOnASign(db, {
      channel,
      externalId: identity.externalId,
    });
    if (asking) {
      auditLater({
        type: "age.minor_signal",
        actor: { kind: "user" },
        subject,
        market,
        channel,
        reasonCode: "asked",
      });
    }
    return "going_on";
  }
  const stopped = await recordStop({
    identity,
    channel,
    market,
    subject,
    method: sentenceStopMethod,
    belowTheLine:
      signal?.kind === "stated" &&
      (signal.under13 || config.age.deleteBelow > 13),
  });
  if (!stopped) return "going_on";
  await deleteInboundPieces(db, {
    ids: input.rowIds,
    body: ageWordsRemoved,
    deletedAs: input.turnKey,
  });
  const text = declineText(
    plane,
    ageStopKind(
      config,
      {
        ageMethod: sentenceStopMethod,
        ageCorrectedAt: identity.ageCorrectedAt,
      },
      Date.now()
    ),
    { market }
  );
  await sendOwed({
    conversationId,
    conversation,
    market,
    subjectHash: subject,
    key: `age:stop:${input.turnKey}`,
    body: text,
    bubbles: [text],
    retryFailed: true,
  });
  // They have heard it, so what they send next is not a reason to say it again.
  await claimDecline(db, {
    channel,
    handleHash: subject,
    windowMs: declineWindowFor("age_minor"),
  }).catch((cause: unknown) => {
    logFailure("age decline claim", cause);
  });
  await input.sender.restart();
  return "stopped";
}

/**
 * Someone stopped on a sentence saying that was wrong, in the same words the question takes. It
 * counts only as their market counts a self-declaration, and once, and a year that says the same
 * again is their answer from then on. Nothing they send is stored either way, and anything else
 * from them gets what a stopped person gets. Their reminders stay paused until they say so,
 * because they may have paused them for a reason of their own.
 */
export async function correctAgeInWords(input: {
  readonly message: InboundMessage;
  readonly market: string;
  readonly subject: string;
}) {
  const { message, market, subject } = input;
  if (message.forwarded === true || message.text.trim() === "") {
    return undefined;
  }
  const channel = message.conversation.channel;
  const identity = await findChannelIdentity(db, channel, message.senderId);
  if (identity?.ageStatus !== "minor") return undefined;
  const { plane } = await productionComposition.source.effective();
  const config = ownEntry(plane.markets, market);
  if (!config) return undefined;
  const now = Date.now();
  if (ageStopKind(config, identity, now) !== "age_minor") return undefined;
  const result = await productionComposition
    .stackFor(market)
    .age.read(
      { text: message.text, legalAge: config.age.legal, now },
      controlFor(market, subject)
    )
    .catch((cause: unknown) => {
      logFailure("age correction", cause);
      return { status: "unavailable" as const };
    });
  // Said again in answer to the line, and now it is their answer, which stands.
  if (result.status === "minor") {
    await restateMinorAnswer(db, {
      channel,
      externalId: identity.externalId,
      method: result.method,
    });
    return undefined;
  }
  if (result.status !== "adult" || !ageResultCounts(config, result, now)) {
    return undefined;
  }
  const corrected = await correctMinorStatus(db, {
    channel,
    externalId: identity.externalId,
    method: result.method,
  });
  if (!corrected) return undefined;
  auditLater({
    type: "age.status_set",
    actor: { kind: "user" },
    subject,
    market,
    channel,
    decision: "corrected",
    reasonCode: result.method,
  });
  traceMetric("age.attempt", 1, {
    method: result.method,
    result: "corrected",
    market,
  });
  const conversationId = await ensureConversation(db, {
    channel,
    providerConversationId: message.conversation.conversationId,
    deliveryHint: message.conversation.deliveryHint,
    userId: identity.userId,
    market,
  });
  const text = fillName(plane, plane.copy.age.corrected);
  return async () => {
    await sendOwed({
      conversationId,
      conversation: message.conversation,
      market,
      subjectHash: subject,
      key: `age:corrected:${message.eventId}`,
      body: text,
      bubbles: [text],
    });
  };
}

/**
 * Asked once, after a first answer has landed, so it is the last thing on their screen and a
 * bare year can be read as an answer. A market a neutral question does not satisfy has nothing
 * to ask with, so this says nothing there, and that person stays where the market puts them.
 */
export async function askAgeIfDue(
  turn: TurnAttributes,
  identity: Pick<
    Identity,
    "externalId" | "ageStatus" | "ageAskedAt" | "ageAskedAgainAt"
  >
) {
  const again = identity.ageAskedAgainAt !== null;
  if (
    identity.ageAskedAt !== null ||
    identity.ageStatus === "minor" ||
    (identity.ageStatus === "adult" && !again)
  ) {
    return false;
  }
  const plane = await claimTheQuestion({
    market: turn.market,
    subject: turn.subjectHash,
    channel: turn.channel,
    externalId: identity.externalId,
  });
  if (!plane) return false;
  const question = fillName(plane, plane.copy.age.question);
  await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    key: again ? askedAgainKey : ageQuestionKey,
    body: question,
    bubbles: [question],
  });
  return true;
}

/**
 * Whether the neutral question can be asked here, and if so the question is theirs from now on:
 * claimed once, whoever else is about to ask it. The plane it was read under, or nothing.
 */
async function claimTheQuestion(input: {
  readonly market: string;
  readonly subject: string;
  readonly channel: string;
  readonly externalId: string;
}) {
  const { plane } = await productionComposition.source.effective();
  const config = ownEntry(plane.markets, input.market);
  if (!config) return undefined;
  const start = await productionComposition
    .stackFor(input.market)
    .age.start(
      { legalAge: config.age.legal },
      controlFor(input.market, input.subject)
    )
    .catch(() => ({ kind: "unavailable" as const }));
  if (start.kind !== "ask") return undefined;
  const claimed = await claimAgeQuestion(db, {
    channel: input.channel,
    externalId: input.externalId,
  });
  return claimed ? plane : undefined;
}

/**
 * The age question for the welcome, where one is due, claimed so nobody asks it twice: the welcome
 * says it last, so a bare year can be read as its answer and nothing is kept about them before it
 * is (decision OB5, after Y3). Undefined where nothing is due, or nothing here can ask it.
 */
export async function ageQuestionAtWelcome(input: {
  readonly channel: string;
  readonly senderId: string;
  readonly market: string;
  readonly subject: string;
}) {
  const identity = await findChannelIdentity(db, input.channel, input.senderId);
  if (identity?.ageStatus !== "unknown" || identity.ageAskedAt !== null) {
    return undefined;
  }
  const plane = await claimTheQuestion({
    market: input.market,
    subject: input.subject,
    channel: input.channel,
    externalId: identity.externalId,
  });
  return plane
    ? { key: welcomeAgeKey, text: fillName(plane, plane.copy.age.question) }
    : undefined;
}
