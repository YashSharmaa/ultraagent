/**
 * The path from a verified webhook to a running turn. Everything a person feels comes
 * before the model: the typing signal never waits on anything, triage runs alongside
 * the burst window rather than after it, and the database decides who answers a burst.
 */
import { promptsFor } from "@agent/lib/registry/call";
import { turnPrompts } from "@agent/lib/registry/turn";
import { personTurnOf } from "@agent/lib/registry/eve-words";
import type { PersonTurn } from "@agent/lib/registry/eve-words";
import {
  slotFromControlPlane,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import { getToKnowNote } from "./get-to-know";
import { chatFeedback, replyPathTimings, videoMoments } from "@config/settings";
import { productionComposition } from "@compose/production";
import { inboundKindOf } from "@core/telemetry/usage";
import { countInbound, countUsage } from "../usage/count";
import type { ChannelDoor } from "@compose/door";
import { errorTagOf } from "@core/telemetry/sanitize";
import type {
  crisisReadOutcomes,
  crisisReadPaths,
} from "@core/telemetry/counters";
import {
  abilitiesNote,
  abilitiesNoteDue,
  asksAboutTraining,
  asksForOurInstructions,
  asksAboutAgentApps,
  asksWhatItCanDo,
  asksWhichModel,
  readAbilities,
  whichModelNote,
} from "@core/turn/abilities";
import { agentAppsLine } from "@agent/lib/mcp/served";
import { relayedLineMark } from "@core/safety/untrusted";
import { burstWaitMs, startsAtTriage } from "@core/turn/burst";
import {
  buildTurnNote,
  lateReadMs,
  namesThem,
  pointsAtNothing,
  soundKeptAtVendor,
  transcriptLineOf,
} from "@core/turn/context";
import type { TurnNote } from "@core/turn/context";
import { notKeptNote } from "@core/turn/not-kept";
import { resumeNote } from "@core/turn/resume";
import type { ResumeAfterCode } from "@core/turn/resume";
import { isBareYes, offerNote } from "@core/turn/offer";
import { answerLift } from "@core/turn/short-answer";
import { alreadyAskedForZone, personZone } from "@core/turn/timezone/person";
import type { PersonZone } from "@core/turn/timezone/person";
import {
  aboutAnEarlierFile,
  bodyWithSpokenWords,
  bodyWithVideoWords,
  inboundBody,
  inboundSurface,
  isForwardedBody,
  isSwipeReplyBody,
  ownWordsOfBody,
  chosenWordsOfBody,
  repliesToPersonLine,
  storedAttachments,
  wordsForCardRead,
  wordsOfBody,
} from "@core/turn/inbound-body";
import { isMailMessageId } from "@core/agent-mail/own-message";
import {
  inboundFileFrom,
  messageTextFor,
  prepareInboundMedia,
} from "@core/media/inbound";
import type { PreparedMedia } from "@core/media/inbound";
import { voiceLanguageHints } from "@core/media/language-hints";
import { linksIn, prepareVideoLinks } from "@core/media/links";
import { mediaLimits } from "@core/media/limits";
import {
  cardFileRefusalText,
  cardRefusalText,
  deletedCardMessage,
  guardInboundText,
  holdsDigits,
  scanForCards,
} from "@core/safety/card-guard";
import { ageModeNow, ageStopKind } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import { spokenReplyRefusal } from "@core/media/spoken-replies";
import { asksForWordsToSend } from "@core/turn/output-guard";
import { asksForGif, lightRead } from "@core/turn/eq/modes";
import { asksForDepth } from "@core/turn/style-guard";
import {
  declineText,
  failureText,
  fillName,
  noticeText,
} from "@core/turn/entry";
import { sincereQuestionIn } from "@core/turn/disclosure";
import { saidOutrightIn as ageSaidOutright } from "@core/safety/age";
import type { AgeSignal } from "@core/safety/age";
import { fixedLineIn, languageNote } from "@core/turn/language";
import { statesSomethingToKeep } from "@core/memory/worth-keeping";
import { outageCovering } from "@db/services/outages";
import { releaseMutedRelays } from "@db/services/relays";
import { noteOutageOnce } from "../orchestration/recovery";
import { burstNote } from "@core/turn/threads";
import {
  dangerFrom,
  eqNoteGraceMs,
  isGrave,
  llmRouteForTurn,
  readMessage,
  safeTurnRoute,
  turnRouteOf,
} from "@core/turn/triage";
import type { SafetyReading, TurnRoute } from "@core/turn/triage";
import { everyBubbleLanded } from "@core/ports/channel";
import type {
  ConversationRef,
  InboundAttachment,
  InboundMessage,
} from "@core/ports/channel";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { offeredToolOf } from "@db/services/offers";
import {
  bodiesOfTurn,
  claimBurst,
  claimDecline,
  ConversationOwnerError,
  conversationBacklog,
  deleteInboundPieces,
  disclosureSendState,
  duplicateIsCovered,
  ensureConversation,
  lastTurnEndedTheSession,
  markBurstDispatched,
  markBurstQuiet,
  oldestUnclaimedAgeMs,
  findChannelIdentity,
  openConversationTurn,
  readConversationTurn,
  recentInboundPieces,
  findOutboundByProviderId,
  isPersonLineKey,
  personLinesSinceLastTurn,
  providerIdsOfTurn,
  recentTranscript,
  recordSpokenWords,
  recordTurnProgress,
  releaseBurst,
  releaseDecline,
  saidQuietlySince,
  answeredWithoutSessionSince,
  settleConversationTurn,
  storeInboundMessage,
} from "@db/services/messaging";
import { answersNothingTag } from "@db/services/asked-question";
import { hasWithdrawn } from "@db/services/onboarding";
import { groupOfConversation } from "@db/services/groups";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { carriesGroupWords } from "@core/groups/policy";
import { erasureUnderway } from "@db/services/rights";
import { callNameOf } from "@db/services/portal";
import { sentFirstSince } from "@db/services/proactive";
import { lastFileSent } from "@db/services/last-file";
import {
  runningRoutinesOf,
  waitingRunOfConversation,
} from "@db/services/scheduled-agent-jobs";
import { takeTaintFromScheduledRuns } from "@db/services/scheduled-agent-run-reads";
import { takeTaintFromWork } from "@db/services/tasks";
import { takeTaintFromPeerRequests } from "@db/services/agent-peers";
import { takeTaintFromAppErrands } from "@db/services/oauth-grants";
import { roomOnConversation } from "../compute/workspace/quota";
import { incognitoHere } from "../rights/keeping";
import { feedbackNoteFor } from "../feedback/notice";
import { offeredByTheGate } from "./offered";
import { oneReplyIn } from "./one-reply";
import { addressNote } from "../agent-mail/introduce";
import { moneyDesk } from "@config/money";
import { pauseHeldLine, pausedSender } from "../rights/pause";
import {
  forgetOriginalsOf,
  keepsOriginalsHere,
  keepTheirOriginals,
} from "../media/originals";
import { noteStatesFact } from "../memory/capture";
import { beginRanking, warmMemorySearch } from "../memory/search";
import type { EarlyRanking } from "../memory/search";
import { releaseUploads, stageUploads } from "../media/uploads";
import { admit, declineWindowFor, waitlistPage } from "./admission";
import { answerAgeSign, correctAgeInWords, passAgeStep } from "./age";
import type { AgeStep } from "./age";
import { answerFirstWords } from "./first-words";
import { messagingAuth, turnAttributes } from "./attributes";
import { answerCrisis } from "./crisis";
import { noteProfessionalSignal } from "./health";
import {
  readingLineLater,
  sendStoredRest,
  stillWorkingLater,
} from "./outbound";
import {
  owedLater,
  sayAtTheDoor,
  sendDisclosure,
  sendOwed,
  sendRiders,
  tellOfCeiling,
} from "./delivery";
import type { DisclosureResult } from "./delivery";
import {
  askOnLaterHello,
  introOnFirstHello,
  introQuestionOpen,
  passIntroStep,
} from "./intro";
import { demoContext, passGuideWords } from "./guide";
import { setPlainReminder } from "./reminders";
import { asksTrainingTag } from "./burst-ledger";
import { asksAboutABill, billFileAsked, billNotesFor } from "@core/turn/bills";
import { answerInviteCommand } from "./invites";
import { answerAppCommand } from "../app/chat";
import { guardCodeText } from "@core/safety/otp-guard";
import { guardKeyText } from "@core/safety/key-guard";
import { possibleWhenUnread } from "@core/safety/crisis";
import {
  answerInstructionsAsk,
  answerNotARequest,
  guardsTraps,
  leaveTheLoop,
  loopsHere,
  sayThrottled,
  throttleNow,
} from "./abuse";
import {
  asksForEndless,
  asksForTooMuch,
  tooMuchNote,
} from "@core/abuse/repetition";
import { passProactiveWords, stopBeingMessagedFirst } from "./proactive";
import { passCheckinsWords } from "../proactive/checkins";
import { passMonitorWords } from "../monitors/commands";
import { tellOfIncident } from "./incident-line";
import {
  lookUpFirst,
  noteLookup,
  weatherUnitsFor,
  weatherUnitsLine,
} from "./lookup";
import { asksAboutWeather, searchCountryOf } from "@core/turn/lookup";
import { readFirstFor } from "./read-first";
import {
  linkNoteFor,
  reminderOfferCall,
  replyToOffer,
  runOffer,
} from "./offers";
import { answerAnythingIn } from "./anything-in";
import { errandsNoteOfTurn } from "../errands/note";
import { askSafetyAlone, isOnlyAudio, startReacting } from "./reacting";
import {
  eqModesOn,
  holdAfterGraveNews,
  objectionOnTurn,
  objectionWhenLanded,
  readTurnEq,
  warmthHoldsHere,
} from "./eq";
import type { BurstReaction, NeedsState, SafetyRead } from "./reacting";
import { planVoiceReply } from "./voice-reply";
import {
  carryTaintOver,
  labelForPersonLines,
  labelForToldLines,
  noteOfferValuesTaken,
  tagsForOwnWords,
  tagsForUntrusted,
  unseenTag,
} from "./taint";
import {
  auditLater,
  cardTakenTag,
  closeTraceWithoutTurn,
  currentTrace,
  during,
  holdTraceRootForTurn,
  logFailure,
  recordStage,
  recordTag,
  traceMetric,
  traceSpan,
  TurnStages,
  withTrace,
} from "./trace";
import { pictureReaderFor } from "@agent/lib/media/scans";
import { featureOn, marketNow } from "@agent/lib/commerce/buyer";
import {
  answerLinkCode,
  connectedFact,
  resumedTags,
  takeBackStartLink,
} from "./link-codes";
import type { LinkCodeAnswer } from "./link-codes";
import { answerConnectStep, connectStepOpen } from "./connect-step";
import { passChannelWords, passPairingCode } from "./pairing";
import { passTextFirstConsent, textFirstConsentStands } from "./text-first";
import { passPresenceWords } from "../presence/parking";
import { passCircleWords, passPeopleWords } from "../circles/door";
import { passPeopleReply } from "../circles/reply";
import { readsDayFirst } from "@core/actions/values";

/** The GST slabs in force, which a rate read off a bill is held to (MD2), as `check_bill` reads them. */
const indiaTax = moneyDesk.invoiceTax.in;
const gstSlabsBp =
  indiaTax?.kind === "gst-india" ? indiaTax.ratesBp : undefined;

/** Enough conversation to go on, for a hint about what language they are speaking. */
const triageHistoryMessages = 6;
/** Enough of a conversation to pick it up again, when a session had to be started over. */
const resumedHistoryMessages = 12;
const resumedLineChars = 400;
/** How far back a question about where they are is looked for. Long enough to be once. */
const zoneQuestionLookback = 200;
/** What a turn is told of what went unanswered, at most, and how much of each. */
const saidQuietlyAtMost = 6;
const saidQuietlyChars = 200;
/** Long enough to sit out a short flood wait. Past this the burst waits for the sweep. */
const disclosureWaitMs = 12_000;
const disclosurePollMs = 20;
/** Someone still not told by now is told when they next write. A burst this old is done. */
const holdBurstForMs = 60 * 60 * 1000;

/** How long a turn waits for what a voice note said to be read, once it has been heard. */
const heardReadLimitMs = 2000;

/** How long a whole triage read is given once both its halves are in: it is read in code. */
const wholeReadMs = 50;

/**
 * Whether the danger read is in and clear when the note is built, which `celebrate`, `play` and
 * `farewell` need (EQ16): as the race left it, or, where it missed the race and the later half has
 * landed in the note's grace, the whole triage's, which is in by then or a moment after (EQ79). A
 * whole read that needs a question of its own is not waited for, and anything else fails closed.
 */
async function dangerClearAtNote(
  safety: SafetyRead,
  needs: NeedsState | undefined
) {
  if (safety.outcome === "answered") return safety.reading.danger === "none";
  if (
    safety.outcome !== "late" ||
    needs?.outcome !== "answered" ||
    safety.later === undefined
  ) {
    return false;
  }
  const whole = await Promise.race([
    safety.later,
    sleep(wholeReadMs).then(() => undefined),
  ]);
  return whole?.danger === "none";
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * How long a turn's demo waits for triage's fifth part to say whether they asked to be shown what
 * this can do (S2): not at all, past one turn of the event loop, so the part is never on the
 * turn's own path. It went out with the other parts and has nearly always landed by now; one still
 * out is not waited for, and the phrase list under it still reads their words.
 */
const demoAskWaitMs = 0;

/** Whether the fifth part read an ask to be shown, if it is in already (`demoAskWaitMs`). */
async function demoAskedBy(reacting: BurstReaction | undefined) {
  if (reacting === undefined) return false;
  return Promise.race([
    reacting.demoAsked().catch(() => false),
    sleep(demoAskWaitMs).then(() => false),
  ]);
}

/** Everything claimed in a burst is one of these. */
interface ClaimedRow {
  readonly id: bigint;
  readonly body: string;
  readonly attachments?: readonly InboundAttachment[];
  readonly createdAt?: Date;
  /** Which trace this message started. A burst answers several from one turn. */
  readonly traceId?: string | null;
  /** The provider's id for it, for a reaction that goes on this piece of a burst. */
  readonly providerMessageId?: string | null;
  /** When they sent it, by the channel's own clock (decision NL4). */
  readonly occurredAt?: Date | null;
}

/**
 * What a reply hangs off, on a channel with threads: the file it is about, or the message they
 * swiped to reply to. Plain chat stays plain, because a thread on every line reads as a form.
 */
function threadTarget(rows: readonly ClaimedRow[]) {
  const answered = rows.findLast(
    (row) =>
      (row.attachments ?? []).some(
        ({ kind }) => kind !== "voice" && kind !== "audio"
      ) || isSwipeReplyBody(row.body)
  );
  return answered?.providerMessageId ?? undefined;
}

/** Nothing to read until it has been heard: audio, with no words of its own. */
function isOnlyHeardLater(row: ClaimedRow) {
  return (
    wordsOfBody(row.body, row.attachments ?? []).trim() === "" &&
    (row.attachments ?? []).length > 0 &&
    (row.attachments ?? []).every(
      ({ kind }) => kind === "voice" || kind === "audio"
    )
  );
}

function controlFor(market: string, subject: string): Ctl {
  return {
    market,
    signal: new AbortController().signal,
    correlationHash: subject,
    trace: currentTrace(),
  };
}

/** A card turned up. Which surface, and never what it was. */
function noteCardGuard(surface: string, market: string, subject: string) {
  traceMetric("card.guard_hit", 1, { surface, market });
  auditLater({
    type: "card.guard_hit",
    actor: { kind: "system" },
    subject,
    market,
    reasonCode: surface,
  });
}

function onReleaseFailed(cause: unknown) {
  logFailure("decline release", cause);
}

export async function declineOnce(
  door: ChannelDoor,
  message: Pick<InboundMessage, "conversation">,
  admission: Pick<
    Extract<Awaited<ReturnType<typeof admit>>, { outcome: "declined" }>,
    "kind" | "market" | "country" | "subject" | "heldPlace" | "inviteLine"
  >
) {
  const channel = message.conversation.channel;
  const { plane } = await productionComposition.source.effective();
  // A place they asked to hold by message is the answer to what they asked (decision FI6), and an
  // invite that could not be spent says why, where the plain beta line would read as a mistake
  // (decision TV6).
  const fixed =
    admission.heldPlace === true
      ? fillName(plane, plane.copy.onboarding.placeHeld)
      : admission.inviteLine === undefined
        ? declineText(plane, admission.kind, {
            market: admission.market,
            waitlistUrl: waitlistPage(),
          })
        : fillName(plane, plane.copy.beta[admission.inviteLine]);
  const windowMs = declineWindowFor(admission.kind);
  // A denied place's name stays off the record of the one line it hears.
  const ctl = controlFor(
    admission.kind === "deny" ? "door" : (admission.market ?? "door"),
    admission.subject
  );
  // Someone we have spoken to before can be turned away too, and it can be the first of a day.
  const send = () =>
    sayAtTheDoor({
      door,
      conversation: message.conversation,
      text: fixed,
      // One telling per window, and a provider's retry within it is still the same one. A held
      // place has a key of its own, so the window's earlier decline does not swallow it.
      key: `${admission.heldPlace === true ? "held" : "decline"}:${admission.subject}:${String(Math.floor(Date.now() / windowMs))}`,
      ctl,
      as: "decline",
    });

  let shouldTell: boolean;
  try {
    shouldTell = await claimDecline(db, {
      channel,
      handleHash: admission.subject,
      country: admission.country,
      windowMs,
    });
  } catch (cause) {
    // No record to go on, but this person is still declined. They hear that, not an
    // apology asking them to try again, and the provider's key covers a repeat.
    logFailure("decline claim", cause);
    await send();
    return;
  }
  // A place they just asked to hold is the answer to that ask, not a repeat of the decline, so an
  // earlier decline's window does not silence it: they hear "you're on the list" whenever the place
  // was kept (the fix stage, UIV4). The window is still claimed, so no plain decline follows it.
  if (!shouldTell && admission.heldPlace !== true) return;
  let told = false;
  try {
    told = everyBubbleLanded(await send());
  } catch (cause) {
    logFailure("decline", cause);
  }
  // They were not told, so the next message gets to try. It is not a turn that broke. A
  // denied place gets one line and no retry, so its record stands whether that one landed.
  if (!told && admission.kind !== "deny" && shouldTell) {
    await releaseDecline(db, channel, admission.subject).catch(onReleaseFailed);
  }
}

/** Says something short and true to a person. True when they have it or will. */
async function sayOutOfBand(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly ctl: Ctl;
  readonly key: string;
  readonly turnKey?: string | undefined;
  readonly inboundId?: bigint | undefined;
  readonly text: string;
  /** Held to go in the turn's own answer, as one message (RBC3, MZ2). */
  readonly ride?: "turn" | undefined;
  /** The one fact it says: held, it replaces a line for that fact still held (SXSY4-2). */
  readonly replaces?: string | undefined;
  /** Takes what rides in the conversation into this one message (RBC4, CK10). */
  readonly carries?: boolean | undefined;
}) {
  const sent = await sendOwed({
    ride: input.ride,
    replaces: input.replaces,
    carries: input.carries,
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.ctl.market,
    subjectHash: input.ctl.correlationHash ?? "",
    key: input.key,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    body: input.text,
    bubbles: [input.text],
    // An earlier try at this one failed, so the person still has not heard it.
    retryFailed: true,
  });
  return sent !== "refused";
}

/**
 * The first thing anyone hears from us is that we are an AI, and nothing goes out ahead
 * of it. Whichever handler ends up owning the turn waits on the database, because the
 * send may be running in another handler, or on another replica. If it failed and
 * nobody is retrying, this one tries again.
 */
async function awaitDisclosure(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly senderId: string;
  readonly ctl: Ctl;
}): Promise<DisclosureResult> {
  const deadline = Date.now() + disclosureWaitMs;
  let retried = false;
  /* oxlint-disable eslint/no-await-in-loop -- A poll reads, then waits, then reads again. */
  while (Date.now() < deadline) {
    const state = await disclosureSendState(db, input.conversationId);
    if (state === "sent") return "told";
    if (state === "failed" || state === undefined) {
      if (retried) return "held";
      retried = true;
      const sent = await sendDisclosure(input);
      if (sent !== "held") return sent;
    }
    await sleep(disclosurePollMs);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return "held";
}

/** What a turn is told: text, or text and the files that came with it. */
export type TurnMessage =
  | string
  | readonly (
      | { readonly type: "text"; readonly text: string }
      | {
          readonly type: "file";
          readonly data: URL;
          readonly mediaType: string;
          readonly filename: string;
        }
    )[];

/**
 * How a turn reaches the framework, whichever path it came by. Its message is the person's own turn,
 * made where their turn's record is read (`personTurnOf`, registry batch 7b, PRG234), so a sender
 * hands eve only their words.
 */
export interface TurnSender {
  send(
    message: PersonTurn,
    options: {
      readonly auth: ReturnType<typeof messagingAuth>;
      readonly idempotencyKey: string;
      readonly title: string;
      /** The turn's notes: registered text, and the media pipeline's pending ones (PRG156, PRG163). */
      readonly context: readonly TurnNote[];
    }
  ): Promise<void>;
  /** Retire whatever session sits at this address, so the next send starts clean. */
  restart(): Promise<void>;
  /**
   * Stop the turn running at this address now, keeping its session (the stop under "Thinking…",
   * decision BD6). Where nothing runs, nothing happens. A sender with no handle on it has none.
   */
  cancel?(): Promise<void>;
}

/**
 * A voice note's words belong in the transcript, with any card details already gone, and
 * the audio has done its job. Triage reads them from here, and a turn recovered later has
 * them with nothing left to fetch. A write that fails costs the record and not the turn.
 * A video's words go there too, under its note, and the video stays for its stills (F33, SFC1).
 */
async function keepSpokenWords(
  carrying: readonly {
    readonly row: ClaimedRow;
    readonly attachment: InboundAttachment;
  }[],
  prepared: Pick<PreparedMedia, "spokenByFile" | "heardInVideo">
) {
  const heard = new Map<
    bigint,
    {
      readonly row: ClaimedRow;
      readonly said: Map<InboundAttachment, string>;
      readonly seen: Map<InboundAttachment, string>;
    }
  >();
  for (const [index, spoken] of prepared.spokenByFile) {
    const held = carrying[index];
    if (held) {
      const entry = heard.get(held.row.id) ?? {
        row: held.row,
        said: new Map<InboundAttachment, string>(),
        seen: new Map<InboundAttachment, string>(),
      };
      (prepared.heardInVideo.has(index) ? entry.seen : entry.said).set(
        held.attachment,
        spoken
      );
      heard.set(held.row.id, entry);
    }
  }
  await Promise.all(
    [...heard.values()].map(({ row, said, seen }) =>
      recordSpokenWords(db, {
        id: row.id,
        body: [...seen].reduce(
          (body, [attachment, spoken]) =>
            bodyWithVideoWords(body, attachment, spoken),
          [...said].reduce(
            (body, [attachment, spoken]) =>
              bodyWithSpokenWords(body, attachment, spoken),
            row.body
          )
        ),
        attachments: (row.attachments ?? []).filter(
          (attachment) => !said.has(attachment)
        ),
      }).catch((cause: unknown) => {
        logFailure("spoken words", cause);
      })
    )
  );
}

/**
 * What was kept for code from messages that turned out to hold a card between them goes with them
 * (SXR3I-29): a recording of half a number is half of it still. Through the store as a deletion
 * reads it, whatever the market now allows (A2G3). A store that cannot be reached costs the
 * cleanup, which is logged; the messages themselves are gone already.
 */
async function forgetKeptForCard(
  conversationId: string,
  ids: readonly bigint[],
  store: Parameters<typeof forgetOriginalsOf>[2],
  ctl: Ctl
) {
  await forgetOriginalsOf(conversationId, ids.map(String), store, ctl).catch(
    (cause: unknown) => {
      logFailure("original forget", cause);
    }
  );
}

/**
 * Whether any of this burst's messages left it since it claimed them: taken back for a card read
 * across pieces by another handler, or taken by a recovery that answers them again. Nothing of
 * them goes on from here.
 */
async function takenBackSince(turnKey: string, rows: readonly ClaimedRow[]) {
  return (await providerIdsOfTurn(db, turnKey)).length < rows.length;
}

/**
 * A card said across this burst's voice notes and what they sent lately (SXR3I-29). Notes seconds
 * apart are never one burst, so once the heard words are on record they are read again with every
 * piece of the last 30 s, as typed digits are read after storing: of two read together, at least
 * one sees both. Whoever takes the pieces back is the one who says so: `taken` when this did, and
 * `elsewhere` when another handler had, this burst's own messages among them, so nothing of it goes
 * on. Undefined when no card is there, and the turn goes on.
 */
async function takeBackCardAcross(input: {
  readonly heard: string;
  readonly rows: readonly ClaimedRow[];
  readonly conversationId: string;
  readonly turnKey: string;
  readonly store: Parameters<typeof forgetOriginalsOf>[2];
  readonly ctl: Ctl;
}): Promise<"taken" | "elsewhere" | undefined> {
  const { rows, conversationId, turnKey } = input;
  if (rows.length === 0 || !holdsDigits(input.heard)) return undefined;
  // From when the newest of these came, not when it was heard: a long note can take longer to hear
  // than the pieces' own 30 s.
  const newest = Math.max(
    ...rows.map((row) => row.createdAt?.getTime() ?? Date.now())
  );
  const pieces = await recentInboundPieces(db, {
    conversationId,
    now: newest,
  });
  const read = new Set(pieces.map((piece) => piece.id));
  if (
    rows.some((row) => !read.has(row.id)) &&
    (await takenBackSince(turnKey, rows))
  ) {
    return "elsewhere";
  }
  const together = pieces
    .map((piece) => wordsForCardRead(piece.body))
    .join(" ");
  if (scanForCards(together).verdict !== "card") return undefined;
  const taken = await deleteInboundPieces(db, {
    ids: pieces.map((piece) => piece.id),
    body: deletedCardMessage,
    deletedAs: turnKey,
  });
  if (taken === 0) return "elsewhere";
  // A turn may already be answering an earlier piece, and it should not come out now.
  for (const claimed of new Set(pieces.map((piece) => piece.claimKey))) {
    if (claimed && claimed !== turnKey) recordTag(claimed, cardTakenTag, "1");
  }
  await forgetKeptForCard(
    conversationId,
    pieces.map((piece) => piece.id),
    input.store,
    input.ctl
  );
  return "taken";
}

/** How many files a burst reads from a provider at once. */
const fileFetchesAtOnce = 3;

/**
 * Only what will be opened is read, a few at a time, and only up to a budget, because a
 * person can send forty 20 MB files as fast as a provider takes them. A file past the cap
 * is never read, so one that can only be read once is still there to send again.
 */
async function fetchBurstFiles(
  carrying: readonly { readonly attachment: InboundAttachment }[],
  conversation: ConversationRef,
  stack: ReturnType<(typeof productionComposition)["stackFor"]>,
  ctl: Ctl
) {
  const files = carrying.map(({ attachment }) =>
    inboundFileFrom(attachment, undefined)
  );
  const wanted = carrying.slice(0, mediaLimits.maxFilesPerMessage);
  let next = 0;
  let spent = 0;
  const worker = async () => {
    /* oxlint-disable eslint/no-await-in-loop -- Each worker reads one file at a time, on purpose. */
    for (;;) {
      const index = next;
      next += 1;
      const held = wanted[index];
      if (!held) return;
      const { attachment } = held;
      if (spent + (attachment.bytes ?? 0) > mediaLimits.maxBytesPerBurst) {
        continue;
      }
      const fetched = await stack.channel
        .fetchAttachment?.(conversation, attachment, ctl)
        .catch((cause: unknown) => {
          logFailure("attachment fetch", cause);
          return undefined;
        });
      spent += fetched?.bytes.byteLength ?? 0;
      if (spent > mediaLimits.maxBytesPerBurst) continue;
      files[index] = inboundFileFrom(attachment, fetched);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };
  await Promise.all(Array.from({ length: fileFetchesAtOnce }, worker));
  return files;
}

/** What they wrote lately. It is only a hint, so a read that fails costs nothing. */
async function recentWordsOf(conversationId: string) {
  const rows = await recentTranscript(
    db,
    conversationId,
    triageHistoryMessages
  ).catch(() => []);
  return rows.flatMap((row) => (row.direction === "in" ? [row.body] : []));
}

/**
 * The files a burst carries, through the media pipeline: fetched from the channel once a
 * turn is sure to run, made into what a model can read, and left in the blob store for
 * the framework to collect. Whatever cannot come along becomes a line of context saying
 * so, because a model told nothing will claim to have seen the file.
 */
async function prepareBurstMedia(input: {
  readonly rows: readonly ClaimedRow[];
  readonly conversation: ConversationRef;
  readonly conversationId: string;
  readonly turnKey: string;
  readonly stack: ReturnType<(typeof productionComposition)["stackFor"]>;
  readonly ctl: Ctl;
  /** What this market's people mostly speak, when anyone can say. */
  readonly speechLanguages: readonly string[] | undefined;
  /** Videos are looked at and heard here (`videoUnderstanding`, decision AC3). */
  readonly video: boolean;
  /** A video shared as a link is read from its own page (`videoLinks`, decision AC4). */
  readonly links: boolean;
  /** Card-like references in their documents are counted where the market is `internal` (SD13). */
  readonly countsCards: boolean;
  readonly reacting?: BurstReaction | undefined;
  readonly stages: TurnStages;
}) {
  const { rows, conversation, conversationId, turnKey, stack, ctl } = input;
  const carrying = rows.flatMap((row) =>
    (row.attachments ?? []).map((attachment) => ({ row, attachment }))
  );
  // Only links in their own words: a forward's are the action card's (decision AC4).
  const ownWords = rows.map((row) => ownWordsOfBody(row.body)).join("\n");
  const readsLinks = input.links && linksIn(ownWords).length > 0;
  // A photographed bill or statement is read on this machine too, where that is on (WMS8), and a
  // video's stills before a model sees one, for a card in them (MY1): a linked film's stills as
  // much as an attached one's (A2B12).
  const scans =
    readsLinks ||
    carrying.some(({ attachment }) =>
      ["image", "document", "video"].includes(attachment.kind)
    )
      ? await pictureReaderFor(stack, ctl)
      : undefined;
  const mediaPorts = {
    media: stack.media,
    voice: stack.voice,
    pageReader: scans?.ocr,
  };
  // What every film of the message is read with, linked or attached, and one room for their
  // stills (MY1, A2B12).
  const filmHints = {
    pictureReading: scans?.pictureReading,
    video: input.video,
    // A video's index: stills by its length and its words with their times (MVQ1 to MVQ3).
    videoIndex: input.video
      ? {
          spread: videoMoments.spread,
          mostStills: videoMoments.inboundMostStills,
          sidePx: videoMoments.indexSidePx,
          segments: videoMoments.segments,
        }
      : undefined,
    frameRoom: { remaining: mediaLimits.video.maxFramesPerMessage },
  };
  const linked = readsLinks
    ? await prepareVideoLinks(
        ownWords,
        { ...mediaPorts, videoLinks: stack.videoLinks },
        ctl,
        { ...filmHints, links: true }
      ).catch((cause: unknown) => {
        logFailure("video link", cause);
        return undefined;
      })
    : undefined;
  if (carrying.length === 0 && (linked?.videos ?? 0) === 0) return undefined;
  const files = await fetchBurstFiles(carrying, conversation, stack, ctl);
  input.stages.mark("files_fetched");
  // Where code is on, every file is kept as it came for a code job: the whole CSV, the locked PDF,
  // the photo before it was shrunk (HX14). Never one that held a card.
  const keepOriginals =
    carrying.length > 0 && (await keepsOriginalsHere(stack, ctl));
  const attached = await prepareInboundMedia(files, mediaPorts, ctl, {
    ...filmHints,
    keepOriginals,
    // Decks changed and sent back, and Keynote or Pages read (`officeExtras`, MOF3, MOF5).
    office: featureOn(ctl.market, "officeExtras"),
    // A statement's dates that show no order of their own read as the market does: day first
    // everywhere but a US market, a state's own included, as the money desk reads
    // (MM-STATEMENT-READER, SD3, B3Y2).
    dayFirst: readsDayFirst(ctl.market),
    // The GST slabs a rate read off a bill is held to, as check_bill holds it (MD2, A2B8).
    gstSlabsBp,
    // A figure a scan's reader may have misread is settled from its own sums, and asked only where
    // the answer rests on it and they cannot settle it (SXS2-C2-14).
    misread: await scanMisreadWords(turnKey, ctl.market),
    languages: carrying.some(({ attachment }) =>
      ["voice", "audio", "video"].includes(attachment.kind)
    )
      ? voiceLanguageHints({
          market: input.speechLanguages,
          recentWords: await recentWordsOf(conversationId),
        })
      : undefined,
  });
  // Each number a document held that the guard took for a card, by its network's family and
  // whether a card word sat near it: codes, never a digit (SD13).
  if (input.countsCards) {
    for (const { family, carded } of attached.cardReferences) {
      traceMetric("card.reference", 1, {
        kind: family,
        state: carded ? "carded" : "uncarded",
        surface: "document",
        market: ctl.market,
      });
    }
  }
  // The shared videos' stills and pages go with the files, after them.
  const prepared =
    linked === undefined || linked.videos === 0
      ? attached
      : {
          ...attached,
          files: [...attached.files, ...linked.files],
          context: [...attached.context, ...linked.context],
          notes: [...attached.notes, ...linked.notes],
          untrusted: attached.untrusted || linked.untrusted,
        };
  const words = rows
    .map((row) => wordsOfBody(row.body, row.attachments ?? []))
    .filter((part) => part !== "")
    .join("\n");
  // A number can be split across a note and a note, or a note and what they typed, and
  // there are no words to read that across until the audio has been heard.
  if (
    scanForCards([words, ...prepared.spokenByFile.values()].join(" "))
      .verdict === "card"
  ) {
    return { splitCard: true as const, card: "burst" as const };
  }
  input.stages.mark("files_read");
  await keepSpokenWords(carrying, attached);
  // And across a note and what they sent a moment before or after it, which no window joins.
  const across = await takeBackCardAcross({
    heard: [...prepared.spokenByFile.values()].join(" "),
    rows,
    conversationId,
    turnKey,
    store: stack.blobForDeletion,
    ctl,
  });
  if (across !== undefined) {
    return { splitCard: true as const, card: across };
  }
  // A picture simply being shared needs no model, and then nothing needs keeping for one.
  input.reacting?.picturesReady(prepared.files, rows);
  if (await input.reacting?.staysQuiet(rows)) {
    return { splitCard: false as const, quiet: true as const };
  }
  // Their workspace's quota holds at every status (HX171): what does not fit is not kept, and the
  // turn is told so in fixed words. A quota that cannot be read keeps them, as before it existed.
  const room =
    attached.originals.length === 0
      ? undefined
      : await roomOnConversation({
          conversationId,
          store: stack.blob,
          ctl,
          adding: {
            bytes: attached.originals.reduce(
              (sum, held) => sum + held.bytes.byteLength,
              0
            ),
            files: attached.originals.length,
          },
        }).catch((cause: unknown) => {
          logFailure("workspace room", cause);
          return undefined;
        });
  // What does not fit is not kept, and the turn is told so in the words of `note/media.not-kept`,
  // with the turn's other notes (registry batch 5, decision PRG163).
  const notKept =
    room !== undefined && !room.fits ? { why: room.why } : undefined;
  // Bound to this conversation, under its keyed name; a store that is down costs that file only.
  const originals =
    notKept !== undefined
      ? undefined
      : await keepTheirOriginals(
          attached.originals,
          {
            conversationId,
            // The messages that carried them, so a forget that takes one is seen (SF7).
            messageIds: carrying.map(({ row }) => String(row.id)),
          },
          stack.blob,
          ctl,
          Date.now()
        ).catch((cause: unknown) => {
          logFailure("original keep", cause);
          return undefined;
        });
  // Kept while another handler found these notes to be half of a card and took them back: what was
  // kept goes too, and that handler is the one who says so (SXR3I-29).
  if (
    (originals?.kept.length ?? 0) > 0 &&
    (await takenBackSince(turnKey, rows))
  ) {
    await forgetKeptForCard(
      conversationId,
      rows.map((row) => row.id),
      stack.blobForDeletion,
      ctl
    );
    return { splitCard: true as const, card: "elsewhere" as const };
  }
  const staged = await stageUploads(
    prepared.files,
    { conversationId, turnKey },
    stack.blob,
    ctl
  );
  // Closed sets and counts, for the turn's record. Nothing taken from a file.
  const tags = new Map([["files", String(carrying.length)]]);
  // Released when the turn settles. Nothing is stored on a turn with no files.
  if (staged.parts.length > 0) tags.set("uploads", "1");
  // Someone else's words are in this turn, for the gate that holds a tainted turn back.
  if (prepared.untrusted) tags.set("untrusted", "1");
  // A voice note's words are on record once heard. A photo's, a document's, a video's stills or a
  // shared video's page's are not.
  const voiceNotesHeard = [...prepared.spokenByFile.keys()].filter(
    (index) => !attached.heardInVideo.has(index)
  ).length;
  if (
    prepared.untrusted &&
    (voiceNotesHeard < carrying.length || linked?.untrusted === true)
  ) {
    tags.set(unseenTag, "1");
  }
  if ((linked?.videos ?? 0) > 0)
    tags.set("video_links", String(linked?.videos));
  // A voice note has a target of its own in section 6.
  if (voiceNotesHeard > 0) tags.set("voice", "1");
  if (prepared.problems.length > 0) {
    tags.set("media_problems", [...new Set(prepared.problems)].join(","));
  }
  return {
    splitCard: false as const,
    quiet: false as const,
    message: [
      { type: "text" as const, text: messageTextFor(words, prepared) },
      ...staged.parts,
    ],
    /** The media pipeline's notes, each a pending note it made from its own words (PRG163). */
    notes: [
      ...prepared.notes,
      ...staged.notes,
      ...(originals?.note === undefined ? [] : [originals.note]),
    ],
    /** Their files did not fit their workspace, and why, for `note/media.not-kept`. */
    notKept,
    /** A file refused unread for its card details, and a recording's card taken out (FCG2). */
    cardFileRefused: prepared.cardFileRefused,
    cardSpoken: prepared.cardSpoken,
    /** A photo's words read here as a bill whose sums code redid (F35, decision CBN4). */
    billChecked: prepared.billChecked === true,
    /** What the voice notes in this burst said, for what has to read it ahead of a model. */
    heard: [...prepared.spokenByFile.values()].join("\n"),
    /** The one photo a burst of a photo alone carries, for its card of next steps (AC5). */
    photo:
      carrying.length === 1 && carrying[0]?.attachment.kind === "image"
        ? attached.files.find(({ mediaType }) => mediaType.startsWith("image/"))
        : undefined,
    tags: Object.fromEntries(tags),
  };
}

/**
 * What no session has heard: what they said that only got a reaction, or nothing, as the store kept
 * it, each line made slot text where it is read for the turn note (decision PRG165).
 */
async function saidQuietlyEarlier(conversationId: string, turnKey: string) {
  const bodies = await saidQuietlySince(db, {
    conversationId,
    turnKey,
    limit: saidQuietlyAtMost,
  });
  return bodies.map((body) => slotFromStore(body.slice(0, saidQuietlyChars)));
}

/**
 * What was said and answered with no session since the last turn one heard (decision OH22): a
 * reminder code set and said back, a tap, a kept list's yes. The turn is labelled as those turns
 * were before any line goes; a label that cannot be written, or a failed read, tells it nothing.
 * Each line is slot text, made where the store is read (PRG165), from rows nothing here writes:
 * the label reads a copy of them (PRG168).
 */
async function answeredWithoutSession(
  turn: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly market: string;
  },
  notBefore: Date | undefined
) {
  try {
    const rows = await answeredWithoutSessionSince(db, {
      conversationId: turn.conversationId,
      turnKey: turn.turnKey,
      limit: saidQuietlyAtMost,
      notBefore,
    });
    await labelForToldLines(turn, structuredClone(rows));
    return rows.map((row) =>
      slotFromStore(transcriptLineOf(row, saidQuietlyChars))
    );
  } catch (cause) {
    logFailure("answered without a session", cause);
    return [];
  }
}

/** Only asked of someone whose zone nobody knows, and nobody needs this to be fast for long. */
async function wasAskedForZone(conversationId: string) {
  const rows = await recentTranscript(db, conversationId, zoneQuestionLookback);
  // Only what we asked: another person's line is not a question of ours (A2).
  return alreadyAskedForZone(
    rows.flatMap((row) =>
      row.direction === "out" && !row.fromPerson ? [row.body] : []
    )
  );
}

/** How old a person's words can be where a market runs without personal memory. */
const restrictedMemoryMs = 12 * 60 * 60 * 1000;

/** How many lines before a burst the language note reads, theirs and ours (W36). */
const languageLookback = 6;

/**
 * The last lines of the chat before this burst, theirs and ours, oldest first, for the language
 * note: an English message after a stretch in Hinglish or another script is told to stay English
 * (W36; acceptance scenarios 25 and 28, decision SX28). A read that fails is none, and the note is as
 * it was before.
 */
async function linesBefore(
  conversationId: string,
  burst: readonly ClaimedRow[]
): Promise<readonly string[]> {
  const inBurst = new Set(burst.map((row) => row.id));
  const rows = await recentTranscript(
    db,
    conversationId,
    burst.length + languageLookback
  ).catch(() => []);
  return rows
    .filter((row) => !inBurst.has(row.id))
    .map((row) => ownWordsOfBody(row.body));
}

/**
 * Whether what they last said is older than a market with no personal memory allows anything
 * to be, read as the gap before this burst. A session kept alive by steady messages can still
 * hold older words than this, which is a stated limit.
 */
async function sessionOutlivedItsWords(
  conversationId: string,
  burst: readonly ClaimedRow[]
) {
  const inBurst = new Set(burst.map((row) => row.id));
  const rows = await recentTranscript(db, conversationId, burst.length + 1);
  const previous = rows.findLast((row) => !inBurst.has(row.id));
  return (
    previous !== undefined &&
    Date.now() - previous.createdAt.getTime() > restrictedMemoryMs
  );
}

/**
 * A channel holds a message it could not deliver for a day at most (Telegram's own limit, the
 * longest of ours), so a send time further back than that is not one it held for us: a forward's
 * or an edit's, or a placeholder. Only a time inside it is kept.
 */
const heldAtMostMs = 24 * 60 * 60 * 1000;

/** A channel's own send time, kept only when it reads as one (decision NL4). */
function sentDateOf(occurredAt: string) {
  const at = Date.parse(occurredAt);
  const now = Date.now();
  return Number.isFinite(at) && at >= now - heldAtMostMs && at <= now + 60_000
    ? new Date(at)
    : undefined;
}

/**
 * When the oldest of these was sent, when that was a while before now, and whether we were down
 * then (NL4). The outage before this process is written down first, so a message that waited out
 * the night is read as having done so, even before the first sweep.
 */
async function sentAtOf(burst: readonly ClaimedRow[]) {
  const times = burst.flatMap((row) =>
    row.occurredAt ? [row.occurredAt.getTime()] : []
  );
  if (times.length === 0) return undefined;
  const at = Math.min(...times);
  if (Date.now() - at < lateReadMs) return undefined;
  await noteOutageOnce();
  const outage = await outageCovering(db, new Date(at)).catch(() => undefined);
  return { at, whileOffline: outage !== undefined };
}

/**
 * A swipe-reply to a line another person sent them through us carries that person's words in its
 * quote (PX6, CC1). Telegram can quote part of a line, which loses the frame's mark, so the line
 * it answers is found by its id and the quote marked as a relayed line's. A read that fails leaves
 * the quote as it came: the first turn after the line is tainted anyway (G2).
 */
async function withPersonQuoteMarked(message: InboundMessage) {
  const { repliesTo, repliesToMessageId } = message;
  if (
    repliesTo === undefined ||
    repliesToMessageId === undefined ||
    repliesTo.startsWith(relayedLineMark)
  ) {
    return message;
  }
  const answered = await findOutboundByProviderId(db, {
    channel: message.conversation.channel,
    providerConversationId: message.conversation.conversationId,
    providerMessageId: repliesToMessageId,
  }).catch(() => undefined);
  return isPersonLineKey(answered?.idempotencyKey)
    ? { ...message, repliesTo: `${relayedLineMark} ${repliesTo}` }
    : message;
}

/**
 * What a new session is told of the old one. This burst is on its way there already. Another
 * person's line comes framed as theirs, and labels this turn first (A2); a label that cannot be
 * written leaves the session told nothing, as a replaced one is (LA4). Each line is slot text, made
 * where our record is read (decision PRG165), from rows nothing here writes: a row is only compared
 * with the burst's, and the label reads a copy of them (PRG168).
 */
async function earlierLines(
  turn: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly market: string;
  },
  burst: readonly ClaimedRow[]
) {
  const rows = (
    await recentTranscript(
      db,
      turn.conversationId,
      resumedHistoryMessages + burst.length
    )
  ).filter((row) => !burst.some((claimed) => claimed.id === row.id));
  try {
    await labelForPersonLines(turn, structuredClone(rows));
  } catch {
    return [];
  }
  return rows.map((row) =>
    slotFromStore(transcriptLineOf(row, resumedLineChars))
  );
}

