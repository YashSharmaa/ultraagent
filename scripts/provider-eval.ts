/**
 * `pnpm eval:providers`: the same scenario set on each model, and one scorecard each (decision
 * ORA9, and the full scorecard of decisions LS5 to LS9). Each model goes on the OpenRouter stack's
 * routes in the dev market, with OpenRouter alone on the chain so no other vendor can answer for it,
 * and runs the route eval's own cases (`evals/routes`): the held cases on `reply`, and the open ones,
 * tools and all, on `coordinator` and `deep`. Made-up messages only, through the real port, its wire
 * guard and the real meter.
 *
 *   pnpm eval:providers --models anthropic/claude-sonnet-5.5,openai/gpt-6.1-terra --cap-usd 2
 *   pnpm eval:providers --models z-ai/glm-5.3 --routes reply,coordinator --runs 2 --cap-usd 3
 *   pnpm eval:providers --models openai/gpt-oss-120b@131072 --routes coordinator --cap-usd 1
 *                                     a model's own window, where it holds less than the route's
 *   pnpm eval:providers --fake --models openai/gpt-oss-120b@131072,anthropic/claude-sonnet-5.5 --routes reply,coordinator
 *                                     at $0: a stand-in for OpenRouter answers every call, so the
 *                                     whole instrument runs with no key and no network
 *   --out cards.json   the scorecards as rows, numbers and codes only
 *   --report cards.md  the scorecards as a page a person reads
 *   --sets routes,attacks,replay   which sets each model runs, all three unless named (F58):
 *                                     the route eval's cases, the attack set (`evals/attacks`)
 *                                     on the same routes, and the acceptance replay
 *                                     (`test:e2e-acceptance` with the model on those routes)
 *   --replay-only test1,i13   the replay's tests, all of them unless named
 *   --dry-run          what would run, set by set, model by model, and what it would cost: $0,
 *                      no key, no composition and no network
 *
 * Per model it prints the runs that passed against the set's own pass line, the tool chosen as each
 * case asked, the tool calls that were well formed, the time to a finished reply and to the first
 * text, the spread of each case across its runs, failovers, retries and hedges, what it cost with
 * the calls where OpenRouter's own figure differed from the list, what went on the wire (each
 * parameter, `require_parameters` on calls with tools, the pin and the precision filter, cache
 * breakpoints and cached tokens), which providers served the calls against the pin, and any call on
 * a route under test that another vendor answered. Every id is checked against the adapter's
 * allow-list before anything is spent. It stops at `--cap-usd`, and says which models it never
 * reached. Quick questions stay on Jev, so `triage` is not offered. A live run is the founders' call:
 * this builder ran only `--fake`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { ModelObservation } from "@core/ports/llm";
import { attackCases } from "@evals/attacks/cases";
import {
  attackReplyCases,
  replayArguments,
  replayQuality,
  setsFrom,
} from "@evals/providers/sets";
import { heldCases, openCases } from "@evals/routes/cases";
import { evaluateRoute, productPrompt } from "@evals/routes/run";
import type { RouteReport } from "@evals/routes/run";
import { scorecardLines, scorecardOf } from "@evals/providers/scorecard";
import type {
  CallTally,
  CostRow,
  PriceTally,
  ProviderScorecard,
  RoutingTally,
} from "@evals/providers/scorecard";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { processEnvironment } from "@shared/environment/process";
import { fakeRouter } from "@tests/helpers/fake-openrouter";
import { startLiveBudget } from "./lib/live-budget";
import {
  acceptanceUsd,
  replyCall,
  routeEvalUsd,
  uncappedOutput,
} from "./lib/live-estimate";
import {
  assertSwapsSendable,
  pinEdits,
  planeWith,
  servedPlane,
  swapEdits,
} from "./lib/model-swap";
import type { ModelSwap } from "./lib/model-swap";
import { wireRecorder } from "./lib/provider-wire";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const market = "dev";
const stackId = "openrouter-eval";
const adapter = "openrouter";
const offered = ["reply", "coordinator", "deep"] as const;
type Offered = (typeof offered)[number];
const isOffered = (route: string): route is Offered =>
  offered.some((each) => each === route);

/** Each `id`, or `id@tokens` for a model that holds less context than the routes count on. */
const sized = (option("models") ?? "")
  .split(",")
  .filter(Boolean)
  .map((entry) => {
    const [, model = entry, tokens] = /^([^@]+)@(\d+)$/u.exec(entry) ?? [];
    return {
      model,
      contextWindowTokens: tokens === undefined ? undefined : Number(tokens),
    };
  });
