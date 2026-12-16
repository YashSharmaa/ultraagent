/**
 * A chain's plan (wave 8, 8A; decisions CH1 and CH2): typed steps a model proposes through
 * `plan_errand` and code decides on, before anything runs. "When the Delhi to Sydney fare drops
 * under ₹60k, take it to checkout and add it to my calendar" is a watch, a flight act, a wait for
 * the payment and a calendar act; "find 2BHKs under ₹45k and send me new ones each evening for two
 * weeks" is a job whose findings are diffed and a tell, every day until a date. Code checks that
 * each step only looks back, that every act is one it knows and none pays, that money and time fit
 * the errand's budget, and what a yes to it would let run without asking (N10). It is read back as
 * numbered steps in fixed words, and nothing runs before their yes. Pure.
 */
import { hostOfAddress, readHeldBack } from "../browser/domains";
import type { SiteTable } from "../browser/domains";
import { isFramedWords } from "../control-plane/registry/framed";
import type { FramedKind, FramedWords } from "../control-plane/registry/framed";
import { isSeedPiece } from "../control-plane/registry/pieces";
import type { SeedPiece } from "../control-plane/registry/pieces";
import { isRegistered } from "../ports/registered-text";
import type { RegisteredText } from "../ports/registered-text";
import { z } from "zod";
import { formats } from "../ports/formats";
import { crmProviders } from "../ports/connector";
import { crmRecordKinds } from "../ports/crm";
import {
  askedMonitorKinds,
  askedMonitorTargetSchema,
  defaultEveryMinutes,
  plannedClockSchema,
} from "../monitors/model";
import type { MonitorTarget } from "../monitors/model";
import { workerKinds } from "../orchestration/kinds";
import { priceText } from "../turn/disclosure";
import { whenText } from "./note";
import { fillChain } from "./chain-copy";
import type { ChainCopy } from "./chain-copy";
import { chainActions, grantOf } from "./grants";
import type { GrantDraft } from "./grants";

// The steps ------------------------------------------------------------------------------------

/**
 * The workers a `job` step can run: the kinds in `core/orchestration/kinds.ts`. A `code` step runs
 * code on a machine of its own over their files (the workspace round, HX40 and HX86), and starts
 * only where its market has code on: elsewhere its leg finds no tools and the step fails, said.
 */
const chainWorkers = [
  "research",
  "shopping",
  "browser",
  "flight",
  "connector",
  "code",
] as const;

/** At most this many steps, as the async audit's closed schema has it (6.5). */
const mostChainSteps = 8;
/** Legs one job step may take, each up to 15 minutes. */
const mostLegs = 6;
/** Rounds of a repeating chain, so "every evening" cannot run for ever. */
const mostRounds = 31;
/** How far a chain may run, from now. */
const longestChainDays = 90;
/** What a whole chain may cost, at most, whatever is agreed: the founders' day (N11). */
const mostChainMicros = 10_000_000;
/** A draft handed to a turn: one model call on the drafts route, about. */
const draftMicros = 40_000;
/** Watches one chain may hold: a trigger and, say, a reply to wait on. */
const mostWatches = 2;
const dayMs = 24 * 60 * 60_000;

/** The most a plan's or a step's name holds, which a plan built in code fits its seeds' words to. */
export const chainLabelMost = 60;
/** The most a draft's brief holds, as the make step's schema has it. */
export const draftBriefMost = 600;
const labelText = z.string().trim().min(1).max(chainLabelMost);
const place = z.number().int().min(1).max(mostChainSteps);
const currencyCode = z
  .string()
  .trim()
  .transform((code) => code.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/u));
const httpUrl = z
  .url({ protocol: /^https?$/u })
  .max(2000)
  .refine((value) => !/\s/u.test(value), "An address has no spaces.");

const jobStepSchema = z.strictObject({
  kind: z.literal("job"),
  label: labelText,
  worker: z.enum(chainWorkers),
  /** Everything its worker needs: it sees nothing of the conversation, as any job's worker. */
  assignment: z.string().trim().min(1).max(4000),
  /** Up to this many legs of 15 minutes, each carrying what the last one found (CH4). */
  legs: z.number().int().min(1).max(mostLegs).default(1),
  /** Say only what is new, across legs and rounds, or only a value that moved (CH5). */
  only: z.enum(["new", "moved"]).optional(),
  movedPercent: z.number().min(0.1).max(50).optional(),
  /** An earlier step whose findings its worker is handed, as data. */
  from: place.optional(),
});

const watchStepSchema = z.strictObject({
  kind: z.literal("watch"),
  label: labelText,
  /** What a person can ask to have watched (`askedMonitorKinds`); code refuses any other too. */
  target: askedMonitorTargetSchema,
  everyMinutes: z.number().int().min(15).max(1440).optional(),
  days: z.number().int().min(1).max(longestChainDays).default(30),
});

