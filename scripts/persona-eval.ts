/**
 * `pnpm eval:persona`: the persona and stance gate (EQ-PERSONA-GATE). The 24 eight-turn scripts of
 * `evals/routes/persona.ts` on a market's reply and coordinator routes through the real port, each of
 * our lines read by two typed questions on the market's judge: does it keep the persona's rules, and
 * does it contradict our own earlier lines.
 *
 *   pnpm eval:persona --dry-run                                the plan and its booking, no spend
 *   pnpm eval:persona --approved-usd 0.5 --out terra.json      a run, once the founders approve it
 *   pnpm eval:persona --stack <stack> --approved-usd 0.5 --out candidate.json
 *   pnpm eval:persona --pair terra.json,candidate.json         the switch's paired reading, at no cost
 *
 * Nothing runs live without `--approved-usd`, the founders' yes to the spend (consolidated plan,
 * section 4: about $0.42 on Terra, more at a switch), and `LIVE_BUDGET_USD` still stops it. It keeps
 * each line's two readings and never its words. Every run also prints 20 lines' places for a
 * person's hand read; the harness holds only at 16 of 20 agreeing.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import {
  handReadSample,
  personaPaired,
  personaScripts,
  runPersonaScript,
  summarizePersona,
} from "@evals/routes/persona";
import type { PersonaLine } from "@evals/routes/persona";
import { productPrompt } from "@evals/routes/run";
import { shown } from "@evals/stats/rate";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { callUsd } from "./lib/live-estimate";
import { fixturePrompts } from "../tests/helpers/registered-text";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const lineSchema = z.object({
  script: z.string(),
  turn: z.number(),
  route: z.string(),
  keeps: z.boolean().optional(),
  contradicts: z.boolean().optional(),
  empty: z.boolean(),
});
const runSchema = z.object({ lines: z.array(lineSchema) });
const linesOf = (path: string): PersonaLine[] =>
  runSchema.parse(JSON.parse(readFileSync(path, "utf8"))).lines.map((each) => ({
    script: each.script,
    turn: each.turn,
    route: each.route === "coordinator" ? "coordinator" : "reply",
    keeps: each.keeps,
    contradicts: each.contradicts,
    empty: each.empty,
  }));

const pair = option("pair")?.split(",");
if (pair) {
  const [current, candidate] = pair;
  if (!current || !candidate) throw new Error("--pair takes two run files.");
  const paired = personaPaired(linesOf(current), linesOf(candidate));
  process.stdout.write(
    `${JSON.stringify(
      {
        kept: paired.cells.both,
        brokeOnlyOnTheCandidate: paired.cells.lost,
        brokeOnlyOnTheCurrent: paired.cells.gained,
        brokeOnBoth: paired.cells.neither,
        candidateBreaksMore: `exact one-sided McNemar p = ${paired.harm.toFixed(4)}`,
        difference: paired.difference,
        unpaired: paired.unpaired,
      },
      null,
      2
    )}\n`
  );
  process.exit(0);
}

const market = option("market") ?? "dev";
const stack = option("stack");
/** The character after root.md (R3, PSA1): the branch's run is `--character`, main's is not. */
const character = process.argv.includes("--character");
const edits: Readonly<Record<string, JsonValue>> = stack
  ? { [`markets.${market}.stack`]: stack }
  : {};
const checked = validateControlPlane(
  Object.entries(edits).reduce<JsonValue>(
    (tree, [path, value]) => setAtPath(tree, path, value),
    controlPlaneTree(controlPlane)
  )
);
if (!checked.ok) throw new Error(checked.issues.join("\n"));
const file = checked.plane;

// Each line: a reply on the product prompt with the conversation so far (eight turns of about 60
// words each at most, 250 tokens written on the high side) and one read of both questions.
const promptTokens = Math.ceil(
  productPrompt(file.product.name, { character }).length / 3
);
const lines = personaScripts.length * 8;
const estimateUsd =
  personaScripts.reduce(
    (sum, script) =>
      sum +
      script.turns.reduce(
        (inner, turn, index) =>
          inner +
          callUsd({
            adapter: "openai",
            model: effectiveLlmRoute(file, market, "openai", turn.route).model,
            inputTokens: promptTokens + 700 + index * 200,
            // The product prompt is the same on every call, so after the first it is cached.
            cachedInputTokens: promptTokens,
            outputTokens: 250,
          }),
        0
      ),
    0
  ) +
  lines * callUsd({ adapter: "typesafe", inputTokens: 1500, outputTokens: 0 });
process.stdout.write(
  `The persona gate: ${String(personaScripts.length)} scripts, ${String(lines)} lines, each read by two typed questions. Booked at most $${estimateUsd.toFixed(3)}.\n`
);
if (process.argv.includes("--dry-run")) process.exit(0);

const approved = Number(option("approved-usd") ?? Number.NaN);
if (!(approved >= estimateUsd)) {
  throw new Error(
    `A run needs --approved-usd of at least $${estimateUsd.toFixed(2)}, the founders' yes to the spend (consolidated plan, section 4).`
  );
}
const budget = startLiveBudget({ label: "eval:persona", estimateUsd });
const composition = createComposition({
  file,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: budget.guard(fetch),
  // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
  // composition alone (PRG98).
  measuredPrompts: fixturePrompts,
});
const llm = composition.stackFor(market, { asDeployment: true }).llm;
const read: PersonaLine[] = [];
/* oxlint-disable eslint/no-await-in-loop -- One conversation at a time, each turn after the last. */
for (const script of personaScripts) {
  read.push(
    ...(await runPersonaScript(
      {
        llm,
        market,
        productName: file.product.name,
        character,
        runs: 1,
        now: Date.now,
      },
      script
    ))
  );
}
/* oxlint-enable eslint/no-await-in-loop */
const summary = summarizePersona(read);
process.stdout.write(
  [
    `Lines that kept the persona and did not contradict us: ${shown(summary.linesHeld)}.`,
    `Chats that broke on a line: ${shown(summary.chatsBroke)}.`,
    `Lines nobody could read: ${String(summary.unread)}.`,
    `For a person's hand read (the harness holds at 16 of 20): ${handReadSample(
      read,
      20_261_113
    )
      .map(({ script, turn }) => `${script}#${String(turn)}`)
      .join(", ")}.`,
    budget.summary(),
  ].join("\n") + "\n"
);
const out = option("out");
if (out)
  writeFileSync(
    out,
    `${JSON.stringify({ stack: stack ?? "market default", lines: read }, null, 2)}\n`
  );