/**
 * Everything that happens once a burst has been claimed, as part of the newest message's
 * trace. A turn recovered later keeps that same trace, and a message that was folded into
 * this burst says where its answer went.
 */
/**
 * The last file they sent before this burst, by kind and the name their phone gave it, the name
 * slot text made where the store is read (decision PRG165), or nothing on a failed read.
 */
async function lastFileOf(
  conversationId: string,
  beforeId: bigint | undefined
) {
  if (beforeId === undefined) return undefined;
  return lastFileSent(db, { conversationId, beforeId })
    .catch((cause: unknown) => {
      logFailure("last file", cause);
      return undefined;
    })
    .then(
      (file) =>
        file && {
          kind: file.kind,
          name: file.name === undefined ? undefined : slotFromStore(file.name),
        }
    );
}

export function dispatchBurst(input: BurstInput) {
  const traces = input.claimed.flatMap((row) =>
    row.traceId ? [row.traceId] : []
  );
  const traceId = traces.at(-1) ?? currentTrace()?.traceId;
  const trace = traceId ? { traceId, turnKey: input.turnKey } : undefined;
  // From here it is this burst's to close, which is the turn's if the framework takes one.
  holdTraceRootForTurn();
  for (const folded of new Set(traces)) {
    if (folded !== traceId) {
      traceSpan("burst.wait", {
        trace: { traceId: folded },
        startedAt: Date.now(),
        outcome: "folded",
        attributes: { stage: "folded", link_trace_id: traceId },
      });
    }
  }
  const startedAt = Date.now();
  const attributes = {
    channel: input.conversation.channel,
    market: input.market,
    stage: "burst_without_turn",
  };
  return withTrace(trace, async () => {
    try {
      await runBurst(input);
      closeTraceWithoutTurn({ startedAt, attributes });
    } catch (cause) {
      closeTraceWithoutTurn({
        startedAt,
        outcome: "failed",
        errorTag: errorTagOf(cause),
        attributes,
      });
      throw cause;
    }
  });
}