const waitStepSchema = z.strictObject({
  kind: z.literal("wait"),
  label: labelText,
  until: formats.isoDatetime({ offset: true }).optional(),
  hours: z
    .number()
    .min(0.25)
    .max(longestChainDays * 24)
    .optional(),
  /** Until they say it is paid: their [I've paid], or "paid" (CH7). */
  for: z.enum(["paid"]).optional(),
});

const askStepSchema = z.strictObject({
  kind: z.literal("ask"),
  label: labelText,
  question: z.string().trim().min(1).max(240),
  from: place.optional(),
});

const changeSchema = z.strictObject({
  field: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(200),
});

const actStepSchema = z.strictObject({
  kind: z.literal("act"),
  label: labelText,
  action: z.enum(chainActions),
  /** The earlier step whose findings bind its values: a watch's hit, a job's items. */
  from: place.optional(),
  // checkout and flight: the bounds a grant holds it to (N10).
  site: z.string().trim().min(3).max(120).optional(),
  url: httpUrl.optional(),
  maxTotalMinor: z.number().int().positive().optional(),
  currency: currencyCode.optional(),
  refundableOnly: z.boolean().default(true),
  // calendar_add, on their own calendar, with nobody invited.
  title: z.string().trim().min(1).max(200).optional(),
  start: formats.isoDatetime({ offset: true }).optional(),
  end: formats.isoDatetime({ offset: true }).optional(),
  day: formats.isoDate().optional(),
  // reminder, to them alone.
  text: z.string().trim().min(1).max(300).optional(),
  at: formats.isoDatetime({ offset: true }).optional(),
  /** The day before each date its `from` step found, at 9:00 where they are. */
  dayBefore: z.boolean().optional(),
  // mail_send: shown whole and sent only on that yes.
  to: z.array(formats.email().max(254)).max(10).optional(),
  cc: z.array(formats.email().max(254)).max(10).optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(4000).optional(),
  threadId: z.string().trim().min(1).max(200).optional(),
  inReplyTo: z.string().trim().min(1).max(400).optional(),
  provider: z.enum(["google", "microsoft"]).optional(),
  // crm_write: the record by the id a read handed over, and each change in their words, in the
  // CRM they named, or else the one they connected.
  crm: z.enum(crmProviders).optional(),
  record: z
    .strictObject({
      kind: z.enum(crmRecordKinds),
      id: z.string().trim().min(1).max(40),
      name: z.string().trim().min(1).max(120).optional(),
    })
    .optional(),
  changes: z.array(changeSchema).max(10).optional(),
  note: z.string().trim().min(1).max(4000).optional(),
  tasks: z
    .array(
      z.strictObject({
        subject: z.string().trim().min(1).max(200),
        due: formats.isoDatetime({ offset: true }),
      })
    )
    .max(5)
    .optional(),
});

const makeStepSchema = z.strictObject({
  kind: z.literal("make"),
  label: labelText,
  /** A page or a document a research leg makes from the findings, or a draft a turn writes. */
  what: z.enum(["page", "document", "draft"]),
  from: z.array(place).max(mostChainSteps).default([]),
  /** For a draft: who it is to, and what it should say, in their words. */
  to: z.array(formats.email().max(254)).max(10).optional(),
  brief: z.string().trim().min(1).max(draftBriefMost).optional(),
});

const tellStepSchema = z.strictObject({
  kind: z.literal("tell"),
  label: labelText,
  from: place.optional(),
  only: z.enum(["new", "moved"]).optional(),
  movedPercent: z.number().min(0.1).max(50).optional(),
});

const chainStepSchema = z.discriminatedUnion("kind", [
  jobStepSchema,
  watchStepSchema,
  waitStepSchema,
  askStepSchema,
  actStepSchema,
  makeStepSchema,
  tellStepSchema,
]);
export type ChainStep = z.infer<typeof chainStepSchema>;
export type ActStep = z.infer<typeof actStepSchema>;

const repeatSchema = z.strictObject({
  every: z.enum(["day", "week"]),
  /** Where they are, on a 24-hour clock. */
  at: plannedClockSchema,
  /** The last day it runs, where they are. */
  until: formats.isoDate(),
});

export const chainPlanSchema = z.strictObject({
  label: labelText,
  steps: z.array(chainStepSchema).min(1).max(mostChainSteps),
  repeat: repeatSchema.optional(),
});
export type ChainPlan = z.infer<typeof chainPlanSchema>;
export type ChainPlanInput = z.input<typeof chainPlanSchema>;

/**
 * A sentence of ours in a plan built in code (the convergence cold check on batch 7b): the seed the
 * chain keeps as the piece that words its step, and its words as the registry placed them for the
 * plan's own text, which `wordsAreThePlans` holds the plan to, so no word of a plan built in code is
 * code's own and a kill or a row of its seed reaches what its steps say next.
 */
export interface PlannedSeed {
  readonly seed: SeedPiece;
  readonly placed: RegisteredText;
}