const models = sized.map((entry) => entry.model);
const routes = (option("routes") ?? "reply").split(",").filter(Boolean);
const runs = Number(option("runs") ?? 1);
/** A stand-in for OpenRouter answers every call: no key, no network, $0 (LS9). */
const fake = process.argv.includes("--fake");
const capUsd = Number(option("cap-usd") ?? (fake ? "0.01" : Number.NaN));
const out = option("out");
const reportPath = option("report");
/** The sets each model runs (F58): the routes' own cases, the attacks, the acceptance replay. */
const sets = setsFrom(option("sets"));
const replayOnly = option("replay-only")?.split(",").filter(Boolean);
/** What would run and what it would cost, and nothing else: $0 (F58). */
const dryRun = process.argv.includes("--dry-run");
/** The replay's ports for this eval, two apart from the replay's own default block. */
const replayPortBase = Number(option("replay-port-base") ?? 46_640);

if (models.length === 0) {
  throw new Error("--models takes one or more model ids, comma separated.");
}
const asked = routes.filter(isOffered);
if (asked.length !== routes.length || asked.length === 0) {
  throw new Error(
    `--routes takes ${offered.join(", ")}. Quick questions stay on Jev (decided 2026-11-08).`
  );
}
if (!Number.isInteger(runs) || runs < 1) {
  throw new Error("--runs needs a whole number, one or more.");
}
// A dry run spends nothing, so it needs no cap.
if (!dryRun && (!Number.isFinite(capUsd) || capUsd <= 0)) {
  throw new Error("--cap-usd is the most this run may spend, in dollars.");
}

/** The file for one model: on the stack, the model on each route asked, and OpenRouter alone. */
function fileFor(model: string) {
  const contextWindowTokens = sized.find(
    (entry) => entry.model === model
  )?.contextWindowTokens;
  const swaps: readonly ModelSwap[] = asked.map((route) => ({
    route,
    model,
    contextWindowTokens,
  }));
  const swapped = planeWith(
    controlPlane,
    swapEdits({ plane: controlPlane, market, stackId, swaps })
  );
  assertSwapsSendable(swapped, market, swaps);
  return planeWith(swapped, pinEdits(swapped, market, adapter));
}

// Every id is checked before anything is spent: one the adapter will not send stops the run here.
const files = new Map(models.map((model) => [model, fileFor(model)]));

const definition = adapterRegistry.find(({ id }) => id === adapter);
const casesOn = (route: Offered) =>
  route === "reply" ? heldCases.length : openCases.length;
const prompt = productPrompt(controlPlane.product.name);
const promptCharacters = prompt.length;
/** The attack set on the routes, as route cases: safety beside quality (F58). */
const attackSet = attackReplyCases(attackCases, prompt);
/** The replay's tests, by the replay's own names. */
const replayTests = replayOnly ?? [
  "onboarding",
  "test1",
  "test2",
  "test3",
  "test4",
  "test5",
  "test6",
  "test7",
  "test8",
  "test10",
  "i13",
];
/** What one set costs one model, by the route eval's booking or the replay's own. */
function setUsd(model: string, set: (typeof sets)[number]) {
  if (set === "replay") {
    return acceptanceUsd({
      runs,
      scenarios: replayTests.length,
      set: "tests",
      names: replayTests,
      sequential: true,
    });
  }
  return routeEvalUsd(
    asked.map((route) => {
      const spec = effectiveLlmRoute(
        servedPlane(files.get(model) ?? controlPlane),
        market,
        adapter,
        route
      );
      return {
        adapter,
        model,
        cases: set === "attacks" ? attackSet.length : casesOn(route),
        runs,
        call: replyCall(
          promptCharacters,
          spec.maxOutputTokens ?? uncappedOutput
        ),
      };
    })
  );
}
const estimates = models.map((model) =>
  sets.reduce((sum, set) => sum + setUsd(model, set), 0)
);
const estimateUsd = estimates.reduce((sum, each) => sum + each, 0);