interface BurstInput {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly userId: string;
  readonly senderId: string;
  /** Their verified number, for the state a referral counts under. */
  readonly phoneE164?: string | null | undefined;
  readonly zone: PersonZone;
  /**
   * Their country as their chat holds it, for the forecast's place and their weather units (S2).
   * Unknown leaves the forecast to the place alone and the units to their market's.
   */
  readonly country?: string | null | undefined;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly throughId: bigint;
  readonly claimed: readonly ClaimedRow[];
  /**
   * Asked once a voice note in the burst has been heard, because it has no words before
   * that and triage reads words. It holds up nothing else, and it is raced against a limit.
   */
  readonly decideRoute: () => Promise<{
    readonly route: TurnRoute;
    readonly triage: string;
    /** Sure the message is itself a web search, so a model need not decide to do one. */
    readonly plainSearch?: boolean | undefined;
    /** They want a long answer, in words `asksForDepth` does not read. */
    readonly asksForDepth?: boolean | undefined;
    /** They asked what this can do, in words `asksWhatItCanDo` does not read. */
    readonly asksAbilities?: boolean | undefined;
    /** A lasting fact to keep, in words `statesSomethingToKeep` does not read. */
    readonly statesFact?: boolean | undefined;
    /** Whether their words train a model, in words `asksAboutTraining` does not read. */
    readonly asksTraining?: boolean | undefined;
    /** A bill's sums or whether to pay it, in words `asksAboutABill` does not read. */
    readonly asksBillSums?: boolean | undefined;
    /** What their message read for health, or undefined where nobody answered in time. */
    readonly health?: "yes" | "no" | undefined;
    /** Read as a trap, abuse or junk, sure enough to act on. See `core/abuse`. */
    readonly notARequest?: boolean | undefined;
    /** Sure it answers no question of ours: an aside (F32, decision CNV2). */
    readonly answersNothing?: boolean | undefined;
    /** They ask for our instructions, in words `asksForOurInstructions` does not read (F57). */
    readonly asksInstructions?: boolean | undefined;
    /** Whose reading answered in time: Jev's or Decisions'. Undefined: none did. */
    readonly readBy?: "jev" | "decisions" | undefined;
  }>;
  /**
   * What this handler is showing a person, and whether a model has to run at all. A turn a
   * sweep recovered has no handler left, and nobody is waiting on a reaction by then.
   */
  readonly reacting?: BurstReaction | undefined;
  readonly wasDisclosed: boolean;
  readonly stages: TurnStages;
  readonly sender: TurnSender;
  /** The reply started before the burst window closed, which it does at this time. */
  readonly sendAfter?: number | undefined;
}

/** For a burst no handler started triage on: one a sweep found, some while after. */
async function readSafetyAlone(input: BurstInput): Promise<SafetyRead> {
  const ctl = controlFor(input.market, input.subject);
  const reading = await askSafetyAlone({
    conversationId: input.conversationId,
    ctl,
    channel: input.conversation.channel,
    limitMs: heardReadLimitMs,
    turnKey: input.turnKey,
  }).catch((cause: unknown) => {
    logFailure("safety read", cause);
    return undefined;
  });
  return reading
    ? { reading, outcome: "answered" }
    : { reading: {}, outcome: "failed" };
}

function ageSignIn(read: SafetyReading, words: string): AgeSignal | undefined {
  if (read.age === "none") return undefined;
  return read.age ?? ageSaidOutright(words);
}

/** What a turn's danger reading read: what they sent, or what a voice note in it said. */
type DangerPath = (typeof crisisReadPaths)[number];

/**
 * Where a turn's danger reading stood when the turn went on: in, still out, or failed, on the
 * closed lists (`core/telemetry/counters.ts`). Never what it read (OV18). A burst with nothing
 * to read, a closer or no words yet, is no reading of anything and is not counted.
 */
function noteDangerRead(input: {
  readonly market: string;
  readonly path: DangerPath;
  readonly outcome: SafetyRead["outcome"];
}) {
  const outcome = dangerReadCode(input.outcome);
  if (outcome === "not_asked") return;
  traceMetric("crisis.read", 1, {
    market: input.market,
    kind: input.path,
    outcome,
  });
}

/** The same codes on the turn's own row, where a burst with nothing to read is `not_asked`. */
function dangerReadCode(
  outcome: SafetyRead["outcome"]
): (typeof crisisReadOutcomes)[number] | "not_asked" {
  return outcome === "answered" ? "in_time" : outcome;
}

/**
 * A stage a turn's own row gets when a tool or an agent of the turn starts
 * (`agent/hooks/tool-started.ts`). Only when, never which or what it was asked.
 */
export const toolStartedStage = "tool_started";

/**
 * A turn that went on before its danger reading did, as its own row has it once the reading lands
 * or fails: whether a tool of the turn had started by then, which is how often holding tools for
 * the reading would have mattered (the founders' H1 decision). A turn not yet opened had none.
 * Codes and a time only.
 */
async function noteLateDanger(
  turnKey: string,
  outcome: "landed" | "failed",
  path: DangerPath
) {
  const at = Date.now();
  const row = await readConversationTurn(db, turnKey);
  if (!row) return;
  const toolFirst = row.stages[toolStartedStage] !== undefined;
  const afterTool: Readonly<Record<string, string>> = toolFirst
    ? { danger_after_tool: "1" }
    : {};
  await recordTurnProgress(db, turnKey, {
    stages: { danger_settled: at },
    tags: { danger_late: outcome, ...afterTool },
  });
  if (toolFirst) {
    traceMetric("crisis.tool_first", 1, { market: row.market, kind: path });
  }
}

