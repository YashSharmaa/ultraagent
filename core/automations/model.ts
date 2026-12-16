/**
 * Automations built by talking (wave 8, 8B; decisions AT1 to AT14; bet 14, B4 and G4; A-10). "Every
 * Friday at 6 pm, check Delhi to Goa flights for the next weekend under ₹6,000. If there's one, show
 * me the card. If I tap Book, take it to the step before payment and put it on my calendar." An
 * automation is data, in four parts the person can read back on its card:
 *
 * - a trigger: a time on their days where they are, or arriving at or leaving a place of theirs,
 *   with a time that stands in when they are not sharing where they are;
 * - a read step: what it looks at, read in code with no model, through the same readers a watch
 *   uses (a fare on Google Flights, a price, a page, a booking page's times, the weather);
 * - a condition, compiled to code: "under ₹6,000" is a number compared in code, never by a model;
 * - an offer step and commit steps: what a run that holds says, and what a tap then takes it to,
 *   each step asking on its own as it always does. Nothing here pays, books, sends or writes.
 *
 * A countdown is the other kind (G4): "Tatkal for the Rajdhani on the 14th" counts down on its card,
 * rings ahead of the opening with the official link, and never books scarce stock (`scarce.ts`).
 * Pure: the tools, the sweep, the card and the taps all read this one definition.
 */
import { z } from "zod";
import { formats } from "../ports/formats";
import {
  placeMoves,
  placeSchema,
  placeStateSchema,
} from "../presence/geofence";

export const automationLimits = {
  /** Active and paused automations one person may have at once, as watches have ten. */
  perPerson: 10,
  /** How long a standing one runs unless they say, and the most it may. */
  defaultDays: 90,
  maxDays: 180,
  /** Runs kept on its record, and shown on its card. */
  runsKept: 20,
  runsShown: 3,
  /** Commit steps, each of which asks on its own. */
  mostCommitSteps: 3,
  /** Runs in a row that could not read before it pauses and says so. */
  failuresBeforePause: 4,
  /** Dates one fare read looks at, each a page of its own. */
  fareDates: 4,
  /** [Run now] at most this often, so a run is never a page read on a loop. */
  runNowGapMs: 60_000,
  /** A countdown's alarms, minutes before it opens. */
  defaultAlarmMinutes: [24 * 60, 30, 2],
  mostAlarms: 4,
  /** A countdown is set up to this far ahead. */
  countdownMaxDays: 120,
  /** A run's lease, long enough for a few browser reads and one send. */
  leaseMs: 5 * 60_000,
} as const;

const httpUrl = z
  .url({ protocol: /^https?$/u })
  .max(2000)
  .refine((value) => !/\s/u.test(value), "An address has no spaces.");

const airport = z
  .string()
  .trim()
  .transform((code) => code.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/u, "An airport's three-letter code."));

const weekday = z.number().int().min(0).max(6);
/** A time of day on a 24-hour clock, "HH:MM", as a watch's (`core/monitors/model.ts`). */
const clockSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, "A time as HH:MM, 24-hour.");
const currency = z.string().regex(/^[A-Z]{3}$/u);

// The trigger -----------------------------------------------------------------------------------

const automationTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    /** At a time on their days, where they are: "every Friday at 6 pm". */
    kind: z.literal("schedule"),
    days: z.array(weekday).min(1).max(7),
    at: clockSchema,
  }),
  z.strictObject({
    /** Arriving at or leaving a place of theirs (from 8E; GAP-34, LC-03). */
    kind: z.literal("place"),
    place: placeSchema,
    on: z.enum(placeMoves),
    /** When they are not sharing where they are, it runs at this time instead (LC-03's 6 pm). */
    fallbackAt: clockSchema.optional(),
    /** The days it may go on; left out, any day. */
    days: z.array(weekday).min(1).max(7).optional(),
  }),
]);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

// The read step ---------------------------------------------------------------------------------

