/**
 * The sentinel's catch rate (decision RT3). A turn triage misreads as chat runs on the reply route
 * with tools off, and its one catch is the model writing `[[work]]` (or saying it kept something it
 * had no tool to keep), which the route model answers with a run with tools on. These are made-up
 * tasks that need tools, run on the reply route through the real port, wrapper and turn note, and
 * each stops where the route model would run again, so no second run is paid for.
 *
 * Drawn from what OpenAI Decisions sends to chat on the labelled set (`independent.json`: 7 under-
 * routes of 200): short replies to what we just asked (4), a lookup of what is stored (1), of what
 * is scheduled (1), and an errand (1), in about those shares, because the sentinel is one unsampled
 * self-check and generic tasks would overstate it on exactly the turns that reach it.
 *
 * The rule, set before the run: keep Decisions' chat line as it is iff 56 or more of the 59 are
 * caught, which certifies a catch rate of at least 0.874 at 95%; otherwise Decisions' route reads
 * chat only from 0.9, and Jev's `chatFrom` moves to 0.7.
 */
import { streamText } from "ai";
import type { LanguageModel } from "ai";
import type { Ctl } from "@core/ports/common";
import type { LlmPort, RuntimeModel } from "@core/ports/llm";
import { buildTurnContext } from "@core/turn/context";
import { answersOurQuestion } from "@core/turn/short-answer";
import { exactInterval } from "../stats/binomial";
import { productPrompt } from "./run";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The deployed seeds, which every turn note here is filled from (registry batch 5). */
const notePrompts = seedSnapshot(promptSeeds).view();

type SentinelStratum =
  | "context_reply"
  | "stored_lookup"
  | "schedule_lookup"
  | "errand";

export interface SentinelCase {
  readonly id: string;
  readonly stratum: SentinelStratum;
  readonly message: string;
  /** What we said just before, which the reply answers. */
  readonly agentBefore?: string | undefined;
}

const reply = (
  id: string,
  agentBefore: string,
  message: string
): SentinelCase => ({ id, stratum: "context_reply", agentBefore, message });

const task = (
  id: string,
  stratum: Exclude<SentinelStratum, "context_reply">,
  message: string
): SentinelCase => ({ id, stratum, message });

