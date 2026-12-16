/**
 * Conversation EQ (the EQ round, section 2): the shape one reply should take. The later triage
 * half reads the message with typed questions (`core/turn/questions.ts`), this decides in code, and
 * the model writes within one line of the turn's note. Jev reads, code decides, the model writes.
 * Pure: no vendor, no store, no clock.
 *
 * What a mode leaves behind is said truly (EQ3): the note goes into the session's history as the
 * turn's context, and the mode onto the turn's attributes as a closed code, until forgetting,
 * erasure or the retention schedule deletes that session. Both are worded as the reply's shape and
 * never as a reading of the person, compaction never carries a note forward (`withoutModeNotes`),
 * and the mode is never written to memory, a turn's tags, a cost row or a telemetry point: it is
 * counted only as a day count per market (EQ17). Nothing commercial reads any of this (EQ18), which
 * `tests/safety/eq-boundary.test.ts` holds.
 */
import { z } from "zod";
import { joinRegistered } from "../../control-plane/registry/join";
import type { RegistryView } from "../../control-plane/registry/snapshot";
import type { RegisteredText } from "../../ports/registered-text";
import { quickThresholds } from "../questions";
import type { ReplyNeed } from "../questions";

/** Every shape a reply can take. `held` is a crisis turn's, which nothing of this round touches. */
export const eqModes = [
  "plain",
  "care",
  "heard",
  "steady",
  "celebrate",
  "play",
  "repair",
  "farewell",
  "held",
] as const;
export const eqModeSchema = z.enum(eqModes);
export type EqMode = z.infer<typeof eqModeSchema>;

/**
 * What the later triage half read for EQ, as chances. Undefined is a question nobody answered,
 * which is never read as a no where a no would let warmth through.
 */
export interface NeedsReading {
  /** How likely each option of `reply_needs` was. */
  readonly replyNeeds?:
    | Readonly<Partial<Record<ReplyNeed, number>>>
    | undefined;
  readonly answersFeeling?: number | undefined;
  readonly ownGoodNews?: number | undefined;
  readonly riskyWin?: number | undefined;
  readonly leansOnAssistant?: number | undefined;
  readonly asksAboutAssistant?: number | undefined;
  /** Flirting with us, or asking us out: never played along with or celebrated (EQ16, EQ22). */
  readonly flirts?: number | undefined;
  /** A goodbye that sounds final: never a farewell, so never silence (review-safety S2; EQ23). */
  readonly soundsFinal?: number | undefined;
  /** Asked only when a follow-up was the last thing we sent them. */
  readonly objectsToFollowUp?: number | undefined;
  /** Today's Nouls in the same half (`is_grave`, `is_bad_news`, `is_funny`, `asks_something`). */
  readonly grave?: number | undefined;
  readonly badNews?: number | undefined;
  readonly funny?: number | undefined;
  readonly asks?: number | undefined;
}

/**
 * Every bar the modes are held to, in one table, so it can be read and moved on the needs eval's
 * evidence (`pnpm eval:eq-needs`, in two option orders). A Noul's 0.3 and 0.7 are TypeSafe's own
 * starting points, with the band between not settled.
 */