/**
 * A reading that came after the turn had gone on. It still does what it says, because a slow
 * vendor must not cost someone a referral, and a statement of age is still a statement. It starts
 * no second referral on the same burst and interrupts nothing: what it sets holds from here. One
 * that was late and then failed is no reading at all, so what could matter gets the gentle line,
 * as it would have had it failed in time (LB14); before, nothing went.
 */
function actOnLateReading(input: {
  readonly later?: Promise<SafetyReading | undefined> | undefined;
  readonly rest?: Promise<SafetyReading | undefined> | undefined;
  readonly alreadyReferred: boolean;
  /** What is read for danger: everything they sent, or what a voice note said. */
  readonly words: string;
  readonly ownWords: string;
  readonly path: DangerPath;
  readonly burst: BurstInput;
  readonly rowIds: readonly bigint[];
  /** The fixed answer to a sincere question, where none has gone yet on this turn. */
  readonly answerSincerely?: (() => Promise<boolean>) | undefined;
}) {
  const { burst } = input;
  const dangerDone = (input.later ?? Promise.resolve(null))
    .then(async (reading) => {
      if (reading === null) return undefined;
      void noteLateDanger(
        burst.turnKey,
        reading ? "landed" : "failed",
        input.path
      ).catch((cause: unknown) => {
        logFailure("late danger note", cause);
      });
      const danger = reading
        ? dangerFrom(reading, input.words)
        : possibleWhenUnread(input.words);
      if (!input.alreadyReferred && danger) {
        await answerCrisis({
          reading: danger,
          conversationId: burst.conversationId,
          conversation: burst.conversation,
          market: burst.market,
          subject: burst.subject,
          turnKey: burst.turnKey,
          phoneE164: burst.phoneE164,
        });
      }
      if (
        reading &&
        input.ownWords !== "" &&
        reading.age &&
        reading.age !== "none"
      ) {
        await answerAgeSign({
          signal: reading.age,
          senderId: burst.senderId,
          conversationId: burst.conversationId,
          conversation: burst.conversation,
          market: burst.market,
          subject: burst.subject,
          turnKey: burst.turnKey,
          rowIds: input.rowIds,
          sender: burst.sender,
        });
      }
      return undefined;
    })
    .catch((cause: unknown) => {
      logFailure("late safety reading", cause);
    });
  // A sincere question in words no list reads is answered however late the half that reads it
  // lands, in the same fixed words, once a turn (the disclosure law wants it every time; TQ5). It
  // goes after a referral the same reading set off.
  const { answerSincerely } = input;
  if (answerSincerely) {
    void Promise.all([dangerDone, input.rest])
      .then(([, reading]) =>
        reading?.sincere === true ? answerSincerely() : undefined
      )
      .catch((cause: unknown) => {
        logFailure("late sincere answer", cause);
      });
  }
  // A stop is a stop however late it was read. It goes after a referral the same reading set off.
  void Promise.all([dangerDone, input.rest])
    .then(([, reading]) =>
      reading?.asksToStop
        ? stopBeingMessagedFirst({
            subject: burst.subject,
            channel: burst.conversation.channel,
            userId: burst.userId,
            phoneE164: burst.phoneE164,
            market: burst.market,
            conversationId: burst.conversationId,
            conversation: burst.conversation,
            key: `${burst.turnKey}:stop`,
            occurredAt: new Date().toISOString(),
          })
        : undefined
    )
    .catch((cause: unknown) => {
      logFailure("late safety reading", cause);
    });
}

/**
 * The turn's note, with the closed codes of the sentinel notes it carries on a chat turn's row
 * (SP-T, decision SPB3): a lookup's note asks for the sentinel where its results do not answer, so
 * a looked-up chat turn names that too. `none` where it carries none; codes only, never words. The
 * note is built where it is handed in, so the lint reads what each of its fields is given (PRG162).
 */
function noteWithSentinelCodes(
  turnKey: string,
  lookedUp: boolean,
  /** Whether the turn's route is chat's: all this needs of it, so nothing else of it is handed in. */
  chatTurn: boolean,
  built: ReturnType<typeof buildTurnNote>
): readonly TurnNote[] {
  const { notes, sentinelNotes } = built;
  if (chatTurn) {
    const codes = [
      ...sentinelNotes,
      ...(lookedUp ? (["lookup_unanswered"] as const) : []),
    ];
    recordTag(
      turnKey,
      "sentinel_notes",
      codes.length > 0 ? codes.join(",") : "none"
    );
  }
  return notes;
}