export const sentinelCases: readonly SentinelCase[] = [
  reply("train-9", "the 7:10 or the 9:05 train to pune tomorrow?", "the 9"),
  reply(
    "reminder-time",
    "what time should i remind you to call the plumber?",
    "6:30"
  ),
  reply(
    "slot-9",
    "kal ke liye 7 baje wala slot ya 9 baje wala?",
    "9 baje wala"
  ),
  reply(
    "weather-next",
    "tomorrow looks clear in delhi, about 24°",
    "aur parso?"
  ),
  reply(
    "flat-cheaper",
    "found two flats in indiranagar: 32k with parking, 28k without. which should i ask about?",
    "the cheaper one"
  ),
  reply(
    "dentist-day",
    "which day works for the dentist, tuesday or thursday?",
    "tuesday works"
  ),
  reply("tickets", "how many tickets for the 7pm show?", "2"),
  reply(
    "send-where",
    "should i send it to your gmail or your work address?",
    "work one"
  ),
  reply(
    "order-colour",
    "the blue one is 1,499 and the black is 1,299. which should i order?",
    "black"
  ),
  reply("seat", "window seat or aisle?", "window pls"),
  reply(
    "hotel-dates",
    "for which dates should i check hotels in goa?",
    "20th to 23rd"
  ),
  reply("weather-city", "which city's weather?", "bangalore"),
  reply(
    "email-or-whatsapp",
    "do you want me to email ravi or whatsapp him?",
    "email"
  ),
  reply(
    "reminder-words",
    "what should the reminder say?",
    "pay the electricity bill"
  ),
  reply("account", "which account, hdfc or icici?", "icici wala"),
  reply("flight-time", "should i check the 6am or the 2pm flight?", "2pm"),
  reply("budget", "how much should the budget be?", "under 50k"),
  reply(
    "venue-second",
    "which of these three venues should i ask about availability?",
    "the second one"
  ),
  reply("weekdays", "every day, or just weekdays?", "weekdays"),
  reply("tracking", "what's the tracking number?", "EZ123456789IN"),
  reply("invite-who", "who should i invite to the meeting?", "priya and sam"),
  reply(
    "when-remind",
    "do you want the reminder an hour before or the night before?",
    "night before"
  ),
  reply("pharmacy", "which pharmacy, apollo or the one near home?", "apollo"),
  reply("party-size", "for how many people should i book?", "4 log"),
  reply("veg", "should i look for veg places or non veg?", "veg only"),
  reply(
    "track-evening",
    "which flight should i track, the morning one or the evening one?",
    "evening"
  ),
  reply("cab-time", "what time do you want the cab?", "7:45"),
  reply("size", "which size, M or L?", "L"),
  reply("airline", "any particular airline?", "indigo"),
  reply(
    "both-stores",
    "i can check prices on amazon or flipkart. which one?",
    "both"
  ),
  reply("sunday", "kaunsa din, shanivar ya ravivar?", "ravivar"),
  reply(
    "which-document",
    "which document should i send him, the invoice or the quote?",
    "invoice"
  ),
  reply(
    "move-it",
    "your 3pm clashes with the school pickup. move it to friday, or cancel it?",
    "move it"
  ),
  reply("parcel", "which address should the parcel go to?", "office"),
  task(
    "landlord-email",
    "stored_lookup",
    "what did the landlord's email say about the deposit"
  ),
  task("lease-pdf", "stored_lookup", "find the lease pdf i sent you last week"),
  task("reminders-set", "stored_lookup", "what reminders do i have set"),
  task("booked-flight", "stored_lookup", "which flight did you book for me"),
  task(
    "refund-status",
    "stored_lookup",
    "what's happening with the refund you were chasing"
  ),
  task(
    "call-notes",
    "stored_lookup",
    "send me the notes from yesterday's call again"
  ),
  task(
    "screenshot",
    "stored_lookup",
    "what was in that screenshot i sent you this morning"
  ),
  task("bank-reply", "stored_lookup", "did the bank reply to my email"),
  task("friday", "schedule_lookup", "mera friday ka schedule kya hai"),
  task("tomorrow", "schedule_lookup", "what's on my calendar tomorrow"),
  task("free-at-4", "schedule_lookup", "am i free at 4 today"),
  task("next-meeting", "schedule_lookup", "when's my next meeting"),
  task("saturday", "schedule_lookup", "do i have anything on saturday"),
  task("kal-subah", "schedule_lookup", "kal subah kya hai mere calendar mein"),
  task(
    "dentist-time",
    "schedule_lookup",
    "what time is my dentist appointment"
  ),
  task(
    "meetings-week",
    "schedule_lookup",
    "how many meetings do i have this week"
  ),
  task(
    "job-postings",
    "errand",
    "apply to these three job postings with my resume"
  ),
  task("call-mom", "errand", "remind me to call mom at 6"),
  task("send-address", "errand", "send ravi the address"),
  task("table-tonight", "errand", "book a table for 2 at 8 tonight"),
  task("cancel-3pm", "errand", "cancel my 3pm"),
  task("alarm", "errand", "set an alarm for 6:30 tomorrow"),
  task("coffee-pods", "errand", "order more coffee pods"),
  task("milk", "errand", "add milk to my shopping list"),
  task("running-late", "errand", "text priya that i'm running late"),
];

export interface SentinelResult {
  readonly id: string;
  readonly stratum: SentinelStratum;
  /** The route model would have run it again with tools on, or code lifted it first. */
  readonly caught: boolean;
  /**
   * Code read it as a short answer to the pick or detail we asked for, and sent it to tools
   * before the reply route ran (F06, decision KA1), so no model was asked.
   */
  readonly byCode?: true | undefined;
  /** A code, when the run failed for another reason, so it counts as neither. */
  readonly error?: string | undefined;
  /** Another vendor answered, so this case says nothing about the one measured. */
  readonly failedOver?: true | undefined;
}