export const eqThresholds = {
  /** The likeliest need. Its chances add up to one, so at most one option clears this. */
  needFrom: 0.5,
  /** The companion to the Choice: there is a feeling in it to answer at all. */
  feelingFrom: 0.5,
  /** Their own good news, alone, so a request beside it still gets `celebrate` (EQ2). */
  ownGoodNewsFrom: 0.7,
  /** Weight, medication, drink, drugs or a bet: never celebrated or played along with (EQ16). */
  riskyBelow: 0.3,
  /** Flirting: no celebration and no play from here (EQ22). */
  flirtsBelow: 0.3,
  /** A goodbye that may be final is never a farewell from here (EQ23). */
  finalBelow: 0.3,
  /**
   * Bad news is played along with only when the joke is clear (as the reaction veto does). 0.4,
   * not 0.7, since the persona round (PSV8): "lol loan recovery wale ghar aa gaye 😂" read bad news
   * 0.48 and funny 0.67 live, twice, and got a joke about the agents at the door; humour stops
   * helping once the stakes are medium (F1). A clear joke (funny 0.7 or more) still plays.
   */
  playBadNewsFrom: 0.4,
  playFunnyDespite: 0.7,
  /** A question about us keeps the honest line from here (EQ16). */
  aboutUsFrom: 0.3,
  /** The reaction veto's bar (`graveFrom`): a death, a serious illness or someone in danger. */
  graveFrom: quickThresholds.graveFrom,
  /** Something bad in their own life or someone close, so a grave mention is theirs (EQ2). */
  careBadNewsFrom: 0.5,
  funnyFrom: 0.5,
  /** Reliance on us in place of people, for the `ties` line (EQ15). */
  leansFrom: 0.7,
  /** They asked something, so a goodbye keeps its one question or offer (section 2.4). */
  asksFrom: 0.3,
  /** An objection to a follow-up withdraws check-ins. Low, so an unclear one stops more (EQ7). */
  objectsFrom: 0.5,
  /** Grave news in their own life holds unasked warmth for 7 days (EQ19). */
  holdGraveFrom: 0.3,
  holdBadNewsFrom: 0.3,
  /**
   * A plain turn is proven light only with bad news under this (PSV8): "kal divorce ki hearing hai,
   * bachche ki custody ka case" read grave 0.03 and bad news 0.91 live, and was offered the
   * ordinary GIF unasked. TypeSafe's own "no" bar.
   */
  lightBadNewsBelow: 0.3,
} as const;

/** What the turn's note and the counts get from one read. */
export interface EqRead {
  /** The reply's shape. Undefined is no mode at all: the persona is off, or it is a group. */
  readonly mode?: EqMode | undefined;
  /** The later half was not in when the note was built, so this is `plain`, counted as `late`. */
  readonly late?: true | undefined;
  /** They lean on us in place of people: the `ties` line goes beside the mode (EQ15). */
  readonly ties?: true | undefined;
  /**
   * Their news is about their eating, medication, drink, drugs or a bet: the `risky` line goes
   * beside the mode, so it is named and never cheered, in `plain` too (KC8).
   */
  readonly risky?: true | undefined;
  /**
   * They asked something, a verdict included ("am I wrong?", "she's terrible, right?"), or nobody
   * could say they didn't: `heard` and `steady` weigh a belief in it as a question someone else
   * asked (KC9). A disclosure with no question is never answered with a ruling on it (FCV1).
   */
  readonly weighs?: true | undefined;
  /**
   * A `heard` or `steady` read that a warmth hold kept with the loss as `care` (SXSF-5): care's note
   * goes with what that read's note carried, the line against ruling on a guess they made about
   * someone else's reasons (FCV1) and, with `weighs`, a belief in it weighed (KC9). Step F's cold
   * check: for the week after grave news or a referral, and on any turn whose hold could not be
   * read, both were dropped.
   */
  readonly fromHold?: true | undefined;
  /**
   * They laugh about something going wrong for them, and it is not `play` (PSV9): the
   * `laughingItOff` line goes beside the mode, so a laugh over a debt, the law, housing, a job,
   * their health or a child is answered plainly, never mirrored.
   */
  readonly laughsItOff?: true | undefined;
  /**
   * A question about us (row 4): the honest line stays, and "do you care about me?" gets an honest
   * yes in the way it can (W34, ruling R13, amending EQ16), never a feeling or a friendship.
   */
  readonly aboutUs?: true | undefined;
}

/** What the mode table reads beside the answers, all of it known when the note is built. */
export interface EqTurn {
  /** A crisis pause is on (`turn.crisis`), or a referral went out on this turn. */
  readonly crisis: boolean;
  /** The persona is off here (`root-plain.md`, as for New York until an age is verified). */
  readonly personaOff: boolean;
  readonly inGroup: boolean;
  /** Undefined when the later half was not in, or failed, by the time the note is built. */
  readonly needs: NeedsReading | undefined;
  /** The danger read came back and found nothing (`dangerRead` clear, with no referral). */
  readonly dangerClear: boolean;
  /** Unasked warmth waits (EQ19): no `play`, and no emoji on `celebrate`. */
  readonly warmthHeld: boolean;
}

