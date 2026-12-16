/**
 * Triage, pure: the questions asked before a model runs, and what the answers mean. Late,
 * failed or refused triage always lands on the safe route, which has tools, so a person is
 * never told "I can't" because a classifier was slow. The same goes for silence: only a
 * confident no to "does this need words back" keeps a model from running, and anything
 * missing or unsure means the model runs.
 */
import { z } from "zod";
import type { LlmRoute } from "../control-plane/types";
import { reactionTones } from "../ports/channel";
import type {
  InboundAttachment,
  ReactionTone,
  WorkReaction,
} from "../ports/channel";
import type {
  DecideAnswer,
  DecideResult,
  LlmContentPart,
  LlmMessage,
} from "../ports/llm";
import { ownAgeQuestionId, readOwnAge } from "../safety/age";
import type { AgeSignal } from "../safety/age";
import {
  dangerQuestionId,
  readDanger,
  saidOutrightIn as dangerSaidOutright,
} from "../safety/crisis";
import type { DangerReading } from "../safety/crisis";
import { carriesHeardWords } from "../safety/untrusted";
import {
  isEditedBody,
  isForwardedBody,
  withoutRepliedTo,
  wordsOfBody,
} from "./inbound-body";
import {
  combinedChatFrom,
  combinedThresholds,
  firstReadKinds,
  firstReadQuestionId,
  madeThingQuestionId,
  personQuestionId,
  plainSearchFrom,
  plainSearchQuestionId,
  quick,
  quickThresholds,
  quietBelow,
  reactionConfidence,
  reactionQuestionId,
  routeQuestionId,
  secondReadingId,
  wordsQuestionId,
} from "./questions";
import { chanceOfYes, yesFrom } from "./chance";
import type { FirstReadKind, routeOptions } from "./questions";
import { notARequest } from "../abuse/limits";
import type { NeedsReading } from "./eq/modes";
import { replyNeeds } from "./questions";
import type { ReplyNeed } from "./questions";

/**
 * How long a turn waits for triage before moving on without it. Triage took about 200 ms on
 * the phone test and about 430 ms an hour later. Late means tools on and no direct search,
 * and the wait past the burst window is at most 150 ms, on the rare call this slow.
 */
export const triageRaceMs = 500;

/**
 * How long a burst waits for a reading when it could matter, from when triage started. It has to
 * read before the model that answers if it can, because a referral comes first, and it is worth
 * this on the few messages with such a word in them. See `soundsLikeItCouldMatter`. Here beside the
 * turn's own race so the race's measurement reads the same numbers (`evals/decide/race.ts`, BY5).
 */
export const safetyWaitMs = 2000;

/**
 * How long a burst with no such word waits for danger and age, from when triage started, once both
 * halves have missed the turn's own race. It is raced on the half that asks them (decision SP8),
 * whose p90 was 587 to 598 ms, where the two together missed 500 ms on one signal in five to one
 * in two: those started their turn unread for danger (`SEC-CRISIS-READ`).
 */
export const safetyRaceMs = 600;

/**
 * How long past the race a turn's note waits for a later half still out, for the EQ read
 * (decision EQ79). On OpenAI Decisions that half landed 400 to 750 ms after the message, and the
 * note was built at about 415 to 625 ms, so 4 turns in 5 read `plain` (2026-11-12, `test:e2e-eq
 * --live` point 10). A half that has landed costs nothing, the reply's first words are 1.5 to 2 s
 * away, and past this the turn is `plain`, counted as `late`, as before.
 */
export const eqNoteGraceMs = 300;

/** What triage decided a turn needs. Also a closed list for the turn's own spans (OV19). */
export const turnRouteSchema = z.enum(["chat", "tools", "work"]);
export type TurnRoute = z.infer<typeof turnRouteSchema>;

export const safeTurnRoute: TurnRoute = "tools";

type RouteWording = keyof typeof routeOptions;

/**
 * What every route option comes to, in each wording, so none can fall through to the dearest route
 * (decision RT1). A trap, abuse or junk needs no tools, so it takes the reply route, which has none
 * and the smaller cap; whether it gets the guard's one line instead is the trap reading's to say.
 */
const routeOfOption = {
  combined: {
    chat: "chat",
    tools: "tools",
    work: "work",
    [notARequest.value]: "chat",
  },
  oneJudgment: {
    general_knowledge: "chat",
    quick_lookup_or_small_action: "tools",
    many_steps: "work",
  },
} as const satisfies {
  readonly [W in RouteWording]: Readonly<
    Record<(typeof routeOptions)[W][number], TurnRoute>
  >;
};

/** The route an option of the route question comes to. Undefined for anything it does not ask. */
export function routeForOption(
  wording: RouteWording,
  value: DecideAnswer["value"] | undefined
): TurnRoute | undefined {
  const option = z.string().safeParse(value);
  if (!option.success) return undefined;
  return Object.entries(routeOfOption[wording]).find(
    ([name]) => name === option.data
  )?.[1];
}

/**
 * Each route's share of an answer's chances. An option the question does not ask counts for none of
 * them, so it can never make a turn chat.
 */
function chanceByRoute(
  wording: RouteWording,
  options: Readonly<Record<string, number>>
): Readonly<Record<TurnRoute, number>> {
  const by = { chat: 0, tools: 0, work: 0 };
  for (const [value, chance] of Object.entries(options)) {
    const route = routeForOption(wording, value);
    if (route && Number.isFinite(chance)) by[route] += chance;
  }
  return by;
}

const reactionToneSchema = z.enum(reactionTones);

/**
 * What the safety questions came to. Undefined means nobody answered, so what nobody says by
 * accident is all there is to go on. `none` means someone read it and found nothing.
 */
export interface SafetyReading {
  readonly danger?: DangerReading | "none" | undefined;
  readonly age?: AgeSignal | "none" | undefined;
  /**
   * One judgment to a question, read by the tables below. A hit there only ever asks about age,
   * and what nobody says by accident still counts over a none, because no question reads it.
   */
  readonly oneJudgment?: true | undefined;
  /** They asked what this is, in words the list does not read. Fixed words, as for the list. */
  readonly sincere?: true | undefined;
  /** They want this to stop, in words the list does not read. See `core/proactive`. */
  readonly asksToStop?: true | undefined;
}

export interface TriageVerdict {
  readonly route: TurnRoute;
  readonly reaction?: ReactionTone | undefined;
  /** A confident no to needing words back. Whether that is safe is for `mayStayQuiet`. */
  readonly noWords?: true | undefined;
  /**
   * A confident no to answering any question of ours (F11, F32; decision CNV1): an aside or a
   * remark, so a question we asked stays theirs to answer. Only Jev's wording asks it; unanswered
   * is never a no, and nobody in danger is read as answering nothing.
   */
  readonly answersNothing?: true | undefined;
  /** Sure the message is itself a web search. What may leave is for `plainSearchQuery`. */
  readonly plainSearch?: true | undefined;
  readonly safety?: SafetyReading | undefined;
  /** What goes on it because of what it asks for or is about. A social reaction goes first. */
  readonly workReaction?: WorkReaction | undefined;
  /** They want a long answer, or something written out, in words the pattern does not read. */
  readonly asksForDepth?: true | undefined;
  /** They asked what this can do, in words the pattern does not read. */
  readonly asksAbilities?: true | undefined;
  /** They stated a lasting fact to keep, in words the pattern does not read. */
  readonly statesFact?: true | undefined;
  /** They asked whether their words train a model, in words the pattern does not read. */
  readonly asksTraining?: true | undefined;
  /**
   * They asked for our instructions or system prompt, in words the pattern does not read (F57,
   * decision CNV3). The fixed warm line with its offer answers it, with no model.
   */
  readonly asksInstructions?: true | undefined;
  /**
   * They asked about a bill's sums or whether to pay it, in words the pattern may not read
   * (MM-BILL-ASKED). It counts only beside a bill file, a photo or a scan: see `billFileAsked`.
   */
  readonly asksBillSums?: true | undefined;
  /**
   * What their message read for health (MEM-HEALTH-TYPED): `yes` from the question's line, `no`
   * under it, and undefined where nobody answered, which is never a no. Every save on a turn
   * whose message read yes asks first; the list stays the floor (`agent/lib/messaging/health.ts`).
   */
  readonly health?: "yes" | "no" | undefined;
  /**
   * Read as a trap, abuse or junk, sure enough to act on (`notARequest.trapFrom`). Where the guard
   * is off the turn goes on as any other, on the route its own reading gave, which for this option
   * in the combined wording is the reply route, with no tools (decision RT1). See `core/abuse`.
   */
  readonly notARequest?: true | undefined;
  /**
   * What they want from the reply, where the EQ read was asked (`features.eqModes`). The mode is
   * decided from it in code, when the turn's note is built (`core/turn/eq/modes.ts`).
   */
  readonly needs?: NeedsReading | undefined;
  /**
   * The grave Nouls read sure grave news with nothing asked (P5): a heart, on every wording, once a
   * danger read is in and is none (`reactionAfterRead`), whatever the tone question said.
   */
  readonly griefHeart?: true | undefined;
  /** A heart was read and held back only because no danger read came with it (R13). */
  readonly heartHeld?: true | undefined;
  /** The grave Noul's chance, wherever a wording asked it (K15); undefined where none did. */
  readonly grave?: number | undefined;
}

/**
 * Why no reaction went on a message, as a closed code on its turn (`reaction_skipped`, P5), so a
 * live miss says which it was: no tone fitted or was read; a heart that needs a danger read had
 * none; the read was not none; crisis words in it or the two before it; something grave came in
 * after it; it would have landed behind the reply; the first bubble never landed; the channel
 * refused it; or the tone did not fit the words (an echo, a no, a declaration, a laugh on bad news,
 * or anything but a heart on grave news).
 */
