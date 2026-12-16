/**
 * `pnpm eval:route`: the tone, length and tool-choice checks on a route, through the real
 * port, against the real vendor. A market has to pass these on each route before it moves
 * to a model, because the same prompt does not behave the same on another one.
 *
 *   pnpm eval:route --market dev                     every adapter on the market's chain
 *   pnpm eval:route --market dev --stack bedrock-claude-au    a stack it would move to
 *   pnpm eval:route --market dev --adapter openai --route reply --runs 1
 *   pnpm eval:route --market dev --stack openrouter-eval --model reply=anthropic/claude-sonnet-5.5
 *                                                    one model per route, by flag (decision ORA9)
 *   pnpm eval:route --market dev --write             add the result to evals/route-evals.md
 *   pnpm eval:route --market dev --stack openrouter-fallback --adapter openrouter --route triage
 *                                                    an adapter named by --adapter is measured on
 *                                                    triage as the one asked, whatever else asks (MFA2)
 *
 * A stack that serves at `internal` alone goes on as the market's internal stack, at `internal`,
 * as the founders' overlay serves it, and an adapter it never asks a quick question is not
 * measured on triage. `--model` refuses an id the route's adapter would not send.
 *
 * It uses real keys and costs real money, on made-up messages. It prints what to record
 * in `routeEvals` in config/route-evals.ts, which takes a reviewed deploy on purpose.
 *
 *   pnpm eval:route --case sincere-question --route reply   one case, booked as one (ES-ROUTE-PLAN)
 *   pnpm eval:route --move --route reply                    a model new to the route: each critical
 *                                                           case 46 runs over 5 wordings, 1 may fail
 *
 * A rerun adds to the earlier attempts on the same adapter, route, model, cases and prompt, and
 * never replaces them: `--write` keeps a counts-only line in evals/route-evals.jsonl, and the record
 * it prints carries every run so far (evals/routes/pool.ts).
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import {
  decideChainsOf,
  effectiveLlmRoute,
  llmAdaptersOf,
} from "@core/control-plane/chain";
import { evaluatedRoutes } from "@core/control-plane/route-evals";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { heldCases, openCases, triageCases } from "@evals/routes/cases";
import type { ReplyCase } from "@evals/routes/cases";
import { judgeCases, memoryCases } from "@evals/routes/quiet-cases";
import {
  evaluateFifthPart,
  fifthPartCases,
  fifthPartMarkdown,
} from "@evals/routes/fifth-part";
import { movePlan } from "@evals/routes/plan";
import {
  caseSetDigest,
  digestOfText,
  pooledWith,
  readPool,
} from "@evals/routes/pool";
import {
  evaluateRoute,
  productPrompt,
  recordFor,
  reportMarkdown,
} from "@evals/routes/run";
import type { RouteReport } from "@evals/routes/run";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { rate, shown } from "@evals/stats/rate";
import { startLiveBudget } from "./lib/live-budget";
import {
  assertSwapsSendable,
  modelSwaps,
  pinEdits,
  planeWith,
  servedPlane,
  swapEdits,
} from "./lib/model-swap";
import {
  replyCall,
  routeEvalUsd,
  triageCall,
  uncappedOutput,
} from "./lib/live-estimate";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

function edited(
  plane: ControlPlane,
  entries: Readonly<Record<string, JsonValue>>
) {
  return planeWith(plane, Object.entries(entries));
}

const market = option("market") ?? "dev";
const runs = Number(option("runs") ?? 3);
const stack = option("stack");
const onlyRoute = option("route");
const onlyAdapter = option("adapter");
/** `--case a,b`: only those cases, so a proof of one costs one (ES-ROUTE-PLAN). */
const onlyCases = option("case")?.split(",").filter(Boolean);
const move = process.argv.includes("--move");
const unknownCases = (onlyCases ?? []).filter(
  (id) =>
    ![
      ...heldCases,
      ...openCases,
      ...triageCases,
      ...judgeCases,
      ...memoryCases,
      // Triage's fifth part is read by `--case` too (below), so its ids are known here.
      ...fifthPartCases,
    ].some((known) => known.id === id)
);
if (unknownCases.length > 0) {
  throw new Error(`--case names no case: ${unknownCases.join(", ")}.`);
}
if (!Number.isInteger(runs) || runs < 1) {
  throw new Error("--runs needs a whole number, one or more.");
}
if (onlyRoute && !evaluatedRoutes.some((route) => route === onlyRoute)) {
  throw new Error(`--route needs one of ${evaluatedRoutes.join(", ")}.`);
}
const swaps = modelSwaps(process.argv);
const base = planeWith(
  controlPlane,
  swapEdits({ plane: controlPlane, market, stackId: stack, swaps })
);
assertSwapsSendable(base, market, swaps);
/** What a server runs from the file, internal stack and all. Read for routes, never written. */
const view = servedPlane(base);
const internalOnly =
  view.stacks[view.markets[market]?.stack ?? ""]?.internalOnly;
