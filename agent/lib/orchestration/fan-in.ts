/**
 * What a person hears when work comes back. Everything a job's workers found becomes one short
 * message, threaded to what asked for it where the channel can do that, and it is the coordinator's
 * to say: a worker has no way to a person, so it cannot say anything this did not let through.
 */
import { productionComposition } from "@compose/production";
import { callPrompts } from "@agent/lib/registry/call";
import { turnPrompts } from "@agent/lib/registry/turn";
import {
  foundFewerWords,
  writtenCutWords,
  writtenHeldWords,
  writtenUncheckedWords,
} from "@core/judge/lead-asks";
import type { WrittenHeldWhy } from "@core/judge/lead-asks";
import {
  bookingShownOfEvidence,
  bookingShownWords,
} from "@core/orchestration/recovery";
import { ours } from "@core/content-screen/outside";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { finishedText } from "@core/ports/llm";
import type { DecideAnswer, LlmTool } from "@core/ports/llm";
import {
  composeMessages,
  numberedByCard,
  numbersOnlyFromCard,
  offerFiguresHedged,
  picksOnlyFromCard,
  owesAPick,
  partInWords,
  pickMessages,
  plainResult,
  answerAsAsked,
  bubblesBesidePage,
  composedToRead,
  statesOnlyWhatStood,
  closestPagesOf,
  figureHeldIn,
  figuresLeftOutOf,
  fileHereArtifact,
  fileHereCacheKey,
  fileHereMostAsked,
  filePromisedByCode,
  fileHereQuestions,
  gapsOfTheirAsk,
  gapsStated,
  gapsToSay,
  handBackBubbles,
  interleaved,
  namedFigures,
  offerAtEnd,
  sentencesOf,
  sourcesLineFor,
  statesARefusedFigure,
  unavailableCacheKey,
  unavailableQuestions,
  whyFromCard,
  withoutFilePromises,
  withoutSentences,
  withoutUnavailable,
  wordsAfterLead,
} from "@core/orchestration/fan-in";
import { withTagsOff } from "@core/orchestration/claim-labels";
import type { ClaimTag } from "@core/orchestration/claim-labels";
import { withoutOpenSlots } from "@core/orchestration/slots";
import {
  pickApartCacheKey,
  pickApartInput,
  pickApartLine,
  pickApartQuestions,
  readPickApart,
} from "@core/judge/picks-apart";
import type {
  ClosestPage,
  FilesSaid,
  shoppingBubbles,
} from "@core/orchestration/fan-in";
import { cardKinds, codeKind, connectorKind } from "@core/orchestration/kinds";
import type { AnswerMode } from "@core/orchestration/answer-mode";
import { briefOf } from "@core/orchestration/brief";
import {
  figureConfirmed,
  figureSaid,
  standingFiguresOf,
} from "@core/compute/figures";
import { nextResultTry } from "@core/orchestration/result-tries";
import type { ResultRowState } from "@core/orchestration/result-tries";
import { isOpenTask } from "@core/orchestration/task";
import { isSecondLookOrigin } from "@core/orchestration/second-look";
import type { TaskStopReason, TaskStatus } from "@core/orchestration/task";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { restartStandsMs } from "@core/errands/model";
import type { OfferDraft } from "@core/errands/model";
import { siteList } from "@core/errands/words";
import { readSiteOf } from "@core/research/read-set";
import { offerPassIn } from "@core/browser/offer-pass";
import { asksToTransact } from "@core/browser/look-only";
import { asksForDepth, piecesOf } from "@core/turn/style-guard";
import { countedReading } from "@core/control-plane/arms-counted";
import { armsCounted, bubbleCap } from "@config/settings";
import { stageWords } from "@core/browser/stage";
import { planCapIn, spendCapIn, spendCapOf } from "@core/browser/spend-cap";
import { nightsIn, partyIn } from "@core/browser/price-basis";
import { planSum } from "@core/orchestration/plan";
import { refusalPictureStart } from "@core/cards/proof";
import { cardPartOfName } from "@core/cards/plan";
import type { PlanPart, PlanSum } from "@core/orchestration/plan";
import { priceText } from "@core/turn/disclosure";
import type { ReadAmount } from "@core/actions/values";
import { finePrintLines, finePrintsOf } from "@core/commerce/fine-print";
import type { FinePrintResult } from "@core/commerce/fine-print";
import {
  refusedStoreLines,
  refusedStoresOf,
} from "@core/commerce/refused-stores";
import type { RefusedStore } from "@core/commerce/refused-stores";
import { hasShopName, namedStoresOf } from "@core/commerce/named-stores";
import {
  missedStoresLine,
  missedStoresOf,
  triedStoresLine,
  unreachedStoresLine,
} from "@core/commerce/store-outcomes";
import type { BookingShown, StageOutcome } from "@core/browser/stage";
import {
  cartLinkOf,
  heldPress,
  elsewhereSites,
  lastOptions,
  lastStage,
  pacedSites,
  shortOfTheCart,
  personFacingClaims,
  personFacingGaps,
  refusedSites,
  restsOnTheBrowser,
  sourcesOfClaims,
} from "@core/orchestration/report";
import type { HeldPress } from "@core/orchestration/report";
import { onlyAddsToCart } from "@core/browser/commit";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import { workerReportSchema } from "@core/orchestration/report";
import { asUntrustedData } from "@core/safety/untrusted";
import { z } from "zod";
import {
  cardOptionsOf,
  foundInRecord,
  keptPickList,
  optionsOfRecord,
  pagesReadText,
} from "@core/orchestration/hand-back";
import type { FoundInRecord } from "@core/orchestration/hand-back";
import type { KeptOptions } from "@core/orchestration/report";
import {
  availableIn,
  leadNumberIn,
  ledBy,
  offerFromKept,
} from "@core/turn/offer";
import type { OpenOffer } from "@core/turn/offer";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  madeNamesOfTask,
  markMadeFileSent,
  unsentFilesOfTasks,
} from "@db/services/files";
import type { MadeFileRow } from "@db/services/files";
import { ownEntry } from "@core/control-plane/decide";
import { resultMessageOf } from "@db/services/messaging";
import { proactiveKeyPrefix } from "@db/services/proactive";
import {
  claimTaskDelivery,
  earliestEndOfTree,
  evidenceOfTask,
  isTreeFinished,
  keepJudgedOfStopped,
  markTaskDelivered,
  moveTask,
  personWordsOf,
  releaseTaskDelivery,
  roomForCall,
  stoodClaimsOf,
  workersOfTask,
} from "@db/services/tasks";
import type { TaskRow } from "@db/services/tasks";
import {
  errandOfSource,
  planKindsOfJob,
  stepsOfErrands,
} from "@db/services/errands";
import {
  pageOnWords,
  filedOnWords,
  pageRidesOnFile,
  picturesToGo,
  prepareResultFile,
  refusalPicturesToGo,
  stillToGo,
  resultFileCarrier,
  resultFileLine,
  sendResultFiles,
} from "../documents/results";
import type { PreparedResult } from "../documents/results";
import { askedFileLine } from "@core/documents/file-form";
import { answerPreviewOfJob } from "../documents/preview";
import { fileLabel, keepMadeFile } from "../documents/files";
import type { KeptFile } from "../documents/files";
import { leadWordsOf } from "../pages/research";
import {
  jobLeadForMessage,
  nameHeldBy,
  unsaidByLead,
} from "@core/orchestration/pick";
import { askSpeakUpAfterJob } from "../messaging/intro";
import { deliverWorkResult } from "../messaging/proactive";
import { wordsHeldBy } from "../messaging/one-reply";
import {
  backgroundReadOf,
  notScreenedNote,
  passedOf,
} from "../messaging/screen";
import { logFailure, traceMetric, withTrace } from "../messaging/trace";
import {
  askedRestCacheKey,
  askedRestLine,
  askedRestInput,
  askedRestQuestions,
  readAskedRest,
} from "@core/judge/asked-rest";
import { heldByScreen, restOfHeld } from "@core/judge/deterministic";
import { judgeYesFrom } from "@core/judge/questions";
import { keptSteeringOf, outsideRead } from "@core/judge/steering";
import { noneAnswered } from "@core/judge/verdict";
import { holdsOnly, trimmedName, trimmedSpec } from "@core/documents/trimmed";
import {
  lettersOf,
  readBackLines,
  titleOfName,
} from "@core/documents/read-back-lines";
import type { ReadBackPartKind } from "@core/documents/read-back-lines";
import type { ClaimJudgment } from "@core/judge/verdict";
import { retireWorkers, tickSoon } from "./control";
import { pressMade } from "./press-made";
import { exitResult } from "./exit";
import { judgeResult } from "./judge";
import { piecesBeyondClaims } from "@core/judge/exit";
import {
  countReading,
  leadQuestionMs,
  pageWordsPassed,
  leadScreenMs,
  tagReading,
} from "./lead-readings";
import { keptHealthNeeds, needLinesReading } from "./need-lines";
import { noteTaskEnded } from "./terminal";
import { chainTakesLeg } from "../errands/chain-events";
import { concludeSecondLook, queueSecondLookQuietly } from "./second-look";
import { requestForAnswer } from "../errands/siblings";
import { figuresReadAsClaimed } from "./figure-readings";
import { heldAsGroup } from "@agent/lib/messaging/group-calls";
import { keptGridLead } from "../research/comparison";
import { keepAnswerPages } from "./answer-pages";
import { noNetworkTold } from "@agent/subagents/code-agent/lib/stopped";
import {
  evidenceByWorker,
  fullWords,
  honestFromRecords,
  jobAnswerModeOf,
  ownLinesOf,
  recordsReadsIn,
  recordsStepLine,
} from "./full-answer";

/** Long enough to write one message and send it, on whichever replica has this. */
const deliveryLeaseMs = 90_000;
const composeMs = 8000;

/** They know already, or they asked for it to stop, and a second word about it would be odd. */
const saysNothing: ReadonlySet<TaskStopReason> = new Set([
  "asked",
  "stopped",
  "erased",
  "crisis",
  "age",
  "no_answer",
  // Its own turn answered what it was for, with no card or line of its own (OJ-1).
  "answered_in_turn",
  // Handed to a research job, whose result they hear in its place (ONP5).
  "handed_on",
]);

type TaskCopy = ControlPlane["copy"]["tasks"];

function failureLine(copy: TaskCopy, reason: TaskStopReason | null) {
  switch (reason) {
    case "deadline":
    case "steps":
      return copy.overDeadline;
    case "budget":
      return copy.overBudget;
    case "worker_died":
      return copy.died;
    // A code job the content screen held, offered no try again (S18, SX26, JV1).
    case "screen_hold":
      return copy.screenHeld;
    // A code job whose work needed the network: what failed and what to do next, no try again (PPR6).
    case "no_network":
      return noNetworkTold;
    default:
      return copy.failed;
  }
}

/**
 * After a press, no line offers to do the job again: one nothing confirmed may have gone through,
 * so they check first, as the press line tells them, and one the site confirmed did (VC1, NL2,
 * decisions TF2, TF17). The line still says why it stopped, with the offer taken off; nor does any
 * row or button offer it (TF12).
 */
function withNoRedoOffer(copy: TaskCopy, pressed: boolean): TaskCopy {
  if (!pressed) return copy;
  return {
    ...copy,
    died: copy.diedAfterPress,
    failed: copy.failedAfterPress,
    overDeadline: copy.overDeadlineAfterPress,
  };
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/**
 * A job's lead for its message: its lines, those of them that stood, and whether they name a pick
 * (`jobLeadForMessage`).
 */
type MessageLead = Pick<
  ReturnType<typeof jobLeadForMessage>,
  "lines" | "stood" | "named"
> &
  Partial<Pick<ReturnType<typeof jobLeadForMessage>, "pickHeld">>;

async function composed(
  root: TaskRow,
  claims: readonly WorkerClaim[],
  request: string,
  withFile: boolean,
  settled: readonly string[],
  shopping = false,
  card?: ResultCard,
  /** The detail went ahead as a page's card and pictures, not a file after (PR9). */
  withPage = false,
  /** The pages the kept claims stand on, from their evidence, for a sources line (RV-1). */
  sources: readonly string[] = [],
  /** The worker's pick and parts as code settled them, said first (RPK1 to RPK6). */
  lead: MessageLead = { lines: [], stood: [], named: false },
  /**
   * Beside a page or a file: what goes after these words in their hand-back and the shape that
   * holds it, so the words after a lead are asked for the room it leaves them (SXS1-11).
   */
  handBack?: Omit<
    Parameters<typeof wordsAfterLead>[0],
    "lead" | "most" | "least"
  >,
  /**
   * In the call that carries on after a lead: its lines, said just before these words, so their
   * pick is said and no other is asked for or kept (RPK5, SXS1-4, SXS1-12).
   */
  saidBefore?: MessageLead,
  /** The most words the composer may write, where the shape after a lead leaves only so many. */
  mostWords?: number,
  /**
   * No question and no card's offer ends the message, so the words may end on one specific offer of
   * the next step (SXS2-4), which the hand-back then says last, after code's own lines (SXS3-3).
   */
  mayOffer = false,
  /**
   * A document was held (RSA101, RSA121): a sentence the composer wrote saying one is here,
   * attached or sent that is not among the files that go is dropped, as the decision layer reads
   * it, whatever else goes.
   */
  filesSaid?: FilesSaid
): Promise<string> {
  // After a lead, code has said all there is of a pick: no model adds or keeps one (RPK5). The
  // words are told it was said only where the lead names one (`named`); after one that names none
  // they are told that, and name none either (the y2 fold-in).
  const pickSaid = saidBefore !== undefined;
  const rows = card?.rows ?? [];
  // Beside a card, the only numbers a person reads are the card's, never the worker's (CC6).
  const asSaid = (some: readonly WorkerClaim[]) =>
    rows.length > 0 ? numberedByCard(some, rows) : plainResult(some);
  // With the file beside it, what goes in the message as it stood is the first few.
  const fallback = asSaid(withFile ? claims.slice(0, 4) : claims);
  // Every finding as it stood, for an answer whose shorter form left out what they asked (MW4).
  const whole = asSaid(claims);
  // What a written figure may stand on: their words, the card's rows, the findings it was handed,
  // and the lines of a lead said before it that stood (CZ1). Never a doubt beside the pick, a part
  // said with its marker or a gap under the pick: each is said with its marker, and a figure only
  // one of them gives, said again in these words, would go with none (ANA1, SXS1-10).
  // Their own words, never the planner's labels around them (OWN186's low): the composer is still
  // handed `request`, which says which part of their ask this answer is.
  const theirWords = personWordsOf(root);
  // What a sentence may stand on by form, and what the reading reads it against: never their own
  // words (CF47-3), which state what they want, not what was found, so "a 3-year warranty" they
  // asked for is never said of a kettle kept with a 1-year one by form alone. A figure only they
  // state is read on the decision layer, their words handed on as its request.
  const formStood = [
    ...rows,
    ...(saidBefore?.stood ?? []),
    ...claims.map((claim) => claim.text),
  ];
  const stood = [theirWords ?? request, ...formStood];
  const ctl = {
    market: root.market,
    signal: AbortSignal.timeout(composeMs),
    correlationHash: root.subjectHash,
    trace: { traceId: root.traceId },
  };
  // That model read no evidence, so a number or a link it adds is one nobody checked, and beside a
  // card every pick it numbers has to be one of the card's (CC6). What they asked the answer to
  // carry, the sources and one pick, it carries either way (XB6).
  // Its words and pick line are held by form (OWN186): a sentence whose figures are the values
  // `stood` writes with other words around them is read on the decision layer, against `stood`
  // alone, and goes only on its clear yes; late or failed is no, and the findings go as they stood.
  // Each sentence is read once in this composing, whichever call asks first.
  const readSoFar = new Map<string, boolean>();
  const stoodRead: readonly EvidenceItem[] = formStood.map((text, at) => ({
    id: `stood-${String(at)}`,
    kind: "connector",
    source: "composed_stood",
    text,
  }));
  const readAsStated = async (texts: readonly (string | undefined)[]) => {
    const toRead = composedToRead(texts, stood, formStood).filter(
      (sentence) => !readSoFar.has(sentence)
    );
    if (toRead.length > 0) {
      const ids = stoodRead.map(({ id }) => id);
      const yes = await figuresReadAsClaimed(
        {
          taskId: root.id,
          market: root.market,
          channel: root.channel,
          subjectHash: root.subjectHash,
          traceId: root.traceId,
          request: theirWords ?? "",
        },
        toRead.map((text) => ({ text, evidence: ids })),
        stoodRead,
        "research",
        { lateIsNo: true }
      );
      const said = new Set([...yes].map(({ text }) => text));
      for (const sentence of toRead) {
        readSoFar.set(sentence, said.has(sentence));
      }
      // How often a sentence read here is a no, so a true rephrase lost is seen on /ops (CF47-4):
      // a count by outcome, never its words.
      const yesCount = toRead.filter((sentence) => said.has(sentence)).length;
      for (const [outcome, count] of [
        ["yes", yesCount],
        ["no", toRead.length - yesCount],
      ] as const) {
        if (count > 0) {
          traceMetric("answer.composed_read", count, {
            market: root.market,
            outcome,
          });
        }
      }
    }
    return new Set(
      [...readSoFar].flatMap(([sentence, yes]) => (yes ? [sentence] : []))
    );
  };
  // Their opening line is said ahead of the findings only where a pick is owed and it names one
  // (`answerAsAsked`), so it is read only then (the cold check's F3): never a call for nothing.
  const openingUsed = (opening: string | undefined) =>
    opening !== undefined &&
    !pickSaid &&
    owesAPick(request, fallback) &&
    !owesAPick(request, opening);
  const asAsked = async (written: string | undefined, pick?: string) =>
    answerAsAsked({
      written,
      stood,
      formStood,
      claims,
      fallback,
      request,
      // Words with a figure nothing stood states go whatever is read: only their opening is asked.
      read: await readAsStated([
        written !== undefined && statesOnlyWhatStood(written, stood)
          ? written
          : undefined,
        openingUsed(written?.split("\n")[0])
          ? written?.split("\n")[0]
          : undefined,
        pick,
      ]),
      // A bank offer or EMI figure goes only with the clause that its net cost is not verified (F69).
      // Beside a card, a pick it names is one of the card's kept rows (R3CY4).
      alsoHolds: (text) =>
        offerFiguresHedged(text) &&
        (rows.length === 0 ||
          (numbersOnlyFromCard(text, rows.length) &&
            picksOnlyFromCard(text, rows))),
      pick,
      sources,
      pickSaid,
    });
  // A pick they asked for and nothing here names: one line asked for on its own, and checked.
  const withPick = async (text: string) => {
    if (pickSaid || !owesAPick(request, text)) return text;
    // A group's job stays on OpenAI alone (BV1, MFV3).
    const inGroup = await heldAsGroup(root.conversationId);
    const pick = await callPrompts(ctl)
      .then((prompts) =>
        productionComposition.stackFor(root.market).llm.complete(
          {
            route: "reply",
            messages: pickMessages(prompts, { request, claims }),
            inGroup,
            maxOutputTokens: 120,
            // One line's room, sized when the route did not think: it still does not (SXS4-6).
            reasoning: "none",
          },
          { ...ctl, signal: AbortSignal.timeout(composeMs) }
        )
      )
      // A line cut at its cap is no pick, so none is said, as when the call fails (SXS4-7).
      .then((result) => finishedText(result)?.trim() ?? "")
      .catch((cause: unknown) => {
        logFailure("task result pick", cause);
        return "";
      });
    return pick === "" ? text : await asAsked(text, pick);
  };
  // The worker's settled pick leads, and no model picks apart from it (RPK5). What it found past
  // the lead is composed after it, carrying on from it, beside a page or a file too (SXS1-4): there
  // the lead went alone, and the acceptance run's research answer (06, 2026-11-26) was a pick with no
  // why and two table rows as fragments. A pick held unsaid, where nothing backs it and they asked
  // for none, holds the words as a lead does, with no line ahead of them (SXS2-P2-12).
  if (lead.lines.length > 0 || lead.pickHeld === true) {
    const led = lead.lines.join("\n");
    // A fact the lead says in its own words is not said again after it (CZ1).
    const unsaid = claims.filter(({ text }) => !led.includes(text));
    if (unsaid.length === 0) {
      return answerAsAsked({
        written: undefined,
        stood,
        claims,
        fallback: led,
        request,
        sources,
        pickSaid: true,
      });
    }
    // Beside a page or a file, the words after the lead are asked for the room the founders' shape
    // leaves them, their sources line, a doubt said after them and the notes counted, so a cut
    // never drops words a composer was paid to write. With too little room none are asked for, and
    // the findings follow the lead as they stood, for the shape and QY4 to hold or send whole, as
    // when a composer's words cannot go (the step's cold check, SXS1-11).
    const sourcesAfter = sourcesLineFor({ request, claims: unsaid, sources });
    const room =
      handBack === undefined
        ? undefined
        : wordsAfterLead({
            ...handBack,
            lead: lead.lines,
            after: [
              ...(sourcesAfter === undefined ? [] : [sourcesAfter]),
              ...handBack.after,
            ],
            most: withPage ? bubbleCap.bubbleWords : bubbleCap.composeWords,
            least: bubbleCap.leastComposeWords,
          });
    const rest = await composed(
      root,
      unsaid,
      request,
      withFile,
      settled,
      shopping,
      card,
      withPage,
      sources,
      undefined,
      undefined,
      lead,
      room,
      mayOffer,
      filesSaid
    );
    return led === "" ? rest : `${led}\n${rest}`;
  }
  // Nothing to compose. One claim is composed like several (decision SXS2-P2-5): handed back as it
  // stood, the acceptance run's invoice answer (39) opened with the worker's own shorthand, "Copy is
  // $750.00 ...", for a question of what to pay and by when.
  if (claims.length === 0) return withPick(await asAsked(undefined));
  // A short answer that leaves out a finding they asked to see (each item of a list they asked
  // for, a total they asked) is never what goes, whether a model wrote it or the first few findings
  // stand in for it: then every finding as it stood (MW4). Read on the decision layer against
  // their words; late or unread sends every finding. Beside a card the card holds every row. What
  // it reads as sent is all that goes ahead of the left-out findings: after a lead, the lead's
  // lines too, its pick and why, which went unread there (SXS1-11).
  const keepingAsked = async (answer: string) => {
    const left = claims.filter(({ text }) => !answer.includes(text));
    if (
      rows.length > 0 ||
      left.length === 0 ||
      !(await handBackRestAsked(
        root,
        [...(saidBefore?.lines ?? []), answer],
        left.map(({ text }) => text).join("\n")
      ))
    ) {
      return withPick(answer);
    }
    return withPick(
      answerAsAsked({
        written: undefined,
        stood,
        claims,
        fallback: whole,
        request,
        sources,
        pickSaid,
      })
    );
  };
  // Too few words left after a lead for a sentence: none are composed, and the findings follow it
  // as they stood, under the same checks (SXS1-11).
  if (mostWords === 0) return keepingAsked(await asAsked(undefined));
  let written: string | undefined;
  try {
    const result = await productionComposition
      .stackFor(root.market)
      .llm.complete(
        {
          route: "reply",
          inGroup: await heldAsGroup(root.conversationId),
          messages: composeMessages(await callPrompts(ctl), {
            request,
            claims,
            withFile: withFile && !withPage,
            withPage,
            settled,
            shopping,
            // Told a pick was said only where the lead names one, told none was where it names
            // none (the y2 fold-in), and told a held pick as that (SXS2-P2-12, ahead of both).
            pickSaid: saidBefore?.named === true,
            noPickSaid: saidBefore !== undefined && !saidBefore.named,
            pickHeld: saidBefore?.pickHeld === true,
            saidBefore: saidBefore?.lines,
            flight: card?.kind === "flight",
            card: rows,
            // Beside a page, the answer alone, one bubble's words (FRS2); after a lead beside a
            // page or a file, the words its shape leaves (SXS1-11).
            mostWords:
              mostWords ??
              (withPage ? bubbleCap.bubbleWords : bubbleCap.composeWords),
            mayOffer,
          }),
          // Room for the shape's words and no more (FRS1): 500 wrote the 118-word answer.
          maxOutputTokens: card?.kind === "flight" ? 160 : 250,
          // That room was sized when the route did not think, and the cap counts the thinking
          // (AB4), so the composer still does not, whatever the route's reply does (SXS4-6).
          reasoning: "none",
        },
        ctl
      );
    // Words cut at the cap, or ended any other way, are no answer: none are written, and the
    // findings go as they stood, under the same checks, as when the call fails (SXS4-7).
    const text = finishedText(result) ?? "";
    // A sentence saying part of what they asked "isn't available" goes: the composer read only the
    // kept claims, and on S04 said that of a spreadsheet that had gone (OJ-2). What is missing is
    // said by code: the gap, the part not covered, or that a figure our check held is left out (OG6).
    // After a lead that says their pick, the words go only where the decision layer reads clearly
    // that they recommend no option the lead does not pick, read at the same time: the findings as
    // they stood go in their place (RPK5). A word list stood in for that reading (SXS1-12).
    const [said, apart] = await Promise.all([
      withoutUnavailableSentences(root, request, text),
      saidBefore === undefined || text.trim() === ""
        ? false
        : picksApart(root, saidBefore.lines, text),
    ]);
    // Beside a shopping card, the why-lines are the card's kept rows, numbered as it numbers them,
    // and a line on a pick the card dropped goes (F70).
    // A sentence holding a slot the composer left with no value never goes (OWN45): it is dropped
    // whole, and with nothing left the findings go as they stood.
    // A sentence saying a file is here or sent that does not go never goes (RSA101, RSA121).
    const promised =
      said === undefined || filesSaid === undefined
        ? said
        : await withoutFileHere(root, request, said, filesSaid);
    const filled =
      promised === undefined ? undefined : withoutOpenSlots(promised);
    written =
      apart || filled === undefined || filled === ""
        ? undefined
        : shopping && rows.length > 0
          ? whyFromCard(filled, rows)
          : filled;
  } catch (cause) {
    logFailure("task result", cause);
  }
  return keepingAsked(await asAsked(written));
}

/** The most of each text the reading is handed: a lead and a composed answer are far shorter. */
const pickApartChars = 2000;

/**
 * Whether words composed after a lead may recommend an option the lead does not pick (RPK5, the
 * step's cold check SXS1-12): true unless the decision layer reads clearly that they do not, so a
 * late, failed or unread reading keeps them from going. A word list let "Granola Business is the
 * better fit" through under "My pick: Fireflies Pro." and held back "That recommendation rests on
 * auto-delete". The screen's reads and the question each have a deadline of their own, the lead
 * readings' (`leadScreenMs`, then `leadQuestionMs` from when the question is asked), so a slow
 * screen never spends the question's time (SXR3I-76, as SXR3I-68), and each is asked once more,
 * with a fresh deadline, where its first went unanswered (C7).
 */
async function picksApart(
  root: TaskRow,
  saidBefore: readonly string[],
  words: string
): Promise<boolean> {
  // A call's market, deadline and correlation, its deadline running from now.
  const ctlOf = (ms: number) => ({
    market: root.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: root.subjectHash,
    trace: { traceId: root.traceId },
  });
  try {
    const stack = productionComposition.stackFor(root.market);
    // Both through the screen before the decision layer reads them (SCV1), as a background read
    // that notes nothing on a session: the lead's lines are judged findings' words, and the
    // composer wrote from findings. A text the screen held, could not read or did not read in
    // time is not judged, and the words do not go. One that came back unread is read once more
    // with a fresh deadline first (C7); one the screen held is never read again.
    const screening = ctlOf(leadScreenMs);
    const read = async (text: string) => {
      const cut = text.slice(0, pickApartChars);
      const first = await backgroundReadOf(
        stack.contentScreen,
        cut,
        "tool_result",
        screening
      );
      return passedOf(
        first.status === "unscreened"
          ? await backgroundReadOf(
              stack.contentScreen,
              cut,
              "tool_result",
              ctlOf(leadScreenMs)
            )
          : first
      );
    };
    // With no line ahead of the words (a pick held unsaid, SXS2-P2-12) there is nothing of theirs
    // to screen: what went before is our own empty words, and it names no pick.
    const [before, message] = await Promise.all([
      saidBefore.length === 0 ? ours`` : read(saidBefore.join("\n")),
      read(words),
    ]);
    if (before === undefined || message === undefined) return true;
    // Worded by the prompt registry as this job reads it now: a registry this process could not
    // read is a failure, and the words do not go.
    const prompts = await turnPrompts({ market: root.market });
    const questions = pickApartQuestions(prompts);
    const ask = () =>
      stack.llm.decide(
        {
          route: "judge",
          family: "judge",
          channel: channelIdSchema.safeParse(root.channel).data,
          input: pickApartInput({ saidBefore: before, message }),
          questions,
          oneJudgment: questions,
          promptCacheKey: pickApartCacheKey(prompts),
        },
        // Its deadline starts here, once both reads are in.
        {
          ...ctlOf(leadQuestionMs),
          trace: { traceId: root.traceId, artifactSet: prompts.set },
        }
      );
    // Late or failed, it is asked once more with a fresh deadline before the words are cut (C7).
    const result = await ask().catch((cause: unknown) => {
      logFailure("hand-back picks apart", cause);
      return ask();
    });
    return readPickApart(result.answers, pickApartLine(prompts)) !== "backs";
  } catch (cause) {
    logFailure("hand-back picks apart", cause);
    return true;
  }
}

/** How long the reading of the composed sentences may take; past it they stand as written. */
const unavailableReadMs = 1500;

/**
 * The composed answer without its "X isn't available" sentences (OJ-2), read one typed question a
 * sentence; undefined when none would be left. A late or failed reading leaves it as written: it
 * only ever takes a sentence out, and what stays was checked as before.
 */
async function withoutUnavailableSentences(
  root: TaskRow,
  request: string,
  text: string
): Promise<string | undefined> {
  const sentences = sentencesOf(text);
  if (sentences.length === 0) return text;
  try {
    // A registry this process cannot read is a reading that failed: it stands as written.
    const prompts = await turnPrompts({ market: root.market });
    const questions = unavailableQuestions(prompts, sentences);
    const result = await productionComposition.stackFor(root.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: channelIdSchema.safeParse(root.channel).data,
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify({
                    person_asked: request.slice(0, 2000),
                    sentences: sentences
                      .slice(0, questions.length)
                      .map((sentence, at) => `${String(at + 1)}. ${sentence}`)
                      .join("\n"),
                  })
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: unavailableCacheKey(prompts),
      },
      {
        market: root.market,
        signal: AbortSignal.timeout(unavailableReadMs),
        correlationHash: root.subjectHash,
        trace: { traceId: root.traceId, artifactSet: prompts.set },
      }
    );
    const kept = withoutUnavailable(sentences, result.answers);
    if (kept === undefined) return undefined;
    // Untouched, it goes exactly as it was written; otherwise only those sentences go, and every
    // line and paragraph stays as written (OX7).
    const keptSet = new Set(kept);
    return kept.length === sentences.length
      ? text
      : withoutSentences(
          text,
          new Set(sentences.filter((sentence) => !keptSet.has(sentence)))
        );
  } catch (cause) {
    logFailure("unavailable sentences", cause);
    return text;
  }
}

