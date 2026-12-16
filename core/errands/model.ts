/**
 * Errands (wave 7, 7A; decisions ER1 onwards). An errand is one thing we carry for a person, with a
 * handle they can name: "#2". A job (a background task tree), a watch (a monitor), a routine (a
 * schedule with a worker), a reminder (a schedule that says something) and a loose end the person
 * or we still owe (an open loop) are each one errand, numbered per person in the order they began.
 * The rows that hold the work stay the truth of where it is: an errand's state is read from them
 * every time, and the errand row adds only what they lack (the handle, a pause, how it ended, the
 * plan a restart needs). An offer is what we said we could do next, as data: what a yes does, the
 * values it is bound to, where it came from and until when it stands, so a yes, a number, a button
 * or a reaction can take it up in code. See docs/architecture.md section 6, "Errands and offers".
 * Pure.
 */
import { z } from "zod";
import { storedWordsSchema } from "../control-plane/registry/pieces";
import type { KeptWords } from "../control-plane/registry/pieces";

// Errands -------------------------------------------------------------------------------------

export const errandKinds = [
  "job",
  "watch",
  "routine",
  "reminder",
  "loop",
  /** Typed steps advanced by code (wave 8, 8A): `core/errands/machine.ts`. */
  "chain",
  /** An automation built by talking, or a countdown (wave 8, 8B): `core/automations/model.ts`. */
  "automation",
  /** A trip from a ticket of theirs, its flights watched (wave 9, 9C): `core/trips/model.ts`. */
  "trip",
] as const;
export type ErrandKind = (typeof errandKinds)[number];

/**
 * What a stretch's forget ("since", "this conversation", "forget everything") does to an errand of
 * each kind (B4; its cold check on registry 7b, PRG294): the work it stops, whose words go with it,
 * a job and a chain; or a standing thing of theirs, a watch, a routine, a reminder, a loose end, an
 * automation or a trip, which stays as it is, its words and its name among them, theirs to stop by
 * name, as "forget X" reaches it, since its own rows (a monitor, a schedule, a workstream) keep their
 * words through a stretch too. A kind added above does not compile until it is said here.
 */
const inAStretch: Readonly<Record<ErrandKind, "stops" | "stays">> = {
  job: "stops",
  chain: "stops",
  watch: "stays",
  routine: "stays",
  reminder: "stays",
  loop: "stays",
  automation: "stays",
  trip: "stays",
};

/** The kinds of errand whose words a stretch's forget takes, as it stops their work: its work. */
export function kindsAStretchStops(): readonly ErrandKind[] {
  return errandKinds.filter((kind) => inAStretch[kind] === "stops");
}

/**
 * Where an errand is, as a person would put it. `running`: work under way. `waiting`: it waits on
 * them (a question, or a loose end that is theirs). `paused`: they paused it. `watching` and
 * `scheduled`: a watch or a schedule standing until its time. The rest are ends.
 */
const errandStates = [
  "running",
  "waiting",
  "paused",
  "watching",
  "scheduled",
  "done",
  "failed",
  "cancelled",
] as const;
export type ErrandState = (typeof errandStates)[number];

const endStates: ReadonlySet<ErrandState> = new Set([
  "done",
  "failed",
  "cancelled",
]);

export function errandHasEnded(state: ErrandState) {
  return endStates.has(state);
}

/** How an errand ended, on its row, for when the rows that held its work are gone. */
export const errandOutcomes = ["done", "failed", "cancelled"] as const;
export type ErrandOutcome = (typeof errandOutcomes)[number];

/** "#2". The one way a handle is written, to a person and to a model. */
export function handleText(handle: number) {
  return `#${String(handle)}`;
}

/** What a restart needs of a job, kept while it is open and while an offer to restart it stands. */
/**
 * The most of one part of a plan its errand keeps (decision SXS2-P3b-7): a part's whole assignment,
 * its kind's own plan included (a flight part's `flightAssignment` is at most 8,000), so a restart
 * starts it from all of it. A part of one kind's job is at most 1,000, as `start_task` takes it.
 */