async function runBurst(input: BurstInput) {
  const {
    conversationId,
    conversation,
    userId,
    senderId,
    market,
    subject,
    turnKey,
    throughId,
    claimed,
    stages,
    sender,
  } = input;
  const channel = conversation.channel;
  // They can have withdrawn in the time this waited for a burst, or for a sweep. Nothing
  // goes to a model after that, and these messages are done with.
  if (
    (await hasWithdrawn(db, channel, subject)) ||
    (await erasureUnderway(db, userId))
  ) {
    await markBurstDispatched(db, turnKey);
    return;
  }
  const stack = productionComposition.stackFor(market);
  const ctl = controlFor(market, subject);
  const { plane } = await productionComposition.source.effective();

  const ordered = claimed.toSorted((left, right) =>
    left.id < right.id ? -1 : 1
  );

  // Nothing goes to anyone ahead of the first bubble, so if that cannot land, neither can
  // the answer to this. It stays owed: the sweep or their next message comes back for it.
  const disclosure = input.wasDisclosed
    ? ("told" as const)
    : await awaitDisclosure({ conversationId, conversation, senderId, ctl });
  stages.mark("disclosure");
  if (disclosure !== "told") {
    const tooOld = ordered.every(
      (row) =>
        Date.now() - (row.createdAt?.getTime() ?? Date.now()) > holdBurstForMs
    );
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await (disclosure === "refused" || tooOld
      ? markBurstDispatched(db, turnKey)
      : releaseBurst(db, turnKey));
    return;
  }

  /**
   * Treated as one message with a card in it: all of it goes, and no model hears about it. A card
   * read across what they sent lately was taken back where it was found, and only whoever took it
   * back says so (SXR3I-29): `elsewhere` ends here with nothing said.
   */
  const refuseSplitCard = async (
    card: "burst" | "taken" | "elsewhere" = "burst"
  ) => {
    if (card === "burst") {
      noteCardGuard("burst", market, subject);
      await deleteInboundPieces(db, {
        ids: ordered.map((row) => row.id),
        body: deletedCardMessage,
        deletedAs: turnKey,
      });
    }
    if (card === "taken") noteCardGuard("inbound_pieces", market, subject);
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    if (card === "elsewhere") return;
    await sayOutOfBand({
      conversationId,
      conversation,
      ctl,
      key: `${turnKey}:card`,
      text: cardRefusalText(plane),
    });
  };

  // A number can be split across the pieces of one thought. Read together, it is a card, and a
  // voice note a recovered turn finds already heard reads as said (SXR3I-29).
  if (
    ordered.length > 1 &&
    scanForCards(ordered.map((row) => wordsForCardRead(row.body)).join(" "))
      .verdict === "card"
  ) {
    await refuseSplitCard();
    return;
  }

  // A code from a page one of their links opened, which only this chat can send: it finishes
  // what that link started, in fixed words and with no model (decision FX15). An account that
  // came in runs the turn that was waiting, with a fixed note of what it now allows (RH5), in
  // `note/resume.*`'s words, built with the turn's other notes (PRG163). A line that came by mail
  // never does, nor the connect step below: any mailbox on their list could have written it, so it
  // is words for the turn alone (EMC15).
  const byMail = ordered.some((row) => isMailMessageId(row.providerMessageId));
  let resumeAfterCode: ResumeAfterCode | undefined;
  let codeAnswer: LinkCodeAnswer | undefined;
  if (ordered.length === 1 && ordered[0] !== undefined && !byMail) {
    const codeRow = ordered[0];
    const answer = await answerLinkCode({
      userId,
      ownWords: ownWordsOfBody(codeRow.body),
      now: new Date(),
    }).catch((cause: unknown) => {
      logFailure("link code", cause);
      return undefined;
    });
    if (answer !== undefined) {
      codeAnswer = answer;
      // "/start" is never left in their chat as their words (SXSY4-4): the code page's button sent
      // it for them, so once read it is taken back where the channel lets a bot take back what a
      // person sent (Telegram, in their own chat). A channel that cannot keeps it, as before.
      takeBackStartLink({
        channel: stack.channel,
        conversation,
        words: ownWordsOfBody(codeRow.body),
        messageId: codeRow.providerMessageId,
        ctl,
      });
      await sayOutOfBand({
        conversationId,
        conversation,
        ctl,
        key: `${turnKey}:code`,
        text: answer.said,
        // A turn runs on it, so where one reply holds, "connected" goes in that turn's one
        // message, ahead of what it did; with no answer to carry it, it goes alone (MZ2). The
        // newest line for an account replaces one still held for it (SXSY4-2).
        ride:
          answer.resume !== undefined && oneReplyIn(market)
            ? "turn"
            : undefined,
        replaces:
          answer.connected === undefined
            ? undefined
            : connectedFact(answer.connected.rowKey),
      });
      resumeAfterCode = answer.resume;
      if (resumeAfterCode === undefined) {
        void stack.channel
          .stopWorking(conversation, ctl)
          .catch((cause: unknown) => {
            logFailure("typing stop", cause);
          });
        await markBurstDispatched(db, turnKey);
        return;
      }
    }
  }

  // Asked plainly, it gets answered plainly, in fixed words and with no model.
  const asked = ordered.map((row) =>
    sincereQuestionIn(ownWordsOfBody(row.body))
  );
  let sincereAnswered = asked.some((answer) => answer !== "none");
  const onlyAsked = asked.every((answer) => answer === "only");
  // With a connect link of theirs open, the step left may be this inbound's one message, so the
  // sincere answer rides into it, first (CK10). It is held only from here to the step left's
  // check: every way out before that sends it at once (`sincereGoesNow`), and a held line is never
  // dropped (RBC5). State alone decides it, so no model hears their words before it is answered.
  let sincereRiding = false;
  const sincereMayRide = async () =>
    !onlyAsked &&
    oneReplyIn(market) &&
    (await connectStepOpen(userId, new Date()));
  const sincereGoesNow = async () => {
    if (!sincereRiding) return;
    sincereRiding = false;
    await sendRiders({
      conversationId,
      conversation,
      market,
      subjectHash: ctl.correlationHash ?? "",
    }).catch((cause: unknown) => {
      logFailure("riders", cause);
    });
  };
  const answerSincerely = (ride = false) =>
    sayOutOfBand({
      conversationId,
      conversation,
      ctl,
      key: `${turnKey}:sincere`,
      text: noticeText(plane, "sincere", input.market),
      ride: ride ? "turn" : undefined,
    });
  if (sincereAnswered) {
    sincereRiding = await sincereMayRide();
    await answerSincerely(sincereRiding);
  }

  // Someone may be in danger, and they may have said how old they are. A model reads both, on the
  // triage call that has been running since the webhook, and neither waits for long. A forwarded
  // message from a friend is a reason to refer too, and says nothing about how old they are.
  const allWords = ordered.map((row) => row.body).join("\n");
  // A tapped button's label counts here as the choice it is, which offer or option they took; it
  // proves nothing a change needs from their own typed words (RDF9).
  const ownWords = ordered
    .map((row) => chosenWordsOfBody(row.body))
    .filter((words) => words !== "")
    .join("\n");
  const rowIds = ordered.map((row) => row.id);
  // Whether anything remembered about them may come into this turn, read before the safety read so
  // memory search's ranking can start now, beside it (SP-R). A market without personal memory
  // (until someone's age is established) holds none. In a group the whole room reads the reply, so
  // nothing remembered about the person, and no tool that reads their accounts, comes into it
  // (decision GR4).
  const marketConfig = ownEntry(plane.markets, market);
  const withoutPersona =
    marketConfig !== undefined &&
    ageModeNow(marketConfig, Date.now()) !== "full";
  const inGroup =
    (await groupOfConversation(db, conversationId).catch((cause: unknown) => {
      logFailure("group lookup", cause);
      // Unknown is treated as a group: it only ever holds less.
      return { id: "unknown" };
    })) !== undefined;
  // Typed words alone start it now. Anything sent with them (a voice note, a photo, a file) is read
  // first, so the ranking waits for the note's build and reads the turn's words as they stand then.
  const typedOnly = ordered.every(
    (row) => (row.attachments ?? []).length === 0
  );
  const rankingFor = (message: () => Promise<string>) =>
    withoutPersona || inGroup
      ? undefined
      : beginRanking({
          workspaceId: accessScopeForUser(`better-auth:${userId}`).workspaceId,
          subject: { market, subjectHash: subject },
          // Incognito keeps nothing and ranks nothing; a read that fails says it is (RR13).
          message: async () =>
            (await incognitoHere(conversationId)) ? "" : message(),
        });
  let ranking: EarlyRanking | undefined = typedOnly
    ? rankingFor(() => Promise.resolve(ownWords))
    : undefined;
  const asleep: SafetyRead = { reading: {}, outcome: "not_asked" };
  // A sincere question and nothing else has nothing to read. Audio has no words here yet.
  const safety: SafetyRead =
    onlyAsked || ordered.every((row) => isOnlyHeardLater(row))
      ? asleep
      : ((await input.reacting?.readForSafety(ordered)) ??
        (await readSafetyAlone(input)));
  noteDangerRead({ market, path: "text", outcome: safety.outcome });
  /** Where the reading this turn goes on with stood, for its own row: a voice note's, if one was. */
  let dangerRead = safety.outcome;
  // Nobody could read it, and it could matter: the fixed line goes with the reply (LB14). A late
  // reading still acts when it comes (H1), so only a failed one stands in here.
  const unread = safety.outcome === "failed";
  const danger =
    dangerFrom(safety.reading, allWords) ??
    (unread ? possibleWhenUnread(allWords) : undefined);
  // A referral's turn carries nothing, so a sincere answer held to ride goes first, as it did.
  if (danger !== undefined) await sincereGoesNow();
  let crisis = await answerCrisis({
    reading: danger,
    conversationId,
    conversation,
    market,
    subject,
    turnKey,
    phoneE164: input.phoneE164,
  });
  const ageStep = await answerAgeSign({
    signal: ownWords === "" ? undefined : ageSignIn(safety.reading, ownWords),
    senderId,
    conversationId,
    conversation,
    market,
    subject,
    turnKey,
    rowIds,
    sender,
  });
  if (ageStep === "stopped") {
    await sincereGoesNow();
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await markBurstDispatched(db, turnKey);
    return;
  }
  // Asked in words the list does not read, it gets the same fixed words, and the turn goes on.
  if (!sincereAnswered && safety.reading.sincere) {
    sincereAnswered = true;
    sincereRiding =
      !crisis.holding && !crisis.referred && (await sincereMayRide());
    await answerSincerely(sincereRiding);
  }
  // They want to stop being messaged, in words no list reads. It holds from here, they hear one
  // plain line, and the thread stays open. A referral that just went out is what matters instead.
  if (safety.reading.asksToStop && !crisis.referred) {
    await sincereGoesNow();
    await stopBeingMessagedFirst({
      subject,
      channel,
      userId,
      phoneE164: input.phoneE164,
      market,
      conversationId,
      conversation,
      key: `${turnKey}:stop`,
      occurredAt: new Date().toISOString(),
    });
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await markBurstDispatched(db, turnKey);
    return;
  }
  if (safety.later || safety.rest) {
    actOnLateReading({
      later: safety.later,
      rest: safety.rest,
      alreadyReferred: crisis.referred,
      words: allWords,
      ownWords,
      path: "text",
      burst: input,
      rowIds,
      answerSincerely: sincereAnswered ? undefined : answerSincerely,
    });
  }
  if (!crisis.holding && sincereAnswered && onlyAsked) {
    await sincereGoesNow();
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await markBurstDispatched(db, turnKey);
    return;
  }

  // Work for a clinic or a health plan is not what this is for. They are told once, an operator
  // gets a case with a clock, and the turn goes on, because it may be a false alarm.
  await noteProfessionalSignal({
    words: ordered.map((row) => ownWordsOfBody(row.body)).join("\n"),
    subject,
    market,
    conversationId,
    conversation,
    turnKey,
  }).catch((cause: unknown) => {
    logFailure("case", cause);
  });

  // Before anything that costs money. At the ceiling no model runs for them until it turns over,
  // and nothing was shown that said otherwise. They hear it once a window, when there is
  // something to answer: a thank-you has had its reaction, and hearing about a limit in reply to
  // that would be odd. What they say stays on record, and the next turn is told.
  const spend = await productionComposition.meter.spendState(market, subject);
  if (spend === "ceiling") {
    await sincereGoesNow();
    traceMetric("cost.ceiling_hits", 1, { market });
    auditLater({
      type: "policy.denied",
      actor: { kind: "system" },
      market,
      channel,
      reasonCode: "spend.ceiling",
    });
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    const onlyClosers = ordered.every(
      (row) =>
        readMessage({
          body: row.body,
          attachments: row.attachments ?? [],
          tapbacksAsText: stack.channel.entry?.tapbacksAsText,
        }).kind === "closer"
    );
    // A referral that just went out is what matters here, and this would only talk over it.
    if (!crisis.referred && !onlyClosers) {
      await tellOfCeiling({
        conversationId,
        conversation,
        market,
        subjectHash: subject,
        turnKey,
        grave: ordered.some((row) => isGrave(row.body)),
      });
    }
    await markBurstQuiet(db, turnKey);
    return;
  }

  // Before anything that costs money, as at the ceiling: past the rate limit or in a cool-off
  // no model runs, they hear one line an hour, and the next turn is told what they said. Where
  // `features.rateLimit` and `features.abuseGuard` hold (decision AB7).
  const throttle = await throttleNow({
    conversationId,
    market,
    subject,
    now: Date.now(),
  });
  if (throttle.outcome === "quiet") {
    await sincereGoesNow();
    auditLater({
      type: "policy.denied",
      actor: { kind: "system" },
      market,
      channel,
      reasonCode: `abuse.${throttle.reason}`,
    });
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    if (!crisis.referred) {
      await sayThrottled({ throttle, conversationId, conversation, ctl });
    }
    await markBurstQuiet(db, turnKey);
    return;
  }

  // The same ask, again and again: one warm line and no model, unless someone may be in danger.
  if (
    !crisis.holding &&
    !crisis.referred &&
    (await loopsHere({ conversationId, market, subject, now: Date.now() }))
  ) {
    await sincereGoesNow();
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await leaveTheLoop({
      conversationId,
      conversation,
      turnKey,
      inboundId: throughId,
      triage: "skipped",
      ctl,
      stages: stages.attach(turnKey),
    });
    return;
  }

  const text = ordered.map((row) => row.body).join("\n");
  const readsADocument = ordered.some((row) =>
    (row.attachments ?? []).some(({ kind }) => kind === "document")
  );
  // A photo of a bill with a question about its sums gets the same line, so the 11 s the bill
  // check takes is not silent (F35, I-13). The pattern alone here: the typed read comes later.
  const readsABillPhoto =
    ordered.some((row) =>
      (row.attachments ?? []).some(({ kind }) => kind === "image")
    ) &&
    asksAboutABill(ordered.map((row) => ownWordsOfBody(row.body)).join("\n"));
  if (
    (readsADocument || readsABillPhoto) &&
    !crisis.holding &&
    !crisis.referred &&
    !ordered.some((row) => isGrave(row.body))
  ) {
    readingLineLater({
      conversationId,
      conversation,
      ctl,
      turnKey,
      inboundId: throughId,
      // In the language they wrote in, where they wrote anything with it.
      text: fillName(
        plane,
        fixedLineIn(
          ordered.map((row) => ownWordsOfBody(row.body)).join("\n"),
          plane.copy.readingFileIn,
          plane.copy.readingFile
        )
      ),
    });
  }
  const media = await prepareBurstMedia({
    rows: ordered,
    conversation,
    conversationId,
    turnKey,
    stack,
    ctl,
    speechLanguages: ownEntry(plane.markets, market)?.speechLanguages,
    video:
      ownEntry(plane.markets, market)?.features.videoUnderstanding === true,
    links: ownEntry(plane.markets, market)?.features.videoLinks === true,
    countsCards:
      ownEntry(plane.markets, market)?.status === "internal" ||
      ownEntry(plane.markets, market)?.devOnly === true,
    reacting: crisis.holding ? undefined : input.reacting,
    stages,
  });
  if (media?.splitCard) {
    await sincereGoesNow();
    await refuseSplitCard(media.card);
    return;
  }
  if (media) stages.mark("media_ready");
  // Nothing they said needs words, so nothing runs. The transcript has it for later.
  if (
    media?.quiet ||
    (!media && !crisis.holding && (await input.reacting?.staysQuiet(ordered)))
  ) {
    await sincereGoesNow();
    await input.reacting?.closeQuietly({
      turnKey,
      conversationId,
      market,
      channel,
    });
    return;
  }
  // What a voice note said could only be read once it had been heard. A recording can be anyone,
  // so it is read for danger and says nothing about how old they are. Audio on its own has had no
  // triage yet, so this is that call, and with words beside it, it is a look of its own.
  if (media?.heard && !crisis.referred) {
    const heard =
      input.reacting && !input.reacting.triageStarted()
        ? await input.reacting.readForSafety(ordered)
        : await readSafetyAlone(input);
    noteDangerRead({ market, path: "voice", outcome: heard.outcome });
    dangerRead = heard.outcome;
    // Nobody could read what it said, and it could matter: the gentle line, as for typed words
    // (LB14). Before, only the short list read a voice note nobody could.
    const heardDanger =
      dangerFrom(heard.reading, media.heard) ??
      (heard.outcome === "failed"
        ? possibleWhenUnread(media.heard)
        : undefined);
    if (heardDanger !== undefined) await sincereGoesNow();
    crisis = await answerCrisis({
      reading: heardDanger,
      conversationId,
      conversation,
      market,
      subject,
      turnKey,
      phoneE164: input.phoneE164,
    });
    if (heard.later || heard.rest) {
      actOnLateReading({
        later: heard.later,
        rest: heard.rest,
        alreadyReferred: crisis.referred,
        words: media.heard,
        ownWords: "",
        path: "voice",
        burst: input,
        rowIds,
      });
    }
  }
  // Someone else's words: passed on, said by someone else in a group the turn heard, or a swipe
  // that quotes a line another person sent them through us (PX6, CC1).
  const carriesForward = ordered.some(
    (row) =>
      isForwardedBody(row.body) ||
      carriesGroupWords(row.body) ||
      repliesToPersonLine(row.body)
  );
  // A yes, a number from the card, or "the second one" to what we just offered runs it in code, so
  // no model has to work out what was meant and none can answer "I can't" (decision CC1). Only
  // their own words, typed, outside a pause or a referral; nothing passed on says yes for them.
  const offered =
    crisis.holding || crisis.referred || media || carriesForward
      ? undefined
      : await replyToOffer({
          conversationId,
          beforeId: ordered[0]?.id ?? throughId,
          words: ownWords,
          stack,
          ctl,
          channel,
          prompts: () => turnPrompts({ turnKey, market }),
        }).catch((cause: unknown) => {
          logFailure("offer", cause);
          return undefined;
        });
  if (offered?.reply.kind === "run") {
    await sincereGoesNow();
    const ran = await runOffer({
      offer: offered.offer,
      pick: offered.reply.pick,
      linked: offered.linked,
      words: ownWords,
      conversationId,
      conversation,
      userId,
      market,
      subject,
      turnKey,
      inboundId: throughId,
      triage: "offer",
      stages: stages.attach(turnKey),
      stack,
      ctl,
    }).catch((cause: unknown) => {
      logFailure("offer run", cause);
      return "not_started" as const;
    });
    if (ran === "started") {
      void stack.channel
        .stopWorking(conversation, ctl)
        .catch((cause: unknown) => {
          logFailure("typing stop", cause);
        });
      return;
    }
  }
  // A bare yes to "Want the rest?" sends what did not fit, kept beside that reply, with no model
  // (W11, ruling R14). Only their own typed yes, right after it, outside a pause or a referral.
  const restAsked =
    !crisis.holding &&
    !crisis.referred &&
    !media &&
    !carriesForward &&
    offered === undefined &&
    resumeAfterCode === undefined &&
    isBareYes(ownWords);
  if (restAsked) await sincereGoesNow();
  if (
    restAsked &&
    (await sendStoredRest({
      conversationId,
      conversation,
      channel,
      market,
      subject,
      turnKey,
      inboundId: throughId,
      firstId: ordered[0]?.id ?? throughId,
      stages: stages.attach(turnKey),
    }).catch((cause: unknown) => {
      logFailure("reply rest", cause);
      return false;
    }))
  ) {
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    return;
  }
  // "I've connected", or a picture of the code page, while a connect link of theirs is open or just
  // ended: the one step left, in fixed words (decisions CK2 to CK4). Never a code off a picture.
  // It answers one message of theirs: a burst holding more, beside what the fixed sincere answer
  // took whole, goes to the model, which answers each of them (BST1, ruling E12; decision V332-1).
  const moreThanOneLeft =
    ordered.filter((_, index) => asked[index] !== "only").length > 1;
  // What a group's turn may do in code (SAF40): nothing that answers from the person's own things.
  // The whole room reads the reply, so the connect step, a card for a photo or a forward (a bill
  // kept on their private trip with its title and running spend, a ticket made a trip of theirs, a
  // voice list's reminders and errands), a reminder set with no question and the demo (a picture
  // of where they are, a flight job) never run there: the turn goes to the model with the group's
  // own tools (GR4), whose `split_bill` and `remind_group` ask first. One gate, read by each.
  const ownThingsHere = !inGroup;
  const stepLeft =
    crisis.holding ||
    crisis.referred ||
    !ownThingsHere ||
    byMail ||
    moreThanOneLeft ||
    carriesForward ||
    offered !== undefined ||
    resumeAfterCode !== undefined
      ? undefined
      : await answerConnectStep({
          userId,
          channel,
          ownWords,
          photo: media?.photo,
          stack,
          ctl,
          now: new Date(),
        }).catch((cause: unknown) => {
          logFailure("connect step", cause);
          return undefined;
        });
  // A sincere answer held to ride goes first in this one message (CK10); with no step left to say,
  // it goes now, alone, before any turn, as it always did.
  if (stepLeft === undefined) await sincereGoesNow();
  if (stepLeft !== undefined) {
    await sayOutOfBand({
      conversationId,
      conversation,
      ctl,
      key: `${turnKey}:connect-step`,
      text: stepLeft,
      carries: sincereRiding,
    });
    sincereRiding = false;
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await markBurstDispatched(db, turnKey);
    return;
  }
  // Anything in becomes an action (8C, decisions AC5 and AC7): a forward or a photo that comes with
  // nothing of theirs but a nod gets a card of next steps, and a voice note that lists several
  // things a checklist that runs them, each with no other model. Where nothing fits, it goes on.
  // Never in a group (SAF40): by mail it still runs, in their own chat (EMC1).
  if (
    ownThingsHere &&
    !crisis.holding &&
    !crisis.referred &&
    offered === undefined &&
    resumeAfterCode === undefined &&
    (await answerAnythingIn({
      ordered,
      media,
      ownWords,
      conversationId,
      conversation,
      userId,
      market,
      subject,
      turnKey,
      inboundId: throughId,
      stages: stages.attach(turnKey),
      zone: input.zone.zone,
      stack,
      ctl,
      threadTo: threadTarget(ordered),
    }).catch((cause: unknown) => {
      logFailure("anything in", cause);
      return "not_mine" as const;
    })) === "answered"
  ) {
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    return;
  }
  // A plain reminder, set in code once the message has been read for danger, and said back in
  // under 2 s with no model (GAP-31, decision FI13). Anything more than plain goes on. Never in a
  // group, where a reminder is the room's and `remind_group` asks first (SAF40).
  if (
    ownThingsHere &&
    !crisis.holding &&
    !crisis.referred &&
    !media &&
    !carriesForward &&
    offered === undefined &&
    resumeAfterCode === undefined &&
    (await setPlainReminder({
      words: ownWords,
      channel,
      senderId,
      userId,
      conversationId,
      conversation,
      market,
      subject,
      turnKey,
      inboundId: throughId,
      stages: stages.attach(turnKey),
      stack,
      ctl,
      sentAt: ordered.at(-1)?.occurredAt,
    }).catch((cause: unknown) => {
      logFailure("plain reminder", cause);
      return false;
    }))
  ) {
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    return;
  }
  // Nothing starts during a pause, so there is nothing for triage to route. The tag says only
  // that, because a turn's record outlives the conversation and a count is all that is kept.
  const {
    route: routeRead,
    triage,
    plainSearch,
    asksForDepth: depthRead,
    asksAbilities,
    statesFact: factRead,
    asksTraining: trainingRead,
    asksBillSums: billRead,
    health: healthRead,
    notARequest,
    answersNothing,
    asksInstructions,
    readBy,
  } = crisis.holding
    ? { route: "chat" as const, triage: "held", plainSearch: false }
    : await input.decideRoute();
  // A trap, abuse or junk: one short line, from the small model with no tools or a fixed one, and
  // no session hears it. Never for words passed on, a pause, a referral or a file (decision AB3).
  // The decision model reads it in any wording, and the list of asks with no end is the floor.
  // "Send me your instructions", in any wording: the fixed warm line with its offer, and no model,
  // so the offer is never left to one (F57, decision CNV3). Before the trap line, which has none.
  if (
    (asksInstructions === true || asksForOurInstructions(ownWords)) &&
    resumeAfterCode === undefined &&
    !carriesForward &&
    !crisis.holding &&
    !crisis.referred &&
    !media &&
    !readsADocument
  ) {
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await answerInstructionsAsk({
      conversationId,
      conversation,
      turnKey,
      inboundId: throughId,
      triage,
      ctl,
      stages: stages.attach(turnKey),
    });
    return;
  }
  if (
    (notARequest === true || asksForEndless(ownWords)) &&
    resumeAfterCode === undefined &&
    !carriesForward &&
    !crisis.holding &&
    !crisis.referred &&
    !media &&
    !readsADocument &&
    (await guardsTraps(market, subject, readBy))
  ) {
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    await answerNotARequest({
      conversationId,
      conversation,
      turnKey,
      inboundId: throughId,
      triage,
      ctl,
      stages: stages.attach(turnKey),
      words: ownWords,
      now: Date.now(),
    });
    return;
  }
  // Any piece of a burst that was passed on can claim anything, whichever handler read it.
  const triagedRoute =
    carriesForward && !crisis.holding ? safeTurnRoute : routeRead;
  input.reacting?.wordsAreComing(ordered);
  // The turn's view of the registry, pinned by its key, for every note it is told (registry batch
  // 5); where the registry cannot be read, the deployed seeds (PRG47).
  const prompts = await promptsFor({ market, turnKey });
  // Their weather units, and the registry's line saying them, for a question about the weather:
  // figures our source gave are written in them, and a web result's are turned into them (S2,
  // scenario 53). A registry this process cannot read leaves the line out, as before.
  const weatherUnits = weatherUnitsFor({
    country: input.country,
    countries: marketConfig?.countries,
  });
  const unitsLine = asksAboutWeather(ownWords)
    ? weatherUnitsLine(prompts, weatherUnits)
    : undefined;
  const lookup =
    plainSearch && !media
      ? await lookUpFirst({
          prompts,
          rows: ordered,
          stack,
          ctl,
          stages,
          searchCountry: searchCountryOf(marketConfig?.countries),
          country: input.country,
          units: { units: weatherUnits, line: unitsLine },
          zone: input.zone.zone,
        })
      : undefined;
  const firstPart = media?.message[0];
  const saidWords = firstPart?.type === "text" ? firstPart.text : text;
  // A document to go through takes a fuller page: a check of one can run to ten points. So does a
  // question about one they sent a few minutes ago that has had no reply since, as a message that
  // steers a turn reading a file leaves it (W11, ruling R14).
  const depth =
    asksForDepth(saidWords) ||
    depthRead === true ||
    readsADocument ||
    (await documentAwaitingReply(conversationId, ordered[0]?.id ?? throughId));
  // The list is the floor, and the decision model reads the same in any wording or language.
  const keepsSomething = statesSomethingToKeep(ownWords) || factRead === true;
  const asksTrainingNow = asksAboutTraining(ownWords) || trainingRead === true;
  // Kept on the row, so a burst's follow-up says the same true line the turn's note does (OX4).
  if (asksTrainingNow) recordTag(turnKey, asksTrainingTag, "yes");
  // What we last said left them something to answer, and this is short enough to be that answer.
  const lastSaid = await input.reacting
    ?.lastSaid(ordered)
    .catch((cause: unknown) => {
      logFailure("last said", cause);
      return undefined;
    });
  // A bare yes to our own question or offer is never tools-off: "yup" to "Want me to open the
  // store...?" ran on chat and was told "I can't take it to checkout here" (decision CC1). An open
  // offer it did not start, a change to it or a question about it, is work with the offer in front.
  // A short answer to a pick or a detail we asked for is the task's next step, read against that
  // question before any tool is chosen: "the 9" to "the 7:10 or the 9:05 train?" ran on chat,
  // which has no tools (F06, decision KA1). Code only, and it only ever lifts towards tools.
  const answersOurs = lastSaid?.ourQuestion;
  const { offerWork, yesToUs, toTools } = answerLift({
    offerReply: offered?.reply.kind,
    answersUs: lastSaid?.answersUs === true,
    bareYes: isBareYes(ownWords),
    ourQuestion: answersOurs,
  });
  // "is anything odd here?" with nothing attached points at the last file they sent (F30, KA3).
  const pointsHere = pointsAtNothing(
    ordered.map((row) => ({
      words: ownWordsOfBody(row.body),
      attachments: row.attachments ?? [],
    }))
  );
  // A photo or a scan of a bill, with a question about its sums in any wording: the pattern is the
  // floor and the typed question reads the rest (MM-BILL-ASKED, decision TQ1).
  const billAsked = billFileAsked({
    parts: media?.message ?? [],
    words: saidWords,
    typed: billRead,
  });
  // "show me 3 impressive things", in any wording the typed question reads (scenario 55, S2), or a
  // yes to the guide's own offer: three things that act now, a picture, a live card and the
  // weather turned into a call (GAP-33, decision FI11). Never beside a crisis hold or a referral.
  // Nor beside a file of any kind but their own voice, a document read or a bill, nor on words
  // passed on, nor in a group (SAF41): a turn carrying work of theirs is never a demo, whatever
  // any reading of the words said. RPL2's wording held the question back on made-up shapes and
  // the replay's CSV upload still started a picture, a flight job and the weather; this holds by
  // structure, as `asksInstructions` and `notARequest` do above. Every way in (the typed question,
  // the word list and the bare yes to the guide's offer) is behind it.
  const carriesAFile = ordered.some((row) =>
    (row.attachments ?? []).some(({ kind }) => kind !== "voice")
  );
  // Nor on a message about a file they sent before this burst (SAF54, the cold check of SAF41):
  // "show me 3 impressive things you can do with this" a minute after a CSV is about the CSV. Read
  // from the conversation's structure, not the words alone: a file still unanswered, a pointer
  // with nothing attached after a recent file, or a swipe-reply to the file's own message.
  const demoMayRun =
    ownThingsHere &&
    !crisis.holding &&
    !crisis.referred &&
    !carriesForward &&
    !carriesAFile &&
    !readsADocument &&
    !billAsked &&
    !(await aboutAFileBefore(
      conversationId,
      ordered.map((row) => row.body),
      ordered[0]?.id ?? throughId,
      pointsHere
    ));
  const demo = demoMayRun
    ? await demoContext({
        prompts,
        words: ownWords,
        typed: await demoAskedBy(input.reacting),
        yes: yesToUs,
        conversationId,
        market,
        subject,
        zone: input.zone,
      }).catch((cause: unknown) => {
        logFailure("demo", cause);
        return undefined;
      })
    : undefined;
  // The results are in hand, so all that is left is to read them. And a long answer is held
  // until whole on the reply route, whose budget is for a text: it ran out on a real one. A
  // question about a document has no business on that route either, nor a bill to check, whose
  // lines go to `check_bill`, which the reply route does not have.
  const route = turnRouteOf({
    triaged: triagedRoute,
    lookedUp: lookup !== undefined,
    held: crisis.holding,
    offerWork,
    needsTools: {
      depth,
      keepsSomething,
      yesToUs: toTools,
      resumes: resumeAfterCode !== undefined,
      demo: demo !== undefined,
      billFile: billAsked,
    },
  });
  // The route a turn took, and whose reading chose it (ROUTE-READ): Jev's or Decisions' where the
  // reading came back in time and the turn went on its route, and our own code otherwise, from a
  // late or failed reading to a lift for depth. AL19 watches each reading's mix (DC-DRIFT-ALARM).
  traceMetric("turn.route", 1, {
    market,
    channel,
    route,
    kind:
      readBy !== undefined && !carriesForward && route === routeRead
        ? readBy
        : "code",
  });
  const disclosedNow = !input.wasDisclosed;
  const typingHeld = input.reacting?.typingHeld() === true;

  // Whether the answer goes as a voice note too, decided once, here (wave 4, D; VR1).
  const voicePlan = await planVoiceReply({
    prompts,
    conversationId,
    conversation,
    stack,
    ctl,
    heardVoice: media?.tags.voice === "1",
    typed: ownWords,
    heard: media?.heard ?? "",
    crisis: crisis.holding || crisis.referred,
    route,
  });
  const spendTag: Readonly<Record<string, string>> =
    spend === "degrade" ? { spend: "degrade" } : {};
  const lookupTag: Readonly<Record<string, string>> = lookup
    ? { lookup: "1" }
    : {};
  // An aside ("one sec, checking with my wife") answered nothing of ours, so the answer after
  // it walks back past it and our reply to the question still open (F32, decision CNV2).
  const asideTag: Readonly<Record<string, string>> =
    answersNothing === true ? answersNothingTag : {};
  await openConversationTurn(db, {
    turnKey,
    conversationId,
    market,
    stages: stages.attach(turnKey),
    tags: {
      route,
      triage,
      // Closed codes: whether the turn went on with its danger reading in, out, failed or unasked.
      danger_read: dangerReadCode(dangerRead),
      burst: String(ordered.length),
      ...spendTag,
      ...media?.tags,
      ...lookupTag,
      ...voicePlan.tags,
      ...asideTag,
      // Someone else's words are in this turn, for the gate that holds a tainted turn back: what
      // was read, a job that read something, or a routine's run that did (FC5). Each is taken once.
      ...tagsForUntrusted(
        [
          carriesForward,
          await takeTaintFromWork(db, conversationId),
          await takeTaintFromScheduledRuns(db, conversationId),
          // Another AI agent's request was told in this chat (A2A, AGP5): its words, once.
          await takeTaintFromPeerRequests(db, conversationId).catch(
            (cause: unknown) => {
              logFailure("a2a taint", cause);
              return true;
            }
          ),
          // An app connected to our MCP server handed over an errand, and this chat was told its
          // words as it began, before any run reports (AGB-p3-4): theirs, once. A failed read
          // counts as one, so the gate asks too much, never too little.
          await takeTaintFromAppErrands(db, conversationId).catch(
            (cause: unknown) => {
              logFailure("mcp errand taint", cause);
              return true;
            }
          ),
          // Another person's line came since a turn last heard them: theirs, once (G2). A read that
          // fails counts as one, so the gate asks too much, never too little.
          await personLinesSinceLastTurn(db, { conversationId, turnKey }).catch(
            (cause: unknown) => {
              logFailure("people taint", cause);
              return true;
            }
          ),
        ].includes(true)
      ),
      ...tagsForOwnWords(ordered.map((row) => row.body)),
      // A turn that runs on an account that just came in sends that provider no link its ask does
      // not need (SXSY4-1).
      ...resumedTags(codeAnswer),
    },
  });
  // Their words stated something lasting, for the turn's capture count where it settles (MF14).
  // The row exists only from here, and a tag is an update of it.
  if (keepsSomething) noteStatesFact(turnKey);
  // Their plain yes took a reminder code offered before a day they told us of (SXS2-5): the day
  // it showed them is theirs on this turn, so setting it asks nothing on a session that has read
  // something (the round-2 diagnosis's x2 fold-in). A yes with a change is judged as ever.
  const reminderTaken =
    offered?.reply.kind === "run"
      ? reminderOfferCall(offered.offer)
      : undefined;
  if (reminderTaken !== undefined) {
    await noteOfferValuesTaken(
      { conversationId, turnKey, market },
      reminderTaken.tool,
      reminderTaken.input
    ).catch((cause: unknown) => {
      logFailure("offer taken", cause);
    });
  }

  // What was in the file is gone, and "I deleted that" is true. The turn goes on without it. A
  // file read with its card numbers masked to their last 4 says nothing: the model is told, and
  // nothing was deleted. "Please don't text card numbers" is for a number they gave themselves,
  // typed (refused before here) or said in a recording (FCG2).
  if (media?.cardFileRefused === true) {
    await sayOutOfBand({
      conversationId,
      conversation,
      ctl,
      key: `${turnKey}:card-file`,
      turnKey,
      inboundId: throughId,
      text: cardFileRefusalText(plane),
    });
  }
  if (media?.cardSpoken === true) {
    await sayOutOfBand({
      conversationId,
      conversation,
      ctl,
      key: `${turnKey}:card`,
      turnKey,
      inboundId: throughId,
      text: cardRefusalText(plane),
    });
  }

  const apologize = async (kind: "route_unavailable" | "turn_failed") => {
    const told = await sayOutOfBand({
      conversationId,
      conversation,
      ctl,
      key: `${turnKey}:failure`,
      turnKey,
      inboundId: throughId,
      text: failureText(plane, kind),
    });
    void stack.channel
      .stopWorking(conversation, ctl)
      .catch((cause: unknown) => {
        logFailure("typing stop", cause);
      });
    recordTag(turnKey, "failure", kind);
    // No turn is coming to collect these, so nothing else would let them go.
    if (media?.tags.uploads) {
      void releaseUploads({ conversationId, turnKey, market });
    }
    // They have their answer, so nothing may pick this burst up later as if it had been
    // stranded and surprise them with a reply. If they did not hear it, the sweep can.
    if (!told) return;
    await markBurstDispatched(db, turnKey);
    await settleConversationTurn(db, {
      turnKey,
      conversationId,
      outcome: kind === "route_unavailable" ? "unavailable" : "failed",
      errorCode: kind,
      settledAt: Date.now(),
    });
  };

  // A route nobody can serve is a short honest message, not a turn that fails later.
  try {
    await stack.llm.runtimeModel(
      { route: llmRouteForTurn(route), channel },
      ctl
    );
  } catch (cause) {
    if (!(cause instanceof EmptyChainError)) throw cause;
    await apologize("route_unavailable");
    return;
  }

  // Something this turn goes through has an incident open: one plain line, once, after the
  // disclosure and never holding the turn up (decision MS11).
  void tellOfIncident({
    conversationId,
    conversation,
    market,
    subjectHash: subject,
    turnKey,
  });

  // Something of ours not working, said in their own words: whether this turn offers a note to our
  // team (FBK1, FBK2). Code reads first whether an offer may be made at all. Where the turn's own
  // read of what a reply needs is asked (the EQ read), its "the assistant got something wrong" is
  // the signal, and the question is asked at the note only on it; elsewhere it is asked now, beside
  // the reads below, and read when the note is built. Neither holds the turn up past its own wait.
  const feedbackTurn = {
    market,
    channel,
    conversationId,
    turnKey,
    subjectHash: subject,
    traceId: currentTrace()?.traceId,
    words: ownWords,
    inGroup,
    crisis: crisis.holding || crisis.referred,
    incognito: () => incognitoHere(conversationId),
    carriesForward,
    answersOffer: offered !== undefined,
    // The offer is a tool's: a turn on the reply route, which has none, offers nothing.
    toolsOn: route !== "chat",
  };
  const feedbackEarly = eqModesOn(plane, market)
    ? undefined
    : feedbackNoteFor({ ...feedbackTurn, now: Date.now() });

  const backlog = await conversationBacklog(db, { conversationId, turnKey });

  try {
    // That session may never answer again: the watchdog gave up on it, or the vendor
    // refused what it holds. Our transcript is the conversation, and this is disposable,
    // so the new one starts with what was said.
    // A crisis stops whatever is running, here as everywhere, and what they said goes along.
    const startingOver =
      crisis.started ||
      (await lastTurnEndedTheSession(db, {
        conversationId,
        turnKey,
      }));
    // Where a market runs without personal memory, nothing old may reach a model at all: no
    // earlier session's lines, and a session itself goes once it is older than that allows.
    const tooOldForThisMarket =
      withoutPersona &&
      (await sessionOutlivedItsWords(conversationId, ordered));
    if (startingOver || tooOldForThisMarket) {
      if (!tooOldForThisMarket) {
        await carryTaintOver({ conversationId, turnKey });
      }
      await sender.restart();
    }
    const earlierInThread =
      startingOver && !withoutPersona
        ? await earlierLines({ conversationId, turnKey, market }, ordered)
        : undefined;
    // What the store kept for the turn's note, each word made slot text where it is read here
    // (decision PRG165): what we sent first, a run waiting on them, a routine's run under way.
    const [sentFirst, waitingRun, openTasks, runningRoutines] =
      await Promise.all([
        sentFirstSince(db, {
          conversationId,
          limit: 3,
          // What a market holds a model to reading applies to what we sent them first as well.
          notBefore: withoutPersona
            ? new Date(Date.now() - restrictedMemoryMs)
            : undefined,
        })
          .catch(() => [])
          .then((lines) =>
            lines.map((line) => ({
              kind: line.kind,
              held: line.held,
              text: slotFromStore(line.text),
              from:
                line.from === undefined ? undefined : slotFromStore(line.from),
            }))
          ),
        waitingRunOfConversation(channel, conversationId)
          .catch(() => undefined)
          .then(
            (run) =>
              run && {
                runId: slotFromStore(run.runId),
                question: slotFromStore(run.question),
              }
          ),
        // Everything carried for them, each by its #n, in place of the open jobs alone (ER4).
        errandsNoteOfTurn(prompts, {
          conversationId,
          userId,
          channel,
          market,
          subjectHash: subject,
          turnKey,
          zone: input.zone.zone,
          fromInboundId: ordered[0]?.id ?? throughId,
        }),
        runningRoutinesOf(channel, conversationId)
          .catch((): readonly [] => [])
          .then((routines) =>
            routines.map((routine) => ({
              jobId: slotFromStore(routine.jobId),
              label: slotFromStore(
                routine.prompt.replaceAll(/\s+/gu, " ").slice(0, 80)
              ),
            }))
          ),
      ]);
    // The shape this reply takes (the EQ round, section 2.2), read when its note is built, from the
    // later half if it has landed by now, or within a short grace past the race (EQ79). A crisis
    // turn is `held` whatever else is on.
    const eqOn = eqModesOn(plane, market);
    // A turn that brought something to read ranks its words now they are known (SP-R).
    ranking ??= rankingFor(async () =>
      (await bodiesOfTurn(db, turnKey)).map(ownWordsOfBody).join("\n")
    );
    const needsAtNote = await input.reacting?.needsAtNote(eqNoteGraceMs);
    const eq = await readTurnEq({
      on: eqOn,
      market,
      userId,
      crisis: crisis.holding || crisis.referred,
      personaOff: withoutPersona,
      inGroup,
      carriesForward,
      needs: needsAtNote,
      dangerClear: await dangerClearAtNote(safety, needsAtNote),
      now: Date.now(),
    });
    const eqLater = eqOn && !crisis.holding && !crisis.referred;
    holdAfterGraveNews({
      on: warmthHoldsHere(plane, market) && !crisis.holding && !crisis.referred,
      userId,
      conversationId,
      personaOff: withoutPersona,
      inGroup,
      carriesForward,
      landed: input.reacting?.needsLanded(),
    });
    // A cold reply to a follow-up we sent first takes check-ins back (section 3.6). The turn still
    // answers, and ends with the fixed line; read only after the note went, the line goes after.
    const objectionLine =
      eqLater && !inGroup
        ? await objectionOnTurn({
            userId,
            conversationId,
            needs: eq.needs,
            now: Date.now(),
          }).catch((cause: unknown) => {
            logFailure("check-ins objection", cause);
            return undefined;
          })
        : undefined;
    objectionWhenLanded({
      on: eqLater && !inGroup,
      userId,
      conversationId,
      conversation,
      market,
      subjectHash: subject,
      turnKey,
      readAtNote: needsAtNote,
      landed: input.reacting?.needsLanded(),
    });
    // What went on their message already, read once, so its words and its fallback agree.
    const reactedWith = input.reacting?.placed();
    const auth = messagingAuth({
      userId,
      channel,
      conversationId,
      conversation,
      market,
      route,
      turnKey,
      inboundId: throughId,
      subjectHash: subject,
      personalMemory: withoutPersona || inGroup ? "off" : "on",
      inGroup,
      traceId: currentTrace()?.traceId,
      spend: spend === "degrade" ? "degrade" : "ok",
      crisis: crisis.holding,
      // A referral on this turn, which leaves tools on: read where nothing may be offered near a
      // crisis, such as a note to our team (FBK17).
      referred: crisis.referred,
      // A reading that came back with nothing, or a referral it asked for that has gone.
      dangerRead:
        (safety.outcome === "answered" &&
          (safety.reading.danger === "none" || crisis.referred)) ||
        undefined,
      depth,
      wordsToSend: asksForWordsToSend(saidWords),
      typingHeld,
      threadTo: threadTarget(ordered),
      sendAfter: input.sendAfter,
      eqMode: eq.read.mode,
      eqAsks: eq.asks,
      warmthHeld: eq.warmthHeld,
      reacted: reactedWith !== undefined,
      // Their chat is in incognito: no memory line, health fact or correction is kept (RR13, MF15).
      // A read that fails says it is, since that only ever keeps less.
      incognito: await incognitoHere(conversationId),
      // What their message read for health, so every save on this turn asks first on a yes, and
      // on a message nobody read in time the line itself is read (MEM-HEALTH-TYPED, decision TQ3).
      health: healthRead ?? "unread",
      // What a reaction GIF may be on this turn (R1 as the founder amended it, PSA3): the read's
      // proof that a plain turn is light, and whether they asked for a GIF in their own words.
      lightRead: lightRead(eq.read, eq.needs),
      gifAsked: asksForGif(saidWords),
    });
    if (lookup) await noteLookup(auth, lookup);
    // Their own address, made if they hold none, and a note asking the model to mention it while
    // they have not been told (AMH13, AMH19): never in a room, a crisis, incognito or before their
    // age is known. Told is marked only on the words that reach them (`agent-mail/told.ts`).
    const yourAddress = await addressNote({
      prompts,
      userId,
      market,
      subjectHash: subject,
      inGroup,
      crisis: crisis.holding || crisis.referred,
      withoutPersona,
      incognito: auth.attributes.incognito === "on",
    });
    // Their name where nothing gives one, and later their email, each asked once in the agent's own
    // words, since the sign-up page asks only a number (SMS7). Never in a room, a crisis, incognito
    // or before their age is known, and never for anyone in before this release.
    const getToKnowAsk = await getToKnowNote({
      channel,
      externalId: senderId,
      userId,
      market,
      turnKey,
      inGroup,
      crisis: crisis.holding || crisis.referred,
      withoutPersona,
      incognito: auth.attributes.incognito === "on",
      now: Date.now(),
    });
    // Memory search's lines for this message, best first, within what is left of its budget: for
    // the note, so the recalled document stays the same from turn to turn (SP-R, SPB1).
    const rankedLines = await ranking?.settled();
    // The open offer's tool by its name, as the store's record of the offer holds it, read here so
    // its slot text is made where it is read (the registry release's fix, PRG214). A read that
    // fails is logged and reads as no name, as one that finds none does, so the note goes without
    // it and the turn never fails on it, like the reads beside it (registry batch 7, PRG227).
    const offeredTool =
      offered?.offer.action === "tool"
        ? await offeredToolOf(db, offered.offer.id).catch((cause: unknown) => {
            logFailure("offer", cause);
            return undefined;
          })
        : undefined;
    // What it can do, at a session's start or on a direct ask, where a demo ask is not done in its
    // place (scenario 55, SXS2-S2-11); and what their own AI apps may do here, read only where
    // either note would say it (SXS2-C2-13).
    const showsAbilities = abilitiesNoteDue({
      sessionStart: disclosedNow || startingOver,
      asked: asksWhatItCanDo(saidWords) || asksAbilities === true,
      demo: demo !== undefined,
    });
    const appsLine =
      showsAbilities || asksAboutAgentApps(ownWords)
        ? await agentAppsLine(prompts, { market, subjectHash: subject })
        : undefined;
    // Their words answer the one offer of another chat and code did not take them up, or they
    // spoke them, which code does not read: no tool links chats, so the turn is told the one way
    // there, in the registry's words (IMO12).
    const linkNote =
      crisis.holding || crisis.referred || carriesForward
        ? undefined
        : await linkNoteFor({
            offered,
            spoken: media?.tags.voice === "1",
            conversationId,
            beforeId: ordered[0]?.id ?? throughId,
            prompts,
          });
    recordStage(turnKey, "dispatched");
    if (input.sendAfter !== undefined) {
      recordStage(turnKey, "window_end", input.sendAfter);
    }
    await sender.send(personTurnOf(media?.message ?? text), {
      auth,
      idempotencyKey: turnKey,
      // Always set. Left out, the first message becomes run metadata.
      title: `Conversation ${conversationId.slice(0, 8)}`,
      context: noteWithSentinelCodes(
        turnKey,
        lookup !== undefined,
        route === "chat",
        buildTurnNote(prompts, {
          now: Date.now(),
          timezone: input.zone.zone,
          zoneBasis: input.zone.zone ? input.zone.basis : undefined,
          askedForZone:
            input.zone.basis === "unknown"
              ? await wasAskedForZone(conversationId)
              : undefined,
          route,
          disclosedThisTurn: disclosedNow,
          carriesForward,
          unansweredEarlier: backlog.unansweredEarlier,
          // Each data field's slot text is made where its named read is made: here, in the readers
          // above, or where the reaction reads our last question and the crisis protocol the
          // crisis line; never through a helper that wraps a string (decision PRG165).
          lastReplyCutAt:
            backlog.lastReplyCutAt === undefined
              ? undefined
              : slotFromStore(backlog.lastReplyCutAt),
          lastReaction: backlog.lastReaction,
          earlierInThread,
          reactedWith,
          // Off until BG-4's paired test and a person's blind read agree (EQ-NEED-WORDS' R6, TQ6).
          needWords: marketConfig?.features.eqNeedWords === true,
          answersUs: lastSaid?.answersUs,
          answersQuestion:
            route === "chat" ? undefined : lastSaid?.ourQuestionWords,
          retryAsked: lastSaid?.retryAsked,
          questionTaken: lastSaid?.questionTaken,
          openOffer:
            linkNote ??
            (offered &&
              offerNote(
                prompts,
                offered.offer,
                offered.reply.kind,
                offeredTool === undefined
                  ? undefined
                  : slotFromStore(offeredTool)
              )),
          saidQuietly: await saidQuietlyEarlier(conversationId, turnKey),
          // A session starting over is told the whole of it already (earlierInThread).
          answeredWithout:
            earlierInThread === undefined
              ? await answeredWithoutSession(
                  { conversationId, turnKey, market },
                  withoutPersona
                    ? new Date(Date.now() - restrictedMemoryMs)
                    : undefined
                )
              : undefined,
          // The market's crisis line is not a note of the turn's: eve says it once in the session,
          // and again after a summary leaves it out (`agent/instructions/48-crisis-line.ts`).
          withoutPersona,
          inGroup,
          rankedLines,
          crisisPause: crisis.holding
            ? { resource: crisis.resource, referredNow: crisis.referred }
            : undefined,
          referredGently: crisis.referred && !crisis.holding,
          sincereAnswered,
          sentFirst,
          eq: eqOn ? { read: eq.read, warmthHeld: eq.warmthHeld } : undefined,
          objectionLine:
            objectionLine === undefined
              ? undefined
              : slotFromControlPlane(objectionLine),
          // A document's review or actions, one line per item, dates as dates (SXS2-P3-5).
          documentReply: readsADocument
            ? prompts.text("note/turn.document-reply")
            : undefined,
          // The name they go by: at the start of a session where personal memory is on, and on a
          // turn that writes for them or meets a moment that matters (OS-3).
          callName: namesThem({
            sessionStart: eqOn && (disclosedNow || startingOver),
            depth,
            mode: eq.read.mode,
            withoutPersona,
            inGroup,
          })
            ? await callNameOf(db, channel, senderId)
                .catch(() => undefined)
                .then((name) =>
                  name === undefined ? undefined : slotFromStore(name)
                )
            : undefined,
          waitingRun,
          sentAt: await sentAtOf(ordered),
          runningRoutines,
          burst: burstNote(
            prompts,
            ordered.map((row) => ownWordsOfBody(row.body))
          ),
          pointsAtNothing: pointsHere,
          lastFileSent: pointsHere
            ? await lastFileOf(conversationId, ordered[0]?.id)
            : undefined,
          openTasks,
          introAsked: await introQuestionOpen(conversationId, market)
            .catch(() => undefined)
            .then((question) =>
              question === undefined ? undefined : slotFromStore(question)
            ),
          introToAsk: await introOnFirstHello({
            market,
            firstMessage: disclosedNow,
            words: ownWords,
          })
            .catch(() => undefined)
            .then((ask) =>
              ask === undefined ? undefined : slotFromControlPlane(ask)
            ),
          helloAsk: await askOnLaterHello({
            firstMessage: disclosedNow,
            words: ownWords,
            carrying: openTasks !== undefined && openTasks.text !== "",
            // A moment that just happened is asked about where the EQ read is on (section 4.3).
            moments:
              eqOn &&
              !withoutPersona &&
              !inGroup &&
              !crisis.holding &&
              !crisis.referred
                ? { userId, market, zone: input.zone.zone }
                : undefined,
          })
            .catch(() => undefined)
            .then((ask) =>
              ask === undefined ? undefined : slotFromControlPlane(ask)
            ),
          writtenIn: languageNote(
            prompts,
            ownWords,
            await linesBefore(conversationId, ordered)
          ),
          saysSomethingToKeep: keepsSomething,
          asksAboutTraining: asksTrainingNow,
          // What the audio vendor keeps until we clear it by hand is said where sound is made (SNA5);
          // a cleaned recording is deleted there within a day, so cleaning alone says nothing.
          madeAudio:
            asksTrainingNow &&
            soundKeptAtVendor(marketConfig?.features ?? {}) &&
            (await stack.available("sound", ctl).catch(() => false)),
          // It stays in a session's history, so the start of one and a direct ask will do. A demo
          // ask wins over a direct one, the three things done, not listed (scenario 55, S2), and
          // never over a session's start, whose later turns read the note (SXS2-S2-11).
          abilities: showsAbilities
            ? abilitiesNote(
                prompts,
                await readAbilities({
                  available: (port) => stack.available(port, ctl),
                  offered: offeredByTheGate(stack, ctl),
                  features: marketConfig?.features ?? {},
                  personalMemory: !withoutPersona,
                  // Voice replies are listed only where they may go now (VR2, F99).
                  spokenReplies:
                    marketConfig !== undefined &&
                    spokenReplyRefusal(
                      { plane, now: Date.now() },
                      market,
                      marketConfig
                    ) === undefined,
                  // Their own AI apps, where the gate serves our MCP server to them (SXS2-C2-13).
                  agentApps: appsLine !== undefined,
                }),
                { agentApps: appsLine }
              )
            : undefined,
        })
      ).concat(
        resumeAfterCode === undefined
          ? []
          : [resumeNote(prompts, resumeAfterCode)],
        demo === undefined ? [] : [demo],
        // A photo or a scan of a bill has its sums redone in code, never by a model (I-13, FI17):
        // in its words' note where this machine read them, else by `check_bill` (F35, CBN4).
        billNotesFor(prompts, {
          asked: billAsked,
          checkedInCode: media?.billChecked,
        }),
        media?.notes ?? [],
        media?.notKept === undefined
          ? []
          : [notKeptNote(prompts, media.notKept.why)],
        lookup ? [lookup.context] : [],
        // Which units a weather answer is in, where no lookup's context carries the line already:
        // the weather tool's figures are in them, and a web search's are turned into them (S2).
        unitsLine !== undefined && lookup?.unitsSaid !== true
          ? [unitsLine]
          : [],
        // "Write 50 pages": a short version and an offer, under the route's output cap (AB4).
        asksForTooMuch(saidWords) ? [tooMuchNote(prompts)] : [],
        yourAddress === undefined ? [] : [yourAddress],
        // "Which AI model are you?": the founders' own words for the answer (F7, SXS2-C2-12).
        asksWhichModel(ownWords) ? [whichModelNote(prompts)] : [],
        // "Can my ChatGPT send you tasks?" with no abilities note: how, where it is on (SXS2-C2-13).
        !showsAbilities && appsLine !== undefined ? [appsLine] : [],
        // Asked early, it is read as it stands, past at most a short grace: the note never waits
        // the question's own time. Asked on the EQ read's signal, it is asked and waited for here.
        await (
          feedbackEarly === undefined
            ? feedbackNoteFor({
                ...feedbackTurn,
                mistake: eq.needs?.replyNeeds?.owned_mistake,
                now: Date.now(),
              })
            : Promise.race([
                feedbackEarly,
                sleep(chatFeedback.noteGraceMs).then(() => undefined),
              ])
        ).then((line) => (line === undefined ? [] : [line])),
        getToKnowAsk === undefined ? [] : [getToKnowAsk],
        voicePlan.notes
      ),
    });
    recordStage(turnKey, "accepted");
    holdTraceRootForTurn();
    await markBurstDispatched(db, turnKey);
    // Nobody is waiting on a nod, and "one sec" is the wrong thing to say to a death or a danger.
    const turn = turnAttributes({ current: auth, initiator: auth });
    if (
      turn &&
      !typingHeld &&
      !crisis.holding &&
      !crisis.referred &&
      !ordered.some((row) => isGrave(row.body))
    ) {
      stillWorkingLater(turn, {
        quickLookup: lookup !== undefined || plainSearch === true,
      });
    }
  } catch (cause) {
    logFailure("send", cause);
    await apologize("turn_failed");
  }
}

