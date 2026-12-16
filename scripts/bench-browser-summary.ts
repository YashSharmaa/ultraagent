/**
 * The browser bench's summary over recorded runs, with no browser, no model and no spend
 * (BA-COUNTS; decision IN18). Each file is what `pnpm bench:browser --out` wrote: made-up flows, so
 * no person's words are in it. It prints, per file and model, the intervals, the intra-flow
 * correlation and design effect, pass^k, the terminal-stop share and the worker's report, and then
 * the sequential site verdict's exact operating characteristic beside 10,000 simulated runs.
 *
 *   pnpm bench:browser-summary <runs.json> [<runs.json> ...] [--trials 10000] [--seed 1]
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import {
  siteVerdict,
  sprtExact,
  sprtSimulated,
  summaryLines,
} from "./lib/browser-bench-stats.ts";
import type { BenchRecord } from "./lib/browser-bench-stats.ts";
import { siteFlows } from "../tests/helpers/browser-sites.ts";

/** Flows whose site refuses the booking with a 200: there the right report is "failure" (VA1). */
const refusalFlows: ReadonlySet<string> = new Set(
  siteFlows.flatMap((flow) => (flow.failsAt === undefined ? [] : [flow.name]))
);

const recordSchema = z.looseObject({
  model: z.string(),
  flow: z.string(),
  success: z.boolean(),
  why: z.string(),
  reported: z.string().optional(),
});

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const trials = Number(flag("--trials") ?? "10000");
const seed = Number(flag("--seed") ?? "1");
const files = argv.filter(
  (arg, index) =>
    !arg.startsWith("--") && !(argv[index - 1] ?? "").startsWith("--")
);
if (files.length === 0) {
  throw new Error(
    "Name the recorded runs: tsx scripts/bench-browser-summary.ts <runs.json> ..."
  );
}

const all: BenchRecord[] = [];
for (const file of files) {
  const records: BenchRecord[] = z
    .array(recordSchema)
    .parse(JSON.parse(readFileSync(file, "utf8")));
  all.push(...records);
  for (const model of new Set(records.map((record) => record.model))) {
    const label = `${basename(file)} ${model}`;
    for (const line of summaryLines(
      label,
      records.filter((record) => record.model === model),
      refusalFlows
    )) {
      console.log(line);
    }
  }
}
if (files.length > 1) {
  for (const line of summaryLines(
    `all ${String(files.length)} files`,
    all,
    refusalFlows
  )) {
    console.log(line);
  }
}

const { p0, p1, alpha, beta } = siteVerdict;
console.log(
  `\nsite verdict: ready at ${String(p1)}, not ready at ${String(p0)}, ${String(alpha)} and ${String(beta)} errors`
);
for (const p of [0.5, p0, 0.7, 0.8, p1, 0.95]) {
  const exact = sprtExact(p);
  const simulated = sprtSimulated(p, trials, seed + Math.round(p * 1000));
  console.log(
    `  p ${p.toFixed(2)}: not ready ${exact.notReady.toFixed(3)} exact, ${simulated.notReady.toFixed(3)} in ${String(trials)} runs; runs ${exact.meanRuns.toFixed(1)} exact (sd ${exact.sdRuns.toFixed(1)}), ${simulated.meanRuns.toFixed(1)} simulated`
  );
}