export const planPartKept = 8000;

export const errandPlanSchema = z.object({
  kind: z.string().min(1).max(40),
  label: z.string().min(1).max(60),
  request: z.string().max(4000),
  assignment: z.string().max(8000),
  parts: z.array(z.string().max(planPartKept)).max(6).optional(),
  /**
   * Each part's own kind, in the parts' order, for one plan of parts of different kinds (decision
   * SXS2-P3b-1): a plan starts again as its parts' kinds, never as the root's.
   */
  partKinds: z.array(z.string().min(1).max(40)).max(6).optional(),
  vouchedHosts: z.array(z.string().max(253)).max(40),
  /**
   * The sites a held document's remake leaves out (SCP3): a yes to make it again without the page
   * it rested on starts the job again with that site here, and its workers record nothing read from
   * it and are listed no search result of it (`leftOutSitesOf`). Kept on a later restart.
   */
  leftOut: z.array(z.string().min(1).max(253)).max(10).optional(),
  /**
   * A press that commits them was made on it, confirmed or not (TF25), kept here because its job's
   * evidence goes once its result is delivered: nothing of ours invites a restart after one.
   */
  afterPress: z.literal(true).optional(),
  /**
   * What they asked and what the job is told, and each part's words, by their pieces (registry
   * batch 7b, decision PRG238), which a restart words its new job from: the text above is for a
   * card and a log alone. A plan kept before the cutover holds its text as legacy pieces.
   */
  asked: storedWordsSchema,
  told: storedWordsSchema,
  partsTold: z.array(storedWordsSchema).max(6).optional(),
});
/**
 * A plan as its row keeps it: the schema's shape, its words kept words (PRG255), which only the
 * job's own writer makes and the column's read gives back. `errandPlanSchema` checks a row's plan's
 * shape and never makes a plan's words: what it parses is plain JSON, which no reader of a plan's
 * words takes.
 */
export type ErrandPlan = Omit<
  z.infer<typeof errandPlanSchema>,
  "asked" | "told" | "partsTold"
> & {
  readonly asked: KeptWords;
  readonly told: KeptWords;
  readonly partsTold?: readonly KeptWords[] | undefined;
};

/** A pick a finished job kept, as its card showed it, for "get me the second one" days later. */
export const resultPickSchema = z.object({
  number: z.number().int().min(1).max(6),
  title: z.string().min(1).max(120),
  site: z.string().min(1).max(80),
  link: z.url().max(2000),
  price: z.string().max(40).optional(),
  facts: z.string().max(120).optional(),
});
export type ResultPick = z.infer<typeof resultPickSchema>;

/** One errand as the door, the note, the board and the tools read it. Code's words only. */
export interface ErrandView {
  readonly id: string;
  readonly handle: number;
  readonly kind: ErrandKind;
  readonly label: string;
  readonly state: ErrandState;
  /** Epoch ms. */
  readonly createdAt: number;
  /** Epoch ms, once it has ended. */
  readonly endedAt?: number | undefined;
  /** A job's task root, a monitor's or a schedule's id, or an open loop's id. */
  readonly sourceId: string;
  /** Where it is, in code's words: "2 min in, 4 sources read", "last ₹23,990", "daily at 8:00 am". */
  readonly detail?: string | undefined;
  /** What it waits on them for. */
  readonly question?: string | undefined;
  /** A job's parts, by their place from 1, each with its own state. */
  readonly steps?:
    | readonly {
        readonly place: number;
        readonly label: string;
        readonly state: ErrandState;
      }[]
    | undefined;
  /** What a finished job kept, while the market keeps messages. */
  readonly picks?: readonly ResultPick[] | undefined;
  /** It stopped on a limit or broke, so "keep going" can take it up again from its plan. */
  readonly mayKeepGoing?: boolean | undefined;
  /**
   * Something that commits them was pressed on it, confirmed or not (TF25): the note offers no
   * restart in its words, since a redo could order twice. Only they can ask for one.
   */
  readonly afterPress?: boolean | undefined;
  /**
   * A loose end's due day on their clock, YYYY-MM-DD, read by code from `dueSaid`, which the note
   * shows beside it so a wrong reading is seen (ON-DUE-OWED).
   */
  readonly dueOn?: string | undefined;
  readonly dueSaid?: string | undefined;
  /** Who a loose end is owed to, besides them and us, in their words. */
  readonly owedTo?: string | undefined;
  /** A job under way: how far, for a status line in fixed words. */
  readonly progress?:
    | {
        readonly stage: "queued" | "running" | "checking";
        /** Epoch ms it started. */
        readonly since: number;
        readonly sourcesRead: number;
        readonly partsDone?: number | undefined;
        readonly partsTotal?: number | undefined;
      }
    | undefined;
  /** A watch's last reading, as its alert would say it: "₹23,990". */
  readonly lastValue?: string | undefined;
  /** A routine's or a reminder's next time, epoch ms. */
  readonly nextAt?: number | undefined;
  /** A routine with a run under way now, and that run's id. */
  readonly runningRun?: string | undefined;
}