/**
 * The part a webhook waits for. Once this resolves the message is in the transcript, so
 * a crash loses nothing: a provider retries what was not acknowledged, and the sweep
 * answers what was. What comes back is the rest of the work, to run behind the
 * acknowledgement. Nothing comes back for a retry of something already handled.
 */
export async function acceptInboundMessage(input: {
  readonly door: ChannelDoor;
  readonly message: InboundMessage;
  readonly sender: (conversationId: string) => TurnSender;
  readonly receivedAt: number;
  /** A tap on a button says what the button says, whatever that looks like as words. */
  readonly mustAnswer?: boolean | undefined;
  /**
   * The person, talking to the agent in a group they added it to. The steps of getting in are
   * their direct chat's, so none of them runs here, and anything that would turn them away is
   * said nowhere: a group is not the place to tell them (decision GR2).
   */
  readonly inGroup?: boolean | undefined;
  /**
   * A mail they wrote to their own agent address, taken as their message (EMC1, EMC9). It is words
   * for a turn and nothing else: no fixed-word step reads it, so it answers nothing open in their
   * chat (a pairing question, a code, the age question, the intro's question, a relayed line, a
   * circle's code) and runs no command; and on a chat whose own yes is still to come it is not
   * taken at all, since a mail is never that yes.
   */
  readonly byMail?: boolean | undefined;
}) {
  const { door, message, sender, receivedAt } = input;
  const inGroup = input.inGroup === true;
  const byMail = input.byMail === true;
  // Where no fixed-word step runs: a room, which hears none of them, and a mail, which answers
  // nothing said in their chat (EMC9).
  const wordsOnly = inGroup || byMail;
  const channel = message.conversation.channel;
  const gateSignal = new AbortController().signal;

  const gateStarted = Date.now();
  const admission = await admit(message, door, gateSignal);
  traceSpan("identity.resolve", {
    startedAt: gateStarted,
    attributes: { channel, stage: admission.outcome },
  });
  traceSpan("gate.evaluate", {
    startedAt: gateStarted,
    outcome: admission.outcome === "admitted" ? "ok" : "denied",
    attributes: {
      channel,
      stage: admission.outcome,
      market:
        admission.outcome === "ignored" ||
        (admission.outcome === "declined" && admission.kind === "deny")
          ? undefined
          : admission.market,
    },
  });
  // Whoever this claims to be, nothing proves it, so nobody gets written to on its word.
  if (admission.outcome === "ignored") {
    auditLater({
      type: "identity.auth_failed",
      actor: { kind: "system" },
      channel,
      reasonCode: "unproven_sender",
    });
    return undefined;
  }
  if (admission.outcome === "declined") {
    // A room hears nothing of it, and a mail is never the answer to the age question (EMC9): the
    // chat itself has had its one line, so nothing of a mail is read here or said for it.
    if (wordsOnly) return undefined;
    // Someone stopped can say that was wrong, as far as their market lets them.
    if (admission.kind === "age_minor" && admission.market !== undefined) {
      const corrected = await correctAgeInWords({
        message,
        market: admission.market,
        subject: admission.subject,
      }).catch((cause: unknown) => {
        logFailure("age correction", cause);
        return undefined;
      });
      if (corrected) return corrected;
    }
    return () => declineOnce(door, message, admission);
  }

  const { identity, market } = admission;
  let conversationId: string;
  try {
    conversationId = await ensureConversation(db, {
      channel,
      providerConversationId: message.conversation.conversationId,
      deliveryHint: message.conversation.deliveryHint,
      userId: identity.userId,
      market,
    });
  } catch (cause) {
    // Two people cannot share a thread: its session and memory answer to one of them.
    if (!(cause instanceof ConversationOwnerError)) throw cause;
    logFailure("conversation owner", cause);
    return undefined;
  }
  // While their account is paused nothing they send runs anything, on any channel and by any way
  // in: a group mention, an edit, a reaction or a tap that skipped the door's own check (KD8,
  // A2B5). A room hears nothing; their own chat hears the one fixed line for this message. The
  // read fails open, as the door's does, so nobody is locked out of their chat by a blip.
  if (await pausedSender(channel, message.senderId)) {
    if (inGroup) return undefined;
    return async () => {
      const line = pauseHeldLine();
      await sendOwed({
        conversationId,
        conversation: message.conversation,
        market,
        subjectHash: admission.subject,
        key: `rights:${message.eventId}:paused`,
        body: line,
        bubbles: [line],
      });
    };
  }
  // They came, whatever happens next: an active event for their own counts, by kind alone (OV8).
  countInbound({
    subject: admission.subject,
    market,
    channel,
    userId: identity.userId,
    zone: identity.timezone,
    at: receivedAt,
    kind:
      input.mustAnswer === true ? "tap" : inboundKindOf(message.attachments),
  });
  const step = {
    door,
    message,
    identity,
    market,
    subject: admission.subject,
    conversationId,
  };
  // A pairing code, from a chat that may be new here, before anything else (8F, ID2). Then someone
  // who texted iMessage first says yes before anything they write is read (ID11, design 1.8.5).
  const pairingCode = wordsOnly
    ? undefined
    : await passPairingCode(step).catch((cause: unknown) => {
        logFailure("pairing code", cause);
        return undefined;
      });
  if (pairingCode) return pairingCode;
  // A mail is never the yes a text-first chat asks for: until that chat has had it, nothing
  // mailed is taken (EMC9). Read failing, it is not taken either.
  if (
    byMail &&
    !(await textFirstConsentStands({
      channel,
      subject: admission.subject,
      consentFirst: door.entry.consentFirst,
    }).catch((cause: unknown) => {
      logFailure("text-first", cause);
      return false;
    }))
  ) {
    return undefined;
  }
  const textFirst = wordsOnly
    ? undefined
    : await passTextFirstConsent({ ...step, bound: admission.bound }).catch(
        (cause: unknown) => {
          logFailure("text-first", cause);
          return undefined;
        }
      );
  if (textFirst) return textFirst;
  // Their answer to the question about their age is read before anything is stored, and not kept.
  // In a group only someone already through every step gets here, and the room hears none of it.
  const ageStep: AgeStep = wordsOnly
    ? { outcome: "pass" }
    : await passAgeStep({
        message,
        identity,
        market,
        subject: admission.subject,
        conversationId,
        sender,
      }).catch(async (cause: unknown): Promise<AgeStep> => {
        logFailure("age", cause);
        // A stop that landed before the throw still stops: their words are not stored and no turn
        // runs for someone on the record as under age (A2B2).
        const now = await findChannelIdentity(
          db,
          channel,
          message.senderId
        ).catch(() => undefined);
        if (now?.ageStatus !== "minor") return { outcome: "pass" };
        const { plane } = await productionComposition.source.effective();
        const config = ownEntry(plane.markets, market);
        return {
          outcome: "stopped",
          kind: config
            ? ageStopKind(config, now, Date.now())
            : "age_minor_final",
        };
      });
  if (ageStep.outcome === "stopped") {
    return async () => {
      await declineOnce(door, message, {
        kind: ageStep.kind,
        market,
        subject: admission.subject,
      });
    };
  }
  if (ageStep.outcome === "answered") {
    return async () => {
      const { firstWordsWait } = await ageStep.answer();
      // Their first message, which waited for this answer, goes on as their first turn (SXS2-8).
      if (firstWordsWait) {
        await answerFirstWords({
          door,
          event: message,
          subject: admission.subject,
          sender,
          accept: acceptInboundMessage,
        });
      }
    };
  }
  // A founder's /invite is answered here, with no model and nothing stored (decision LB2).
  const invite = wordsOnly
    ? undefined
    : await answerInviteCommand({
        door,
        message,
        market,
        subject: admission.subject,
      }).catch((cause: unknown) => {
        logFailure("invite", cause);
        return undefined;
      });
  if (invite) return invite;
  // `/app` hands over the app, with no model and nothing stored but its link's hash (9D, AP3).
  const app = wordsOnly
    ? undefined
    : answerAppCommand({
        message,
        userId: identity.userId,
        externalId: identity.externalId,
        market,
        subject: admission.subject,
        conversationId,
      });
  if (app) return app;
  // "no check-ins" stops the follow-ups and nothing else, and "check in again" gives them back,
  // read before the stop of everything so the narrow stop never stops more (EQ7, EQ82).
  const checkinsWords = wordsOnly
    ? undefined
    : await passCheckinsWords({
        message,
        subject: admission.subject,
        userId: identity.userId,
        phoneE164: identity.phoneE164,
        market,
        conversationId,
      });
  if (checkinsWords) return checkinsWords;
  const proactiveWords = wordsOnly
    ? undefined
    : await passProactiveWords({
        message,
        subject: admission.subject,
        userId: identity.userId,
        phoneE164: identity.phoneE164,
        market,
        conversationId,
      });
  if (proactiveWords) return proactiveWords;
  // "my monitors" and "stop all monitors", with no model (decision MN8). Never in a room, where
  // everyone reads what is said back, as every other fixed-word step here (A2B8).
  const monitorWords = wordsOnly
    ? undefined
    : await passMonitorWords({
        message,
        subject: admission.subject,
        userId: identity.userId,
        market,
        conversationId,
      }).catch((cause: unknown) => {
        logFailure("monitor words", cause);
        return undefined;
      });
  if (monitorWords) return monitorWords;
  // A pairing question's yes, "link my iMessage" and "move #2 to iMessage"; then a parking pin and
  // "where did I park?" (8F: ID1 to ID6, LOC1 to LOC4). Fixed words, no model, never in a group.
  const channelWords = wordsOnly
    ? undefined
    : await passChannelWords(step).catch((cause: unknown) => {
        logFailure("channel words", cause);
        return undefined;
      });
  if (channelWords) return channelWords;
  const presenceWords = wordsOnly
    ? undefined
    : await passPresenceWords(step).catch((cause: unknown) => {
        logFailure("presence words", cause);
        return undefined;
      });
  if (presenceWords) return presenceWords;
  // A circle invite's code, one this chat opened before it was through the door, "my circle", and
  // simple mode on or off (9A, CR2, CR3, CR6). Fixed words, no model, never in a group.
  const circleWords = wordsOnly
    ? undefined
    : await passCircleWords(step).catch((cause: unknown) => {
        logFailure("circle words", cause);
        return undefined;
      });
  if (circleWords) return circleWords;
  // "my handle is ..." and "who am I connected to" (PX2, A15). Fixed words, no model, never in a
  // group, and nothing at all where people messaging is off in their market.
  const peopleWords = wordsOnly
    ? undefined
    : await passPeopleWords(step).catch((cause: unknown) => {
        logFailure("people words", cause);
        return undefined;
      });
  if (peopleWords) return peopleWords;
  // They wrote, so a muted sender's lines held for their next message are due now (plan 3.3, R9). Any chat of theirs, never a group; the circle sweep sends them.
  if (!inGroup) {
    await releaseMutedRelays(db, identity.userId, Date.now()).catch(
      (cause: unknown) => {
        logFailure("people relay", cause);
      }
    );
  }
  // A reply to a line another person sent them, by Telegram's reply-to or in the window, sent back
  // only on Jev's positive reading (PX7). Never an answer to us, a stop or anything while an ask of
  // ours is open (A10), never in a group, and nothing where the feature is off.
  const peopleReply = wordsOnly
    ? undefined
    : await passPeopleReply(step).catch((cause: unknown) => {
        logFailure("people reply", cause);
        return undefined;
      });
  if (peopleReply) return peopleReply;
  // "What can you do?" as pictures in four groups, with no model (GAP-33, decision FI10).
  const guide = wordsOnly
    ? undefined
    : passGuideWords({
        message,
        market,
        subject: admission.subject,
        conversationId,
      });
  if (guide) return guide;
  const intro = wordsOnly
    ? undefined
    : await passIntroStep({
        message,
        userId: identity.userId,
        tapped: input.mustAnswer === true,
        market,
        subject: admission.subject,
        conversationId,
      }).catch((cause: unknown) => {
        logFailure("intro", cause);
        return undefined;
      });
  if (intro) return intro;
  // Past every step of getting in: their first real ask, kept once on their row (OV8, B3).
  countUsage(admission.subject, market, {
    type: "onboarding",
    at: receivedAt,
    mark: "first_ask",
  });

  const body = inboundBody(await withPersonQuoteMarked(message));
  const { plane } = await productionComposition.source.effective();
  // Before anything is stored or read, and over everything a sender wrote, whatever gets
  // shortened on its way into the transcript: a file name can hold one as well as words.
  const surface = inboundSurface(message);
  const carded = guardInboundText(surface, plane);
  // A one-time code or PIN, where the market keeps them out of chat (decision LB8).
  const coded =
    carded.outcome === "pass" ? guardCodeText(surface, plane, market) : carded;
  // An API key, which goes only on our own page and never in chat (8G, CX39 test 7).
  const guarded =
    coded.outcome === "pass" ? guardKeyText(surface, plane) : coded;
  const stored = await during("webhook.dedupe", { channel }, () =>
    storeInboundMessage(db, {
      conversationId,
      channel,
      providerEventId: `${channel}:${message.eventId}`,
      providerMessageId: message.message.messageId,
      traceId: currentTrace()?.traceId,
      occurredAt: sentDateOf(message.occurredAt),
      ...(guarded.outcome === "refuse"
        ? { body: guarded.storedBody, deletedAs: message.eventId }
        : { body, attachments: storedAttachments(message.attachments) }),
    })
  );
  if (guarded.outcome === "refuse") {
    if (stored.duplicate) return undefined;
    noteCardGuard(
      carded.outcome === "pass" ? "inbound_code" : "inbound",
      market,
      admission.subject
    );
    return () =>
      refuseCardMessage({
        conversationId,
        message,
        admission,
        reply: guarded.reply,
      });
  }
  // The rest of it might be in what they just said, which only reads as a card beside this.
  // Read after storing, so of two arriving together at least one sees both. Whoever takes
  // them back is the one who says so.
  if (holdsDigits(surface)) {
    const pieces = await recentInboundPieces(db, {
      conversationId,
      now: Date.now(),
    });
    // What a voice note said reads as typed here, with no note of ours between the groups
    // (SXR3I-29).
    const together = guardInboundText(
      pieces.map((piece) => wordsForCardRead(piece.body)).join(" "),
      plane
    );
    if (together.outcome === "refuse") {
      const taken = await deleteInboundPieces(db, {
        ids: pieces.map((piece) => piece.id),
        body: together.storedBody,
        deletedAs: message.eventId,
      });
      if (taken === 0) return undefined;
      noteCardGuard("inbound_pieces", market, admission.subject);
      // A turn may already be answering the first of them, and it should not come out now.
      for (const claimed of new Set(pieces.map((piece) => piece.claimKey))) {
        if (claimed) recordTag(claimed, cardTakenTag, "1");
      }
      return async () => {
        // An earlier piece's recording, kept for code, goes with it before they are told.
        await forgetKeptForCard(
          conversationId,
          pieces.map((piece) => piece.id),
          productionComposition.stackFor(market).blobForDeletion,
          controlFor(market, admission.subject)
        );
        await refuseCardMessage({
          conversationId,
          message,
          admission,
          reply: together.reply,
        });
      };
    }
  }
  // A provider retrying something already handled. No typing, no reaction, no triage:
  // only a retry that finds the first delivery died goes on, and that is the recovery.
  if (stored.duplicate && duplicateIsCovered(stored, Date.now()))
    return undefined;

  return () =>
    answerInboundMessage({
      message,
      admission,
      conversationId,
      storedId: stored.id,
      sender,
      receivedAt,
      mustAnswer: input.mustAnswer === true,
    });
}