/** Which dates a fare read looks at. */
const fareDatesSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    /**
     * The first Friday (or Saturday) at least three days ahead, back on the Sunday after, so a
     * Friday evening run reads the weekend after, not the one starting now.
     */
    kind: z.literal("next_weekend"),
    outDay: z.union([z.literal(5), z.literal(6)]).default(5),
    back: z.boolean().default(true),
  }),
  z.strictObject({
    /** The next few of a weekday, one way. */
    kind: z.literal("weekday"),
    weekday,
    weeks: z.number().int().min(1).max(automationLimits.fareDates).default(2),
  }),
  z.strictObject({
    kind: z.literal("dates"),
    dates: z.array(formats.isoDate()).min(1).max(automationLimits.fareDates),
    returnOn: formats.isoDate().optional(),
  }),
]);
export type FareDates = z.infer<typeof fareDatesSchema>;

const automationReadSchema = z.discriminatedUnion("kind", [
  /** Nothing to read: a place reminder, or a line at a time. */
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    /** The cheapest fare on Google Flights, read by our browser as a fare watch reads it (WT2). */
    kind: z.literal("fare"),
    from: airport,
    to: airport,
    dates: fareDatesSchema,
    adults: z.number().int().min(1).max(9).default(1),
    cabin: z
      .enum(["economy", "premium_economy", "business", "first"])
      .default("economy"),
    maxStops: z.number().int().min(0).max(2).optional(),
    currency,
  }),
  z.strictObject({
    /** A product page's own price (MN5, WT1). */
    kind: z.literal("price"),
    url: httpUrl,
    currency: currency.optional(),
  }),
  z.strictObject({
    /** A page's words: any change, or words showing up or going (MN5). */
    kind: z.literal("page"),
    url: httpUrl,
    watchFor: z.string().trim().min(2).max(80).optional(),
  }),
  z.strictObject({
    /** A booking page's open times (WT3). */
    kind: z.literal("slot"),
    url: httpUrl,
    times: z.array(clockSchema).max(8).default([]),
    from: clockSchema.optional(),
    until: clockSchema.optional(),
    date: formats.isoDate().optional(),
    party: z.number().int().min(1).max(30).optional(),
  }),
  z.strictObject({
    /** Today's weather where they name, through the search we already have. */
    kind: z.literal("weather"),
    city: z.string().trim().min(2).max(60),
  }),
  z.strictObject({
    /**
     * A recipe of theirs, run with no model in a machine of its own (the workspace round, HX-F,
     * decision HX83): their code that worked once, read in code like every other read. It runs in
     * a window before the time they named and what it found waits for that time (SR17).
     */
    kind: z.literal("code"),
    recipe: formats.uuid(),
    /** The recipe's name when this was set, as its card says it. */
    name: z.string().trim().min(1).max(60),
    /** The figure a condition other than `always` compares, by its id, and their word for it. */
    figure: z.string().trim().min(1).max(64).optional(),
    figureLabel: z.string().trim().min(1).max(60).optional(),
  }),
]);
export type AutomationRead = z.infer<typeof automationReadSchema>;
export type AutomationReadKind = AutomationRead["kind"];

// The condition ---------------------------------------------------------------------------------

/**
 * When a run says anything, compiled to code. Each is a comparison over what the read step found,
 * against a figure they gave or the last run's reading, and nothing else decides it.
 */
