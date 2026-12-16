/**
 * The path from what the model wrote to what a person sees. Eve records an event and
 * then calls these. A handler that throws is swallowed by the framework, so nothing
 * here throws, and a failure becomes one honest message instead of a silent one.
 */
import { incognitoEndedSinceTurn } from "../rights/keeping";
import { overflowFile, sendOverflowFile } from "@agent/lib/documents/overflow";
import { APPROVE_OPTION_ID } from "eve/events";
import type { TurnSettledData, interaction } from "eve/events";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { turnPrompts } from "@agent/lib/registry/turn";
import { reactionTones } from "@core/ports/channel";
import type { ConversationRef } from "@core/ports/channel";
import { countUsage } from "../usage/count";
import { isFounder } from "../founders";
import {
  decideReplyDelivery,
  decideTurnSettlement,
  hasSomethingToRead,
  onlyNotes,
  withOverflowHint,
  withoutReactedEmoji,
} from "@core/turn/delivery";
import type { FailureKind, ReplyPhase } from "@core/turn/delivery";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import { withLineLast } from "@core/identity/offer";
import { scanForCards } from "@core/safety/card-guard";
import {
  crisisReferralText,
  keepingReferral,
  saysReferral,
} from "@core/safety/crisis";
import {
  failureText,
  fillName,
  guardLinesFor,
  noticeText,
  spendCeilingText,
  testingCapOn,
} from "@core/turn/entry";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { asUntrustedData } from "@core/safety/untrusted";
import { fixedLineIn, isScriptKey, languageKeyOf } from "@core/turn/language";
import { guardOutput } from "@core/turn/output-guard";
import { previewAddress } from "@core/turn/link-preview";
import { stillWorkingAfterMs, stillWorkingStallMs } from "@core/turn/lookup";
import { periodicNoticesAt, withNoticeFolded } from "@core/turn/disclosure";
import { warmLineOf } from "@core/turn/eq/copy";
import { voiceTrims, withoutReactionEcho } from "@core/turn/eq/voice";
import type { TrimKind, VoiceInput } from "@core/turn/eq/voice";
import {
  sendCheckApplies,
  sendCheckCacheKey,
  sendCheckQuestions,
  sendCheckSentences,
  sendCheckVerdict,
  withoutSentences,
} from "@core/turn/eq/send-check";
import { chatCheckInput } from "@core/judge/chat";
import {
  bubbleCap,
  oneReply,
  replyPathTimings,
  replyTotals,
  sendBudget,
  sendTimeCheck,
} from "@config/settings";
import type { Fraction } from "@core/compute/amounts";
import {
  replyTotalsPromptCache,
  totalsBesideParts,
} from "@core/compute/work-out";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { yesFrom } from "@core/turn/chance";
import {
  onItDue,
  optionalSendFits,
  pickOnItLine,
} from "@core/turn/send-budget";
import { sendsOfTurn } from "@db/services/send-budget";
import { openRootsOfTurn, workersOfTask } from "@db/services/tasks";
import { openLiveHandoffOfTask } from "@db/services/live-handoffs";
import {
  oneReplyIn,
  ownCardWaiting,
  ownMessageLanded,
  ownMessageOf,
  ownMessageTag,
  sendsHeldTo,
  wordsHeldBy,
} from "./one-reply";
import type { OwnMessageHow } from "./one-reply";
import { cardWithWords, showHeldCard } from "@agent/lib/work/cards";
import {
  ownMessageCacheKey,
  ownMessageLine,
  ownMessageInput,
  ownMessageQuestions,
  readOwnMessage,
} from "@core/judge/own-message";
import { wordsAsk } from "./asked-first";
import {
  composeBubbles,
  hasNameSlot,
  replaceDashes,
  settleCase,
  signsAsThem,
  signsAsThemCacheKey,
  signsAsThemQuestion,
  withSenderName,
  withoutLeakedThinking,
} from "@core/turn/style-guard";
import type { PageSpent } from "@core/turn/style-guard";
import { truncationMarker } from "@core/ports/llm";
import {
  askedRestCacheKey,
  askedRestLine,
  askedRestInput,
  askedRestQuestions,
  readAskedRest,
} from "@core/judge/asked-rest";
import { isGrave, lastMessageAsked, readMessage } from "@core/turn/triage";
import {
  rootSpanIdOf,
  stageSpansOf,
  turnKindOf,
  turnMetricsOf,
} from "@core/telemetry/trace";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import {
  bodiesOfSteeredTurn,
  bodiesOfTurn,
  statusLinesOfConversation,
  askedStage,
  conversationOwner,
  findIdentityForConversation,
  newestInboundId,
  providerIdOfInbound,
  providerIdsOfTurn,
  quietTurnState,
  markBurstDispatched,
  openConversationTurn,
  readConversationTurn,
  recordTurnProgress,
  reserveOutboundMessage,
  settleConversationTurn,
  takeBackUnsentOutbound,
  turnDeliveryState,
  turnHasHeldBack,
  turnOutboundUnderway,
} from "@db/services/messaging";
import { callNameOf } from "@db/services/portal";
import { turnAskedSomething } from "@db/services/voice-replies";
import {
  outboundByKey,
  restKeyOf,
  storedRestBefore,
} from "@db/services/living";
import { countEqDay, eqPoint } from "../eq/counts";
import { releaseUploads } from "../media/uploads";
import { countCaptureOf } from "../memory/capture";
import type { TurnAttributes } from "./attributes";
import { crisisResourceFor } from "@core/beta/invite";
import { askAgeIfDue } from "./age";
import { keyboardOn, keyboardRows, turnOfferButtons } from "../errands/offers";
import { askSpeakUpAfterTask, offersWait } from "./intro";
import { slowToolRunning } from "./turn-steps";
import { withoutForgottenWords } from "./forgotten-words";
import { noteModelReferral } from "./crisis";
import {
  sayWithNoRecord,
  sendOwed,
  sendRiders,
  tellOfCeiling,
} from "./delivery";
import type { OwedSend } from "./delivery";
import { threadedParts, withoutThreadMarks } from "@core/turn/threads";
import { heldTag, holdsThisReply } from "../orchestration/chat-check";
import { burstRestTag } from "./burst-ledger";
import { settleDraftOffer } from "./offers";
import { offerSecondChannelOnce } from "./second-channel";
import { giveBackLinkOffer, linkOfferFor } from "./imessage-offer";
import { listedOnTurn } from "./taint";
import { mailListedWhole } from "./mail-listed";
import { sayItToo, voiceReasonOf } from "./voice-reply";
import {
  auditLater,
  cardTakenTag,
  deniedTag,
  logFailure,
  recordStage,
  recordTag,
  traceMetric,
  traceSpan,
  withTrace,
} from "./trace";

function traceOf(turn: TurnAttributes) {
  return turn.traceId
    ? { traceId: turn.traceId, turnKey: turn.turnKey }
    : undefined;
}

/** A held reply's first turn has settled, so the next time through is the rerun. */
const rerunSettledTag = "reply_held_settled";

/** When the turn's first reply bubble landed, and how many bubbles that send held (SPEED-CERT). */
const firstBubbleStage = "first_delivered";
const firstBubblesTag = "first_bubbles";

/**
 * Marks the first send of a reply to land on this turn: an early bubble, a reply, or the first of
 * a reply's threaded parts. The row keeps the first mark whichever write gets there first, so a
 * later part never moves it. A send is timed as its first bubble landed where the channel says so
 * bubble by bubble (Telegram, decision B2X4). Elsewhere a send of several is timed when its last
 * landed, because that channel answers for a send and not for each bubble, so it can only overstate
 * the first; how many it held says which it was (decision SS2).
 */
function markFirstBubble(turnKey: string, bubbles: number, landedAt: number) {
  void recordTurnProgress(db, turnKey, {
    firstStages: { [firstBubbleStage]: landedAt },
    firstTags: { [firstBubblesTag]: String(bubbles) },
  }).catch((cause: unknown) => {
    logFailure("first bubble", cause);
  });
}

function controlFor(turn: TurnAttributes): Ctl {
  return {
    market: turn.market,
    signal: new AbortController().signal,
    correlationHash: turn.subjectHash,
    trace: traceOf(turn),
  };
}

/**
 * Section 6's stages, as this turn recorded them, and the turn's own span with everything
 * else hanging off it. This runs on whichever replica settled the turn, from the turn's row,
 * so a stage marked on another process still counts.
 */
function closeTurnTrace(
  turn: TurnAttributes,
  row: Awaited<ReturnType<typeof readConversationTurn>>,
  input: {
    readonly outcome: string;
    readonly toolCalls: number;
    readonly toolMs?: number | undefined;
  }
) {
  if (!row) return;
  const stages = row.stages;
  const labels = {
    market: turn.market,
    channel: turn.channel,
    route: row.tags.route,
  };
  const kind = turnKindOf({
    // A search done ahead of the model is still one tool's worth of waiting.
    toolCalls: input.toolCalls + (row.tags.lookup === "1" ? 1 : 0),
    voice: row.tags.voice === "1",
  });
  for (const metric of turnMetricsOf({
    stages,
    kind,
    labels,
    toolMs: input.toolMs,
  })) {
    traceMetric(metric.name, metric.value, metric.labels);
  }
  // The first bubble and how many bubbles that send was (SPEED-CERT), from the first send to land.
  const webhook = stages.webhook;
  const firstAt = stages[firstBubbleStage];
  if (webhook !== undefined && firstAt !== undefined && firstAt >= webhook) {
    traceMetric("turn.first_bubble", firstAt - webhook, { ...labels, kind });
    const bubbles = Number(row.tags[firstBubblesTag]);
    if (Number.isInteger(bubbles) && bubbles > 0) {
      traceMetric("turn.bubbles", bubbles, { ...labels, kind });
    }
  }
  for (const span of stageSpansOf(stages)) {
    traceSpan(span.name, {
      startedAt: span.startedAt,
      endedAt: span.startedAt + span.durationMs,
      attributes: { ...labels, stage: span.stage },
    });
  }
  const webhookAt = stages.webhook;
  if (turn.traceId && webhookAt !== undefined) {
    traceSpan("turn", {
      spanId: rootSpanIdOf(turn.traceId),
      startedAt: webhookAt,
      outcome:
        input.outcome === "completed"
          ? "ok"
          : input.outcome === "cancelled"
            ? "skipped"
            : "failed",
      errorTag: row.errorCode ?? undefined,
      attributes: {
        ...labels,
        message_generation: String(turn.inboundId),
      },
    });
  }
}