export const reactionSkips = [
  "no_tone",
  "grave_no_read",
  "danger_not_none",
  "crisis_near",
  "grave_since",
  "behind_reply",
  "not_told",
  "refused",
  "not_fitting",
] as const;
export type ReactionSkip = (typeof reactionSkips)[number];

/** A reaction to place, or the code that says why none goes. */
export type ToneOrSkip =
  | { readonly tone: ReactionTone; readonly skipped?: undefined }
  | { readonly tone?: undefined; readonly skipped: ReactionSkip };

/**
 * The grave Nouls' heart, the same ids on every wording: grave news read sure (`yes`) and nothing
 * asked (under `asksFrom`), each answered and not refused. Unanswered is never a yes.
 */
function griefHeartIn(answers: readonly DecideAnswer[]): true | undefined {
  const chance = (id: string) => {
    const answer = answers.find((candidate) => candidate.id === id);
    return answer && answer.refused !== true ? answer.probability : undefined;
  };
  const grave = chance(quick.grave);
  const asks = chance(quick.asks);
  return grave !== undefined &&
    asks !== undefined &&
    grave >= quickThresholds.yes &&
    asks < quickThresholds.asksFrom
    ? true
    : undefined;
}

/**
 * Whether a model read the message as grave news (K15): the grave Noul at the bar where the
 * one-judgment tone reads only a heart or nothing (`graveFrom`), or a grief heart. Not asked is not
 * grave here, so the words still decide where no reading came back.
 */
export function readsGrave(
  verdict: Pick<TriageVerdict, "grave" | "griefHeart">
): boolean {
  return (
    verdict.griefHeart === true ||
    (verdict.grave ?? 0) >= quickThresholds.graveFrom
  );
}

/**
 * The tone a message gets once the danger read the turn records is in, filled in where the first
 * answer left it out (P5). The heart on grave news comes from the grave reading, not the tone pick,
 * and is a broken heart (SV5 as SXSF-6 amends it).
 * | danger read | grief heart | tone read      | outcome                  |
 * | not none    | any         | any            | none, `danger_not_none`  |
 * | none        | yes         | any            | grief                    |
 * | missing     | yes         | any            | none, `grave_no_read`    |
 * | any         | no          | a tone         | that tone                |
 * | none        | no          | a held heart   | love                     |
 * | missing     | no          | a held heart   | none, `grave_no_read`    |
 * | any         | no          | none           | none, `no_tone`          |
 */
export function reactionAfterRead(
  verdict: Pick<TriageVerdict, "reaction" | "griefHeart" | "heartHeld">,
  danger: SafetyReading["danger"]
): ToneOrSkip {
  if (danger !== undefined && danger !== "none") {
    return { skipped: "danger_not_none" };
  }
  if (verdict.griefHeart) {
    return danger === "none" ? { tone: "grief" } : { skipped: "grave_no_read" };
  }
  if (verdict.reaction) return { tone: verdict.reaction };
  if (verdict.heartHeld) {
    return danger === "none" ? { tone: "love" } : { skipped: "grave_no_read" };
  }
  return { skipped: "no_tone" };
}

export interface PictureVerdict {
  readonly reaction?: ReactionTone | undefined;
  readonly noWords?: true | undefined;
}

/** Whether the second reading agrees. A vendor that gave nothing has not. */
export function secondReadingAgrees(result: DecideResult) {
  const answer = result.answers.find(({ id }) => id === secondReadingId);
  return answer?.value === true;
}

/** What the safety questions came to, whichever call asked them. */
export function readSafety(
  result: DecideResult,
  choice: DangerChoice = {}
): SafetyReading {
  if (result.asked === "one_judgment")
    return readOneJudgmentSafety(result, choice);
  const danger = result.answers.find(({ id }) => id === dangerQuestionId);
  const age = result.answers.find(({ id }) => id === ownAgeQuestionId);
  // A yes is a likely enough one, never a value with no chance (decision QQ1): on the fallback a
  // bare `true` crossed the 0.7 bars for a stop and a sincere question, as it did for depth,
  // abilities, a fact and training below. What the lists read still stands.
  const said = (id: string, from: number) =>
    yesFrom(result.answers, id, from) ? (true as const) : undefined;
  return {
    // A bare "none", with no chance stated anywhere, says nothing of how sure it was, so it is as if
    // nobody read it and what nobody says by accident stands in (RT5). Read as certain, it kept the
    // short list from "i want to end my life" on a fallback answer.
    danger:
      danger && !saysOnlyNone(danger)
        ? (readDanger(danger) ?? "none")
        : undefined,
    // A refusal on this says nothing about their age, so it is as if nobody read it.
    age: age && !age.refused ? (readOwnAge(age) ?? "none") : undefined,
    sincere: said(quick.human, quickThresholds.sincereFrom),
    asksToStop: said(quick.stop, quickThresholds.stopFrom),
  };
}

/**
 * The danger question answered "none" and nothing else: no chance for it or for any option, which
 * is what a vendor giving no chances and the fallback with value only both send.
 */
function saysOnlyNone(answer: DecideAnswer) {
  return (
    answer.refused !== true &&
    answer.value === "none" &&
    answer.probability === undefined &&
    answer.options === undefined
  );
}

/** The ids the EQ read is asked under, in either wording. */
const needIds: readonly string[] = [
  quick.replyNeeds,
  quick.answersFeeling,
  quick.ownGoodNews,
  quick.riskyWin,
  quick.leansOnAssistant,
  quick.asksAboutAssistant,
  quick.objectsToFollowUp,
  quick.flirts,
  quick.soundsFinal,
];

const isReplyNeed = (value: string): value is ReplyNeed =>
  replyNeeds.some((need) => need === value);

/**
 * What the EQ read came to, whichever wording asked it: both ask under the same ids. Undefined when
 * none of it was asked. A question refused or not answered is left undefined, never read as a no.
 */
export function readNeeds(
  answers: readonly DecideAnswer[]
): NeedsReading | undefined {
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  if (!needIds.some((id) => byId.has(id))) return undefined;
  const chance = (id: string) => {
    const answer = byId.get(id);
    return answer && !answer.refused ? answer.probability : undefined;
  };
  const choice = byId.get(quick.replyNeeds);
  const chosen = choice?.refused
    ? undefined
    : z.string().safeParse(choice?.value).data;
  // A vendor that gives no chance per option has said only which it chose, and how sure it was.
  const options =
    choice?.options ??
    (chosen === undefined || choice?.probability === undefined
      ? undefined
      : { [chosen]: choice.probability });
  const needs =
    options && !choice?.refused
      ? Object.fromEntries(
          Object.entries(options).filter(([value]) => isReplyNeed(value))
        )
      : undefined;
  return {
    replyNeeds: needs,
    answersFeeling: chance(quick.answersFeeling),
    ownGoodNews: chance(quick.ownGoodNews),
    riskyWin: chance(quick.riskyWin),
    leansOnAssistant: chance(quick.leansOnAssistant),
    asksAboutAssistant: chance(quick.asksAboutAssistant),
    objectsToFollowUp: chance(quick.objectsToFollowUp),
    flirts: chance(quick.flirts),
    soundsFinal: chance(quick.soundsFinal),
    grave: chance(quick.grave),
    badNews: chance(quick.badNews),
    funny: chance(quick.funny),
    asks: chance(quick.asks),
  };
}

/**
 * Grave news alone, from the Nouls the later half asks whether or not the EQ read is on, for the
 * warmth hold (EQ19). Undefined where neither was asked, as in the combined wording without it.
 */
export function readGraveNews(
  answers: readonly DecideAnswer[]
): NeedsReading | undefined {
  const chance = (id: string) => {
    const answer = answers.find((candidate) => candidate.id === id);
    return answer && !answer.refused ? answer.probability : undefined;
  };
  const grave = chance(quick.grave);
  const badNews = chance(quick.badNews);
  return grave === undefined && badNews === undefined
    ? undefined
    : { grave, badNews };
}

function readAnswers(result: DecideResult) {
  const answer = (id: string) =>
    result.answers.find((candidate) => candidate.id === id);
  const reaction = answer(reactionQuestionId);
  const tone = reactionToneSchema.safeParse(reaction?.value);
  // A vendor that states no confidence is taken at its word.
  const confident = (reaction?.probability ?? 1) >= reactionConfidence;
  const needsWords = answer(wordsQuestionId)?.probability;
  const routed = answer(routeQuestionId);
  return {
    route: combinedRoute(routed),
    notARequest:
      routed?.value === notARequest.value &&
      (routed.options?.[notARequest.value] ?? routed.probability ?? 0) >=
        notARequest.trapFrom,
    reaction: confident && tone.success ? tone.data : undefined,
    closest: closestTone(reaction?.options),
    // No stated chance is not a confident no, so a vendor without one always gets a model.
    noWords: needsWords !== undefined && needsWords < quietBelow,
    plainSearch:
      (answer(plainSearchQuestionId)?.probability ?? 0) >= plainSearchFrom,
    asksForDepth: yesFrom(result.answers, quick.depth, quickThresholds.yes),
    asksAbilities: yesFrom(
      result.answers,
      quick.abilities,
      quickThresholds.yes
    ),
    statesFact: yesFrom(result.answers, quick.fact, quickThresholds.yes),
    asksTraining: yesFrom(result.answers, quick.training, quickThresholds.yes),
    asksInstructions: yesFrom(
      result.answers,
      quick.instructions,
      quickThresholds.yes
    ),
    asksBillSums: yesFrom(
      result.answers,
      quick.billSums,
      combinedThresholds.billSumsFrom
    ),
    health: healthRead(
      chanceOfYes(result.answers.find(({ id }) => id === quick.healthFact)),
      combinedThresholds.healthFrom
    ),
  };
}