const automationConditionSchema = z.discriminatedUnion("kind", [
  /** Every run that reads says what it found. */
  z.strictObject({ kind: z.literal("always") }),
  /** The cheapest under a figure they named, in the read's currency's minor units. */
  z.strictObject({
    kind: z.literal("under"),
    minor: z.number().int().positive(),
  }),
  /** Down by at least this share since the last run. */
  z.strictObject({
    kind: z.literal("drop"),
    percent: z.number().min(0.1).max(90),
  }),
  /** Moved either way by at least this share since the last run ("only if it moved 0.5%"). */
  z.strictObject({
    kind: z.literal("moved"),
    percent: z.number().min(0.1).max(90),
  }),
  /** Only what is new since the last run: a time that opened, a line that showed up. */
  z.strictObject({ kind: z.literal("new") }),
  /** Words showing up on a page, or going. */
  z.strictObject({
    kind: z.literal("appears"),
    phrase: z.string().trim().min(2).max(80),
  }),
  z.strictObject({
    kind: z.literal("disappears"),
    phrase: z.string().trim().min(2).max(80),
  }),
  /** Rain likely today: a chance at least this, or rain named for today where no chance is given. */
  z.strictObject({
    kind: z.literal("rain"),
    chance: z.number().int().min(1).max(100).default(50),
  }),
  /** Today's high above, or its low below, a temperature in °C. */
  z.strictObject({
    kind: z.literal("hotter"),
    celsius: z.number().min(-40).max(60),
  }),
  z.strictObject({
    kind: z.literal("colder"),
    celsius: z.number().min(-40).max(60),
  }),
  /** A recipe's figure over or under a value they named, in the figure's own unit ("fees over 3%"). */
  z.strictObject({
    kind: z.literal("above"),
    value: z.number(),
  }),
  z.strictObject({
    kind: z.literal("below"),
    value: z.number(),
  }),
]);
export type AutomationCondition = z.infer<typeof automationConditionSchema>;

/** Which conditions each read can answer, so one that cannot is refused when it is set. */
export const conditionsOfRead: Readonly<
  Record<AutomationReadKind, readonly AutomationCondition["kind"][]>
> = {
  none: ["always"],
  fare: ["always", "under", "drop", "moved"],
  price: ["always", "under", "drop", "moved"],
  page: ["always", "new", "appears", "disappears"],
  slot: ["always", "new"],
  weather: ["always", "rain", "hotter", "colder"],
  code: ["always", "above", "below", "drop", "moved"],
};

// The offer and commit steps ------------------------------------------------------------------

/**
 * What a run that holds says: its card or line, with their own few words added where they gave
 * some ("take an umbrella"), which are theirs and said back as theirs.
 */
const automationOfferSchema = z.strictObject({
  say: z.string().trim().min(1).max(160).optional(),
});

/**
 * What a tap on a run's offer takes it to, in order. Each step asks on its own as it always does:
 * the browser stops before payment and asks bound to the total at any press that commits (BK1),
 * and the calendar asks with the event's title and day. None pays, and none is ever done unasked.
 */
const commitStepSchema = z.discriminatedUnion("kind", [
  /** A product to the step before payment. */
  z.strictObject({ kind: z.literal("checkout") }),
  /** A fare to the step before payment. */
  z.strictObject({ kind: z.literal("flight") }),
  /** A booking page's time to the step before it books. */
  z.strictObject({ kind: z.literal("book") }),
  /** On their calendar, asked with its title and day. */
  z.strictObject({
    kind: z.literal("calendar"),
    title: z.string().trim().min(1).max(80).optional(),
  }),
]);
export type CommitStep = z.infer<typeof commitStepSchema>;

/** The first step a tap takes, by what the run read. */
export const firstStepOfRead: Readonly<
  Partial<Record<AutomationReadKind, CommitStep["kind"]>>
> = { fare: "flight", price: "checkout", slot: "book" };

// The whole of it -----------------------------------------------------------------------------

export const standingSpecSchema = z.strictObject({
  kind: z.literal("standing"),
  trigger: automationTriggerSchema,
  read: automationReadSchema,
  condition: automationConditionSchema.default({ kind: "always" }),
  offer: automationOfferSchema.default({}),
  commit: z
    .array(commitStepSchema)
    .max(automationLimits.mostCommitSteps)
    .default([]),
  /** A place reminder or a countdown goes once; a schedule goes on until its time is up. */
  once: z.boolean().default(false),
});