/** Stop the typing signal. Nothing waits on it, and it can fail without consequence. */
function stopTyping(turn: TurnAttributes) {
  void productionComposition
    .stackFor(turn.market)
    .channel.stopWorking(turn.conversation, controlFor(turn))
    .catch((cause: unknown) => {
      logFailure("typing stop", cause);
    });
}

/** What every send on this turn has in common. */
function owedOn(
  turn: TurnAttributes
): Pick<
  OwedSend,
  | "conversationId"
  | "conversation"
  | "market"
  | "subjectHash"
  | "turnKey"
  | "inboundId"
> {
  return {
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    // A turn that was given up on has nothing newer to give way to.
    inboundId: turn.inboundId === 0n ? undefined : turn.inboundId,
  };
}

/**
 * Where some words stand in what a turn says, which decides what the voice layer may take from each
 * end: a whole reply, a long one's first bubble sent early, the rest after it, a status line on the
 * way to work, or a question they answer with a tap.
 */
type Place = "whole" | "first" | "rest" | "status" | "question";

/** Each sentence the voice layer took out, counted by list: a point, or a day count (EQ17). */
function countTrims(turn: TurnAttributes, trims: readonly TrimKind[]) {
  for (const kind of trims) {
    if (kind === "boilerplate") {
      // It fires only on a hard day, so it would tell the mode: a day count, never a point.
      void countEqDay({ name: "eq.trim", code: kind, market: turn.market });
    } else {
      eqPoint({ name: "eq.trim", outcome: kind, market: turn.market });
    }
  }
}

/**
 * What a model wrote, as it can be said: no thinking, no card, no claim to be a person, and none of
 * the stock warmth, hooks or feelings questions the voice layer takes out (EQ10). On a crisis turn
 * a rewrite cannot leave someone with less than the referral, and a remark about feelings is the
 * last thing they need, so what a guard takes out is replaced by the referral itself, and the voice
 * layer leaves its words alone. Elsewhere a reply that was only a feeling gets its mode's warm line,
 * not the disclaimer (EQ11).
 */
/** Gate 10's switch: on for the founders at `internal` (FD1), off for testers until it is read. */
function sendCheckOn(status: string | undefined) {
  return status === "internal"
    ? sendTimeCheck.on.internal
    : sendTimeCheck.on.otherwise;
}

/**
 * Gate 10's one call (F20, decision WCR6): each sentence the voice layer could have taken, asked
 * whether it asks about feelings unprompted or promises to always be there, and taken out whole on a
 * yes. Late or failed, it is asked once more (C9); late or failed again, every such question comes
 * out and the rest stays (fail closed), a check that they are okay among them where the turn's
 * danger read was clear (CCO3).
 */
async function checkAtSend(
  turn: TurnAttributes,
  text: string,
  input: VoiceInput
) {
  const sentences = sendCheckSentences(
    text,
    input,
    sendTimeCheck.mostSentences
  );
  if (sentences.length === 0) return text;
  const words = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  // The words are the turn's view of the registry: one this process cannot read fails as the call
  // does, and every such sentence comes out (decision PRG80). A call that was late or failed is
  // asked once more, with `waitMs` of its own, before a question comes out (C9); a second miss
  // fails closed as before.
  const answers = await turnPrompts(turn)
    .then((prompts) => sendCheckQuestions(prompts, sentences))
    .then((questions) => {
      const ask = () =>
        productionComposition.stackFor(turn.market).llm.decide(
          {
            route: "judge",
            family: "judge",
            channel: turn.channel,
            input: chatCheckInput({ message: words, reply: text, actions: [] }),
            questions,
            oneJudgment: questions,
            promptCacheKey: sendCheckCacheKey,
          },
          {
            market: turn.market,
            signal: AbortSignal.timeout(sendTimeCheck.waitMs),
            correlationHash: turn.subjectHash,
          }
        );
      return ask().catch((cause: unknown) => {
        logFailure("send-time check", cause);
        return ask();
      });
    })
    .then((result) => result.answers)
    .catch((cause: unknown) => {
      logFailure("send-time check", cause);
      return undefined;
    });
  const out = sendCheckVerdict({
    sentences,
    answers,
    limits: sendTimeCheck,
    dangerClear: turn.dangerRead === true,
  });
  const checked = withoutSentences(text, input, out);
  // It fires only on a hard day, so it would tell the mode: day counts, never points (EQ17).
  if (answers === undefined) {
    void countEqDay({
      name: "eq.trim",
      code: "unchecked",
      market: turn.market,
    });
  }
  for (let taken = 0; taken < checked.taken; taken += 1) {
    void countEqDay({
      name: "eq.trim",
      code: "unprompted",
      market: turn.market,
    });
  }
  return checked.text;
}

/** An amount as the decision layer's question says it: its value, its digits ungrouped. */
const asNumber = (value: Fraction) => Number(value.top) / Number(value.bottom);

/**
 * A total a reply states beside its parts, re-added by our code before it is said (RPL6; the
 * founder's rule of 2026-11-30: a computed figure is checked in code and kept). A job's figures are
 * checked at the worker's end (`withRederived`); a reply the coordinator writes straight from a file
 * it read had no such check, and the replay of 3 December's S12 said "₹74,97,600" for three year
 * lines that come to ₹75,00,600. Code finds each candidate (`totalsBesideParts`, by `workOut`'s
 * sum); the decision layer reads whether the reply gives it as their total; only on a sure yes is
 * the total said as their sum, written as the total was. Anything else leaves the reply as it was:
 * nothing proves the figure is their total. Never throws.
 */
export async function withTotalsReadded(
  turn: Pick<TurnAttributes, "turnKey" | "market" | "channel" | "subjectHash">,
  text: string
): Promise<string> {
  // Read as it will be said (`replaceDashes`): written "₹75,06,600 — ₹21,60,000 in year 1, ...",
  // the parts read as amounts less and the cold check's S12 total went out unasked (RPL6).
  const said = replaceDashes(text);
  const found = totalsBesideParts(said)
    .filter((each) => each.rewritten !== undefined)
    .slice(0, replyTotals.mostTotals);
  if (found.length === 0) return text;
  try {
    const prompts = await turnPrompts(turn);
    const questions = found.map((each, at) =>
      asDecideQuestion(
        prompts.question("question/reply.total-of-parts", {
          total: asNumber(each.total.value),
          count: each.parts.length,
        }),
        { id: `total_of_parts_${String(at)}` }
      )
    );
    const { answers } = await productionComposition
      .stackFor(turn.market)
      .llm.decide(
        {
          route: "judge",
          family: "judge",
          channel: turn.channel,
          input: chatCheckInput({ message: "", reply: said, actions: [] }),
          questions,
          oneJudgment: questions,
          promptCacheKey: replyTotalsPromptCache,
        },
        {
          market: turn.market,
          signal: AbortSignal.timeout(replyTotals.waitMs),
          correlationHash: turn.subjectHash,
        }
      );
    // From the end back, so each place still stands as code found it.
    const readded = found
      .filter((_each, at) =>
        yesFrom(answers, `total_of_parts_${String(at)}`, replyTotals.yesFrom)
      )
      .toSorted((left, right) => right.total.at - left.total.at);
    traceMetric("reply.totals", found.length, {
      market: turn.market,
      outcome: readded.length > 0 ? "readded" : "kept",
    });
    return readded.length === 0
      ? text
      : readded.reduce(
          (words, each) =>
            `${words.slice(0, each.total.at)}${each.rewritten ?? each.total.written}${words.slice(each.total.end)}`,
          said
        );
  } catch (cause) {
    logFailure("reply totals", cause);
    traceMetric("reply.totals", found.length, {
      market: turn.market,
      outcome: "unread",
    });
    return text;
  }
}