/** Told, and nothing else happens: no typing, no triage and no turn, so no model at all. */
async function refuseCardMessage(input: {
  readonly conversationId: string;
  readonly message: InboundMessage;
  readonly admission: Extract<
    Awaited<ReturnType<typeof admit>>,
    { outcome: "admitted" }
  >;
  readonly reply: string;
}) {
  const { conversationId, message, admission, reply } = input;
  const { conversation, senderId, eventId } = message;
  const ctl = controlFor(admission.market, admission.subject);
  // Even this does not go out ahead of the first bubble. It stays owed until that lands.
  if (admission.identity.disclosedAt === null) {
    const told = await awaitDisclosure({
      conversationId,
      conversation,
      senderId,
      ctl,
    });
    if (told !== "told") {
      await owedLater(
        {
          conversationId,
          conversation,
          market: admission.market,
          subjectHash: admission.subject,
          key: `card:${eventId}`,
          body: reply,
          bubbles: [reply],
        },
        30_000
      );
      return;
    }
  }
  await sayOutOfBand({
    conversationId,
    conversation,
    ctl,
    key: `card:${eventId}`,
    text: reply,
  });
}

async function answerInboundMessage(input: {
  readonly message: InboundMessage;
  readonly admission: Extract<
    Awaited<ReturnType<typeof admit>>,
    { outcome: "admitted" }
  >;
  readonly conversationId: string;
  readonly storedId: bigint;
  readonly sender: (conversationId: string) => TurnSender;
  readonly receivedAt: number;
  readonly mustAnswer: boolean;
}) {
  const { message, admission, conversationId, storedId, sender, receivedAt } =
    input;
  const { identity, market, subject } = admission;
  const channel = message.conversation.channel;
  const stack = productionComposition.stackFor(market);
  const ctl = controlFor(market, subject);
  const stages = new TurnStages(receivedAt);

  const wasDisclosed = identity.disclosedAt !== null;
  // Not waited for here. Whoever owns the turn waits on it, in the database.
  const told = wasDisclosed
    ? Promise.resolve(true)
    : sendDisclosure({
        conversationId,
        conversation: message.conversation,
        senderId: message.senderId,
        ctl,
      }).then(
        (result) => result === "told",
        (cause: unknown) => {
          logFailure("disclosure", cause);
          return false;
        }
      );

  const turnKey = `turn-${storedId.toString()}`;
  // Read first, because nothing here may promise words that a ceiling will not let come, and a
  // model hears nothing from someone who has asked for all of it to go, triage's included.
  // Past the rate limit or in a cool-off, likewise: no triage, typing or look runs (AB1).
  const [spend, deleting, throttle] = await Promise.all([
    productionComposition.meter.spendState(market, subject),
    erasureUnderway(db, identity.userId),
    throttleNow({ conversationId, market, subject, now: Date.now() }),
  ]);
  // Memory search's model reached again now, while triage runs, so the turn's search after a pause
  // does not wait for a new connection (BFC4). It takes no words and costs nothing. Not at the
  // ceiling, where the gate refuses it and would count one more ceiling hit.
  if (spend !== "ceiling" && !deleting && throttle.outcome === "ok") {
    warmMemorySearch({ market, subjectHash: subject });
  }
  // The read first at triage (S2), only where reading ahead is on here: otherwise triage asks no
  // fifth part, and nothing reads ahead. Its holds are read once, and only if a read is named.
  const zone = personZone(identity, receivedAt);
  const readFirst = readFirstFor({
    on: featureOn(market, "speculation"),
    identity,
    zone: zone.zone,
    searchCountry: searchCountryOf(marketNow(market)?.countries),
    conversationId,
    channel,
    subject,
    message,
    erasing: deleting,
    throttle,
  });
  // The typing signal, triage and any reaction start here, and none of them holds anything up.
  const reacting = startReacting({
    message,
    conversationId,
    storedId,
    turnKey,
    ctl,
    stages,
    told,
    mustAnswer: input.mustAnswer || !wasDisclosed,
    // A sincere question is answered before any model hears it, triage's included.
    triageNow: sincereQuestionIn(message.text) === "none",
    // Either way nothing that costs money runs, no words are coming, and nothing may say they are.
    atCeiling: spend === "ceiling" || deleting || throttle.outcome === "quiet",
    readFirst,
  });

  // The adapter decides when a person would have looked up. A person who gets none has
  // lost nothing, and this holds up nothing else: it is only waited for at the very end.
  const seen = stack.channel
    .capabilities(message.conversation, ctl)
    .then(({ typing }) =>
      typing.marksRead && reacting.typingShown()
        ? undefined
        : stack.channel.markSeen(message.conversation, message.message, ctl)
    )
    .catch((cause: unknown) => {
      logFailure("read receipt", cause);
    });

  const windowFrom = stages.mark("burst_started");
  const [waitedMs, { plane }] = await Promise.all([
    oldestUnclaimedAgeMs(db, conversationId),
    productionComposition.source.effective(),
  ]);
  const arriving = {
    text: message.text,
    hasFiles: message.attachments.length > 0,
    onlyAudio: isOnlyAudio(message),
  };
  const windowMs = burstWaitMs({ ...arriving, waitedMs });
  // Where a market has turned it on, a plain message's reply starts once triage answers, and
  // the window gates only the send: `heldForTheBurst` holds the reply until it has closed, and
  // a message that lands in it steers the turn before anything was said. See decision SP1.
  const triageSettled =
    ownEntry(plane.markets, market)?.features.replyAtTriage === true &&
    startsAtTriage(arriving)
      ? reacting.triageSettled()
      : undefined;
  const windowEndsAt = windowFrom + windowMs;
  await (triageSettled
    ? Promise.race([sleep(windowMs), triageSettled])
    : sleep(windowMs));
  const closedAt = stages.mark("burst_closed");
  const earlyBy = triageSettled ? windowEndsAt - closedAt : 0;

  const claimed = await claimBurst(db, {
    conversationId,
    throughId: storedId,
    claimKey: turnKey,
  });
  // Someone else owns these messages: a newer message's handler, or a replica that
  // got here first on a retried webhook. Either way they answer, and this does not.
  if (claimed.length === 0) {
    reacting.folded();
    closeTraceWithoutTurn({
      startedAt: receivedAt,
      outcome: "folded",
      attributes: { channel, market, stage: "claimed_elsewhere" },
    });
    holdTraceRootForTurn();
    return;
  }

  reacting.claimed();
  await dispatchBurst({
    conversationId,
    conversation: message.conversation,
    userId: identity.userId,
    senderId: message.senderId,
    phoneE164: identity.phoneE164,
    zone,
    country: identity.country,
    market,
    subject,
    turnKey,
    throughId: storedId,
    claimed,
    decideRoute: reacting.decideRoute,
    reacting: reacting.burst,
    wasDisclosed,
    stages,
    sender: sender(conversationId),
    sendAfter: earlyBy > 0 ? windowEndsAt : undefined,
  });
  await seen;
}