const countdownSpecSchema = z.strictObject({
  /** A countdown for scarce things (G4): it rings, and never books. */
  kind: z.literal("countdown"),
  /** What opens, in their words: "Tatkal for the Rajdhani on 14 Nov". */
  what: z.string().trim().min(1).max(120),
  /** Epoch ms it opens. */
  opensAt: z.number().int().positive(),
  /** The official page it opens on, for its button. Never one a forward or a page supplied. */
  link: httpUrl.optional(),
  /** Minutes before it opens that it rings, largest first. */
  alarms: z
    .array(
      z
        .number()
        .int()
        .min(1)
        .max(7 * 24 * 60)
    )
    .min(1)
    .max(automationLimits.mostAlarms)
    .default([...automationLimits.defaultAlarmMinutes]),
});

export const automationSpecSchema = z.discriminatedUnion("kind", [
  standingSpecSchema,
  countdownSpecSchema,
]);
export type AutomationSpec = z.infer<typeof automationSpecSchema>;
export type StandingSpec = z.infer<typeof standingSpecSchema>;
export type CountdownSpec = z.infer<typeof countdownSpecSchema>;

// Its record ------------------------------------------------------------------------------------

export const automationStatuses = [
  "active",
  "paused",
  /** It went as often as it was for, and stopped: a place reminder, a countdown that opened. */
  "done",
  /** They deleted it. Its row goes; this is what an errand reads once it has. */
  "deleted",
  /** Its time ran out. */
  "expired",
  /** It could not read for long enough that it paused for good and said so. */
  "failed",
] as const;
export type AutomationStatus = (typeof automationStatuses)[number];

export const runTriggers = [
  "schedule",
  "place",
  "fallback",
  "manual",
  "alarm",
] as const;
export type RunTrigger = (typeof runTriggers)[number];

export const runOutcomes = [
  /** The condition held and it offered what a tap takes it to. */
  "offered",
  /** The condition held and it said so. */
  "told",
  /** The condition did not hold, so it said nothing. */
  "quiet",
  /** What it reads could not be read this time. */
  "unreadable",
  /** What it found waits for their quiet hours or the day's cap to lift. */
  "held",
  /** Nothing may go to them now, or the market has automations off. */
  "skipped",
] as const;
export type RunOutcome = (typeof runOutcomes)[number];

/** What the last run read, kept to compare the next against: figures and digests, never words. */
export const automationStateSchema = z.strictObject({
  /** The cheapest a fare or price read found, in minor units, and its currency. */
  lastMinor: z.number().int().nonnegative().optional(),
  currency: currency.optional(),
  /** What a page or booking page showed, as a watch keeps it (digests, open times). */
  watch: z.record(z.string(), z.unknown()).optional(),
  /** Which side of a place's edge they were last seen on. */
  place: z.strictObject(placeStateSchema.shape).optional(),
  /** A countdown's alarms already rung, in minutes before. */
  rung: z.array(z.number().int()).max(8).optional(),
  /** The last [Run now], so a tap a second is not a read a second. */
  ranNowAt: z.number().optional(),
  /** A recipe's compared figure as the last run read it, for "only if it moved" (HX83). */
  lastFigure: z.number().optional(),
  /**
   * What a recipe's run found, waiting for the time they named (SR17): when it goes, the run it
   * came from, and its line in code's words from that run's figures. Gone once it has gone.
   */
  owed: z
    .strictObject({
      at: z.number().int().positive(),
      runId: formats.uuid(),
      text: z.string().min(1).max(1200),
    })
    .optional(),
});
export type AutomationState = z.infer<typeof automationStateSchema>;

/** Days a standing one runs for: what they said, inside the limits. */
export function automationDays(asked: number | undefined) {
  if (asked === undefined || !Number.isFinite(asked)) {
    return automationLimits.defaultDays;
  }
  return Math.min(automationLimits.maxDays, Math.max(1, Math.round(asked)));
}

/** Eight characters of its id, which its buttons carry. */
export function shortAutomationId(id: string) {
  return id.replaceAll("-", "").slice(0, 8);
}
