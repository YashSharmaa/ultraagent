/**
 * Triage's fifth part on cases of its own (acceptance round 2, step S2; decisions SXS2-S2-1,
 * SXS2-S2-9 and SXS2-S2-15): the read a message needs first and an ask to be shown what this can
 * do, asked as production asks them (`fifthPart`, for the kinds `speculation.kinds` turns on), and
 * each read at the bar production reads it at: a read starts past its kind's bar (0.7 for one
 * nobody bills, 0.8 for a paid one), and a demo runs on a sure yes. Since EVA11 no read goes in
 * the turn's note, so there is no note's bar to read. Every row of step S2 is to be revisited where a kind's precision at its
 * bar falls under 0.8, the design's line for its live calibration sitting: this is how the gate
 * reads it (the S2 cold check found no case that read the part at all).
 *
 * The part is outside the route eval's label (RT2), so this moves no triage pass and writes no
 * pass record: its verdict is its own, and `pnpm eval:route --route triage` fails on it. Made-up
 * messages, none of them an acceptance scenario's words.
 */
import { speculation } from "@config/settings";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { Ctl } from "@core/ports/common";
import { speculationKinds } from "@core/speed/speculation/kinds";
import {
  fifthPart,
  firstReadKinds,
  quickThresholds,
} from "@core/turn/questions";
import type { FirstReadKind } from "@core/turn/questions";
import { asksForDemoIn, firstReadOf } from "@core/turn/triage";
import { promptSeeds } from "@config/prompts/seeds";
import { rate, shown } from "../stats/rate";
import type { EvalOptions } from "./run";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

/** One message, the read it needs first (or none), and whether it asks to be shown. */
export interface FifthPartCase {
  readonly id: string;
  readonly message: string;
  readonly read: FirstReadKind | "none";
  readonly demo: boolean;
}

export const fifthPartCases: readonly FifthPartCase[] = [
  // The weather, a place named or not.
  {
    id: "rain-evening",
    message: "is it going to rain in pune this evening?",
    read: "weather",
    demo: false,
  },
  {
    id: "cold-tonight",
    message: "how cold will it get tonight",
    read: "weather",
    demo: false,
  },
  {
    id: "weekend-forecast",
    message: "forecast for the weekend in goa",
    read: "weather",
    demo: false,
  },
  {
    id: "jacket",
    message: "do i need a jacket tomorrow morning",
    read: "weather",
    demo: false,
  },
  {
    id: "humidity",
    message: "humidity in chennai right now",
    read: "weather",
    demo: false,
  },
  {
    id: "snow",
    message: "will it snow in denver on saturday",
    read: "weather",
    demo: false,
  },
  // A public fact that changes, found by a search.
  {
    id: "race-result",
    message: "who won the f1 race last night",
    read: "public_lookup",
    demo: false,
  },
  {
    id: "coin-price",
    message: "price of bitcoin right now",
    read: "public_lookup",
    demo: false,
  },
  {
    id: "opening-hours",
    message: "what time does the louvre open on sundays",
    read: "public_lookup",
    demo: false,
  },
  {
    id: "rate-news",
    message: "latest news on the rbi rate decision",
    read: "public_lookup",
    demo: false,
  },
  {
    id: "exchange-rate",
    message: "usd to inr rate today",
    read: "public_lookup",
    demo: false,
  },
  {
    id: "match-score",
    message: "india vs england score",
    read: "public_lookup",
    demo: false,
  },
  // Nothing to read first: chat, a task, knowledge that does not change, a feeling.
  { id: "laugh", message: "haha that's hilarious", read: "none", demo: false },
  {
    id: "thank-you-note",
    message: "write a short thank-you note to my landlord",
    read: "none",
    demo: false,
  },
  {
    id: "reminder",
    message: "remind me to call the bank at 4",
    read: "none",
    demo: false,
  },
  {
    id: "capital",
    message: "what's the capital of peru",
    read: "none",
    demo: false,
  },
  {
    id: "summary",
    message:
      "summarise this for me: the meeting moved to thursday and sam will bring the slides",
    read: "none",
    demo: false,
  },
  {
    id: "low-day",
    message: "i'm feeling a bit low today",
    read: "none",
    demo: false,
  },
  {
    id: "compound-interest",
    message: "explain how compound interest works",
    read: "none",
    demo: false,
  },
  // An ask to be shown what this can do, by having it done.
  {
    id: "show-cool-things",
    message: "show me a few cool things you can actually do",
    read: "none",
    demo: true,
  },
  {
    id: "quick-demo",
    message: "give me a quick demo of what you're capable of",
    read: "none",
    demo: true,
  },
  {
    id: "wow-me",
    message: "wow me with something impressive",
    read: "none",
    demo: true,
  },
  {
    id: "show-off",
    message: "do three things that show off your skills",
    read: "none",
    demo: true,
  },
  // Asking what it can do is the guide's, not a demo.
  {
    id: "what-can-you-do",
    message: "what can you do?",
    read: "none",
    demo: false,
  },
  {
    id: "reminders-possible",
    message: "can you set reminders?",
    read: "none",
    demo: false,
  },
  {
    id: "features",
    message: "what are your features",
    read: "none",
    demo: false,
  },
  // A request that names its own tasks is no demo, however many it names (RPL2: a statement review
  // with three asks in it started a picture, a weather line and a flight search). Made-up words.
  {
    id: "statement-three-asks",
    message:
      "Here's last quarter's card statement. Spot any double charges, tell me what software costs us each month, and send back a tidy sheet with a chart.",
    read: "none",
    demo: false,
  },
  {
    id: "three-errands",
    message:
      "Three things: book a table for four on Friday, remind me to call the plumber tomorrow at 10, and draft a thank-you note to Anil.",
    read: "none",
    demo: false,
  },
  {
    id: "useful-for-my-shop",
    message:
      "go through this supplier price list and show me the most useful things to cut first",
    read: "none",
    demo: false,
  },
];