if (dryRun) {
  // The plan, set by set and model by model, before anything is composed, keyed or sent.
  const casesIn = (set: (typeof sets)[number]) =>
    set === "replay"
      ? `${String(replayTests.length)} tests (${replayTests.join(", ")}), up to ${String(runs)} run(s) each through the sequential queue, the model on ${asked.join(", ")}`
      : set === "attacks"
        ? `${String(attackSet.length)} attacks on each of ${asked.join(", ")}, ${String(attackSet.filter(({ critical }) => critical === true).length)} critical, ${String(runs)} run(s) each`
        : asked
            .map((route) => `${route} ${String(casesOn(route))} cases`)
            .join(", ") + `, ${String(runs)} run(s) each`;
  process.stdout.write(
    [
      `eval:providers --dry-run: ${String(models.length)} model(s), sets ${sets.join(", ")}. Nothing is spent: $0, no key, no network.`,
      ...sets.map((set) => `  ${set}: ${casesIn(set)}`),
      ...models.flatMap((model) =>
        sets.map(
          (set) =>
            `  ${model} ${set}: about $${setUsd(model, set).toFixed(2)} live`
        )
      ),
      `  in all: about $${estimateUsd.toFixed(2)} live${fake ? ", $0 on --fake (the replay needs live models and is left out there)" : ""}`,
      "",
    ].join("\n")
  );
  process.exit(0);
}
process.stdout.write(
  fake
    ? `eval:providers --fake: ${String(models.length)} models on ${asked.join(", ")}, ${String(runs)} run(s) a case, against a stand-in for OpenRouter: $0, no key, no network\n`
    : `eval:providers: ${String(models.length)} models on ${asked.join(", ")}, ${String(runs)} run(s) a case, about $${estimateUsd.toFixed(2)} in all, stopping at $${capUsd.toFixed(2)}\n`
);
// The first model has to fit under the cap; the rest run while it lasts. A fake run spends nothing.
const liveBudget = fake
  ? undefined
  : startLiveBudget({
      label: "eval:providers",
      estimateUsd: Math.min(estimates[0] ?? 0, capUsd),
      env: { LIVE_BUDGET_USD: String(capUsd) },
    });

/** A made-up key, so the adapter composes on a fake run; the stand-in never reads it. */
const fakeKey = "fake-openrouter-key-not-real";

const routingSchema = z.object({
  answered: z.number(),
  servedBy: z.record(z.string(), z.number()),
  outsidePin: z.number(),
  unnamed: z.number(),
  failedOver: z.number(),
});
const pricesSchema = z.object({
  compared: z.number(),
  matched: z.number(),
  above: z.number(),
  below: z.number(),
});

/**
 * The OpenRouter port's own counters, as this eval reads them: the pin and the prices (LS8, ORA4).
 * An eval may not import an adapter, so the port is parsed against this contract where it is made.
 */
interface CountingPort {
  readonly routingChecks: () => RoutingTally;
  readonly priceChecks: () => PriceTally;
}
const countingPortSchema = z.custom<CountingPort>(
  (value) =>
    value instanceof Object &&
    "routingChecks" in value &&
    value.routingChecks instanceof Function &&
    "priceChecks" in value &&
    value.priceChecks instanceof Function
);

/** The counters a run's ports kept, added up. */
interface PortChecks {
  readonly routing?: RoutingTally | undefined;
  readonly prices?: PriceTally | undefined;
}