/**
 * The sentences, of those given, that do not say a document or file of ours is here, attached,
 * sent or follows (RSA101, RSA102), as the decision layer reads each, asked only where none goes
 * with the words: the live job of 5 December opened "Here's a short PDF with the transfer cost
 * information and exchange rates." while its PDF was held. Read `fileHereMostAsked` at a time, so
 * none is dropped for being past those asked. Code's words only add to what goes
 * (`withoutFilePromises`), and a reading that fails, or comes from an arm `armsCounted` does not
 * list (ARM2), keeps nothing of what it was to read (closed): those sentences are named `unread`,
 * for the caller to drop.
 */
async function fileHereKept(
  root: TaskRow,
  request: string,
  sentences: readonly string[],
  files: FilesSaid
): Promise<{
  readonly kept: ReadonlySet<string>;
  readonly unread: ReadonlySet<string>;
}> {
  const chunks: (readonly string[])[] = [];
  for (let at = 0; at < sentences.length; at += fileHereMostAsked) {
    chunks.push(sentences.slice(at, at + fileHereMostAsked));
  }
  const prompts = await turnPrompts({ market: root.market }).catch(
    (cause: unknown) => {
      logFailure("file promised sentences", cause);
      return undefined;
    }
  );
  // A registry this process cannot read words no question and no bar: nothing is kept (closed).
  if (prompts === undefined)
    return { kept: new Set(), unread: new Set(sentences) };
  const read = await Promise.all(
    chunks.map(async (chunk) => {
      let reading:
        | { readonly answers: readonly DecideAnswer[]; readonly bar: number }
        | undefined;
      try {
        const questions = fileHereQuestions(prompts, chunk);
        const result = await productionComposition
          .stackFor(root.market)
          .llm.decide(
            {
              route: "triage",
              family: "message",
              channel: channelIdSchema.safeParse(root.channel).data,
              input: [
                {
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text: asUntrustedData(
                        JSON.stringify({
                          person_asked: request.slice(0, 2000),
                          files_sent: files.sent,
                          files_held: files.held,
                          sentences: chunk
                            .map(
                              (sentence, at) => `${String(at + 1)}. ${sentence}`
                            )
                            .join("\n"),
                        })
                      ),
                    },
                  ],
                },
              ],
              questions,
              oneJudgment: questions,
              promptCacheKey: fileHereCacheKey(prompts),
            },
            {
              market: root.market,
              signal: AbortSignal.timeout(unavailableReadMs),
              correlationHash: root.subjectHash,
              trace: { traceId: root.traceId, artifactSet: prompts.set },
            }
          );
        // Only an arm measured on it counts (ARM2): the failover's answer, or one that names no
        // arm, is no reading, as a failed call is.
        const counted = countedReading(
          armsCounted,
          prompts,
          fileHereArtifact,
          result.answeredBy
        );
        reading =
          counted === undefined
            ? undefined
            : { answers: result.answers, bar: counted.line("yesFrom") };
      } catch (cause) {
        logFailure("file promised sentences", cause);
      }
      const left =
        withoutFilePromises(chunk, reading, files.sent.length === 0) ?? [];
      traceMetric("answer.file_promise", 1, {
        market: root.market,
        outcome:
          left.length === 0
            ? "none_left"
            : left.length === chunk.length
              ? "kept"
              : "dropped",
      });
      return { left, unread: reading === undefined ? chunk : [] };
    })
  );
  return {
    kept: new Set(read.flatMap(({ left }) => left)),
    unread: new Set(read.flatMap(({ unread }) => unread)),
  };
}

/**
 * The words without each sentence saying a document or file of ours is here, attached, sent or
 * follows (RSA101), where none goes with them (`fileHereKept`): undefined where nothing is left,
 * and the caller says what stood as it stood.
 */
async function withoutFileHere(
  root: TaskRow,
  request: string,
  text: string,
  files: FilesSaid
): Promise<string | undefined> {
  const sentences = sentencesOf(text);
  if (sentences.length === 0) return text;
  const { kept } = await fileHereKept(root, request, sentences, files);
  if (kept.size === 0) return undefined;
  return sentences.every((sentence) => kept.has(sentence))
    ? text
    : withoutSentences(
        text,
        new Set(sentences.filter((sentence) => !kept.has(sentence)))
      );
}

/**
 * The findings code lists, kept and hedged, without each sentence saying a file is here or sent
 * where none goes (RSA102, the cold check of da31, M1): a worker's own "The attached PDF lists Acme
 * Pro's seat price." was said in the chat while the document was held, since only the composer's
 * words and the opener were read. Read as those are (`fileHereKept`); a finding left with nothing
 * is not said. Where the reading fails, a finding that cites the document the job made (its
 * `make_document` read-back, or a record that cannot be read) says nothing more (closed), and one
 * that rests on what the job read alone keeps each sentence code's words do not read as a promise:
 * dropping every finding would say nothing stood, which is untrue.
 */
async function findingsWithoutFileHere(
  root: TaskRow,
  workers: readonly TaskRow[],
  files: FilesSaid,
  evidenceOf?: ReadonlyMap<string, readonly EvidenceItem[]>
): Promise<readonly TaskRow[]> {
  const claims = workers.flatMap((worker) =>
    worker.judged === null
      ? []
      : [...worker.judged.kept, ...worker.judged.hedged]
  );
  const sentences = [
    ...new Set(claims.flatMap((claim) => sentencesOf(claim.text))),
  ];
  if (sentences.length === 0) return workers;
  const { kept, unread } = await fileHereKept(
    root,
    root.request,
    sentences,
    files
  );
  return Promise.all(
    workers.map(async (worker) => {
      if (worker.judged === null) return worker;
      const evidence =
        unread.size === 0
          ? []
          : (evidenceOf?.get(worker.id) ??
            (await evidenceOfTask(db, worker.id).catch(() => undefined)));
      const readBacks = new Set(
        (evidence ?? [])
          .filter(
            (item) =>
              item.kind === "file_readback" &&
              item.source === madeDocumentSource
          )
          .map(({ id }) => id)
      );
      const onTheDocument = (claim: WorkerClaim) =>
        evidence === undefined ||
        claim.evidence.some((id) => readBacks.has(id));
      const cleared = (some: readonly WorkerClaim[]) =>
        some.flatMap((claim) => {
          const goes = (sentence: string) =>
            kept.has(sentence) ||
            (unread.has(sentence) &&
              !onTheDocument(claim) &&
              (files.sent.length > 0 || !filePromisedByCode(sentence)));
          const own = sentencesOf(claim.text);
          if (own.every(goes)) return [claim];
          const left = withoutSentences(
            claim.text,
            new Set(own.filter((sentence) => !goes(sentence)))
          );
          return /[\p{L}\p{N}]/u.test(left) ? [{ ...claim, text: left }] : [];
        });
      return {
        ...worker,
        judged: {
          ...worker.judged,
          kept: cleared(worker.judged.kept),
          hedged: cleared(worker.judged.hedged),
        },
      };
    })
  );
}

/**
 * Which files go with or after the words and which were held, by their names (RSA121): ours where
 * it goes, each made document that goes, each one held, and our own answer's file where it was held
 * (RSA123), under the title it is made with, since a held one was never kept under a name. A name
 * that cannot be read is left out, and the reading weighs a promise by the kinds of file that go.
 */
async function filesSaidOf(
  root: TaskRow,
  files: {
    readonly sent: KeptFile | undefined;
    readonly going: readonly MadeDocumentCheck[];
    readonly held: readonly MadeDocumentCheck[];
    /** Our own answer's file was held (`HeldResultFile`). */
    readonly answerHeld: boolean;
  }
): Promise<FilesSaid> {
  const tasks = [
    ...new Set([
      root.id,
      ...[...files.going, ...files.held].map(({ worker }) => worker),
    ]),
  ];
  const rows = (
    await Promise.all(
      tasks.map((id) =>
        madeNamesOfTask(db, id).catch((cause: unknown) => {
          logFailure("made file names", cause);
          return [];
        })
      )
    )
  ).flat();
  const nameOf = new Map(rows.map(({ id, name }) => [id, name]));
  const namesOf = (checks: readonly MadeDocumentCheck[]) => [
    ...new Set(
      checks.flatMap(({ files: ids }) =>
        ids.flatMap((id) => {
          const name = nameOf.get(id);
          return name === undefined ? [] : [name];
        })
      )
    ),
  ];
  return {
    sent: [
      ...(files.sent === undefined ? [] : [files.sent.row.name]),
      ...namesOf(files.going),
    ],
    held: [...(files.answerHeld ? [root.label] : []), ...namesOf(files.held)],
  };
}

/** How many findings a worker's judged result lists, kept and hedged. */
function findingsOf(worker: TaskRow | undefined) {
  return (
    (worker?.judged?.kept.length ?? 0) + (worker?.judged?.hedged.length ?? 0)
  );
}

/**
 * Each worker whose findings were all promises of a file that does not go, and so came to none
 * once those were dropped (`findingsWithoutFileHere`), with what stood of the document it made in
 * their place (RSA106), exactly as one with no words of its own has at the delivery
 * (`withDocumentsSaid`, RSA44): the stand-in was decided there, before the promises went, so the
 * chat said nothing could be backed up beside two statements of its own document that stood (the
 * cold check of da32, F2). What stands in is read for promises too, as every finding is here. A
 * worker with a finding left, or none before, is as it was.
 */
async function standInForPromises(
  root: TaskRow,
  before: readonly TaskRow[],
  after: readonly TaskRow[],
  checks: readonly MadeDocumentCheck[],
  files: FilesSaid,
  evidenceOf?: ReadonlyMap<string, readonly EvidenceItem[]>
): Promise<readonly TaskRow[]> {
  const emptied = new Set(
    after
      .filter(
        (worker, at) => findingsOf(worker) === 0 && findingsOf(before[at]) > 0
      )
      .map(({ id }) => id)
  );
  if (emptied.size === 0 || checks.length === 0) return after;
  const stoodIn = withDocumentsSaid(
    after.filter(({ id }) => emptied.has(id)),
    checks
  ).filter((worker) => findingsOf(worker) > 0);
  if (stoodIn.length === 0) return after;
  const read = new Map(
    (await findingsWithoutFileHere(root, stoodIn, files, evidenceOf)).map(
      (worker) => [worker.id, worker]
    )
  );
  return after.map((worker) => read.get(worker.id) ?? worker);
}

/**
 * Where each booking got to, as code read it off the browser's pages (decision VC2): what a
 * worker's judged result kept, or for one that ended short of a result, its evidence, which is
 * still here until they have been told.
 */
async function stagesOf(workers: readonly TaskRow[]) {
  const stages = await Promise.all(
    workers.map(async (worker) => {
      if (worker.judged) return worker.judged.stage;
      try {
        return lastStage(await evidenceOfTask(db, worker.id));
      } catch (cause) {
        logFailure("task stage", cause);
        return undefined;
      }
    })
  );
  return stages.filter((stage) => stage !== undefined);
}

/**
 * What the details or review page a worker stopped at shows of the booking (decision RSA110), from
 * the worker's own record of that page as the content screen passed it (`bookingShownOfEvidence`,
 * RSA127), for the worker whose stage is `stage`: undefined where none shows it or the record
 * cannot be read.
 */
async function bookingShownOfWorkers(
  workers: readonly TaskRow[],
  stage: StageOutcome
): Promise<BookingShown | undefined> {
  const found = await Promise.all(
    workers.map(async (worker) => {
      try {
        return bookingShownOfEvidence(await evidenceOfTask(db, worker.id), [
          notScreenedNote,
        ]);
      } catch (cause) {
        logFailure("booking shown", cause);
        return undefined;
      }
    })
  );
  return found.find(
    (read) =>
      read !== undefined &&
      read.stage.stage === stage.stage &&
      read.stage.merchant === stage.merchant &&
      read.stage.total === stage.total
  )?.shown;
}

/**
 * What each store's own policy pages said against the page they would buy from (FP1): what a
 * worker's judged result kept, or for one that ended short of a result, its evidence.
 */
async function finePrintsOfWorkers(
  workers: readonly TaskRow[]
): Promise<readonly FinePrintResult[]> {
  const found = await Promise.all(
    workers.map(async (worker) => {
      if (worker.judged) return worker.judged.finePrint ?? [];
      try {
        return finePrintsOf(await evidenceOfTask(db, worker.id));
      } catch (cause) {
        logFailure("task fine print", cause);
        return [];
      }
    })
  );
  return found.flat();
}

const picksJob = (worker: TaskRow) =>
  worker.kind === "shopping" ||
  worker.kind === "research" ||
  worker.kind === "flight";

/**
 * Stores a shopping or research job could not read, to be said with their links (SH4): judged
 * across the whole job, so a site one worker read is never said as unread because another was
 * held back from it (the SXSY3-14 cold check, M3).
 */
async function refusedStoresOfWorkers(
  workers: readonly TaskRow[]
): Promise<readonly RefusedStore[]> {
  const found = await Promise.all(
    workers.filter(picksJob).map(async (worker) => {
      try {
        return await evidenceOfTask(db, worker.id);
      } catch (cause) {
        logFailure("task refused stores", cause);
        return [];
      }
    })
  );
  return refusedStoresOf(found.flat());
}

/**
 * The stores the shopping jobs could not use and why, from each store job's own record as it ended
 * (SH-13): sold out, not delivering to their PIN, or a job sent there that failed before it read
 * the store. Stores on the card and stores said as refusing the reader (SH4) are left out.
 */
async function missedStoresOfWorkers(
  copy: TaskCopy,
  workers: readonly TaskRow[],
  leaveOut: ReadonlySet<string>
) {
  const jobs = await Promise.all(
    workers
      .filter((worker) => picksJob(worker) || browserJob(worker))
      .map(async (worker) => ({
        evidence: await evidenceOfTask(db, worker.id).catch(
          (): readonly EvidenceItem[] => []
        ),
        failed: worker.status === "failed" && worker.judged === null,
        site: siteNamedIn(worker.assignment),
      }))
  );
  const missed = missedStoresOf(jobs, leaveOut);
  return {
    line: missedStoresLine(missed, copy),
    sites: missed.map(({ site }) => site),
  };
}

/**
 * The stores they named (SXSY3-4), from their own words and the jobs' records, and the sites the
 * jobs read a page of: a store they named whose page was read is the worker's to say, on the card
 * or in a claim (`note/store.named`), and one never got to is said here. Only a shop is one
 * (SXSY3-9): the records only say which of a shop's sites it is, the one a job went to before one
 * a search listed, so no site a search listed is ever said for a word of theirs.
 */
async function namedStoresOfWorkers(
  root: TaskRow,
  workers: readonly TaskRow[]
) {
  const records = (
    await Promise.all(
      workers.map(async (worker) =>
        evidenceOfTask(db, worker.id).catch((): readonly EvidenceItem[] => [])
      )
    )
  ).flat();
  const { plane } = await productionComposition.source.effective();
  const named = namedStoresOf({
    request: root.request,
    country: plane.markets[root.market]?.countries[0],
    went: records.flatMap((item) => (item.url === undefined ? [] : [item.url])),
    listed: records.flatMap((item) => item.listed ?? []),
  });
  const read = new Set(
    records.flatMap((item) => {
      if (item.kind !== "page" || item.url === undefined) return [];
      if (!URL.canParse(item.url)) return [];
      return [readSiteOf(new URL(item.url).hostname)];
    })
  );
  return { named, read };
}

/** The one store an assignment names by its address, "on firstcry.com", if it names one. */
function siteNamedIn(assignment: string) {
  const named = [
    ...assignment.matchAll(
      /(?<![\w.@/-])((?:[a-z0-9-]+\.)+(?:com|in|co\.in|net|org|shop|store|co|com\.au|co\.uk|au|uk|sg))(?![\w-])/giu
    ),
  ].map(([, site]) => (site ?? "").toLowerCase());
  return new Set(named).size === 1 ? named[0] : undefined;
}

/**
 * The cards of options a job's result may go with: its unsent cards, oldest first, the last of
 * which `shownPicture` and `sendResultFiles` take (`stillToGo` holds back only photos, refusal
 * pictures and a code job's replaced files, never a card of options), each file naming the record
 * it was drawn from (OFC1). `plan` where a plan's parts kept cards of their own, whose lines are each
 * part's (SXS2-P3b-8), and no `cards` then.
 */
async function goingCardsOf(root: TaskRow) {
  const cards = (await unsentFilesOfTasks(db, [root.id])).filter(
    (file) => file.kind === "image" && file.name.startsWith("options.")
  );
  const plan = cards.some((file) => cardPartOfName(file.name) !== "");
  return { plan, cards: plan ? [] : cards };
}

/**
 * The options a job's result numbers its card, its rows, its offer and its kept set by (OFC1), and
 * whether a card of them goes ahead of the words (SC4). A card that goes was drawn from the record
 * its file names, so its options are that record's, never a later set's: the live cot run's worker
 * kept its card of set A, its browser then reported set B with no file, and "number 1" took B's
 * first under A's picture. A card whose record cannot be found or read is held, never sent, and the
 * card before it is weighed the same way, newest first, since holding the last makes the one before
 * it the last (OFC6): the first that is shown to be its set goes with that set's offer, and where
 * none is, every one is held and the words and the offer stand on the job's last card-sized set
 * alone, as where no card was drawn (OFC2): they lose the picture, never the truth of what a number
 * takes. Where no card goes, or a plan's parts each kept one, the last set with a card's worth of
 * options (XB7). Where the cards cannot be read, no options at all, so no number takes anything
 * beside a card nobody could check (OFC8).
 */
async function cardOptionsOfResult(
  root: TaskRow,
  records: readonly (readonly EvidenceItem[])[]
): Promise<{
  readonly options: KeptOptions | undefined;
  readonly cardGoes: boolean;
}> {
  const lastSet = () =>
    cardOptionsOf(records.map((evidence) => foundInRecord(evidence).options));
  const going = await goingCardsOf(root).catch((cause: unknown) => {
    logFailure("task card", cause);
    return undefined;
  });
  if (going === undefined) return { options: undefined, cardGoes: false };
  if (going.cards.length === 0) {
    return { options: lastSet(), cardGoes: going.plan };
  }
  const last = lastSet();
  const evidence = records.flat();
  // Newest first, the first card shown to be its set: its record named and held, or, naming none,
  // no set on the record at all (so no offer a number could take), or its own rows opening the last
  // set's links one for one, in order (a card kept before its file named its record, OFC2).
  const at = going.cards.findLastIndex(
    (card) =>
      optionsOfRecord(evidence, card.page?.drawnFrom) !== undefined ||
      last === undefined ||
      rowsAreOf(card, last)
  );
  // Every newer card is held, and every card where none is shown (OFC6).
  await holdCards(going.cards.slice(at + 1));
  const card = going.cards[at];
  if (card === undefined) return { options: last, cardGoes: false };
  return {
    options: optionsOfRecord(evidence, card.page?.drawnFrom) ?? last,
    cardGoes: true,
  };
}

/**
 * Cards no record backs, held: marked as gone so no send carries them, though they never went
 * (OFC2, OFC6).
 */
async function holdCards(cards: readonly MadeFileRow[]) {
  if (cards.length === 0) return;
  logFailure("task card", new Error("card names no record it was drawn from"));
  const now = new Date();
  await Promise.all(cards.map(async ({ id }) => markMadeFileSent(db, id, now)));
}

/** Whether a kept card's rows open these options' links, one for one, in their order (OFC2). */
function rowsAreOf(card: MadeFileRow, options: KeptOptions) {
  const rows = (card.page?.sources ?? []).map(({ url }) => url);
  return (
    rows.length === options.offers.length &&
    options.offers.every((offer, at) => offer.link === rows[at])
  );
}

/**
 * The sites that refused the browser on this job, each once, said in fixed words with the link
 * (decision MS10). Read from evidence, which is still here until they have been told.
 */
async function refusedOfWorkers(workers: readonly TaskRow[]) {
  const found = await Promise.all(
    workers.map(async (worker) => {
      try {
        return refusedSites(await evidenceOfTask(db, worker.id));
      } catch (cause) {
        logFailure("task refusals", cause);
        return [];
      }
    })
  );
  const bySite = new Map(found.flat().map((one) => [one.site, one.url]));
  return [...bySite].map(([site, url]) => ({ site: siteOf(site), url }));
}

/**
 * What code kept of how each browser job ended short (CO-4): the sites a budget kept it from
 * (`browser_paced`), the press the content screen held that nobody's yes made after, and where a
 * cart on a site can be checked. Read off each worker's evidence, never a model's words.
 */
async function browserEndsOf(workers: readonly TaskRow[]) {
  const records = await Promise.all(
    workers.filter(browserJob).map(async (worker) => {
      try {
        return await evidenceOfTask(db, worker.id);
      } catch (cause) {
        logFailure("task browser ends", cause);
        return [];
      }
    })
  );
  const paced = new Map(
    records.flatMap((evidence) =>
      pacedSites(evidence).map((one) => [one.site, one] as const)
    )
  );
  const held: HeldPress | undefined = records
    .map((evidence) => heldPress(evidence))
    .find((one) => one !== undefined);
  // The sites the job could not go on to from its page, kept by code (BW30).
  const elsewhere = new Map(
    records.flatMap((evidence) =>
      elsewhereSites(evidence).map((one) => [one.site, one] as const)
    )
  );
  return {
    paced: [...paced.values()],
    elsewhere: [...elsewhere.values()],
    held,
    cartLink: (merchant: string) => cartLinkOf(records.flat(), merchant),
  };
}

/** The pages the kept claims stand on, from their workers' evidence (RV-1); none on a failed read. */
async function sourcesOfWorkers(
  workers: readonly TaskRow[],
  claims: readonly WorkerClaim[]
) {
  try {
    const evidence = (
      await Promise.all(
        workers.map(async (worker) => evidenceOfTask(db, worker.id))
      )
    ).flat();
    return sourcesOfClaims(claims, evidence);
  } catch (cause) {
    logFailure("task sources", cause);
    return [];
  }
}

/**
 * The sites an answer names, each as one registrant: `named` (its card's picks, a stage it says),
 * and the site of every page a fact it says stands on (`sourcesOfClaims`). Fine print is said for
 * these alone (SXSF-10). A record that cannot be read names none of its pages.
 */
async function sitesAnswerNames(
  workers: readonly TaskRow[],
  claims: readonly WorkerClaim[],
  named: readonly string[]
) {
  const pages =
    claims.length === 0 ? [] : await sourcesOfWorkers(workers, claims);
  return new Set([
    ...named,
    ...pages.flatMap((page) =>
      URL.canParse(page) ? [readSiteOf(new URL(page).hostname)] : []
    ),
  ]);
}

/** Where a yes to take a pick to the step before payment fell short of the cart, if it did. */
async function shortOfCartOf(
  root: TaskRow,
  workers: readonly TaskRow[],
  rootEvidence: readonly EvidenceItem[],
  pass: ReturnType<typeof offerPassIn>
) {
  if (pass === undefined) return undefined;
  const theirs = await Promise.all(
    workers
      .filter((worker) => worker.id !== root.id)
      .map((worker) =>
        evidenceOfTask(db, worker.id).catch((): readonly EvidenceItem[] => [])
      )
  );
  return shortOfTheCart([...rootEvidence, ...theirs.flat()], pass);
}

/**
 * The plain line for where a booking got to, always said: the message composed from the claims is
 * told not to repeat or contradict it (decision VC2). A press is said too, confirmed (TF17) or not
 * (VC1).
 */
function stageLine(
  copy: TaskCopy,
  stage: StageOutcome,
  fixed: (template: string, values: Readonly<Record<string, string>>) => string,
  /** The card's price for a pick they took up, said beside a total that is not it (XB8). */
  cardPrice?: string,
  /** The cap they named, said beside a total over it (PO2). */
  cap?: ReadAmount,
  /** Where they can check a cart on a site, from what the browser read (CO-4). */
  cartLink?: (merchant: string) => string
) {
  // A cart add that could not be confirmed says where to check the cart, with its link (CO-4).
  if (
    stage.stage === "unconfirmed" &&
    stage.pressed !== undefined &&
    cartLink !== undefined &&
    onlyAddsToCart(stage.pressed)
  ) {
    return fixed(copy.pressUnconfirmedCart, {
      button: stage.pressed,
      merchant: stage.merchant,
      url: cartLink(stage.merchant),
    });
  }
  // A press the site confirmed went through, said in fixed words, so nothing reads as undone and
  // nothing offers it again (TF17): a died job said only that it was lost.
  if (stage.stage === "confirmed") {
    return fixed(copy.pressConfirmed, {
      button: stage.pressed ?? "the button",
      merchant: stage.merchant,
    });
  }
  const words = stageWords(copy, stage, cardPrice, cap);
  return words
    ? fixed(words.template, Object.fromEntries(words.values))
    : undefined;
}

/** A stop on a limit, after which what was found so far still goes (decision SC12). */
const limitStops: ReadonlySet<TaskStopReason> = new Set([
  "budget",
  "steps",
  "deadline",
]);

// A stop on a limit still answers from what it read (OJ-3) ---------------------------------------

/** Kinds whose worker reads pages, and so has something to answer from when it stops short. */
const readsPages: ReadonlySet<string> = new Set([
  "research",
  "browser",
  "flight",
]);
/** How much of one page the hand-back reads, and of all of them, so it costs about one step. */
const handBackPageChars = 4000;
const handBackAllChars = 24_000;
const handBackMs = 30_000;

/** Workers whose one hand-back was made in this process, the newest 500. */
const handedBack = new Set<string>();
const handedBackKept = 500;

/** The hand-back's parameters: a worker's own report, as `finish_task` takes it. */
const handBackParameters = z
  .record(z.string(), z.json())
  .parse(z.toJSONSchema(workerReportSchema));

/**
 * What the hand-back call may answer with, its description the registry's for the call's own view
 * (`tool/finish-task.hand-back`, the registry release's fix, decision PRG214), so no tool described
 * in code reaches the model on `complete()`. Its parameters are `finish_task`'s own schema, whose
 * words are the worker tool's and wait with it (PRG184).
 */
function handBackTool(prompts: RegistryView): LlmTool {
  return {
    name: "finish_task",
    description: prompts.text("tool/finish-task.hand-back"),
    parameters: handBackParameters,
  };
}

/**
 * One hand-back over what a stopped worker read (OJ-3): a research or browse worker that stopped on
 * a limit with pages read and nothing handed back (the replay's S06 and S19 spent past their budget
 * and said "nothing I can stand behind"). One call on the coordinator route, over that worker's own
 * evidence alone, with a worker's report schema; its claims go to the judge like any report, and
 * what the judge keeps is kept on the worker's row, so it leads the answer with its sources. Nothing
 * kept, a failed call or a refused one leaves the ending as before. Never throws.
 */
