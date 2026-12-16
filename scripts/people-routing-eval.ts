/**
 * `pnpm eval:people-routing` (risk R4, decision DPT7): which tool the real coordinator route picks
 * for thirty made-up asks, sixteen of people messaging's and fourteen look-alikes, through the live
 * budget (`LIVE_BUDGET_USD`, $0.50 unless set). It runs `evals/people-routing/tests/run.test.ts`
 * with the live switch on, prints the confusion table and every miss, and writes them to
 * `--out <file>` when given. Exit 0 at 28 of 30 or more.
 *
 *   pnpm eval:people-routing                    the live run, under $0.50
 *   pnpm eval:people-routing --out run.json     and what it picked, as JSON
 *   pnpm eval:people-routing --fakes            the fakes only; spends nothing
 *
 * It refuses to start without OPENAI_API_KEY, naming it and never reading its value out, and no
 * line of the run's output is shown with a key's value in it.
 */
import { spawnSync } from "node:child_process";
import { processEnvironment } from "../shared/environment/process.ts";

const args = process.argv.slice(2);
const fakesOnly = args.includes("--fakes");
const outAt = args.indexOf("--out");
const out = outAt === -1 ? undefined : args[outAt + 1];
const env = processEnvironment();

if (!fakesOnly && (env.OPENAI_API_KEY ?? "") === "") {
  process.stderr.write(
    "eval:people-routing needs OPENAI_API_KEY in the environment.\n"
  );
  process.exit(2);
}

const childEnv: NodeJS.ProcessEnv = {
  ...env,
  LIVE_BUDGET_USD: env.LIVE_BUDGET_USD ?? "0.50",
};
if (!fakesOnly) {
  childEnv.LIVE = "1";
  childEnv.PEOPLE_ROUTING_LIVE = "1";
}
if (out !== undefined) childEnv.PEOPLE_ROUTING_OUT = out;

const run = spawnSync(
  "pnpm",
  [
    "exec",
    "vitest",
    "run",
    "evals/people-routing/tests/run.test.ts",
    "--disable-console-intercept",
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: childEnv }
);

/** A key's value never reaches the screen, whatever the child printed. */
const secrets = Object.entries(env)
  .filter(
    ([name, value]) =>
      /KEY|TOKEN|SECRET/u.test(name) && (value ?? "").length >= 8
  )
  .map(([, value]) => value ?? "");
const cleaned = secrets.reduce(
  (text, secret) => text.replaceAll(secret, "[key]"),
  `${run.stdout}${run.stderr}`
);
process.stdout.write(cleaned);
process.exit(run.status ?? 1);