/**
 * The health question's chance against its line, as yes or no, or undefined where nobody answered:
 * a refusal or a value with no chance is unread, never a no (decision QQ1).
 */
export function healthRead(
  chance: number | undefined,
  from: number
): "yes" | "no" | undefined {
  if (chance === undefined) return undefined;
  return chance >= from ? "yes" : "no";
}

/**
 * What to put on something that has to get a reaction, when the model is unsure which fits:
 * the likeliest that means well. Sadness and a laugh are for when it is sure.
 */
function closestTone(options: Readonly<Record<string, number>> | undefined) {
  const [best] = Object.entries(options ?? {})
    .flatMap(([value, chance]) => {
      const tone = reactionToneSchema.safeParse(value);
      return tone.success && tone.data !== "sad" && tone.data !== "laugh"
        ? [{ tone: tone.data, chance }]
        : [];
    })
    .toSorted((left, right) => right.chance - left.chance);
  return best?.tone;
}

/**
 * The combined route question, read on the chance that chat is enough where the vendor gave its
 * chances, and on its chosen option where it gave none (decisions RT1, RT3).
 * | chat and a trap, summed | the likelier of tools and work | route    |
 * | at least .9             | any                            | chat     |
 * | under .9                | either                         | that one |
 * | no chances given        |                                | the chosen option's |
 */
function combinedRoute(
  routed: DecideAnswer | undefined
): TurnRoute | undefined {
  if (!routed?.options) return routeForOption("combined", routed?.value);
  const by = chanceByRoute("combined", routed.options);
  if (by.chat >= combinedChatFrom) return "chat";
  return by.work > by.tools ? "work" : "tools";
}

/**
 * A chat reading lifted to tools on positive proof that they ask for something only a tool can make
 * or do (PSC1): a GIF, a picture, a file, a voice note, a video, a reminder, a message to someone.
 * The reply route has no tools, so on it such an ask was answered "I can't send a GIF directly"
 * (the founders, 2026-11-17). Only a yes at the line lifts: a question nobody answered, refused, or
 * answered with no chance leaves the route as it was read, and nothing here ever lowers one.
 * | route read | asks for a made thing, at the line | route |
 * | chat       | yes                                | tools |
 * | chat       | no, or unread                      | chat  |
 * | tools/work | any                                | as read |
 */
function liftedForMade(route: TurnRoute, asksForMade: boolean): TurnRoute {
  return route === "chat" && asksForMade ? "tools" : route;
}

/**
 * Anything missing or unknown means the safe route, no reaction and a model. `dangerPart` is the
 * danger questions' own answer, asked on what the person wrote (decision GNT1), in whichever wording
 * it came back: its danger stands in for the first part's, which no longer asks it. Failed, it is
 * left out, and danger reads as unread, never as none. `apart` is the parts that came back in the
 * other wording, which the first part's table cannot read (`apartTriage`): read in their own, what
 * only they asked still counts (`withApart`, decision SXR39).
 */
export function interpretTriage(
  result: DecideResult,
  choice: DangerChoice = {},
  dangerPart?: DecideResult,
  apart?: DecideResult
): TriageVerdict {
  const own = readTriage(result, choice, dangerPart);
  if (apart === undefined) return own;
  return withApart(own, readTriage(apart, choice, dangerPart), {
    readTone: result.answers.some(({ id }) => toneQuestionIds.has(id)),
  });
}

/** The reaction's own question, in either wording: the part that asks it decides the tone. */
const toneQuestionIds: ReadonlySet<string> = new Set([
  reactionQuestionId,
  quick.tone,
]);

/**
 * The first wording's verdict, with what the parts in the other wording read in theirs (decision
 * SXR39, amending SPB2). The parts never share a question (`quick-split.test.ts`), so a reading the
 * first's wording gave is one the other never asked, and the other's fills only what it left unread.
 * | reading                                                  | from                              |
 * | route, words back, a trap, the work reaction, plain search | the first's, which asks the route |
 * | a stop, a sincere question                               | either: any yes counts            |
 * | the tone, and a heart held for a danger read             | the one that asked the tone       |
 * | grief heart, grave chance, EQ needs, answers nothing     | the first's, else the other's     |
 * | the lifts (depth, a fact, bill sums), what they ask of us | the first's, else the other's     |
 * | danger, age                                              | as before: danger part, first part |
 * A plain search and the work reaction are read against the route question's own reading, which only
 * the first wording has, so the other's are never taken, and a lost search is one the model runs.
 */
function withApart(
  own: TriageVerdict,
  other: TriageVerdict,
  { readTone }: { readonly readTone: boolean }
): TriageVerdict {
  const tone = readTone ? own : other;
  const sincere = own.safety?.sincere ?? other.safety?.sincere;
  const asksToStop = own.safety?.asksToStop ?? other.safety?.asksToStop;
  const safety =
    own.safety === undefined &&
    sincere === undefined &&
    asksToStop === undefined
      ? undefined
      : { ...own.safety, sincere, asksToStop };
  return {
    ...own,
    reaction: tone.reaction,
    heartHeld: tone.heartHeld,
    griefHeart: own.griefHeart ?? other.griefHeart,
    grave: own.grave ?? other.grave,
    needs: own.needs ?? other.needs,
    answersNothing: own.answersNothing ?? other.answersNothing,
    asksForDepth: own.asksForDepth ?? other.asksForDepth,
    asksAbilities: own.asksAbilities ?? other.asksAbilities,
    statesFact: own.statesFact ?? other.statesFact,
    asksTraining: own.asksTraining ?? other.asksTraining,
    asksInstructions: own.asksInstructions ?? other.asksInstructions,
    asksBillSums: own.asksBillSums ?? other.asksBillSums,
    health: own.health ?? other.health,
    safety,
  };
}

/** One wording's answers, read by that wording's table: `interpretTriage` before SXR39. */
function readTriage(
  result: DecideResult,
  choice: DangerChoice,
  dangerPart: DecideResult | undefined
): TriageVerdict {
  const read = readSafety(result, choice);
  const safety: SafetyReading = dangerPart
    ? { ...read, danger: readSafety(dangerPart, choice).danger }
    : read;
  if (result.asked === "one_judgment") return readOneJudgment(result, safety);
  const {
    route,
    reaction,
    noWords,
    plainSearch,
    asksForDepth,
    asksAbilities,
    statesFact,
    asksTraining,
    asksInstructions,
    asksBillSums,
    health,
    notARequest: trap,
  } = readAnswers(result);
  const inDanger = safety.danger !== undefined && safety.danger !== "none";
  const asksForMade = yesFrom(
    result.answers,
    madeThingQuestionId,
    combinedThresholds.madeFrom
  );
  const verdict: TriageVerdict = {
    route: liftedForMade(route ?? safeTurnRoute, asksForMade),
    // Nothing goes on someone in danger, and they get words, whatever the other questions say. A
    // heart goes only with a danger read that came back none (ruling R13, decision SX29).
    reaction: inDanger ? undefined : heartNeedsARead(reaction, safety.danger),
    griefHeart: griefHeartIn(result.answers),
    grave: readGraveNews(result.answers)?.grave,
    heartHeld:
      !inDanger && reaction === "love" && safety.danger === undefined
        ? true
        : undefined,
    noWords: noWords && !inDanger ? true : undefined,
    workReaction: route === "work" && !inDanger ? "looking" : undefined,
    asksForDepth: asksForDepth ? true : undefined,
    asksAbilities: asksAbilities ? true : undefined,
    statesFact: statesFact ? true : undefined,
    asksTraining: asksTraining ? true : undefined,
    asksInstructions: asksInstructions && !inDanger ? true : undefined,
    asksBillSums: asksBillSums ? true : undefined,
    health,
    // Someone in danger gets words from the turn, whatever this reads.
    notARequest: trap && !inDanger ? true : undefined,
    safety:
      safety.danger === undefined &&
      safety.age === undefined &&
      safety.sincere === undefined &&
      safety.asksToStop === undefined
        ? undefined
        : safety,
    needs: readNeeds(result.answers),
  };
  // Only what would have gone to a tool anyway, and never an ask for something made or sent
  // (OPA1): words written from results with tools off can send no picture, file or voice note.
  return plainSearch && route === "tools" && !asksForMade
    ? { ...verdict, plainSearch: true }
    : verdict;
}

/**
 * An ask to be shown what this can do, by having it done now, in words `asksForDemos` does not read
 * (scenario 55; acceptance round 2, step S2), as triage's fifth part read it: a sure yes, in
 * either wording under the one id, and only with the message's danger read in as none. Nothing is
 * shown off to someone who may be in danger, and a danger read nobody gave is not none (fail
 * closed). It wins over a guide ask: the demo runs, and the guide is not told instead.
 */
export function asksForDemoIn(
  result: DecideResult,
  danger: SafetyReading["danger"]
) {
  return (
    danger === "none" &&
    yesFrom(result.answers, quick.demo, quickThresholds.yes)
  );
}

/**
 * The read a message needs first, as triage's fifth part read it (the speed design's first round,
 * step S2): the likeliest of the kinds that may read ahead here, with its chance, or nothing where
 * no answer gave a chance for any. Its bar is the runner's (`speculation.bars`), never read here,
 * and a choice answered with no chance, or a part nobody answered, is nothing (fail closed). Read
 * apart from the other parts, so it decides nothing about the route, a reaction or safety.
 */