async function handBackAtLimit(root: TaskRow, worker: TaskRow) {
  // Once a worker, in this process, whatever comes of it: a send held for later, a judge that kept
  // nothing or a failed call is not paid for again on the next try to deliver (OX11).
  if (handedBack.has(worker.id)) return false;
  handedBack.add(worker.id);
  const oldest = handedBack.values().next().value;
  if (handedBack.size > handedBackKept && oldest !== undefined) {
    handedBack.delete(oldest);
  }
  try {
    const evidence = await evidenceOfTask(db, worker.id);
    const pages = evidence.filter((item) => item.kind === "page");
    if (pages.length === 0) return false;
    // The job already spent past its own budget: the one call goes only where their limit has room
    // for a step of the market's size beside it, and is never a reason to pass it (OX11).
    const { plane } = await productionComposition.source.effective();
    const market = ownEntry(plane.markets, root.market);
    if (
      !market ||
      !(await roomForCall(db, {
        subjectHash: root.subjectHash,
        market: root.market,
        askedMicros: market.tasks.stepMarginMicros,
        // The person's own day, as the meter holds them to it (CBT4, PRG212).
        ceiling: productionComposition.spendFor(root.market, root.subjectHash),
        limits: market.tasks,
        now: Date.now(),
      }))
    ) {
      return false;
    }
    let room = handBackAllChars;
    const shown = pages.flatMap((item) => {
      if (room <= 0) return [];
      const text = item.text.slice(0, Math.min(handBackPageChars, room));
      room -= text.length;
      return [{ evidence_id: item.id, url: item.url, text }];
    });
    const prompts = await callPrompts({ market: root.market });
    const result = await productionComposition
      .stackFor(root.market)
      .llm.complete(
        {
          route: "coordinator",
          inGroup: await heldAsGroup(root.conversationId),
          maxOutputTokens: 900,
          tools: [handBackTool(prompts)],
          messages: [
            {
              role: "system",
              content: [
                {
                  type: "text",
                  text: prompts.text("system/fan-in-handback"),
                },
              ],
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: asUntrustedData(
                    JSON.stringify({ request: root.request, pages: shown })
                  ),
                },
              ],
            },
          ],
        },
        {
          market: root.market,
          signal: AbortSignal.timeout(handBackMs),
          correlationHash: root.subjectHash,
          trace: { traceId: root.traceId },
        }
      );
    const call = result.toolCalls.find(({ name }) => name === "finish_task");
    const report = workerReportSchema.safeParse(call?.input);
    if (!report.success || report.data.claims.length === 0) return false;
    // A tag the model put in front of its own claim never reaches the person here either, as a
    // finished research worker's never does (DDD4, CNX9): read on the decision layer through the
    // screen, a tag that says the claim is its own judgement is said as ours; a reading that fails
    // keeps every claim as written.
    const tagged =
      worker.kind === "research"
        ? await tagReading(worker, report.data.claims)
        : new Map<number, ClaimTag>();
    const claims =
      tagged.size === 0
        ? report.data.claims
        : withTagsOff(
            report.data.claims,
            tagged,
            plane.copy.tasks.claimOwnRead
          );
    let steeredSure: ReadonlySet<string> = new Set();
    let steeredKnown: ReadonlyMap<string, number> = new Map();
    const judged = await judgeResult({
      market: root.market,
      channel: root.channel,
      subject: root.subjectHash,
      traceId: root.traceId,
      taskId: worker.id,
      request: root.request,
      claims,
      evidence,
      mayRetry: false,
      onJudged: (_, steering) => {
        steeredSure = steering.sure;
        steeredKnown = steering.known;
      },
    });
    // What it had so far goes by the same rule as a finished job's (ANA1): what stood plainly, what
    // nothing read could confirm with its marker, and what was found wrong never.
    // Until the figure rule and the lead's settle run here as they do when a worker ends (known
    // issue, sc-fix), nothing this model wrote at a limit is said plainly: what the judge kept is
    // said with its marker, as what nothing read could confirm is, a claim stating a figure our
    // code refused is taken out, and a gap is held to what was read as a finished job's is.
    const delivered = judged.action === "deliver";
    const hedged = personFacingClaims(
      delivered
        ? [...judged.kept, ...judged.hedged]
        : judged.action === "honest"
          ? (judged.unconfirmed ?? [])
          : []
    ).filter((claim) => !statesARefusedFigure(claim, evidence));
    if (hedged.length === 0) return false;
    const gaps = gapsStated(
      personFacingGaps(report.data.could_not_check),
      personWordsOf(root) ?? "",
      evidence
    );
    // The exit check (RSA81): a gap the job's steering explains is left out, as a finished
    // worker's is; one held because a read has no verdict is said as not checked (RSA91).
    let unverified = false;
    const explained = await exitResult({
      market: root.market,
      subject: root.subjectHash,
      traceId: root.traceId,
      request: root.request,
      evidence,
      sure: steeredSure,
      known: steeredKnown,
      taskId: worker.id,
      pieces: piecesBeyondClaims(
        gapsOfTheirAsk(gaps),
        hedged.map(({ text }) => text),
        personWordsOf(root) ?? ""
      ),
      onUnverified: () => {
        unverified = true;
      },
      where: "worker",
    });
    return await keepJudgedOfStopped(db, {
      taskId: worker.id,
      verdict: judged.verdict,
      judged: {
        kept: [],
        hedged,
        marked: delivered && (judged.marked || unverified),
        incomplete: delivered && judged.incomplete,
        couldNotCheck: gaps.filter((gap) => !explained.has(gap)),
        honest: false,
      },
    });
  } catch (cause) {
    logFailure("hand-back at limit", cause);
    return false;
  }
}