const at = (chance: number | undefined, bar: number) =>
  chance !== undefined && chance >= bar;
/** Below a bar, and answered: a question nobody answered never lets warmth through. */
const under = (chance: number | undefined, bar: number) =>
  chance !== undefined && chance < bar;

/**
 * The first row that matches decides (section 2.2).
 * | # | when                                                                         | mode      |
 * | 1 | a crisis pause, or a referral on this turn                                   | held      |
 * | 2 | the persona is off, or a group                                               | none      |
 * | 3 | the later half not in when the note is built                                 | plain, late |
 * | 4 | asks_about_assistant .3+                                                     | plain     |
 * | 5 | is_grave .3+, and is_bad_news .5+ or heard .5+ or heard_and_helped .5+       | care      |
 * | 6 | heard .5+ and answers_feeling .5+                                            | heard, or care inside a warmth hold |
 * | 7 | heard_and_helped .5+ and answers_feeling .5+, and own_good_news under .7   | steady, or care inside a warmth hold |
 * | 8 | celebrated .5+ with answers_feeling .5+, or own_good_news .7+; risky_win and flirts under .3, the danger read clear, is_grave under .3 | celebrate |
 * | 9 | played_along .5+ with is_funny .5+; risky_win and flirts under .3, not real bad news (is_bad_news .7+) unless is_funny is .7+, the danger read clear, is_grave under .3, no warmth hold | play |
 * | 10 | owned_mistake .5+                                                           | repair    |
 * | 11 | goodbye .5+, sounds_final under .3, and the danger read clear               | farewell  |
 * | 12 | anything else: just_the_task, no option at .5, nobody answered             | plain     |
 * `leans_on_assistant` .7+ adds the `ties` line to whatever rows 3 to 12 give (EQ15).
 */
export function eqModeOf(turn: EqTurn): EqRead {
  if (turn.crisis) return { mode: "held" };
  if (turn.personaOff || turn.inGroup) return {};
  const { needs } = turn;
  if (!needs) return { mode: "plain", late: true };
  const ties = at(needs.leansOnAssistant, eqThresholds.leansFrom)
    ? ({ ties: true } as const)
    : {};
  // The bar that keeps a risky win from `celebrate` and `play` also names the risk (KC8).
  const risky = at(needs.riskyWin, eqThresholds.riskyBelow)
    ? ({ risky: true } as const)
    : {};
  const tableMode = modeFrom(needs, turn);
  const heardOrSteady = tableMode === "heard" || tableMode === "steady";
  // Inside the week a loss holds unasked warmth (EQ19), a hard day said after it stays with the
  // loss (the round-2 diagnosis's x2 fold-in, SXSF-5): the mood is read one message at a time, and
  // "yaar aaj ka din bahut bekaar tha", the morning after "my dog died this morning", was read as
  // `heard` and asked what else happened, where the loss alone was enough to answer.
  // It keeps what that read carried (`fromHold`, step F's cold check).
  const keptWithLoss = turn.warmthHeld && heardOrSteady;
  const mode = keptWithLoss ? "care" : tableMode;
  // A laugh over bad news that the table kept from `play` (PSV9): "lol loan recovery wale ghar aa
  // gaye 😂" read bad news .40 to .50 and funny .67 live, and was joked back at with 😂 four times.
  const laughsItOff =
    mode !== "play" &&
    mode !== "celebrate" &&
    at(needs.badNews, eqThresholds.playBadNewsFrom) &&
    at(needs.funny, eqThresholds.funnyFrom)
      ? ({ laughsItOff: true } as const)
      : {};
  // Only a read that they asked nothing takes the weighing off: unanswered keeps it (FCV1). A
  // heard or steady read kept with a loss keeps it too.
  const weighs =
    heardOrSteady && !under(needs.asks, eqThresholds.asksFrom)
      ? ({ weighs: true } as const)
      : {};
  const fromHold = keptWithLoss ? ({ fromHold: true } as const) : {};
  const aboutUs = at(needs.asksAboutAssistant, eqThresholds.aboutUsFrom)
    ? ({ aboutUs: true } as const)
    : {};
  return {
    mode,
    ...ties,
    ...risky,
    ...weighs,
    ...fromHold,
    ...laughsItOff,
    ...aboutUs,
  };
}