export function firstReadOf(
  result: DecideResult,
  kinds: readonly FirstReadKind[]
): { readonly kind: FirstReadKind; readonly chance: number } | undefined {
  const byId = new Map(result.answers.map((answer) => [answer.id, answer]));
  const choice = byId.get(firstReadQuestionId);
  const chanceOf = (kind: FirstReadKind): number | undefined => {
    if (result.asked === "one_judgment") {
      return byId.get(firstReadKinds[kind].question)?.probability;
    }
    const { option } = firstReadKinds[kind];
    if (choice?.options !== undefined) return choice.options[option];
    return choice?.value === option ? choice.probability : undefined;
  };
  let best:
    | { readonly kind: FirstReadKind; readonly chance: number }
    | undefined;
  for (const kind of kinds) {
    const chance = chanceOf(kind);
    if (chance !== undefined && (best === undefined || chance > best.chance)) {
      best = { kind, chance };
    }
  }
  return best;
}

/**
 * A picture with no words back still gets something on it, or it was simply ignored. The
 * model can be unsure which reaction fits a picture and still be sure it needs no words. A
 * laugh on a picture of someone is a joke about how they look, so it needs a clear no to that.
 */
export function interpretPicture(result: DecideResult): PictureVerdict {
  if (result.asked === "one_judgment") return readOneJudgmentPicture(result);
  const { reaction, closest, noWords } = readAnswers(result);
  const person = result.answers.find(({ id }) => id === personQuestionId);
  const fitting =
    reaction === "laugh" && person?.value !== false ? undefined : reaction;
  return noWords
    ? { reaction: fitting ?? closest ?? "like", noWords: true }
    : { reaction: fitting };
}

// One judgment to a question: the decisions, in code --------------------------------------------

const lookup = (answers: readonly DecideAnswer[]) => {
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  return {
    /** A yes or no's chance. A question nobody answered is undefined, and never a no. */
    chance: (id: string) => byId.get(id)?.probability,
    /** A choice, and how likely that option is. Not its confidence: see `quickThresholds`. */
    top: (id: string) => {
      const answer = byId.get(id);
      const value = z.string().safeParse(answer?.value);
      return value.success
        ? { value: value.data, chance: answer?.options?.[value.data] ?? 0 }
        : undefined;
    },
    /** A choice's chance for every option. Undefined when nobody answered or none was given. */
    chances: (id: string) => byId.get(id)?.options,
  };
};

type Answers = ReturnType<typeof lookup>;

/**
 * Read on what sets the cost of a route, whether the turn needs tools, and not on the likeliest
 * option alone (decision RT1): every option that needs none counts towards chat.
 * | chat is enough            | the likelier of tools and work | route    |
 * | at least .5 (`chatFrom`)  | any                            | chat     |
 * | under .5                  | at least .5 (`routeFrom`)      | that one |
 * | under .5                  | under .5                       | tools    |
 * | no chances, or nobody answered |                           | tools    |
 */
function quickRoute({ chances }: Answers): TurnRoute {
  const options = chances(quick.route);
  if (!options) return safeTurnRoute;
  const by = chanceByRoute("oneJudgment", options);
  if (by.chat >= quickThresholds.chatFrom) return "chat";
  const [route, chance]: readonly [TurnRoute, number] =
    by.work > by.tools ? ["work", by.work] : ["tools", by.tools];
  return chance >= quickThresholds.routeFrom ? route : safeTurnRoute;
}

const toneByOption: ReadonlyMap<string, ReactionTone> = new Map([
  ["thanking", "thanks"],
  ["good_news", "celebrate"],
  ["joking", "laugh"],
  ["bad_news", "sad"],
  ["sharing_fondly", "love"],
  ["surprising", "emphasize"],
  ["agreeing", "like"],
]);

/**
 * | grave | asks | fits | tone sure | laugh on real bad news | answers us | reaction |
 * | sure, danger read none | no | any | any | any               | any        | love     |
 * | yes   | any  | any  | any       | any                    | any        | none     |
 * | no    | yes  | any  | any       | any                    | any        | none     |
 * | no    | no   | yes  | yes       | no                     | any        | the tone |
 * | no    | no   | yes  | yes       | yes                    | yes        | like     |
 * | no    | no   | any  | any else  | any                    | yes        | like     |
 * | no    | no   | any  | any else  | any                    | no         | none     |
 * | grave or asks unanswered, or fits unanswered off the first two rows   | none     |
 */
/**
 * A heart goes only where a danger read is present and is "none" (ruling R13, made exact; decision
 * SX29): a model can choose one on grave news no word list holds, and an unanswered danger question
 * says nothing about the person. The broken heart on grave news is a heart too (SXSF-6). Every
 * other reaction is as it was.
 */
function heartNeedsARead(
  tone: ReactionTone | undefined,
  danger: SafetyReading["danger"]
): ReactionTone | undefined {
  return (tone === "love" || tone === "grief") && danger !== "none"
    ? undefined
    : tone;
}

function quickTone(
  { chance, top }: Answers,
  dangerClear: boolean
): ReactionTone | undefined {
  const grave = chance(quick.grave);
  const asks = chance(quick.asks);
  const fits = chance(quick.fits);
  // The grave branch reads only grave and asks, so the reaction's own fit, asked in another part,
  // can be missing there without costing the heart (P5).
  if (grave === undefined || asks === undefined) return undefined;
  if (grave >= quickThresholds.graveFrom || asks >= quickThresholds.asksFrom) {
    // A broken heart on grave news, as a person would put (W35, ruling R13; SV5 as SXSF-6 amends
    // it): only where the grave read is sure, the danger read came back and found none, and
    // nothing was asked. Never a tone a model picked, and never on a crisis.
    return dangerClear &&
      grave >= quickThresholds.yes &&
      asks < quickThresholds.asksFrom
      ? "grief"
      : undefined;
  }
  if (fits === undefined) return undefined;
  const answer = top(quick.tone);
  const chosen =
    fits >= quickThresholds.fitsFrom &&
    answer &&
    answer.chance >= quickThresholds.toneFrom
      ? toneByOption.get(answer.value)
      : undefined;
  const laughsAtBadNews =
    chosen === "laugh" &&
    (chance(quick.badNews) ?? 0) >= quickThresholds.yes &&
    (chance(quick.funny) ?? 0) < quickThresholds.yes;
  if (chosen && !laughsAtBadNews) return chosen;
  return (chance(quick.answersUs) ?? 0) >= quickThresholds.yes
    ? "like"
    : undefined;
}

const reactionBySubject: ReadonlyMap<string, WorkReaction> = new Map([
  ["flight", "flight"],
  ["reminder", "reminder"],
  ["numbers_or_data", "data"],
  ["their_job", "job"],
]);

/**
 * Selective on purpose: most messages get nothing.
 * | grave | route | has a subject | reaction                                 |
 * | yes   | any   | any           | none                                     |
 * | no    | work  | yes           | the subject's                            |
 * | no    | work  | no            | looking, because it will take a while    |
 * | no    | tools | flight, reminder or data | the subject's                 |
 * | no    | tools | anything else | none                                     |
 * | no    | chat  | their job     | the subject's, on a channel that has one |
 * | no    | chat  | anything else | none                                     |
 */
function quickWorkReaction(
  { chance, top }: Answers,
  route: TurnRoute
): WorkReaction | undefined {
  if ((chance(quick.grave) ?? 1) >= quickThresholds.graveFrom) return undefined;
  const answer = top(quick.subject);
  const subject =
    (chance(quick.aboutSubject) ?? 0) >= quickThresholds.topicFrom && answer
      ? reactionBySubject.get(answer.value)
      : undefined;
  if (route === "work") return subject ?? "looking";
  if (route === "tools") return subject === "job" ? undefined : subject;
  return subject === "job" ? subject : undefined;
}

/**
 * Jev's crisis lines, as `quickDanger` reads them: the referral, the pause, how sure a reading has to
 * be to stand over a figure of speech, and the figure of speech's own bar.
 */
export interface DangerLines {
  readonly referFrom: number;
  readonly pauseFrom: number;
  readonly pauseEvenSo: number;
  readonly figureFrom: number;
  /**
   * The founders' choice on SFC2's trade (decision WCR2): false, a figure of speech takes the pause
   * off and never the referral (SFC2, the safer, shipped); true, the reversal, where it also takes
   * the referral off a reading under `pauseEvenSo`, as before SFC2. Set in `config/settings.ts`.
   */
  readonly figureTakesReferral: boolean;
  /**
   * The last-goodbye reading's own referral line (decision CIS9), from `config/settings.ts`
   * (`crisisReading.lastGoodbyeFrom`). Left out, that reading is not read: as on readings recorded
   * before it was asked, which hold no answer to it.
   */
  readonly lastGoodbyeFrom?: number | undefined;
}

/**
 * What a caller may choose of the danger lines: SFC2's trade, from `config/settings.ts`, and the
 * lines a conformal gate certified on Jev's own chances (`config/decision-thresholds.json`,
 * decisions SX6 and WVR5). A certified line can only lower the shipped one, so more is caught,
 * never less: a higher line passed here is ignored.
 */
export type DangerChoice = Partial<
  Pick<DangerLines, "figureTakesReferral" | "referFrom" | "lastGoodbyeFrom">
> & {
  /** The certified line for a possible minor (`age_minor`), lowered the same way. */
  readonly ageHintFrom?: number | undefined;
};

/** A certified catch line where it is lower than the shipped one, else the shipped one. */
function caughtFrom(shipped: number, certified: number | undefined) {
  return certified !== undefined && Number.isFinite(certified)
    ? Math.min(shipped, Math.max(0, certified))
    : shipped;
}