async function asItMayBeSaid(
  turn: TurnAttributes,
  text: string,
  /** Wording a tool fixed, such as a confirmation that has to end a certain way. */
  wording: "ours" | "as_written" = "ours",
  place: Place = "whole"
) {
  const startedAt = Date.now();
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, turn.market);
  // A model's own thinking is never said, on any turn (the EQ round, section 2.4).
  const { text: said, leaked } = withoutLeakedThinking(text);
  if (leaked)
    eqPoint({ name: "eq.trim", outcome: "leak", market: turn.market });
  // A model can read one off a photo as easily as a person can type one.
  const { scrubbed: withoutCards } = scanForCards(said);
  const scrubbed = withoutForgottenWords(turn.turnKey, withoutCards);
  if (withoutCards !== said) {
    traceMetric("card.guard_hit", 1, {
      surface: "output",
      market: turn.market,
    });
    auditLater({
      type: "card.guard_hit",
      actor: { kind: "system" },
      subject: turn.subjectHash,
      market: turn.market,
      channel: turn.channel,
      traceId: turn.traceId,
      reasonCode: "output",
    });
  }
  // A crisis pause, or a referral given on this turn: `held`, whatever else is on (section 2.2).
  const held = turn.crisis === true || turn.eqMode === "held";
  const lines = guardLinesFor(plane, turn.market);
  // What stands in for a reply that was only a feeling: the mode's warm line in what a turn says
  // to them, and the honest line on `plain`, a crisis turn, a status line or a question (EQ11).
  const warm =
    held || place === "status" || place === "question"
      ? undefined
      : warmLineOf(plane.copy.eq, turn.eqMode, {
          // No emoji while unasked warmth waits, or where a reaction of ours said it already.
          quiet: turn.warmthHeld === true || turn.reacted === true,
          written: scrubbed,
        });
  // Before the guard, because the lines it puts in are fixed. Asked for a draft, it stays as
  // written, because someone will send that on.
  const {
    text: rewritten,
    breaches,
    own,
    warm: swapped,
  } = guardOutput(
    turn.depth || wording === "as_written" ? scrubbed : settleCase(scrubbed),
    { ...lines, warm },
    { personaOff: turn.personaOff, wordsToSend: turn.wordsToSend }
  );
  if (swapped && turn.eqMode !== undefined && turn.eqMode !== "held") {
    // How often a warm line stood in for the disclaimer; its mode only as a day count (EQ17).
    eqPoint({ name: "eq.guard_swap", market: turn.market });
    void countEqDay({
      name: "eq.guard_swap",
      code: turn.eqMode,
      market: turn.market,
    });
  }
  // A person seated in the market of places alone hears their own country's line (CBA12).
  const resource =
    market === undefined
      ? null
      : crisisResourceFor(plane, turn.market, turn.subjectHash);
  const guarded = turn.crisis
    ? keepingReferral({
        // What thinking held counts too: a referral only it gave is put back as ours.
        written: leaked ? text : scrubbed,
        guarded: rewritten,
        // Where the guard took nothing out, all of it is the model's own.
        own: own ?? rewritten,
        breaches: leaked ? [...breaches, "leak"] : breaches,
        // The signal is not known here, and this one names the service with the most in it.
        referral: crisisReferralText(plane.copy.crisis, "self_harm", resource),
        resource,
      })
    : rewritten;
  // The voice layer (section 2.4): never on a crisis turn, never on words a tool fixed, and never
  // on words they asked for to send on as their own, which are theirs to say.
  const voiceInput: VoiceInput = {
    mode: turn.eqMode,
    stock: market?.features.voiceTrims === true,
    opens: place === "whole" || place === "first" || place === "status",
    closes: place === "whole" || place === "rest",
    asked: turn.eqAsks,
    referral: (sentence) => saysReferral(sentence, resource),
    fixed: [
      lines.honest,
      lines.noFeelings,
      lines.noRelationship,
      lines.noBackstory,
      lines.noLicence,
      warm,
    ].filter((line) => line !== undefined),
    // Silence is right on a goodbye, for a status line, and after a first bubble has gone.
    whenEmptied:
      place === "whole" && turn.eqMode !== "farewell"
        ? (warm ?? lines.noFeelings)
        : undefined,
    keepSomething: place === "question",
  };
  const untouched =
    held || wording === "as_written" || turn.wordsToSend === true;
  const trimmed = untouched
    ? { text: guarded, trims: [] }
    : voiceTrims(guarded, voiceInput);
  countTrims(turn, trimmed.trims);
  // Gate 10 (F20, decision WCR6): on a hard day's reply, what the lists left is asked about too.
  const voiced =
    untouched ||
    place === "question" ||
    place === "status" ||
    !sendCheckApplies(turn.eqMode) ||
    !sendCheckOn(market?.status)
      ? trimmed
      : { ...trimmed, text: await checkAtSend(turn, trimmed.text, voiceInput) };
  // A reaction of ours on their message said it already, so the words do not say it again (EQ79),
  // where the layer's stock lists are on. It may have landed after the turn's note was built.
  const unechoed =
    !held &&
    wording === "ours" &&
    turn.wordsToSend !== true &&
    (place === "whole" || place === "first" || place === "rest") &&
    market?.features.voiceTrims === true &&
    (await reactedTo(turn))
      ? withoutReactionEcho(voiced.text)
      : voiced.text;
  if (breaches.length > 0) {
    recordTag(turn.turnKey, "output_guard", breaches.join(","));
    traceMetric("output_guard.hits", breaches.length, { market: turn.market });
    auditLater({
      type: "safety.output_blocked",
      actor: { kind: "system" },
      subject: turn.subjectHash,
      market: turn.market,
      channel: turn.channel,
      traceId: turn.traceId,
      itemCount: breaches.length,
    });
  }
  traceSpan("style.guard", {
    startedAt,
    outcome: breaches.length > 0 ? "degraded" : "ok",
    attributes: { market: turn.market, stage: "output_guard" },
  });
  // A total it said beside its parts is said as their sum, where the decision layer reads it as
  // their total (RPL6). Never words a tool fixed, or words they will send on as their own.
  return wording === "ours" &&
    turn.wordsToSend !== true &&
    (place === "whole" || place === "first" || place === "rest")
    ? withTotalsReadded(turn, unechoed)
    : unechoed;
}

/** Whether a reaction of ours went on the message this turn answers, by the time it speaks. */
async function reactedTo(turn: TurnAttributes) {
  if (turn.reacted === true) return true;
  const row = await readConversationTurn(db, turn.turnKey).catch(
    () => undefined
  );
  return row?.stages.reaction !== undefined;
}

function onApologyFailed(cause: unknown) {
  logFailure("apology with no database", cause);
}

/** Turns told with no database to record it. Several handlers can arrive at one. */
const toldWithoutRecord = new Set<string>();
const maxToldWithoutRecord = 1000;

/**
 * The database is what normally makes this once per turn. With it down, a person still
 * hears about it: the provider's own key and this process's memory stand in for it.
 */
async function apologizeWithNoDatabase(
  turn: TurnAttributes,
  /** With nothing to say whether they have been told today, this says so. */
  text: string
) {
  if (toldWithoutRecord.has(turn.turnKey)) return;
  if (toldWithoutRecord.size >= maxToldWithoutRecord) toldWithoutRecord.clear();
  toldWithoutRecord.add(turn.turnKey);
  await sayWithNoRecord({
    market: turn.market,
    conversation: turn.conversation,
    text,
    key: `${turn.turnKey}:failure`,
    ctl: controlFor(turn),
  });
}

/**
 * A turn whose reply is said whole or not at all: a crisis pause, or a turn where a referral was
 * given (`held`, the crisis path's hold). Read only for timing, by the paths that may send a chat
 * reply's first bubble before the rest (C1 step 2, decisions BOB12 and BOV1), so they need not name
 * the turn's EQ fields themselves; this module is one of EQ18's listed readers, as the voice
 * delivery. Never for money, limits or growth.
 */
export function saidWholeOnly(turn: Pick<TurnAttributes, "crisis" | "eqMode">) {
  return turn.crisis === true || turn.eqMode === "held";
}

/** One short honest line, at most once per turn. It never throws. */
export async function apologize(turn: TurnAttributes, kind: FailureKind) {
  let text: string | undefined;
  let told: string | undefined;
  try {
    const { plane } = await productionComposition.source.effective();
    // What they sent is the one thing about this they can change, so a file gets told how.
    const hadFiles =
      kind === "turn_failed" &&
      (await readConversationTurn(db, turn.turnKey).catch(() => undefined))
        ?.tags.files !== undefined;
    text =
      kind === "spend_ceiling"
        ? spendCeilingText(plane, {
            now: Date.now(),
            window:
              ownEntry(plane.markets, turn.market)?.spend?.window ?? "day",
            grave: false,
            testing: testingCapOn(ownEntry(plane.markets, turn.market), () =>
              isFounder(turn.subjectHash)
            ),
          })
        : failureText(plane, hadFiles ? "turn_failed_file" : kind);
    // With nothing to say whether they were told today, it goes on anyway, at the end (DN2),
    // and not to the founders at internal, who are not told again (DN1); a tester there is (CBT2).
    const status = ownEntry(plane.markets, turn.market)?.status ?? "live";
    told = periodicNoticesAt(status, () => isFounder(turn.subjectHash))
      ? (withNoticeFolded([text], noticeText(plane, "daily", turn.market))[0] ??
        text)
      : text;
    recordTag(turn.turnKey, "failure", kind);
    if (kind === "spend_ceiling") {
      const bodies = await bodiesOfTurn(db, turn.turnKey);
      await tellOfCeiling({
        ...owedOn(turn),
        turnKey: turn.turnKey,
        grave: bodies.some(isGrave),
      });
      return;
    }
    await sendOwed({
      ...owedOn(turn),
      key: `${turn.turnKey}:failure`,
      body: text,
      bubbles: [text],
    });
  } catch (cause) {
    logFailure("apology", cause);
    if (told) await apologizeWithNoDatabase(turn, told).catch(onApologyFailed);
  }
}

/**
 * A status line is the one send a person can do without, so it is the one a channel's
 * budget holds back: a run of messages nobody answered, a line a provider has flagged, or a
 * channel that charges per message with no room left on this turn beside its answer (RBC2).
 * A policy that cannot be read says nothing against it.
 */
async function roomForStatusLine(
  market: string,
  conversation: TurnAttributes["conversation"],
  ctl: Ctl,
  turnKey: string
) {
  const policy = await productionComposition
    .stackFor(market)
    .channel.policy(conversation, ctl)
    .catch(() => undefined);
  // Where one reply holds, no status line goes on any channel: the answer is the one message (ONR2).
  const most = sendsHeldTo(market, policy?.budget.mostSendsPerTurn);
  return (
    policy?.budget.consecutiveOutboundLeft !== 0 &&
    policy?.lineHealth !== "flagged" &&
    policy?.lineHealth !== "critical" &&
    (most === undefined ||
      optionalSendFits({
        most,
        sent: await sendsOfTurn(db, turnKey).catch(() => most),
        answerOwed: true,
      }))
  );
}

/** One read of a conversation's send budget, kept a while, so a costly policy is seldom asked. */
const budgetsRead = new Map<
  string,
  { readonly most: number | undefined; readonly at: number }
>();
const mostBudgetsKept = 5000;

/**
 * The most separate messages one turn should send on this conversation's channel (RBC1), or
 * undefined where it states none, as Telegram and iMessage do. A policy that cannot be read
 * states none, and is asked again next time.
 */
async function mostSendsFor(
  market: string,
  conversation: TurnAttributes["conversation"]
) {
  const key = `${market}\u0000${conversation.channel}\u0000${conversation.conversationId}`;
  const kept = budgetsRead.get(key);
  if (kept && Date.now() - kept.at < sendBudget.budgetReadMs) {
    return sendsHeldTo(market, kept.most);
  }
  const policy = await productionComposition
    .stackFor(market)
    .channel.policy(conversation, {
      market,
      signal: AbortSignal.timeout(5000),
    })
    .catch(() => undefined);
  // One reply holds one send a turn whatever a channel states, or whether it could be read (ONR1).
  if (!policy) return sendsHeldTo(market, undefined);
  if (budgetsRead.size >= mostBudgetsKept) budgetsRead.clear();
  const most = policy.budget.mostSendsPerTurn;
  budgetsRead.set(key, { most, at: Date.now() });
  return sendsHeldTo(market, most);
}

/**
 * Whether one more send a person can do without fits this turn (RBC2): an early first bubble while
 * the answer is still owed, or an offer or a voice copy once it has gone. Always, where the channel
 * states no budget, and the turn's sends are only counted where it does.
 */
export async function roomForOptional(
  turn: Pick<TurnAttributes, "market" | "conversation" | "turnKey">,
  answerOwed: boolean
) {
  const most = await mostSendsFor(turn.market, turn.conversation);
  if (most === undefined) return true;
  const sent = await sendsOfTurn(db, turn.turnKey).catch(() => most);
  return optionalSendFits({ most, sent, answerOwed });
}

/**
 * Typing can only promise words that exist, on a message that may not get any. These do now. On
 * a tools-off route the first words are the whole reply, on its way out, so there is nothing to
 * show ahead of it, and a signal that arrived behind it would promise more. Each is one provider
 * call, on what is mostly a turn with one part, and nothing waits on it.
 */
