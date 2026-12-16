/**
 * The sentinel draw test (H-3): which made-up messages the speed lane's `--sentinel <n>` sends.
 * Each of the 20 candidates in `sentinelCandidates` is read once by triage's first half, as a turn
 * reads it, and run on the reply route with the chat turn's note as many times as `--runs` says,
 * each stopped where the route model would run it again with tools on (`measureSentinel`), so no
 * second run is paid for. A candidate is pinned when triage read it as chat and it drew the
 * sentinel on half or more of its runs (`pinnedByDraw`). It prints counts and the pinned list only.
 *
 *   LIVE_BUDGET_USD=0.02 pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/speed-sentinel-draw.ts --market au --runs 2 [--out draw.json]
 *
 * It uses real keys and costs real money, on made-up words: about $0.0004 a reply run with its
 * prefix cached and $0.00002 a triage read, so 20 candidates at 2 runs is about $0.02, and the
 * live budget stops it at `LIVE_BUDGET_USD`.
 */
import { writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { interpretTriage } from "@core/turn/triage";
import { racedMessageBundle, racedTriageQuestions } from "@core/turn/questions";
import { measureSentinel } from "@evals/routes/sentinel";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { pinnedByDraw, sentinelCandidates } from "./lib/speed-stages";
import type { SentinelDraw } from "./lib/speed-stages";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const market = option("market") ?? "au";
const runs = Number(option("runs") ?? "2");
const out = option("out");
const adapter = "openai";
if (!Number.isInteger(runs) || runs < 1)
  throw new Error("--runs takes a whole number.");
const liveBudget = startLiveBudget({
  label: "speed sentinel draw",
  estimateUsd: sentinelCandidates.length * (runs * 0.0004 + 0.00002) + 0.002,
});
// The market at `internal`, as the founders' own is, so triage asks whom they get (Jev) and the
// reply route is the one their chat turns run on.
const tree = setAtPath(
  setAtPath(
    controlPlaneTree(controlPlane),
    `markets.${market}.overrides.llm.adapters`,
    [adapter]
  ),
  `markets.${market}.status`,
  "internal"
);
const file = validateControlPlane(tree);
if (!file.ok) throw new Error(file.issues.join("\n"));
const composition = createComposition({
  file: file.plane,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: liveBudget.guard(fetch),
});
const llm = composition.stackFor(market, { asDeployment: true }).llm;
const model = effectiveLlmRoute(file.plane, market, adapter, "reply").model;

/** Triage's first half on the message alone, as a turn asks it: its route, or undefined unread. */
async function routeOf(message: string) {
  try {
    const result = await llm.decide(
      {
        route: "triage",
        family: "message",
        input: [{ role: "user", content: [{ type: "text", text: message }] }],
        questions: racedTriageQuestions(seedPrompts),
        oneJudgment: racedMessageBundle(seedPrompts, {
          crisis: true,
          age: true,
          stop: true,
        }),
        promptCacheKey: "speed-sentinel-draw",
        channel: "telegram",
      },
      { market, signal: AbortSignal.timeout(10_000) }
    );
    return { route: interpretTriage(result).route, answeredBy: result.model };
  } catch (cause) {
    return {
      route: undefined,
      failure: cause instanceof Error ? cause.name : "unknown",
    };
  }
}

const rows: (SentinelDraw & {
  readonly answeredBy?: string | undefined;
  readonly unread: number;
})[] = [];
/* oxlint-disable eslint/no-await-in-loop -- One at a time, so a key is not hammered. */
for (const message of sentinelCandidates) {
  if (liveBudget.reached()) break;
  const triage = await routeOf(message);
  const drawn = await measureSentinel({
    llm,
    market,
    productName: file.plane.product.name,
    now: Date.now,
    codeFirst: false,
    cases: Array.from({ length: runs }, (_, at) => ({
      id: `draw-${String(at)}`,
      stratum: "errand" as const,
      message,
    })),
  });
  const read = drawn.filter((result) => result.error === undefined);
  rows.push({
    message,
    route: triage.route,
    answeredBy: "answeredBy" in triage ? triage.answeredBy : undefined,
    drew: read.map((result) => result.caught),
    unread: drawn.length - read.length,
  });
}
/* oxlint-enable eslint/no-await-in-loop */
const pinned = pinnedByDraw(rows);
process.stdout.write(
  `reply on "${model}" (${adapter}), market ${market}, ${String(runs)} runs a candidate\n`
);
for (const [index, row] of rows.entries()) {
  process.stdout.write(
    `  ${String(index + 1).padStart(2)} route ${row.route ?? "unread"}, drew ${String(row.drew.filter(Boolean).length)} of ${String(row.drew.length)}${row.unread > 0 ? `, ${String(row.unread)} unread` : ""}${pinned.includes(row.message) ? ", pinned" : ""}\n`
  );
}
process.stdout.write(
  `pinned ${String(pinned.length)} of ${String(rows.length)}\n`
);
if (out) {
  writeFileSync(
    out,
    `${JSON.stringify({ model, market, runs, at: new Date().toISOString(), rows, pinned }, undefined, 1)}\n`
  );
}
process.stdout.write(`${liveBudget.summary()}\n`);