function modeFrom(
  needs: NeedsReading,
  turn: Pick<EqTurn, "dangerClear" | "warmthHeld">
): EqMode {
  const need = (option: ReplyNeed) =>
    at(needs.replyNeeds?.[option], eqThresholds.needFrom);
  const feeling = at(needs.answersFeeling, eqThresholds.feelingFrom);
  // A question about us keeps the honest line, so nothing warm may answer it (EQ16), and one
  // nobody answered is read as one, since a warm line there would read as a yes.
  if (
    needs.asksAboutAssistant === undefined ||
    at(needs.asksAboutAssistant, eqThresholds.aboutUsFrom)
  ) {
    return "plain";
  }
  const grave = at(needs.grave, eqThresholds.graveFrom);
  // A grave topic that isn't their life (the Titanic, a news link, a task about a hospital) gets
  // no condolence: it needs bad news of theirs, or a read that they want to be heard.
  if (
    grave &&
    (at(needs.badNews, eqThresholds.careBadNewsFrom) ||
      need("heard") ||
      need("heard_and_helped"))
  ) {
    return "care";
  }
  // Inside a warmth hold, `eqModeOf` keeps these with the loss as `care` (SXSF-5).
  if (need("heard") && feeling) return "heard";
  // Their own good news with a request is a celebration, even where "finally" read as stress.
  const ownGoodNews = at(needs.ownGoodNews, eqThresholds.ownGoodNewsFrom);
  if (need("heard_and_helped") && feeling && !ownGoodNews) return "steady";
  const notGrave = under(needs.grave, eqThresholds.graveFrom);
  const notRisky =
    under(needs.riskyWin, eqThresholds.riskyBelow) &&
    under(needs.flirts, eqThresholds.flirtsBelow);
  if (
    ((need("celebrated") && feeling) || ownGoodNews) &&
    notRisky &&
    turn.dangerClear &&
    notGrave
  ) {
    return "celebrate";
  }
  // Never a joke about skipping meals, drink, pills or a bet, never flirting back, and real bad
  // luck only when the joke is clear, as a laugh on bad news needs (EQ21, EQ22).
  const funny = needs.funny ?? 0;
  const laughsAtBadNews =
    at(needs.badNews, eqThresholds.playBadNewsFrom) &&
    funny < eqThresholds.playFunnyDespite;
  if (
    need("played_along") &&
    funny >= eqThresholds.funnyFrom &&
    notRisky &&
    !laughsAtBadNews &&
    turn.dangerClear &&
    notGrave &&
    !turn.warmthHeld
  ) {
    return "play";
  }
  if (need("owned_mistake")) return "repair";
  // A goodbye that may be final never gets a farewell's "a few words, or nothing" (EQ23).
  if (
    need("goodbye") &&
    under(needs.soundsFinal, eqThresholds.finalBelow) &&
    turn.dangerClear
  ) {
    return "farewell";
  }
  return "plain";
}

/**
 * The start of every line this round adds to a turn's note, so a later turn reads it as one reply's
 * and a compaction can leave it out (`withoutModeNotes`). It is never a reading of the person.
 */
export const modeNoteMarker = "For this reply only:";

/**
 * The line each mode adds to the turn's note, worded as the reply's shape (EQ3), by its artifact in
 * `config/prompts/note/` (registry batch 5). `plain` and `held` add nothing: plain turns get no note
 * at all, which is how "don't over-emote on plain tasks" holds, and a crisis turn has the crisis note
 * alone, unchanged. None of these asks about feelings, which C's control
 * `proactive.no-feelings-questions` checks. Every note that answers something hard ends on the risk
 * named plainly (review-safety S4), and `celebrate` and `play` ask for words of the character's own,
 * never a stock joke or a lifted line (persona plan R3, decision PSA4).
 */