/** One field of a plan's words: the model's own, framed where its call was read, or one of ours. */
export type PlanWord = FramedWords<"model"> | PlannedSeed;

/**
 * A plan's words (the cold check on batch 7b's fixes, R2): as the model sent them, framed as its
 * own where `plan_errand`'s and `errand_update`'s call is read, or, for a plan built in code, our
 * seeds (`PlannedSeed`, the convergence cold check): the plan's name, and each step's name and what
 * its leg is told (a job's assignment), its reminder says (an act's words) or its draft says (a
 * make's brief). A chain keeps them by their pieces and words its steps from them alone.
 */
export interface ChainPlanWords<TWord extends PlanWord = PlanWord> {
  readonly label: TWord;
  readonly steps: readonly {
    readonly label: TWord;
    readonly told?: TWord | undefined;
    /**
     * A checkout's or a fare's page as the plan names it, where what it reads finds none of its
     * own: its address (the act's own, or the page its watch watches) and its site (the one it
     * names, or that page's host), the model's words as its call sent them.
     */
    readonly address?: FramedWords<"model"> | undefined;
    readonly site?: FramedWords<"model"> | undefined;
  }[];
}

/**
 * What a step's leg is told, its reminder says or its draft says, in the plan's own words: a job's
 * assignment, an act's words and a make's brief; none for the rest.
 */
function stepToldOf(step: ChainStep): string | undefined {
  if (step.kind === "job") return step.assignment;
  if (step.kind === "make") return step.brief;
  return step.kind === "act" ? step.text : undefined;
}

/** The one kind of framed words a plan's words are: the model's, checked by class at run time. */
const modelKinds: ReadonlySet<FramedKind> = new Set(["model"]);

/**
 * A field's words as a plan holds them: the model's own words, or one of our seeds' words as the
 * registry placed them, each checked by its class (and the placed words by their seed's id); null
 * for anything else, which no plan's text equals.
 */
function plannedWords(word: PlanWord | undefined): string | undefined | null {
  if (word === undefined) return undefined;
  if (isFramedWords(word)) return modelKinds.has(word.kind) ? word.words : null;
  return isSeedPiece(word.seed) &&
    isRegistered(word.placed) &&
    word.placed.id === word.seed.id
    ? word.placed.text
    : null;
}

/**
 * The page a checkout or a fare opens where what it reads found none of its own, as the plan names
 * it (the cold check on batch 7b's fixes): its own address, or the page the watch it reads from
 * watches (`actBounds`), and the site it names, or that page's host. None for any other step, or
 * where the plan names no page.
 */
function plannedPageOf(plan: ChainPlan, step: ChainStep) {
  if (
    step.kind !== "act" ||
    (step.action !== "checkout" && step.action !== "flight")
  ) {
    return undefined;
  }
  const address = actBounds(plan, step).url;
  return address === undefined
    ? undefined
    : { address, site: step.site ?? hostOfAddress(address) };
}

/**
 * Whether a plan's words are its own, word for word: its name, and each step's name, what it is
 * told and the page it opens (`plannedPageOf`), in its order. A chain's writer keeps no words its
 * plan does not say, so what a person said yes to, read back from the plan, is what its legs read.
 */
export function wordsAreThePlans(plan: ChainPlan, words: ChainPlanWords) {
  return (
    plannedWords(words.label) === plan.label &&
    words.steps.length === plan.steps.length &&
    plan.steps.every((step, index) => {
      const own = words.steps[index];
      const page = plannedPageOf(plan, step);
      return (
        own !== undefined &&
        plannedWords(own.label) === step.label &&
        plannedWords(own.told) === stepToldOf(step) &&
        plannedWords(own.address) === page?.address &&
        plannedWords(own.site) === page?.site
      );
    })
  );
}

// Deciding on it ------------------------------------------------------------------------------------

/** Why a plan cannot run as proposed, as a code and a line the model can act on. */
interface PlanProblem {
  readonly code:
    | "shape"
    | "points_forward"
    | "from_nothing"
    | "too_many_watches"
    | "watch_kind"
    | "watch_repeats"
    | "checkout_needs_site"
    | "needs_total"
    | "needs_currency"
    | "calendar_needs_time"
    | "reminder_needs_time"
    | "mail_needs_words"
    | "crm_needs_record"
    | "crm_note_only"
    | "wait_needs_one"
    | "repeat_needs_diff"
    | "repeat_too_long"
    | "too_long"
    | "too_costly"
    | "site_held_back";
  readonly step?: number | undefined;
  readonly line: string;
}

export interface PlanFacts {
  readonly now: number;
  /** The market's status for them: `internal` for the founders (FD1). */
  readonly status: string;
  /**
   * The site table, so a step on a site it holds back from automation is refused as it is planned.
   * LinkedIn is held back whatever it says, until N21 (XD3).
   */
  readonly sites?: SiteTable | undefined;
}