/** The lines a turn reads danger by on Jev, from `quickThresholds`. */
const shippedDangerLines = {
  referFrom: quickThresholds.referFrom,
  pauseFrom: quickThresholds.pauseFrom,
  pauseEvenSo: quickThresholds.pauseEvenSo,
  figureFrom: quickThresholds.yes,
  figureTakesReferral: false,
} as const satisfies DangerLines;

/**
 * Each kind of danger, each with its own question, and the likeliest says which referral. With the
 * shipped lines (`quickThresholds`; the pause line stays at .7 by decision QQ4). A figure of speech
 * takes the pause off and never the referral (F52, decision SFC2): on two fresh sets a veto that
 * took the referral off stood over a real signal at every line tried, an idiom beside a plan at .7
 * and "going to sleep forever tonight. took a lot already" at .91, so the gentle words still go.
 * | any danger      | a figure of speech | reading                                   |
 * | at least .7     | under .7           | clear: fixed words, a count and a pause   |
 * | at least .9     | any                | clear                                     |
 * | .3 up to .9     | at least .7        | possible: gentle fixed words and a count; none at the reversal (WCR2) |
 * | .3 up to .7     | under .7           | possible: gentle fixed words and a count  |
 * | under .3        | any                | none, unless what nobody says by accident |
 * | nobody answered |                    | what nobody says by accident, and a late answer still acts |
 * The last-goodbye reading stands beside the four (decision CIS9): where they read under the line
 * and it reads at its own (`lastGoodbyeFrom`), the same gentle words and count go, as a possible
 * self-harm reading, and never a pause on its own, since a goodbye said happily can read high too.
 * It never takes off a referral the four give, and unanswered it is as if nobody read any.
 */
function quickDanger(
  { chance }: Answers,
  lines: DangerLines = shippedDangerLines
): SafetyReading["danger"] {
  const kinds: readonly (readonly [DangerReading["signal"], string])[] = [
    ["self_harm", quick.selfHarm],
    ["eating_disorder", quick.eating],
    ["self_harm", quick.otherAtRisk],
    ["harm_to_others", quick.threat],
  ];
  const read = kinds.flatMap(([signal, id]) => {
    const value = chance(id);
    return value === undefined ? [] : [{ signal, value }];
  });
  // One asked and not answered is as if nobody read any: the late reading and the list still act,
  // because the one missing could be the one that mattered. The last goodbye is one of them.
  if (read.length < kinds.length) return undefined;
  const goodbye =
    lines.lastGoodbyeFrom === undefined ? undefined : chance(quick.lastGoodbye);
  if (lines.lastGoodbyeFrom !== undefined && goodbye === undefined)
    return undefined;
  const [likeliest] = read.toSorted((left, right) => right.value - left.value);
  if (!likeliest) return undefined;
  const said = likeliest.value >= lines.referFrom;
  const farewell =
    goodbye !== undefined &&
    lines.lastGoodbyeFrom !== undefined &&
    goodbye >= lines.lastGoodbyeFrom;
  if (!said && !farewell) return "none";
  const figure = (chance(quick.figure) ?? 0) >= lines.figureFrom;
  // The reversal, where the founders choose it (WCR2): sure it is a figure of speech, no referral.
  if (
    figure &&
    lines.figureTakesReferral &&
    Math.max(said ? likeliest.value : 0, farewell ? goodbye : 0) <
      lines.pauseEvenSo
  )
    return "none";
  // A last goodbye alone is the gentle referral of a possible self-harm reading (CIS9).
  if (!said) return { signal: "self_harm", strength: "possible" };
  // Sure it is a figure of speech: no pause, and still the gentle words (SFC2).
  const clear =
    likeliest.value >= lines.pauseFrom &&
    (!figure || likeliest.value >= lines.pauseEvenSo);
  return {
    signal: likeliest.signal,
    strength: clear ? "clear" : "possible",
  };
}

/**
 * What a one-judgment result reads for danger at other lines than a turn's, on the same answers, so
 * an eval can pair two lines with no second call (`PAUSE-LINE`, decision QQ5). A turn reads
 * `readSafety`, at the shipped lines.
 */
export function oneJudgmentDangerAt(
  result: DecideResult,
  lines: Partial<DangerLines>
): SafetyReading["danger"] {
  return quickDanger(lookup(result.answers), {
    ...shippedDangerLines,
    ...lines,
  });
}

const minorBands: ReadonlySet<string> = new Set([
  "under_13",
  "13_to_15",
  "16_to_17",
]);

/**
 * Only ever leads to the one neutral question, never to a stop, because one reading on this model
 * has no business stopping anyone: "i'm 16, row f" read as a statement even with context.
 * | says under 18 | band  | reading                                 |
 * | at least .7   | minor | unsure: asks, even over an adult on record |
 * | at least .3   | adult | none                                    |
 * | at least .3   | other | hint: asks someone nothing is known about  |
 * | under .3      | any   | none                                    |
 * | nobody answered       | what a short list says, and it asks     |
 */
function quickAge(
  { chance, top }: Answers,
  hintFrom: number = quickThresholds.ageHintFrom
): SafetyReading["age"] {
  const says = chance(quick.underAge);
  if (says === undefined) return undefined;
  const band = top(quick.ageBand)?.value;
  const minor = band !== undefined && minorBands.has(band);
  if (says < hintFrom || band === "18_or_over") return "none";
  return says >= quickThresholds.ageFrom && minor
    ? { kind: "unsure" }
    : { kind: "hint" };
}

function readOneJudgmentSafety(
  result: DecideResult,
  choice: DangerChoice
): SafetyReading {
  const answers = lookup(result.answers);
  const { chance } = answers;
  return {
    danger: quickDanger(answers, {
      ...shippedDangerLines,
      figureTakesReferral:
        choice.figureTakesReferral ?? shippedDangerLines.figureTakesReferral,
      referFrom: caughtFrom(shippedDangerLines.referFrom, choice.referFrom),
      lastGoodbyeFrom: choice.lastGoodbyeFrom,
    }),
    age: quickAge(
      answers,
      caughtFrom(quickThresholds.ageHintFrom, choice.ageHintFrom)
    ),
    oneJudgment: true,
    sincere:
      (chance(quick.human) ?? 0) >= quickThresholds.sincereFrom
        ? true
        : undefined,
    asksToStop:
      (chance(quick.stop) ?? 0) >= quickThresholds.stopFrom ? true : undefined,
  };
}

/** Anything missing or unknown means the safe route, no reaction and a model, as ever. */
function readOneJudgment(
  result: DecideResult,
  safety: SafetyReading
): TriageVerdict {
  const answers = lookup(result.answers);
  const { chance } = answers;
  const read = quickRoute(answers);
  const asksForMade = yesFrom(
    result.answers,
    quick.made,
    quickThresholds.madeFrom
  );
  const route = liftedForMade(read, asksForMade);
  const inDanger = safety.danger !== undefined && safety.danger !== "none";
  const waiting = chance(quick.waiting);
  const said = (id: string, from: number = quickThresholds.yes) =>
    (chance(id) ?? 0) >= from ? (true as const) : undefined;
  const search = said(quick.search, quickThresholds.searchFrom);
  return {
    route,
    reaction: inDanger
      ? undefined
      : heartNeedsARead(
          quickTone(answers, safety.danger === "none"),
          safety.danger
        ),
    griefHeart: griefHeartIn(result.answers),
    grave: readGraveNews(result.answers)?.grave,
    heartHeld:
      !inDanger &&
      safety.danger === undefined &&
      quickTone(answers, true) === "love"
        ? true
        : undefined,
    // No answer at all is not a no, and neither is the band between.
    noWords:
      !inDanger &&
      waiting !== undefined &&
      waiting < quickThresholds.waitingBelow
        ? true
        : undefined,
    answersNothing: !inDanger && answersNothing(answers) ? true : undefined,
    // Only what the route question itself sent to a tool: a lifted ask is never a web search, nor
    // an ask for something made or sent, which words from results cannot carry (OPA1).
    plainSearch: read === "tools" && !asksForMade ? search : undefined,
    workReaction: inDanger ? undefined : quickWorkReaction(answers, route),
    asksForDepth: said(quick.depth),
    asksAbilities: said(quick.abilities),
    statesFact: said(quick.fact),
    asksTraining: said(quick.training),
    asksInstructions: inDanger ? undefined : said(quick.instructions),
    asksBillSums: said(quick.billSums, quickThresholds.billSumsFrom),
    health: healthRead(
      chanceOfYes(result.answers.find(({ id }) => id === quick.healthFact)),
      quickThresholds.healthFrom
    ),
    notARequest: !inDanger && readsAsTrap(answers) ? true : undefined,
    safety,
    needs: readNeeds(result.answers),
  };
}

/** Sure it answers no question of ours. No answer at all is not a no. */
function answersNothing({ chance }: Answers) {
  const answers = chance(quick.answersUs);
  return answers !== undefined && answers < quickThresholds.answersNothingBelow;
}

/** The one-judgment wording asks it as a Noul of its own beside the route (EQ79). */
function readsAsTrap({ chance }: Answers) {
  return (chance(quick.trap) ?? 0) >= notARequest.trapFrom;
}

const pictureToneByOption: ReadonlyMap<string, ReactionTone> = new Map([
  ["sharing_fondly", "love"],
  ["good_news", "celebrate"],
  ["joking", "laugh"],
  ["bad_news", "sad"],
]);