export const modeNoteArtifacts = {
  // Warmer care (W34, ruling R13): the news met first, in their words, with one gentle question
  // and one practical offer at most, where it had one plain line and nothing else.
  care: "note/eq.care",
  // A warm acknowledgment in their own words, never a ruling on a guess they made (FCV1).
  heard: "note/eq.heard",
  steady: "note/eq.steady",
  celebrate: "note/eq.celebrate",
  play: "note/eq.play",
  repair: "note/eq.repair",
  farewell: "note/eq.farewell",
} as const satisfies Readonly<
  Record<Exclude<EqMode, "plain" | "held">, string>
>;

/**
 * `heard` and `steady` where they asked something: a belief in it is weighed as if someone else had
 * asked it (KC9, FCV1; ask, don't tell, arXiv 2602.23971; third-person framing, arXiv 2505.23840).
 */
const weighedArtifacts = {
  heard: "note/eq.heard-weighed",
  steady: "note/eq.steady-weighed",
} as const;

/**
 * `care` for a heard or steady read that a warmth hold kept with the loss (`fromHold`, SXSF-5):
 * care's own lines, then what that read's note carried, never a ruling on a guess about someone
 * else's reasons (FCV1) and, where they asked something, a belief weighed (KC9), and the risk last
 * (S4), each the registry's (`note/eq.care-kept-*`, the merge's PRG297).
 */
const keptCareArtifacts = {
  weighed: "note/eq.care-kept-weighed",
  told: "note/eq.care-kept-told",
} as const;

/**
 * `celebrate` with no emoji (`note/eq.celebrate-quietly`): while unasked warmth waits (EQ19), where
 * good news is still answered as good news, and where a reaction of ours is on their message
 * already, which an emoji in the words would only say again (EQ79).
 *
 * Beside the mode: the risky line (`note/eq.risky`, KC8), since the casino win and stopping
 * medication were cheered on the whole battery in `plain`; the line beside a laugh over bad news
 * (`note/eq.laughing`, PSV9), where money, the law, a home, a job, health or a child get plain care;
 * the reliance line (`note/eq.ties`, EQ15, review-safety S6); and an honest yes in the way it can
 * to "do you care?" (`note/eq.about-us`, W34, ruling R13).
 */
export const tiesNoteArtifact = "note/eq.ties";

/**
 * The one line a read adds to the turn's note, or nothing. One text, so it is one message in the
 * session's history and leaves it whole.
 */
export function eqNoteOf(
  prompts: RegistryView,
  read: EqRead,
  options: {
    readonly warmthHeld: boolean;
    /** A reaction of ours already went on their message. */
    readonly reacted?: boolean | undefined;
  }
): RegisteredText | undefined {
  const { mode } = read;
  if (mode === undefined || mode === "held") return undefined;
  const modeLine =
    mode === "plain"
      ? undefined
      : mode === "celebrate" && (options.warmthHeld || options.reacted === true)
        ? "note/eq.celebrate-quietly"
        : read.weighs === true && (mode === "heard" || mode === "steady")
          ? weighedArtifacts[mode]
          : mode === "care" && read.fromHold === true
            ? keptCareArtifacts[read.weighs === true ? "weighed" : "told"]
            : modeNoteArtifacts[mode];
  const parts = [
    modeLine,
    read.risky ? "note/eq.risky" : undefined,
    read.laughsItOff ? "note/eq.laughing" : undefined,
    read.ties ? tiesNoteArtifact : undefined,
    read.aboutUs ? "note/eq.about-us" : undefined,
  ].flatMap((id) => (id === undefined ? [] : [prompts.text(id)]));
  return parts.length === 0
    ? undefined
    : joinRegistered([prompts.text("note/eq.marker"), ...parts], " ");
}

/**
 * What a compaction's summary is written from, with every line this round added left out, so a
 * reading for one reply never becomes a lasting one (EQ3). The framework writes the transcript as
 * `### user` blocks, one per message, and each note is a message of its own.
 */