export function typingNowWordsExist(
  turn: TurnAttributes,
  what: "text" | "tool"
) {
  if (!turn.typingHeld || (what === "text" && turn.route === "chat")) return;
  void productionComposition
    .stackFor(turn.market)
    .channel.showWorking(turn.conversation, "typing", controlFor(turn))
    .then(() => {
      recordStage(turn.turnKey, "typing");
      return undefined;
    })
    .catch((cause: unknown) => {
      logFailure("typing", cause);
    });
}

/**
 * How long a document can take with nothing to show before it says it is being read. A healthy
 * plain reply has gone by now. Section 6 promises this, and a vendor stall used to mean typing
 * alone. A turn's own wait is `stillWorkingAfterMs` in `core/turn/lookup.ts`.
 */
const readingLineAfterMs = 3500;

/** Not over, under way in words of its own, asking them something, or overtaken by a newer message. */
async function nothingToShowYet(
  turn: Pick<TurnAttributes, "conversationId" | "inboundId" | "turnKey">
) {
  const [state, row, newest] = await Promise.all([
    turnDeliveryState(db, turn.turnKey),
    readConversationTurn(db, turn.turnKey),
    newestInboundId(db, turn.conversationId),
  ]);
  return !(
    row?.outcome !== null ||
    state.delivered ||
    state.narrationSent ||
    row.stages.eve_first_text !== undefined ||
    row.stages[askedStage] !== undefined ||
    newest > turn.inboundId
  );
}

/**
 * Whether a model's reply on a turn a record line answered is the answer to their other asks (BST1):
 * the turn holds more than one message of theirs, as the record tools read it
 * (`turnHoldsOneMessage`), or it is the burst's follow-up for the messages left unanswered. A read
 * that fails is one message, so the reply is dropped as before.
 */
async function answersTheRestOfABurst(
  turn: TurnAttributes,
  tags: Readonly<Record<string, string>> | undefined
) {
  if (tags?.[burstRestTag] !== undefined) return true;
  const bodies = await bodiesOfSteeredTurn(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  }).catch((cause: unknown) => {
    logFailure("burst size", cause);
    return [];
  });
  return bodies.length > 1;
}

/**
 * "Want the rest?" in the language they wrote in (BST4): read from their own words on the turn, or,
 * where those read as none (a bare "ok"), from the reply's own script, so a reply in Hindi never
 * ends in English. Latin-letter languages are read from their words alone.
 */
async function overflowHintFor(
  turn: TurnAttributes,
  copy: {
    readonly overflowHint: string;
    readonly overflowHintIn: Readonly<Record<string, string>>;
  },
  reply: string
) {
  const words = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  const theirs = languageKeyOf(words);
  const shown = languageKeyOf(reply);
  const key =
    theirs ?? (shown !== undefined && isScriptKey(shown) ? shown : undefined);
  return (
    (key === undefined ? undefined : copy.overflowHintIn[key]) ??
    copy.overflowHint
  );
}

async function sayStillWorking(turn: TurnAttributes) {
  if (
    !(await nothingToShowYet(turn)) ||
    !(await roomForStatusLine(
      turn.market,
      turn.conversation,
      controlFor(turn),
      turn.turnKey
    ))
  ) {
    return;
  }
  const { plane } = await productionComposition.source.effective();
  // In the language they wrote in, which a fixed line in English is not.
  const words = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  const text = fillName(
    plane,
    fixedLineIn(words, plane.copy.stillWorkingIn, plane.copy.stillWorking)
  );
  const sent = await sendOwed({
    ...owedOn(turn),
    key: `${turn.turnKey}:status`,
    body: text,
    bubbles: [text],
  });
  if (sent === "landed") recordStage(turn.turnKey, "status_delivered");
}

/**
 * Whether the "On it" line is owed now (the founder's amendment of 2026-11-27 to one reply per
 * message, decisions SXS2-S2-8 and SXS2-S2-13): nothing of ours is on its way to them or has
 * reached them since their message (an answer reserved, being sent or held for a provider's wait
 * counts, as do a status line and a question), the model has not begun the answer's words
 * (`eve_first_text`, as the still-working line and "Thinking…" read it), nothing newer of theirs
 * has overtaken it, and the work is still under way, the turn itself or a job it started. A job of
 * the turn that has handed them its browser, or its screen to watch, has asked them something: its
 * link and the choices before it went under the hand-over's own keys, not the turn's, and the agent
 * waits on them, so "I'll send it here when it's ready" is not owed (OWN210; e2e-live's reconnect
 * after 30 s offline). `except` is the line's own row, once reserved. A read that fails says
 * nothing is owed (fail closed: one more message is the cost of a wrong yes).
 */
async function onItOwed(turn: TurnAttributes, except?: bigint) {
  const [underway, row, newest, jobs] = await Promise.all([
    turnOutboundUnderway(db, turn.turnKey, except),
    readConversationTurn(db, turn.turnKey),
    newestInboundId(db, turn.conversationId),
    openRootsOfTurn(db, turn.turnKey),
  ]);
  // A turn with no row is one nobody can say is under way.
  if (row === undefined) return false;
  const waiting = await jobsWaitOnThem(jobs.map(({ id }) => id));
  return onItDue({
    oneReply: oneReplyIn(turn.market),
    sentToThem: underway,
    writing: row.stages.eve_first_text !== undefined,
    asked: row.stages[askedStage] !== undefined || waiting,
    overtaken: newest > turn.inboundId,
    turnOpen: row.outcome === null,
    jobsOpen: jobs.length,
  });
}

/**
 * Whether any of these jobs, its root or one of its parts, waits on them: a question of its out to
 * them (BW72: "On it" 28 s after a job's question, said under it, left their yes answering nothing),
 * or a live hand-over open with them, the link offered or opened, for their own hands or to watch.
 * Either is a message of its own, as a question the turn asked is.
 */
async function jobsWaitOnThem(rootIds: readonly string[]) {
  const trees = await Promise.all(
    rootIds.map(async (rootId) => ({
      rootId,
      parts: await workersOfTask(db, rootId),
    }))
  );
  if (
    trees.some(({ parts }) =>
      parts.some(({ status }) => status === "waiting_approval")
    )
  ) {
    return true;
  }
  const open = await Promise.all(
    [
      ...new Set([
        ...trees.map(({ rootId }) => rootId),
        ...trees.flatMap(({ parts }) => parts.map(({ id }) => id)),
      ]),
    ].map((taskId) => openLiveHandoffOfTask(db, taskId))
  );
  return open.some((handoff) => handoff !== undefined);
}

/**
 * One short fixed line of ours for work past about 30 s, where one reply holds, then the result
 * (acceptance round 2, step S2: a reply sat silent 86 s in acceptance scenario 39 and 106 s in 49). Never a
 * model's words: a line of `copy.onIt`'s set, in the language they wrote in, rotating (OIR1 to
 * OIR3). Its row takes the turn's one status key first, so it is said once and never beside another
 * status line, and only then is it read again whether the line is still owed: an answer reserved
 * since the first look takes the row back, so the line never goes after the answer or promises what
 * was already sent (the S2 cold check). One reserved after that look goes after the line.
 */
async function sayOnIt(turn: TurnAttributes) {
  if (!oneReplyIn(turn.market)) return;
  if (!(await onItOwed(turn).catch(() => false))) return;
  const { plane } = await productionComposition.source.effective();
  const words = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  // The set rotates (OIR1 to OIR3): never the one this conversation heard last, none again until
  // the rest have gone, read from our own status rows; the turn's key draws among the rest, so a
  // retry draws the same one, and the status key below lets only one go however many try.
  const said = await statusLinesOfConversation(db, {
    conversationId: turn.conversationId,
    except: turn.turnKey,
    limit: oneReply.onItLookBack,
  }).catch(() => []);
  const text = pickOnItLine({
    lines: fixedLineIn(words, plane.copy.onItIn, plane.copy.onIt).map((line) =>
      fillName(plane, line)
    ),
    turnKey: turn.turnKey,
    saidNewestFirst: said,
  }).line;
  const key = `${turn.turnKey}:status`;
  const reserved = await reserveOutboundMessage(db, {
    conversationId: turn.conversationId,
    channel: turn.conversation.channel,
    idempotencyKey: key,
    turnKey: turn.turnKey,
    body: text,
  });
  // The turn's status key is taken already: its one status line is said, or on its way.
  if (reserved === undefined) return;
  if (!(await onItOwed(turn, reserved).catch(() => false))) {
    await takeBackUnsentOutbound(db, reserved);
    return;
  }
  const sent = await sendOwed({
    ...owedOn(turn),
    key,
    body: text,
    bubbles: [text],
    reserved,
  });
  if (sent === "landed") {
    recordStage(turn.turnKey, "status_delivered");
    traceMetric("turn.on_it", 1, { market: turn.market, route: turn.route });
  }
}

/**
 * Nothing waits on this, and a process that goes away first only loses the line. Work waits
 * longer, since its reaction and first line already say it is being looked at, and a quick lookup
 * has no filler line at all unless it stalls (decision MS9). Where one reply holds, the one line
 * that may still go before the answer is the "On it" line, past `oneReply.onItAfterMs` (S2).
 */
export function stillWorkingLater(
  turn: TurnAttributes,
  options: { readonly quickLookup?: boolean | undefined } = {}
) {
  const firstMs = stillWorkingAfterMs({
    route: turn.route,
    quickLookup: options.quickLookup === true,
  });
  const say = () => {
    void withTrace(traceOf(turn), () => sayStillWorking(turn)).catch(
      (cause: unknown) => {
        logFailure("status line", cause);
      }
    );
  };
  if (oneReplyIn(turn.market)) {
    const onIt = setTimeout(() => {
      void withTrace(traceOf(turn), () => sayOnIt(turn)).catch(
        (cause: unknown) => {
          logFailure("on it line", cause);
        }
      );
    }, oneReply.onItAfterMs);
    onIt.unref();
  }
  const timer = setTimeout(() => {
    // On a route with tools, only a slow tool still running is a reply that waits. Anything
    // else gets typing, and the line only if it stalls (decision FI12).
    if (
      turn.route === "tools" &&
      !slowToolRunning(turn.turnKey) &&
      firstMs < stillWorkingStallMs
    ) {
      const later = setTimeout(say, stillWorkingStallMs - firstMs);
      later.unref();
      return;
    }
    say();
  }, firstMs);
  timer.unref();
}

/**
 * The same for a document, in words that say what is going on. A fetch alone can take seconds, so
 * this counts from before the fetch, when there is no turn to speak of yet. It goes on the turn's
 * one status key, so whichever of the two gets there first is the only one said.
 */