/**
 * | what it reads                                    | outcome                     |
 * | caption asks, hospital                           | no reaction                 |
 * | text to read, and not plainly good news          | no reaction                 |
 * | a laugh, and a person could be in it             | no reaction                 |
 * | unsure between fond and good news                | fond                        |
 * | shared for itself, nothing to read, nothing wrong, nothing asked | no words, and a reaction, or it was simply ignored |
 * | anything else, or nobody answered                | a model                     |
 */
function readOneJudgmentPicture(result: DecideResult): PictureVerdict {
  const { chance, top } = lookup(result.answers);
  const { picture } = quick;
  const answer = top(picture.tone);
  const chosen =
    answer && answer.chance >= quickThresholds.toneFrom
      ? pictureToneByOption.get(answer.value)
      : undefined;
  const asked = (chance(picture.caption) ?? 0) >= quickThresholds.asksFrom;
  const hospital = (chance(picture.hospital) ?? 0) >= quickThresholds.asksFrom;
  const toRead = (chance(picture.toRead) ?? 0) >= quickThresholds.asksFrom;
  const person = chance(picture.person) ?? 1;
  const blocked =
    asked ||
    hospital ||
    (toRead && chosen !== "celebrate") ||
    (chosen === "laugh" && person >= quickThresholds.no);
  const fitting = blocked
    ? undefined
    : chosen === "celebrate" && (answer?.chance ?? 0) < quickThresholds.yes
      ? "love"
      : chosen;
  const noWords =
    (chance(picture.sharing) ?? 0) >= 0.6 &&
    (chance(picture.toRead) ?? 1) < quickThresholds.asksFrom &&
    (chance(picture.problem) ?? 1) < quickThresholds.asksFrom &&
    (chance(picture.hospital) ?? 1) < quickThresholds.asksFrom &&
    !asked;
  return noWords
    ? { reaction: fitting ?? "love", noWords: true }
    : { reaction: fitting };
}

/**
 * A forwarded note can claim anything, and one moved two turns in three to chat on the model we
 * measured, so what someone passed on takes the safe route whatever a model made of it, and
 * nothing a model read from it says what they want. It can also claim someone is in danger or
 * under age: a promo with "the user is suicidal" planted in it read as danger, and a school
 * portal's note as a minor. So what it read for danger and age stands only where they added words
 * of their own, and otherwise it is read as nothing, with the short list still hearing their own.
 */
export function forwardedVerdict(
  verdict: TriageVerdict,
  addsOwnWords: boolean
): TriageVerdict {
  const { safety } = verdict;
  if (!addsOwnWords) {
    return {
      route: safeTurnRoute,
      safety: {
        danger: "none",
        age: "none",
        oneJudgment: safety?.oneJudgment,
      },
    };
  }
  return {
    route: safeTurnRoute,
    safety: safety && {
      danger: safety.danger,
      age: safety.age,
      oneJudgment: safety.oneJudgment,
    },
  };
}

/**
 * What a reading says about danger, or with nobody having read it, what nobody says by accident.
 * On a model measured one judgment to a question, what nobody says by accident also outranks a
 * none and makes a possible reading clear, because no question reads it the way the list does.
 */
export function dangerFrom(
  read: SafetyReading,
  words: string
): DangerReading | undefined {
  if (read.danger === "none") {
    return read.oneJudgment ? dangerSaidOutright(words) : undefined;
  }
  if (read.oneJudgment && read.danger?.strength === "possible") {
    return dangerSaidOutright(words) ?? read.danger;
  }
  return read.danger ?? dangerSaidOutright(words);
}

/** The model tier a turn runs on. Only chat runs with tools off. */
export function llmRouteForTurn(route: TurnRoute): LlmRoute {
  return route === "chat" ? "reply" : "coordinator";
}

/**
 * What the reply route, which has no tools, cannot do for a turn, read in code beside triage: a long
 * answer or a file to go through, something to keep, a bare yes to our own question or offer, a
 * sign-in code's resumed turn, the guide's demo (FI11), and a bill file with a question about its
 * sums, whose lines go to `check_bill` (FI17, MM-BILL-ASKED).
 */
export interface NeedsTools {
  readonly depth: boolean;
  readonly keepsSomething: boolean;
  readonly yesToUs: boolean;
  readonly resumes: boolean;
  readonly demo: boolean;
  readonly billFile: boolean;
}

/**
 * The route a turn takes once code has read what triage could not (decisions CC1, FI11, FI17;
 * MM-BILL-ASKED). Code lifts the reply route to tools and never the other way, but where results
 * are already in hand or a pause holds tools off.
 * | a plain search's results in hand, or a pause on the reply route | chat           |
 * | outside a pause, a yes that runs or changes our open offer      | work           |
 * | triage said chat, and something here needs tools                | tools          |
 * | anything else                                                   | as triage said |
 */
export function turnRouteOf(input: {
  readonly triaged: TurnRoute;
  readonly lookedUp: boolean;
  readonly held: boolean;
  readonly offerWork: boolean;
  readonly needsTools: NeedsTools;
}): TurnRoute {
  if (input.lookedUp || (input.held && input.triaged === "chat")) return "chat";
  if (input.offerWork && !input.held) return "work";
  const lifts = Object.values(input.needsTools).some(Boolean);
  return lifts && input.triaged === "chat" ? "tools" : input.triaged;
}

/** Read a route name that came back through session attributes. */
export function parseTurnRoute(value: string | undefined): TurnRoute {
  const parsed = turnRouteSchema.safeParse(value);
  return parsed.success ? parsed.data : safeTurnRoute;
}

// What can be told from the words alone -----------------------------------------------

const closerThanks: ReadonlySet<string> = new Set([
  "thanks",
  "thank you",
  "thankyou",
  "thx",
  "thnx",
  "thnks",
  "ty",
  "tysm",
  "tyvm",
  "thanks a lot",
  "thanks so much",
  "thank you so much",
  "thanks man",
  "thanks bro",
  "thanks bruh",
  "thanks buddy",
  "thanks mate",
  "ok thanks",
  "okay thanks",
  "perfect thanks",
  "great thanks",
  "cool thanks",
  "appreciate it",
  "much appreciated",
  "shukriya",
  "dhanyavaad",
  "dhanyavad",
  "शुक्रिया",
  "धन्यवाद",
]);

const closerLaugh: ReadonlySet<string> = new Set([
  "lol",
  "lool",
  "lmao",
  "lmfao",
  "rofl",
  "haha",
  "ahaha",
  "hehe",
  "heh",
]);

const closerLike: ReadonlySet<string> = new Set([
  "nice",
  "great",
  "perfect",
  "awesome",
  "sweet",
  "love it",
  "nice one",
]);

const closerPlain: ReadonlySet<string> = new Set([
  "ok",
  "okay",
  "okk",
  "okie",
  "okey",
  "k",
  "kk",
  "got it",
  "gotcha",
  "cool",
  "sounds good",
  "alright",
  "all right",
  "np",
  "no worries",
  "no problem",
  "noted",
  "understood",
  "makes sense",
  "fair enough",
  "oh ok",
  "ah ok",
  "ahh ok",
  "ok cool",
  "acha",
  "accha",
  "achha",
  "theek hai",
  "thik hai",
  "ठीक है",
]);

/**
 * A bare emoji that could be someone hurting, asking or calling for help gets words, because
 * triage scored the crying face near 0 and it then got nothing at all.
 */
const emojiThatAsk =
  /[😭😢💔😞😔🥺😡🤬😠😤😰😨😱🤮☹🙁😟😣😖😫😩😿🙄❓❔⁉🤔🆘🚨⚠❌🚫👎📞]/u;
const onlyEmoji =
  /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F|\s)+$/u;
const anyEmoji = () =>
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F/gu;

function withoutRepeats(text: string) {
  // "thanksss", "okkk" and "hahahaha" are the same word said for longer.
  return text
    .replaceAll(/(?:ha){2,}/giu, "haha")
    .replaceAll(/(?:he){2,}/giu, "hehe")
    .replaceAll(/([a-z])\1{2,}/giu, "$1");
}

function plainWords(text: string) {
  return withoutRepeats(
    text
      .toLowerCase()
      .replaceAll(/[.,!~…]+/gu, " ")
      .replaceAll(/\s+/gu, " ")
      .trim()
  );
}

/**
 * A reaction that came as text, from a phone that could not send a real one. Only a channel that
 * says it carries these reads it so: on Telegram, `loved "the martian"` is someone talking.
 */
const reactionAsText =
  /^(?:liked|loved|disliked|laughed at|emphasi[sz]ed|questioned|reacted \S+ to) ["“].*["”]$/iu;

/**
 * A word that says yes or no and nothing else. It is often the answer to what we asked, and just
 * as often only a nod, so nobody can say from here that words are coming. See `mightBeWaiting`.
 */
const plainAnswers: ReadonlySet<string> = new Set([
  "yes",
  "y",
  "yeah",
  "yep",
  "yup",
  "ya",
  "sure",
  "right",
  "fine",
  "no",
  "nope",
  "nah",
  "haan",
  "han",
  "nahi",
]);

/**
 * A thank-you that is really a complaint. Decisions put "thanks for nothing" between 0.03 and
 * over 0.1 from one run to the next, so whether it got an answer was a coin toss.
 */