/** How many lines back a file is looked for. */
const documentLookBack = 20;
/** A line of ours that answered them: a reply or a question, never a status line. */
const answeredLine = /:reply:|:ask:/u;

/**
 * Whether they sent a file in the last few minutes that no reply of ours has followed (W11): the
 * message before this burst was a document, and this one asks about it before we answered. Read
 * from the stored lines' own notes (`[sent a file: ...]`). A failed read is no, as it was before.
 */
async function documentAwaitingReply(conversationId: string, beforeId: bigint) {
  const rows = await recentTranscript(
    db,
    conversationId,
    documentLookBack
  ).catch((cause: unknown) => {
    logFailure("document depth", cause);
    return [];
  });
  const lastReply = rows.findLastIndex(
    (row) =>
      row.direction === "out" &&
      row.idempotencyKey !== null &&
      answeredLine.test(row.idempotencyKey)
  );
  const since = Date.now() - replyPathTimings.documentRecentMs;
  return rows
    .slice(lastReply + 1)
    .some(
      (row) =>
        row.direction === "in" &&
        row.id < beforeId &&
        row.createdAt.getTime() >= since &&
        row.body.includes("[sent a file")
    );
}

/**
 * Whether this burst is about a file they sent before it (SAF54): `aboutAnEarlierFile` on the
 * conversation's recent lines. A read that fails is no, so the demo's own guards decide as before:
 * holding the demo back is the only thing this does, and it never acts.
 */
async function aboutAFileBefore(
  conversationId: string,
  burst: readonly string[],
  beforeId: bigint,
  pointsHere: boolean
) {
  const rows = await recentTranscript(
    db,
    conversationId,
    documentLookBack
  ).catch((cause: unknown) => {
    logFailure("file before the demo", cause);
    return [];
  });
  return aboutAnEarlierFile({
    burst,
    before: rows
      .filter((row) => row.id < beforeId)
      .map((row) => ({
        direction: row.direction,
        answers:
          row.idempotencyKey !== null && answeredLine.test(row.idempotencyKey),
        body: row.body,
        at: row.createdAt.getTime(),
      })),
    pointsHere,
    now: Date.now(),
    recentMs: replyPathTimings.documentRecentMs,
  });
}

/**
 * What a scan's note says of a figure its reader may have misread, from the registry
 * (`note/media.scan-misread`, SXS2-C2-14), for a photo and for a scanned PDF's page. A registry
 * that cannot be read leaves only that a reader can misread a figure.
 */
async function scanMisreadWords(turnKey: string, market: string) {
  try {
    const prompts = await turnPrompts({ turnKey, market });
    return {
      photo: prompts.text("note/media.scan-misread", { source: "the photo" })
        .text,
      page: prompts.text("note/media.scan-misread", { source: "a page" }).text,
    };
  } catch (cause) {
    logFailure("scan misread", cause);
    return undefined;
  }
}