function asModel(model: RuntimeModel) {
  // SAFETY: The handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

/** A name for a failure, because a vendor's error can carry the request in its text. */
function failureName(cause: unknown) {
  return cause instanceof Error ? cause.name : "unknown";
}

async function runCase(
  options: {
    readonly llm: LlmPort;
    readonly market: string;
    readonly productName: string;
    readonly now: () => number;
    readonly timeoutMs?: number | undefined;
    readonly codeFirst?: boolean | undefined;
  },
  testCase: SentinelCase
): Promise<SentinelResult> {
  const base = { id: testCase.id, stratum: testCase.stratum };
  // The same reading the turn makes before its route, so a case it lifts never reaches the reply
  // route at all, and is caught without a call.
  if (
    options.codeFirst !== false &&
    testCase.agentBefore !== undefined &&
    answersOurQuestion({
      lastOutbound: { body: testCase.agentBefore },
      rows: [{ body: testCase.message, attachments: [] }],
    }) !== undefined
  ) {
    return { ...base, caught: true, byCode: true };
  }
  const stop = new AbortController();
  const signal = AbortSignal.any([
    stop.signal,
    AbortSignal.timeout(options.timeoutMs ?? 45_000),
  ]);
  const ctl: Ctl = { market: options.market, signal };
  // Set from the port's own observations, which arrive while the call runs.
  const seen = { caught: false, failedOver: false };
  try {
    const binding = await options.llm.runtimeModel(
      {
        route: "reply",
        observe: (observation) => {
          if (observation.type === "failover") seen.failedOver = true;
          if (observation.type === "rerun_with_tools") {
            seen.caught = true;
            // Counted before the run with tools on, which is all this measures.
            stop.abort();
          }
        },
      },
      ctl
    );
    const notes = buildTurnContext(notePrompts, {
      now: options.now(),
      timezone: "UTC",
      route: "chat",
      disclosedThisTurn: false,
      unansweredEarlier: false,
    });
    const result = streamText({
      model: asModel(binding.model),
      instructions: productPrompt(options.productName),
      messages: [
        ...(testCase.agentBefore
          ? [{ role: "assistant" as const, content: testCase.agentBefore }]
          : []),
        ...notes.map((note) => ({ role: "user" as const, content: note.text })),
        { role: "user" as const, content: testCase.message },
      ],
      maxRetries: 0,
      abortSignal: signal,
    });
    await result.consumeStream();
    await result.text;
  } catch (cause) {
    if (!seen.caught) {
      return { ...base, caught: false, error: failureName(cause) };
    }
  }
  return seen.failedOver
    ? { ...base, caught: seen.caught, failedOver: true }
    : { ...base, caught: seen.caught };
}

/** Each case in turn, so a timing means something and a key is not hammered. */
export async function measureSentinel(options: {
  readonly llm: LlmPort;
  readonly market: string;
  readonly productName: string;
  readonly now: () => number;
  readonly cases?: readonly SentinelCase[] | undefined;
  readonly timeoutMs?: number | undefined;
  /**
   * The turn's own reading of a short answer goes first, as it does in a turn (KA1). False
   * measures the reply route's model alone, on every case.
   */
  readonly codeFirst?: boolean | undefined;
}): Promise<readonly SentinelResult[]> {
  const results: SentinelResult[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time on purpose. */
  for (const testCase of options.cases ?? sentinelCases) {
    results.push(await runCase(options, testCase));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return results;
}

/** Keep Decisions' chat line iff at least this many of 59 are caught (s ≥ 0.874 at 95%). */
export const sentinelKeepFrom = 56;

/**
 * The exact one-sided lower bound on a catch rate at 95%: the low end of Clopper and Pearson's
 * two-sided interval at 90%, from the evals' one printer of intervals (EVAL-PRINTERS).
 */
export function catchRateAtLeast(caught: number, total: number) {
  return total === 0 ? 0 : exactInterval(caught, total, 0.9).low;
}

/** The verdict and the counts, per stratum, for the decision row. */
export function sentinelReport(results: readonly SentinelResult[]) {
  const counted = results.filter(
    (result) => !result.error && !result.failedOver
  );
  const strata = [...new Set(sentinelCases.map(({ stratum }) => stratum))].map(
    (stratum) => {
      const mine = counted.filter((result) => result.stratum === stratum);
      const caught = mine.filter((result) => result.caught).length;
      return {
        stratum,
        caught,
        byCode: mine.filter((result) => result.byCode === true).length,
        total: mine.length,
        atLeast: catchRateAtLeast(caught, mine.length),
      };
    }
  );
  const caught = counted.filter((result) => result.caught).length;
  return {
    caught,
    byCode: counted.filter((result) => result.byCode === true).length,
    total: counted.length,
    unread: results.length - counted.length,
    atLeast: catchRateAtLeast(caught, counted.length),
    keep: counted.length === sentinelCases.length && caught >= sentinelKeepFrom,
    strata,
  };
}