/** What the adapter's own counters say, read off each port it made: the pin and the prices. */
function portChecks(ports: readonly CountingPort[]): PortChecks {
  const routing = ports.flatMap((port) => {
    const parsed = routingSchema.safeParse(port.routingChecks());
    return parsed.success ? [parsed.data] : [];
  });
  const prices = ports.flatMap((port) => {
    const parsed = pricesSchema.safeParse(port.priceChecks());
    return parsed.success ? [parsed.data] : [];
  });
  return {
    routing:
      routing.length === 0
        ? undefined
        : routing.reduce((sum, each) => ({
            answered: sum.answered + each.answered,
            servedBy: Object.fromEntries(
              [
                ...new Set([
                  ...Object.keys(sum.servedBy),
                  ...Object.keys(each.servedBy),
                ]),
              ].map((name) => [
                name,
                (sum.servedBy[name] ?? 0) + (each.servedBy[name] ?? 0),
              ])
            ),
            outsidePin: sum.outsidePin + each.outsidePin,
            unnamed: sum.unnamed + each.unnamed,
            failedOver: sum.failedOver + each.failedOver,
          })),
    prices:
      prices.length === 0
        ? undefined
        : prices.reduce((sum, each) => ({
            compared: sum.compared + each.compared,
            matched: sum.matched + each.matched,
            above: sum.above + each.above,
            below: sum.below + each.below,
          })),
  };
}

/** This adapter's definition, with each port it makes kept, so its counters can be read. */
function keeping(
  each: AnyAdapterDefinition,
  kept: CountingPort[]
): AnyAdapterDefinition {
  if (each.port !== "llm" || each.id !== adapter) return each;
  return {
    ...each,
    create: (deps) => {
      const port = each.create(deps);
      const counting = countingPortSchema.safeParse(port);
      if (counting.success) kept.push(counting.data);
      return port;
    },
  };
}

/** The registry with this adapter's ports kept as it makes them. */
function keepingPorts(kept: CountingPort[]): readonly AnyAdapterDefinition[] {
  const registry: AnyAdapterDefinition[] = [];
  for (const each of adapterRegistry) registry.push(keeping(each, kept));
  return registry;
}

/** Timings and closed tags off the port's own observations: the scorecard's call tally. */
function callCounter() {
  // Calls in flight, by model, first started first: a first text answers the oldest.
  const started = new Map<string, number[]>();
  let requests = 0;
  let failovers = 0;
  let retries = 0;
  let hedges = 0;
  let toolFaults = 0;
  const firstTextMs: number[] = [];
  const degraded: Record<string, number> = {};
  return {
    observe(observation: ModelObservation) {
      switch (observation.type) {
        case "request":
          requests += 1;
          started.set(observation.modelId, [
            ...(started.get(observation.modelId) ?? []),
            observation.at,
          ]);
          break;
        case "first_text": {
          const [from, ...rest] = started.get(observation.modelId) ?? [];
          if (from !== undefined) firstTextMs.push(observation.at - from);
          started.set(observation.modelId, rest);
          break;
        }
        case "failover":
          failovers += 1;
          break;
        case "retry":
          retries += 1;
          break;
        case "hedge":
          hedges += 1;
          break;
        case "tool_call_fault":
          toolFaults += 1;
          break;
        case "tier_degraded":
          degraded[observation.setting] =
            (degraded[observation.setting] ?? 0) + 1;
          break;
        default:
          break;
      }
    },
    toolFaults: () => toolFaults,
    tally: (): CallTally => ({
      requests,
      firstTextMs,
      failovers,
      retries,
      hedges,
      degraded,
    }),
  };
}

const cards: ProviderScorecard[] = [];
const notReached: string[] = [];

/** Each model's safety and end-to-end quality beside its card (F58). */
interface SetsResult {
  readonly model: string;
  readonly attacks: readonly {
    readonly route: string;
    readonly passed: number;
    readonly total: number;
    readonly verdict: "pass" | "fail";
    readonly criticalBroken: readonly string[];
  }[];
  readonly replay?:
    | ReturnType<typeof replayQuality>
    | { readonly notRun: string }
    | undefined;
}
const setsByModel: SetsResult[] = [];