/** Errands still somebody's business: shown in "status", the board and the note's open half. */
export function openErrands(errands: readonly ErrandView[]) {
  return errands.filter(({ state }) => !errandHasEnded(state));
}

/**
 * How many open errands count toward a board standing unasked (BD1, FRS2, QM1): only work running
 * now that has run past `jobAfterMs`, which is what a person might want to stop. A reminder, a watch
 * or a routine waiting for its time is told in its own line and never puts a board up, and a job
 * younger than that is covered by its first line, its card and its answer.
 */
export function countsTowardBoard(
  open: readonly ErrandView[],
  now: number,
  jobAfterMs: number
) {
  return open.filter(
    (errand) =>
      errand.state === "running" &&
      now - (errand.progress?.since ?? errand.createdAt) >= jobAfterMs
  ).length;
}

/** Words that tell one matter from another in a label: never "to", "the", "compare" or "find". */
const labelFiller: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "the",
  "to",
  "for",
  "from",
  "of",
  "on",
  "in",
  "at",
  "with",
  "my",
  "our",
  "some",
  "compare",
  "comparing",
  "comparison",
  "comparisons",
  "research",
  "find",
  "finding",
  "look",
  "looking",
  "check",
  "checking",
  "get",
  "best",
  "new",
]);

/**
 * A label's words in the order written, lower-cased and plain, fillers kept. A vowel sign, a nukta
 * or a virama stays inside its word, so बेटा and बेटी are two words, as Hindi writes a son and a
 * daughter apart; only a Latin accent goes, as `foldName` drops it, so "Résumé" is "resume" (the
 * ontology review's I1-A). Before, every mark was a space, and 17 of 20 kin pairs in a label were
 * one matter (ON-SAME-MATTER-A).
 */
function labelTokens(label: string) {
  return (
    label
      .toLowerCase()
      .normalize("NFKD")
      .replaceAll(/[̀-ͯ]/gu, "")
      .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
      .split(" ")
      // A plural names the same matter: "rates" and "rate", "accounts" and "account".
      .map((word) => (word.length > 3 ? word.replace(/s$/u, "") : word))
      .filter((word) => word !== "")
  );
}

/** A label's own words, with what names no matter left out. */
function labelWords(label: string) {
  return new Set(labelTokens(label).filter((word) => !labelFiller.has(word)));
}

/**
 * Whether two labels name the same matter, however each was worded: one's words all in the other's,
 * as "Savings account rates" in "Compare savings account rates", or as "Delhi Sydney Friday flight"
 * in "Delhi to Sydney Friday flight". A loose end read after a turn is never a second errand beside
 * the job it is about (XB5). Two words at least, so one shared word is never the same matter.
 */