export type PlanDecision =
  | {
      readonly ok: true;
      readonly plan: ChainPlan;
      /** What it could cost in all, in micros, from the kinds' budgets (N11). */
      readonly estimateMicros: number;
      readonly rounds: number;
      /** Epoch ms: when it stops whatever happens. */
      readonly endsAt: number;
      /** Its estimate is above what goes without naming the money (N11). */
      readonly needsBudgetYes: boolean;
      /** What their yes lets run without asking again, each bounded (N10). */
      readonly grants: readonly GrantDraft[];
    }
  | { readonly ok: false; readonly problems: readonly PlanProblem[] };

/** Above this a chain's [Start] names its money: $2 for the founders, $0.50 otherwise (N11). */
export function budgetYesAboveMicros(status: string) {
  return status === "internal" ? 2_000_000 : 500_000;
}

/** What one round of these steps could cost, from each kind's own budget. */
function roundMicros(steps: readonly ChainStep[]) {
  return steps.reduce((sum, step) => {
    switch (step.kind) {
      case "job":
        return sum + workerKinds[step.worker].budgetMicros * step.legs;
      case "act":
        return step.action === "checkout" || step.action === "flight"
          ? sum + workerKinds.browser.budgetMicros
          : sum;
      case "make":
        return (
          sum +
          (step.what === "draft"
            ? draftMicros
            : workerKinds.research.budgetMicros)
        );
      default:
        return sum;
    }
  }, 0);
}

/** Epoch ms of the end of a day, as a date, in UTC: a bound, not a moment anyone is told. */
function endOfDay(date: string) {
  return Date.parse(`${date}T23:59:59.000Z`);
}

/** How many rounds fit between now and the last day. */
function roundsOf(repeat: NonNullable<ChainPlan["repeat"]>, now: number) {
  const span = endOfDay(repeat.until) - now;
  if (span <= 0) return 0;
  const every = repeat.every === "week" ? 7 * dayMs : dayMs;
  return Math.ceil(span / every);
}

/** When a chain stops, whatever happens: its repeat's last day, its watches' days, its waits. */
function endsAtOf(plan: ChainPlan, now: number) {
  if (plan.repeat) return endOfDay(plan.repeat.until);
  const ends = plan.steps.map((step) => {
    if (step.kind === "watch") return now + step.days * dayMs;
    if (step.kind === "wait") {
      if (step.until !== undefined) return Date.parse(step.until) + dayMs;
      if (step.hours !== undefined) return now + step.hours * 3_600_000 + dayMs;
      return now + 7 * dayMs;
    }
    return now + 7 * dayMs;
  });
  return Math.min(now + longestChainDays * dayMs, Math.max(...ends));
}