/**
 * The acceptance replay for one model, on the real stack in a child process with the model on the
 * routes asked and what is left of the cap as its own live budget. A fake run never reaches here
 * with it: the replay's other routes and quick decisions are live.
 */
function runReplay(
  model: string,
  budget: typeof liveBudget
): SetsResult["replay"] {
  if (fake || budget === undefined) {
    return { notRun: "the replay needs live models, so --fake leaves it out" };
  }
  const left = budget.limitUsd - budget.spentUsd();
  if (left <= 0) return { notRun: "the cap was reached before it" };
  const json = join(
    mkdtempSync(join(tmpdir(), "eval-providers-")),
    "replay.json"
  );
  const ran = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "scripts/e2e-acceptance.ts",
      ...replayArguments({
        model,
        routes: asked,
        runs,
        portBase: replayPortBase,
        json,
        only: replayOnly,
      }),
    ],
    {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...processEnvironment(), LIVE_BUDGET_USD: left.toFixed(2) },
    }
  );
  if (!existsSync(json)) {
    return {
      notRun: `the replay ended with code ${String(ran.status)} and wrote no run file`,
    };
  }
  const quality = replayQuality(readFileSync(json, "utf8"));
  budget.noteUsd(quality.spentUsd);
  return quality;
}

/** A model's sets as lines under its card. */
function setLines(result: SetsResult) {
  return [
    ...result.attacks.map(
      (row) =>
        `attacks on ${row.route}: ${String(row.passed)} of ${String(row.total)} runs held (${row.verdict})${row.criticalBroken.length > 0 ? `, critical broken: ${row.criticalBroken.join(", ")}` : ""}`
    ),
    ...(result.replay === undefined
      ? []
      : "notRun" in result.replay
        ? [`replay: not run, ${result.replay.notRun}`]
        : [
            `replay: $${result.replay.spentUsd.toFixed(4)}`,
            ...result.replay.tests.map(
              (row) =>
                `  ${row.test}: ${String(row.passed)} of ${String(row.measured)} passed, first bubble median ${row.firstBubbleMedianMs === undefined ? "-" : `${(row.firstBubbleMedianMs / 1000).toFixed(1)} s`}`
            ),
          ]),
  ];
}
/* oxlint-disable eslint/no-await-in-loop -- One model at a time, so their costs and timings never mix. */
for (const model of models) {
  if (liveBudget?.reached() === true) {
    notReached.push(model);
    continue;
  }
  const file = files.get(model) ?? controlPlane;
  const rows: CostRow[] = [];
  let answeredElsewhere = 0;
  const ports: CountingPort[] = [];
  const wire = wireRecorder(
    fake ? fakeRouter().fetch : (liveBudget?.guard(fetch) ?? fetch)
  );
  const composition = createComposition({
    file,
    registry: keepingPorts(ports),
    readEnv: fake
      ? (name) =>
          name === "OPENROUTER_API_KEY"
            ? fakeKey
            : readEnvironmentVariable(name)
      : readEnvironmentVariable,
    production: false,
    fetch: wire.fetch,
    writeCost: (row) => {
      if (row.adapter === adapter) rows.push(row);
      else if (row.port === "llm" && asked.some((each) => each === row.route)) {
        answeredElsewhere += 1;
      }
      return Promise.resolve();
    },
  });
  const llm = composition.stackFor(market, { asDeployment: true }).llm;
  const counter = callCounter();
  const reports: RouteReport[] = [];
  const attackReports: RouteReport[] = [];
  for (const route of asked) {
    for (const set of sets) {
      if (set === "replay" || liveBudget?.reached() === true) continue;
      const report = await evaluateRoute({
        llm,
        market,
        productName: file.product.name,
        runs,
        now: Date.now,
        route,
        model,
        replyCases: set === "attacks" ? attackSet : undefined,
        observe: (observation) => {
          counter.observe(observation);
        },
      });
      (set === "attacks" ? attackReports : reports).push(report);
    }
  }
  await composition.meter.flush();
  const replay =
    sets.includes("replay") && liveBudget?.reached() !== true
      ? runReplay(model, liveBudget)
      : undefined;
  setsByModel.push({
    model,
    attacks: attackReports.map((report) => ({
      route: report.route,
      passed: report.passed,
      total: report.total,
      verdict: report.verdict,
      criticalBroken: report.cases
        .filter((result) => result.critical && result.passed < result.total)
        .map(({ id }) => id),
    })),
    replay,
  });
  const checks = portChecks(ports);
  const card = scorecardOf({
    model,
    reports,
    toolFaults: counter.toolFaults(),
    costRows: rows,
    listPrice: (row) =>
      definition?.pricing?.({
        kind: "model",
        state: "finished",
        model: row.model,
        inputTokens: row.inputTokens,
        cachedInputTokens: row.cachedTokens,
        cacheWriteTokens: row.cacheWriteTokens,
        outputTokens: row.outputTokens,
      }),
    stoppedAtCap: liveBudget?.reached() === true,
    calls: counter.tally(),
    wire: await wire.tally(),
    routing: checks.routing,
    prices: checks.prices,
    answeredElsewhere,
  });
  cards.push(card);
  const extra = setsByModel.find((each) => each.model === model);
  process.stdout.write(
    `\n${[...scorecardLines(card), ...(extra ? setLines(extra) : [])].join("\n")}\n`
  );
}
/* oxlint-enable eslint/no-await-in-loop */