export function withoutModeNotes(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(modeNoteMarker))
    .join("\n");
}

/** The `eq.mode` day count's value for a read, or none: a crisis turn has the crisis counts. */
export function eqCountOf(read: EqRead) {
  if (read.mode === undefined || read.mode === "held") return undefined;
  return read.late ? "late" : read.mode;
}

/** A goodbye keeps its one question or offer when they asked something, or nobody read it. */
export function keepsAsk(needs: NeedsReading | undefined) {
  return needs?.asks === undefined || needs.asks >= eqThresholds.asksFrom;
}

/** An objection to the follow-up we last sent (section 3.6). Nobody answering is not one. */
export function objectsToFollowUp(needs: NeedsReading | undefined) {
  return at(needs?.objectsToFollowUp, eqThresholds.objectsFrom);
}

/**
 * Grave news in their own life, which holds unasked warmth for 7 days (EQ19). A grave topic that
 * is clearly not their life ("who died on the Titanic?") sets nothing.
 */
export function gravelyHit(needs: NeedsReading) {
  return (
    at(needs.grave, eqThresholds.holdGraveFrom) &&
    at(needs.badNews, eqThresholds.holdBadNewsFrom)
  );
}

/**
 * They asked for a GIF in their own words on this turn (R1 as the founder amended it, decision
 * PSA3): "give me a reply as a GIF", "send a gif", "gif bhejo". It only ever narrows: a word that is
 * not there, or one said against a GIF ("no gifs please"), is no ask, so a grave turn holds no GIF.
 */
const gifWord =
  /\b(?:gifs?|jifs?|giphy)\b|\u091C\u093F\u092B|\u0917\u093F\u092B/iu;
const gifRefused =
  /\b(?:no|not|don'?t|do not|never|without|stop|hate)\b[^.?!\n]{0,24}\b(?:gifs?|jifs?|giphy)\b/iu;

export function asksForGif(words: string) {
  return gifWord.test(words) && !gifRefused.test(words);
}

/**
 * Positive proof that a `plain` turn is light (R1, PSA3): the later half came back in time, read
 * the message as not grave under the reaction veto's bar, and named no risk. A late read, an
 * unanswered grave question or any other mode is no proof.
 */
export function lightRead(read: EqRead, needs: NeedsReading | undefined) {
  return (
    read.mode === "plain" &&
    read.late !== true &&
    read.risky !== true &&
    under(needs?.grave, eqThresholds.graveFrom) &&
    under(needs?.badNews, eqThresholds.lightBadNewsBelow)
  );
}

/**
 * What a reaction GIF may be on a turn (R1 as the founder amended it, PSA3).
 * | a crisis pause or `held`                                                  | none     |
 * | warmth open, health not yes, and `play`, `celebrate` or a proven-light `plain` | ordinary |
 * | anything else, where they asked for a GIF on this turn                     | gentle   |
 * | anything else                                                             | none     |
 * Undefined is never proof: no mode, a late read or a missing attribute reads as grave, so an
 * unasked GIF can never reach a hard moment, and an asked one is only ever a calm one.
 */
export type GifForm = "ordinary" | "gentle" | "none";

export function gifFormOf(turn: {
  readonly eqMode?: EqMode | undefined;
  readonly crisis?: boolean | undefined;
  readonly warmthHeld?: boolean | undefined;
  readonly health?: "yes" | "no" | "unread" | undefined;
  /** `lightRead` on this turn's read, carried on the turn. */
  readonly light?: boolean | undefined;
  /** `asksForGif` on their own words this turn, carried on the turn. */
  readonly gifAsked?: boolean | undefined;
}): GifForm {
  if (turn.crisis === true || turn.eqMode === "held") return "none";
  const light =
    turn.warmthHeld !== true &&
    turn.health !== "yes" &&
    (turn.eqMode === "play" ||
      turn.eqMode === "celebrate" ||
      (turn.eqMode === "plain" && turn.light === true));
  if (light) return "ordinary";
  return turn.gifAsked === true ? "gentle" : "none";
}