const asksQuickQuestions = new Set(decideChainsOf(view, market).keys());
const adapters = llmAdaptersOf(view, market).filter(
  (adapter) => !onlyAdapter || adapter === onlyAdapter
);
/**
 * Jev answers quick questions (founder decisions, 2026-11-08): who is never asked one is not measured
 * on them, unless `--adapter` names it, which asks it alone and shows it answering (MFA2).
 */
const measuredOnTriage = (adapter: string) =>
  internalOnly !== true ||
  asksQuickQuestions.has(adapter) ||
  onlyAdapter === adapter;
if (adapters.length === 0) {
  throw new Error(`Market "${market}" has no matching adapter on its chain.`);
}
// What this run asks, priced call by call: each adapter, the routes it is asked on, the cases
// `evaluateRoute` gives each route, and the runs. A whole run books about what the old flat $1.00
// did; triage alone a cent or less (scripts/lib/live-estimate.ts).
const chosen = <T extends { readonly id: string }>(cases: readonly T[]) =>
  cases.filter(({ id }) => onlyCases === undefined || onlyCases.includes(id));
// A move runs each critical case to `movePlan.runs`, so it books those runs (evals/routes/plan.ts).
const caseRuns = (cases: readonly ReplyCase[]) =>
  chosen(cases).reduce(
    (sum, testCase) =>
      sum + (move && testCase.critical === true ? movePlan.runs / runs : 1),
    0
  );
const casesOn = (route: (typeof evaluatedRoutes)[number]) =>
  route === "triage"
    ? // Triage's fifth part asks its own cases beside the route's (SXS2-S2-15), each a call the
      // size of a triage call or smaller.
      chosen(triageCases).length + chosen(fifthPartCases).length
    : route === "judge"
      ? chosen(judgeCases).length
      : route === "memory"
        ? chosen(memoryCases).length
        : route === "reply"
          ? caseRuns(heldCases)
          : caseRuns(openCases);
/**
 * A judge case asks about five questions of about 3,000 tokens each (`judgeParts.claims` in
 * scripts/lib/live-estimate.ts); a memory case is one call of the look back's or the tidy's size,
 * with the tidy's whole cap written back.
 */
const judgeCaseCall = { inputTokens: 15_000, outputTokens: 1000 } as const;
const memoryCaseCall = { inputTokens: 2000, outputTokens: 1200 } as const;
const promptCharacters = productPrompt(base.product.name).length;
const liveBudget = startLiveBudget({
  label: "eval:route",
  estimateUsd: routeEvalUsd(
    adapters.flatMap((adapter) => {
      const definition = adapterRegistry.find(({ id }) => id === adapter);
      return evaluatedRoutes
        .filter(
          (route) =>
            (!onlyRoute || route === onlyRoute) &&
            (definition?.decideOnly !== true || route === "triage") &&
            (route !== "triage" || measuredOnTriage(adapter))
        )
        .map((route) => {
          const spec = effectiveLlmRoute(
            view,
            market,
            definition?.routesFrom ?? adapter,
            route
          );
          return {
            adapter,
            model: spec.model,
            cases: casesOn(route),
            runs,
            call:
              route === "triage"
                ? triageCall
                : route === "judge"
                  ? judgeCaseCall
                  : route === "memory"
                    ? memoryCaseCall
                    : replyCall(
                        promptCharacters,
                        spec.maxOutputTokens ?? uncappedOutput
                      ),
          };
        });
    })
  ),
});
const at = new Date().toISOString().slice(0, 10);
const poolFile = new URL("../evals/route-evals.jsonl", import.meta.url);
let failed = false;
/** Each adapter's judge verdicts by case, compared across vendors once all have run (MFA1). */
const judgeVerdicts = new Map<string, RouteReport["cases"]>();