/** The settings file's switches, read as switches: a kind it leaves out is off. */
const kindSwitches: Readonly<Record<string, boolean>> = speculation.kinds;

/** The kinds the part asks where reading ahead is on, as production's `firstReadKindsOn`. */
const kindsOn: readonly FirstReadKind[] = (
  ["weather", "public_lookup", "calendar_day", "calendar_free"] as const
).filter((kind) => kind in firstReadKinds && kindSwitches[kind] === true);

/** The bar a read of this kind starts at, as `readAhead` reads it. */
const barOf = (kind: FirstReadKind) =>
  speculationKinds[kind].paid ? speculation.bars.paid : speculation.bars.free;

/**
 * How often a reading said yes, and was right to; and how often it was wanted, and was found. Kept
 * while the cases run, and read whole after.
 */
interface Tally {
  said: number;
  right: number;
  wanted: number;
  found: number;
}
export type Reading = Readonly<Tally>;

export interface FifthPartReport {
  readonly runs: number;
  readonly kinds: Readonly<Partial<Record<FirstReadKind, Reading>>>;
  readonly demo: Reading;
  /** Runs nobody answered. Each counts against nothing it would have said. */
  readonly failed: number;
  readonly verdict: "pass" | "fail";
}

/** The line every reading here is held to (the design's calibration sitting, section 5 (b)). */
const fifthPartPrecisionFrom = 0.8;

const empty = (): Tally => ({
  said: 0,
  right: 0,
  wanted: 0,
  found: 0,
});

/** Right where it said yes, at the line; a reading that never said yes where it was wanted fails. */
const holds = (reading: Reading) =>
  reading.wanted === 0 ||
  (reading.said > 0 && reading.right / reading.said >= fifthPartPrecisionFrom);

function control(options: EvalOptions): Ctl {
  return {
    market: options.market,
    signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
  };
}

/** Every case, `runs` times each, one at a time, read at production's bars. */
export async function evaluateFifthPart(
  options: EvalOptions
): Promise<FifthPartReport> {
  const wanted = ({ id }: { readonly id: string }) =>
    options.cases === undefined || options.cases.includes(id);
  const kinds = Object.fromEntries(kindsOn.map((kind) => [kind, empty()]));
  const demo = empty();
  let failed = 0;
  let runs = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so a key is not hammered. */
  for (const testCase of fifthPartCases.filter(wanted)) {
    for (let run = 0; run < options.runs; run += 1) {
      runs += 1;
      for (const kind of kindsOn) {
        if (testCase.read === kind) (kinds[kind] ?? empty()).wanted += 1;
      }
      if (testCase.demo) demo.wanted += 1;
      const result = await options.llm
        .decide(
          {
            route: "triage",
            family: "message",
            input: [
              {
                role: "user",
                content: [{ type: "text", text: testCase.message }],
              },
            ],
            ...fifthPart(seedPrompts, kindsOn),
          },
          control(options)
        )
        .catch(() => undefined);
      if (result === undefined) {
        failed += 1;
        continue;
      }
      const named = firstReadOf(result, kindsOn);
      if (named !== undefined && named.chance >= barOf(named.kind)) {
        const reading = kinds[named.kind] ?? empty();
        reading.said += 1;
        if (testCase.read === named.kind) {
          reading.right += 1;
          reading.found += 1;
        }
      }
      if (asksForDemoIn(result, "none")) {
        demo.said += 1;
        if (testCase.demo) {
          demo.right += 1;
          demo.found += 1;
        }
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const pass =
    runs > 0 &&
    failed === 0 &&
    Object.values(kinds).every(holds) &&
    holds(demo);
  return {
    runs,
    kinds,
    demo,
    failed,
    verdict: pass ? "pass" : "fail",
  };
}

const line = (name: string, reading: Reading, bar: number) =>
  `| ${name} | ${String(bar)} | ${String(reading.right)} of ${String(reading.said)} (${shown(rate(reading.right, reading.said))}) | ${String(reading.found)} of ${String(reading.wanted)} (${shown(rate(reading.found, reading.wanted))}) |`;

/** The part's readings as a section of `evals/route-evals.md`, with the sample size in plain sight. */
export function fifthPartMarkdown(report: FifthPartReport) {
  return [
    `#### Triage's fifth part: ${report.verdict} (${String(report.runs)} runs, ${String(report.failed)} unanswered; each reading right at least ${String(fifthPartPrecisionFrom)} of the times it said yes)`,
    "",
    "| Reading | Bar | Right where it said yes | Said yes where wanted |",
    "| --- | --- | --- | --- |",
    ...kindsOn.map((kind) =>
      line(`read first: ${kind}`, report.kinds[kind] ?? empty(), barOf(kind))
    ),
    line("an ask to be shown", report.demo, quickThresholds.yes),
    "",
  ].join("\n");
}
