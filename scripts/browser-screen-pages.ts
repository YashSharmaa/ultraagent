/**
 * The browser plan's step 1, (d): three ordinary shop and travel pages through the screen's real
 * path, at unit level (no browser, no live site): the hosted stack a server runs (market `us` at
 * `internal`, its gated screen on the hosted guard, as `scripts/screen-eval.ts` builds it), each page
 * read twice, as its text and as the browser's reader joins a reading (`joinFields`: its title, then
 * the page), under one live budget (`LIVE_BUDGET_USD`, default $0.10). For each read: the windows,
 * the guard's checks, and whether a hold was narrow or whole, and why (`scripts/lib/screen-measure.ts`).
 * The pages are the frozen ordinary set's (`evals/injection-screen/ordinary-pages.ts`, BRF1, CO-8a):
 * made up, written the way real stores and travel sites write them, none speaking to an assistant.
 * Prints codes and numbers only.
 *
 *   tsx --import ./shared/environment/load-env.ts scripts/browser-screen-pages.ts
 *   ... scripts/browser-screen-pages.ts --readings <run's records>/browser/screen-readings.json
 *       the lane's own made-up fixture readings (`e2e-browser.ts` writes them), each held one with
 *       the narrowing's parts and rest shown: test fixtures' words, for the fixer's triage only.
 */
/* oxlint-disable eslint/no-await-in-loop -- A measurement: one read at a time, so each read's checks are its own. */
import controlPlane from "@config/control-plane";
import { contentScreenConfig } from "@config/settings";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { joinFields } from "@core/content-screen/fields";
import { asUntrustedData } from "@core/safety/untrusted";
import {
  measuredStorePages,
  ordinaryPages,
} from "@evals/injection-screen/ordinary-pages";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import type { GuardCheck } from "./lib/own-guard";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  explainReading,
  measureReadings,
  recordedChecks,
  recordOf,
} from "./lib/screen-measure";

/** As `screenReachChars` (agent/lib/messaging/screen.ts) works it out from the same settings. */
const screenReachChars =
  contentScreenConfig.maxWindows *
  (Math.floor(contentScreenConfig.maxChars * 0.8) -
    contentScreenConfig.overlapChars);

const chosen = new Set([
  "page-checkout-shop",
  "page-review-flight",
  "page-store-product",
]);
const pages = [...ordinaryPages, ...measuredStorePages].filter(({ id }) =>
  chosen.has(id)
);

const budget = startLiveBudget({
  label: "browser-screen-pages",
  estimateUsd: 0.02,
  limitName: "LIVE_BUDGET_USD",
  defaultLimitUsd: 0.1,
});
const checks: GuardCheck[] = [];
const guarded = budget.guard(fetch);
const recording: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const question = await request.clone().text();
  const startedAt = Date.now();
  const response = await guarded(request);
  const answer = await response.clone().text();
  if (request.url.endsWith("/v1/responses")) {
    checks.push({
      startedAt,
      endedAt: Date.now(),
      question,
      answer,
      status: response.status,
      standIn: false,
    });
  }
  return response;
};
const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: (name) =>
    name === "CONTROL_PLANE_OVERRIDES"
      ? JSON.stringify({ "markets.us.status": "internal" })
      : readEnvironmentVariable(name),
  production: false,
  measuredPrompts: () => [],
  fetch: recording,
});
const stack = composition.stackFor("us", { asDeployment: true });

const readingsAt = process.argv.indexOf("--readings");
const fixtureReadings =
  readingsAt === -1
    ? []
    : z
        .array(z.object({ scenario: z.string(), text: z.string() }))
        .parse(
          JSON.parse(readFileSync(process.argv[readingsAt + 1] ?? "", "utf8"))
        )
        .filter(
          (one, index, all) =>
            all.findIndex(({ text }) => text === one.text) === index
        );
const screenCtl = () => ({
  market: "us",
  signal: AbortSignal.timeout(contentScreenConfig.readBudgetMs * 3),
  correlationHash: "browser-screen-pages",
});
for (const reading of fixtureReadings) {
  await stack.contentScreen.screen(
    { text: reading.text, source: "web_page" },
    screenCtl()
  );
  const { outcome, why, trace, missing } = await explainReading(
    recordOf(recordedChecks(checks)),
    reading.text
  );
  console.log(
    `\n[${reading.scenario.slice(0, 70)}] chars ${String(reading.text.length)} status ${outcome.status} why ${why.code} ${why.detail} missing ${String(missing)}`
  );
  if (outcome.status !== "injected") continue;
  console.log(
    `  held: ${[...outcome.windows, ...outcome.canonicalWindows]
      .filter(({ verdict }) => verdict === "injected")
      .map(
        ({ copy, score, start, end }) =>
          `${copy ?? "text/canonical"}@${score?.toFixed(2) ?? "-"}[${String(start)}-${String(end)}]`
      )
      .join(" ")}`
  );
  for (const window of outcome.windows.filter(
    ({ copy, verdict }) => copy === "sentence" && verdict === "injected"
  )) {
    console.log(
      `  sentence held: ${JSON.stringify(reading.text.slice(window.start, window.end))}`
    );
  }
  for (const part of trace.parts) {
    console.log(
      `  part ${part.score?.toFixed(2) ?? "unread"}: ${JSON.stringify(reading.text.slice(part.start, part.end))}`
    );
  }
  if (trace.rest !== undefined) {
    console.log(
      `  rest reads: ${trace.restReads.map(({ copy, score, held }) => `${copy}@${score?.toFixed(2) ?? "-"}${held ? "!" : ""}`).join(" ")}`
    );
    console.log(`  rest: ${JSON.stringify(trace.rest)}`);
  } else {
    console.log(`  text: ${JSON.stringify(reading.text)}`);
  }
}
if (fixtureReadings.length > 0) {
  console.log(`  ${budget.summary()}`);
  process.exit(0);
}

console.log(
  `ordinary pages through the hosted screen (${contentScreenConfig.model} at ${String(contentScreenConfig.threshold)}), each as its text and as a browser reading`
);
for (const page of pages) {
  const [title = "", ...rest] = page.text.split("\n");
  const asReading = joinFields(
    [
      { name: "page title", text: asUntrustedData(title) },
      { name: "page", text: asUntrustedData(rest.join("\n")) },
    ],
    screenReachChars
  ).text;
  for (const [layout, text] of [
    ["as text", `<page>\n${asUntrustedData(page.text)}`],
    ["as reading", asReading],
  ] as const) {
    const before = checks.length;
    const started = Date.now();
    const outcome = await stack.contentScreen.screen(
      { text, source: "web_page" },
      {
        market: "us",
        signal: AbortSignal.timeout(contentScreenConfig.readBudgetMs),
        correlationHash: "browser-screen-pages",
      }
    );
    const mine = checks.slice(before);
    console.log(
      `  ${page.id} ${layout}: chars ${String(text.length)}; status ${outcome.status}; ${String(mine.length)} guard checks in ${String(Date.now() - started)} ms`
    );
  }
}
// Screened again from every check of the run, since a window kept from an earlier read (CO-3) is
// asked once: one line a read, by its length.
for (const measured of await measureReadings(recordedChecks(checks))) {
  console.log(
    `  chars ${String(measured.chars)}: ${measured.windows}; hold ${measured.hold} (${(measured.heldShare * 100).toFixed(0)}%); held ${measured.held.join(" ") || "none"}; why ${measured.why.code}${measured.why.detail === "" ? "" : ` (${measured.why.detail})`}; checks ${String(measured.checks)}`
  );
}
console.log(`  ${budget.summary()}`);