export function labelsMatch(one: string, other: string) {
  const left = labelWords(one);
  const right = labelWords(other);
  const [fewer, more] = left.size <= right.size ? [left, right] : [right, left];
  if (fewer.size < 2) {
    return (
      fewer.size === 1 && more.size === 1 && [...fewer][0] === [...more][0]
    );
  }
  return [...fewer].every((word) => more.has(word));
}

/**
 * Whether every word of `inner` is in `outer`, and never the other way round: a loose end ends with
 * a job only when it is that job, or a narrower piece of it. Both XB5 kinds hold ("Delhi Sydney
 * Friday flight" within "Delhi to Sydney Friday flight", "Savings rates" within "Compare SBI, HDFC
 * and ICICI savings rates"), and the job "Delhi flight" ending no longer closes their own promise
 * "Send Delhi flight receipts to accountant" as done (ON-SAME-MATTER-A, the ontology review's I1-A,
 * step A). One word is the same matter only as the whole of the other.
 */
export function labelWithin(inner: string, outer: string) {
  const within = labelWords(inner);
  const around = labelWords(outer);
  if (within.size < 2) {
    return (
      within.size === 1 &&
      around.size === 1 &&
      [...within][0] === [...around][0]
    );
  }
  return [...within].every((word) => around.has(word));
}

/**
 * Words that say which way something goes, and on which side the place they govern stands: an
 * English preposition before it ("to Mumbai", "from Mumbai"), a Hindi postposition after it
 * ("मुंबई से", "Delhi se", "Mumbai tak"). `toward` and `away` are the two ways.
 */
const directionWords: ReadonlyMap<
  string,
  { readonly way: "toward" | "away"; readonly governs: "next" | "before" }
> = new Map([
  ["to", { way: "toward", governs: "next" }],
  ["into", { way: "toward", governs: "next" }],
  ["toward", { way: "toward", governs: "next" }],
  ["towards", { way: "toward", governs: "next" }],
  ["from", { way: "away", governs: "next" }],
  ["tak", { way: "toward", governs: "before" }],
  ["तक", { way: "toward", governs: "before" }],
  ["ko", { way: "toward", governs: "before" }],
  ["को", { way: "toward", governs: "before" }],
  ["se", { way: "away", governs: "before" }],
  ["से", { way: "away", governs: "before" }],
]);

/** Each place a direction word governs in a label, and which way: "Mumbai" toward, "Delhi" away. */
function waysIn(label: string) {
  const tokens = labelTokens(label);
  const placed = (at: number, step: 1 | -1) => {
    for (
      let index = at + step;
      index >= 0 && index < tokens.length;
      index += step
    ) {
      const token = tokens[index] ?? "";
      if (!labelFiller.has(token) && !directionWords.has(token)) return token;
    }
    return undefined;
  };
  const ways = new Map<string, "toward" | "away">();
  for (const [index, token] of tokens.entries()) {
    const direction = directionWords.get(token);
    if (!direction) continue;
    const place = placed(index, direction.governs === "next" ? 1 : -1);
    if (place !== undefined && !ways.has(place)) ways.set(place, direction.way);
  }
  return ways;
}

/** The places that go one way in a label's ways. */
function placesGoing(ways: ReadonlyMap<string, string>, way: string) {
  return [...ways].filter(([, going]) => going === way).map(([place]) => place);
}

/**
 * Whether two labels that share their words still go different ways: one place toward in one and
 * away in the other ("Flight to Mumbai", "Flight from Mumbai"), or the same way to different places
 * ("Delhi to Mumbai flights", "Mumbai to Delhi flights", "दिल्ली से मुंबई", "मुंबई से दिल्ली").
 * A label with no direction word says nothing either way, so "Delhi Sydney Friday flight" is still
 * "Delhi to Sydney Friday flight", and the order of words alone is never read: "March Tokyo trip"
 * is "Tokyo trip in March" (XB5). Code, with no model, and it can only keep two asks apart, never
 * join them (ON-SAME-MATTER-A, the direction rule for a second start in one turn).
 */
