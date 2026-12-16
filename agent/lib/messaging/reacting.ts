/**
 * Everything a person sees about a message before any words: whether typing shows, what goes
 * on the message, and whether that is the whole of the answer. Typing is a promise of words,
 * so it waits to be true when a message might need none. A picture is looked at in a small
 * copy, alongside everything else, so nothing waits on it for long. A reaction goes on whenever
 * it is known, even if the turn has moved on without it.
 */
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { glanceAt } from "@core/media/glance";
import { ownEntry } from "@core/control-plane/decide";
import {
  inboundBody,
  isForwardedBody,
  ownWordsOfBody,
  wordsOfBody,
} from "@core/turn/inbound-body";
import {
  ageSecondReading,
  apartTriage,
  eqReadBundle,
  eqReadQuestions,
  fifthPart,
  firstParts,
  joinedTriage,
  pictureBundle,
  pictureQuestions,
  quickFeatures,
  restMessageBundle,
  restTriageQuestions,
  safetyBundle,
  safetyQuestions,
  triageCacheKey,
} from "@core/turn/questions";
import type {
  EqAsking,
  FirstReadKind,
  QuickTrials,
} from "@core/turn/questions";
import { transcriptLineOf } from "@core/turn/context";
import { dangerInput } from "@core/turn/danger-input";
import { slotFromStore } from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import { answersOurQuestion, ourQuestionOf } from "@core/turn/short-answer";
import type { OurQuestion } from "@core/turn/short-answer";
import type { NeedsReading } from "@core/turn/eq/modes";
import { mayBeAboutTheirAge } from "@core/safety/age";
import { soundsLikeItCouldMatter } from "@core/safety/crisis";
import {
  asksForDemoIn,
  burstCouldStayQuiet,
  couldAnswerUs,
  firstReadOf,
  fittingWorkReaction,
  forwardedVerdict,
  interpretPicture,
  interpretTriage,
  isGrave,
  landedReaction,
  lastMessageAsked,
  mayStayQuiet,
  mightBeWaiting,
  pictureInput,
  reactionAfterRead,
  reactionOnLanding,
  reactionSurround,
  readMessage,
  readsGrave,
  readGraveNews,
  readNeeds,
  readSafety,
  afterTheEar,
  safeTurnRoute,
  safetyRaceMs,
  safetyWaitMs,
  secondReadingAgrees,
  toneOrSkip,
  triageRaceMs,
} from "@core/turn/triage";
import type {
  InboundRead,
  PictureVerdict,
  ReactionSkip,
  ReadAround,
  SafetyReading,
  ToneOrSkip,
  TriageVerdict,
  TurnRoute,
} from "@core/turn/triage";
import { stageSpansOf, turnMetricsOf } from "@core/telemetry/trace";
import { scanForCards } from "@core/safety/card-guard";
import { reactionTones } from "@core/ports/channel";
import type {
  InboundAttachment,
  InboundMessage,
  MessageRef,
  ReactionTone,
  WorkReaction,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { DecideQuestion, DecideResult, LlmMessage } from "@core/ports/llm";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { askedQuestion, crisisReading } from "@config/settings";
import { safetyLinesFor } from "../decisions/thresholds";
import { db } from "@db";
import { askedOutbound } from "@db/services/asked-question";
import {
  conversationBacklog,
  markBurstQuiet,
  quietTurnState,
  recentTranscript,
  recordQuietTurn,
  recordTurnProgress,
  replyLandedSince,
} from "@db/services/messaging";
import { sentFirstSince } from "@db/services/proactive";
import { pictureReaderFor } from "@agent/lib/media/scans";
import { objectionWindowMs } from "../proactive/checkins";
import { noticeDue } from "./delivery";
import { firstReadKindsOn, readFirstAtTriage } from "./read-first";
import type { FirstRead } from "./read-first";
import { chanceBandOf } from "@core/speed/speculation/counts";
import { dangerHoldOf } from "@core/speed/speculation/holds";
import type { SpeculationHoldFacts } from "@core/speed/speculation/holds";
import { logFailure, traceMetric, traceSpan } from "./trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import type { TurnStages } from "./trace";

/**
 * How long a reaction waits, once triage is in, to hear whether the read first has started, so a
 * "looking" reaction can say a read is on its way (the speed design's (g1), step S2).
 */
const firstReadReactionWaitMs = 400;

/** Enough conversation for triage to read "yes" correctly. */
const triageHistoryMessages = 6;
/** A late triage can still put a reaction on the message. It gives up after this. */
const triageLimitMs = 10_000;
/**
 * The longest typing stays back on a message that might need no words. Triage has usually
 * answered long before this, and past it someone has waited long enough to see something.
 */
const typingHoldMs = 700;
/** A picture takes a trip to fetch before anyone can say, and its reply takes seconds. */
const pictureTypingHoldMs = 2500;
/** How long a burst that is ready to go waits on a look at its picture, past that it runs. */
const pictureRaceMs = 500;

/**
 * The call's control with the prompt registry's version set on its trace, where it has one, so its
 * cost row and spans carry the set its questions were worded from (design 7).
 */
function withArtifactSet(ctl: Ctl, prompts: RegistryView): Ctl {
  return ctl.trace
    ? { ...ctl, trace: { ...ctl.trace, artifactSet: prompts.set } }
    : ctl;
}

const toneSchema = z.enum(reactionTones);

/** Which readings on trial this market has switched on. Unlisted means off. */
function trialsIn(market: string): QuickTrials {
  const plane = productionComposition.source.latest?.plane;
  const features = plane
    ? ownEntry(plane.markets, market)?.features
    : undefined;
  const on = (name: string) => features?.[name] === true;
  return {
    crisis: on(quickFeatures.crisis),
    age: on(quickFeatures.age),
    stop: on(quickFeatures.stop),
    eq: on(quickFeatures.eq),
  };
}

/**
 * Where the EQ read stands when the turn's note is built (the EQ round, section 2.1): in, and what
 * it read; still out, which runs as `plain` and is counted `late`; failed; or never asked, because
 * the market has it off or nothing was triaged.
 */
export type NeedsState =
  | { readonly outcome: "answered"; readonly needs: NeedsReading | undefined }
  | { readonly outcome: "late" }
  | { readonly outcome: "failed" }
  | { readonly outcome: "not_asked" };

/**
 * Whether the last thing we sent them first, within a day, was a follow-up after a moment, so the
 * EQ read also asks whether this objects to it.
 */
async function followUpWasLast(conversationId: string) {
  const sent = await sentFirstSince(db, {
    conversationId,
    limit: 3,
    notBefore: new Date(Date.now() - objectionWindowMs),
  });
  return sent.at(-1)?.kind === "moment";
}

/** Sooner than this no reply can have gone, so nothing need ask whether one has. */
const mightBeBehindMs = 1200;
/** How often a tag waits for its turn's row to be opened, which can be after a reaction lands. */
const tagRetryMs = 250;

/**
 * How long a reaction waits for its `reacted` tag to be written before it asks the channel (KG6).
 * The write takes milliseconds where the turn's row is open, which it is whenever a reply is being
 * written; where it is not, no reply can read the tag yet, so the reaction goes on.
 */
const tagAheadMs = 150;

/**
 * How often the `reacted` tag tries again while the turn's row is not open (KG6). A reply can be
 * written within a few dozen milliseconds of that row opening, so the general 250 ms left a reply
 * at the gate's fakes run without the tag that was on its way.
 */
const tagAheadRetryMs = 20;

/** The `reacted` tag of a reaction the channel did not take: no tone, so the send reads none. */
const notReacted = "withdrawn";
/** How many of the things they said last make a thank-you one that follows grave news (R13). */
const griefLingersFor = 2;

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

type TranscriptRows = Awaited<ReturnType<typeof recentTranscript>>;

function transcriptMessages(rows: TranscriptRows): readonly LlmMessage[] {
  return rows.map((row) => ({
    role: row.direction === "in" ? "user" : "assistant",
    // Another person's line keeps its frame, and says whose it is, so triage never reads it as
    // ours or theirs (A2).
    content: [
      {
        type: "text",
        text: row.fromPerson ? transcriptLineOf(row) : row.body,
      },
    ],
  }));
}

/** What they said around a message, which can make a reaction on it wrong (R13, JV3). */
type Surround = ReturnType<typeof reactionSurround>;

/** A tone against the words around it: nothing on what anything grave came in after. */
function fitAround(
  tone: ReactionTone | undefined,
  said: string,
  around: Surround,
  danger?: ReadAround
): ToneOrSkip {
  return tone !== undefined && around.graveSince
    ? { skipped: "grave_since" }
    : toneOrSkip(tone, said, around.earlier, danger);
}

/** What triage read on a message, for the reactions on the two after it (K15). */
type ReadOn = "grave" | "crisis" | undefined;
/**
 * Messages read as grave news, or with a danger read that was not none, by conversation and stored
 * id, here in this process (K15): grave news no word list holds holds the two messages after it to
 * the same rules as grave words do. After a restart the words alone decide, as before.
 */
const readsHere = new Map<string, Map<bigint, Promise<ReadOn>>>();
/** How many messages a conversation keeps, and how many conversations, before the oldest goes. */
const readsKeptPer = 6;
const readsKeptFor = 2000;

function noteRead(conversationId: string, id: bigint, read: Promise<ReadOn>) {
  const kept =
    readsHere.get(conversationId) ?? new Map<bigint, Promise<ReadOn>>();
  readsHere.delete(conversationId);
  readsHere.set(conversationId, kept);
  kept.set(id, read);
  for (const old of kept.keys()) {
    if (kept.size <= readsKeptPer) break;
    kept.delete(old);
  }
  for (const old of readsHere.keys()) {
    if (readsHere.size <= readsKeptFor) break;
    readsHere.delete(old);
  }
}

/**
 * What triage read on the two messages they sent before this one. One still being read is waited
 * for up to the triage limit, and one whose read failed or never came counts as grave (fail closed):
 * a reaction after it then needs a clear danger read of its own.
 */
async function readsBefore(
  conversationId: string,
  rows: TranscriptRows,
  id: bigint
): Promise<Pick<ReadAround, "graveBefore" | "crisisBefore">> {
  const kept = readsHere.get(conversationId);
  if (!kept) return {};
  const before = rows
    .filter((row) => row.direction === "in" && row.id < id)
    .slice(-griefLingersFor)
    .flatMap((row) => kept.get(row.id) ?? []);
  const reads = await Promise.all(
    before.map(
      (read) =>
        new Promise<ReadOn>((resolve) => {
          const late = setTimeout(() => {
            resolve("grave");
          }, triageLimitMs);
          void read
            .catch((): ReadOn => "grave")
            .then((landed) => {
              clearTimeout(late);
              resolve(landed);
              return landed;
            });
        })
    )
  );
  return {
    graveBefore: reads.includes("grave") ? true : undefined,
    crisisBefore: reads.includes("crisis") ? true : undefined,
  };
}

/** Two pieces can land between the one that was read and the one being taken back. */
function refusingCards(rows: TranscriptRows) {
  if (scanForCards(rows.map((row) => row.body).join(" ")).verdict === "card") {
    throw new Error("The pieces read as card details.");
  }
  return rows;
}

/** Nothing to read yet: audio with no words of its own, until it has been heard. */
export function isOnlyAudio(message: InboundMessage) {
  return (
    message.text.trim() === "" &&
    message.attachments.length > 0 &&
    message.attachments.every(
      ({ kind }) => kind === "voice" || kind === "audio"
    )
  );
}

/** A row as `claimBurst` gives it back, or as a sweep finds it. */
interface BurstRow {
  readonly id: bigint;
  readonly body: string;
  readonly attachments?: readonly InboundAttachment[];
  readonly providerMessageId?: string | null;
}

/** Whatever this handler knows about what a burst should get, for the code that runs it. */
export interface BurstReaction {
  /** What triage read for safety, as far as it has by the time this has to go on. */
  readForSafety(rows: readonly BurstRow[]): Promise<SafetyRead>;
  /** Triage has been asked already, so a look at anything new has to be a call of its own. */
  triageStarted(): boolean;
  /** A burst's files are read. If nobody has looked at a picture yet, this starts that. */
  picturesReady(
    files: readonly {
      readonly bytes: Uint8Array;
      readonly mediaType: string;
    }[],
    rows: readonly BurstRow[]
  ): void;
  /** Whether this burst can be left with no words, and no model has to run. */
  staysQuiet(rows: readonly BurstRow[]): Promise<boolean>;
  /** No going back: a model is about to run, on these. */
  wordsAreComing(rows: readonly BurstRow[]): void;
  /** Nothing has promised words, so typing waits until some exist. */
  typingHeld(): boolean;
  /** What we last said, as far as it bears on what a model should make of these. */
  lastSaid(rows: readonly BurstRow[]): Promise<{
    /** All of this is short, and it left them something to answer. */
    readonly answersUs: boolean;
    /** It was a question only they could settle, which these have taken away. */
    readonly questionTaken: boolean;
    /**
     * It asked them to pick between things or for a detail of a step, and these are a short
     * answer to it: the turn runs with tools, with the question in its note (F06, decision KA1).
     */
    readonly ourQuestion?: OurQuestion | undefined;
    /**
     * That question's words for the turn's note, as slot text made where our last message is read
     * (decision PRG165), so the note's data field takes them from the store and from nothing else.
     */
    readonly ourQuestionWords?: SlotText | undefined;
    /**
     * What we last said was a turn's own failure line, whose question offers to try again ("Want
     * me to try again?"), and these answer it: the yes is to that turn's ask (PX19).
     */
    readonly retryAsked?: boolean | undefined;
  }>;
  /** What went on the message, for the turn, so its words do not say the same thing. */
  placed(): ReactionTone | undefined;
  /**
   * The EQ read when the turn's note is built: its own part of triage (SP-A) if it has landed, not only within
   * the race (founder review 2.4), and one still out waited for until `graceMs` past the race at
   * most (EQ79). Past that it is `late`, and the turn is `plain`.
   */
  needsAtNote(graceMs: number): Promise<NeedsState>;
  /** The EQ read once its own part lands or fails, for what holds after the reply. */
  needsLanded(): Promise<NeedsState>;
  /**
   * Whether triage's fifth part read an ask to be shown what this can do, with the message's danger
   * read in as none (scenario 55, S2). False where it was not asked (a closer, or no triage), failed,
   * or said no, and the phrase list under it still reads its own words.
   */
  demoAsked(): Promise<boolean>;
  /** A model is not running. Ends what is showing, and records the turn. */
  closeQuietly(input: {
    readonly turnKey: string;
    readonly conversationId: string;
    readonly market: string;
    readonly channel: string;
  }): Promise<void>;
}

/**
 * What triage made of a burst for safety, as far as anyone can say yet. The outcome is the danger
 * and age reading's: in before the turn went on, still out, failed, or never asked.
 */
export interface SafetyRead {
  readonly reading: SafetyReading;
  readonly outcome: "answered" | "late" | "failed" | "not_asked";
  /**
   * Danger and age if they were late, for what they should still do when they come. It comes to
   * undefined if that reading then failed, so what could matter has a short list instead (LB14).
   */
  readonly later?: Promise<SafetyReading | undefined> | undefined;
  /** What every part read, a stop among it, where the turn went on before all of it landed. */
  readonly rest?: Promise<SafetyReading | undefined> | undefined;
}

/**
 * One part of triage, landed or failed (SP-A): a part that fails costs only what it would have read,
 * as a late one does, and one that was never asked is the same as one that failed.
 */
function settledPart(part: Promise<DecideResult> | undefined) {
  return part === undefined
    ? Promise.resolve(undefined)
    : part.catch((cause: unknown) => {
        logFailure("triage", cause);
        return undefined;
      });
}

/** Whether a message could be worth reading for safety at all. A closer cannot. */
function worthASafetyRead(words: string) {
  return soundsLikeItCouldMatter(words) || mayBeAboutTheirAge(words);
}

/**
 * The safety questions on their own, for a burst nothing asked about: one a sweep recovered, a
 * voice note heard after triage had started, or someone past their ceiling, where it is the one
 * thing allowed to spend, because a referral should not depend on a budget.
 */
export async function askSafetyAlone(input: {
  readonly conversationId: string;
  readonly ctl: Ctl;
  readonly channel: InboundMessage["conversation"]["channel"];
  readonly limitMs: number;
  /** The turn this is for, so its questions are worded from the turn's own view. */
  readonly turnKey?: string | undefined;
}): Promise<SafetyReading | undefined> {
  const { conversationId, ctl, channel } = input;
  const stack = productionComposition.stackFor(ctl.market);
  // The questions' words are the current view of the registry. One this process cannot read
  // fails here as the call would, and the caller reads that as it reads a failed call.
  const prompts = await turnPrompts({
    turnKey: input.turnKey,
    market: ctl.market,
  });
  const rows = refusingCards(
    await recentTranscript(db, conversationId, triageHistoryMessages)
  );
  const result = await stack.llm.decide(
    {
      route: "triage",
      family: "safety",
      // What the person wrote, as the turn's own danger part reads it (GNT1).
      input: dangerInput(transcriptMessages(rows)),
      questions: safetyQuestions(prompts),
      oneJudgment: safetyBundle(prompts, trialsIn(ctl.market)),
      promptCacheKey: triageCacheKey(prompts),
      channel,
      forSafety: true,
    },
    {
      ...withArtifactSet(ctl, prompts),
      signal: AbortSignal.timeout(input.limitMs),
    }
  );
  return readSafety(result, {
    ...crisisReading,
    ...safetyLinesFor(ctl.market),
  });
}

/** Whether a second, narrower question agrees that this is a plain statement of age. */
export async function secondReadingOfAge(input: {
  readonly conversationId: string;
  readonly ctl: Ctl;
  readonly channel: InboundMessage["conversation"]["channel"];
}) {
  const stack = productionComposition.stackFor(input.ctl.market);
  // One registry this process cannot read fails here as the call would: no second reading agrees.
  const prompts = await turnPrompts({ market: input.ctl.market });
  const rows = refusingCards(
    await recentTranscript(db, input.conversationId, triageHistoryMessages)
  );
  const result = await stack.llm.decide(
    {
      route: "triage",
      family: "second_reading",
      input: transcriptMessages(rows),
      questions: ageSecondReading(prompts),
      promptCacheKey: triageCacheKey(prompts),
      channel: input.channel,
      forSafety: true,
    },
    {
      ...withArtifactSet(input.ctl, prompts),
      signal: AbortSignal.timeout(safetyWaitMs),
    }
  );
  return secondReadingAgrees(result);
}

export function startReacting(input: {
  readonly message: InboundMessage;
  readonly conversationId: string;
  readonly storedId: bigint;
  readonly turnKey: string;
  readonly ctl: Ctl;
  readonly stages: TurnStages;
  /** Settles once the first bubble has landed, or never had to. False if it did not. */
  readonly told: Promise<boolean>;
  /**
   * A tap on a button is someone saying what it says, whatever the words look like, and the
   * first thing anyone says gets an answer as well as being told what this is.
   */
  readonly mustAnswer: boolean;
  /** Triage can read this now, and is not waiting on anything else to answer it first. */
  readonly triageNow: boolean;
  /**
   * Past their spend ceiling, nothing that costs money runs, so no words are coming and nothing
   * may say they are. What a list can read still gets its reaction, since that costs nothing.
   */
  readonly atCeiling: boolean;
  /**
   * The read first at triage (the speed design's first round, step S2), where the market's
   * `speculation` is on: who it is for, where they are, and every hold beside danger, which
   * triage's own danger part gives. Left out, triage asks no fifth part and nothing reads ahead.
   */
  readonly readFirst?:
    | {
        readonly userId: string;
        readonly zone?: string | undefined;
        readonly country?: string | null | undefined;
        readonly searchCountry?: string | undefined;
        readonly holds: () => Promise<
          Omit<SpeculationHoldFacts, "danger" | "marketStatus">
        >;
      }
    | undefined;
}) {
  const { message, conversationId, storedId, turnKey, ctl, stages, told } =
    input;
  const { conversation } = message;
  const channel = conversation.channel;
  const stack = productionComposition.stackFor(ctl.market);
  const body = inboundBody(message);
  const hasPicture = message.attachments.some(({ kind }) => kind === "image");
  const tapbacksAsText = stack.channel.entry?.tapbacksAsText;
  const readRow = (row: BurstRow) =>
    readMessage({
      body: row.body,
      attachments: row.attachments ?? [],
      tapbacksAsText,
    });
  const read = input.mustAnswer
    ? ({ kind: "words" } as const)
    : readMessage({ body, attachments: message.attachments, tapbacksAsText });

  // Typing ---------------------------------------------------------------------------

  let typingShown = false;
  /** Typing promises words to someone waiting for them, and that may be nobody here. */
  let someoneWaiting = !input.atCeiling && mightBeWaiting(read);
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelTyping = () => {
    clearTimeout(typingTimer);
    typingTimer = undefined;
  };
  // Never awaited: a person should see this whatever else is slow.
  const showTyping = () => {
    cancelTyping();
    if (typingShown || !someoneWaiting) return;
    typingShown = true;
    void stack.channel
      .showWorking(conversation, "typing", ctl)
      .then(() => stages.mark("typing"))
      .catch((cause: unknown) => {
        logFailure("typing", cause);
      });
  };
  if (read.kind === "words") showTyping();
  else if (read.kind === "short") {
    typingTimer = setTimeout(
      showTyping,
      hasPicture ? pictureTypingHoldMs : typingHoldMs
    );
    typingTimer.unref();
  }

  // The reaction ---------------------------------------------------------------------

  const reactingSince = Date.now();
  /**
   * A reaction reads as a reply to what they just said, and on top of an answer it reads as an
   * afterthought: one landed 7 s late on the phone test, behind the reply. Only one this late
   * could have, so only that asks.
   */
  const stillAhead = async () =>
    Date.now() - reactingSince < mightBeBehindMs ||
    !(await replyLandedSince(db, { conversationId, afterId: storedId }).catch(
      () => false
    ));
  let placed: ReactionTone | WorkReaction | undefined;
  /** What a person has or is about to have on their message. A provider can say no. */
  let showing: ReactionTone | WorkReaction | undefined;
  let landing: Promise<void> = Promise.resolve();
  /** This handler's message went into another's turn, whose row this one never gets. */
  let foldedAway = false;
  /**
   * Tags on this handler's turn (P5): `reacted` with the tone the channel took, which the send reads
   * to take that emoji out of the words (ruling K11), and `reaction_skipped` with why none went. A
   * reaction can land before the turn's row is opened, so a write that finds no row waits for it,
   * and gives up once this message is folded into another's turn or the reaction's limit passes.
   */
  const tagTurnNow = (
    tags: Readonly<Record<string, string>>,
    retryMs: number = tagRetryMs
  ) =>
    (async () => {
      const until = Date.now() + triageLimitMs;
      /* oxlint-disable eslint/no-await-in-loop -- One write, then a wait for the row, then again. */
      for (;;) {
        if (foldedAway || Date.now() > until) return;
        if ((await recordTurnProgress(db, turnKey, { tags })) > 0) return;
        await sleep(retryMs);
      }
      /* oxlint-enable eslint/no-await-in-loop */
    })().catch((cause: unknown) => {
      logFailure("reaction", cause);
    });
  const tagTurn = (tags: Readonly<Record<string, string>>) => {
    void tagTurnNow(tags);
  };
  let skipSaid = false;
  /**
   * Why nothing went on the message, once, as a closed code on the turn and a count (P5): the next live miss
   * says which reason it was. Only where nothing was placed, unless the code is why a
   * placed one never reached them.
   */
  const skip = (code: ReactionSkip, afterPlacing = false) => {
    if (skipSaid || (placed !== undefined && !afterPlacing)) return;
    skipSaid = true;
    tagTurn({ reaction_skipped: code });
    traceMetric("reaction.skipped", 1, {
      market: ctl.market,
      channel,
      reason: code,
    });
  };
  /** The ear on a voice note has given way to what was heard, so it never goes on late (WCR3). */
  let earGivesWay = false;
  /** Whether this handler kept its message, once a burst has closed. An album is one thing. */
  const kept = Promise.withResolvers<boolean>();
  const history = recentTranscript(db, conversationId, triageHistoryMessages);
  // Whoever goes on to read this hears if it failed. Nobody may read it at all.
  history.catch(() => undefined);
  /** What triage read on the two they sent before this, where it was read here (K15). */
  const readBefore = () =>
    history.then(
      (rows) => readsBefore(conversationId, rows, storedId),
      (): Awaited<ReturnType<typeof readsBefore>> => ({})
    );
  /**
   * One reaction per message, on the message, and never ahead of the first bubble. A heart on grief
   * still goes once a fast reply has landed (`grief`, P5): it is not an afterthought there, and it
   * was lost behind a 3.2 s reply at the final check. Every other tone stays ahead of the reply.
   */
  const put = (
    fitting: ReactionTone | WorkReaction | undefined,
    on: MessageRef,
    waitFor: Promise<boolean> = told,
    grief = false
  ) => {
    if (!fitting || placed) return;
    /** Its `reacted` tag, once written (KG6). */
    let ahead: Promise<void> = Promise.resolve();
    /** The channel did not take it: a reply from here on keeps its own emoji (KG6). */
    const withdraw = () => {
      if (!toneSchema.safeParse(fitting).success) return;
      void ahead.then(() => tagTurnNow({ reacted: notReacted }));
    };
    placed = fitting;
    showing = fitting;
    landing = (async () => {
      const [landed, wanted] = await Promise.all([told, waitFor]);
      const dropped: ReactionSkip | "ours_elsewhere" | undefined = !wanted
        ? "ours_elsewhere"
        : !landed
          ? "not_told"
          : fitting === "listening" && earGivesWay
            ? "ours_elsewhere"
            : !grief && !(await stillAhead())
              ? "behind_reply"
              : undefined;
      const tone = toneSchema.safeParse(fitting);
      // The tag goes on before the channel is asked, so a reply written during the Bot API's
      // round trip already leaves the emoji out (K11). Written after it, as until KG6, a reply
      // made in those 300 ms or so said the party twice (the gate's e2e-reactions, S22).
      if (dropped === undefined && tone.success) {
        ahead = tagTurnNow({ reacted: tone.data }, tagAheadRetryMs);
        await Promise.race([ahead, sleep(tagAheadMs)]);
      }
      const outcome =
        dropped === undefined
          ? await stack.channel
              .acknowledge(conversation, on, fitting, ctl)
              .catch((cause: unknown) => {
                withdraw();
                throw cause;
              })
          : undefined;
      if (outcome?.mode === "native" || outcome?.mode === "degraded") {
        stages.mark("reaction");
        return;
      }
      showing = undefined;
      if (dropped === undefined) withdraw();
      if (dropped !== "ours_elsewhere") skip(dropped ?? "refused", true);
    })().catch((cause: unknown) => {
      showing = undefined;
      skip("refused", true);
      logFailure("reaction", cause);
    });
  };
  /**
   * `danger` is this message's own danger read, where the triage path has it: a heart on grave news,
   * and on the thanks after it, goes only where it came back "none" (ruling R13, decision SX27).
   * Left out, as on a picture, nothing goes on or after grave words (fail closed).
   */
  const place = (
    tone: ReactionTone | undefined,
    on: MessageRef,
    said: string,
    around: Surround,
    waitFor?: Promise<boolean>,
    danger?: ReadAround
  ) => {
    const fitted = fitAround(tone, said, around, danger);
    if (fitted.tone) put(fitted.tone, on, waitFor);
    else skip(fitted.skipped);
  };

  /**
   * The ear on a voice note, once its words are heard (F11, decision WCR3): off on death or danger,
   * swapped for a tone that fits, or left. Its own path, because `put` keeps one per message.
   */
  const afterHeard = (
    verdict: TriageVerdict,
    said: string,
    around: Surround,
    on: MessageRef
  ) => {
    if (placed !== "listening" || earGivesWay) return;
    const next = around.graveSince
      ? "off"
      : afterTheEar({
          heard: said,
          earlier: around.earlier,
          tone: verdict.reaction,
          danger: verdict.safety?.danger,
        });
    if (next === "stays") return;
    earGivesWay = true;
    const before = landing;
    landing = (async () => {
      await before;
      if (next === "off") {
        if (showing !== "listening") return;
        showing = undefined;
        await stack.channel.react(conversation, on, "listening", "remove", ctl);
        return;
      }
      placed = next;
      const outcome =
        (await told) && (await stillAhead())
          ? await stack.channel.acknowledge(conversation, on, next, ctl)
          : undefined;
      if (outcome?.mode === "native" || outcome?.mode === "degraded") {
        showing = next;
        stages.mark("reaction");
      }
    })().catch((cause: unknown) => {
      logFailure("reaction", cause);
    });
  };

  // A file takes a moment before there is anything to say, so this says it landed, with no
  // model and before any answer exists. A voice note gets the ear where it can come off again.
  // Past a ceiling, nothing promises words.
  const landsAsVoice = message.attachments.some(({ kind }) => kind === "voice");
  if (!input.atCeiling && message.attachments.length > 0) {
    void (async () => {
      const canTakeBack = landsAsVoice
        ? (await stack.channel.capabilities(conversation, ctl)).reaction.remove
        : false;
      const onLanding = reactionOnLanding(
        { attachments: message.attachments },
        canTakeBack
      );
      if (!onLanding) return;
      const around = reactionSurround(await history, storedId);
      put(
        around.graveSince
          ? undefined
          : fittingWorkReaction(onLanding, body, around.earlier),
        message.message
      );
    })().catch((cause: unknown) => {
      logFailure("landing reaction", cause);
    });
  }

  // Triage ---------------------------------------------------------------------------

  /**
   * With a reading off trial here, that one asked of whoever was measured on it, on a call of its
   * own. The route does not wait for that second call.
   */
  const filledIn = async (
    safety: SafetyReading | undefined,
    dangerFailed: boolean
  ) => {
    // Danger has a request of its own (GNT1): where that one failed it is asked once more, on
    // either wording, so it fails closed. A bare "none" is not a failure (RT5), and age is filled
    // in only where Jev left it out, as before.
    if (!safety) return safety;
    const askAgain =
      (safety.oneJudgment === true &&
        (safety.danger === undefined || safety.age === undefined)) ||
      (dangerFailed && safety.danger === undefined);
    if (!askAgain) return safety;
    const alone = await askSafetyAlone({
      conversationId,
      ctl,
      channel,
      limitMs: safetyWaitMs,
      turnKey,
    });
    return {
      ...safety,
      danger: safety.danger ?? alone?.danger,
      age: safety.age ?? alone?.age,
    };
  };

  /** What came of the read first at triage, once triage has asked for one (S2). */
  let firstReadNow: Promise<FirstRead> | undefined;
  /** Whether the fifth part read an ask to be shown, once triage has asked it (S2). */
  let demoAskedNow: Promise<boolean> | undefined;
  /**
   * "Looking" where the read first at triage has started by now (the speed design's (g1), step S2),
   * else nothing: a read on its way says something is being looked at. It starts only with danger
   * read as none, and goes through the same fit as any work reaction, never on grave news.
   */
  const readingAhead = async (): Promise<WorkReaction | undefined> => {
    if (firstReadNow === undefined) return undefined;
    const started = await Promise.race([
      firstReadNow.then((first) => first.outcome === "started"),
      sleep(firstReadReactionWaitMs).then(() => false),
    ]);
    return started ? "looking" : undefined;
  };

  /**
   * The tone this message gets once its danger read is in (P5), the read the turn records: filled in
   * where the first answer left it out, so a heart is never decided on a read that was still to
   * come, and none goes without one (R13). The heart on grave news comes from the grave reading on
   * every wording. `early` is the grief heart alone, placed once the part carrying the grave reading
   * has landed, without waiting for the rest of triage.
   */
  const reactTo = async (
    verdict: TriageVerdict,
    said: string,
    around: Surround,
    danger: Promise<SafetyReading["danger"]>,
    early = false
  ) => {
    const reading = await danger;
    const decided = reactionAfterRead(verdict, reading);
    const fitted: ToneOrSkip =
      decided.tone === undefined
        ? decided
        : fitAround(decided.tone, said, around, {
            dangerClear: reading === "none",
            graveRead: readsGrave(verdict),
            ...(await readBefore()),
          });
    const grief = verdict.griefHeart === true && fitted.tone === "grief";
    if (early) {
      if (grief) put(fitted.tone, message.message, told, true);
      return;
    }
    if (fitted.tone) {
      put(fitted.tone, message.message, told, grief);
      return;
    }
    const work = around.graveSince
      ? undefined
      : fittingWorkReaction(
          landedReaction(read, verdict.workReaction ?? (await readingAhead())),
          said,
          around.earlier
        );
    if (work) put(work, message.message);
    else skip(fitted.skipped);
  };

  let triage:
    | {
        /**
         * Every part, read together, once each has landed or failed (SP-A, ruling R1). What reacts,
         * and what safety reads: a word-list turn waits for this, never for one part alone.
         */
        readonly started: Promise<TriageVerdict>;
        /** The half a turn waits for, read alone (decision SP8). */
        readonly firstHalf: Promise<TriageVerdict>;
        /**
         * Whose reading that half was, where it came back: Jev's table answers `oneJudgment`, and
         * anything else is Decisions (ROUTE-READ's `kind`; DC-DRIFT-ALARM, decision SQ5).
         */
        readonly readBy: Promise<"jev" | "decisions" | undefined>;
        readonly startedAt: number;
        /** Danger and age from the first half, filled in where it left either out, asked once. */
        readonly filled: () => Promise<SafetyReading | undefined>;
        /** What came of the read first at triage, once it started or did not (S2). */
        readonly firstRead: Promise<FirstRead>;
      }
    | undefined;
  const beginTriage = () => {
    if (triage) return triage;
    const startedAt = stages.mark("triage_started");
    const rowsRead = history
      .then(refusingCards)
      // Read again, because a voice note's words are only on record once it has been heard.
      .then((rows) =>
        read.kind === "words" && isOnlyAudio(message)
          ? recentTranscript(db, conversationId, triageHistoryMessages).then(
              refusingCards
            )
          : rows
      );
    const trials = trialsIn(ctl.market);
    // The questions' words are the turn's view of the prompt registry, read once for every part. A
    // registry this process cannot read fails each part as a failed call does, so the turn goes on
    // what its lists read, as it does when triage is late.
    const promptsRead = Promise.resolve().then(() =>
      turnPrompts({ turnKey, market: ctl.market })
    );
    // Three requests at once, so the one a turn waits for is small and comes back sooner, and the
    // note waits only for the EQ read's own (SP-A, decision SPB2, amending SP8).
    const ask = (
      worded: (prompts: RegistryView) => {
        readonly questions: readonly DecideQuestion[];
        readonly oneJudgment: readonly DecideQuestion[] | undefined;
      },
      ready: Promise<unknown> = rowsRead,
      shown: (messages: readonly LlmMessage[]) => readonly LlmMessage[] = (
        messages
      ) => messages
    ) =>
      Promise.all([rowsRead, ready, promptsRead]).then(([rows, , prompts]) => {
        const { questions, oneJudgment } = worded(prompts);
        return stack.llm.decide(
          {
            route: "triage",
            family: "message",
            input: shown(transcriptMessages(rows)),
            questions,
            oneJudgment,
            promptCacheKey: triageCacheKey(prompts),
            channel,
          },
          {
            ...withArtifactSet(ctl, prompts),
            signal: AbortSignal.timeout(triageLimitMs),
          }
        );
      });
    // The part a turn waits for goes as two requests at once: the danger questions read what the
    // person wrote, with only what a short reply of theirs could be answering of ours (GNT1).
    const first = ask((prompts) => firstParts(prompts, trials).conversation);
    const dangerPart = settledPart(
      ask(
        (prompts) => firstParts(prompts, trials).danger,
        rowsRead,
        dangerInput
      )
    );
    // The rest: the reaction, a plain search, what they ask of us and a stop. It starts with the
    // first, since nothing in it waits on what we last sent.
    const rest = ask((prompts) => ({
      questions: restTriageQuestions(prompts),
      oneJudgment: restMessageBundle(prompts, trials),
    }));
    // Whether to ask about an objection is known only from what we last sent, read beside the
    // transcript, and only the EQ read waits on it. With the EQ read off there is no EQ part.
    const asking: Promise<EqAsking> = trials.eq
      ? followUpWasLast(conversationId).then(
          (followUpLast) => ({ followUpLast }),
          (cause: unknown) => {
            logFailure("follow-up read", cause);
            return {};
          }
        )
      : Promise.resolve({});
    const eqPart = trials.eq
      ? asking.then((eq) =>
          ask((prompts) => ({
            questions: eqReadQuestions(prompts, trials, eq),
            oneJudgment: eqReadBundle(prompts, trials, eq),
          }))
        )
      : undefined;
    // Read below once the first part is in. Failing before then is no one's to report.
    rest.catch(() => undefined);
    eqPart?.catch(() => undefined);
    void eqPart
      ?.then(() => stages.mark("triage_eq_done"))
      .catch(() => undefined);
    // The reply's shape, from the EQ part alone where the EQ read is on; and in any case whether the
    // message carried grave news, for the warmth hold once it lands (EQ19): with the EQ read off,
    // those Nouls are in the rest.
    needsAsked = trials.eq === true;
    laterNeeds = (eqPart ?? rest).then(
      (result): NeedsState => {
        const landed: NeedsState = {
          outcome: "answered",
          needs: trials.eq
            ? readNeeds(result.answers)
            : readGraveNews(result.answers),
        };
        if (trials.eq) needsIn = landed;
        return landed;
      },
      (): NeedsState => {
        const failed: NeedsState = { outcome: "failed" };
        if (trials.eq) needsIn = failed;
        return failed;
      }
    );
    /** The verdict on these answers, with the parts in the other wording read in theirs (SXR39). */
    const verdictOf = async (result: DecideResult, apart?: DecideResult) => {
      const [rows, danger] = await Promise.all([rowsRead, dangerPart]);
      const own = rows.findLast(
        (row) => row.direction === "in" && row.id === storedId
      );
      const said = own?.body ?? body;
      const interpreted = interpretTriage(
        result,
        {
          ...crisisReading,
          ...safetyLinesFor(ctl.market),
        },
        danger,
        apart
      );
      // Words they passed on can claim anything, so they take the safe route, whatever a
      // model made of them, and nothing a model read in them says what they want.
      const verdict = isForwardedBody(said)
        ? forwardedVerdict(interpreted, ownWordsOfBody(said) !== "")
        : interpreted;
      return { verdict, said, rows };
    };
    const firstHalf = first.then(async (result) => {
      const { verdict } = await verdictOf(result);
      return verdict;
    });
    let filledRead: Promise<SafetyReading | undefined> | undefined;
    const filled = () => {
      if (filledRead) return filledRead;
      filledRead = Promise.all([firstHalf, dangerPart]).then(
        ([verdict, danger]) => filledIn(verdict.safety, danger === undefined)
      );
      // Whoever reads it hears if it failed, and a turn can go on before anyone does.
      filledRead.catch(() => undefined);
      return filledRead;
    };
    /** The danger read a reaction is decided on: filled in, or the whole's own where that failed. */
    const dangerOf = (verdict: TriageVerdict) =>
      filled().then(
        (reading) => reading?.danger ?? verdict.safety?.danger,
        () => verdict.safety?.danger
      );
    // Triage's fifth part, a request of its own beside the four, outside the route eval's label
    // (decisions SXS2-S2-1 and SXS2-S2-9), so no part a turn waits for grows and a triage pass
    // still speaks for the questions it was taken on (RT2): asked only where reading ahead is on,
    // and never on a closer, it asks for the read the message needs first, for each kind that is
    // on, and whether they want to be shown what this can do (scenario 55). It is never joined to
    // the four, so it decides nothing about the route, a reaction or safety; each of its readings
    // waits for the danger part, and holds to it.
    const readFirst = input.readFirst;
    const subject = ctl.correlationHash;
    // A message that only closes things ("ok", "thanks") asks for nothing, so no part is asked.
    const closes = read.kind === "closer";
    const kindsOn: readonly FirstReadKind[] =
      readFirst === undefined || closes ? [] : firstReadKindsOn();
    const fifth =
      closes || readFirst === undefined
        ? undefined
        : ask((prompts) => fifthPart(prompts, kindsOn));
    fifth?.catch(() => undefined);
    /** The message's danger read once its part is in, or nothing where nobody gave one. */
    const dangerRead = () =>
      filled().then(
        (reading) => reading?.danger,
        () => undefined
      );
    // The danger read is waited for only where the part said yes, so no other message's safety
    // read is asked for any sooner than it was. Words passed on can claim anything, so nothing read
    // in them says what they want (`forwardedVerdict`), an ask to be shown included.
    const passedOn = message.forwarded === true || isForwardedBody(body);
    demoAskedNow =
      fifth === undefined || passedOn
        ? Promise.resolve(false)
        : fifth.then(
            async (result) =>
              asksForDemoIn(result, "none") &&
              asksForDemoIn(result, await dangerRead()),
            () => false
          );
    const firstRead: Promise<FirstRead> =
      fifth === undefined ||
      kindsOn.length === 0 ||
      readFirst === undefined ||
      subject === undefined
        ? Promise.resolve({ outcome: "none" })
        : (async (): Promise<FirstRead> => {
            const result = await fifth.catch(() => undefined);
            if (result === undefined) return { outcome: "none" };
            const named = firstReadOf(result, kindsOn);
            // What the part named likeliest, by its chance's band, for the calibration a release
            // reads (the design's `triage.first_read`; the S2 cold check found it unbuilt).
            traceMetric("triage.first_read", 1, {
              market: ctl.market,
              kind: named?.kind ?? "none",
              band: chanceBandOf(named?.chance ?? 0),
            });
            if (named === undefined) return { outcome: "none" };
            // A danger read nobody gave is late, and one that was not none is flagged: both hold.
            const danger = dangerHoldOf(await dangerRead());
            return readFirstAtTriage({
              market: ctl.market,
              subject,
              userId: readFirst.userId,
              turnKey,
              ctl,
              named,
              danger,
              holds: readFirst.holds,
              message: {
                body,
                attachments: message.attachments,
                zone: readFirst.zone,
                country: readFirst.country,
                searchCountry: readFirst.searchCountry,
                now: Date.now(),
              },
              stages,
            });
          })().catch((cause: unknown): FirstRead => {
            logFailure("read ahead", cause);
            return { outcome: "none" };
          });
    firstReadNow = firstRead;
    const reactsToWords = !hasPicture && read.kind !== "closer";
    // The grief heart, once the part that carries the grave reading has landed beside the first: the
    // EQ part where the EQ read is on, else the rest. A voice note keeps its ear until it is heard.
    if (reactsToWords && !landsAsVoice) {
      void Promise.all([first, eqPart ?? rest])
        .then(async ([raced, part]) => {
          const { verdict, said, rows } = await verdictOf(
            joinedTriage(raced, [part]) ?? raced,
            apartTriage(raced, [part])
          );
          return verdict.griefHeart
            ? reactTo(
                verdict,
                said,
                reactionSurround(rows, storedId),
                dangerOf(verdict),
                true
              )
            : undefined;
        })
        .catch(() => undefined);
    }
    // A part that fails costs only what it would have read, as a late one does. This resolves only
    // once every part has landed or failed (ruling R1), so nothing that reads the whole, the
    // safety read of a word-list turn above all, goes on with only some of it.
    const started = first.then(async (raced) => {
      const landed = await Promise.all([
        settledPart(eqPart),
        settledPart(rest),
      ]);
      const parts = landed.filter(
        (part): part is DecideResult => part !== undefined
      );
      const whole =
        parts.length > 0 ? (joinedTriage(raced, parts) ?? raced) : raced;
      // A part that failed over comes back in the other wording, and is read in its own: a stop
      // or a sincere question there still counts, and so does what only it asked (SXR39).
      const { verdict, said, rows } = await verdictOf(
        whole,
        apartTriage(raced, parts)
      );
      // A picture is answered for by a look at the picture, not at a note saying it came,
      // and what closes things has had all the reaction it is going to get.
      if (reactsToWords) {
        const around = reactionSurround(rows, storedId);
        if (landsAsVoice) afterHeard(verdict, said, around, message.message);
        // Not waited for: the verdict goes on to the route, and the reaction once its read is in.
        void reactTo(verdict, said, around, dangerOf(verdict)).catch(
          (cause: unknown) => {
            logFailure("reaction read", cause);
          }
        );
        if (!verdict.noWords) showTyping();
      }
      return verdict;
    });
    // What this message was read as, for the reactions on the two after it (K15).
    noteRead(
      conversationId,
      storedId,
      started.then(
        async (verdict): Promise<ReadOn> => {
          const danger = await dangerOf(verdict);
          if (danger !== undefined && danger !== "none") return "crisis";
          return readsGrave(verdict) ? "grave" : undefined;
        },
        (): ReadOn => "grave"
      )
    );
    void started
      .then(() => stages.mark("triage_done"))
      .catch((cause: unknown) => {
        logFailure("triage", cause);
        // With no answer, a model is what comes next.
        showTyping();
      });
    void firstHalf
      .then(() => stages.mark("triage_first_done"))
      .catch(() => undefined);
    const readBy = first.then(
      (result) =>
        result.asked === "one_judgment"
          ? ("jev" as const)
          : ("decisions" as const),
      () => undefined
    );
    triage = { started, firstHalf, readBy, startedAt, filled, firstRead };
    return triage;
  };

  // The EQ read, from the half nothing waits for: whether it was asked, and what it came to.
  let needsAsked = false;
  let needsIn: NeedsState | undefined;
  let laterNeeds: Promise<NeedsState> | undefined;

  let raced:
    | Promise<{
        readonly verdict: TriageVerdict;
        readonly outcome: "answered" | "first_half" | "failed" | "late";
      }>
    | undefined;
  /**
   * The verdict if it arrives in time, the safe route if not. With only the half a turn waits for
   * in by then, that half alone, and the rest still reacts when it lands.
   */
  const raceTriage = () => {
    const { started, firstHalf, startedAt } = beginTriage();
    raced ??= (async () => {
      const safe: TriageVerdict = { route: safeTurnRoute };
      let halfIn: TriageVerdict | undefined;
      void firstHalf.then(
        (verdict) => {
          halfIn = verdict;
          return verdict;
        },
        () => undefined
      );
      const answered = started.then(
        (verdict) => ({ verdict, outcome: "answered" as const }),
        () => ({ verdict: safe, outcome: "failed" as const })
      );
      const late = sleep(
        Math.max(0, startedAt + triageRaceMs - Date.now())
      ).then(() =>
        halfIn
          ? { verdict: halfIn, outcome: "first_half" as const }
          : { verdict: safe, outcome: "late" as const }
      );
      const winner = await Promise.race([answered, late]);
      stages.mark("triage_race");
      return winner;
    })();
    return raced;
  };

  // A picture ------------------------------------------------------------------------

  let look: Promise<PictureVerdict | undefined> | undefined;
  const lookAt = (
    readBytes: () => Promise<Uint8Array | undefined>,
    target: {
      readonly id: bigint;
      readonly body: string;
      readonly attachments: readonly InboundAttachment[];
      readonly on: MessageRef;
    }
  ) => {
    stages.mark("glance_started");
    look = (async () => {
      const bytes = await readBytes();
      const image = bytes && (await glanceAt(bytes, stack.media, ctl));
      if (!image) {
        // Whatever gets read for the turn itself can still have a look.
        look = undefined;
        return undefined;
      }
      const rows = refusingCards(await history);
      // The turn's view of the registry words the look; one this process cannot read fails the
      // look as a failed call does, and the turn reads the picture without it.
      const prompts = await turnPrompts({ turnKey, market: ctl.market });
      const result = await stack.llm.decide(
        {
          route: "triage",
          family: "picture",
          input: pictureInput({
            history: transcriptMessages(
              rows.filter((row) => row.id !== target.id)
            ),
            words: wordsOfBody(target.body, target.attachments),
            image,
          }),
          questions: pictureQuestions(prompts),
          oneJudgment: pictureBundle(
            prompts,
            wordsOfBody(target.body, target.attachments)
          ),
          // Words and pictures ask under one key. A key that answers quickly does so for both, and
          // there are too few pictures for them to find a quick one alone. See decision RX10.
          promptCacheKey: triageCacheKey(prompts),
          channel,
        },
        {
          ...withArtifactSet(ctl, prompts),
          signal: AbortSignal.timeout(triageLimitMs),
        }
      );
      const verdict = interpretPicture(result);
      place(
        verdict.reaction,
        target.on,
        target.body,
        reactionSurround(rows, target.id),
        kept.promise
      );
      if (!verdict.noWords) showTyping();
      stages.mark("glance_done");
      return verdict;
    })().catch((cause: unknown) => {
      logFailure("picture", cause);
      look = undefined;
      return undefined;
    });
    return look;
  };

  // Started beside the burst window. A smaller copy costs far less than the file, and leaves
  // the file unread, so nothing about reading it once or holding it back changes.
  const previewOf = message.attachments.find(
    ({ kind, preview, readOnce }) => kind === "image" && preview && !readOnce
  );
  if (!input.atCeiling && previewOf?.preview && stack.channel.fetchAttachment) {
    const reference = previewOf.preview;
    // Where a picture's words are read here for a card before a model sees it, no smaller copy
    // goes ahead of that read: the look waits for `picturesReady`, after it (MY1, A2B12). A
    // reader that cannot be asked about counts as there.
    void (async () => {
      const readFirst = await pictureReaderFor(stack, ctl).then(
        (scans) => scans !== undefined,
        () => true
      );
      if (readFirst || look) return;
      void lookAt(
        () =>
          (
            stack.channel.fetchAttachment?.(
              conversation,
              { ...previewOf, reference },
              ctl
            ) ?? Promise.resolve(undefined)
          ).then((fetched) => fetched?.bytes),
        {
          id: storedId,
          body,
          attachments: message.attachments,
          on: message.message,
        }
      );
    })();
  }

  /** The look, if it says something in time. A burst that is ready does not wait for long. */
  const lookInTime = async () => {
    if (!look) return undefined;
    const running = look;
    const verdict = await Promise.race([
      running,
      sleep(pictureRaceMs).then(() => undefined),
    ]);
    // When the burst stopped waiting, as `triage_race` is for triage: a look done after this was
    // late, and the model that ran was meant to, which the turn's record can then tell (PQ2).
    stages.mark("glance_race");
    return verdict;
  };

  // Whether silence is safe ------------------------------------------------------------

  const silenceIsSafe = async (
    reads: readonly InboundRead[],
    /** Triage read it, sure, as answering no question of ours (F11, decision CNV1). */
    typedNothing = false
  ) => {
    const [state, backlog, notice] = await Promise.all([
      quietTurnState(db, { conversationId, turnKey }),
      conversationBacklog(db, { conversationId, turnKey }),
      noticeDue(conversationId),
    ]);
    // A turn waiting on their answer counts as unanswered, and a thank-you has nothing to add to it.
    const answersNothing =
      typedNothing || reads.every((one) => !couldAnswerUs(one));
    return mayStayQuiet({
      dailyNoticeDue: notice?.kind === "daily",
      turnOpen: state.turnOpen,
      waitingOnThem: state.waitingOnThem,
      answersNothing,
      somethingUnanswered:
        state.otherMessageWaiting ||
        (backlog.unansweredEarlier && !state.waitingOnThem),
      lastOutbound: state.lastOutbound,
    });
  };

  // Started now -----------------------------------------------------------------------

  if (read.kind === "closer") {
    // Nothing to ask a model. Whether silence holds can change in a burst, so this asks again
    // once the burst is claimed, and this first read is so an answer does not start late.
    void (async () => {
      const around = reactionSurround(await history, storedId);
      // A thank-you after grave news gets a danger read of its own, of it with the grave line in
      // front of it, and its heart only where that read came back none (ruling K5). Grave news is
      // grave words, or what triage read on the two before it here (K15). After a danger read that
      // was not none nothing goes, so no read is asked; past a ceiling nothing that costs runs, so
      // nothing goes (fail closed).
      const before = await readBefore();
      const afterGrave =
        read.reaction === "thanks" &&
        before.crisisBefore !== true &&
        (before.graveBefore === true ||
          around.earlier.slice(-griefLingersFor).some(isGrave));
      const dangerClear =
        afterGrave && !input.atCeiling
          ? await beginTriage()
              .filled()
              .then(
                (reading) => reading?.danger === "none",
                () => false
              )
          : undefined;
      place(read.reaction, message.message, body, around, undefined, {
        dangerClear,
        ...before,
      });
    })().catch((cause: unknown) => {
      logFailure("reaction read", cause);
    });
    if (!input.atCeiling) {
      void (async () => {
        if (!(await silenceIsSafe([read]))) {
          showTyping();
          beginTriage();
        }
      })().catch((cause: unknown) => {
        logFailure("quiet read", cause);
        showTyping();
      });
    }
  } else if (input.triageNow && !isOnlyAudio(message) && !input.atCeiling) {
    // Alongside the burst window, unless there is nothing to read yet: a voice note has no
    // words until it has been heard, and triage with no words is only a guess.
    beginTriage();
  }

  // What triage read for safety ---------------------------------------------------------

  /**
   * Danger and age, from the half of triage that asks them (decision SP8), read alone. The later
   * half asks neither, so nothing about them waits for it. The reaction reads the same one (P5).
   */
  const halfReading = () => beginTriage().filled();
  let wholeRead: Promise<SafetyReading | undefined> | undefined;
  /** What the message's bundle read once both halves are in: a stop, and a sincere question, too. */
  const wholeReading = () =>
    (wholeRead ??= beginTriage().started.then(async ({ safety }) => {
      const half = await halfReading();
      if (safety === undefined) return half;
      return {
        ...safety,
        danger: half?.danger ?? safety.danger,
        age: half?.age ?? safety.age,
      };
    }));

  /**
   * As far as it has read by the time this burst has to go on. A burst of closers has nothing to
   * read, and neither does someone past their ceiling with no word in it that could matter.
   */
  const readForSafety = async (
    rows: readonly BurstRow[]
  ): Promise<SafetyRead> => {
    const reads = rows.map(readRow);
    if (reads.every(({ kind }) => kind === "closer")) {
      return { reading: {}, outcome: "not_asked" };
    }
    const words = rows.map((row) => row.body).join("\n");
    if (input.atCeiling) {
      if (!worthASafetyRead(words))
        return { reading: {}, outcome: "not_asked" };
      const reading = await askSafetyAlone({
        conversationId,
        ctl,
        channel,
        limitMs: safetyWaitMs,
        turnKey,
      }).catch((cause: unknown) => {
        logFailure("safety read", cause);
        return undefined;
      });
      return reading
        ? { reading, outcome: "answered" }
        : { reading: {}, outcome: "failed" };
    }
    const { startedAt } = beginTriage();
    const worth = worthASafetyRead(words);
    const half = halfReading();
    const whole = wholeReading();
    const by = <T>(reading: Promise<T>, ms: number) =>
      Promise.race([
        reading.then(
          (value) => ({ value }),
          () => "failed" as const
        ),
        sleep(Math.max(0, startedAt + ms - Date.now())).then(
          () => "late" as const
        ),
      ]);
    // Both halves read together, as they always were, when both are in by the turn's own race.
    const joined = await by(whole, worth ? safetyWaitMs : triageRaceMs);
    if (joined === "failed") return { reading: {}, outcome: "failed" };
    if (joined !== "late") {
      return { reading: joined.value ?? {}, outcome: "answered" };
    }
    // What every part reads, for when all of it lands. A stop is still a stop then.
    const rest = whole.catch(() => undefined);
    // Danger and age on their own, a little longer: the half that asks them is usually in by
    // then, and a referral that has to come first should not miss the turn by a few ms.
    const alone = await by(half, worth ? safetyWaitMs : safetyRaceMs);
    if (alone === "failed") return { reading: {}, outcome: "failed" };
    if (alone !== "late") {
      return { reading: alone.value ?? {}, outcome: "answered", rest };
    }
    return {
      reading: {},
      outcome: "late",
      // A reading that came back with nothing in it is still a reading, and one that failed is
      // not: then the short list stands in for it (LB14).
      later: half.then(
        (reading) => reading ?? {},
        () => undefined
      ),
      rest,
    };
  };

  const burst: BurstReaction = {
    readForSafety,
    triageStarted: () => triage !== undefined,

    picturesReady(files, rows) {
      if (look) return;
      const image = files.findLast(({ mediaType }) =>
        mediaType.startsWith("image/")
      );
      const row = rows.findLast((candidate) =>
        (candidate.attachments ?? []).some(({ kind }) => kind === "image")
      );
      if (!image || !row) return;
      void lookAt(() => Promise.resolve(image.bytes), {
        id: row.id,
        body: row.body,
        attachments: row.attachments ?? [],
        on: {
          conversation,
          messageId: row.providerMessageId ?? message.message.messageId,
        },
      });
    },

    async staysQuiet(rows) {
      if (input.mustAnswer) return false;
      const reads = rows.map(readRow);
      if (!burstCouldStayQuiet(reads)) return false;
      const carriesPicture = rows.some((row) =>
        (row.attachments ?? []).some(({ kind }) => kind === "image")
      );
      // "oh wow that's wild" on a question still open: a confident no to words and to answering
      // us leaves the question theirs, as a thank-you does (F11, decision CNV1).
      let typedNothing = false;
      const noWords = carriesPicture
        ? (await lookInTime())?.noWords === true
        : reads.every(({ kind }) => kind === "closer") ||
          (await raceTriage().then(({ verdict }) => {
            typedNothing = verdict.answersNothing === true;
            return verdict.noWords === true;
          }));
      if (!noWords) return false;
      return silenceIsSafe(reads, typedNothing).catch((cause: unknown) => {
        logFailure("quiet read", cause);
        return false;
      });
    },

    wordsAreComing(rows) {
      someoneWaiting =
        input.mustAnswer || rows.some((row) => mightBeWaiting(readRow(row)));
      showTyping();
    },

    typingHeld: () => !typingShown,

    async lastSaid(rows) {
      // An aside and our reply to it are stepped over, back to what we asked (F32, CNV2).
      const lastOutbound = await askedOutbound(db, {
        conversationId,
        lookBack: askedQuestion.lookBackMessages,
      });
      // The checks read a copy of our message, so nothing here writes the words its question's
      // slot text is made of below (PRG168).
      const outbound = structuredClone(lastOutbound);
      const ourQuestion = input.mustAnswer
        ? undefined
        : answersOurQuestion({
            lastOutbound: outbound,
            rows: rows.map((row) => ({
              body: row.body,
              attachments: row.attachments ?? [],
            })),
          });
      // The question as our last message put it, cut to fit a note: what `answersOurQuestion` hands
      // back once these answer it, made slot text here, where that message is read (PRG165).
      const asked =
        lastOutbound === undefined ? undefined : ourQuestionOf(lastOutbound);
      return {
        answersUs:
          !input.mustAnswer &&
          outbound !== undefined &&
          rows.map(readRow).every(couldAnswerUs) &&
          lastMessageAsked(outbound),
        questionTaken: lastOutbound?.idempotencyKey?.includes(":ask:") === true,
        ourQuestion,
        ourQuestionWords:
          ourQuestion === undefined || asked === undefined
            ? undefined
            : slotFromStore(asked.text),
        // The line a turn ends on when it failed or came to nothing is keyed `<turn>:failure`
        // (`apologize`): its question offers to try that turn's ask again, and nothing else.
        retryAsked:
          ourQuestion !== undefined &&
          lastOutbound?.idempotencyKey?.endsWith(":failure") === true,
      };
    },

    async needsAtNote(graceMs) {
      if (needsIn !== undefined) return needsIn;
      if (!needsAsked || laterNeeds === undefined || triage === undefined) {
        return needsAsked ? { outcome: "late" } : { outcome: "not_asked" };
      }
      const left = triage.startedAt + triageRaceMs + graceMs - Date.now();
      if (left <= 0) return { outcome: "late" };
      return Promise.race([
        laterNeeds,
        sleep(left).then((): NeedsState => ({ outcome: "late" })),
      ]);
    },

    needsLanded: () => laterNeeds ?? Promise.resolve({ outcome: "not_asked" }),

    demoAsked: () => demoAskedNow ?? Promise.resolve(false),

    // A reaction a turn could say again in words. One that says it landed is nothing to repeat.
    placed: () =>
      reactionTones.some((tone) => tone === showing)
        ? toneSchema.parse(showing)
        : undefined,

    async closeQuietly(close) {
      cancelTyping();
      if (typingShown) {
        void stack.channel
          .stopWorking(conversation, ctl)
          .catch((cause: unknown) => {
            logFailure("typing stop", cause);
          });
      }
      const labels = { market: close.market, channel: close.channel };
      await markBurstQuiet(db, close.turnKey);
      await recordQuietTurn(db, {
        turnKey: close.turnKey,
        conversationId: close.conversationId,
        market: close.market,
        stages: stages.attach(close.turnKey),
        tags: showing
          ? { route: "none", quiet: "1", reacted: showing }
          : { route: "none", quiet: "1" },
      });
      // The reaction is the whole answer, so its time is what a person felt.
      await history.catch(() => undefined);
      await landing;
      const recorded = stages.attach(close.turnKey);
      await recordTurnProgress(db, close.turnKey, { stages: recorded }).catch(
        (cause: unknown) => {
          logFailure("trace", cause);
        }
      );
      for (const metric of turnMetricsOf({
        stages: recorded,
        kind: "tool_free",
        labels,
      })) {
        traceMetric(metric.name, metric.value, metric.labels);
      }
      for (const span of stageSpansOf(recorded)) {
        traceSpan(span.name, {
          startedAt: span.startedAt,
          endedAt: span.startedAt + span.durationMs,
          attributes: { ...labels, stage: span.stage },
        });
      }
    },
  };

  return {
    burst,

    /** Whether typing is up already, which on some channels is also a read receipt. */
    typingShown: () => typingShown,

    /**
     * When triage has answered or failed, for a reply that may start then. Nothing when triage
     * never started, because then nothing knows the route or what it read for safety.
     */
    triageSettled: () =>
      triage?.started.then(
        () => undefined,
        () => undefined
      ),

    /** The route for this turn, once it is known or it has run out of time. */
    decideRoute: async (): Promise<{
      readonly route: TurnRoute;
      readonly triage: string;
      readonly plainSearch?: boolean | undefined;
      readonly asksForDepth?: boolean | undefined;
      readonly asksAbilities?: boolean | undefined;
      readonly statesFact?: boolean | undefined;
      readonly asksTraining?: boolean | undefined;
      readonly asksBillSums?: boolean | undefined;
      readonly health?: TriageVerdict["health"];
      readonly notARequest?: boolean | undefined;
      readonly answersNothing?: boolean | undefined;
      readonly asksInstructions?: boolean | undefined;
      readonly readBy?: "jev" | "decisions" | undefined;
    }> => {
      const { verdict, outcome } = await raceTriage();
      // Whose reading the route is: only one that came back in time chose it (DC-DRIFT-ALARM).
      const readBy =
        outcome === "answered" || outcome === "first_half"
          ? await beginTriage().readBy
          : undefined;
      return {
        route: verdict.route,
        triage: outcome,
        readBy,
        plainSearch: verdict.plainSearch,
        asksForDepth: verdict.asksForDepth,
        asksAbilities: verdict.asksAbilities,
        statesFact: verdict.statesFact,
        asksTraining: verdict.asksTraining,
        asksBillSums: verdict.asksBillSums,
        health: verdict.health,
        notARequest: verdict.notARequest,
        answersNothing: verdict.answersNothing,
        asksInstructions: verdict.asksInstructions,
      };
    },

    /** This handler is the one answering the burst. */
    claimed() {
      kept.resolve(true);
    },

    /** A newer message's handler answers these. An album gets one reaction, on its last. */
    folded() {
      cancelTyping();
      foldedAway = true;
      kept.resolve(false);
    },
  };
}