export function readingLineLater(input: {
  readonly conversationId: string;
  readonly conversation: TurnAttributes["conversation"];
  readonly ctl: Ctl;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly text: string;
}) {
  const { conversation, ctl, text, turnKey } = input;
  const sayIt = async () => {
    if (
      !(await nothingToShowYet(input)) ||
      !(await roomForStatusLine(ctl.market, conversation, ctl, turnKey))
    ) {
      return;
    }
    const sent = await sendOwed({
      conversationId: input.conversationId,
      conversation,
      market: ctl.market,
      subjectHash: ctl.correlationHash ?? "",
      turnKey,
      inboundId: input.inboundId,
      key: `${turnKey}:status`,
      body: text,
      bubbles: [text],
    });
    if (sent === "landed") recordStage(turnKey, "status_delivered");
  };
  const timer = setTimeout(() => {
    void sayIt().catch((cause: unknown) => {
      logFailure("reading line", cause);
    });
  }, readingLineAfterMs);
  timer.unref();
}

export async function deliverText(
  turn: TurnAttributes,
  given: {
    readonly partId: string;
    readonly phase: ReplyPhase;
    readonly text: string;
    /** What ran on this turn, by name, for a market that checks a reply against it. */
    readonly actions?: readonly string[] | undefined;
    /** This is a long answer's first bubble, sent while the rest is still being written. */
    readonly early?: boolean | undefined;
    /** A first bubble of this reply went out early, so the rest has what is left of a page. */
    readonly spent?: PageSpent | undefined;
  }
) {
  // Unrelated messages sent together each get their own answer, on their own message, except where
  // a channel charges for each: there they are one answer, in the order asked (RBC4).
  const threaded =
    given.phase === "reply" ? threadedParts(given.text) : undefined;
  if (
    threaded &&
    (await mostSendsFor(turn.market, turn.conversation)) === undefined
  ) {
    const asked = await providerIdsOfTurn(db, turn.turnKey);
    /* oxlint-disable eslint/no-await-in-loop -- In the order they were asked, as a person reads them. */
    for (const part of threaded) {
      await deliverText(
        { ...turn, threadTo: asked[part.message - 1] ?? turn.threadTo },
        {
          ...given,
          partId: `${given.partId}-${String(part.message)}`,
          text: part.text,
        }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return;
  }
  const input = {
    ...given,
    text: await asItMayBeSaid(
      turn,
      withoutThreadMarks(given.text),
      "ours",
      given.phase === "narration"
        ? "status"
        : given.early === true
          ? "first"
          : given.spent === undefined
            ? "whole"
            : "rest"
    ),
  };
  // Where a market has turned this on, a reply that clearly fails is held, and run once more.
  if (
    input.phase === "reply" &&
    (await holdsThisReply(turn, input.text, given.actions ?? []))
  ) {
    return;
  }
  // A model that gave a referral on its own read something no pattern did.
  if (input.phase === "reply") {
    void noteModelReferral(turn, input.text).catch((cause: unknown) => {
      logFailure("model referral", cause);
    });
  }
  recordStage(turn.turnKey, `${input.phase}_completed`);
  const [newest, state, row] = await Promise.all([
    newestInboundId(db, turn.conversationId),
    turnDeliveryState(db, turn.turnKey),
    readConversationTurn(db, turn.turnKey),
  ]);
  // They have had their answer from the record itself, and a model's own account of what it
  // did, or remembers, is exactly what that answer exists instead of. Only where that was all they
  // asked: with other messages in the turn, or the rest of a burst followed up, the model was told
  // to answer only those, and its words are that answer (BST1).
  if (
    state.answeredFromRecord &&
    !(await answersTheRestOfABurst(turn, row?.tags))
  ) {
    recordTag(turn.turnKey, `${input.phase}_dropped`, "answered_from_record");
    return;
  }
  // A reply with nothing to read in it, a bare "…", is never a message (BST3).
  if (input.phase === "reply" && !hasSomethingToRead(input.text)) {
    recordTag(turn.turnKey, `${input.phase}_dropped`, "empty");
    return;
  }
  // What this answers turned out to be half a card, and they have been told it is gone. A model
  // asking what they want done with that number is the one thing not to say next.
  if (row?.tags[cardTakenTag] !== undefined) {
    recordTag(turn.turnKey, `${input.phase}_dropped`, "card");
    return;
  }
  // The reaction placed on their message says it already: its own emoji comes out of the reply,
  // read from the turn's `reacted` tag here at the send (ruling K11, S22). No tag, no change.
  const reacted =
    input.phase === "reply"
      ? z.enum(reactionTones).safeParse(row?.tags[reactedTag]).data
      : undefined;
  const shown =
    reacted === undefined
      ? input.text
      : withoutReactedEmoji(input.text, reacted);
  // A letter's name slot ("[Your name]") is filled by code with the name they go by, or goes with
  // its line where none is known (OS-3, ruling E4). Read only where a slot stands.
  const text =
    input.phase === "reply" && hasNameSlot(shown)
      ? await signedAsThem(turn, shown)
      : shown;
  // A turn that ran in incognito, whose window has ended since: what it kept is gone, and this
  // reply would be kept anew, so it goes neither to them nor to the record (F48).
  if (await incognitoEndedSinceTurn(turn)) {
    recordTag(turn.turnKey, `${input.phase}_dropped`, "incognito_ended");
    return;
  }
  // A tool sent this turn's answer itself (a card, a file, a page), or holds its card for these
  // words (MG4, MW1): where one reply holds, what the words say that it does not goes with it.
  const own = input.phase === "reply" ? ownMessageOf(row?.tags) : undefined;
  if (
    own !== undefined &&
    oneReplyIn(turn.market) &&
    (await wordsWentWithOwn(turn, own, row?.tags, text))
  ) {
    return;
  }
  const { plane } = await productionComposition.source.effective();
  // Something was done on this turn: a tool that is not a read. Writing down what they said (a
  // memory kept or changed, a time zone) is no act of theirs to keep in view: it is ordinary chat,
  // often unasked, and until KG12 it lifted the bubble cap off every such reply.
  const acted = (given.actions ?? []).some(
    (name) =>
      !onlyNotes(name) &&
      (toolEntryOf(plane, name)?.effectClass ?? "read") !== "read"
  );
  // Where one reply holds, a line before a tool goes only where it asks them something: then it is
  // that turn's one message, folded into its answer if one comes, or alone once the turn ends (ONR3).
  const asksThem =
    input.phase === "narration" && oneReplyIn(turn.market) && wordsAsk(text);
  const delivery = {
    phase: asksThem ? ("reply" as const) : input.phase,
    text,
    newestInboundId: newest,
    turnInboundId: turn.inboundId,
    narrationSent: state.narrationSent,
    spent: given.spent,
  };
  const capped = decideReplyDelivery({
    ...delivery,
    // A turn that did something is sent whole: what was done, and whatever was said around it, is
    // never behind "Want the rest?" and never moved (W11, ruling R14; KX20 took out the word list
    // that moved lines matching "set", "done" or "didn't" ahead of the rest).
    depth: turn.depth === true || acted,
    // A reply that did not ask for depth, and did nothing, is held to the founders' shape (FRS1).
    cap: turn.depth === true || acted ? undefined : bubbleCap,
  });
  // Held to the shape, a reply is cut only past what they asked (QA4): where the cut part answers a
  // question of theirs or holds items of a list they asked for, or that cannot be read, it goes as a
  // fuller page, and "Want the rest?" stays for extra detail alone: an answer to a question of a
  // burst, or a list they asked for, is never left behind it.
  const decision =
    input.phase === "reply" &&
    input.early !== true &&
    capped.action === "deliver" &&
    capped.overflow !== undefined &&
    turn.depth !== true &&
    !acted &&
    !text.includes(truncationMarker) &&
    (listedWhole(turn, row?.tags) ||
      (await restWasAsked(turn, capped.bubbles, capped.overflow)))
      ? decideReplyDelivery({ ...delivery, depth: true, cap: undefined })
      : capped;

  if (decision.action === "drop") {
    recordTag(turn.turnKey, `${input.phase}_dropped`, decision.reason);
    if (decision.reason === "stale") {
      // Kept in the transcript, marked unseen, so the next turn can be told.
      await reserveOutboundMessage(db, {
        conversationId: turn.conversationId,
        channel: turn.channel,
        idempotencyKey: `${turn.turnKey}:stale:${input.partId}`,
        turnKey: turn.turnKey,
        body: text,
        status: "suppressed",
      });
    }
    return;
  }

  if (
    input.phase === "narration" &&
    !asksThem &&
    !(await roomForStatusLine(
      turn.market,
      turn.conversation,
      controlFor(turn),
      turn.turnKey
    ))
  ) {
    recordTag(turn.turnKey, "narration_dropped", "budget");
    return;
  }

  const overflow = "overflow" in decision ? decision.overflow : undefined;
  // When they asked for depth, far more left over than a page holds goes as a file of the whole
  // reply, made before this page goes, so the page says so only when the file exists. A plain
  // reply that ran long is a reply that should have been shorter, and it still asks.
  const asFile =
    overflow && input.phase === "reply" && turn.depth
      ? await overflowFile(turn, text, overflow)
      : undefined;
  const lastLine = asFile
    ? fillName(plane, plane.copy.files.overflowAsFile)
    : overflow === undefined
      ? plane.copy.overflowHint
      : await overflowHintFor(turn, plane.copy, text);
  // Held to the shape, "Want the rest?" is the one offer after the bubbles, a bubble of its own.
  const bubbles = withOverflowHint(decision, lastLine, !turn.depth);
  // The one source a search listed on this turn may show its card, as a weather answer's does.
  const linkPreview =
    input.phase === "reply"
      ? previewAddress({
          bubbles,
          written: given.text,
          listed: (url) => listedOnTurn(row?.tags, url),
        })
      : undefined;

  if (input.phase === "reply") stopTyping(turn);
  const replyKey = `${turn.turnKey}:reply:${input.partId}`;
  // A code-made draft offer stands only where the reply ends on it (OM-3, ruling E6). A long
  // answer's early first bubble is not where it ends, so it waits for the rest.
  if (input.phase === "reply" && input.early !== true) {
    await settleDraftOffer({
      turnKey: turn.turnKey,
      bubbles,
      market: turn.market,
      channel: turn.channel,
    });
  }
  // The one offer of iMessage on Telegram rides as the last line of a whole, plain reply, once a
  // person, where nothing else asks or offers in it (IMO1 to IMO7); kept as this turn's offer, its
  // [Yes] [No] are the buttons below. Never a message of its own, and never on an answer that is
  // spoken too, which would say it again (IMO3).
  const linkOffer =
    input.phase === "reply" &&
    given.early !== true &&
    given.spent === undefined &&
    overflow === undefined &&
    own === undefined &&
    !acted &&
    turn.depth !== true
      ? await linkOfferFor(
          turn,
          bubbles,
          voiceReasonOf(row?.tags) !== undefined
        )
      : undefined;
  const said = linkOffer ? withLineLast(bubbles, linkOffer.line) : bubbles;
  // An offer the model made in its own words carries [Yes] [No] and is kept as data (ER6), its
  // buttons only under the offer its words end on: never under "Want the rest?", where a cut left
  // the offer in the part held back (LQC11).
  const buttons =
    input.phase === "reply"
      ? keyboardRows(
          await turnOfferButtons({
            turnKey: turn.turnKey,
            replyKey,
            copy: {
              buttonPick: plane.copy.tasks.buttonPick,
              buttonYes: plane.copy.errands.buttonYes,
              buttonNo: plane.copy.errands.buttonNo,
            },
          }),
          keyboardOn({
            bubbles: said,
            hints: [
              lastLine,
              plane.copy.overflowHint,
              ...Object.values(plane.copy.overflowHintIn),
            ],
          }).rides
        )
      : undefined;
  // As the channel says each bubble landed, where it does (Telegram): the first is the turn's
  // first bubble, and the last is when the reply was delivered (SS2, B2X4).
  let firstLandedAt: number | undefined;
  let lastLandedAt: number | undefined;
  const sent = await sendOwed({
    ...owedOn(turn),
    threadTo: input.phase === "reply" ? turn.threadTo : undefined,
    buttons,
    onLanded: (index, at) => {
      if (index === 0) firstLandedAt ??= at;
      lastLandedAt = at;
    },
    // On a sad turn, a notice due now is a bubble of its own and not an aside on a condolence,
    // where a market has said so (section 2.5). Buttons stay under the words they answer.
    noticeApart:
      input.phase === "reply" &&
      buttons === undefined &&
      (turn.eqMode === "care" || turn.eqMode === "heard") &&
      ownEntry(plane.markets, turn.market)?.features.noticeOwnBubble === true,
    key:
      input.phase === "reply" || asksThem ? replyKey : `${turn.turnKey}:status`,
    ride: asksThem ? "turn" : undefined,
    // With the question they were asked in it, because "yes" means nothing to anyone reading
    // the thread back without that, and something that reads it decides whether to answer.
    body: linkOffer
      ? `${text}\n\n${linkOffer.line}`
      : overflow
        ? `${text}\n${lastLine}`
        : text,
    bubbles: said,
    // The offer's line stays the last line, a notice due now folded before it (JC9).
    keptLast: linkOffer?.line,
    cutAt:
      overflow && !asFile ? decision.bubbles.at(-1)?.slice(-80) : undefined,
    linkPreview,
    // The answer takes what rides with it, where a channel holds a turn to its sends (RBC4). Never
    // on a crisis turn, whose answer is the referral and nothing else.
    carries:
      input.phase === "reply" && given.early !== true && turn.crisis !== true,
    // A mark only, when the channel is asked for it (BOB7).
    replyPart: input.phase === "reply",
  });
  // The reply that carried the one offer never went, so it was never made (IMO7).
  if (linkOffer && sent === "refused") {
    await giveBackLinkOffer(linkOffer, turn.market);
  }
  if (asFile && (sent === "landed" || sent === "deferred")) {
    await sendOverflowFile(turn, asFile, input.partId);
  }
  // What did not fit is kept beside the reply, so a bare yes sends it with no model (W11, R14).
  // Where the model itself was cut off, nothing past the cut exists to keep.
  if (
    overflow !== undefined &&
    !asFile &&
    !text.includes(truncationMarker) &&
    (sent === "landed" || sent === "deferred")
  ) {
    // No turn key on it: it is no line of the turn's, sent or dropped (`turnDeliveryState`).
    await reserveOutboundMessage(db, {
      conversationId: turn.conversationId,
      channel: turn.channel,
      idempotencyKey: restKeyOf(turn.turnKey, input.partId),
      body: overflow,
      status: "suppressed",
    }).catch((cause: unknown) => {
      logFailure("reply rest", cause);
    });
  }
  if (sent === "landed") {
    countUsage(turn.subjectHash, turn.market, {
      type: "bubbles",
      at: Date.now(),
      count: bubbles.length,
    });
    // Sign-up to our first bubble, kept once on their row and never as a point (B3).
    countUsage(turn.subjectHash, turn.market, {
      type: "onboarding",
      at: Date.now(),
      mark: "first_bubble",
    });
    const landedAt = lastLandedAt ?? Date.now();
    recordStage(
      turn.turnKey,
      given.early
        ? "first_bubble_delivered"
        : input.phase === "reply"
          ? "delivered"
          : "status_delivered",
      landedAt
    );
    if (given.early === true || input.phase === "reply") {
      markFirstBubble(turn.turnKey, bubbles.length, firstLandedAt ?? landedAt);
    }
    return;
  }
  // A provider said to wait, so this goes when it can, and they hear it then.
  if (sent === "deferred") {
    recordStage(turn.turnKey, `${input.phase}_deferred`);
    return;
  }
  // The send failed. Try once to tell them, on the same honest path as everything else.
  await apologize(turn, "turn_failed");
}

/**
 * Whether this turn's mail searches handed over all that matched, on the mailbox's own word (SF5):
 * then a list of them already shows everything there is, and "Want the rest?" after it reads as if
 * more mail were waiting. Such a reply goes whole, as one whose cut part they asked for does.
 */
function listedWhole(
  turn: TurnAttributes,
  tags: Readonly<Record<string, string>> | undefined
) {
  if (!mailListedWhole(tags)) return false;
  recordTag(turn.turnKey, "rest_read", "listed_whole");
  return true;
}

/** How long a cut reply waits to learn whether the cut part was asked for. Past it, it goes whole. */
const askedRestMs = 1200;

/**
 * Whether the part of a capped reply that would be cut holds something the person asked for (QA4):
 * read on the decision layer, against their own words on this turn. Late, failed or unread is a
 * yes, so a reply goes whole rather than hold back an answer they asked for: the cost is a longer
 * reply, where a wrong no costs a question unanswered.
 */
async function restWasAsked(
  turn: TurnAttributes,
  sent: readonly string[],
  cut: string
) {
  const message = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  // Worded by the turn's view of the prompt registry: a registry this process could not read
  // fails as the call does, and the reply goes whole.
  const reading = await turnPrompts(turn)
    .then(async (prompts) => {
      const questions = askedRestQuestions(prompts);
      const result = await productionComposition
        .stackFor(turn.market)
        .llm.decide(
          {
            route: "judge",
            family: "judge",
            channel: turn.channel,
            input: askedRestInput({
              message: message.slice(0, 2000),
              sent: sent.join("\n").slice(0, 2000),
              cut: cut.slice(0, 3000),
            }),
            questions,
            oneJudgment: questions,
            promptCacheKey: askedRestCacheKey(prompts),
          },
          {
            market: turn.market,
            signal: AbortSignal.timeout(askedRestMs),
            correlationHash: turn.subjectHash,
            trace: turn.traceId
              ? {
                  traceId: turn.traceId,
                  turnKey: turn.turnKey,
                  artifactSet: prompts.set,
                }
              : undefined,
          }
        );
      return readAskedRest(result.answers, askedRestLine(prompts));
    })
    .catch((cause: unknown) => {
      logFailure("asked rest", cause);
      return undefined;
    });
  recordTag(turn.turnKey, "rest_read", reading ?? "unread");
  return reading !== "extra";
}

/** How long the reading of words after a tool's own message may take. Past it, the words go. */
const ownWordsMs = 1500;

/**
 * A turn's closing words after its tool's own message (MW1, amending MG4), true where nothing more
 * is to be sent for them:
 * - a card held for them goes with them leading it, as one message; one that cannot carry them
 *   goes alone and the words after it;
 * - after a file, a picture or a page already sent, they stay unsent only where that message holds
 *   them, shown by code, or a clear reading says they add nothing the person needs; a question, a
 *   failure, an answer or a caveat always goes. Late, failed or unsure sends them.
 * What is not sent is on the turn's record, by why and how long.
 */
async function wordsWentWithOwn(
  turn: TurnAttributes,
  own: OwnMessageHow,
  tags: Readonly<Record<string, string>> | undefined,
  text: string
) {
  if (own.as === "card") {
    const waiting = ownCardWaiting(tags);
    if (await cardWithWords(turn.turnKey, own, text, !waiting)) {
      recordTag(turn.turnKey, "reply_folded", "card");
      return true;
    }
    if (waiting) await showHeldCard(turn.turnKey);
    recordTag(turn.turnKey, "reply_after_own", "card");
    return false;
  }
  if (wordsAsk(text)) return false;
  const unsent = (why: string) => {
    recordTag(turn.turnKey, "reply_dropped", why);
    recordTag(turn.turnKey, "reply_dropped_chars", String(text.length));
    return true;
  };
  if (wordsHeldBy(own.text, text)) return unsent(ownMessageTag);
  const message = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  // Worded by the turn's view of the prompt registry: one this process could not read fails as
  // the call does, and the words go.
  const reading = await turnPrompts(turn)
    .then(async (prompts) => {
      const questions = ownMessageQuestions(prompts);
      const result = await productionComposition
        .stackFor(turn.market)
        .llm.decide(
          {
            route: "triage",
            family: "message",
            channel: turn.channel,
            input: ownMessageInput({
              message: message.slice(0, 2000),
              sent: own.text.slice(0, 2000),
              words: text.slice(0, 3000),
            }),
            questions,
            oneJudgment: questions,
            promptCacheKey: ownMessageCacheKey(prompts),
          },
          {
            market: turn.market,
            signal: AbortSignal.timeout(ownWordsMs),
            correlationHash: turn.subjectHash,
            trace: turn.traceId
              ? {
                  traceId: turn.traceId,
                  turnKey: turn.turnKey,
                  artifactSet: prompts.set,
                }
              : undefined,
          }
        );
      return readOwnMessage(result.answers, ownMessageLine(prompts));
    })
    .catch((cause: unknown) => {
      logFailure("words after own message", cause);
      return undefined;
    });
  if (reading === "restates") return unsent("own_message_restates");
  recordTag(turn.turnKey, "reply_after_own", reading ?? "unread");
  return false;
}

/** How long a letter's slot waits to learn whose letter it is. Past it, the slot stays as written. */
const signsAsThemMs = 1500;

/**
 * A letter's name slot filled, or gone where no name is known, only where the decision layer reads
 * that the person we talk to signs it (OX5): a letter drafted for someone else keeps its slot as the
 * model wrote it. Unsure, late or failed keeps it too, which is what was sent before.
 */
async function signedAsThem(turn: TurnAttributes, text: string) {
  const words = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
    .map(ownWordsOfBody)
    .join("\n");
  // The question's words come from the turn's view of the prompt registry (batch 0's proof): a
  // registry this process could not read fails as the call does, and the slot stays.
  const theirs = await turnPrompts(turn)
    .then(async (prompts) => {
      const questions = [signsAsThemQuestion(prompts)];
      const result = await productionComposition
        .stackFor(turn.market)
        .llm.decide(
          {
            route: "triage",
            family: "message",
            channel: turn.channel,
            input: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: asUntrustedData(
                      JSON.stringify({
                        person_asked: words.slice(0, 2000),
                        draft: text.slice(0, 3000),
                      })
                    ),
                  },
                ],
              },
            ],
            questions,
            oneJudgment: questions,
            promptCacheKey: signsAsThemCacheKey(prompts),
          },
          {
            market: turn.market,
            signal: AbortSignal.timeout(signsAsThemMs),
            correlationHash: turn.subjectHash,
            trace: turn.traceId
              ? {
                  traceId: turn.traceId,
                  turnKey: turn.turnKey,
                  artifactSet: prompts.set,
                }
              : undefined,
          }
        );
      return signsAsThem(result.answers, prompts);
    })
    .catch((cause: unknown) => {
      logFailure("sender name", cause);
      return false;
    });
  return theirs ? withSenderName(text, await senderNameOf(turn)) : text;
}