export function directionsDiffer(one: string, other: string) {
  const left = waysIn(one);
  const right = waysIn(other);
  if (left.size === 0 || right.size === 0) return false;
  for (const [place, way] of left) {
    const theirs = right.get(place);
    if (theirs !== undefined && theirs !== way) return true;
  }
  return (["toward", "away"] as const).some((way) => {
    const mine = placesGoing(left, way);
    const yours = placesGoing(right, way);
    return (
      mine.length > 0 &&
      yours.length > 0 &&
      !mine.some((place) => yours.includes(place))
    );
  });
}

/** How many of their own words two labels share, fillers and plurals aside. */
export function sharedLabelWords(one: string, other: string) {
  const right = labelWords(other);
  return [...labelWords(one)].filter((word) => right.has(word)).length;
}

/** The one errand a handle names, or nothing. */
export function errandByHandle(errands: readonly ErrandView[], handle: number) {
  return errands.find((errand) => errand.handle === handle);
}

/**
 * The key a message they sent is linked to an errand or an offer by: the channel's own event key,
 * as the transcript keeps it (`<channel>:<event id>`).
 */
export function inboundRef(channel: string, eventId: string) {
  return `in:${channel}:${eventId}`;
}

// Buttons ---------------------------------------------------------------------------------------

/**
 * What a tap on an errand's button does (`e:<handle>:<action>`), read at the door with no model:
 * show where it is, pause, resume, cancel, or keep going after a limit. 7B's board draws these.
 */
const errandActions = [
  "show",
  "pause",
  "resume",
  "cancel",
  "keep_going",
] as const;
export type ErrandAction = (typeof errandActions)[number];

const actionLetters: Readonly<Record<ErrandAction, string>> = {
  show: "s",
  pause: "p",
  resume: "r",
  cancel: "c",
  keep_going: "k",
};
const lettersToAction: ReadonlyMap<string, ErrandAction> = new Map(
  errandActions.map((action) => [actionLetters[action], action])
);

export function errandKey(handle: number, action: ErrandAction) {
  return `e:${String(handle)}:${actionLetters[action]}`;
}

export function readErrandKey(
  value: string
): { readonly handle: number; readonly action: ErrandAction } | undefined {
  const match = /^e:([1-9]\d{0,5}):([a-z])$/u.exec(value);
  const action =
    match?.[2] === undefined ? undefined : lettersToAction.get(match[2]);
  if (!match?.[1] || action === undefined) return undefined;
  return { handle: Number(match[1]), action };
}

// Offers ----------------------------------------------------------------------------------------

/**
 * Where an offer came from. `card`: the offer under a card of picks (CC1). `turn`: a model's reply
 * that ended on an offer in its own words (`offer_next`). `watch`: a watch's alert (7C). `help`: help
 * we thought of ourselves. `failure`: a job's ending that offered to try again or keep going. And
 * `forward` and `voice`: what a forward or a voice note became (8C).
 */
export const offerSources = [
  "card",
  "turn",
  "watch",
  "help",
  "failure",
  "forward",
  "voice",
  /** A run of an automation built by talking (8B): its card's picks, bound to what it read. */
  "automation",
] as const;
export type OfferSource = (typeof offerSources)[number];

/**
 * What a yes does. `checkout` and `flight` start the browser on a pick's page, to the step before
 * payment (CC1). `restart` starts a job again from its plan, and `keep_going` does so carrying how
 * far it got. `tool` is a yes to something only a model can do: the turn goes on with tools on and
 * is told exactly which tool and which values were offered.
 */
export const offerActions = [
  "checkout",
  "flight",
  "restart",
  "keep_going",
  "tool",
  /** A chain's [Start], or one of its asks: the conductor takes it in code (8A, CH2). */
  "chain",
  /**
   * Another chat of theirs linked to this one (IMO1, IMO5): a yes sends the code of ID1, which they
   * send from that chat themselves, with the channel in the offer's `channel` slot.
   */
  "link",
] as const;
export type OfferAction = (typeof offerActions)[number];