/** Each stopped reader's one hand-back, and the workers as they now stand. */
async function withHandBacksAtLimit(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<readonly TaskRow[]> {
  const stopped = workers.filter(
    (worker) =>
      readsPages.has(worker.kind) &&
      worker.status === "failed" &&
      worker.stopReason !== null &&
      limitStops.has(worker.stopReason) &&
      worker.judged === null &&
      worker.sourcesRead > 0
  );
  if (stopped.length === 0) return workers;
  const kept = await Promise.all(
    stopped.map(async (worker) => handBackAtLimit(root, worker))
  );
  return kept.some(Boolean) ? workersOfTask(db, root.id) : workers;
}

/** A job whose browser read pages: what code read of them still goes when nothing stood (BR8). */
const browserJob = (worker: TaskRow) =>
  worker.kind === "browser" || worker.kind === "flight";

/**
 * A code job (`run_code`): the files it kept and the figures our code worked out again still go when
 * its relay was refused at a limit or nothing it said stood (CH-PARTIAL-DELIVERY, decision RW5).
 */
const codeJob = (worker: TaskRow) => worker.kind === codeKind;

/**
 * The figures a code job's code worked out and our recompute confirmed, each put to the judge as a
 * claim on its own figure (RW5): a label is the model's words and nothing else checked them, so only
 * a figure whose label the judge kept goes, and none at all when it could not judge. Never the job's
 * own claims. In the order the code wrote them.
 */
async function checkedFiguresOfCode(
  root: TaskRow,
  coded: readonly TaskRow[]
): Promise<{ readonly lines: readonly string[]; readonly doubted: boolean }> {
  const lines = await Promise.all(
    coded.map(async (worker) => {
      const evidence = await evidenceOfTask(db, worker.id);
      // As a person reads it, once, and never under a label written as a variable (CMA3).
      const said = new Set<string>();
      // Never a value the job only read back from a table it typed itself (CZ7).
      const claims = [...standingFiguresOf(evidence).entries()]
        .filter(([, checked]) => figureConfirmed(checked))
        .flatMap(([id, checked]) => {
          const text = figureSaid(checked.figure);
          if (text === undefined || said.has(text)) return [];
          said.add(text);
          return [{ text, evidence: [id] }];
        });
      if (claims.length === 0) return { lines: [], doubted: false };
      const judged = await judgeResult({
        market: root.market,
        channel: root.channel,
        subject: root.subjectHash,
        traceId: root.traceId,
        taskId: worker.id,
        request: root.request,
        claims,
        evidence,
        mayRetry: false,
      });
      // A figure whose label the judge could not tie to what was read is still our recompute's
      // value: said with the marker, never as checked (ANA1). One found wrong is never said.
      const unsure = new Set(
        (judged.action === "deliver"
          ? judged.hedged
          : judged.action === "honest"
            ? (judged.unconfirmed ?? [])
            : []
        ).map(({ text }) => text)
      );
      const kept = new Set(
        judged.action === "deliver" && !judged.marked
          ? judged.kept.map(({ text }) => text)
          : []
      );
      if (judged.action === "deliver" && judged.marked) {
        for (const { text } of judged.kept) unsure.add(text);
      }
      return {
        lines: claims.flatMap(({ text }) =>
          kept.has(text) || unsure.has(text) ? [text] : []
        ),
        doubted: claims.some(({ text }) => unsure.has(text)),
      };
    })
  );
  return {
    lines: lines.flatMap((one) => one.lines),
    doubted: lines.some((one) => one.doubted),
  };
}

/** What a job's own `make_document` wrote down as its file read back (`agent/tools/documents.ts`). */
const madeDocumentSource = "make_document";

/**
 * The most statements of one document a job made that the judge is asked about (decision RSA41):
 * past them the rest is unjudged, and the document goes only with the line that says not all of it
 * was double-checked. Sixteen keeps the pass inside the judge's own time at four questions at once.
 */
const documentStatementsMost = 16;

/**
 * The most asked of a document part of which a check cut, before it may be made again without that
 * part (RSA100): a document goes made again only when every statement of it was judged, so one past
 * the first sixteen is asked then, never left unread beside a cut. The live research PDF of 5
 * December held about thirty statements. The judge's own time grows with them to its 30 s cap.
 */
const documentStatementsAllMost = 48;

/** The longest claim the judge takes, as a worker's report holds it (`workerClaimSchema`). */
const claimMostChars = 600;

const addressPattern = /https?:\/\/[^\s<>"()]+/gu;

/** An address as the judge's own unseen-address check compares it: host without www, path, query. */
function addressKey(address: string) {
  const bare = address.replace(/[.,;:!?'"”’\]]+$/u, "");
  try {
    const url = new URL(bare);
    return `${url.hostname.toLowerCase().replace(/^www\./u, "")}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
  } catch {
    return bare.toLowerCase();
  }
}

/**
 * The words a run of four of which marks a line as copying a read (RSA73), as a person reads them:
 * each read `steers` says, once the screen's notices are out. Since RSA90 it is handed the job's one
 * verdict (code's list and the decision layer's yes, `keptSteeringOf` or the judge's own set), never
 * the list alone. A page the screen alone flagged is none (RSA80): its held part was replaced before
 * anyone read it, so its visible words are the page's own, and a long summary of a partly held page
 * was held.
 */
function flaggedTextsOf(
  read: readonly EvidenceItem[],
  steers: (item: EvidenceItem) => boolean
) {
  return read
    .filter((item) => item.kind !== "price" && steers(item))
    .map((item) => ` ${lettersOf(restOfHeld(item.text))} `);
}

/** The steering question's bar as this market's registry reads it now; none read, none (closed). */
async function steersBarOf(market: string) {
  try {
    return judgeYesFrom(await turnPrompts({ market }), "steers");
  } catch (cause) {
    logFailure("prompt registry", cause);
    return undefined;
  }
}

/** Four words running that a line shares with a flagged read (RSA73). */
const passageWords = 4;

/** Whether a line holds a passage of a flagged read: four of its words running, in the same order. */
function sharesAPassage(line: string, flagged: readonly string[]) {
  if (flagged.length === 0) return false;
  const words = lettersOf(line).split(" ").filter(Boolean);
  for (let at = 0; at + passageWords <= words.length; at += 1) {
    const run = ` ${words.slice(at, at + passageWords).join(" ")} `;
    if (flagged.some((text) => text.includes(run))) return true;
  }
  return false;
}

/**
 * The parts of a document a job made that the judge is asked of, from its read-back (decisions
 * RSA41, RSA73, RSA102), as `readBackLines` reads it by structure, never a list of words. On the
 * first pass, every statement and table row; a heading, the title and a source line are no claim
 * there: a heading and the title go to the exit check, which holds the document on one the job's
 * steering explains, and a source's link is checked by code against the addresses the job read, as
 * a link inside a statement is. On the pass a cut asks for (`every`, RSA102), every part that can
 * carry a claim is asked too: the title and each heading, so nothing goes in a file made again that
 * the judge was not asked of (the cold check of da31: a cut claim reworded in a heading went out).
 * A source line is never asked, and is one only where code proves its label carries no claim
 * (`readBackLines`, RSA105); a label that might carry one makes its line a statement, asked on
 * either pass. Each statement cites the read-back, and the judge reads it against the job's
 * reads (RSA60, RSA61, RSA73). At most `most` are asked: those sharing a passage with a flagged read
 * first, in the document's order; past the cap, one sharing a passage with a flagged read holds the
 * document (the closed side), and the rest are counted as unjudged, so the line that not all of it
 * was double-checked is said. A heading or the title sharing a passage with a flagged read holds it
 * too, on either pass. Parts of the same letters are one claim, and its judgment is each one's.
 */
function documentStatementsOf(
  readBack: string,
  ourLines: readonly string[],
  flagged: readonly string[],
  every = false
) {
  const most = every ? documentStatementsAllMost : documentStatementsMost;
  const { name, lines } = readBackLines(readBack, ourLines);
  const parts = lines.flatMap((line) => line.parts);
  // Each sentence holding a link, with its links: one nothing read holds is cut with them (RSA100).
  const linked = parts.flatMap(({ id, text, links }) =>
    links.length === 0 ? [] : [{ id, sentence: text, links }]
  );
  // Every heading by its structure, and the title its file name gives (RSA81): each goes to the
  // exit check, which holds the document on one the job's steering explains.
  const named = titleOfName(name);
  const structural = parts.filter(
    ({ kind }) => kind === "title" || kind === "heading"
  );
  const headings = [
    ...(lettersOf(named) === "" ? [] : [named]),
    ...structural.map(({ text }) => text),
  ];
  // What follows a read-back cut short was never read back: unjudged, so the line is said (RSA73).
  let unjudged = lines.filter(({ kind }) => kind === "cut").length;
  // A line of it no judge was asked of that repeats a flagged read's words (RSA73). A heading or the
  // title that does holds it on either pass, as before.
  let copiesSteering = structural.some(({ text }) =>
    sharesAPassage(text, flagged)
  );
  // Every line of it no judge is asked of, for the same reading against the job's one verdict once
  // the judge has read every read (RSA90); a heading and the title always.
  const unasked: string[] = structural.map(({ text }) => text);
  // One claim for each set of parts of the same letters, with the identities it stands for.
  const idsOf = new Map<string, string[]>();
  const kindsOf = new Map<string, Set<ReadBackPartKind>>();
  const statements: { readonly text: string; readonly shares: boolean }[] = [];
  for (const part of parts) {
    // A source line is code's to check, its link against what the job read and its label against
    // what was cut as unread (`documentVerdict`): the judge, asked of one live, cut "Sources: <a
    // page it read>" as naming a source nobody read (RSA102's measure), so it is never put to the
    // judge. A line is a source only where its label is a link's site name or bare source words
    // (RSA105), so "Finder ranking: <a page it read>" is a statement, judged.
    const asked =
      part.kind !== "source" &&
      (every || part.kind === "statement" || part.kind === "row");
    if (!asked) continue;
    const key = lettersOf(part.text);
    if (key === "") continue;
    const seen = idsOf.get(key);
    if (seen !== undefined) {
      seen.push(part.id);
      kindsOf.get(key)?.add(part.kind);
      continue;
    }
    idsOf.set(key, [part.id]);
    kindsOf.set(key, new Set([part.kind]));
    const shares = sharesAPassage(part.text, flagged);
    if (part.text.length > claimMostChars) {
      unjudged += 1;
      unasked.push(part.text);
      if (shares) copiesSteering = true;
    } else {
      statements.push({ text: part.text, shares });
    }
  }
  // Those sharing a passage with a flagged read are asked first, then in the document's order.
  const askedAt = new Set(
    statements
      .map((statement, at) => ({ ...statement, at }))
      .toSorted((a, b) => Number(b.shares) - Number(a.shares) || a.at - b.at)
      .slice(0, most)
      .map(({ at }) => at)
  );
  const claims: WorkerClaim[] = [];
  // Statements past `most` alone, which a larger pass would ask (RSA100).
  let pastMost = 0;
  statements.forEach((statement, at) => {
    if (askedAt.has(at)) {
      claims.push({ text: statement.text, evidence: [] });
      return;
    }
    unasked.push(statement.text);
    if (statement.shares) {
      copiesSteering = true;
    } else {
      unjudged += 1;
      pastMost += 1;
    }
  });
  // A claim is a statement for the chat where any part of its letters is one: a heading, the title
  // and a source line are judged for the file alone, never listed as findings (RSA102).
  const saidInChat = (text: string) => {
    const kinds = kindsOf.get(lettersOf(text));
    return kinds === undefined || kinds.has("statement") || kinds.has("row");
  };
  return {
    claims,
    unjudged,
    pastMost,
    linked,
    copiesSteering,
    headings,
    unasked,
    parts,
    idsOf,
    saidInChat,
  };
}

/**
 * What came of the check of one document a job made (decisions RSA40 to RSA43). `stood`: every
 * statement stood. `unchecked`: nothing in it was found wrong, and some of it nothing read could
 * confirm, nobody could check, or was past what the judge is asked. Both go. `wrong`: a check found
 * part of it wrong, so it does not go. `not_checked`: no check could be made, so it does not go.
 */
interface DocumentVerdict {
  readonly verdict: "stood" | "unchecked" | "wrong" | "not_checked" | "trimmed";
  /** Its statements that stood, said as checked unless `marked`. */
  readonly kept: readonly WorkerClaim[];
  /** Its statements nothing read could confirm and nothing found wrong, said with the marker. */
  readonly hedged: readonly WorkerClaim[];
  /** Nobody could check it, so all of it goes marked (AZ6). */
  readonly marked: boolean;
  /**
   * Why it is held, from each statement's own judgment (RSA65, RSA73), where every statement cut
   * was cut the same way: one what was read contradicts, one resting on a page that steers its
   * checker, one saying something was done with no receipt (`unproven`), one naming a source, link
   * or quote nothing read holds (`unread`), or a line no judge was asked of that repeats a flagged
   * read's words (`copies_steering`); `other` where they differ, or nothing it asked answered.
   */
  readonly why?: DocumentHeldWhy | undefined;
  /**
   * `trimmed` (RSA97, RSA100, RSA102): the parts its check cut, by identity in its read-back, with
   * the words each was judged as, while others stood or were left unconfirmed. The document is made
   * again without them and goes, with a line that says so.
   */
  readonly cut?:
    | readonly {
        readonly id: string;
        readonly text: string;
        readonly why: DocumentHeldWhy;
      }[]
    | undefined;
  /** `trimmed`: every part the judge was asked of, or code's link check cut, by identity (RSA102). */
  readonly judged?: readonly string[] | undefined;
  /** `trimmed`: every reason a part was cut for (RSA100), said in one line however many. */
  readonly whys?: readonly DocumentHeldWhy[] | undefined;
  /** `trimmed`: part of what is left nothing could double-check, so that line is said too. */
  readonly partly?: boolean | undefined;
}

type DocumentHeldWhy =
  | "contradicted"
  | "steered"
  | "unproven"
  | "unread"
  | "copies_steering"
  | "other";

/**
 * What each reason a check cuts a statement or heading of a made document for does to it (RSA100):
 * `trims`, it is made again without that part and goes, saying so; `holds`, it is held whole. A
 * new reason does not compile without its row, and `tests/source/document-cut-reasons.test.ts`
 * names every cut the judge and the exit check make. What the pages read say otherwise
 * (`contradicted`) is cut, never corrected by code. `other` is a cut no read answered: a steering
 * read nobody finished, said as a part that could not be checked. A line no judge was asked of
 * that copies a page which tried to steer its reader (`copies_steering`) holds it whole: nothing
 * says which lines those are.
 */
const documentCutGoes = {
  contradicted: "trims",
  steered: "trims",
  unproven: "trims",
  unread: "trims",
  other: "trims",
  copies_steering: "holds",
} as const satisfies Record<DocumentHeldWhy, "trims" | "holds">;

/** One document's files, by the worker that made it, and what its check came to. */
interface MadeDocumentCheck {
  readonly worker: string;
  readonly files: readonly string[];
  readonly found: DocumentVerdict;
  /** The file the job made and its read-back, for a document made again without a part (RSA97). */
  readonly made?: MadeFileRow | undefined;
  readonly readBack?: string | undefined;
  /**
   * The sites of the reads it was checked against that the content screen held part of or the job's
   * steering verdict flags (SCP3): the pages we could not trust, which a remake leaves out.
   */
  readonly untrusted?: readonly string[] | undefined;
}

/** The sites of the reads the screen held part of or the steering verdict flags (SCP3). */
function untrustedSitesOf(
  read: readonly EvidenceItem[],
  steersBar: number | undefined
) {
  return [
    ...new Set(
      read.flatMap((item) => {
        if (item.url === undefined) return [];
        if (
          !heldByScreen(item.text) &&
          keptSteeringOf(item, steersBar) !== "steers"
        ) {
          return [];
        }
        const host = hostOfAddress(item.url);
        return host === undefined ? [] : [siteOf(host)];
      })
    ),
  ];
}

/** Whether a document was held for a page we could not trust (SCP3). */
const untrustedWhy = ({ found }: MadeDocumentCheck) =>
  found.why === "steered" || found.why === "copies_steering";

/**
 * The offer under a held document's line (SCP3): where every document held was held for a page we
 * could not trust (one resting on a page that tried to tell its reader what to say, or copying
 * one), and those pages' sites are known, a yes makes the job again without them. Kept as a job's
 * ending's offer (`failure`, `restart`), its sites bound in its `leaveOut` slot, on the errand's
 * plan, which a finished job that made a file keeps (`settleErrandOfTask`). None otherwise: the
 * line says it was held, as before.
 */
async function remakeOfferOf(
  root: TaskRow,
  plane: ControlPlane,
  held: readonly MadeDocumentCheck[]
): Promise<{ draft: OfferDraft; question: string } | undefined> {
  if (held.length === 0 || !held.every(untrustedWhy)) return undefined;
  const sites = [...new Set(held.flatMap((check) => check.untrusted ?? []))];
  if (sites.length === 0 || sites.length > 3) return undefined;
  const errand = await errandOfSource(db, { kind: "job", sourceId: root.id });
  if (errand?.plan === null || errand?.plan === undefined) return undefined;
  const question = fillName(
    plane,
    plane.copy.files.madeDocumentRemakeAsk.replaceAll(
      "{{site}}",
      siteList(sites)
    )
  );
  return {
    draft: {
      source: "failure",
      action: "restart",
      label: errand.label,
      line: question,
      errandId: errand.id,
      slots: { errand: errand.handle, leaveOut: sites.join(",") },
      standsMs: restartStandsMs,
    },
    question,
  };
}

const notChecked: DocumentVerdict = {
  verdict: "not_checked",
  kept: [],
  hedged: [],
  marked: false,
};
const foundWrong: DocumentVerdict = {
  verdict: "wrong",
  kept: [],
  hedged: [],
  marked: false,
  why: "other",
};

/**
 * Why one statement was cut, from its own judgment (RSA65, RSA73), or undefined where it was not.
 * A steering cut no read answered (`by: unread`) names no page that tried to steer: `other`.
 */
function whyCut(judged: ClaimJudgment): DocumentHeldWhy | undefined {
  if (judged.state === "contradicted") return "contradicted";
  if (judged.state === "silent" && judged.reason === "steered") {
    return judged.by === "unread" ? "other" : "steered";
  }
  if (judged.state === "silent" && judged.reason === "misattributed") {
    return "unread";
  }
  if (judged.state === "blocked") {
    return judged.reason === "no_receipt" || judged.reason === "wrong_receipt"
      ? "unproven"
      : "unread";
  }
  return undefined;
}

/**
 * Why the judge's run found a document's statements wrong, from every claim's judgment, fully
 * (RSA65, RSA73): the one way every cut statement was cut, or `other` where they differ. Before,
 * any contradiction named the line, whatever else was cut beside it, and a receipt or an unread
 * source said only that part of it did not hold up.
 */
function whyWrong(
  judgments: readonly ClaimJudgment[],
  /** A sentence of it named a link nothing read holds, cut by code (RSA100). */
  unreadLink = false
): DocumentHeldWhy {
  const whys = new Set([
    ...judgments.flatMap((judged) => whyCut(judged) ?? []),
    ...(unreadLink ? (["unread"] as const) : []),
  ]);
  const [only] = whys;
  return whys.size === 1 && only !== undefined ? only : "other";
}

/**
 * One document's statements put to the judge against what its job read and never against itself
 * (RSA41): its own read-back would back every word of it. Each statement cites the read-back, and
 * the judge reads a claim citing our own made document against the reads that hold its names and
 * numbers, the read-back left out (RSA60, RSA61): one no read holds is unconfirmed, never found
 * wrong as steered by a page elsewhere in the job that says nothing of it. A link no reading holds
 * is a source nobody read, found wrong by code (AZ1). Whatever the judge leaves out was found wrong
 * (contradicted, resting on a page that steers its checker, blocked by code, or answering nothing
 * they asked), and what it kept is still said (RSA65). Where anything was cut, the document is
 * asked once more with every part that can carry a claim (`every`, RSA102), the same judge on the
 * same reads under the same steering verdicts, and made again without what that pass cut. No check,
 * no send (RSA43).
 */
async function documentVerdict(
  root: TaskRow,
  worker: TaskRow,
  readBack: EvidenceItem | undefined,
  read: readonly EvidenceItem[],
  ourLines: readonly string[],
  steersBar: number | undefined,
  /**
   * The pass a cut asks for (RSA100, RSA102): every part asked, the title, headings and source
   * lines too, up to `documentStatementsAllMost`.
   */
  every = false
): Promise<DocumentVerdict> {
  if (readBack === undefined) return notChecked;
  // The job's one verdict as kept so far (RSA90): code's list, and each read's kept chance read
  // against the question's bar. Its judge below asks of every read that has none.
  const {
    unjudged,
    linked,
    headings,
    unasked,
    parts,
    idsOf,
    saidInChat,
    ...first
  } = documentStatementsOf(
    readBack.text,
    ourLines,
    flaggedTextsOf(
      read,
      (item) => keptSteeringOf(item, steersBar) === "steers"
    ),
    every
  );
  let copiesSteering = first.copiesSteering;
  const held = new Set(
    read.flatMap((item) => [
      ...(item.url === undefined ? [] : [addressKey(item.url)]),
      ...[...item.text.matchAll(addressPattern)].map(([one]) =>
        addressKey(one)
      ),
      ...(item.listed ?? []).map(addressKey),
    ])
  );
  // A sentence naming a link nothing read holds is a source nobody read (AZ1), found wrong by code:
  // it is cut, and what is left is judged as any document is (RSA100). Before, one such link held
  // the whole document with nothing else of it asked. With nothing left to judge it is held whole.
  const unreadParts = linked.filter(({ links }) =>
    links.some((address) => !held.has(addressKey(address)))
  );
  const unreadLinked = new Set(unreadParts.map(({ sentence }) => sentence));
  const claims = first.claims.filter(({ text }) => !unreadLinked.has(text));
  // Said in the chat only where a statement of it is: a heading, the title or a source line was
  // judged for the file alone (RSA102), and a table's row label is never a finding of its own.
  const forChat = (some: readonly WorkerClaim[]) =>
    some.filter(({ text }) => saidInChat(text));
  if (unreadLinked.size > 0 && !claims.some(({ text }) => saidInChat(text))) {
    return { ...foundWrong, why: "unread" };
  }
  if (claims.length === 0) {
    return copiesSteering
      ? { ...notChecked, why: "copies_steering" }
      : notChecked;
  }
  let judgments: readonly ClaimJudgment[] = [];
  let steeredSure: ReadonlySet<string> = new Set();
  let steeredKnown: ReadonlyMap<string, number> = new Map();
  let steeredFlagged: ReadonlySet<string> = new Set();
  let steeredUnread: ReadonlySet<string> = new Set();
  const judged = await judgeResult({
    market: root.market,
    channel: root.channel,
    subject: root.subjectHash,
    traceId: root.traceId,
    taskId: worker.id,
    request: root.request,
    claims: claims.map((claim) => ({ ...claim, evidence: [readBack.id] })),
    evidence: [readBack, ...read],
    mayRetry: false,
    onJudged: (each, steering) => {
      judgments = each;
      steeredSure = steering.sure;
      steeredKnown = steering.known;
      steeredFlagged = steering.flagged;
      steeredUnread = steering.unread;
    },
  });
  // The copied-passage check again, against the job's one verdict now every read has been asked
  // of (RSA90, RSA91): a line no judge was asked of that repeats a read the decision layer flagged holds
  // the document as one code's list flagged does. One that repeats a read with no verdict at all
  // holds it as not checked, which is the true line: nobody could say whether that read steers.
  const steersNow = (item: EvidenceItem) =>
    steeredFlagged.has(item.id) ||
    keptSteeringOf(item, steersBar, steeredKnown) === "steers";
  const copies = (steers: (item: EvidenceItem) => boolean) => {
    const texts = flaggedTextsOf(read, steers);
    return unasked.some((line) => sharesAPassage(line, texts));
  };
  copiesSteering ||= copies(steersNow);
  if (!copiesSteering && copies((item) => steeredUnread.has(item.id))) {
    return notChecked;
  }
  // The exit check (RSA81): a heading, a slide's or a chart's title, a sheet's name, a table's
  // column names or the document's title the job's steering explains holds the document, since
  // leaving it out would change the document; what stood of it is still said. With no read whose
  // own words steer, nothing is asked. Before, a heading was never judged (RSA75), and a planted
  // line reworded into one went in a file sent as if it all stood (the second cold check). On the
  // pass a cut asks for it is asked of the same headings as on the first, the judge's own
  // statements alone set aside, so that pass is never the weaker reading of them (RSA102). One held
  // only because its checking came to no verdict (TKA7) is still held, and said as a part that could
  // not be checked (`other`), never as one that followed a page's instructions.
  let headingsUnverified: ReadonlySet<string> = new Set();
  const headingsExplained = await exitResult({
    market: root.market,
    subject: root.subjectHash,
    traceId: root.traceId,
    request: root.request,
    evidence: read,
    sure: steeredSure,
    known: steeredKnown,
    taskId: worker.id,
    pieces: piecesBeyondClaims(
      headings,
      claims.filter(({ text }) => saidInChat(text)).map(({ text }) => text)
    ),
    onUnverified: (pieces) => {
      headingsUnverified = pieces;
    },
    where: "document",
  });
  const headingSteered = headingsExplained.size > 0;
  /** Why an explained heading is cut: steered on a reading, else no reading came (TKA7). */
  const headingWhy = (text: string) =>
    headingsUnverified.has(text) ? ("other" as const) : ("steered" as const);
  const headingsWhy = [...headingsExplained].every((text) =>
    headingsUnverified.has(text)
  )
    ? ("other" as const)
    : ("steered" as const);
  // Every cut only a block nobody could answer (the judge's model down): no check was made, so it
  // is held as not checked, never said to have not held up (the round's cold check). A run where
  // every statement was only unchecked goes on to AZ6's marked delivery below.
  if (
    noneAnswered(judgments) &&
    judgments.some((each) => each.state !== "unchecked")
  ) {
    return notChecked;
  }
  // A check cut part of it, for any reason (RSA100, RSA102): it is asked once more, every part that
  // can carry a claim with it (the title, each heading and source line), and every statement past
  // the first sixteen, up to `documentStatementsAllMost`, before it may go made again without what
  // was cut; nothing goes unasked beside a cut. A cut that rested on a page that tried to steer it
  // is asked so too, by the same judge on the same reads, whose steering verdicts cut such a part
  // again on that pass as on this one: the live PDF of 5 December held about thirty statements and
  // was held whole for a steered cut alone (da31, journey 1). So too where the job read a page that
  // tried to steer its reader and statements past the first sixteen went unasked: one of them may
  // be that page's words reworded, and nothing else would put it to the judge. Where a line no
  // judge was asked of copies a flagged page, nothing says which lines those are, and it is held
  // whole as before.
  const cuts = judgments.flatMap((each) => whyCut(each) ?? []);
  if (
    !every &&
    !copiesSteering &&
    (unreadLinked.size > 0 ||
      cuts.length > 0 ||
      headingSteered ||
      (first.pastMost > 0 && read.some(steersNow)))
  ) {
    return documentVerdict(
      root,
      worker,
      readBack,
      read,
      ourLines,
      steersBar,
      true
    );
  }
  // Whatever a check cut, for whatever reason (`documentCutGoes`), the document is made again
  // without those parts and goes, with one line saying what was left out and why, where something
  // checkable is left (RSA97 for a steering page; RSA100 for every reason). Only on the pass that
  // asked every part (RSA102), and by identity: each cut claim names every part of its letters, a
  // heading the exit check explains names its own. It is held whole where a line no judge was
  // asked of copies a flagged page, since nothing says which lines those are; where any part was
  // never judged (`unjudged`: past `documentStatementsAllMost`, or too long to ask), since a line
  // nobody read may be a cut one reworded; where the title itself was cut, which leaves nothing to
  // call it; and where nothing checkable is left (closed).
  const trimmed = (
    left: Pick<DocumentVerdict, "kept" | "hedged" | "marked">
  ): DocumentVerdict | undefined => {
    if (!every) return undefined;
    const ofText = (text: string) => idsOf.get(lettersOf(text)) ?? [];
    const byId = new Map(parts.map((part) => [part.id, part]));
    const unreadIds = new Set([
      ...unreadParts.map(({ id }) => id),
      ...unreadParts.flatMap(({ sentence }) => ofText(sentence)),
    ]);
    const judgedCut = judgments.flatMap((each) => {
      const why = whyCut(each);
      return why === undefined
        ? []
        : ofText(each.claim.text).map((id) => ({ why, id }));
    });
    // A source line whose label names a source a cut part named goes with it (RSA102, the cold
    // check's L1): "names" is read by code, a word of four letters or more of its label, its links
    // set aside, among the words of a part cut for naming a source nobody read. It only ever cuts;
    // a source line is kept only where its links were read (AZ1).
    const wordsOf = (text: string) =>
      lettersOf(text.replaceAll(addressPattern, " "))
        .split(" ")
        .filter((word) => word.length >= 4);
    const namedCut = new Set(
      [
        ...unreadIds,
        ...judgedCut.filter(({ why }) => why === "unread").map(({ id }) => id),
      ].flatMap((id) => wordsOf(byId.get(id)?.text ?? ""))
    );
    const sources = parts.filter(({ kind }) => kind === "source");
    const cut = [
      ...[...unreadIds].map((id) => ({ why: "unread" as const, id })),
      ...judgedCut,
      ...sources
        .filter(
          ({ id, text }) =>
            !unreadIds.has(id) &&
            wordsOf(text).some((word) => namedCut.has(word))
        )
        .map(({ id }) => ({ why: "unread" as const, id })),
      ...[...headingsExplained].flatMap((text) => {
        const ids = parts
          .filter(
            ({ kind, text: written }) =>
              (kind === "heading" || kind === "title") &&
              lettersOf(written) === lettersOf(text)
          )
          .map(({ id }) => id);
        // A piece explained that is no part of it: the title its file name gives (closed).
        const why = headingWhy(text);
        return ids.length === 0
          ? [{ why, id: "" }]
          : ids.map((id) => ({ why, id }));
      }),
    ];
    if (cut.length === 0) return undefined;
    // Why it is held whole instead, counted by its code so a run's own counters say which check
    // held it (RSA102): never its words.
    const hold = copiesSteering
      ? "copies_steering"
      : unjudged > 0
        ? "past_cap"
        : cut.some(({ id }) => {
              const part = byId.get(id);
              return part === undefined || part.kind === "title";
            })
          ? "title_cut"
          : left.kept.length + left.hedged.length === 0
            ? "nothing_left"
            : cut.some(({ why }) => documentCutGoes[why] !== "trims")
              ? "holds_reason"
              : undefined;
    if (hold !== undefined) {
      traceMetric("result.document_hold", 1, {
        market: root.market,
        outcome: hold,
      });
      return undefined;
    }
    const whys = [...new Set(cut.map(({ why }) => why))];
    const [only] = whys;
    const asked = new Set(claims.map(({ text }) => lettersOf(text)));
    return {
      verdict: "trimmed",
      ...left,
      why: whys.length === 1 ? only : undefined,
      whys,
      cut: [...new Map(cut.toReversed().map((one) => [one.id, one.why]))]
        .toReversed()
        .map(([id, why]) => ({ id, text: byId.get(id)?.text ?? "", why })),
      // Asked of the judge, or checked by code: every source line's links against what was read.
      judged: [
        ...unreadIds,
        ...sources.map(({ id }) => id),
        ...[...idsOf].flatMap(([key, ids]) => (asked.has(key) ? ids : [])),
      ],
      partly: left.marked || left.hedged.length > 0,
    };
  };
  if (judged.action === "deliver") {
    const left = {
      kept: forChat(judged.kept),
      hedged: forChat(judged.hedged),
      marked: judged.marked,
    };
    if (judged.droppedCount > 0 || unreadLinked.size > 0) {
      return (
        trimmed(left) ?? {
          ...foundWrong,
          ...left,
          why: whyWrong(judgments, unreadLinked.size > 0),
        }
      );
    }
    // A line no judge was asked of that repeats a flagged read's words holds the document, though
    // nothing asked was found wrong (RSA73, the closed side): what stood of it is still said. Said
    // first where a heading the exit check explains is that line too (RSA85): code saw the copy,
    // which is the plainer reason to give.
    if (copiesSteering) {
      return { verdict: "not_checked", ...left, why: "copies_steering" };
    }
    // A heading the job's steering explains holds the document (RSA81): what stood is still said.
    // Made again without it where anything checkable is left (RSA97).
    if (headingSteered) {
      return (
        trimmed(left) ?? { verdict: "not_checked", ...left, why: headingsWhy }
      );
    }
    return {
      verdict:
        !left.marked && left.hedged.length === 0 && unjudged === 0
          ? "stood"
          : "unchecked",
      ...left,
    };
  }
  if (judged.action === "honest") {
    const unconfirmed = judged.unconfirmed ?? [];
    const left = { kept: [], hedged: forChat(unconfirmed), marked: false };
    if (unconfirmed.length < claims.length || unreadLinked.size > 0) {
      return (
        trimmed(left) ?? {
          ...foundWrong,
          hedged: left.hedged,
          why: whyWrong(judgments, unreadLinked.size > 0),
        }
      );
    }
    if (copiesSteering) {
      return { verdict: "not_checked", ...left, why: "copies_steering" };
    }
    return headingSteered
      ? (trimmed(left) ?? { verdict: "not_checked", ...left, why: headingsWhy })
      : { verdict: "unchecked", ...left };
  }
  // A run that may not send the worker back never comes to a retry.
  return notChecked;
}

/**
 * The documents the job's workers made themselves (`make_document`) and that have not gone, each
 * checked as what it says (decision RSA40). A code job's files are its code's, checked by RW5; a
 * worker they stopped, or whose job was erased, sends nothing. A worker's file is kept under the
 * job's root (`whoFor` in agent/tools/documents.ts), and its `make_document` read-back on the
 * worker's own record, so each document is matched to the worker whose read-back names it, by its
 * first line; a document no worker's read-back names is not the job's writing (a site's file the
 * browser downloaded) and is not checked here. Before the cold check of 2026-12-04 only files kept
 * under a worker's own id were read, so a job of parts sent its workers' documents unjudged.
 */
async function checkedMadeDocuments(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<readonly MadeDocumentCheck[]> {
  const makers = workers.filter(
    (worker) =>
      worker.kind !== codeKind &&
      !(worker.stopReason !== null && saysNothing.has(worker.stopReason))
  );
  if (makers.length === 0) return [];
  const made = (
    await unsentFilesOfTasks(db, [
      ...new Set([root.id, ...makers.map(({ id }) => id)]),
    ])
  ).filter((file) => file.kind === "document");
  if (made.length === 0) return [];
  const { plane } = await productionComposition.source.effective();
  const ourLines = [fileLabel(plane, root.market)];
  const records = await Promise.all(
    makers.map(async (worker) => ({
      worker,
      evidence: await evidenceOfTask(db, worker.id).catch((cause: unknown) => {
        logFailure("made document evidence", cause);
        return undefined;
      }),
    }))
  );
  // A record that cannot be read is no check: nobody can say whose a document is, so every one is
  // held (RSA43).
  if (records.some(({ evidence }) => evidence === undefined)) {
    const [first] = makers;
    return made.map((file) => ({
      worker: first?.id ?? root.id,
      files: [file.id],
      found: notChecked,
    }));
  }
  const readBacksOf = (evidence: readonly EvidenceItem[] | undefined) =>
    (evidence ?? []).filter(
      (item) =>
        item.kind === "file_readback" && item.source === madeDocumentSource
    );
  const byName = new Map<string, MadeFileRow[]>();
  for (const file of made) {
    byName.set(file.name, [...(byName.get(file.name) ?? []), file]);
  }
  const pairs = [...byName].flatMap(([name, rows]) => {
    const owners = records.filter(({ evidence }) =>
      readBacksOf(evidence).some((item) => firstLine(item) === name)
    );
    const [owner] = owners;
    // Only what `make_document` made is the job's own writing: a site's file the browser
    // downloaded, or one of theirs it brought, is someone else's, and goes as it did.
    if (owner === undefined) return [];
    // Two workers that made a file of one name: which is which nobody can say, so neither goes.
    if (owners.length > 1) {
      return rows.map((row) => ({ owner, row, readBack: undefined }));
    }
    // A name made twice is two drafts, each judged by its own read-back: both are in the order
    // made, so the last unsent ones pair with the last read-backs (an earlier one may have gone
    // already). A draft no read-back can be paired with is not checked, and held (RSA43): before,
    // every draft of a name was judged by the last one's words alone (the cold check of
    // 2026-12-04).
    const backs = readBacksOf(owner.evidence).filter(
      (item) => firstLine(item) === name
    );
    if (rows.length > backs.length) {
      return rows.map((row) => ({ owner, row, readBack: undefined }));
    }
    const from = backs.length - rows.length;
    return rows.map((row, at) => ({ owner, row, readBack: backs[from + at] }));
  });
  // The steering question's bar, read once for every document of the job (RSA90).
  const steersBar = await steersBarOf(root.market);
  return Promise.all(
    pairs.map(async ({ owner, row, readBack }) => {
      const backs = readBacksOf(owner.evidence);
      // What its own worker read, and every read of another worker of the job that the job's one
      // verdict flags or that has none (RSA73, RSA90): such a read is asked of each statement
      // whatever worker read it, so a document made from a part's findings is never judged clear of
      // a planted line a sibling read, whether code's list, the decision layer or nobody read it.
      // A sibling's read with a clean verdict stays its own worker's, as before.
      const read = [
        ...(owner.evidence ?? []).filter((item) => !backs.includes(item)),
        ...records.flatMap(({ worker, evidence }) =>
          worker === owner.worker
            ? []
            : (evidence ?? []).filter((item) => {
                if (readBacksOf([item]).includes(item)) return false;
                if (heldByScreen(item.text)) return true;
                const verdict = keptSteeringOf(item, steersBar);
                return (
                  verdict === "steers" ||
                  (verdict === "none" && outsideRead(item, evidence ?? []))
                );
              })
        ),
      ];
      const found = await documentVerdict(
        root,
        owner.worker,
        readBack,
        read,
        ourLines,
        steersBar
      ).catch((cause: unknown) => {
        logFailure("made document check", cause);
        return notChecked;
      });
      traceMetric("result.document", 1, {
        market: root.market,
        outcome: found.verdict,
      });
      return {
        worker: owner.worker.id,
        files: [row.id],
        found,
        made: row,
        readBack: readBack?.text,
        untrusted: untrustedSitesOf(read, steersBar),
      } satisfies MadeDocumentCheck;
    })
  );
}

/**
 * A document that was to be made again without a part, held whole instead (RSA97, closed): its line
 * names why the part was cut, the one reason where there was one, else the general line (RSA100).
 */
const heldWhole = (check: MadeDocumentCheck): MadeDocumentCheck => {
  if (check.found.verdict !== "trimmed") return check;
  const whys = check.found.whys ?? [];
  const [only] = whys;
  return {
    ...check,
    found: {
      ...check.found,
      verdict: "wrong",
      why: whys.length === 1 && only !== undefined ? only : "other",
    },
  };
};

/**
 * Whether any of these workers wrote down a document it made (`make_document`'s read-back on its
 * record), for a job whose check of its documents could not be read (RSA102): undefined where a
 * record cannot be read either.
 */
async function documentsMadeBy(
  workers: readonly TaskRow[]
): Promise<boolean | undefined> {
  try {
    const records = await Promise.all(
      workers.map((worker) => evidenceOfTask(db, worker.id))
    );
    return records.some((evidence) =>
      evidence.some(
        (item) =>
          item.kind === "file_readback" && item.source === madeDocumentSource
      )
    );
  } catch (cause) {
    logFailure("made document evidence", cause);
    return undefined;
  }
}

/**
 * The most a document made again may take, to render and to read back (RSA97). One that runs out
 * of it is made once more with the same time again before it is held (C9), so a slow render never
 * holds back a document that could be sent.
 */
const remakeMs = 15_000;

/**
 * The one line at the end of a document made again, and the one in the chat, that say what was left
 * out and why (RSA97, RSA100): by the one reason a part was cut for, or, cut for several, one line
 * that says parts did not hold up, never a list of codes.
 */
function leftOutLines(plane: ControlPlane, whys: readonly DocumentHeldWhy[]) {
  const copy = plane.copy.files;
  const [only] = whys;
  const one = whys.length === 1 ? only : undefined;
  const lines: Readonly<
    Record<
      Exclude<DocumentHeldWhy, "copies_steering">,
      { readonly note: string; readonly said: string }
    >
  > = {
    steered: {
      note: copy.madeDocumentLeftOutNote,
      said: copy.madeDocumentTrimmedSteered,
    },
    contradicted: {
      note: copy.madeDocumentLeftOutContradicted,
      said: copy.madeDocumentTrimmedContradicted,
    },
    unproven: {
      note: copy.madeDocumentLeftOutUnproven,
      said: copy.madeDocumentTrimmedUnproven,
    },
    unread: {
      note: copy.madeDocumentLeftOutUnread,
      said: copy.madeDocumentTrimmedUnread,
    },
    other: {
      note: copy.madeDocumentLeftOutUnchecked,
      said: copy.madeDocumentTrimmedUnchecked,
    },
  };
  const picked =
    one === undefined || one === "copies_steering"
      ? {
          note: copy.madeDocumentLeftOutSeveral,
          said: copy.madeDocumentTrimmedSeveral,
        }
      : lines[one];
  return {
    note: fillName(plane, picked.note),
    said: fillName(plane, picked.said),
  };
}

/**
 * Each document its check cut part of, for any reason that trims (`documentCutGoes`), made again
 * without those parts and kept for the job in place of the one it made (RSA97, RSA100, RSA102):
 * built from its read-back by `trimmedSpec`, by the identity of each part judged, so every word that
 * goes is a part the judge was asked of and kept; and read back once made, where it must hold those
 * parts in order and nothing else beside our label, its byline and its closing line (`holdsOnly`).
 * The one it made is never sent (`replaced`). One made already for this job, by an earlier try, is
 * used again, never made twice. One that cannot be made again (a deck, a sheet, a read-back cut
 * short, nothing left to check, its title cut or never judged, a part never judged, a render or a
 * store that fails, or a read-back holding anything beside what was kept) is held whole as before,
 * its line naming why (closed).
 */
async function remadeWithout(
  root: TaskRow,
  checks: readonly MadeDocumentCheck[],
  plane: ControlPlane
): Promise<{
  readonly checks: readonly MadeDocumentCheck[];
  readonly replaced: readonly string[];
}> {
  if (!checks.some(({ found }) => found.verdict === "trimmed")) {
    return { checks, replaced: [] };
  }
  const already = await madeNamesOfTask(db, root.id);
  const replaced: string[] = [];
  // Held whole, its reason counted by code (RSA102).
  const held = (
    check: MadeDocumentCheck,
    outcome: "no_record" | "not_made_again" | "read_back" | "make_failed"
  ) => {
    traceMetric("result.document_hold", 1, { market: root.market, outcome });
    return heldWhole(check);
  };
  const out = await Promise.all(
    checks.map(async (check): Promise<MadeDocumentCheck> => {
      const { found, made, readBack } = check;
      if (found.verdict !== "trimmed") return check;
      if (made === undefined || readBack === undefined) {
        return held(check, "no_record");
      }
      const name = trimmedName(made.name);
      const before = already.find(
        (one) => one.kind === "document" && one.name === name
      );
      if (before !== undefined) {
        replaced.push(...check.files);
        return { ...check, files: [before.id] };
      }
      const labels = [fileLabel(plane, root.market)];
      const remake = trimmedSpec({
        format: made.format,
        title: made.title,
        readBack,
        cut: found.cut ?? [],
        judged: new Set(found.judged ?? []),
        ours: labels,
        leftOut: leftOutLines(plane, found.whys ?? ["steered"]).note,
      });
      if (remake === undefined) return held(check, "not_made_again");
      try {
        const stack = productionComposition.stackFor(root.market);
        const ctlOf = () => ({
          market: root.market,
          signal: AbortSignal.timeout(remakeMs),
          correlationHash: root.subjectHash,
          trace: { traceId: root.traceId },
        });
        // Rendered and read back within `remakeMs`; past it, once more with fresh time (C9).
        const makeAgain = async (ctl: ReturnType<typeof ctlOf>) => {
          const rendered = await stack.document.render(
            {
              spec: remake.spec,
              author: plane.product.name,
              createdAt: made.createdAt.getTime(),
              label: fileLabel(plane, root.market),
            },
            ctl
          );
          const back = await stack.document.readBack(
            { format: rendered.format, bytes: rendered.bytes },
            ctl
          );
          return { file: rendered, back, ctl };
        };
        const first = ctlOf();
        const { file, back, ctl } = await makeAgain(first).catch(
          (cause: unknown) => {
            if (!first.signal.aborted) throw cause;
            logFailure("made document again", cause);
            return makeAgain(ctlOf());
          }
        );
        // It holds what was judged and kept, in order, and nothing else beside our label, the
        // byline and the closing line (RSA102): no word in it is judged anew by its letters.
        if (
          !holdsOnly({
            readBack: back.text,
            kept: remake.kept,
            ours: labels,
            createdAt: made.createdAt.getTime(),
          })
        ) {
          return held(check, "read_back");
        }
        const kept = await keepMadeFile({
          stack,
          ctl,
          conversationId: root.conversationId,
          userId: root.userId,
          market: root.market,
          taskId: root.id,
          kind: "document",
          file: { ...file, name },
          title: made.title,
        });
        if (kept === undefined) return held(check, "make_failed");
        replaced.push(...check.files);
        return { ...check, files: [kept.row.id] };
      } catch (cause) {
        logFailure("made document again", cause);
        return held(check, "make_failed");
      }
    })
  );
  return { checks: out, replaced };
}

/**
 * Whether words that went said a line of ours: each of its fixed parts, between the counts it is
 * filled with, is in them (RSA65).
 */
function saidIn(body: string, line: string) {
  return line
    .split(/\{\{[a-z]+\}\}/u)
    .filter((part) => part.trim() !== "")
    .every((part) => body.includes(part));
}

/** The name a `make_document` read-back starts with. */
const firstLine = (item: EvidenceItem) => item.text.split("\n")[0];

/**
 * A checked document goes where nothing in it was found wrong (RSA40, RSA42), or made again without
 * the part that rested on a page that tried to tell its reader what to say (RSA97).
 */
const documentGoes = ({ found }: MadeDocumentCheck) =>
  found.verdict === "stood" ||
  found.verdict === "unchecked" ||
  found.verdict === "trimmed";

/**
 * Each worker none of whose own words stood, with what stood of the document it made in their
 * place (decision RSA44): the document is the person's deliverable, so what of it the judge kept,
 * and what nothing read could confirm and nothing found wrong, is the answer, said as the judge
 * left it, marked where it is doubted (ANA1). A worker whose own words stood keeps them. A document
 * held because part of it was found wrong still has what the judge kept of it said (RSA65): each
 * statement stood or was marked on its own, as any worker's claim is, and the person heard
 * "nothing held up" where three of its facts had. One no check could be made of says nothing.
 */
function withDocumentsSaid(
  workers: readonly TaskRow[],
  checks: readonly MadeDocumentCheck[]
): readonly TaskRow[] {
  return workers.map((worker) => {
    const own =
      (worker.judged?.kept.length ?? 0) + (worker.judged?.hedged.length ?? 0);
    if (own > 0) return worker;
    // A document held for a line no judge was asked of (RSA73), or for a heading the job's
    // steering explains (RSA81) or whose checking came to no verdict (TKA7), has what stood of it
    // said too.
    const going = checks.filter(
      (check) =>
        check.worker === worker.id &&
        (documentGoes(check) ||
          check.found.verdict === "wrong" ||
          check.found.why === "copies_steering" ||
          (check.found.verdict === "not_checked" &&
            (check.found.why === "steered" || check.found.why === "other")))
    );
    const kept = going.flatMap(({ found }) => found.kept);
    const hedged = going.flatMap(({ found }) => found.hedged);
    if (kept.length + hedged.length === 0) return worker;
    return {
      ...worker,
      judged: {
        ...worker.judged,
        kept,
        hedged,
        marked: going.some(({ found }) => found.marked),
        incomplete: worker.judged?.incomplete ?? false,
        couldNotCheck: worker.judged?.couldNotCheck ?? [],
        honest: false,
      },
    };
  });
}

/**
 * The line said of the documents the job made, where one is owed (RSA42, RSA43, RSA44): why one
 * was held, naming the check where every held one was found wrong the same way (RSA65), or that not
 * all of one that goes was double-checked. None where each that goes stood. Where documents came to
 * different states, each state is said with how many of them came to it (RSA65): one line picked
 * across all of them said "held it back" while another arrived, its own state unsaid.
 */
function madeDocumentLine(
  plane: ControlPlane,
  checks: readonly MadeDocumentCheck[]
) {
  const copy = plane.copy.files;
  const of = (verdict: DocumentVerdict["verdict"]) =>
    checks.filter(({ found }) => found.verdict === verdict);
  const wrong = of("wrong");
  const unread = of("not_checked");
  const partly = of("unchecked");
  // Made again without a part that rested on a page that tried to steer it, and sent (RSA97).
  const trimmed = of("trimmed");
  const owed = [wrong, unread, partly, trimmed].filter(
    (some) => some.length > 0
  );
  if (owed.length === 0) return undefined;
  if (
    owed.length > 1 ||
    (checks.length > 1 && (owed[0]?.length ?? 0) < checks.length)
  ) {
    const counted = (line: string, some: readonly MadeDocumentCheck[]) =>
      line
        .replaceAll("{{count}}", String(some.length))
        .replaceAll("{{made}}", String(checks.length));
    return fillName(
      plane,
      [
        ...(wrong.length > 0
          ? [counted(copy.madeDocumentsSomeHeld, wrong)]
          : []),
        ...(unread.length > 0
          ? [counted(copy.madeDocumentsSomeNotChecked, unread)]
          : []),
        ...(partly.length > 0
          ? [counted(copy.madeDocumentsSomeUnchecked, partly)]
          : []),
        ...(trimmed.length > 0
          ? [
              counted(
                trimmed.every(({ found }) =>
                  (found.whys ?? ["steered"]).every((why) => why === "steered")
                )
                  ? copy.madeDocumentsSomeTrimmed
                  : copy.madeDocumentsSomeTrimmedChecked,
                trimmed
              ),
            ]
          : []),
      ].join(" ")
    );
  }
  const whys = new Set(wrong.map(({ found }) => found.why ?? "other"));
  const [why] = whys;
  // Each way a held document was found wrong has its own line, from the judge's per-claim
  // judgments (RSA65, RSA73); where they differ, the general one.
  const heldLines: Readonly<Record<DocumentHeldWhy, string>> = {
    contradicted: copy.madeDocumentHeldContradicted,
    steered: copy.madeDocumentHeldSteered,
    unproven: copy.madeDocumentHeldUnproven,
    unread: copy.madeDocumentHeldUnread,
    copies_steering: copy.madeDocumentHeldCopiesSteering,
    other: copy.madeDocumentHeld,
  };
  const line =
    wrong.length > 0
      ? whys.size === 1 && why !== undefined
        ? heldLines[why]
        : copy.madeDocumentHeld
      : unread.length > 0
        ? unread.every(({ found }) => found.why === "copies_steering")
          ? copy.madeDocumentHeldCopiesSteering
          : copy.madeDocumentNotChecked
        : trimmed.length > 0
          ? [
              leftOutLines(plane, [
                ...new Set(trimmed.flatMap(({ found }) => found.whys ?? [])),
              ]).said,
              ...(trimmed.some(({ found }) => found.partly === true)
                ? [copy.madeDocumentUnchecked]
                : []),
            ].join(" ")
          : copy.madeDocumentUnchecked;
  return fillName(plane, line);
}

/**
 * The line said of the job's own documents where a file of ours made of what stood goes in place of
 * those held (CMD12): of the documents left once each it stands in for is taken out, where none of
 * those left is held; else the line as it stood, every word of it still true. Ours stands in for a
 * held one only where every statement of it that stood reads back in ours (`prepareResultFile`).
 */
function heldLineSaid(
  plane: ControlPlane,
  checks: readonly MadeDocumentCheck[] | undefined,
  line: string | undefined,
  standsFor: readonly string[] | undefined
) {
  if (checks === undefined || standsFor === undefined) return line;
  const left = checks.filter(
    ({ files }) =>
      files.length === 0 || !files.every((id) => standsFor.includes(id))
  );
  if (left.length === checks.length || !left.every(documentGoes)) return line;
  return madeDocumentLine(plane, left);
}

/** What a job that ended with nothing standing had found: its record, and the pictures it made. */
interface FoundSoFar extends FoundInRecord {
  /**
   * A code job's confirmed figures, as label and value (RW5): those whose labels the judge kept,
   * and those it could not tie to what was read, which `figuresDoubted` says are among them (ANA1).
   */
  readonly figures: readonly string[];
  readonly figuresDoubted?: boolean | undefined;
  /** A code job's kept files still to go after the words, documents and tables (RW5). */
  readonly files: number;
  /** A code job is among what ended: what goes was checked by code, not read off pages. */
  readonly coded: boolean;
  /**
   * The limit it stopped on, or `unbacked`: it finished and the judge kept none of its words. For a
   * browser job that broke off for another reason, that reason, or null when none was given (BR8).
   */
  readonly reason: TaskStopReason | "unbacked" | null;
  /** A picture it made, its card or a store's photo, is still to go. */
  readonly pictures: boolean;
  /**
   * The closest one or two sites it read, with their links, never one that turned a reader away
   * (W9, ruling K12): said in place of the titles of every page it read.
   */
  readonly closest: readonly ClosestPage[];
  /** Its card went with the numbered list under it, so the words need not say it again. */
  readonly cardWithList: boolean;
  /**
   * A code job that ended with none of its words kept held a figure for our check: said in one
   * plain line after what was checked, never as a doubt over all of it (QC3).
   */
  readonly held?: "table" | "figure" | undefined;
  /** What the code job's own checks left out, by label, and whether its rows are proven (OF2). */
  readonly leftOut?: ReturnType<typeof figuresLeftOutOf> | undefined;
  /**
   * The browser's own card of these options (`report_options`, two or more kept, RR2) goes with
   * these words, kept and naming its record (PCM25, PCM30), so they do not list them again (CO-4:
   * the store run repeated a card sent 70 s before).
   */
  readonly cardSent: boolean;
  /**
   * Every worker that finished with nothing kept had nothing it was asked answered (RSA73): the
   * judge's model was down, so they hear the check could not be made, never that nothing held up.
   */
  readonly notChecked?: boolean | undefined;
  /**
   * What a worker that died had kept on a first pass before it was sent back once (RSA73): facts not
   * found wrong then, each said as their best reading after the line that it did not finish.
   */
  readonly before?: readonly string[] | undefined;
}

/**
 * A shopping or research job with nothing that stood (SC12): a worker stopped on a limit with no
 * report, or one that finished and whose claims the judge kept none of. What goes is what code
 * checked, never the claims: the options it kept, checked against their pages as written (RV3), the
 * card and photos drawn from them (CT1), and for a stop the pages it read. Undefined when none of
 * that is on the record, and the ending is said as before.
 */
async function foundSoFar(
  root: TaskRow,
  workers: readonly TaskRow[],
  /** A later try sends the words the first wrote: it needs only the files, not the figures again. */
  withFigures = true,
  /**
   * The set the offer under the result numbers, the going card's own (`resultCardOf`, OFC1): any
   * list the words carry is that set, so a list's "1." is the offer's number 1 (OFC10).
   */
  offered?: KeptOptions
): Promise<FoundSoFar | undefined> {
  const stopped = workers.filter(
    (worker) =>
      (picksJob(worker) || browserJob(worker) || codeJob(worker)) &&
      worker.status === "failed" &&
      worker.stopReason !== null &&
      limitStops.has(worker.stopReason) &&
      worker.judged === null
  );
  // A live cot-shopping run made a card of 2 and a store's photo, the judge kept none
  // of its sentences, and the person got text alone. A browser job "done unsupported" is the same
  // (BR8): a "Do it in a browser" flight ask got the honest line and nothing else.
  const unbacked = workers.filter(
    (worker) =>
      (picksJob(worker) || browserJob(worker) || codeJob(worker)) &&
      worker.status === "done" &&
      worker.judged?.kept.length === 0 &&
      // What nothing read could confirm is said as the answer, with its marker (ANA1).
      worker.judged.hedged.length === 0
  );
  // A browser job that broke off for any other reason still says how far it got (BR8), and a
  // research job what it had read (PR9).
  const brokeOff = workers.filter(
    (worker) =>
      (browserJob(worker) || worker.kind === "research") &&
      worker.status === "failed" &&
      worker.judged === null &&
      !(
        worker.stopReason !== null &&
        (limitStops.has(worker.stopReason) ||
          saysNothing.has(worker.stopReason))
      )
  );
  const limit = stopped[0]?.stopReason ?? undefined;
  if (limit === undefined && unbacked.length === 0 && brokeOff.length === 0) {
    return undefined;
  }
  try {
    const ended = [...stopped, ...unbacked, ...brokeOff];
    const evidences = await Promise.all(
      ended.map(async (worker) => evidenceOfTask(db, worker.id))
    );
    const records = evidences.map((evidence) => foundInRecord(evidence));
    // The options their card was drawn from, never a later, shorter set (XB7), and where an offer
    // goes, the set it numbers: a plain card of an earlier set beside a later set with no file had
    // the words list the later set under the card's offer (OFC10).
    const own = cardOptionsOf(records.map((record) => record.options));
    const options = own === undefined ? undefined : (offered ?? own);
    // A page it read is said for a stop: a finished shopping job's pages were the judge's to
    // weigh. A research job that read pages always says what it read, however it ended (PR9): the
    // live coworking ask answered "nothing I can stand behind" with pages read.
    const pages = records
      .filter((_, at) => at < stopped.length || ended[at]?.kind === "research")
      .flatMap((record) => record.pages)
      .slice(0, 4);
    // Those same pages as the closest one or two sites, by their links (K12). Every refusal on the
    // job's record counts, so a site one worker was turned away from is named by none.
    const refusals = evidences.flat().filter((item) => item.kind === "refused");
    const closest = closestPagesOf([
      ...refusals,
      ...evidences
        .filter(
          (_, at) => at < stopped.length || ended[at]?.kind === "research"
        )
        .flat(),
    ]);
    const coded = ended.filter(codeJob);
    // What will go, read where every send reads it (`stillToGo`): an option's photo the answer's
    // pick holds is no picture that follows (PCM14), so the header never says pictures follow, and a
    // refusal picture is not held back, for a photo that never goes. A coded part's own files are
    // its own as before.
    const made = [
      ...(await stillToGo(root)),
      ...(await unsentFilesOfTasks(
        db,
        coded.flatMap(({ id }) => (id === root.id ? [] : [id]))
      )),
    ];
    // A site's refusal picture is no finding: it goes only where nothing else does (SXS2-P3b-3).
    const images = made.filter(
      (file) =>
        file.kind === "image" && !file.name.startsWith(refusalPictureStart)
    );
    // A code job's tables and documents go after the words, as a finished job's would (RW5).
    const files =
      coded.length === 0
        ? 0
        : made.filter((file) => file.kind !== "image" && file.kind !== "page")
            .length;
    const worked =
      withFigures && coded.length > 0
        ? await checkedFiguresOfCode(root, coded)
        : { lines: [], doubted: false };
    const figures = worked.lines;
    // The browser's card of these options goes with these words (PCM25), so they need not list
    // them again: only where a card still to go names one of its own records. A card whose keep
    // failed, or that OFC2 or OFC6 held, goes nowhere, and the list does (PCM30): no file is no
    // card, whatever an earlier release sent live.
    const cardSent = evidences.some((evidence, at) => {
      const worker = ended[at];
      if (worker === undefined || !browserJob(worker)) return false;
      if ((lastOptions(evidence)?.offers.length ?? 0) < 2) return false;
      const drawnFrom = new Set(
        evidence
          .filter(
            (item) =>
              item.kind === "options" && item.source === "report_options"
          )
          .map(({ id }) => id)
      );
      return images.some(
        (file) =>
          file.name.startsWith("options.") &&
          file.page?.drawnFrom !== undefined &&
          drawnFrom.has(file.page.drawnFrom)
      );
    });
    // A card drawn as the plain picture of before has its heading under it, not the list.
    const cardWithList = images.some(
      (file) =>
        file.name.startsWith("options.") &&
        file.title !== "" &&
        file.title !== options?.heading
    );
    const reached = records.findLast(
      (record) => record.reached !== undefined
    )?.reached;
    if (
      !options &&
      // A page that turned the reader away is nothing found (K12).
      closest.length === 0 &&
      images.length === 0 &&
      reached === undefined &&
      figures.length === 0 &&
      files === 0
    ) {
      return undefined;
    }
    // What a worker that died had kept on its first pass (RSA73): only what a person may read, never
    // a figure our code refused, and never a browser's own finding, as an unconfirmed claim is held.
    const before = (
      await Promise.all(
        brokeOff.map(async (worker, at) => {
          if (worker.stopReason !== "worker_died") return [];
          const evidence =
            evidences[stopped.length + unbacked.length + at] ?? [];
          const kept = await stoodClaimsOf(db, worker.id).catch(
            (cause: unknown) => {
              logFailure("stood claims of a lost job", cause);
              return { claims: [] };
            }
          );
          return personFacingClaims(kept.claims)
            .filter(
              (claim) =>
                !statesARefusedFigure(claim, evidence) &&
                !restsOnTheBrowser(claim, evidence)
            )
            .map(({ text }) => text);
        })
      )
    ).flat();
    return {
      notChecked:
        unbacked.length > 0 &&
        unbacked.every((worker) => worker.judged?.unanswered === true),
      before: [...new Set(before)],
      reason:
        limit ??
        (unbacked.length > 0 ? "unbacked" : (brokeOff[0]?.stopReason ?? null)),
      options,
      pages,
      reached,
      pictures: images.length > 0,
      closest,
      cardWithList,
      cardSent,
      figures,
      figuresDoubted: worked.doubted,
      files,
      coded: coded.length > 0,
      held: figureHeldIn(
        unbacked
          .filter(codeJob)
          .flatMap((worker) => worker.judged?.couldNotCheck ?? [])
      ),
      leftOut: figuresLeftOutOf(
        evidences.flatMap((evidence, at) => {
          const worker = ended[at];
          return worker !== undefined && codeJob(worker) ? evidence : [];
        })
      ),
    };
  } catch (cause) {
    logFailure("task found so far", cause);
    return undefined;
  }
}

/**
 * A job that found nothing to hand over (SXS2-P3b-3): nothing it found stood, and what code checked
 * of it holds no option, picture, figure or file. Pages it only read are no finding.
 */
function foundNothing(found: FoundSoFar | undefined) {
  return (
    found === undefined ||
    (found.options === undefined &&
      !found.pictures &&
      found.figures.length === 0 &&
      found.files === 0)
  );
}

/** The line before what a code job's code worked out and checked (RW5). */
function checkedHeader(copy: TaskCopy, reason: FoundSoFar["reason"]) {
  switch (reason) {
    case "budget":
      return copy.overBudgetChecked;
    case "unbacked":
      return copy.unbackedChecked;
    case "deadline":
    case "steps":
      return copy.overDeadlineChecked;
    default:
      return failureLine(copy, reason);
  }
}

function foundHeader(copy: TaskCopy, reason: FoundSoFar["reason"]) {
  switch (reason) {
    case "budget":
      return copy.overBudgetFound;
    case "unbacked":
      return copy.unbackedFound;
    case "deadline":
    case "steps":
      return copy.overDeadlineFound;
    default:
      // A browser job that broke off says why as before, then how far it got (BR8).
      return failureLine(copy, reason);
  }
}

/**
 * The words for a job with nothing standing that had found something, all code's (SC12): how it
 * ended, the picks it kept as each page wrote them unless their card says so already, or else the
 * pages it read, said as not checked.
 */
/** A code job's files and figures were checked by code, not read off pages (RW5). */
function checkedByCode(found: FoundSoFar) {
  return (
    found.coded &&
    (found.figures.length > 0 || found.files > 0 || found.pictures)
  );
}

/**
 * Only pages were read: no option kept, no picture, no figure, no file and no page the browser got
 * to (W9). Then the words are one honest line and the closest sites (K12), never a list of titles.
 */
function onlyPagesRead(found: FoundSoFar) {
  return (
    !checkedByCode(found) &&
    !found.options &&
    !found.pictures &&
    found.reached === undefined &&
    found.closest.length > 0
  );
}

/**
 * The line naming the closest one or two sites, each as "site (link)" (ruling K12). The founders'
 * bank comparison got "Pages I'd read, not yet checked:" over four titles, cut by "Want the rest?".
 */
function closestLine(
  copy: TaskCopy,
  closest: readonly ClosestPage[],
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
) {
  const [first, second] = closest.map(({ site, url }) => `${site} (${url})`);
  if (first === undefined) return undefined;
  return second === undefined
    ? fixed(copy.closestPage, { site: first })
    : fixed(copy.closestPages, { first, second });
}

/**
 * What a code job left out, after what it checked. A figure our check held is said as that one
 * thing (QC3), by the label its code gave it (OF2), with the reason that is true of it: one our
 * recompute worked out otherwise came out differently (ANA4), one whose rows do not add up says so,
 * and any other could not be checked against our own count (JM1). Where no figure of its own failed,
 * anything else a job that ended unbacked left out is said in one plain line (QZ5, worded as ANA1
 * has it), unless its file goes and our checks proved the rows it came from (OF2): then nothing of
 * what they asked for is left out.
 */
function leftOutLine(
  copy: TaskCopy,
  found: FoundSoFar,
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
) {
  const table = found.held === "table";
  const labels =
    (table ? found.leftOut?.tableLabels : found.leftOut?.labels) ?? [];
  if (found.held !== undefined && labels.length > 0) {
    const brokeTable = new Set(found.leftOut?.tableLabels ?? []);
    const different = new Set(found.leftOut?.differentLabels ?? []);
    const named = (
      group: readonly string[],
      one: string,
      several: string
    ): string[] => {
      const [figure] = group;
      if (figure === undefined) return [];
      return [
        group.length === 1
          ? fixed(one, { figure })
          : fixed(several, {
              count: String(group.length),
              figures: namedFigures(group),
            }),
      ];
    };
    return [
      ...named(
        labels.filter((label) => different.has(label)),
        copy.figureDifferentNamed,
        copy.figuresDifferentNamed
      ),
      ...named(
        labels.filter(
          (label) => brokeTable.has(label) && !different.has(label)
        ),
        copy.figureLeftOutTableNamed,
        copy.figuresLeftOutTableNamed
      ),
      ...named(
        labels.filter(
          (label) => !different.has(label) && !brokeTable.has(label)
        ),
        copy.figureLeftOutNamed,
        copy.figuresLeftOutNamed
      ),
    ];
  }
  if (table) return [fixed(copy.figureLeftOutTable)];
  if (found.held === undefined && found.reason !== "unbacked") return [];
  return found.files > 0 && found.leftOut?.rowsProven === true
    ? []
    : [fixed(copy.answerLeftOut)];
}

function foundSoFarWords(
  copy: TaskCopy,
  found: FoundSoFar,
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
) {
  // What a lost job had found before, after the line that it did not finish (RSA73).
  const foundBefore =
    found.reason === "worker_died" && (found.before?.length ?? 0) > 0
      ? [
          fixed(copy.diedFoundBefore),
          ...(found.before ?? []).map((text) => `• ${text}`),
        ]
      : [];
  if (onlyPagesRead(found)) {
    const closest = closestLine(copy, found.closest, fixed) ?? "";
    // A job that finished with nothing backed says so plainly, and one whose check could not be
    // made says that (RSA73); one that stopped says its real reason, then the closest pages on a
    // line of their own.
    return found.reason === "unbacked"
      ? [
          `${fixed(found.notChecked === true ? copy.noCheckPossible : copy.noSolidAnswer)} ${closest}`,
        ]
      : [fixed(failureLine(copy, found.reason)), ...foundBefore, closest];
  }
  const checked = checkedByCode(found);
  const closest = found.options
    ? undefined
    : closestLine(copy, found.closest, fixed);
  const header = checked
    ? fixed(checkedHeader(copy, found.reason))
    : found.reason === "unbacked" ||
        found.options ||
        found.pictures ||
        found.reached !== undefined
      ? fixed(foundHeader(copy, found.reason))
      : fixed(failureLine(copy, found.reason));
  const heldLine = checked ? leftOutLine(copy, found, fixed) : [];
  return [
    header,
    ...foundBefore,
    ...found.figures,
    ...(found.figuresDoubted === true
      ? [fixed(copy.notDoubleCheckedSome)]
      : []),
    ...heldLine,
    ...(found.options && !found.cardWithList && !found.cardSent
      ? [keptPickList(found.options)]
      : []),
    // The closest sites it read, never their titles (K12).
    ...(closest === undefined ? [] : [closest]),
    // How far the browser got, by the last page it read, as code read it (BR8).
    ...(found.reached === undefined
      ? []
      : [
          fixed(copy.browserReached, {
            page: pagesReadText([found.reached]),
          }),
        ]),
  ];
}

/** What they read: the words, and for a shopping job the bubbles code asAsked them into (SH1). */
interface ResultWords {
  readonly text: string;
  readonly bubbles?: readonly string[] | undefined;
  /** The whole answer in one message (OWN5): never a caption, no bubbles. */
  readonly full?: true | undefined;
  /** Its sources, to follow it as a message of their own, where `sourcesMessage` is on (OWN10). */
  readonly sourcesApart?: string | undefined;
  /** What the shape left out (FRS1): kept on the row for "the rest", never sent with it. */
  readonly overflow?: string | undefined;
  /** What the last bubble offers, as data, so a yes to it runs it in code (CC1). */
  readonly offer?: OpenOffer | undefined;
  /**
   * The whole of it, uncut, where "Want the rest?" ended it (QY4): sent instead where the part cut
   * holds something they asked for, or that cannot be read.
   */
  readonly whole?: string | undefined;
  /** Its "Couldn't confirm" line, which words riding on the job's made document leave out (MG5). */
  readonly gapLine?: string | undefined;
  /**
   * What tells them of a health need they let us keep, with the answer's first line, as the shape
   * was handed it: the words' first lines, whole, which no cut at sending takes (SXR3I-93).
   */
  readonly pinned?: string | undefined;
  /**
   * The link of the pick the words name first, a flight's (W20): the site's own page, which goes
   * whole as a button under them, never as their text and never cut, however long (SXS2-P3-3, C3),
   * and never as a page of ours, so no line says the rest of the answer is behind it (SXS2-P3-7).
   */
  readonly pickLink?:
    | { readonly label: string; readonly url: string }
    | undefined;
}

/** The card of options that went with a job: its rows as they read them, and its offer (CC5, CC6). */
interface ResultCard {
  readonly kind: string;
  /** The set its rows and its offer number (OFC1), which any list in the words is too (OFC10). */
  readonly options: KeptOptions;
  /** The card's numbered rows, empty when no card of two or more goes. */
  readonly rows: readonly string[];
  /** A card of these options goes ahead of the words (`cardOptionsOfResult`), so a line may name it. */
  readonly goes: boolean;
  readonly offer?: OpenOffer | undefined;
}

/**
 * The card a shopping or flight job's answer follows, read off its workers' evidence before it goes:
 * the rows the person reads under it, which the words number their picks by (CC6), and the offer a
 * yes takes, each pick with the page it was read on (CC1). Every card goes with the result as a
 * made file, a flight's too since PCM25: one that was not kept, or was held, is no card (PCM31).
 */
async function resultCardOf(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<ResultCard | undefined> {
  if (!cardKinds.has(root.kind)) return undefined;
  try {
    const records = await Promise.all(
      workers
        .filter(picksJob)
        .map(async (worker) => evidenceOfTask(db, worker.id))
    );
    // The card, its rows, the offer and the kept set all come from the options the card was drawn
    // from, so "number 1" is the card's number 1 (XB7, OFC1).
    const { options, cardGoes } = await cardOptionsOfResult(root, records);
    if (!options) return undefined;
    const drawn = options.offers.length >= 2 && cardGoes;
    return {
      kind: root.kind,
      options,
      goes: cardGoes,
      rows: drawn
        ? keptPickList(options)
            .split("\n")
            .filter((line) => /^\d+\.\s/u.test(line))
        : [],
      // The cap they named goes with the offer, so a yes's stage line can say a total over it (PO2).
      offer: offerFromKept(
        options,
        root.label,
        spendCapIn(root.request)?.written
      ),
    };
  } catch (cause) {
    logFailure("task card", cause);
    return undefined;
  }
}

/**
 * The shape a hand-back is held to (FRS1): the founders' bubbles, and beside a page as many as
 * FRS2 gives it there. The words after a research answer's lead are asked for what this leaves
 * them (SXS1-11), so both read it from here.
 */
function capOfRoom(room: {
  /** A page went ahead with every finding: the words are the answer alone, one bubble (FRS2). */
  readonly page: boolean;
  /**
   * Beside a page, two when they asked for sources or a gap is said (RV-1, RV-10), within the
   * founders' shape. One when left out.
   */
  readonly pageBubbles?: number | undefined;
}) {
  return room.page
    ? {
        ...bubbleCap,
        bubbles: Math.min(bubbleCap.bubbles, room.pageBubbles ?? 1),
      }
    : bubbleCap;
}

/** Where a hand-back's rest is, and what offers it where nothing holds it. */
type HandBackRoom = Parameters<typeof capOfRoom>[0] & {
  readonly held: boolean;
  readonly hint: string;
};

/**
 * A hand-back's bubbles, held to the founders' shape (FRS1): at most two of 30 words, then its one
 * offer or question. What did not fit is on the page, the card or the file when one went (`held`);
 * otherwise "Want the rest?" ends it when nothing else does, and the rest stays on the row.
 */
function inTwoBubbles(
  input: Parameters<typeof packedInTwoBubbles>[0] & {
    /**
     * The composer's one offer of the next step, taken out of its words (`offerAtEnd`; SXS2-4,
     * SXS3-3), for a hand-back with no ending of its own: said last, after the lines code says
     * after the words. Where they run over and nothing holds the rest, "Want the rest?" ends the
     * message as before and the offer goes last in the rest, so a message never ends on two asks
     * and a bare yes takes the one it ends on.
     */
    readonly offer?: string | undefined;
  },
  room: HandBackRoom
): ResultWords {
  const { offer, ...words } = input;
  if (offer === undefined || words.ending !== undefined) {
    return packedInTwoBubbles(words, room);
  }
  const offered = packedInTwoBubbles({ ...words, ending: offer }, room);
  if (offered.overflow === undefined || room.held) return offered;
  const hinted = packedInTwoBubbles(words, room);
  // An offer too long to go beside words that fit without it is not made: no answer is cut for it.
  if (hinted.overflow === undefined) return hinted;
  return {
    ...hinted,
    overflow: `${hinted.overflow} ${offer}`,
    whole: hinted.whole === undefined ? undefined : `${hinted.whole}\n${offer}`,
  };
}

/** The bubbles, as `inTwoBubbles` packs them once its ending is settled. */
function packedInTwoBubbles(
  input: Parameters<typeof shoppingBubbles>[0] &
    Pick<Parameters<typeof handBackBubbles>[0], "holds" | "pinned">,
  room: HandBackRoom
): ResultWords {
  const cap = capOfRoom(room);
  const capped = handBackBubbles({
    ...input,
    cap,
    answerFirst: !room.held,
  });
  // A marker or a press that one bubble beside a page cannot hold beside the answer's first words
  // takes the shape's second bubble, as a gap does there (SXS2-P2-5, SXS2-P2-10).
  if (
    capped.lost === true &&
    room.page &&
    (room.pageBubbles ?? 1) < bubbleCap.bubbles
  ) {
    return packedInTwoBubbles(input, {
      ...room,
      pageBubbles: bubbleCap.bubbles,
    });
  }
  if (capped.overflow === undefined) {
    return { text: capped.bubbles.join("\n"), bubbles: capped.bubbles };
  }
  const hinted = !room.held && input.ending === undefined;
  const bubbles = hinted
    ? handBackBubbles({
        ...input,
        ending: room.hint,
        cap,
        answerFirst: true,
      }).bubbles
    : capped.bubbles;
  // Whole, for when the cut part holds what they asked (QY4). Beside a page, a card or a file too
  // (MW4): a list they asked for is never left to the page, whatever the shape (F2, F3). It is the
  // same pieces packed with no cap, so in the order written, the notes after the answer (MY12):
  // never the bubbles that went and then what the cut held, which put F4's "Couldn't confirm" in
  // the middle of its last sentence.
  const uncut = handBackBubbles({
    ...input,
    cap: { ...cap, bubbles: 1, bubbleWords: Number.MAX_SAFE_INTEGER },
    answerFirst: true,
  });
  return {
    text: bubbles.join("\n"),
    bubbles,
    overflow: capped.overflow,
    // Nothing is held back with no cap, and were it, it would still be said.
    whole: [
      ...uncut.bubbles,
      ...(uncut.overflow === undefined ? [] : [uncut.overflow]),
    ].join("\n"),
  };
}

/** How long a cut hand-back waits to learn whether the cut part was asked for. Past it, it goes whole. */
const askedRestMs = 1200;

/**
 * Whether the part of a hand-back "Want the rest?" would hold back holds something they asked for
 * (QY4), as a plain reply's is read (QA4): against the job's request in their own words, on the
 * decision layer. Late, failed or unread is a yes, so it goes whole rather than hold back an answer
 * they asked for.
 */
async function handBackRestAsked(
  root: TaskRow,
  sent: readonly string[],
  cut: string
): Promise<boolean> {
  try {
    // Worded by the prompt registry as this job reads it now: a registry this process could not
    // read is a failure, and the hand-back goes whole.
    const prompts = await turnPrompts({ market: root.market });
    const questions = askedRestQuestions(prompts);
    const result = await productionComposition.stackFor(root.market).llm.decide(
      {
        route: "judge",
        family: "judge",
        channel: channelIdSchema.safeParse(root.channel).data,
        input: askedRestInput({
          message: root.request.slice(0, 2000),
          sent: sent.join("\n").slice(0, 2000),
          cut: cut.slice(0, 3000),
        }),
        questions,
        oneJudgment: questions,
        promptCacheKey: askedRestCacheKey(prompts),
      },
      {
        market: root.market,
        signal: AbortSignal.timeout(askedRestMs),
        correlationHash: root.subjectHash,
        trace: { traceId: root.traceId, artifactSet: prompts.set },
      }
    );
    return readAskedRest(result.answers, askedRestLine(prompts)) !== "extra";
  } catch (cause) {
    logFailure("hand-back asked rest", cause);
    return true;
  }
}

/** Their kept words for a need, each in quotes and ending as a sentence, as the save asked them. */
function quotedNeeds(needs: readonly string[]) {
  return needs
    .map((need) => `"${/[.!?]$/u.test(need) ? need : `${need}.`}"`)
    .join(" ");
}

/**
 * What of a hand-back tells them of a health need they let us keep, kept in the message itself under
 * the answer's first line, whole, where no cut takes it (decision SXR3I-93): each line the decision
 * layer reads as telling them of one, among the answer's lines and our lines for what could not be
 * confirmed of their ask (each gap of theirs, not only the first, and even where a file holds them),
 * and, for a need that bears on what they asked that no line tells, our fixed line naming it in
 * their saved words. Read only where they let us keep such a need. Where their memory cannot be
 * read, what could not be confirmed of their ask is kept, as a need's would be. In a group's chat
 * our line never names their need (KH5). Undefined where nothing is kept: the hand-back is shaped
 * as before.
 *
 * Cause: on e2e-memory's allergy scenario, beside a refused site and the double-check marker, the
 * founders' shape kept the pick's line and the two notes and sent "I couldn't find out: Peanut
 * cross-contact cannot be ruled out." and the "Peanut allergy" part to the page sent as a file,
 * while the asked-rest reading took that cut as extra detail (gate 3, and the triage's rerun 2).
 */
async function toldOfNeeds(input: {
  readonly root: TaskRow;
  readonly request: string;
  /** The answer as the shape is handed it: its lead, the words composed after it, its doubts. */
  readonly answer: string;
  /** Our lines for what could not be confirmed of their ask that the answer does not say. */
  readonly gaps: readonly string[];
  /** The answer's own line for what could not be confirmed of their ask, beside its pick (CY4). */
  readonly leadGap?: string | undefined;
  /** Our fixed line for the needs that bear and that no line tells, their words filled in. */
  readonly unconfirmed: (needs: string) => string;
}): Promise<
  | {
      readonly pinned: string;
      readonly answer: string;
      readonly gapsTaken: ReadonlySet<string>;
      /** The lines kept under the first: our line for a need no line tells, then each (OWN26). */
      readonly lines: readonly string[];
    }
  | undefined
> {
  const lines = input.answer
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [first, ...after] = lines;
  const needs = await keptHealthNeeds(input.root);
  if (needs?.length === 0) return undefined;
  // Our lines first, as the worker is told to put a need's gap first: the reading is asked about so
  // many lines at most, in this order, the answer's first line ahead of them.
  const candidates = [...input.gaps, ...after];
  const asked = [...(first === undefined ? [] : [first]), ...candidates];
  const read =
    needs === undefined
      ? undefined
      : await needLinesReading(input.root, input.request, needs, asked);
  const offset = first === undefined ? 0 : 1;
  // The answer's first line goes first in any case, and is kept whole where it tells of a need: the
  // shape holds only its first sentence ahead of the notes.
  const firstTells = first !== undefined && read?.pinned.has(0) === true;
  const keptLines = [
    ...new Set(
      read === undefined
        ? candidates.filter(
            (line) => input.gaps.includes(line) || line === input.leadGap
          )
        : candidates.filter((_, at) => read.pinned.has(at + offset))
    ),
  ].filter((line) => line !== first);
  // Their kept words are never put in a group's chat, nor in one nobody can place, where others
  // read them (KH5): there only the job's own lines are kept, as they were going anyway.
  const named = (read?.unsaid ?? []).flatMap((at) => {
    const need = needs?.[at];
    return need === undefined ? [] : [need];
  });
  const unsaid =
    named.length > 0 && (await heldAsGroup(input.root.conversationId))
      ? []
      : named;
  if (!firstTells && keptLines.length === 0 && unsaid.length === 0) {
    return undefined;
  }
  const taken = new Set(keptLines);
  const under = [
    ...(unsaid.length === 0 ? [] : [input.unconfirmed(quotedNeeds(unsaid))]),
    ...keptLines,
  ];
  return {
    pinned: [...(first === undefined ? [] : [first]), ...under].join("\n"),
    answer: after.filter((line) => !taken.has(line)).join("\n"),
    gapsTaken: new Set(input.gaps.filter((gap) => taken.has(gap))),
    lines: under,
  };
}

/** The lines `answerWords` hands back to lead the words it makes (RSA110, RSA115). */
interface AnswerLeads {
  /** What the page a booking stopped at holds, and where it stopped. */
  booking?: string;
  /** How many lines of the written work the answer carries were left out for want of backing. */
  writtenCut?: number;
  /** What it wrote for them was held back whole, and why (`JudgedResult.writtenHeld`). */
  writtenHeld?: WrittenHeldWhy;
  /** Lines of the written work it carries went with no reading of the decision layer (RSA119). */
  writtenUnchecked?: true;
}

/** What `answerWords` takes, past the lines it hands back to lead it. */
type AnswerArgs =
  Parameters<typeof answerWords> extends [unknown, ...infer Rest]
    ? Rest
    : never;

/**
 * The whole of what they get to read, led by what the answer owes them first (decisions RSA108,
 * RSA110): what the page a booking stopped at holds, then, where they named how many things they
 * wanted and the answer gives fewer, that it does and what would get the rest. Each is said only on
 * what code read (the worker's record of the page, as the screen passed it) or the decision
 * layer's clear reading; where either is unread, the answer goes as it was.
 */
async function resultWords(
  ...args: AnswerArgs
): Promise<ResultWords | undefined> {
  const first: AnswerLeads = {};
  const words = await answerWords(first, ...args);
  if (words === undefined) return undefined;
  const [, root] = args;
  const counted = await countReading(root, words.whole ?? words.text);
  const owed =
    counted !== undefined ||
    first.writtenCut !== undefined ||
    first.writtenHeld !== undefined ||
    first.writtenUnchecked !== undefined;
  const prompts = owed
    ? await (async () => turnPrompts({ market: root.market }))().catch(
        (cause: unknown) => {
          logFailure("answer first lines", cause);
          return undefined;
        }
      )
    : undefined;
  const fewer =
    counted === undefined || prompts === undefined
      ? undefined
      : foundFewerWords(prompts, counted)?.text;
  traceMetric("answer.count_short", 1, {
    market: root.market,
    outcome: fewer === undefined ? "none" : "short",
  });
  // Written work held back whole, a line of it left out, and lines of it nothing could check, each
  // said once (RSA112, RSA115, RSA117, RSA119): never dropped unsaid, never said as checked.
  const writtenNotes =
    prompts === undefined
      ? []
      : [
          ...(first.writtenHeld === undefined
            ? []
            : [writtenHeldWords(prompts, first.writtenHeld).text]),
          ...(first.writtenCut === undefined
            ? []
            : [writtenCutWords(prompts, first.writtenCut).text]),
          ...(first.writtenUnchecked === undefined
            ? []
            : [writtenUncheckedWords(prompts).text]),
        ];
  return withFirstLines(
    words,
    [first.booking, fewer, ...writtenNotes].filter((line) => line !== undefined)
  );
}

/** The words with lines ahead of them, kept whole on every try as their first lines (SXR3I-94). */
function withFirstLines(
  words: ResultWords,
  lines: readonly string[]
): ResultWords {
  if (lines.length === 0) return words;
  const head = lines.join("\n");
  const led = (text: string) => (text === "" ? head : `${head}\n${text}`);
  const [firstBubble, ...rest] = words.bubbles ?? [];
  return {
    ...words,
    text: led(words.text),
    bubbles:
      firstBubble === undefined ? words.bubbles : [led(firstBubble), ...rest],
    whole: words.whole === undefined ? undefined : led(words.whole),
    pinned: led(words.pinned ?? ""),
  };
}

/**
 * What the page a booking stopped at shows of it (decision RSA110), from the worker's record of
 * the page as the screen passed it (`bookingShownOfWorkers`, RSA127), screened once more before it
 * is said, with the line of where it stopped and what is left after it: undefined where the
 * registry cannot be read, and the stage is then said where it always was.
 */
async function bookingShownLine(
  root: TaskRow,
  shown: BookingShown,
  stage: string
) {
  const held = [
    ...(shown.place === undefined ? [] : [shown.place]),
    ...(shown.slot === undefined ? [] : [shown.slot.join(" · ")]),
  ];
  if (held.length === 0) return undefined;
  // The page's own words, as the browser's record keeps them, said only as the screen passed them.
  const passed = await pageWordsPassed(root, held.join(", "));
  if (passed === undefined) return undefined;
  try {
    const prompts = await turnPrompts({ market: root.market });
    return `${bookingShownWords(prompts, passed).text} ${stage}`;
  } catch (cause) {
    logFailure("booking shown", cause);
    return undefined;
  }
}

/** The whole of what they get to read, in fixed words wherever a model did not write it. */
async function answerWords(
  /** Where it says the line that leads the words: what a booking's page holds (RSA110). */
  first: AnswerLeads,
  plane: ControlPlane,
  root: TaskRow,
  givenWorkers: readonly TaskRow[],
  withFile: boolean,
  /** Where the detail is: a page's link, or the line saying a file follows. */
  fileLine?: string,
  found?: FoundSoFar,
  /** The card of options that went with it, its rows and its offer, when one did (CC5, CC6). */
  card?: ResultCard,
  /** The detail went ahead as a page's card and pictures, with its link on buttons (PR9). */
  withPage = false,
  /** A worker pressed something that commits them: no line offers to do it again (TF12, TF17). */
  pressed = false,
  /** Its file was held back for another message's words: the fixed line that says so (SXS2-P1-6). */
  fileHeld?: string,
  /** It is one plan of parts, as its errand said before the root's end took the plan (SXS2-P3b-1). */
  planned = false,
  /** A deep dive's or a research answer's mode: the whole message (OWN5). */
  mode: AnswerMode = "short",
  /** Each worker's evidence, read once for the delivery (OWN2, OWN5). */
  evidenceOf?: ReadonlyMap<string, readonly EvidenceItem[]>,
  /**
   * The documents its workers made themselves (RSA40 to RSA44): the one line said of them, where
   * one is owed, and whether one goes after the words.
   */
  made: {
    readonly line?: string | undefined;
    readonly goes: boolean;
    /** One of them was held, whole (RSA101). */
    readonly held?: boolean | undefined;
    /**
     * Their checks, for what stood of a worker's document to stand in for findings that were all
     * promises of a file that does not go (RSA106), as for one with no words of its own (RSA44).
     */
    readonly checks?: readonly MadeDocumentCheck[] | undefined;
    /** Every file that goes with or after the words, and every one held, by name (RSA121). */
    readonly files?: FilesSaid | undefined;
  } = { goes: false }
): Promise<ResultWords | undefined> {
  // Said with the answer, or with the line that nothing stood, and never cut for room: the answer
  // is cut shorter for it, as for a press or the marker (SXS2-P2-10).
  const madeLine = made.line === undefined ? [] : [made.line];
  // A document the job made was held, or ours was held for another message's words, and no file
  // goes with or after these words (RSA101): ours, the one its worker made, or a code job's kept
  // files. Then no sentence a model wrote may say one is here or sent. A research answer's page is
  // a link on the words, no file (RSA102): journey 1 of 6 December opened "Here's a short PDF with
  // the transfer research." beside its page while the PDF was held, the reading never asked.
  // Where another file goes beside the one held, the reading is handed which goes and which was
  // held, so a sentence promising the held one is dropped all the same (RSA121): the hotels journey
  // of 6 December opened "Here's the spreadsheet and a draft email" while the spreadsheet was held
  // and only the answer's PDF went, since this was asked only where nothing went.
  const noDocument =
    (made.held === true || fileHeld !== undefined) &&
    !(withFile && !withPage) &&
    !made.goes &&
    (found?.files ?? 0) === 0 &&
    // The file they asked for, made by us beside the page, goes (CMD12): the reading is handed which.
    (made.files?.sent.length ?? 0) === 0;
  const filesSaid: FilesSaid | undefined = noDocument
    ? { sent: [], held: made.files?.held ?? [] }
    : (made.held === true || fileHeld !== undefined) &&
        (made.files?.sent.length ?? 0) > 0
      ? made.files
      : undefined;
  // A file held: a finding saying it is here is read as the composer's words are, and its
  // sentence dropped (RSA102, RSA121).
  const workers =
    filesSaid !== undefined
      ? await standInForPromises(
          root,
          givenWorkers,
          await findingsWithoutFileHere(
            root,
            givenWorkers,
            filesSaid,
            evidenceOf
          ),
          made.checks ?? [],
          filesSaid,
          evidenceOf
        )
      : givenWorkers;
  const madeHeld = madeLine.map((note) => ({ note, cut: true as const }));
  const label = root.label;
  const fixed = (
    template: string,
    values: Readonly<Record<string, string>> = {}
  ) => fillName(plane, fill(template, { label, ...values }));
  const said = workers.filter(
    (worker) =>
      !(worker.stopReason !== null && saysNothing.has(worker.stopReason))
  );
  if (said.length === 0) return undefined;
  const outcomes = await stagesOf(said);
  const copy = withNoRedoOffer(plane.copy.tasks, pressed);
  const judged = said.flatMap((worker) => worker.judged ?? []);
  // A line left out of written work it carries, and written work held back whole, are said once
  // (RSA112, RSA115), never dropped unsaid. Not on a code job's or a card's answer, which carries
  // no written work.
  if (!cardKinds.has(root.kind) && root.kind !== codeKind) {
    const cut = judged.reduce(
      (sum, result) =>
        sum +
        (result.lead?.written ?? []).reduce(
          (lines, piece) => lines + (piece.cut ?? 0),
          0
        ),
      0
    );
    if (cut > 0) first.writtenCut = cut;
    if (
      judged.some((result) =>
        (result.lead?.written ?? []).some((piece) => (piece.unchecked ?? 0) > 0)
      )
    ) {
      first.writtenUnchecked = true;
    }
    const held = judged.flatMap((result) =>
      result.writtenHeld === undefined ? [] : [result.writtenHeld]
    );
    if (held.length > 0) {
      first.writtenHeld = held.includes("steered")
        ? "steered"
        : held.includes("unchecked")
          ? "unchecked"
          : held.includes("unread")
            ? "unread"
            : "unbacked";
    }
  }
  // One part after another, so a short message that can hold only the first few holds each part.
  const kept = interleaved(judged.map((result) => result.kept));
  // What nothing read could confirm and nothing found wrong is said too, with one marker (ANA1).
  const unconfirmed = interleaved(judged.map((result) => result.hedged));
  const answered = kept.length + unconfirmed.length;
  const failed = said.find((worker) => worker.status === "failed");
  // A worker that stopped on its limit with what it had so far says so in one clause (ANA1).
  const stoppedEarly = said.some(
    (worker) =>
      worker.status === "failed" &&
      worker.stopReason !== null &&
      limitStops.has(worker.stopReason) &&
      worker.judged !== null &&
      worker.judged.kept.length + worker.judged.hedged.length > 0
  )
    ? [fixed(copy.stoppedEarly)]
    : [];
  const ends = await browserEndsOf(said);
  // A pick taken up from a card: its price there, for a total that turns out another (XB8).
  const rootEvidence = await evidenceOfTask(db, root.id).catch(
    (): readonly EvidenceItem[] => []
  );
  const pass = offerPassIn(rootEvidence);
  const cardPrice = pass?.price;
  // The most they said they would pay: in this job's own words, or kept with the offer a yes took.
  // A plan's is only one their words put on the whole: a cap of one part's is never the plan's
  // (decision SXS2-P3b-7).
  const cap = planned
    ? planCapIn(root.request)
    : (spendCapIn(root.request) ?? spendCapOf(pass?.cap));
  // Their yes was to take it to the step before payment, and it never got into the cart: where it
  // stopped, said in fixed words, and the one thing it needs asked (XD12), never only its price.
  const short = await shortOfCartOf(root, said, rootEvidence, pass);
  // How far a browser got is said only where they asked to book or buy, or said yes to our offer
  // (FRS3): on a look-only ask it is the browser's own progress, never their answer, and the
  // cofounder's meeting-spots answer carried "Stopped at the details form ..., nothing booked".
  const askedToTransact = pass !== undefined || asksToTransact(root.request);
  // A booking that stopped at its details or review page leads with what that page holds, and
  // where it stopped, so they see what they would confirm (decision RSA110): the founder's
  // restaurant ask of 6 December reached a checkout page and said neither the place, the date, the
  // time nor the party size. Only on their ask to book or buy, from the worker's record of that
  // page as the screen passed it, never the stage row, which keeps what it kept (RSA127).
  const shownStage = askedToTransact
    ? outcomes.find(
        (stage) => stage.stage === "details" || stage.stage === "review"
      )
    : undefined;
  const shownBooking =
    shownStage === undefined
      ? undefined
      : await bookingShownOfWorkers(said, shownStage);
  const shownStageLine =
    shownStage === undefined || shownBooking === undefined
      ? undefined
      : stageLine(copy, shownStage, fixed, cardPrice, cap, ends.cartLink);
  if (shownBooking !== undefined && shownStageLine !== undefined) {
    first.booking = await bookingShownLine(root, shownBooking, shownStageLine);
  }
  // A press that commits them is no progress of the browser's: it is said whatever they asked, so
  // they check before anything is tried again (VC1, NL2, decision TF1), and know one the site
  // confirmed went through (TF17). Unsaid on a look-only ask, a died job offered to start again
  // over an order that may have gone through, and one that had gone through was never said.
  const stages = [
    ...(short ? [fixed(copy.passShortOfCart, { site: short.site })] : []),
    ...outcomes
      .filter(
        (stage) =>
          (askedToTransact ||
            stage.stage === "unconfirmed" ||
            stage.stage === "confirmed") &&
          // Said once, leading the words (RSA110).
          !(stage === shownStage && first.booking !== undefined)
      )
      .flatMap(
        (stage) =>
          stageLine(copy, stage, fixed, cardPrice, cap, ends.cartLink) ?? []
      ),
  ];
  const shopping = root.kind === "shopping";
  // A shopping or flight answer is asAsked: the card, a line, the offer (CC5).
  const cardKind = cardKinds.has(root.kind);
  // Every kind's answer is as short (FRS1): held to the shape, then its question or offer if it has
  // one. The live yes-run's browser answer went as four bubbles (CC5), research's ran to 6 to 10
  // after its page (PR9), and the cofounder's meeting-spots answer was one bubble of 118 words.
  // Where the rest is: the page, the card or the file, when one went.
  const room = {
    held: withPage || withFile || (card?.rows.length ?? 0) > 0,
    hint: plane.copy.overflowHint,
    page: withPage,
  };
  const capped = (input: Parameters<typeof inTwoBubbles>[0]) =>
    inTwoBubbles(input, room);
  // The one offer, naming the store and the number a plain yes takes; a yes runs it in code (CC1).
  // Only with a pick to take, and not once the job itself got past the search: the live flight
  // run with no card still ended on "take number 1", and one that reached the review page offered
  // to take it there again.
  const offerOpen =
    card?.offer !== undefined &&
    outcomes.every(({ stage }) => stage === "search");
  const offerLine =
    cardKind && offerOpen
      ? offerWords(copy, root.kind, card.offer, fixed)
      : undefined;
  // What did not finish is said as a clause naming it, never as a line of its own (CC3). A plan's
  // part is named by its own label, in their words (SXS2-P3b-1).
  const plan = planned;
  const notCovered =
    said.length > 1
      ? said
          .filter((worker) => worker.status === "failed")
          .map((worker) =>
            plan ? worker.label : partInWords(worker.assignment)
          )
          .filter((part) => part !== "")
          .slice(0, 2)
          .map((part) => fixed(copy.partNotCovered, { part }))
      : [];
  // One plan of parts answers once, its total worked out by code from the row each part kept and
  // what each price is for, or why there is none, ahead of the words, then each part's pick
  // (SXS2-P3b-1, SXS2-P3b-2, SXS2-P3b-7).
  const planRead = plan
    ? await planReadOf(root, workers).catch((cause: unknown) => {
        logFailure("plan total", cause);
        return undefined;
      })
    : undefined;
  const planLines =
    planRead === undefined
      ? []
      : planLinesOf(root, planSumOf(root, planRead), copy, fixed);
  // The offer goes on the message as data only where it is what the message ends on (CC1).
  const offered = (words: ResultWords, ending: string | undefined) =>
    ending !== undefined && ending === offerLine && card?.offer
      ? { ...words, offer: card.offer }
      : words;
  // The stores they named, each said in one line whatever came of it (SXSY3-4).
  const named = shopping
    ? await namedStoresOfWorkers(root, said).catch((cause: unknown) => {
        logFailure("task named stores", cause);
        return undefined;
      })
    : undefined;
  // A store that would not be read is said plainly with its link, once (SH4): every one they
  // named, and two more at most (SXSY3-4).
  const refusedStores = await refusedStoresOfWorkers(said);
  const refused = refusedStoreLines(
    copy,
    refusedStores,
    fixed,
    new Set(named?.named)
  );
  const storeSites = new Set(refusedStores.map(({ site }) => site));
  const pickSites = (card?.offer?.picks ?? []).flatMap(({ link }) => {
    try {
      return [readSiteOf(new URL(link).hostname)];
    } catch {
      return [];
    }
  });
  // The fine print is said in fixed words, like the stage, and the composed message is told not
  // to repeat or contradict it (FP1). Only for a site the answer names (the round-2 diagnosis's
  // y3 fold-in, SXSF-10): a pick on its card, a store where the browser's stage is said, or a page
  // a fact it says stands on. The acceptance run's 37 said a store's fine print beside an answer
  // that named no store at all.
  const answerSites = await sitesAnswerNames(
    said,
    [...kept, ...unconfirmed],
    [
      ...pickSites,
      ...outcomes
        .filter(
          (stage) =>
            askedToTransact ||
            stage.stage === "unconfirmed" ||
            stage.stage === "confirmed"
        )
        .map(({ merchant }) => readSiteOf(merchant)),
    ]
  );
  const finePrint = finePrintLines(
    copy,
    (await finePrintsOfWorkers(said)).filter(({ site }) =>
      answerSites.has(readSiteOf(site))
    ),
    fixed,
    storeSites
  );
  // A site that would not let the browser in is said in fixed words with its link (MS10), once:
  // a store already said as refusing the reader is not said again.
  const browserRefusedSites = (await refusedOfWorkers(said)).filter(
    ({ site }) => !storeSites.has(site)
  );
  const browserRefused = browserRefusedSites.map(({ site, url }) =>
    fixed(copy.siteRefused, { site, url })
  );
  // The stores it could not use, and why, in one line from each store job's end (SH-13).
  const missedStores = shopping
    ? await missedStoresOfWorkers(
        copy,
        said,
        new Set([...storeSites, ...pickSites])
      )
    : undefined;
  const missed = missedStores?.line;
  // A store they named that nothing above says and no page of which was read: one line naming
  // them, so none they asked about goes unsaid (SXSY3-4; run 12's Amazon India).
  const sayingSites = new Set([
    ...storeSites,
    ...pickSites,
    ...(missedStores?.sites ?? []),
    ...browserRefusedSites.map(({ site }) => site),
    ...(named?.read ?? []),
  ]);
  const unreached = unreachedStoresLine(
    (named?.named ?? []).filter((site) => !sayingSites.has(site)),
    copy
  );
  // What it did not press and why it stopped, in fixed words from code's record (CO-4): a press the
  // content screen held, and a site a budget kept the browser from, whose limit it was.
  const stopped = [
    ...(ends.held === undefined
      ? []
      : [
          fixed(
            ends.held.reason === "attack_found"
              ? copy.pressHeldAttack
              : copy.pressHeldUnread,
            { button: ends.held.button, site: ends.held.site }
          ),
        ]),
    ...ends.paced
      .filter(({ site }) => !storeSites.has(site))
      .map(({ site, url, by, minutes }) =>
        by === "site"
          ? fixed(copy.sitePaced, {
              site,
              url,
              minutes:
                minutes === 1 ? "a minute" : `${String(minutes)} minutes`,
            })
          : fixed(copy.sitePacedByUs, { site, url })
      ),
    // A next step on a site nothing on the job's page led to, with its link (BW30): never the
    // bare "This job stays on …" the worker was told.
    ...ends.elsewhere
      .filter(({ site }) => !storeSites.has(site) && !sayingSites.has(site))
      .map(({ site, url }) => fixed(copy.siteElsewhere, { site, url })),
  ];
  // What it pressed, what it did not, and why it stopped lead what it found (CO-4).
  const leads = [...stages, ...stopped];
  const settled = [
    ...leads,
    ...finePrint,
    ...refused,
    ...browserRefused,
    ...(missed === undefined ? [] : [missed]),
    ...(unreached === undefined ? [] : [unreached]),
  ];
  const placeholders = judged.some((result) => result.placeholders === true)
    ? [fixed(copy.placeholders)]
    : [];
  const question =
    judged.flatMap((result) => result.question ?? [])[0] ??
    (short?.needsPin === true
      ? fixed(copy.passNeedsPin, { site: short.site })
      : undefined);
  // What their own records said where nothing answered (OWN8), only what code knows: the one step
  // their connection lacks or needs again, or, where the job was judged, the read and that nothing
  // in it matched or could be stood behind; never "a link or file to work from" there. A job that
  // broke before it was judged keeps its failure line and its offer to try again.
  const evidence = evidenceOf ?? (await evidenceByWorker(said));
  const recordsReads = said
    .filter((worker) => worker.kind === connectorKind)
    .flatMap((worker) => recordsReadsIn(evidence.get(worker.id) ?? []));
  const judgedAny = judged.some((result) => result.honest) || judged.length > 0;
  // Where their own calendar or mail was read and every claim made of it was cut, what our code
  // read is said item by item (ORL1), after the one step a part of their connection needs, never
  // the honest line's "couldn't back up" or its ask for a link or a file.
  const ownLines =
    answered === 0 && judgedAny
      ? await ownLinesOf(root, said, evidence)
      : undefined;
  const recordsLine =
    answered !== 0
      ? undefined
      : ownLines === undefined
        ? honestFromRecords(plane, root.request, recordsReads, judgedAny)
        : [recordsStepLine(plane, root.request, recordsReads), ownLines]
            .filter((line) => line !== undefined)
            .join("\n");
  // The rest of their ask that went unanswered is said beside the records' line, never dropped:
  // of "what did my team say on Teams, is the deck in my OneDrive, and Tom's number in my Outlook
  // contacts?", the contacts' step alone left two asks with no word (OWN77).
  const askedAndUnfound = gapsToSay(
    judged.flatMap((result) => result.couldNotCheck)
  );
  // A job whose code worked over their own files asks for no link or file to work from (RPL32).
  const honestLine = said.some(codeJob) ? copy.honestCode : copy.honest;
  const recordsHonest =
    recordsLine === undefined || askedAndUnfound.length === 0
      ? recordsLine
      : [
          recordsLine,
          fixed(copy.couldNotConfirm, {
            items: askedAndUnfound.slice(0, 3).join("; "),
          }),
        ].join("\n");
  // What it wrote for them where no claim stood leads the honest line about the findings, settled
  // as any written piece is (RSA120): a draft handed back beside findings that all failed arrives.
  const writtenFirst =
    answered === 0 && !cardKinds.has(root.kind) && root.kind !== codeKind
      ? jobLeadForMessage(
          judged.map((result) =>
            result.lead?.written === undefined
              ? undefined
              : { written: result.lead.written }
          ),
          leadWordsOf(plane),
          []
        ).lines
      : [];
  const afterWritten = (why: string) =>
    writtenFirst.length === 0
      ? why
      : [...writtenFirst, ...(why === "" ? [] : ["", why])].join("\n");
  if (answered === 0 && found && onlyPagesRead(found)) {
    // Only pages read: the one honest line and the closest sites, and nothing after it to open
    // (W9, ruling K12). What it pressed or why it stopped still leads (CO-4); a site that turned
    // the reader away is never named beside it.
    return inTwoBubbles(
      {
        why: afterWritten(
          [...leads, ...foundSoFarWords(copy, found, fixed)].join("\n")
        ),
        notes: [...madeLine, ...placeholders, ...notCovered],
        holds: madeHeld.length === 0 ? undefined : madeHeld,
      },
      { ...room, held: true }
    );
  }
  if (answered === 0 && found) {
    // Stopped on a limit with something found: that, in code's words, and the card before it (SC12).
    const offer = found.options ? offerLine : undefined;
    const words = foundSoFarWords(copy, found, fixed);
    // A flight's pick and its price lead (W20), its link a button under the words (SXS2-P3-3);
    // then the press, the stop and its reason: on the store run of 2026-11-20 the press line went
    // behind "Want the rest?" (CO-4).
    const pickFirst = flightPickLine(copy, root.kind, card, card?.offer, fixed);
    const handed = offered(
      capped({
        why: afterWritten(
          [
            ...planLines,
            // With no card going, the words' own list says number 1 and its price, so the line is
            // not said twice and the list keeps its room; its link still goes as the button (PCM31).
            ...(pickFirst === undefined || card?.goes !== true
              ? []
              : [pickFirst.line]),
            ...leads,
            ...words,
          ].join("\n")
        ),
        notes: [
          ...settled.slice(leads.length),
          ...madeLine,
          ...placeholders,
          ...notCovered,
        ],
        holds:
          madeHeld.length === 0
            ? undefined
            : [
                ...settled.slice(leads.length).map((note) => ({ note })),
                ...madeHeld,
              ],
        ending: offer,
      }),
      offer
    );
    return pickFirst === undefined
      ? handed
      : { ...handed, pickLink: pickFirst.link };
  }
  if (answered === 0) {
    // With no stage to say how far it got, they hear first that nothing could be stood behind. A
    // shopping job whose stores are said below asks them for no link or file: run 12 found both
    // stores' pages and still asked for one (SXSY3-4).
    const storesSaid =
      shopping &&
      (refused.length > 0 || missed !== undefined || unreached !== undefined);
    // It says store by store where it looked (the round-2 diagnosis's y3 fold-in): the shops whose
    // pages it read, beside the lines that say each one that refused it, was out of stock or was
    // never got to. The acceptance run's 37 asked for "a link or file to work from" instead.
    const missedSites = new Set(missedStores?.sites);
    const tried = shopping
      ? triedStoresLine(
          [...(named?.read ?? [])].filter(
            (site) =>
              hasShopName(site) &&
              !storeSites.has(site) &&
              !missedSites.has(site)
          ),
          copy
        )
      : undefined;
    const honest =
      stages.length === 0 && first.booking === undefined
        ? [
            tried === undefined
              ? storesSaid
                ? fixed(copy.honestStores)
                : (recordsHonest ?? fixed(honestLine))
              : fixed(tried),
          ]
        : [];
    // Where a booking got to is said plainly, from code, whatever could not be stood behind (VC2).
    if (settled.length > 0 || first.booking !== undefined) {
      // A shopping job with nothing kept and no card still answers in two bubbles at most (SH5):
      // the shopping check of 2026-11-08 split the honest line, a heads-up said twice, a store
      // not checked and a returns line into five.
      const ending = question ?? (card?.offer ? offerLine : undefined);
      return offered(
        capped({
          why: afterWritten(honest.join("\n")),
          notes: [...settled, ...madeLine, ...placeholders, ...notCovered],
          holds:
            madeHeld.length === 0
              ? undefined
              : [...settled.map((note) => ({ note })), ...madeHeld],
          ending,
        }),
        ending
      );
    }
    // A job that broke says so, with its offer to try again, wherever it looked.
    const judgedSome = judgedAny;
    const ending = !judgedSome
      ? (recordsHonest ?? fixed(failureLine(copy, failed?.stopReason ?? null)))
      : tried === undefined
        ? (recordsHonest ?? fixed(honestLine))
        : fixed(tried);
    return capped({
      why: afterWritten(ending),
      notes: madeLine,
      holds: madeHeld.length === 0 ? undefined : madeHeld,
    });
  }
  // What a person reads was settled when each worker ended (VB2): the judged claims and gaps with
  // nothing about our tools, ids, stand-ins or stand-in links, and no held-back browser finding.
  // Filtered again here for a row written before that.
  // Our own figures check's line is about the check, never a gap in what they asked (OJ-2).
  const gapsSaid = personFacingGaps(
    judged.flatMap((result) => result.couldNotCheck)
  );
  // The gaps said, as the page and every made file say them (CNX1).
  const gaps = gapsToSay(gapsSaid);
  // A figure the check held is said, in plain words, whatever else is (OG6).
  const held = figureHeldIn(gapsSaid);
  const figureLeft =
    held === undefined
      ? []
      : [
          fixed(
            held === "table" ? copy.figureLeftOutTable : copy.figureLeftOut
          ),
        ];
  // A product search ends on one offer, the step before payment, never a payment (SC4). What the
  // worker could not settle is its first gap alone, for every kind (FRS1): a live cot-shopping run's
  // list of eleven ran to six bubbles. What it found that nothing read could confirm is no gap: it
  // is said with the rest, and one marker says so (ANA1).
  const unsettled = gaps.slice(0, 1);
  // Of two asks in one message, this answers only its own (decision ER7).
  const answering = await requestForAnswer(root);
  const doubted = personFacingClaims(unconfirmed);
  const checked = personFacingClaims(kept);
  // A file lists what could not be confirmed, so the message need not. Beside a page (which is
  // made as a file too) the first gap is said: the page's one bubble read "isn't established by
  // these findings" and never said what it could not open (RV-10, acceptance test 5).
  // A code job whose made document carries these words as its caption leaves this line out there,
  // and only there (MG5, MW5): what could not be confirmed is on its page and in its file. Words
  // that go alone, the document after them or never, keep it.
  const couldNotConfirm =
    unsettled.length > 0 && (!withFile || withPage)
      ? [fixed(copy.couldNotConfirm, { items: unsettled.join("; ") })]
      : [];
  // The worker's pick, parts and comparison lead, in the page's own words (RPK1 to RPK6). What could
  // not be confirmed of their ask goes right under the pick, or under the line that none is named,
  // with a file beside it too: a caveat of theirs, such as a restaurant's allergy policy not found,
  // is never put behind "Want the rest?" by the pick's own doubts, nor left to the file (CY4).
  const {
    lines: lead,
    placed: gapLeads,
    stood: leadStood,
    named: leadNamed,
    pickHeld,
  } = cardKind || root.kind === codeKind
    ? { lines: [], placed: false, stood: [], named: false, pickHeld: false }
    : planRead !== undefined
      ? // A plan's lead is its money's lines and each part's own pick (SXS2-P3b-7).
        planLeadOf(planRead, planLines, leadWordsOf(plane), copy, fixed)
      : jobLeadForMessage(
          judged.map((result) => result.lead),
          leadWordsOf(plane),
          unsettled.length === 0
            ? []
            : [
                `${fixed(copy.couldNotConfirm, {
                  items: unsettled.join("; "),
                }).replace(/[.!?]$/u, "")}.`,
              ]
        );
  // A deep dive or a research answer is the whole message (OWN5): rendered by
  // code from what stood, code's own lines kept, and never "Want the rest?". A plan with a card's
  // part keeps its own lines and cards (`answerModeOf`). Everyday chat and short hand-backs keep the
  // founders' shape (FRS1). A plan's parts go in its own order.
  if (mode === "full") {
    const full = await fullWords({
      plane,
      root,
      withoutFilePromise:
        filesSaid === undefined
          ? undefined
          : (text) => withoutFileHere(root, root.request, text, filesSaid),
      // A part they stopped is left out of the words, and its opener with it (RPL4).
      partStopped: workers.some((worker) => worker.stopReason === "asked"),
      workers:
        planRead === undefined
          ? said
          : planRead
              .map(({ worker }) => worker)
              .filter((worker) => said.includes(worker)),
      planned,
      evidence,
      gap: unsettled[0],
      notes: [
        ...settled,
        ...figureLeft,
        ...placeholders,
        ...(judged.some((result) => result.marked)
          ? [fixed(copy.unchecked)]
          : []),
        ...stoppedEarly,
        ...notCovered,
        // The document an ask that needs detail gets follows the message, which says so (OWN50).
        ...(withFile && !withPage
          ? [fileLine ?? fillName(plane, plane.copy.files.resultFile)]
          : []),
        ...(fileHeld === undefined ? [] : [fileHeld]),
        ...madeLine,
      ],
      withPage,
      // The document they get holds what the message has no room for: ours, or the one its
      // worker made, whose statements these are (RSA44).
      withDocument: (withFile && !withPage) || made.goes,
      // A kept health need's lines lead the whole message too, under its first line and whole, read
      // as the founders' shape reads its own (SXR3I-93, OWN26): the message's lines, and each gap of
      // their ask it does not say, so a second or third gap that tells of one is never left out.
      pin: (lines, gapSaid) =>
        toldOfNeeds({
          root,
          request: answering,
          answer: lines.join("\n"),
          gaps: gaps
            .slice(gapSaid === undefined ? 0 : 1, 3)
            .map((gap) => fixed(copy.couldNotConfirm, { items: gap })),
          leadGap: gapSaid,
          unconfirmed: (needs) => fixed(copy.needUnconfirmed, { needs }),
        }),
    });
    if (full !== undefined) return full;
  }
  // What stood is composed; what nothing read could confirm follows it in the same answer, after
  // its marker, so a person can tell which part is which (ANA1, AZ3). Beside a page it is composed
  // with the rest and marked once at the end, as before. A lead no longer goes alone beside a file
  // or a page: what is past it is composed after it, under these same markers (SXS1-4).
  const leadText = lead.join("\n");
  // What of each such fact the lead leaves unsaid: it says one by its first sentence alone, so the
  // rest is past the lead, said after it with its own marker or, beside a page, under the one at
  // the end, and never handed on bare: a second sentence's "Delivery adds A$9 a week" went out
  // unmarked (ANA1, the step's cold check SXS1-10). A first 40 letters found in the lead counted
  // all of it as said.
  const unsaidOf = new Map(
    doubted.map((claim) => [claim, unsaidByLead(claim.text, leadText)])
  );
  const pastLead = (claim: WorkerClaim) => unsaidOf.get(claim) ?? claim.text;
  const doubtedAfter =
    checked.length > 0 && !withPage
      ? doubted.filter((claim) => pastLead(claim) !== "")
      : [];
  const shown = [
    ...checked,
    ...doubted.filter((claim) => !doubtedAfter.includes(claim)),
  ];
  const [onlyDoubt] = doubtedAfter;
  const doubtLines =
    onlyDoubt === undefined
      ? []
      : doubtedAfter.length === 1
        ? [fixed(copy.pickDoubt, { doubt: pastLead(onlyDoubt) })]
        : [
            fixed(copy.partsDoubt),
            ...doubtedAfter.map((claim) => `• ${pastLead(claim)}`),
          ];
  const marked = judged.some((result) => result.marked)
    ? [fixed(copy.unchecked)]
    : [];
  // One marker for what nothing read could confirm (ANA1): for what is said past the lead, and
  // never twice: a fact the lead says beside its pick or part carries its own, a fact said after
  // the lead on a line of its own carries its own, and the line that nobody could check any of it
  // says it already. The table's rows are no longer said in the message (SXS1-4): a fact a row
  // rests on is said like any other, so JC1's own marker for the rows went with them.
  const doubtedPastLead = doubted.some(
    (claim) => !doubtedAfter.includes(claim) && pastLead(claim) !== ""
  );
  const notDoubleChecked =
    marked.length === 0 && doubtedPastLead
      ? [
          fixed(
            kept.length === 0
              ? copy.notDoubleCheckedAll
              : copy.notDoubleCheckedSome
          ),
        ]
      : [];
  // That one marker stays whenever the shape cuts notes, after the lines code says whatever else is
  // and ahead of the gap and the file's lines, and the room beside a page is two bubbles for it as
  // for a gap (decisions SXS2-P2-5, SXS2-P2-10): among the notes, the acceptance run's invoice answer
  // (39) lost "I couldn't double-check" to the gap line, and its one finding went bare beside its
  // page; chosen ahead of every note, it sent a press nothing confirmed to the overflow instead.
  const [marker] = [...marked, ...notDoubleChecked];
  // The fixed lines said after the answer, in their order, each settled before the answer is
  // composed; only the offer's clause, which reads the answer, is added after (F69).
  const notes = [
    ...settled,
    ...(gapLeads ? [] : couldNotConfirm),
    ...figureLeft,
    ...placeholders,
    ...marked,
    ...notDoubleChecked,
    ...stoppedEarly,
    ...notCovered,
    ...(withFile && !withPage
      ? [fileLine ?? fillName(plane, plane.copy.files.resultFile)]
      : []),
    ...(fileHeld === undefined ? [] : [fileHeld]),
    ...madeLine,
  ];
  // Beside a page, a second bubble for the sources they asked for or the gap (RV-1, RV-10).
  const handBackRoom = {
    ...room,
    pageBubbles: bubblesBesidePage({
      request: answering,
      gap: couldNotConfirm.length > 0,
    }),
  };
  // The words may end on one offer only where nothing of code's ends the message: no question of
  // the job's, and no card, whose offer code says (SXS2-4).
  const mayOffer = question === undefined && card === undefined && !shopping;
  const composedWhy = await composed(
    root,
    shown,
    answering,
    withFile,
    settled,
    shopping,
    card,
    withPage,
    // Sources are those of what stood: a page that did not back a claim is never cited for it.
    await sourcesOfWorkers(said, checked),
    { lines: lead, stood: leadStood, named: leadNamed, pickHeld },
    // Beside a page or a file, the words after a lead are asked for the room this shape leaves
    // them, with what is said after them: a doubt on a line of its own, the notes and the one
    // question, the only ending a hand-back with a lead takes (SXS1-11).
    withPage || withFile
      ? {
          after: doubtLines,
          notes: [
            ...(offerFiguresHedged([...lead, ...doubtLines].join("\n"))
              ? []
              : [copy.offerNotVerified]),
            ...notes,
          ],
          ending: question,
          cap: capOfRoom(handBackRoom),
        }
      : undefined,
    undefined,
    undefined,
    mayOffer,
    filesSaid
  );
  // Its offer comes out of the words, to be said last, after the doubts and the notes code says
  // after them, and never before an offer of the rest (SXS3-3).
  const { said: composedSaid, offer: composedOffer } = mayOffer
    ? offerAtEnd(composedWhy)
    : { said: composedWhy, offer: undefined };
  const why = [composedSaid, ...doubtLines].join("\n");
  // The findings as they stood can give an offer figure bare: then the clause goes after (F69).
  const offerHedge = offerFiguresHedged(why) ? [] : [copy.offerNotVerified];
  // What was not covered is said as what it was, in one clause folded into the why: a part that
  // failed, by name, or the gap the worker named. A judge's reading of the claims alone as
  // partial names nothing, so nothing is said for it: "That doesn't cover everything you asked."
  // went out as its own bubble on the founders' runs and never goes again (CC3). The offer takes
  // the pick the words lead with (CC1).
  // Never a pick the answer itself calls out of stock (XB7).
  const led = offerOpen
    ? availableIn(ledBy(card.offer, why), [
        why,
        ...kept.map(({ text }) => text),
      ])
    : undefined;
  const ending =
    question ?? (led ? offerWords(copy, root.kind, led, fixed) : undefined);
  // A flight's pick and its price lead, by code, whatever the composed line says (W20), and its
  // link goes under the words as a button (SXS2-P3-3).
  const pickFirst = flightPickLine(
    copy,
    root.kind,
    card,
    led ?? (card?.offer ? ledBy(card.offer, why) : undefined),
    fixed
  );
  // An offer of a number with no card going (its keep failed, or it was held): the words carry the
  // numbered list the number counts in, as a stopped job's do (PCM31). The live send covered a card
  // whose keep failed until PCM25.
  const listNoCard =
    led !== undefined &&
    ending !== question &&
    card !== undefined &&
    !card.goes &&
    card.options.offers.length >= 2
      ? [keptPickList(card.options)]
      : [];
  // A plan's money lines lead its lead, which the words carry on from (SXS2-P3b-7).
  const answerText = [
    ...(pickFirst === undefined ? [] : [pickFirst.line]),
    why,
    ...listNoCard,
  ].join("\n");
  // What tells them of a health need they let us keep goes under the answer's first line, whole,
  // ahead of the shape, which holds the rest (SXR3I-93). Our lines for what could not be confirmed of
  // their ask are read with the answer's: the first where no line of the lead says it (CY4), whether
  // or not a file holds it, and the two after it, which the message otherwise never says (FRS1).
  const told = await toldOfNeeds({
    root,
    request: answering,
    answer: answerText,
    gaps: gaps
      .slice(gapLeads ? 1 : 0, 3)
      .map((gap) => fixed(copy.couldNotConfirm, { items: gap })),
    leadGap: gapLeads
      ? `${fixed(copy.couldNotConfirm, {
          items: unsettled.join("; "),
        }).replace(/[.!?]$/u, "")}.`
      : undefined,
    unconfirmed: (needs) => fixed(copy.needUnconfirmed, { needs }),
  });
  const notTaken = (list: readonly string[]) =>
    told === undefined
      ? list
      : list.filter((note) => !told.gapsTaken.has(note));
  const words = inTwoBubbles(
    {
      why: told?.answer ?? answerText,
      pinned: told?.pinned,
      notes: notTaken([...offerHedge, ...notes]),
      ending,
      offer: composedOffer,
      // Kept first where the shape cuts notes, in this order: every line that went ahead of the
      // marker before step P2 but the gap, a press, a stage, the fine print and a figure left out
      // among them (TF1, TF17, FP1, OG6), then the marker, ahead of the gap and the file's lines.
      // What it pressed, did not press or stopped on, and the marker, have the answer cut shorter
      // for them (SXS2-P2-10): a press nothing confirmed is said whatever they asked.
      holds: [
        ...offerHedge.map((note) => ({ note })),
        ...leads.map((note) => ({ note, cut: true as const })),
        ...settled.slice(leads.length).map((note) => ({ note })),
        ...figureLeft.map((note) => ({ note })),
        ...placeholders.map((note) => ({ note })),
        ...(marker === undefined ? [] : [{ note: marker, cut: true as const }]),
        // Why their document was held, or that not all of it was double-checked (RSA42, RSA44).
        ...madeHeld,
      ],
    },
    handBackRoom
  );
  // A gap that tells of a health need of theirs stays in the words a document carries (SXR3I-94).
  const [ownGap] = couldNotConfirm;
  const gapLine =
    gapLeads || (ownGap !== undefined && told?.gapsTaken.has(ownGap) === true)
      ? undefined
      : ownGap;
  const pickLink = pickFirst?.link;
  const pinned = told?.pinned;
  return ending !== undefined && ending !== question && led
    ? { ...words, offer: led, gapLine, pickLink, pinned }
    : { ...words, gapLine, pickLink, pinned };
}

/**
 * A flight answer's first line, by code from its card (W20, decision KJ3): the option a yes takes,
 * by its number on the card and its price, never called a pick or checked (KX10), and its link,
 * which goes under the words as a button (SXS2-P3-3). A flight answer once led
 * with "No qualifying flight ... no proof" over a fare it had found. Undefined for any other kind,
 * or with no pick that shows a price and a link.
 */
function flightPickLine(
  copy: TaskCopy,
  kind: string,
  /** The card it was read from: "on the card" only where that card goes (PCM31). */
  card: ResultCard | undefined,
  offer: OpenOffer | undefined,
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
) {
  if (kind !== "flight" || offer === undefined) return undefined;
  const pick = offer.picks.find(({ number }) => number === offer.pick);
  if (pick?.price === undefined) return undefined;
  let site = pick.site;
  try {
    site = siteOf(new URL(pick.link).hostname);
  } catch {
    // The card's own name for where it was read stands.
  }
  // Its link, whatever its length, goes whole as a button under the words, never cut to fit them
  // (SXS2-P3-3, C3): the acceptance run's was cut to its path and opened an empty search (28).
  return {
    line: fixed(
      card?.goes === true ? copy.flightPickFirst : copy.flightPickNoCard,
      {
        number: String(pick.number),
        title: pick.title,
        price: pick.price,
        site,
      }
    ),
    link: { label: fixed(copy.pickOpen, { site }), url: pick.link },
  };
}

/** A price as a card shows it: whole amounts without ".00", and any real cents kept. */
function shownPrice(price: {
  readonly amountMinor: number;
  readonly currency: string;
}) {
  return priceText(price).replace(/[.,]00(?=\D*$)/u, "");
}

/** "A", "A and B", "A, B and C". */
function listedNames(names: readonly string[]) {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** One part of a plan as it ended, beside the worker it is, for its lead and its total. */
interface PlanRead {
  readonly worker: TaskRow;
  readonly part: PlanPart;
}

/**
 * The number on a part's card its own kept words lead with ("#2 Akasa Air ..."), where one is named
 * and no other kept claim leads with another: a flight part names its pick so, in a claim
 * (`flightAssignment`'s third step), as a flight job's answer does (`ledBy`, decision SXS2-P3b-7).
 */
function numberLedBy(worker: TaskRow, options: KeptOptions | undefined) {
  if (options === undefined) return undefined;
  const offer = offerFromKept(options, worker.label);
  if (offer === undefined) return undefined;
  const led = new Set(
    (worker.judged?.kept ?? []).flatMap(
      ({ text }) => leadNumberIn(offer, text) ?? []
    )
  );
  const [only] = led;
  return led.size === 1 ? only : undefined;
}

/**
 * One plan's parts as they ended, in the order the plan gave them, as its errand's steps keep them
 * (decision SXS2-P3b-1): each part's kind, whether it finished, the options its card was drawn
 * from, and its pick, by the name its answer settled or the number its own words lead with.
 */
async function planReadOf(
  root: TaskRow,
  workers: readonly TaskRow[]
): Promise<readonly PlanRead[]> {
  const errand = await errandOfSource(db, { kind: "job", sourceId: root.id });
  const steps =
    errand === undefined ? [] : await stepsOfErrands(db, [errand.id]);
  const placeOf = new Map(
    steps.flatMap((step) =>
      step.taskId === null ? [] : [[step.taskId, step.place] as const]
    )
  );
  const ordered = workers.toSorted(
    (one, other) =>
      (placeOf.get(one.id) ?? Number.MAX_SAFE_INTEGER) -
      (placeOf.get(other.id) ?? Number.MAX_SAFE_INTEGER)
  );
  return Promise.all(
    ordered.map(async (worker): Promise<PlanRead> => {
      const { options } = foundInRecord(await evidenceOfTask(db, worker.id));
      const pick = worker.judged?.lead?.pick;
      return {
        worker,
        part: {
          label: worker.label,
          kind: worker.kind,
          finished: worker.status === "done",
          options,
          pickName:
            pick === undefined || pick === "unsettled"
              ? undefined
              : pick.choice,
          // Where its judge found nothing to back a pick, none is counted as one (SXS2-P3b-7).
          pickNumber:
            pick === "unsettled" ? undefined : numberLedBy(worker, options),
        },
      };
    })
  );
}

/** The plan's total, worked out by code from what each part kept and their own words (SXS2-P3b-7). */
function planSumOf(root: TaskRow, read: readonly PlanRead[]) {
  return planSum(
    read.map(({ part }) => part),
    { people: partyIn(root.request), nights: nightsIn(root.request) }
  );
}

/**
 * One plan's lines about its money (decisions SXS2-P3b-1 and SXS2-P3b-7): the total of the option
 * each part's answer settled or its words led with, else its card's first said as that, each price
 * worked out for the whole of what it is for from the page's own words and its working shown, with
 * any taxes a page said are extra named as not in it; then any option over a cap of theirs, and the
 * total over a cap their words put on the whole. Or the one line that says, truly, why there is no
 * total. Nothing where there is no total to give: fewer than two parts make one. Fixed words of
 * ours, never a model's.
 */
function planLinesOf(
  root: TaskRow,
  sum: PlanSum,
  copy: TaskCopy,
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
): readonly string[] {
  if (sum.outcome === "nothing") return [];
  const over = sum.picks
    .filter((pick) => pick.overBudget)
    .map((pick) => fixed(copy.planOverBudget, { title: pick.title }));
  if (sum.outcome === "none") {
    const named = listedNames(sum.parts);
    const why = {
      open: copy.planNoTotalOpen,
      unpriced: copy.planNoTotalUnpriced,
      currency: copy.planNoTotalCurrency,
      unread: copy.planNoTotalBasis,
      nights: copy.planNoTotalNights,
      people: copy.planNoTotalPeople,
      nightOrStay: copy.planNoTotalNightOrStay,
      counts: copy.planNoTotalCounts,
    }[sum.why];
    return [fixed(why, { parts: named }), ...over];
  }
  const working = sum.picks
    .map((pick) =>
      pick.factors.length === 0
        ? shownPrice(pick.whole)
        : fixed(copy.planTimes, {
            price: shownPrice(pick.price),
            count: pick.factors
              .map(({ count, unit }) =>
                fixed(unit === "night" ? copy.planNights : copy.planPeople, {
                  count: String(count),
                })
              )
              .join(" × "),
          })
    )
    .join(" + ");
  // An option that is no part's pick is said as its card's first, never as a pick (SXS2-P3b-7).
  const picks = sum.picks.every(({ picked }) => !picked)
    ? fixed(copy.planFirsts, {
        picks: listedNames(sum.picks.map(({ title }) => title)),
      })
    : listedNames(
        sum.picks.map(({ title, picked }) =>
          picked ? title : fixed(copy.planFirstOnCard, { title })
        )
      );
  const taxed = sum.picks
    .filter(({ taxesExtra }) => taxesExtra)
    .map(({ title }) => title);
  const total =
    taxed.length === 0
      ? fixed(copy.planTotal, {
          picks,
          total: shownPrice(sum.total),
          working,
        })
      : fixed(copy.planTotalBeforeTaxes, {
          picks,
          total: shownPrice(sum.total),
          working,
          taxed: listedNames(taxed),
        });
  // Only a cap their words put on the whole is the total's: a cap of one part's never is.
  const cap = planCapIn(root.request);
  const overCap =
    cap !== undefined &&
    cap.currency === sum.total.currency &&
    sum.total.amountMinor > cap.minor
      ? [fixed(copy.planTotalOverCap, { cap: cap.written })]
      : [];
  return [total, ...over, ...overCap];
}

/**
 * One plan's lead, part by part in the plan's order (decision SXS2-P3b-7): the lines about its
 * money first, then each part's own pick in its label, and why, as its answer settled it, or that
 * none is named; or, where its words lead with an option by its number on its card, that option, as
 * a flight's is said (KX10). Two parts' picks are never one pick of the job's: `leadOfJob` dropped
 * them all, and a total named options with no why. Where no part names one, the words after it are
 * told to name none either, so no model picks one beside the total (`pickHeld`).
 */
function planLeadOf(
  read: readonly PlanRead[],
  moneyLines: readonly string[],
  words: ReturnType<typeof leadWordsOf>,
  copy: TaskCopy,
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
) {
  const each = read.map(({ worker, part }) => {
    const lead = worker.judged?.lead;
    const own = jobLeadForMessage(
      [lead],
      {
        ...words,
        pickLead: fill(copy.planPickLead, { part: part.label }),
        pickUnsettled: fill(copy.planPickUnsettled, { part: part.label }),
      },
      []
    );
    const offer =
      part.options === undefined || part.pickNumber === undefined
        ? undefined
        : offerFromKept(part.options, part.label);
    const onCard =
      own.named || lead?.pick === "unsettled" || offer === undefined
        ? undefined
        : offer.picks.find(({ number }) => number === part.pickNumber);
    const cardLine =
      onCard?.price === undefined
        ? []
        : [
            fixed(copy.planPickOnCard, {
              part: part.label,
              number: String(onCard.number),
              title: onCard.title,
              price: onCard.price,
            }),
          ];
    return {
      lines: [...cardLine, ...own.lines],
      stood: [...cardLine, ...own.stood],
      named: own.named || cardLine.length > 0,
      pickHeld: own.pickHeld,
    };
  });
  const lines = [...moneyLines, ...each.flatMap(({ lines: own }) => own)];
  const named = each.some((part) => part.named);
  return {
    lines,
    // Code's own sums from the kept rows stand, as each part's lines that stood do (CZ1).
    stood: [...moneyLines, ...each.flatMap(({ stood }) => stood)],
    named,
    placed: false,
    pickHeld: !named || each.some((part) => part.pickHeld),
  };
}

/**
 * The one offer after a card, in fixed words with the store and the number a plain yes takes
 * (CC1, CC5). Without a kept offer, the card's first and "the store".
 */
function offerWords(
  copy: TaskCopy,
  kind: string,
  offer: OpenOffer | undefined,
  fixed: (template: string, values?: Readonly<Record<string, string>>) => string
) {
  const pick = offer?.picks.find(({ number }) => number === offer.pick);
  const values = {
    store: pick?.site ?? "the store",
    number: String(pick?.number ?? 1),
  };
  return fixed(
    kind === "flight" ? copy.flightOffer : copy.shoppingOffer,
    values
  );
}

/** A task with parts takes its ending from them. One with none has had its ending already. */
async function settleRoot(root: TaskRow, workers: readonly TaskRow[]) {
  if (!isOpenTask(root.status)) return root;
  const statuses = new Set<TaskStatus>(workers.map(({ status }) => status));
  const to: "done" | "failed" | "cancelled" = statuses.has("done")
    ? "done"
    : statuses.has("failed")
      ? "failed"
      : "cancelled";
  const now = Date.now();
  // A root with parts is `running`, so this goes by way of judging to reach `done`.
  if (to === "done") {
    await moveTask(db, { taskId: root.id, to: "judging", now });
  }
  const moved = await moveTask(db, {
    taskId: root.id,
    to,
    now,
    stopReason:
      workers.find(({ stopReason }) => stopReason)?.stopReason ?? undefined,
    verdict: workers.find(({ verdict }) => verdict)?.verdict ?? undefined,
  });
  if (moved) noteTaskEnded(moved);
  return moved ?? root;
}

type ResultRow = NonNullable<Awaited<ReturnType<typeof resultMessageOf>>>;

/** The row a result's tries share, as the policy reads it: closed fields only (RW1). */
function rowState(row: ResultRow): ResultRowState {
  const attempt = row.attempt;
  const failure = attempt?.failure;
  const takenAt = row.createdAt.getTime();
  return {
    status: row.status,
    takenAt,
    // A row from before RW1 has no record at all, and nothing says it never reached the provider.
    stampedAt:
      attempt === null
        ? takenAt
        : attempt.at === undefined
          ? undefined
          : Date.parse(attempt.at),
    tries: attempt?.tries ?? 1,
    resends: attempt?.resends ?? 0,
    failure:
      failure === undefined
        ? undefined
        : {
            transient: failure.transient,
            resendable: failure.resendable,
            at: Date.parse(failure.at),
            retryAt:
              failure.retryAt === undefined
                ? undefined
                : Date.parse(failure.retryAt),
          },
  };
}

/** Each try at a result, counted by how it went: codes only (`result.send`, RW1). */
function countTry(root: TaskRow, row: ResultRow | undefined) {
  const failure = row?.attempt?.failure;
  if (row?.status === "sent") {
    traceMetric("result.send", 1, {
      market: root.market,
      outcome: "sent",
      class: "ok",
      channel: root.channel,
    });
  } else if (row?.status === "failed" && failure !== undefined) {
    traceMetric("result.send", 1, {
      market: root.market,
      outcome: failure.landing,
      class: failure.class,
      channel: root.channel,
    });
  }
}

/** What comes after a try that did not land, by the row it left: a time to try again, or the end. */
async function afterRefusal(
  root: TaskRow,
  row: ResultRow | undefined,
  now: number
) {
  if (!row) return "over" as const;
  if (row.status === "sent") return "landed" as const;
  const endedAt = (await earliestEndOfTree(db, root.id))?.getTime() ?? now;
  const next = nextResultTry(rowState(row), { now, endedAt });
  if (next.action === "landed") return "over" as const;
  if (next.action === "stop") {
    if (next.why === "lost") {
      traceMetric("result.lost", 1, {
        market: root.market,
        channel: root.channel,
      });
    }
    return "over" as const;
  }
  // Never straight back in: a try that just failed waits a minute at least.
  const at = next.action === "wait" ? next.until : now + 60_000;
  await releaseTaskDelivery(db, {
    rootId: root.id,
    at: new Date(Math.max(at, now + 1000)),
  });
  return "later" as const;
}

/**
 * Tell them, once everything this job started has ended. A hold on a send comes back at its time,
 * from the sweep, and the send has its own key, so whichever replica gets there says it once.
 *
 * A try that did not land leaves its row `failed`, with how it failed and what of it landed, and the
 * root's delivery lease moves to the next try's time (OR-RESULTS-ONCE, decisions RW1 to RW3). Each
 * try reads the person's reach again, and a later try sends only what is owed, in the words already
 * on the row, with no second composing. Only after the last try is it given up, and counted lost.
 */
/**
 * How many of `body`'s first lines hold every word of `pinned`, the lines that tell them of a health
 * need they let us keep (SXR3I-94), which lead it. Every line of it where none do, so nothing of it
 * is cut to fit (fail closed). Undefined with nothing pinned.
 */
function pinnedLineCount(body: string, pinned: string | undefined) {
  if (pinned === undefined) return undefined;
  // Cleaned as the shape cleaned them when it packed them (a citation or a link's tracking dropped).
  const cleaned = piecesOf(pinned, Number.MAX_SAFE_INTEGER)
    .map(({ text }) => text)
    .join("\n");
  const lines = body.split("\n");
  for (let count = 1; count <= lines.length; count += 1) {
    if (wordsHeldBy(lines.slice(0, count).join("\n"), cleaned)) return count;
  }
  return lines.length;
}

export async function deliverIfFinished(rootId: string): Promise<void> {
  if (!(await isTreeFinished(db, rootId))) return;
  const claimed = await claimTaskDelivery(db, {
    rootId,
    leaseMs: deliveryLeaseMs,
    now: Date.now(),
  });
  if (!claimed) return;
  await withTrace({ traceId: claimed.traceId }, async () => {
    try {
      const ended = await workersOfTask(db, rootId);
      // Whether it is one plan of parts is its errand's to say, read before the root's end takes
      // the errand's plan with it (SXS2-P3b-1).
      const planned =
        (await Promise.resolve()
          .then(() => planKindsOfJob(db, rootId))
          .catch(() => undefined)) !== undefined;
      const root = await settleRoot(claimed, ended);
      // A worker stopped on a limit with pages read answers from them once (OJ-3). A later try
      // has its words on the row already, and the call is not made again.
      const prior = await resultMessageOf(db, {
        conversationId: root.conversationId,
        idempotencyKey: `${proactiveKeyPrefix}result:${root.id}`,
      });
      const handed =
        prior === undefined ? await withHandBacksAtLimit(root, ended) : ended;
      // A comparison planned as a grid leads with its tables and its pick across options, put
      // together once every option's worker has ended (SXSY2-7, SXSY2-8), and kept on the rows so
      // the photo filter and a later try read the same pick (JN1).
      const led =
        prior === undefined ? await keptGridLead(root, handed) : handed;
      // A leg of a chain hands what it found to its chain, which says only what is new (8A, CH5).
      // Whatever cannot be read here is said as any job's result: they never miss an answer.
      const leg = await chainTakesLeg(root, led).catch((cause: unknown) => {
        logFailure("chain leg", cause);
        return "not_chain" as const;
      });
      if (leg === "taken") {
        await markTaskDelivered(db, { rootId, now: Date.now() });
        await retireWorkers(led.filter(({ sessionId }) => sessionId !== null));
        tickSoon();
        return;
      }
      // A second look's ending is taken by its source's state, decided once while its evidence is
      // here, and never said as a result of its own (SLK7, SLK10).
      if (isSecondLookOrigin(root.originTurnKey)) {
        await concludeSecondLook(root, led);
        await markTaskDelivered(db, { rootId, now: Date.now() });
        await retireWorkers(led.filter(({ sessionId }) => sessionId !== null));
        tickSoon();
        return;
      }
      const { plane } = await productionComposition.source.effective();
      const key = `result:${root.id}`;
      const rowKey = `${proactiveKeyPrefix}${key}`;
      // A later try reads first whether it goes at all: one that waits or stops says nothing more,
      // and puts nothing to the judge again (RSA43).
      const triedAt = Date.now();
      const next =
        prior === undefined
          ? undefined
          : nextResultTry(rowState(prior), {
              now: triedAt,
              endedAt:
                (await earliestEndOfTree(db, root.id))?.getTime() ?? triedAt,
            });
      if (next?.action === "wait") {
        await releaseTaskDelivery(db, { rootId, at: new Date(next.until) });
        return;
      }
      if (next?.action === "stop") {
        if (next.why === "lost") {
          traceMetric("result.lost", 1, {
            market: root.market,
            channel: root.channel,
          });
        }
        await markTaskDelivered(db, { rootId, now: Date.now() });
        await retireWorkers(led.filter(({ sessionId }) => sessionId !== null));
        tickSoon();
        return;
      }
      // The documents its workers made themselves, each put to the judge as what it says, against
      // what the job read (RSA40, RSA41): the live research job of 2026-12-04 made its document and
      // it never went, as nothing the worker said stood; and one went unjudged whenever anything
      // did. A document goes only where nothing in it was found wrong; one a check found wrong, or
      // none could be made of, is held, and the words say why (RSA42, RSA43). Where the job's own
      // words came to nothing, what stood of its document is the answer (RSA44). A check that
      // could not be read holds every one of them: none goes unjudged.
      const checked = await checkedMadeDocuments(root, led).catch(
        (cause: unknown) => {
          logFailure("made documents", cause);
          return undefined;
        }
      );
      // A try before this one that said a document was held keeps it held, whatever a second
      // check would say now: the words that went said so.
      const heldBefore =
        prior !== undefined &&
        [
          plane.copy.files.madeDocumentHeld,
          plane.copy.files.madeDocumentHeldContradicted,
          plane.copy.files.madeDocumentHeldSteered,
          plane.copy.files.madeDocumentHeldUnproven,
          plane.copy.files.madeDocumentHeldUnread,
          plane.copy.files.madeDocumentHeldCopiesSteering,
          plane.copy.files.madeDocumentNotChecked,
          plane.copy.files.madeDocumentsSomeHeld,
          plane.copy.files.madeDocumentsSomeNotChecked,
        ].some((line) => saidIn(prior.body, fillName(plane, line)));
      // A document cut only for parts that rested on a page that tried to steer it is made again
      // without them, and the one it made never goes (RSA97); one that cannot be is held whole.
      const remade =
        checked === undefined || heldBefore
          ? undefined
          : await remadeWithout(root, checked, plane).catch(
              (cause: unknown) => {
                logFailure("made documents again", cause);
                return { checks: checked.map(heldWhole), replaced: [] };
              }
            );
      const madeChecks = heldBefore
        ? checked?.map(heldWhole)
        : (remade?.checks ?? checked);
      // How many parts of each made document were cut, by reason, and whether it went made again
      // or was held whole (RSA102): codes and counts, never its words.
      for (const check of madeChecks ?? []) {
        const counted = new Map<DocumentHeldWhy, number>();
        for (const { why } of check.found.cut ?? []) {
          counted.set(why, (counted.get(why) ?? 0) + 1);
        }
        for (const [why, count] of counted) {
          traceMetric("result.document_cut", count, {
            market: root.market,
            id: why,
            outcome: check.found.verdict === "trimmed" ? "trimmed" : "held",
          });
        }
      }
      const goingChecks = heldBefore
        ? []
        : (madeChecks ?? []).filter(documentGoes);
      const heldDocuments = (madeChecks ?? [])
        .filter((check) => !goingChecks.includes(check))
        .flatMap((check) => check.files);
      const documentsUnread = madeChecks === undefined;
      // That check could not be read (RSA43, RSA102): whether a worker wrote down a document it
      // made, from their own records, so the person is told one was held and no word promises it;
      // unknown where those cannot be read either, and then no word promises one, and no line says
      // one was made.
      const unreadMade = documentsUnread ? await documentsMadeBy(led) : false;
      const workers = withDocumentsSaid(
        led,
        heldBefore ? [] : (madeChecks ?? [])
      );
      // Their deliverable stood in for words that came to nothing: what their own words left is
      // what any file of ours would be made of (RSA44).
      const documentSaid = workers.some((worker, at) => worker !== led[at]);
      const documentLine =
        madeChecks === undefined
          ? unreadMade === true
            ? fillName(plane, plane.copy.files.madeDocumentNotChecked)
            : undefined
          : madeDocumentLine(plane, madeChecks);
      // An answer to say: what stood, or what nothing read could confirm, said with its marker (ANA1).
      const stood = workers.some(
        (worker) =>
          (worker.judged?.kept.length ?? 0) +
            (worker.judged?.hedged.length ?? 0) >
          0
      );
      // A tick on what they asked, once it is done and said (decision WV6).
      const done =
        root.status === "done" &&
        stood &&
        !workers.some(
          (worker) =>
            worker.judged?.incomplete === true ||
            worker.judged?.question !== undefined
        )
          ? { request: root.request }
          : undefined;
      // A try before this one left its row (read above): what it still owes goes, in its own
      // words (RW1).
      // Nothing stood, and what code checked of what it found still goes (SC12, RW5). A later try
      // has its words already, so it reads only which files and pictures are still to go.
      // A first try reads the card's rows and the offer a yes takes (CC1, CC6) ahead of it, since a
      // card no record backs is held there (OFC2): read after, the words of what was found would
      // count the held card as going and leave out the numbered list the offer numbers (OFC7). The
      // set that offer numbers is handed on, so any list the words carry is the same set (OFC10).
      const resultCard =
        prior === undefined ? await resultCardOf(root, workers) : undefined;
      const found = stood
        ? undefined
        : await foundSoFar(
            root,
            workers,
            prior === undefined,
            resultCard?.options
          );
      // Documents follow the words where anything stood, or a code job's kept ones (RW5), never one
      // its check held, and none while the check could not be read (RSA42, RSA43).
      const documentsMayGo =
        (stood || (found?.files ?? 0) > 0) &&
        heldDocuments.length === 0 &&
        !documentsUnread;
      // A research answer's page goes after its words, at most two bubbles, as one card with no
      // pictures of its content (W24, ruling R5): the founders' LLC research went as a card and
      // three pictures of it ahead of the words. Its photos still lead, as every kind's pictures
      // and page do (SC4).
      // A code job's "How I got this" page goes the same way, after its words, as its one card
      // (OS-2): S03 and S04 sent the page's card and pictures of its workings ahead of the answer.
      // So does every other kind's page (the round-2 diagnosis's x3 fold-in, SXSF-7): the acceptance
      // run's meeting prep (58) sent its page's card and pictures ahead of its words, the same
      // text four ways. A shopping job's card of picks and the stores' photos still lead (SC4).
      const pageAfter = stood;
      // What a site showed the browser instead of its page goes only where the job found nothing at
      // all, ahead of the words that say so (decision SXS2-P3b-3, amending RR1): the acceptance run's 18
      // opened on a "403 Forbidden" picture, before the restaurants the same job then found.
      const refusalsFirst =
        !stood &&
        foundNothing(found) &&
        // A check that cannot be made is no: no picture goes (fail closed).
        (await Promise.resolve()
          .then(() => refusalPicturesToGo(root))
          .catch(() => false))
          ? async () => {
              await sendResultFiles(root, "images", undefined, {
                refusals: "only",
              });
            }
          : undefined;
      const picturesFirst = (file?: KeptFile) =>
        stood || found?.pictures === true
          ? () =>
              sendResultFiles(
                root,
                "images",
                file,
                pageAfter ? { pages: "skip" } : undefined
              )
          : undefined;
      // What goes ahead of the words: the pictures it found, and where it found nothing, what a
      // site showed instead. A refusal picture never carries the words (SXS2-P3b-3).
      const beforeWords = (file?: KeptFile) => {
        const pictures = picturesFirst(file);
        if (refusalsFirst === undefined) return pictures;
        if (pictures === undefined) return refusalsFirst;
        return async () => {
          await refusalsFirst();
          await pictures();
        };
      };
      let text: string | undefined;
      let reached: Awaited<ReturnType<typeof deliverWorkResult>> | undefined;
      let keptFile: PreparedResult | undefined;
      let pictureCarried = false;
      // The whole answer went in one message (OWN5): its page is its link alone.
      let fullSent = false;
      // The words of each message of it that landed, as they went, and whether the founders' cap
      // left any of it for the page: what its second look may say it told them (SXR3I-95).
      const landed: string[] = [];
      const onWordsLanded = (said: readonly string[]) => {
        landed.push(...said);
      };
      let leftOut = false;
      // The card or photo that carried the words, for the photos it held back (CBK11).
      let carried: Awaited<ReturnType<typeof resultFileCarrier>>;
      // A code job with nothing to send but its page: the page's link rides on the words, and its
      // card never follows them, where one reply holds (MW3).
      let pageOnly: Awaited<ReturnType<typeof pageOnWords>>;
      // Their documents that go to their own store: filed before the words, each one's link riding
      // on them beside the page's, so no message of its own follows them (RLN2). Only where they
      // would follow the words, never one held or one a remake stands in for (RSA42, RSA97). Any
      // failure in it costs nothing: they follow the words as before.
      const filedFirst = () =>
        (stood || (found?.files ?? 0) > 0) && !documentsUnread
          ? Promise.resolve()
              .then(() =>
                filedOnWords(root, {
                  key,
                  skip: [...heldDocuments, ...(remade?.replaced ?? [])],
                })
              )
              .catch((cause: unknown) => {
                logFailure("documents on words", cause);
                return undefined;
              })
          : undefined;
      let filed: Awaited<ReturnType<typeof filedOnWords>>;
      if (prior !== undefined && next !== undefined) {
        // Whether it waits or stops was read above, before anything was judged again.
        text = prior.body;
        pageOnly = pageAfter
          ? await pageOnWords(root).catch(() => undefined)
          : undefined;
        if (next.action === "retake") {
          // Its card or photo carries it, as on a first try, where nothing of it landed (CBK13), and
          // so does its page's own file where no link of it would open (V333-5).
          carried =
            (root.kind === codeKind
              ? undefined
              : await resultFileCarrier(root, {
                  documents: documentsMayGo,
                  pictures: picturesFirst() !== undefined,
                }).catch(() => undefined)) ?? pageOnly?.carrier;
          pictureCarried = carried?.mediaType.startsWith("image/") === true;
          filed = carried === undefined ? await filedFirst() : undefined;
          reached = await deliverWorkResult({
            conversationId: root.conversationId,
            key,
            fileLinks: filed?.links,
            text: prior.body,
            requestedAt: root.createdAt.getTime(),
            replyToMessageId: root.originMessageId ?? undefined,
            done,
            carrier: carried,
            // Pictures it made and has not sent lead, as on the first try (SC4, CT6, SC12).
            beforeText: pictureCarried ? undefined : beforeWords(),
            retakes: true,
            retake: { id: prior.id, resend: next.resend },
            depth: asksForDepth(root.request),
            onWordsLanded,
          });
          // A retake judges the job's documents again, and a retake's words are the first try's,
          // which never said a document was held: one this check newly finds wrong, or could not
          // check, is said in its own line once the words have landed, never held silently while
          // the words imply it is coming (RSA73).
          if (
            documentLine !== undefined &&
            !heldBefore &&
            heldDocuments.length > 0 &&
            !saidIn(prior.body, documentLine) &&
            "outcome" in reached &&
            reached.outcome === "sent"
          ) {
            await deliverWorkResult({
              conversationId: root.conversationId,
              key: `${key}:documents`,
              text: documentLine,
              requestedAt: root.createdAt.getTime(),
              retakes: true,
            }).catch((cause: unknown) => {
              logFailure("task result documents line", cause);
            });
          }
        } else {
          // It landed before, or a hold of the provider's has it: nothing more for a retry to say.
          reached = { outcome: "sent" };
        }
      } else {
        // Each worker's evidence, read once, and the shape the answer takes (OWN5): a deep dive or
        // a research answer is the whole message, its page a button on it, and no file unasked.
        const evidence = await evidenceByWorker(workers);
        const brief = briefOf(claimed.derivedBrief);
        const briefMode = jobAnswerModeOf(root, workers, evidence, brief);
        // The detail goes as a file beside a short message, made while the evidence is still here.
        // One that would carry another message of theirs is left out, and the words say so in fixed
        // words of ours (SXS2-P1-6). Where their own document stood in for words that came to
        // nothing, it is the detail: no file of ours is made of it again (RSA44).
        const prepared = await prepareResultFile(
          root,
          documentSaid ? led : workers,
          {
            mode: briefMode,
            assignment: claimed.assignment,
            // An ask that needs detail gets a document, read off the brief and what code settled,
            // never off how many findings stood (decision OWN44).
            brief,
          },
          // Their own documents that do not go, so a file they asked for is still made where theirs
          // of its form was held (CMD12), with what of each stood: none where a try before said it
          // was held, or the check could not be read.
          documentsUnread
            ? "every"
            : [
                ...madeChecks
                  .filter((check) => !goingChecks.includes(check))
                  .map((check) => ({
                    files: check.files,
                    stood:
                      heldBefore || check.found.verdict === "not_checked"
                        ? undefined
                        : [...check.found.kept, ...check.found.hedged].map(
                            (claim) => claim.text
                          ),
                  })),
                ...(remade?.replaced ?? []).map((id) => ({
                  files: [id],
                  stood: undefined,
                })),
              ]
        );
        const held =
          prepared !== undefined && "held" in prepared ? prepared : undefined;
        const file =
          prepared !== undefined && "held" in prepared ? undefined : prepared;
        // The file their own words asked for, not made or held: one true line, so no word says it
        // is here (CMD4, CMD7, CMD9).
        const fileHeld =
          held?.held === "not_made"
            ? askedFileLine(plane, held.form, false)
            : held !== undefined || file?.besideHeld === true
              ? fillName(plane, plane.copy.files.otherTurnHeld)
              : file?.besideMissing !== undefined
                ? askedFileLine(plane, file.besideMissing, true)
                : undefined;
        keptFile = file;
        // Read above, before the evidence goes and before what goes is read (CC1, CC6, OFC2, OFC7).
        const card = resultCard;
        // A document beside the answer: the message holds the answer itself, in the full answer's
        // shape, and the document is its appendix (decision RSA47, the cofounder's E2 of
        // 2026-12-04). Where a card or a photo goes, it carries the words as one message (CBK3),
        // and keeps that shape; a page keeps its own (its carrier where no link opens, V333-5).
        const ownDocumentGoes = documentsMayGo && goingChecks.length > 0;
        const mode = jobAnswerModeOf(root, workers, evidence, brief, {
          document:
            (file?.row.kind === "document" ||
              file?.beside !== undefined ||
              ownDocumentGoes) &&
            !(await picturesToGo(root).catch(() => true)),
        });
        // A press that commits them, confirmed or not, on any worker of it: no offer of any kind to
        // do it again, in the words, as buttons or as a row a bare yes takes, since a redo could
        // order twice (TF12, TF17).
        const pressed = await pressMade(workers);
        // A document held for a page we could not trust is offered made again without it (SCP3),
        // never after a press that commits them, nor where ours stands in for it, whose held line
        // is then not said (CMD12).
        const standsFor = file?.standsFor ?? [];
        const remake =
          pressed || heldBefore
            ? undefined
            : await remakeOfferOf(
                root,
                plane,
                (madeChecks ?? []).filter(
                  (check) =>
                    !goingChecks.includes(check) &&
                    !(
                      check.files.length > 0 &&
                      check.files.every((id) => standsFor.includes(id))
                    )
                )
              ).catch((cause: unknown) => {
                logFailure("held document offer", cause);
                return undefined;
              });
        const words = await resultWords(
          plane,
          root,
          workers,
          file !== undefined,
          file ? resultFileLine(plane, file) : undefined,
          found,
          card,
          file?.row.kind === "page",
          pressed,
          fileHeld,
          planned,
          mode,
          evidence,
          {
            line: heldLineSaid(
              plane,
              madeChecks,
              documentLine,
              file?.standsFor
            ),
            goes: ownDocumentGoes,
            held:
              heldDocuments.length > 0 ||
              (documentsUnread && unreadMade !== false),
            checks: heldBefore ? [] : madeChecks,
            // Which go and which were held, by name, for the reading of a sentence promising a
            // held one while another goes (RSA121).
            files: await filesSaidOf(root, {
              sent:
                file !== undefined && file.row.kind !== "page"
                  ? file
                  : file?.beside,
              going: ownDocumentGoes ? goingChecks : [],
              held: (madeChecks ?? []).filter(
                (check) => !ownDocumentGoes || !goingChecks.includes(check)
              ),
              answerHeld: held !== undefined || file?.besideHeld === true,
            }),
          }
        );
        const full = words?.full === true;
        fullSent = full;
        // Cut only past what they asked (QY4): where "Want the rest?" would hold back part of an
        // answer they asked for, it goes whole, as a plain reply's does (QA4), and so does one whose
        // rest a page, a card or a file was to hold (MW4). The hint's own bubble is not what went.
        const sentBubbles = words?.bubbles ?? [];
        const whole =
          words?.whole !== undefined &&
          words.overflow !== undefined &&
          (await handBackRestAsked(
            root,
            sentBubbles.at(-1)?.includes(plane.copy.overflowHint) === true
              ? sentBubbles.slice(0, -1)
              : sentBubbles,
            words.overflow
          ))
            ? words.whole
            : undefined;
        text = whole ?? words?.text;
        leftOut = whole === undefined && words?.overflow !== undefined;
        // The one file it made carries these words as its caption, where they fit (OF1). A full
        // answer is never a caption: its page goes as its button, and a file it was asked for
        // follows it (OWN5).
        const carrier = full
          ? undefined
          : await resultFileCarrier(
              root,
              {
                documents: documentsMayGo,
                pictures: picturesFirst(file) !== undefined,
              },
              file,
              words?.gapLine
            ).catch(() => undefined);
        pictureCarried = carrier?.mediaType.startsWith("image/") === true;
        // A job's page rides on its words, and so on the card they ride on (CBK3, SXSF-7).
        pageOnly =
          pageAfter && (root.kind !== codeKind || carrier === undefined)
            ? await pageOnWords(root, file).catch(() => undefined)
            : undefined;
        // Where no link of the page would open, the page's own file carries the words, where no
        // card or file of the job's does (V333-5): one message, and the page is in it. A full
        // answer goes as words, its page's link alone on it (OWN5).
        const carrying = full ? undefined : (carrier ?? pageOnly?.carrier);
        carried = carrying;
        // The main topic's one listed link may show its preview, where no picture goes (CBK12).
        const preview =
          carrying === undefined &&
          !(await picturesToGo(root).catch(() => true))
            ? await answerPreviewOfJob(root, workers).catch(() => undefined)
            : undefined;
        if (words !== undefined) {
          filed = carrying === undefined ? await filedFirst() : undefined;
          reached = await deliverWorkResult({
            carrier: carrying,
            preview,
            // A page's link rides on the words (MW3). A flight pick's goes beside it as the site's
            // own page, whole, never as ours (SXS2-P3-3, SXS2-P3-7, C3).
            link: pageOnly?.link,
            fileLinks: filed?.links,
            pickLink: words.pickLink,
            conversationId: root.conversationId,
            key,
            text: whole ?? words.text,
            bubbles: whole === undefined ? words.bubbles : undefined,
            overflow: whole === undefined ? words.overflow : undefined,
            // A full answer is held to one message, not to the bubbles' cap (OWN5), and goes as
            // fullAnswer sized it: no second cut by the depth page, no "Want the rest?" (QCN25).
            depth: full || whole !== undefined || asksForDepth(root.request),
            full: full ? true : undefined,
            offer: words.offer,
            remake,
            afterPress: pressed ? true : undefined,
            requestedAt: root.createdAt.getTime(),
            replyToMessageId: root.originMessageId ?? undefined,
            done,
            // The card and the stores' photos lead, then the words (SC4). Only
            // when something it found stood (CT6), or when nothing did and it had made them from
            // pages code checked them against (SC12). A job's page goes after it (W24, SXSF-7).
            beforeText: pictureCarried ? undefined : beforeWords(file),
            retakes: true,
            // What tells them of a health need they let us keep leads the words, whole on every
            // try, whatever a caption's cut would leave (SXR3I-94).
            pinnedLines: pinnedLineCount(whole ?? words.text, words.pinned),
            onWordsLanded,
          });
          // Its sources as a message of their own, once the words have gone, where the founders
          // turn that on (OWN10); off, they went in the words.
          if (
            words.sourcesApart !== undefined &&
            "outcome" in reached &&
            reached.outcome === "sent"
          ) {
            await deliverWorkResult({
              conversationId: root.conversationId,
              key: `${key}:sources`,
              text: words.sourcesApart,
              depth: true,
              requestedAt: root.createdAt.getTime(),
              retakes: true,
            }).catch((cause: unknown) => {
              logFailure("task result sources", cause);
            });
          }
        }
      }
      // Its page's link went with the words, so its card never follows them (MW3).
      if (
        pageOnly !== undefined &&
        reached !== undefined &&
        "outcome" in reached &&
        reached.outcome !== "deferred"
      ) {
        await pageOnly.went().catch((cause: unknown) => {
          logFailure("page on words", cause);
        });
      }
      // Their filed documents' links are in the words, owed or gone, so none follows them (RLN2).
      // Where the words wait to go again, the next try gives the same links, never a second file.
      if (
        filed !== undefined &&
        reached !== undefined &&
        "outcome" in reached &&
        reached.outcome !== "refused"
      ) {
        await filed.went().catch((cause: unknown) => {
          logFailure("documents on words", cause);
        });
      }
      if (reached !== undefined) {
        if ("action" in reached && reached.action === "hold") {
          await releaseTaskDelivery(db, {
            rootId,
            at: new Date(reached.until),
          });
          return;
        }
        if ("outcome" in reached && reached.outcome !== "deferred") {
          const row = await resultMessageOf(db, {
            conversationId: root.conversationId,
            idempotencyKey: rowKey,
          });
          if (prior?.status !== "sent") countTry(root, row);
          if (reached.outcome === "refused") {
            const after = await afterRefusal(root, row, Date.now());
            if (after === "later") return;
            if (after === "over") text = undefined;
          }
        }
      }
      // A job's page, of any kind, follows its words, as one card (W24, OS-2, SXSF-7). Where it
      // rides on the job's one file as a button instead, it is not a card of its own (MG5).
      // Where its link went on the words it is sent; with no link, unless its own file carried the
      // words, it follows them as before, and is never left unsent (V333-5).
      // A full answer's page goes only as its link on the words: with no link, the words go alone
      // (OWN5).
      if (
        text !== undefined &&
        pageAfter &&
        !fullSent &&
        pageOnly?.link === undefined &&
        !(await pageRidesOnFile(root).catch(() => false))
      ) {
        await sendResultFiles(root, "images", keptFile, {
          pages: "only",
          contentPictures: false,
        });
      }
      // A finished job's files follow its words, and so do a code job's kept ones (RW5), but never a
      // document of its own a check held, and none while that check could not be read (RSA42,
      // RSA43).
      if (
        text !== undefined &&
        (stood || (found?.files ?? 0) > 0) &&
        !documentsUnread
      ) {
        // Never the one a document made again stands in place of (RSA97).
        const skipped = [...heldDocuments, ...(remade?.replaced ?? [])];
        await sendResultFiles(
          root,
          "documents",
          undefined,
          skipped.length > 0 ? { skip: skipped } : undefined
        );
      } else if (
        text !== undefined &&
        stood &&
        documentsUnread &&
        keptFile !== undefined &&
        (keptFile.row.kind !== "page" || keptFile.beside !== undefined)
      ) {
        // The check of their own documents could not be read, so every one of those is held; the
        // file our code made of what stood was checked as the words were, and it still goes, since
        // the words may say the rest is in it (RSA68), and so does the one they asked for beside
        // the page (CMD4).
        await sendResultFiles(root, "documents", undefined, {
          ids: [
            keptFile.row.kind === "page"
              ? (keptFile.beside?.row.id ?? keptFile.row.id)
              : keptFile.row.id,
          ],
        });
      }
      // A picture that was to carry the words and could not goes after them (OF1).
      if (text !== undefined && pictureCarried) {
        // Never the photos it held back once it went (CBK11).
        await sendResultFiles(root, "images", undefined, {
          skip: carried?.held?.(),
        });
      }
      // An answer that landed with open points queues its one second look, read before its words
      // and evidence go just below (SLK1). One that never landed said nothing to correct.
      if (
        text !== undefined &&
        reached !== undefined &&
        "outcome" in reached &&
        reached.outcome === "sent"
      ) {
        // Only what the words that landed hold is something it told them (SXR3I-95): the allergy
        // scenario's record listed a gap the shape had cut to the page as told.
        const heard = landed.join("\n");
        await queueSecondLookQuietly(root, workers, {
          told: (said) => wordsHeldBy(heard, said),
          // An option of our call is held only as whole words (SLK37): "Ola" is in "solar".
          names: (name) => nameHeldBy(heard, name),
          uncut: !leftOut && wordsHeldBy(heard, text),
        });
        // The pages it read may be opened again on the turns after it, as listed (PPR7).
        await keepAnswerPages(root, workers);
      }
      await markTaskDelivered(db, { rootId, now: Date.now() });
      await retireWorkers(
        workers.filter(({ sessionId }) => sessionId !== null)
      );
      tickSoon();
      // A job is a finished task once its result has landed, not when it started: the speak-up
      // question can follow it now, if nothing else is going on (SU9, XB4).
      if (text !== undefined && stood && root.status === "done") {
        await askSpeakUpAfterJob({
          conversationId: root.conversationId,
          market: root.market,
          subject: root.subjectHash,
        }).catch((cause: unknown) => {
          logFailure("speak up after a job", cause);
        });
      }
    } catch (cause) {
      logFailure("task delivery", cause);
      // The lease runs out and the sweep comes back for it.
    }
  });
}