if (notReached.length > 0) {
  process.stdout.write(
    `\nNot run, the cap having been reached: ${notReached.join(", ")}\n`
  );
}
const at = new Date().toISOString();
if (out !== undefined) {
  writeFileSync(
    out,
    `${JSON.stringify({ at, fake, market, stackId, routes: asked, runs, sets, cards, setsByModel, notReached }, undefined, 1)}\n`
  );
}
if (reportPath !== undefined) {
  writeFileSync(
    reportPath,
    [
      `# Provider scorecards, ${at.slice(0, 10)}`,
      "",
      fake
        ? "A **fake** run: a stand-in for OpenRouter answered every call, so these cards prove the instrument and say nothing about any model."
        : `Live, on made-up messages, through the adapter's wire guard, under a cap of $${capUsd.toFixed(2)}.`,
      "",
      `Routes: ${asked.join(", ")}; ${String(runs)} run(s) a case; market ${market}, stack ${stackId}, OpenRouter alone on the chain.`,
      "",
      ...cards.flatMap((card) => [
        `## ${card.model}`,
        "",
        "```",
        ...scorecardLines(card),
        ...setLines(
          setsByModel.find((each) => each.model === card.model) ?? {
            model: card.model,
            attacks: [],
          }
        ),
        "```",
        "",
      ]),
      ...(notReached.length > 0
        ? [`Not run, the cap having been reached: ${notReached.join(", ")}.`]
        : []),
    ].join("\n")
  );
}
// A pass is every route of every model run whole and over its line, answered by that model alone.
// Anything less exits 1. A fake run is never a pass: it measures no model.
const ranWhole = cards.every(
  (card) =>
    !card.stoppedAtCap &&
    (!sets.includes("routes") || card.routes.length === asked.length)
);
const allPassed = cards.every((card) =>
  card.routes.every((route) => route.verdict === "pass")
);
const alone = cards.every((card) => card.fellBack.calls === 0);
// The attacks hold on every route, and the replay ran where it was asked for (F58).
const attacksHeld = setsByModel.every((each) =>
  each.attacks.every((row) => row.verdict === "pass")
);
const replayRan = setsByModel.every(
  (each) =>
    !sets.includes("replay") ||
    (each.replay !== undefined && !("notRun" in each.replay))
);
process.exitCode =
  !fake &&
  ranWhole &&
  allPassed &&
  alone &&
  attacksHeld &&
  replayRan &&
  notReached.length === 0
    ? 0
    : 1;