/**
 * The name the person goes by, for a letter's name slot (OS-3): the sign-up page's, or the first
 * name their channel shows. None in a group, whose whole room reads the reply, where the market runs
 * without what we know of them, or where it cannot be read: the slot then goes, never shown.
 */
async function senderNameOf(turn: TurnAttributes) {
  if (turn.inGroup === true || turn.personaOff === true) return undefined;
  try {
    const owner = await conversationOwner(
      db,
      turn.channel,
      turn.conversation.conversationId
    );
    if (owner === undefined) return undefined;
    const identity = await findIdentityForConversation(db, turn.channel, owner);
    if (!identity) return undefined;
    return await callNameOf(db, turn.channel, identity.externalId);
  } catch (cause) {
    logFailure("sender name", cause);
    return undefined;
  }
}

/**
 * A bare yes right after a reply we cut sends what did not fit, from the row kept beside it, with
 * no model call (W11, ruling R14): only where that reply is the newest line we sent and nothing of
 * theirs came in between. What still does not fit goes behind "Want the rest?" again. Whether it
 * answered; where there is nothing kept, the yes goes on to a model as before.
 */
export async function sendStoredRest(input: {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly channel: string;
  readonly market: string;
  readonly subject: string;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly firstId: bigint;
  readonly stages: Readonly<Record<string, number>>;
}) {
  const stored = await storedRestBefore(db, {
    conversationId: input.conversationId,
    beforeId: input.firstId,
    since: new Date(Date.now() - replyPathTimings.restKeptMs),
  });
  if (!stored) return false;
  const { plane } = await productionComposition.source.effective();
  const composed = composeBubbles(stored.rest, "depth");
  if (composed.bubbles.length === 0) return false;
  await openConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    market: input.market,
    stages: input.stages,
    tags: { route: "rest", triage: "words" },
  });
  const bubbles = withOverflowHint(composed, plane.copy.overflowHint, true);
  const partId = "rest";
  const sent = await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.market,
    subjectHash: input.subject,
    turnKey: input.turnKey,
    inboundId: input.inboundId,
    key: `${input.turnKey}:reply:${partId}`,
    body: composed.overflow
      ? `${composed.bubbles.join("\n")}\n${plane.copy.overflowHint}`
      : composed.bubbles.join("\n"),
    bubbles,
    cutAt: composed.overflow ? composed.bubbles.at(-1)?.slice(-80) : undefined,
  });
  if (composed.overflow && (sent === "landed" || sent === "deferred")) {
    await reserveOutboundMessage(db, {
      conversationId: input.conversationId,
      channel: input.channel,
      idempotencyKey: restKeyOf(input.turnKey, partId),
      body: composed.overflow,
      status: "suppressed",
    });
  }
  await markBurstDispatched(db, input.turnKey);
  await settleConversationTurn(db, {
    turnKey: input.turnKey,
    conversationId: input.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("rest turn", cause);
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
  return true;
}

/**
 * The turn's tag for the reaction the channel took on their message, with its `ReactionTone` (the
 * plan's contract: the voice side writes it in `put` when the channel took it; this reads it).
 */
const reactedTag = "reacted";

/**
 * What can wait until they have had their answer, so it costs a reply nothing. One thing at
 * most: asking their age comes first, and being told of another way to reach us waits for a
 * later turn, so nobody gets two asks in a row, and each is said once and never again.
 */
async function afterAnAnswer(
  turn: TurnAttributes,
  done: { readonly workRan: boolean }
) {
  // Asking their age, the speak-up question and another way to reach us are theirs alone, and a
  // group's whole room reads what goes there, now that a group turn can run work (GR9).
  if (turn.inGroup === true) return;
  // Their answer is owed to what we just asked. One question at a time.
  const { lastOutbound } = await quietTurnState(db, {
    conversationId: turn.conversationId,
    turnKey: turn.turnKey,
  });
  if (lastOutbound && lastMessageAsked(lastOutbound)) return;
  const owner = await conversationOwner(
    db,
    turn.channel,
    turn.conversation.conversationId
  );
  const identity =
    owner === undefined
      ? undefined
      : await findIdentityForConversation(db, turn.channel, owner);
  if (!identity) return;
  if (await askAgeIfDue(turn, identity)) return;
  // Where a channel charges for each message and the turn has had its one, the offers wait (RBC2).
  if (!(await roomForOptional(turn, false))) return;
  // A serious moment gets the reply and nothing unasked after it (PSV7): both offers wait.
  if (await offersWait(turn, identity.userId)) return;
  // The speak-up question waits for their first finished task (SU9, decision FI7).
  if (
    done.workRan &&
    (await askSpeakUpAfterTask({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subject: turn.subjectHash,
      turnKey: turn.turnKey,
    }).catch((cause: unknown) => {
      logFailure("speak up", cause);
      return false;
    }))
  ) {
    return;
  }
  await offerSecondChannelOnce(turn, identity, (channel) =>
    productionComposition.openDoor(channel)
  );
}

/**
 * They told us something, it is written down, and a model had nothing to add. A thumbs-up says
 * it was heard, and a couple of words where a channel has no such thing.
 */
async function acknowledgeNoted(turn: TurnAttributes) {
  const messageId = await providerIdOfInbound(db, turn.inboundId);
  const reacted =
    messageId === undefined
      ? undefined
      : await productionComposition
          .stackFor(turn.market)
          .channel.acknowledge(
            turn.conversation,
            { conversation: turn.conversation, messageId },
            "like",
            controlFor(turn)
          );
  if (reacted?.mode === "native" || reacted?.mode === "degraded") return;
  // Where one reply holds, a channel with no reaction gets nothing in its place (ONR9).
  if (oneReplyIn(turn.market)) return;
  const { plane } = await productionComposition.source.effective();
  const text = fillName(plane, plane.copy.noted);
  await sendOwed({
    ...owedOn(turn),
    key: `${turn.turnKey}:noted`,
    body: text,
    bubbles: [text],
  });
}

async function sayDeclined(turn: TurnAttributes) {
  const { plane } = await productionComposition.source.effective();
  const text = fillName(plane, plane.copy.declined);
  await sendOwed({
    ...owedOn(turn),
    key: `${turn.turnKey}:declined`,
    body: text,
    bubbles: [text],
  });
}

/** What they sent reads as wanting an answer. A read that fails says nothing either way. */
async function turnNeededWords(turnKey: string) {
  const bodies = await bodiesOfTurn(db, turnKey).catch((cause: unknown) => {
    logFailure("settle bodies", cause);
    return [];
  });
  return bodies.some(
    (body) => readMessage({ body, attachments: [] }).kind === "words"
  );
}

/** The turn is over: decide whether anything is still owed, and record how it went. */
export async function settleTurn(
  turn: TurnAttributes,
  input: {
    readonly outcome: TurnSettledData["outcome"];
    readonly errorCode?: string | undefined;
    readonly workRan: boolean;
    readonly onlyNoted?: boolean | undefined;
    /**
     * Some tool finished a task of theirs (`finishedATask`): not only noted, steered work under
     * way, started a job or changed a setting. Left out, nothing did.
     */
    readonly finishedTask?: boolean | undefined;
    readonly toolCalls?: number | undefined;
    readonly toolMs?: number | undefined;
  }
) {
  stopTyping(turn);
  const records = await Promise.all([
    turnDeliveryState(db, turn.turnKey),
    readConversationTurn(db, turn.turnKey),
  ]).catch((cause: unknown) => {
    logFailure("settle read", cause);
    return undefined;
  });
  if (!records) {
    // Nothing to go on and no way to record it. A failed turn still says so.
    if (input.outcome !== "completed" && input.outcome !== "cancelled") {
      await apologize(turn, "turn_failed");
    }
    return {
      compactSoon: false,
      compactNow: false,
      erasureRequested: undefined,
      stopRequested: false,
      forgot: false,
    };
  }
  const [state, row] = records;
  closeTurnTrace(turn, row, {
    outcome: input.outcome,
    toolCalls: input.toolCalls ?? 0,
    toolMs: input.toolMs,
  });
  // Their own counts: a turn, whether it failed, and how long its reply took (OV8).
  const webhookAt = row?.stages.webhook;
  const deliveredAt = row?.stages.delivered;
  countUsage(turn.subjectHash, turn.market, {
    type: "turn",
    at: deliveredAt ?? Date.now(),
    failed: input.outcome !== "completed" && input.outcome !== "cancelled",
    bubbles: 0,
    deliveredMs:
      webhookAt !== undefined && deliveredAt !== undefined
        ? Math.max(0, deliveredAt - webhookAt)
        : undefined,
  });
  // The framework has its own copy of these by now.
  if (row?.tags.uploads) void releaseUploads(turn);
  const errorCode = row?.errorCode ?? input.errorCode;
  // They answered what it asked and a tool ran on that, so the question was not the last word.
  const questionAnswered = !state.replied && row?.stages.answered !== undefined;
  // Its reply was held and a rerun is on the way, so nothing here has failed yet.
  const heldForRerun =
    input.outcome === "completed" &&
    row?.tags[heldTag] !== undefined &&
    row.tags[rerunSettledTag] === undefined;
  if (heldForRerun) recordTag(turn.turnKey, rerunSettledTag, "1");
  // Its one place in the capture funnel, from the tags the turn left (MF14), once: a held reply
  // settles again when its rerun ends, and is counted then. A turn whose words they asked to have
  // erased is not counted at all. The burst ledger's follow-up settles this same turn again (OA-2),
  // after tagging it: it was counted the first time.
  if (
    row &&
    !heldForRerun &&
    row.tags[burstRestTag] === undefined &&
    row.tags.erasure_requested === undefined
  ) {
    void countCaptureOf(turn, row.tags);
  }
  const settlement = decideTurnSettlement({
    outcome: input.outcome,
    errorCode,
    // A tool's own message was this turn's one reply, where one reply holds (MG4); a card held
    // for words that never came goes now, alone (MW1).
    delivered:
      heldForRerun ||
      (state.answered && !questionAnswered) ||
      ownMessageLanded({ market: turn.market, tags: row?.tags }) ||
      (ownCardWaiting(row?.tags) &&
        oneReplyIn(turn.market) &&
        (await showHeldCard(turn.turnKey))),
    droppedAsStale: state.droppedAsStale,
    workRan: input.workRan,
    onlyNoted: input.onlyNoted,
    startMarked: row?.tags.first_line === "reaction",
    neededWords:
      input.outcome === "completed" && !state.answered
        ? await turnNeededWords(turn.turnKey)
        : false,
  });
  if (
    questionAnswered &&
    row.tags[deniedTag] !== undefined &&
    input.outcome === "completed"
  ) {
    // They said no and a model had nothing to add. A thumb on what they asked for would read as
    // a yes, and "came back with nothing useful" is not what happened.
    await sayDeclined(turn).catch((cause: unknown) => {
      logFailure("declined", cause);
    });
  } else if (settlement.action === "apologize" && !state.apologized) {
    await apologize(turn, settlement.kind);
  } else if (settlement.action === "acknowledge") {
    await acknowledgeNoted(turn).catch((cause: unknown) => {
      logFailure("noted", cause);
    });
  }
  const folded = await settleConversationTurn(db, {
    turnKey: turn.turnKey,
    conversationId: turn.conversationId,
    outcome: input.outcome,
    errorCode,
    settledAt: Date.now(),
  });
  // Their answer as a voice note too, after the text and before anything else is asked (VR1).
  const voiceReason = voiceReasonOf(row?.tags);
  if (
    input.outcome === "completed" &&
    state.replied &&
    voiceReason &&
    !turn.crisis &&
    // A voice copy they asked for, or set on, is what their ask is answered in, so one reply does
    // not take it (ONR8); one read off their own voice note is a copy they can do without.
    ((oneReplyIn(turn.market) && voiceReason !== "voice_in") ||
      (await roomForOptional(turn, false)))
  ) {
    await sayItToo(turn, voiceReason);
  }
  // What rode in this conversation and no answer could carry goes now, as few messages as hold it,
  // and never on a crisis turn, which says the referral and nothing else (RBC5).
  if (!turn.crisis) {
    await sendRiders(owedOn(turn)).catch((cause: unknown) => {
      logFailure("riders", cause);
    });
  }
  // Only once it has landed, because this is the last thing on their screen, and an answer that
  // a provider has asked us to wait with would arrive after it.
  if (
    input.outcome === "completed" &&
    state.answered &&
    !turn.crisis &&
    !(await turnHasHeldBack(db, turn.turnKey).catch(() => true)) &&
    // A question of the turn's own that nobody has answered yet, such as the location ask's
    // button, is owed their answer: nothing more is asked after it (XJ8).
    !(
      row?.stages.answered === undefined &&
      (await turnAskedSomething(db, turn.turnKey).catch(() => true))
    )
  ) {
    await afterAnAnswer(turn, {
      // A change to a job under way, a job's start or a setting finishes nothing, so the
      // speak-up question waits, for a turn that finished one or for the job's result (SU9, XB4).
      workRan:
        input.workRan &&
        input.onlyNoted !== true &&
        input.finishedTask === true,
    }).catch((cause: unknown) => {
      logFailure("after an answer", cause);
    });
  }
  // A message that steered this turn brought its files in with it, and they are done too.
  for (const earlier of folded) {
    if (earlier.tags.uploads) {
      void releaseUploads({ ...turn, turnKey: earlier.turnKey });
    }
  }
  return {
    compactSoon: row?.tags.compact_soon === "1",
    // Past the line where one more turn could make the framework compact while they wait (CS4).
    compactNow: row?.tags.compact_now === "1",
    erasureRequested: row?.tags.erasure_requested,
    stopRequested: row?.tags.stop_requested === "1",
    forgot: row?.tags.session_retired === "forgot",
  };
}

/** What a question says, and what it offers. A model wrote all of it. */
/** What a question asked, as the session keeps it: what `questionOf` reads of it. */
type AskedRequest = NonNullable<ReturnType<typeof interaction>>["request"];

/** A question to ask: as it opened, or as the session keeps it when it waited its turn (OQ1). */
type AskedNow = Pick<
  NonNullable<ReturnType<typeof interaction>>,
  "interactionId" | "request"
>;

async function questionOf(
  turn: TurnAttributes,
  data: { readonly request: AskedRequest }
) {
  const { request } = data;
  const link = request.link?.url ?? request.signIn?.url;
  // What an approval says is a tool's fixed wording, and only what a model asks is its own.
  const prompt = composeBubbles(
    await asItMayBeSaid(
      turn,
      request.prompt,
      request.kind === "approval" ? "as_written" : "ours",
      "question"
    ),
    "whole"
  ).bubbles.join("\n");
  const { plane } = await productionComposition.source.effective();
  // Deleting everything takes their typed word, so it shows no yes to tap (LPA2).
  const wordOnly =
    request.kind === "approval" &&
    request.prompt.includes(fillName(plane, plane.copy.rights.eraseAsk));
  const options = (request.options ?? [])
    .filter(({ id }) => !(wordOnly && id === APPROVE_OPTION_ID))
    // A model chose these as well, and a button can claim as much as a sentence can.
    .filter(
      ({ label }) =>
        // Where the market has dropped the persona, what a reply may not say no button says (A2B12).
        guardOutput(label, guardLinesFor(plane, turn.market), {
          personaOff: turn.personaOff,
        }).breaches.length === 0
    )
    .map(({ id, label }) => ({
      // A person's tap only has to find its way back.
      id: scanForCards(id).scrubbed,
      label: scanForCards(label).scrubbed,
    }));
  return { prompt, options, link: link && scanForCards(link).scrubbed };
}

async function askWithButtons(turn: TurnAttributes, data: AskedNow) {
  const { request, interactionId } = data;
  const { prompt, options, link } = await questionOf(turn, data);
  if (prompt === "" && options.length === 0 && !link) return;
  // It is their turn now. Showing work while waiting on them would be a lie.
  stopTyping(turn);
  recordStage(turn.turnKey, askedStage);
  // It waits for a provider like anything else, or it would wait for an answer nobody saw.
  // A link is a message like any other, and it can be the first one of their day.
  await sendOwed({
    ...owedOn(turn),
    key: `${turn.turnKey}:ask:${interactionId}`,
    body: [prompt, ...options.map(({ label }) => label), link]
      .filter(Boolean)
      .join("\n"),
    bubbles: prompt === "" ? [] : [prompt],
    options: options.length > 0 ? options : undefined,
    handoff: link
      ? { purpose: request.signIn ? "oauth" : "approval", url: link }
      : undefined,
  });
}

/**
 * A question of ours that has its answer, or was withdrawn, or ran out (W8, ruling K7): its buttons
 * come off where the channel edits in place, so a tap on a dead one cannot say "That question has
 * already closed", and nothing is resent where it cannot (no second copy of the question). An
 * approval a new message withdrew is not said back (decision KX13): any message withdraws one, a
 * typed no, a correction or a crisis message among them, and nothing here can tell which.
 */
export async function settleAsk(
  turn: TurnAttributes,
  input: {
    readonly interactionId: string;
    readonly outcome: string;
    readonly request?: AskedRequest | undefined;
  }
) {
  const row = await outboundByKey(db, {
    conversationId: turn.conversationId,
    key: `${turn.turnKey}:ask:${input.interactionId}`,
  });
  if (!row?.providerMessageId || input.request === undefined) return;
  const channel = productionComposition.stackFor(turn.market).channel;
  const capabilities = await channel
    .capabilities(turn.conversation, controlFor(turn))
    .catch(() => undefined);
  const windowMs = capabilities?.edit.windowMs;
  if (
    capabilities?.edit.support !== "native" ||
    capabilities.choices.support !== "native" ||
    (windowMs !== undefined && Date.now() - row.createdAt.getTime() > windowMs)
  ) {
    return;
  }
  const { prompt } = await questionOf(turn, { request: input.request });
  if (prompt === "") return;
  await channel
    .edit(
      { conversation: turn.conversation, messageId: row.providerMessageId },
      prompt,
      controlFor(turn),
      { buttons: [] }
    )
    .catch((cause: unknown) => {
      logFailure("stale buttons", cause);
    });
}

/** Anything a turn stops to ask. It cannot wait silently for an answer nobody saw. */
export async function askInThread(turn: TurnAttributes, data: AskedNow) {
  const { request, interactionId } = data;
  const channel = productionComposition.stackFor(turn.market).channel;
  const capabilities = await channel
    .capabilities(turn.conversation, controlFor(turn))
    .catch(() => undefined);
  // A channel with buttons asks with them, and a tap answers the question itself.
  if (
    capabilities?.choices.support === "native" &&
    (request.link?.url || request.signIn?.url || request.prompt.trim())
  ) {
    await askWithButtons(turn, data);
    return;
  }
  const { prompt, options, link } = await questionOf(turn, data);
  const text = [
    prompt,
    options.length > 0
      ? options.map(({ label }) => label).join(" / ")
      : undefined,
    link,
  ]
    .filter(Boolean)
    .join("\n");
  // A question has to be read whole, because what they answer is what it says.
  const { bubbles } = composeBubbles(text, "whole");
  if (bubbles.length === 0) return;
  // It is their turn now. Showing work while waiting on them would be a lie.
  stopTyping(turn);
  recordStage(turn.turnKey, askedStage);
  await sendOwed({
    ...owedOn(turn),
    key: `${turn.turnKey}:ask:${interactionId}`,
    body: text,
    bubbles,
  });
}