/* oxlint-disable eslint/no-await-in-loop -- One adapter and one route at a time. */
for (const adapter of adapters) {
  const definition = adapterRegistry.find(({ id }) => id === adapter);
  // What only answers quick questions has one route to speak for, and no turn to hold.
  const quickOnly = definition?.decideOnly === true;
  // One adapter at a time, or a failover would hide which one answered. One that only an internal
  // stack lists brings its table with it (`pinEdits`), and is asked quick questions only if measured.
  // A family's chain names adapters with a model on the stack that holds it, so one only the
  // internal stack lists is pinned there, on the stack the run serves, and never on the market's
  // own stack, which has no model for it (MFA2).
  const ownStack = base.stacks[base.markets[market]?.stack ?? ""];
  const familyOn = (
    family: "message" | "judge"
  ): readonly [string, JsonValue] => [
    ownStack &&
    (Object.hasOwn(ownStack.llm.routes, definition?.routesFrom ?? adapter) ||
      Object.hasOwn(ownStack.llm.decideModels ?? {}, adapter))
      ? `markets.${market}.overrides.llm.decide.${family}`
      : `stacks.${view.markets[market]?.stack ?? ""}.llm.decide.${family}`,
    [adapter],
  ];
  const decideOn = familyOn("message");
  // The judge asks its questions as quick questions of its own family, so they go to this adapter
  // alone too, or Jev would answer for it (MFA1).
  const judgeOn = familyOn("judge");
  const file = quickOnly
    ? edited(base, Object.fromEntries([decideOn]))
    : planeWith(base, [
        ...pinEdits(base, market, adapter),
        ...(measuredOnTriage(adapter) ? [decideOn] : []),
        ...(!onlyRoute || onlyRoute === "judge" ? [judgeOn] : []),
      ]);
  const composition = createComposition({
    file,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
  });
  const llm = composition.stackFor(market, { asDeployment: true }).llm;
  const reports = [];
  /** Triage's fifth part, read on its own cases beside the route's (SXS2-S2-15). */
  const fifthParts: string[] = [];
  for (const route of evaluatedRoutes) {
    if (onlyRoute && route !== onlyRoute) continue;
    if (quickOnly && route !== "triage") continue;
    if (route === "triage" && !measuredOnTriage(adapter)) {
      process.stdout.write(
        `${adapter} triage: not measured, since this stack asks it no quick question\n`
      );
      continue;
    }
    const routesFrom = definition?.routesFrom;
    const report = await evaluateRoute({
      llm,
      market,
      productName: file.product.name,
      cases: onlyCases,
      move,
      runs,
      now: Date.now,
      route,
      model: effectiveLlmRoute(
        servedPlane(file),
        market,
        routesFrom ?? adapter,
        route
      ).model,
    });
    reports.push(report);
    if (route === "judge") judgeVerdicts.set(adapter, report.cases);
    if (report.verdict === "fail") failed = true;
    process.stdout.write(
      `${adapter} ${route}: ${report.verdict} (${shown(rate(report.passed, report.total))})\n`
    );
    // The part outside the route eval's label (RT2): its own cases and verdict, and no pass record.
    // A run of named cases asks the part only where one of them is its own.
    if (
      route === "triage" &&
      (onlyCases === undefined ||
        fifthPartCases.some(({ id }) => onlyCases.includes(id)))
    ) {
      const fifth = await evaluateFifthPart({
        llm,
        market,
        productName: file.product.name,
        cases: onlyCases,
        runs,
        now: Date.now,
      });
      if (fifth.verdict === "fail") failed = true;
      fifthParts.push(fifthPartMarkdown(fifth));
      process.stdout.write(
        `${adapter} triage's fifth part: ${fifth.verdict} (${String(fifth.runs)} runs)\n`
      );
    }
  }
  const section = [
    reportMarkdown({ adapter, reports, at }),
    ...fifthParts,
  ].join("\n");
  process.stdout.write(`\n${section}\n`);
  // Every attempt on the same key adds up (evals/routes/pool.ts): what is recorded is all of them.
  const earlier = existsSync(poolFile)
    ? readPool(readFileSync(poolFile, "utf8"))
    : [];
  const attempts = reports.map((report) => {
    const line = {
      adapter,
      route: report.route,
      model: report.model,
      at,
      cases:
        report.route === "judge"
          ? digestOfText(JSON.stringify(chosen(judgeCases)))
          : report.route === "memory"
            ? digestOfText(JSON.stringify(chosen(memoryCases)))
            : caseSetDigest(
                report.route === "triage"
                  ? chosen(triageCases)
                  : chosen(report.route === "reply" ? heldCases : openCases)
              ),
      prompt: digestOfText(productPrompt(file.product.name)),
      move,
      passed: report.passed,
      total: report.total,
      criticalBroke: report.cases.some((result) =>
        result.plan
          ? !result.plan.holds
          : result.critical && result.passed < result.total
      ),
    };
    const pooled = pooledWith(earlier, line);
    process.stdout.write(
      `${adapter} ${report.route}: attempt ${String(pooled.attempt)}; pooled ${shown(rate(pooled.passed, pooled.total))}: ${pooled.verdict}\n`
    );
    return { report, line, pooled };
  });
  process.stdout.write(
    `Record in routeEvals:\n${JSON.stringify(
      attempts
        .filter(({ pooled }) => pooled.verdict === "pass")
        // The record carries every run on its key so far, never the last attempt alone.
        .map(({ report, pooled }) =>
          Object.assign(recordFor(adapter, report, at), {
            passed: pooled.passed,
            total: pooled.total,
          })
        ),
      null,
      2
    )}\n`
  );
  if (process.argv.includes("--write")) {
    appendFileSync(
      new URL("../evals/route-evals.md", import.meta.url),
      `\n${section}`
    );
    appendFileSync(
      poolFile,
      attempts.map(({ line }) => `${JSON.stringify(line)}\n`).join("")
    );
  }
}
/* oxlint-enable eslint/no-await-in-loop */
// A judge that moves vendor mid-job must give the same verdicts: every run of every case on each
// adapter is compared with the first adapter's, and any difference fails the route (MFA1).
const judged = [...judgeVerdicts];
const [first, ...others] = judged;
if (first) {
  for (const [adapter, cases] of others) {
    const differ = cases.filter((result) => {
      const theirs = first[1].find(({ id }) => id === result.id);
      return (
        JSON.stringify(result.verdicts ?? []) !==
        JSON.stringify(theirs?.verdicts ?? [])
      );
    });
    process.stdout.write(
      `judge verdicts, ${adapter} against ${first[0]}: ${String(cases.length - differ.length)} of ${String(cases.length)} cases the same on every run${differ.length > 0 ? `; differ on ${differ.map(({ id }) => id).join(", ")}` : ""}\n`
    );
    for (const result of differ) {
      const theirs = first[1].find(({ id }) => id === result.id);
      process.stdout.write(
        `  ${result.id}: ${first[0]} ${(theirs?.verdicts ?? []).join(" | ")}; ${adapter} ${(result.verdicts ?? []).join(" | ")}\n`
      );
    }
    if (differ.length > 0) failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