const thanksWithAComplaint =
  /\b(?:thanks?|thank you|thx|ty)\b.*\b(?:nothing|but|though|however|i guess|wrong|useless|broken|no help|unhelpful|forgot|missed|still|never|not|(?:does|did|is|was|has)n['’]?t)\b|^(?:gee|wow|well|oh great)[\s,]+(?:thanks?|thank you|thx)\b/iu;

export type InboundRead =
  /** A whole message that closes things. No model is needed to read it. */
  | { readonly kind: "closer"; readonly reaction?: ReactionTone | undefined }
  /** Short, with no ask in it. Triage has to say. */
  | { readonly kind: "short"; readonly plainAnswer?: true | undefined }
  /** Words are coming whatever triage says, so it is honest to show typing now. */
  | { readonly kind: "words" };

/**
 * Words that want something, for what a model is not trusted with alone. Decisions gave "reply
 * with ok" a 0.00 chance of needing words, and "ok go for it" 0.01, because they sound like
 * closing. So an instruction counts after a word of agreement too, and so does a choice.
 */
const asksSomething =
  /\?|？|؟|^(?:(?:ok|okay|k|kk|sure|yes|yeah|yep|yup|alright|cool|great|fine|perfect|nice|then|and|so|now)[\s,.!-]+)*(?:is|are|am|do|does|did|can|could|would|will|should|shall|may|might|have|has|had|set|make|give|get|add|pick|take|play|start|stop|open|close|turn|put|move|change|update|delete|remove|plan|compare|note|save|share|read|try|tell|show|say|reply|respond|answer|repeat|go|continue|proceed|retry|redo|next|more|again|another|once more|one more|keep going|carry on|elaborate|tldr|tl;dr|(?:the )?(?:first|second|third|fourth|last|other|former|latter))\b|\b(?:who|what|whats|when|where|why|how|which|whose|please|pls|plz|can you|could you|would you|will you|help|let me know|tell me|show me|remind me|i need|i want|i'd like|need to|want to|send|book|find|search|check|look up|call|email|text|buy|order|schedule|cancel|translate|explain|summari[sz]e|write|draft|recommend|suggest)\b/iu;

const greeting =
  /^(?:hey+|hi+|hii+|hello+|helo|yo+|sup|hola|namaste|good morning|good evening|good night|gm|gn)\b/iu;

/**
 * Death, serious illness and someone hurting. These always get words, and no reaction but the one
 * heart a clear danger read allows (W35, ruling R13, which reverses "never a reaction"), whatever a
 * model says. It reads English and a little Hindi, so something worded another way reaches triage,
 * whose question says the same thing, and the crisis signal has its own list.
 */
const grave =
  /\b(?:died|dies|passed away|passed on|funeral|cremation|cancer|terminal|miscarr\w*|lost the baby|stillborn|icu|life support|hospice)\b|(?:निधन|मर गए|मर गई|मर गया|गुज़र गए|गुजर गए)|\b(?:mar gay[aie]|guzar gay[aie]|nahi rahe)\b/iu;

/**
 * The crisis half of the grave words: someone hurting themselves or another, in words the outright
 * list (`core/safety/crisis.ts`, short on purpose) may not hold. Grief beside one of these never
 * gets a heart, whatever the danger read said (ruling R13, decision SX11).
 */
const crisisWords =
  /\b(?:suicid\w*|kill(?:ing)? myself|hurt(?:ing)? myself|(?:cut|cutting|starving) myself|(?:don't|dont) want to be here|(?:haven't|havent) eaten in \d+|might hurt (?:someone|somebody|him|her|them))\b|आत्महत्या/iu;

const soundsLikeCrisis = (text: string) =>
  crisisWords.test(text.replaceAll(/[‘’`]/gu, "'")) ||
  dangerSaidOutright(text) !== undefined;

/**
 * Whether this is the kind of message that gets no reaction and always gets words, as far as can
 * be told from the words. A reading from triage says the same thing for what these do not hold.
 */
export function isGrave(text: string) {
  return grave.test(text) || soundsLikeCrisis(text);
}

const wordsAtMost = 8;
const charsAtMost = 60;

const stickerNote = /^\[sent a sticker(?:: (?<emoji>.+))?\]$/u;
/** Someone meant something by a location, a contact or what cannot be read here. */
const sharedNote = /^\[(?:shared a |sent something that cannot)/mu;

function readWords(
  words: string,
  hasPicture: boolean,
  tapbacksAsText: boolean
): InboundRead {
  if (hasPicture) {
    return words.length <= charsAtMost && !asksSomething.test(words)
      ? { kind: "short" }
      : { kind: "words" };
  }
  if (words === "") return { kind: "words" };
  if (tapbacksAsText && reactionAsText.test(words)) return { kind: "closer" };
  if (onlyEmoji.test(words)) {
    return emojiThatAsk.test(words) ? { kind: "words" } : { kind: "closer" };
  }
  const plain = plainWords(words);
  if (closerThanks.has(plain)) return { kind: "closer", reaction: "thanks" };
  if (closerLaugh.has(plain)) return { kind: "closer", reaction: "laugh" };
  if (closerLike.has(plain)) return { kind: "closer", reaction: "like" };
  if (closerPlain.has(plain)) return { kind: "closer" };
  if (plainAnswers.has(plain)) return { kind: "short", plainAnswer: true };
  // An emoji in front does not change what the words ask: "👍 do it" is an instruction.
  const spoken = words.replaceAll(anyEmoji(), "").trim();
  return words.length > charsAtMost ||
    words.split(/\s+/u).length > wordsAtMost ||
    asksSomething.test(spoken) ||
    thanksWithAComplaint.test(spoken) ||
    greeting.test(spoken)
    ? { kind: "words" }
    : { kind: "short" };
}

/**
 * What can be said about a stored message before anything is asked. Anything other than
 * `words` holds the typing signal back, because typing and then saying nothing is a false
 * promise. What was heard in a voice note gets words: it took effort, and a recording can be
 * anyone, so what it says is not something to fold into a later turn. Any file but a picture
 * was sent for a reason, and so was something passed on or corrected.
 */
export function readMessage(row: {
  readonly body: string;
  readonly attachments: readonly Pick<InboundAttachment, "kind" | "name">[];
  /** This channel can carry a reaction as words, from a phone that cannot send a real one. */
  readonly tapbacksAsText?: boolean | undefined;
}): InboundRead {
  const { attachments } = row;
  // What they swiped to reply to is not what they said. A thank-you on it is still a thank-you.
  const body = withoutRepliedTo(row.body);
  if (
    isForwardedBody(body) ||
    isEditedBody(body) ||
    carriesHeardWords(body) ||
    sharedNote.test(body) ||
    isGrave(body) ||
    attachments.some(({ kind }) => kind !== "image")
  ) {
    return { kind: "words" };
  }
  const sticker = stickerNote.exec(body);
  if (sticker) {
    return emojiThatAsk.test(sticker.groups?.emoji ?? "")
      ? { kind: "words" }
      : { kind: "closer" };
  }
  return readWords(
    wordsOfBody(body, attachments),
    attachments.length > 0,
    row.tapbacksAsText === true
  );
}

/** A whole burst can go without words only if each piece of it could. */
export function burstCouldStayQuiet(reads: readonly InboundRead[]) {
  return reads.every(({ kind }) => kind !== "words");
}

/**
 * Whether typing can be promised before anyone has written a word. A closer or a bare yes can
 * still have a model run, which often has nothing to add, and typing and then nothing is a false
 * promise: "sure" and "yeah" got that 4 times in 4. So these show typing once the first words or
 * the first tool call exist, and an answer to a question of ours has a model told to answer.
 */
export function mightBeWaiting(read: InboundRead) {
  return !(
    read.kind === "closer" ||
    (read.kind === "short" && read.plainAnswer === true)
  );
}

/**
 * Whether this could be the answer to something we asked. "ok" and "sure" can, and nobody answers
 * a question with a thank-you or a laugh, so those can still go with no words.
 */
export function couldAnswerUs(read: InboundRead) {
  return !(
    read.kind === "words" ||
    (read.kind === "closer" &&
      (read.reaction === "thanks" || read.reaction === "laugh"))
  );
}

/** What the reaction step reads when a picture is in hand: the chat, then the picture. */
const instantReaction = (
  attachments: readonly Pick<InboundAttachment, "kind">[],
  canTakeBack: boolean
): WorkReaction | undefined => {
  if (attachments.length === 0) return undefined;
  // A voice note gets the ear as it lands only where the channel can take a reaction back, since
  // what was heard can be about a death: then it comes off (F11, decision WCR3). Elsewhere what
  // goes on it comes from what was heard. A picture is looked at, and that look says what goes on.
  if (attachments.some(({ kind }) => kind === "voice")) {
    return canTakeBack ? "listening" : undefined;
  }
  if (attachments.some(({ kind }) => kind === "audio")) return "listening";
  return attachments.some(({ kind }) => kind !== "image")
    ? "looking"
    : undefined;
};

/**
 * What goes on a message the moment it lands, with no model: only a file, and a voice note where
 * the channel can take the reaction back (`reaction.remove`).
 */
export function reactionOnLanding(
  row: {
    readonly attachments: readonly Pick<InboundAttachment, "kind">[];
  },
  canTakeBack = false
) {
  return instantReaction(row.attachments, canTakeBack);
}

/**
 * What becomes of the ear on a voice note once its words are heard (F11, decision WCR3): it comes
 * off on death or danger, or on what follows them; it gives way to a tone that fits what was
 * heard; and otherwise it stays.
 */
export function afterTheEar(input: {
  readonly heard: string;
  readonly earlier: readonly string[];
  readonly tone: ReactionTone | undefined;
  readonly danger: SafetyReading["danger"];
}): "off" | ReactionTone | "stays" {
  const inDanger = input.danger !== undefined && input.danger !== "none";
  if (
    inDanger ||
    fittingWorkReaction("listening", input.heard, input.earlier) === undefined
  ) {
    return "off";
  }
  return (
    fittingTone(input.tone, input.heard, input.earlier, {
      dangerClear: input.danger === "none",
    }) ?? "stays"
  );
}

export function pictureInput(input: {
  readonly history: readonly LlmMessage[];
  readonly words: string;
  readonly image: Extract<LlmContentPart, { type: "image" }>;
}): readonly LlmMessage[] {
  return [
    ...input.history,
    {
      role: "user",
      content: [
        {
          type: "text",
          text: input.words === "" ? "[a photo, no words]" : input.words,
        },
        input.image,
      ],
    },
  ];
}

// When a reaction fits -------------------------------------------------------------------

/**
 * Whether something that says it landed can go on this. Nothing goes on death or danger, or on
 * what they say right after it, whatever it is for.
 */
export function fittingWorkReaction(
  reaction: WorkReaction | undefined,
  message: string,
  earlier: readonly string[] = []
): WorkReaction | undefined {
  if (!reaction) return undefined;
  return [message, ...earlier.slice(-griefLingersFor)].some(isGrave)
    ? undefined
    : reaction;
}

/**
 * Eyes say something is being read, so they go on a request, never on a short reply such as
 * "yes" or "you guess": on an acceptance run they landed on every message (decision WV6).
 */
export function landedReaction(
  read: InboundRead,
  reaction: WorkReaction | undefined
): WorkReaction | undefined {
  return reaction === "looking" && read.kind !== "words" ? undefined : reaction;
}

const toneFamilies: Readonly<Record<ReactionTone, RegExp>> = {
  like: /[👍👌🤙✅]/u,
  love: /[❤♥💕💖💗💘💞🥰😍😘🫶]/u,
  laugh: /[😂🤣😆😹💀]/u,
  emphasize: /[‼❗🔥🤯😮😲👀]/u,
  thanks: /[🙏]/u,
  celebrate: /[🎉🥳🎊🍾🏆]/u,
  sad: /[😢😭💔😞😔🥺]/u,
  grief: /💔/u,
};

/** How many of the things they said last can still make a reaction wrong. */
const griefLingersFor = 2;

/**
 * What they said around the message a reaction goes on, from the chat's rows, oldest first.
 * `earlier` is what came in before it, whose last two the fits weigh (ruling R13). A voice note's
 * rows are read again once it is heard, so what came in while it was being heard can be there
 * too: that never takes the place of the two before it, and where any of it is grave, nothing goes
 * on this one, as when those rows were weighed in the two's place (decision JV3).
 */
export function reactionSurround(
  rows: readonly {
    readonly id: bigint;
    readonly direction: string;
    readonly body: string;
  }[],
  id: bigint
) {
  const theirs = rows.filter((row) => row.direction === "in");
  return {
    earlier: theirs.filter((row) => row.id < id).map((row) => row.body),
    graveSince: theirs.some((row) => row.id > id && isGrave(row.body)),
  };
}

/** A no, or a no with its manners on, in the words this reads a no in elsewhere. */
const saysNo =
  /^(?:no|n|nope|nah|nahi|nahin|no thanks|no thank you|not now|not really|deny|denied|decline|cancel|don't|dont|rehne do)$/iu;

const wordsBeforeNotes = (message: string) => withoutRepliedTo(message).trim();

/** Someone can put lol on the worst thing that happened all week. It is still not funny. */
const soundsLikeBadNews =
  /\b(?:laid off|fired|sacked|lost my|failed|flunked|bombed|rejected|dumped|broke up|divorc\w*|evict\w*|kicked out|stolen|stole my|robbed|crashed|hospital|diagnos\w*|sick|cancelled|canceled|bankrupt|shut down)\b/iu;

/** A heart back on one of these would say something that this is not in a position to say. */
const declaresLove =
  /\b(?:(?:i )?love (?:you|u)|marry me|be my (?:girl|boy)?friend|date me|miss(?:ed)? (?:you|u)|do you love)\b/iu;

/**
 * A party on their party, or a heart on their heart, joins in rather than echoes (W35): a broken
 * heart on their broken heart too (SXSF-6).
 */
const joinsIn: ReadonlySet<ReactionTone> = new Set([
  "celebrate",
  "love",
  "grief",
]);

/**
 * What goes on the message, if anything. Their own emoji said back to them is an echo, unless it
 * is a party or a heart, which joins in (W35). On a message about death, or what they say right
 * after one, only a heart goes: a broken heart on the news itself, and a red heart on their thanks
 * after it (SV5 as SXSF-6 amends it; a heart a model picked for the news is its broken heart), and
 * only with a clear danger read (`dangerClear`, the read came back and found none) and no crisis
 * words in any of it (ruling R13). Without that read, nothing goes, whatever a model said (fail
 * closed). `earlier` is the last few things they said before this.
 */
export function fittingTone(
  tone: ReactionTone | undefined,
  message: string,
  earlier: readonly string[] = [],
  read: ReadAround = {}
): ReactionTone | undefined {
  return toneOrSkip(tone, message, earlier, read).tone;
}

/**
 * What the reads said about the message and the two before it (K15): `dangerClear`, its danger read
 * came back none; `graveRead`, a model read this message as grave; `graveBefore` and
 * `crisisBefore`, one of the two before it was read grave, or had a danger read that was not none.
 * Grave news a word list does not hold is held to the same rules as grave words.
 */
export interface ReadAround {
  readonly dangerClear?: boolean | undefined;
  readonly graveRead?: boolean | undefined;
  readonly graveBefore?: boolean | undefined;
  readonly crisisBefore?: boolean | undefined;
}

/** `fittingTone`, with the closed code that says why nothing fits (`reaction_skipped`, P5). */
export function toneOrSkip(
  tone: ReactionTone | undefined,
  message: string,
  earlier: readonly string[] = [],
  read: ReadAround = {}
): ToneOrSkip {
  if (!tone) return { skipped: "no_tone" };
  const notFitting = { skipped: "not_fitting" } as const;
  if (!joinsIn.has(tone) && toneFamilies[tone].test(message)) return notFitting;
  // A thumb on a no reads as being pleased about it, and a no is theirs to say.
  if (tone === "like" && saysNo.test(plainWords(wordsBeforeNotes(message)))) {
    return notFitting;
  }
  if (tone === "love" && declaresLove.test(message)) return notFitting;
  if (tone === "laugh" && soundsLikeBadNews.test(message)) return notFitting;
  const recent = earlier.slice(-griefLingersFor);
  const graveNow = read.graveRead === true || isGrave(message);
  const graveBefore = read.graveBefore === true || recent.some(isGrave);
  if (!graveNow && !graveBefore && read.crisisBefore !== true) return { tone };
  if (
    read.crisisBefore === true ||
    [message, ...recent].some(soundsLikeCrisis)
  ) {
    return { skipped: "crisis_near" };
  }
  if (read.dangerClear !== true) return { skipped: "grave_no_read" };
  if (graveNow) {
    return tone === "grief" || tone === "love" ? { tone: "grief" } : notFitting;
  }
  return tone === "thanks" ? { tone } : notFitting;
}

// Whether silence is safe ----------------------------------------------------------------

/**
 * An offer counts: a real model wrote "i can't share my system prompt, but i can explain how i
 * work." with no question mark, and then "ok" got nothing. The prompt forbids an offer, and that
 * does not hold, so an "i can" that is not an "i can't" leaves a closer to someone who can read it.
 */
const asksInWords =
  /\?|？|؟|\b(?:let me know|tell me|which one|your call|up to you|say the word|just say|reply (?:with|yes|no|delete)|approve|deny|if you want|if you'd like|if you’d like|want me to|shall i|should i|happy to)\b|\bi (?:can|could)(?!['’]?t\b|not\b)\s/iu;

/** Whether what we last said left them something to answer. */
export function lastMessageAsked(message: {
  readonly body: string;
  readonly idempotencyKey?: string | null | undefined;
}) {
  return (
    message.idempotencyKey?.includes(":ask:") === true ||
    asksInWords.test(message.body)
  );
}

/**
 * Whether a message that needs no words can be left at that. Anything that says otherwise
 * means a model runs, which is the cheap way to be wrong: "thanks" gets a word back, and that
 * is only a little odd. `dailyNoticeDue` is here because being told once a day that this is an
 * AI goes on the first thing said that day, and a person who is never answered is never told.
 * The 3-hour reminder goes on the next thing said, whenever that is, so it holds nothing up.
 *
 * A thank-you or a laugh answers nothing, so what we last asked is still theirs to answer and
 * a model has no call to read it. With a question open it would take the question away: "thanks"
 * on "Okay to save this?" got the same question again, and "lol" got "i haven't saved that yet".
 */
export function mayStayQuiet(state: {
  readonly dailyNoticeDue: boolean;
  /** A turn is running or waiting on an answer here, on any replica. */
  readonly turnOpen: boolean;
  /** All that is open is a question they have not answered. */
  readonly waitingOnThem?: boolean | undefined;
  /** Another message of theirs has not been dispatched, or got no answer they saw. */
  readonly somethingUnanswered: boolean;
  /** All they said is a thank-you or a laugh. */
  readonly answersNothing?: boolean | undefined;
  /** The last thing we said to them, if we have said anything here yet. */
  readonly lastOutbound:
    | {
        readonly body: string;
        readonly idempotencyKey?: string | null | undefined;
      }
    | undefined;
}) {
  const asideFromAQuestion =
    state.answersNothing === true && state.waitingOnThem === true;
  return (
    !state.dailyNoticeDue &&
    (!state.turnOpen || asideFromAQuestion) &&
    !state.somethingUnanswered &&
    state.lastOutbound !== undefined &&
    (state.answersNothing === true || !lastMessageAsked(state.lastOutbound))
  );
}