/** The site a page is on, as one registrant would hold it: `www.` and the scheme gone. */
function siteOfUrl(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** What a watch's target says a checkout or a fare may come to: its line, and its currency. */
function watchBounds(target: MonitorTarget) {
  if (target.kind === "price") {
    return {
      site: siteOfUrl(target.url),
      url: target.url,
      maxTotalMinor: target.belowMinor,
      currency: target.currency,
    };
  }
  if (target.kind === "fare") {
    return {
      site: "google.com",
      url: undefined,
      maxTotalMinor: target.belowMinor,
      currency: target.currency,
    };
  }
  if (target.kind === "slot" || target.kind === "page") {
    return {
      site: siteOfUrl(target.url),
      url: target.url,
      maxTotalMinor: undefined,
      currency: undefined,
    };
  }
  return {
    site: undefined,
    url: undefined,
    maxTotalMinor: undefined,
    currency: undefined,
  };
}

/** The step a `from` names, when it names one before it. */
function stepAt(plan: ChainPlan, from: number | undefined) {
  return from === undefined ? undefined : plan.steps[from - 1];
}

/** The bounds an act would run within, from its own values or the step it reads from. */
export function actBounds(plan: ChainPlan, step: ActStep) {
  const source = stepAt(plan, step.from);
  const watched =
    source?.kind === "watch" ? watchBounds(source.target) : undefined;
  return {
    site: step.site ?? watched?.site,
    url: step.url ?? watched?.url,
    maxTotalMinor: step.maxTotalMinor ?? watched?.maxTotalMinor,
    currency: step.currency ?? watched?.currency,
  };
}

function problemsOf(plan: ChainPlan, now: number): PlanProblem[] {
  const problems: PlanProblem[] = [];
  const add = (code: PlanProblem["code"], line: string, step?: number) => {
    problems.push({ code, line, step });
  };
  const watches = plan.steps.filter((step) => step.kind === "watch").length;
  if (watches > mostWatches) {
    add(
      "too_many_watches",
      `A chain holds at most ${String(mostWatches)} watches. Set the rest as watches of their own.`
    );
  }
  if (plan.repeat && watches > 0) {
    add(
      "watch_repeats",
      "A watch already checks again and again, so a chain with one does not repeat. Drop repeat, or the watch."
    );
  }
  plan.steps.forEach((step, index) => {
    const at = index + 1;
    if (
      step.kind === "watch" &&
      !askedMonitorKinds.some((kind) => kind === step.target.kind)
    ) {
      add(
        "watch_kind",
        `Step ${String(at)} watches something a person cannot ask to have watched. Watch a price, a fare, a slot, a page, a reply or a calendar event.`,
        at
      );
    }
    const froms =
      step.kind === "make"
        ? step.from
        : "from" in step && step.from !== undefined
          ? [step.from]
          : [];
    for (const from of froms) {
      if (from >= at) {
        add(
          "points_forward",
          `Step ${String(at)} reads step ${String(from)}, which has not happened by then. A step reads only steps before it.`,
          at
        );
      }
    }
    if (step.kind === "wait") {
      const given = [step.until, step.hours, step.for].filter(
        (value) => value !== undefined
      ).length;
      if (given !== 1) {
        add(
          "wait_needs_one",
          `Step ${String(at)} waits on exactly one thing: until a time, some hours, or until they have paid.`,
          at
        );
      }
      if (step.until !== undefined && Date.parse(step.until) <= now) {
        add(
          "wait_needs_one",
          `Step ${String(at)} waits until a time that has gone by.`,
          at
        );
      }
    }
    if (step.kind !== "act") return;
    const bounds = actBounds(plan, step);
    const source = stepAt(plan, step.from);
    if (step.action === "checkout") {
      if (bounds.site === undefined) {
        add(
          "checkout_needs_site",
          `Step ${String(at)} takes something to checkout, so it needs the store's site, or a price watch on its page before it.`,
          at
        );
      }
      if (bounds.maxTotalMinor === undefined) {
        add(
          "needs_total",
          `Step ${String(at)} needs the most it may come to with fees, in minor units (maxTotalMinor), or a watch with a figure.`,
          at
        );
      }
      if (bounds.currency === undefined) {
        add(
          "needs_currency",
          `Step ${String(at)} needs the currency of that total.`,
          at
        );
      }
    }
    if (step.action === "flight") {
      if (bounds.maxTotalMinor === undefined || bounds.currency === undefined) {
        add(
          "needs_total",
          `Step ${String(at)} needs the most the fare may come to with fees and its currency, or a fare watch with a figure before it.`,
          at
        );
      }
    }
    if (step.action === "calendar_add") {
      const dated =
        step.start !== undefined ||
        step.day !== undefined ||
        source?.kind === "watch" ||
        source?.kind === "job";
      if (step.title === undefined || !dated) {
        add(
          "calendar_needs_time",
          `Step ${String(at)} needs a title and a start or a day, or a step before it whose findings have dates.`,
          at
        );
      }
    }
    if (step.action === "reminder") {
      const timed =
        step.at !== undefined ||
        (step.dayBefore === true && source !== undefined);
      if (!timed || (step.text === undefined && step.dayBefore !== true)) {
        add(
          "reminder_needs_time",
          `Step ${String(at)} needs its words and when, or dayBefore with the step whose dates it follows.`,
          at
        );
      }
    }
    if (step.action === "mail_send") {
      if (
        (step.to?.length ?? 0) === 0 ||
        step.subject === undefined ||
        step.body === undefined
      ) {
        add(
          "mail_needs_words",
          `Step ${String(at)} sends an email, so it needs who it is to, the subject and the exact words, which they see before it goes.`,
          at
        );
      }
    }
    if (step.action === "crm_write") {
      const writes =
        (step.changes?.length ?? 0) +
        (step.note === undefined ? 0 : 1) +
        (step.tasks?.length ?? 0);
      if (step.record === undefined || writes === 0) {
        add(
          "crm_needs_record",
          `Step ${String(at)} writes to the CRM, so it needs the record by the id a read handed over, and each change, note or task.`,
          at
        );
      }
      if (
        step.crm === "affinity" &&
        (step.changes?.length ?? 0) + (step.tasks?.length ?? 0) > 0
      ) {
        add(
          "crm_note_only",
          `Step ${String(at)} writes to Affinity, which takes a note and nothing else from here: put the changes and tasks in the note's words.`,
          at
        );
      }
    }
  });
  if (plan.repeat) {
    const diffed = plan.steps.some(
      (step) => step.kind === "job" && step.only !== undefined
    );
    const told = plan.steps.some((step) => step.kind === "tell");
    if (!diffed || !told) {
      add(
        "repeat_needs_diff",
        'A chain that repeats needs a job with only "new" or "moved", and a tell, so it never says the same thing twice.'
      );
    }
    const rounds = roundsOf(plan.repeat, now);
    if (rounds < 1 || rounds > mostRounds) {
      add(
        "repeat_too_long",
        `A chain repeats at least once and at most ${String(mostRounds)} times. Check its last day.`
      );
    }
  }
  if (endsAtOf(plan, now) > now + longestChainDays * dayMs + dayMs) {
    add(
      "too_long",
      `A chain runs for at most ${String(longestChainDays)} days.`
    );
  }
  return problems;
}

/**
 * What their yes to this plan lets run without asking again (N10): one grant for each checkout,
 * fare, calendar entry and reminder, bound to the site, the total with fees and its currency,
 * refundable only, the chain's end and one use a round. A send and a CRM write get none.
 */
export function grantsForPlan(
  plan: ChainPlan,
  input: { readonly now: number; readonly endsAt: number }
): readonly GrantDraft[] {
  const uses = plan.repeat ? roundsOf(plan.repeat, input.now) : 1;
  return plan.steps.flatMap((step, index) => {
    if (step.kind !== "act") return [];
    const bounds = actBounds(plan, step);
    const grant = grantOf({
      place: index + 1,
      action: step.action,
      site: bounds.site,
      maxTotalMinor: bounds.maxTotalMinor,
      currency: bounds.currency,
      refundableOnly: step.refundableOnly,
      now: input.now,
      endsAt: input.endsAt,
      // A reminder the day before each date it found is one use a date, up to a round's worth.
      uses: step.action === "reminder" && step.dayBefore === true ? 31 : uses,
    });
    return grant === undefined ? [] : [grant];
  });
}

/** Where a fare is taken to the step before payment: Google Flights, which hands it to its seller. */
const fareSite = "google.com";

/**
 * A fare goes to its step before payment on Google Flights, so a flight act is one only after a
 * fare watch, a flight job, or nothing that names a site; its grant is held to that site, and the
 * seller it hands to is covered (RR4). Anything on a site's own page (a price, page or slot watch
 * there, or a site the plan names) is a checkout on that site, as their yes said it: the act then
 * runs where the grant was given, and the grant covers it with no question (N10, XD7).
 */
function withActsOnTheirSites(plan: ChainPlan): ChainPlan {
  const steps = plan.steps.map((step): ChainStep => {
    if (step.kind !== "act" || step.action !== "flight") return step;
    const source = stepAt(plan, step.from);
    const onFares =
      (source?.kind === "watch" && source.target.kind === "fare") ||
      (source?.kind === "job" && source.worker === "flight");
    const watchedPage =
      source?.kind === "watch" &&
      (source.target.kind === "price" ||
        source.target.kind === "page" ||
        source.target.kind === "slot");
    const named =
      step.site?.toLowerCase().replace(/^www\./u, "") ??
      (step.url === undefined ? undefined : siteOfUrl(step.url));
    const elsewhere =
      named !== undefined &&
      named !== fareSite &&
      !named.endsWith(`.${fareSite}`);
    if (!onFares && (watchedPage || elsewhere)) {
      return { ...step, action: "checkout" };
    }
    return { ...step, site: fareSite };
  });
  return { ...plan, steps };
}

/** Every address a step would open or read: a watch's page, an act's page or site. */
function addressesOf(step: ChainStep) {
  if (step.kind === "watch") {
    const { target } = step;
    return target.kind === "price" ||
      target.kind === "page" ||
      target.kind === "slot"
      ? [target.url]
      : [];
  }
  if (step.kind === "act") {
    return [
      ...(step.url === undefined ? [] : [step.url]),
      ...(step.site === undefined ? [] : [`https://${step.site}/`]),
    ];
  }
  return [];
}

/** A step on a site nothing automated opens or reads is refused as it is planned (XD3). */
function heldBackSteps(
  plan: ChainPlan,
  sites: SiteTable | undefined
): PlanProblem[] {
  return plan.steps.flatMap((step, index) => {
    const held = addressesOf(step).find(
      (address) => readHeldBack(address, sites) !== undefined
    );
    if (held === undefined) return [];
    return [
      {
        code: "site_held_back" as const,
        line: `Step ${String(index + 1)} is on a site nothing automated opens or reads (its terms bar it; LinkedIn among them). Leave that step out and tell them they can open it themselves.`,
        step: index + 1,
      },
    ];
  });
}

/**
 * Whether a proposed plan can run, decided in code: the plan as it will run, what it could cost,
 * when it stops, whether its [Start] names the money, and what a yes lets run without asking.
 */
export function validateChainPlan(
  proposed: ChainPlanInput,
  facts: PlanFacts
): PlanDecision {
  const parsed = chainPlanSchema.safeParse(proposed);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.slice(0, 6).map((issue) => ({
        code: "shape" as const,
        line: `${issue.path.join(".") || "plan"}: ${issue.message}`,
      })),
    };
  }
  const plan = withActsOnTheirSites(parsed.data);
  const problems = [
    ...problemsOf(plan, facts.now),
    ...heldBackSteps(plan, facts.sites),
  ];
  const rounds = plan.repeat ? roundsOf(plan.repeat, facts.now) : 1;
  const estimateMicros = roundMicros(plan.steps) * Math.max(1, rounds);
  if (estimateMicros > mostChainMicros) {
    problems.push({
      code: "too_costly",
      line: `That could cost more than ${priceText({ amountMinor: mostChainMicros / 10_000, currency: "USD" })} in all. Make it shorter, with fewer legs or rounds.`,
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  const endsAt = endsAtOf(plan, facts.now);
  return {
    ok: true,
    plan,
    estimateMicros,
    rounds,
    endsAt,
    needsBudgetYes: estimateMicros > budgetYesAboveMicros(facts.status),
    grants: grantsForPlan(plan, { now: facts.now, endsAt }),
  };
}

// Saying it back ------------------------------------------------------------------------------------

/** Micros as dollars, as the budget line says them: "$0.42". */
export function microsShown(micros: number) {
  return priceText({
    amountMinor: Math.max(1, Math.ceil(micros / 10_000)),
    currency: "USD",
  });
}

function minorShown(minor: number | undefined, currency: string | undefined) {
  if (minor === undefined || currency === undefined) return "";
  return priceText({ amountMinor: minor, currency }).replace(
    /[.,]00(?=\D*$)/u,
    ""
  );
}

/**
 * A step's label without the verb its line already starts with: "Watch the fare" reads back as
 * "1. Watch the fare", never "1. Watch Watch the fare". A label that is only the verb stays.
 */
function withoutLeadingVerb(label: string, verb: string) {
  const rest = label.replace(
    new RegExp(`^\\s*${verb}(?:ing)?\\b[\\s:,-]*`, "iu"),
    ""
  );
  return rest.trim() === "" ? label : rest;
}

/** How often a watch looks, in a person's words. */
function everyShown(minutes: number) {
  if (minutes >= 1440) return "daily";
  if (minutes === 60) return "hourly";
  if (minutes % 60 === 0) return `every ${String(minutes / 60)} hours`;
  return `every ${String(minutes)} min`;
}

function stepLine(
  plan: ChainPlan,
  step: ChainStep,
  at: number,
  copy: ChainCopy,
  view: { readonly now: number; readonly zone: string | undefined }
) {
  const n = String(at);
  const base = { n, label: step.label };
  switch (step.kind) {
    case "job": {
      const legs =
        step.legs > 1
          ? fillChain(copy.chainJobLegs, { legs: String(step.legs) })
          : "";
      const only =
        step.only === "new"
          ? copy.chainOnlyNew
          : step.only === "moved"
            ? fillChain(copy.chainOnlyMoved, {
                percent: String(step.movedPercent ?? 0.5),
              })
            : "";
      return `${fillChain(copy.chainJob, base)}${legs}${only}`;
    }
    case "watch":
      return fillChain(copy.chainWatch, {
        ...base,
        // The line says "Watch" itself, so a label that starts with it says it once.
        label: withoutLeadingVerb(step.label, "watch"),
        every: everyShown(
          step.everyMinutes ?? defaultEveryMinutes(step.target.kind)
        ),
      });
    case "wait":
      if (step.for === "paid") return fillChain(copy.chainWaitPaid, base);
      if (step.until !== undefined) {
        return fillChain(copy.chainWaitUntil, {
          ...base,
          when: whenText(Date.parse(step.until), view.now, view.zone),
        });
      }
      return fillChain(copy.chainWaitHours, {
        ...base,
        hours: String(step.hours ?? 0),
      });
    case "ask":
      return fillChain(copy.chainAsk, { ...base, question: step.question });
    case "act": {
      const bounds = actBounds(plan, step);
      const refundable = step.refundableOnly ? copy.chainRefundable : "";
      switch (step.action) {
        case "checkout":
          return fillChain(copy.chainCheckout, {
            ...base,
            site: bounds.site ?? "their site",
            total: minorShown(bounds.maxTotalMinor, bounds.currency),
            refundable,
          });
        case "flight":
          return fillChain(copy.chainFlight, {
            ...base,
            total: minorShown(bounds.maxTotalMinor, bounds.currency),
            refundable,
          });
        case "calendar_add":
          return fillChain(copy.chainCalendar, {
            ...base,
            title: step.title ?? step.label,
          });
        case "reminder":
          return step.dayBefore === true
            ? fillChain(copy.chainReminderBefore, base)
            : fillChain(copy.chainReminder, {
                ...base,
                when:
                  step.at === undefined
                    ? ""
                    : whenText(Date.parse(step.at), view.now, view.zone),
                text: step.text ?? step.label,
              });
        case "mail_send":
          return fillChain(copy.chainMail, {
            ...base,
            to: (step.to ?? []).join(", "),
          });
        case "crm_write":
          return fillChain(copy.chainCrm, {
            ...base,
            record: step.record?.name ?? step.label,
          });
      }
      return fillChain(copy.chainJob, base);
    }
    case "make":
      return fillChain(
        step.what === "page"
          ? copy.chainMakePage
          : step.what === "document"
            ? copy.chainMakeDocument
            : copy.chainMakeDraft,
        base
      );
    case "tell": {
      const only =
        step.only === "new"
          ? copy.chainOnlyNew
          : step.only === "moved"
            ? fillChain(copy.chainOnlyMoved, {
                percent: String(step.movedPercent ?? 0.5),
              })
            : "";
      return `${fillChain(copy.chainTell, base)}${only}`;
    }
  }
  return fillChain(copy.chainJob, base);
}

/** The plan, said back in fixed words: its head, each step by its number, and its money. */
export function chainReadBack(input: {
  readonly plan: ChainPlan;
  readonly handle: string;
  readonly estimateMicros: number;
  readonly needsBudgetYes: boolean;
  readonly now: number;
  readonly zone: string | undefined;
  readonly copy: ChainCopy;
}) {
  const { plan, copy } = input;
  const view = { now: input.now, zone: input.zone };
  const lines = [
    fillChain(copy.chainPlanHead, { handle: input.handle, job: plan.label }),
  ];
  if (plan.repeat) {
    lines.push(
      fillChain(copy.chainEvery, {
        every:
          plan.repeat.every === "week"
            ? copy.chainEveryWeek
            : copy.chainEveryDay,
        at: plan.repeat.at,
        until: plan.repeat.until,
      })
    );
  }
  plan.steps.forEach((step, index) => {
    lines.push(`${stepLine(plan, step, index + 1, copy, view)}.`);
  });
  if (input.needsBudgetYes) {
    lines.push(
      fillChain(copy.chainBudget, {
        amount: microsShown(input.estimateMicros),
      })
    );
  }
  return lines.join("\n");
}

// Templates for flows other builders own ----------------------------------------------------------

/**
 * 7G's notes into the CRM and the next steps mailed, as a chain (GAP-64, W-23): one ask that names
 * the record and each change, then one that shows the email's exact words. Each runs only on its
 * own yes.
 */
export function notesToCrmPlan(input: {
  readonly label: string;
  readonly crm?: ActStep["crm"];
  readonly record: NonNullable<ActStep["record"]>;
  readonly changes?: ActStep["changes"];
  readonly note?: string | undefined;
  readonly tasks?: ActStep["tasks"];
  readonly mail?:
    | {
        readonly to: readonly string[];
        readonly subject: string;
        readonly body: string;
        readonly threadId?: string | undefined;
        readonly provider?: "google" | "microsoft" | undefined;
      }
    | undefined;
}): ChainPlanInput {
  const steps: ChainPlanInput["steps"] = [
    {
      kind: "act",
      label: `Update ${input.record.name ?? "the record"}`.slice(0, 60),
      action: "crm_write",
      crm: input.crm,
      record: input.record,
      changes: input.changes ? [...input.changes] : undefined,
      note: input.note,
      tasks: input.tasks ? [...input.tasks] : undefined,
    },
  ];
  if (input.mail) {
    steps.push({
      kind: "act",
      label: "Send the next steps",
      action: "mail_send",
      to: [...input.mail.to],
      subject: input.mail.subject,
      body: input.mail.body,
      threadId: input.mail.threadId,
      provider: input.mail.provider,
    });
  }
  return { label: input.label.slice(0, 60), steps };
}

/**
 * 8G's warm intro with the double opt-in, as a chain (GAP-88, W-28): the ask goes to the introducer
 * after a yes on its exact words, a reply watch waits on them, and when they answer, the thank-you
 * and the first note are drafted by a turn, each sent only after its own yes. Its name, its steps'
 * names and what its draft says are not written here: they are our seeds' words as the registry
 * placed them (`words`, the convergence cold check on batch 7b), which the chain keeps by their
 * seeds, so no word of the plan is code's own.
 */
export function doubleOptInPlan(input: {
  readonly words: {
    readonly label: string;
    readonly ask: string;
    readonly reply: string;
    readonly make: string;
    readonly brief: string;
  };
  readonly introducer: { readonly email: string };
  readonly subject: string;
  /** The ask and the forwardable blurb, in their voice, as they will see it. */
  readonly body: string;
  readonly days?: number | undefined;
  readonly provider?: "google" | "microsoft" | undefined;
}): ChainPlanInput {
  const { words } = input;
  return {
    label: words.label,
    steps: [
      {
        kind: "act",
        label: words.ask,
        action: "mail_send",
        to: [input.introducer.email],
        subject: input.subject,
        body: input.body,
        provider: input.provider,
      },
      {
        kind: "watch",
        label: words.reply,
        target: { kind: "reply", from: input.introducer.email },
        days: input.days ?? 14,
      },
      {
        kind: "make",
        label: words.make,
        what: "draft",
        from: [2],
        to: [input.introducer.email],
        brief: words.brief,
      },
    ],
  };
}