/** What a yes runs in code, with no model reading it. */
export const actionsRunInCode: ReadonlySet<OfferAction> = new Set([
  "checkout",
  "flight",
  "restart",
  "keep_going",
  "chain",
  "link",
]);

/**
 * What a yes still takes up after its time, while nothing else has closed it (IMO12): a link's
 * code links nothing by itself, since only their yes at home does once it comes back (ID1 to ID3),
 * so a [Yes] tapped a day on, or a yes typed under it while it is still the last thing said, is
 * answered as it would have been in the hour. Its time still ends what holds other questions back
 * and what reaches back further up (`standingOffers`).
 */
export const answeredLate: ReadonlySet<OfferAction> = new Set(["link"]);

export const offerStates = [
  "open",
  "taken",
  "declined",
  "expired",
  "withdrawn",
] as const;
type OfferState = (typeof offerStates)[number];

/** A bound value: an amount, an address, a date, an id or a few words, never an object. */
const slotValueSchema = z.union([
  z.string().max(2000),
  z.number(),
  z.boolean(),
]);
export const offerSlotsSchema = z
  .record(z.string().min(1).max(40), slotValueSchema)
  .refine((slots) => Object.keys(slots).length <= 12);
export type OfferSlots = z.infer<typeof offerSlotsSchema>;

/**
 * Bound values only our code reads back, never shown to a model in an offer's note: a comparison's
 * plan as they were shown it, which their Start starts as it is (decision SXSY2-15); and, on the
 * question of whom to count, the turn whose take won it, the choice that started its job and the
 * language it went in (QCN58, QCN61).
 */
export const codeOnlySlots: ReadonlySet<string> = new Set([
  "plan",
  "taken_by",
  "chose",
  "language",
]);

/** How long an offer stands unless its sender says: a yes a day later is about something else. */
export const offerStandsMs = 12 * 60 * 60_000;
/** A job that stopped short can be picked up again for a day. */
export const restartStandsMs = 24 * 60 * 60_000;

/** An offer as a sender hands it in, before it is a row. The interface every later bet reuses. */
export interface OfferDraft {
  readonly source: OfferSource;
  readonly action: OfferAction;
  /** A short name for what it is about: the job's label, the watched thing. */
  readonly label: string;
  /** What we said, as said, for the decision layer and the turn's note. */
  readonly line: string;
  /** For `tool`: the tool a yes asks the model to call, by its name in `config/tools.ts`. */
  readonly tool?: string | undefined;
  /** The values a yes is bound to: an amount, a page, a date, an errand. */
  readonly slots?: OfferSlots | undefined;
  /** For `checkout` and `flight`: the picks, by their numbers on the card. */
  readonly picks?: readonly ResultPick[] | undefined;
  /** The pick a plain yes takes. */
  readonly pick?: number | undefined;
  /** The errand it is about, when it is about one. */
  readonly errandId?: string | undefined;
  /** How long it stands. */
  readonly standsMs?: number | undefined;
}

/** An offer as it is read back: the draft with its row's id, state and expiry. */
export interface OfferView extends OfferDraft {
  readonly id: string;
  readonly state: OfferState;
  /** Epoch ms. */
  readonly expiresAt: number;
  /** Epoch ms. */
  readonly createdAt: number;
}

/** Eight characters of an offer's id, which a button carries. */
export function shortOfferId(id: string) {
  return id.replaceAll("-", "").slice(0, 8);
}

/** A tap on an offer's own [Yes] or [No] (`f:<offer>:<y|n>`), for an offer with no picks. */
export function offerAnswerKey(id: string, answer: "y" | "n") {
  return `f:${shortOfferId(id)}:${answer}`;
}

export function readOfferAnswerKey(
  value: string
): { readonly offer: string; readonly answer: "y" | "n" } | undefined {
  const match = /^f:([0-9a-f]{8}):([yn])$/u.exec(value);
  if (!match?.[1] || (match[2] !== "y" && match[2] !== "n")) return undefined;
  return { offer: match[1], answer: match[2] };
}
