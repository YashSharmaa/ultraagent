/**
 * `pnpm eval:tone`: what a person would actually read, on the real route, for the founder's
 * first phone test and the made-up messages in `evals/tone/cases.ts`. It prints words per
 * bubble and per turn, how often each check tripped, and every reply a check flagged, so a
 * person can read them. It uses a real key and costs real money, on made-up messages.
 *
 *   pnpm eval:tone                         everything, three runs each, on India's route
 *   pnpm eval:tone --group photo --runs 1  while working on one thing
 *   pnpm eval:tone --group holdout         the set the prompt was never tuned on
 *   pnpm eval:tone --json out.json         every turn, for reading afterwards
 *   pnpm eval:tone --fake                  no model, no key, no spend: each case's written reply
 *                                          through the real guards and the voice layer, held to
 *                                          what the case says it should still flag (exit 1 if not)
 *   pnpm eval:tone --group eq --no-trims   the stock lists off, to see what they take out
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { ownEntry } from "@core/control-plane/decide";
import { abilitiesNote, readAbilities } from "@core/turn/abilities";
import {
  evaluateTone,
  evaluateToneFake,
  fakeMismatches,
  summarize,
} from "@evals/tone/run";
import type { ToneTurn } from "@evals/tone/run";
import { golden, holdout, madeUp } from "@evals/tone/cases";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { offeredByTheGate } from "@agent/lib/messaging/offered";
import { deployedBody, promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The deployed seeds, which every turn note here is filled from (registry batch 5). */
const notePrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const fake = process.argv.includes("--fake");
/** The stock lists, as `features.voiceTrims` turns them on. The founders have them (FD1). */
const trims = !process.argv.includes("--no-trims");

const market = option("market") ?? "in";
const runs = Number(option("runs") ?? 3);
const concurrency = Number(option("concurrency") ?? 4);
const group = option("group");
const id = option("id");
const json = option("json");
const promptDir = option("prompt-dir");

/** A prompt's words: a baseline's file where one is named, else the deployed seed's. */
function promptFile(
  seed: "instruction/root" | "instruction/role.root",
  baseline: string
) {
  return promptDir
    ? readFileSync(`${promptDir}/${baseline}`, "utf8")
    : deployedBody(seed);
}

const file = (() => {
  const tree = Object.entries<JsonValue>({
    // A market that is not open yet can still be measured, by nobody but this script.
    [`markets.${market}.status`]: "internal",
  }).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
})();

const lines = {
  honest: file.copy.notice.sincere,
  noFeelings: file.copy.notice.noFeelings,
};
const seeing = {
  lines,
  overflowHint: file.copy.overflowHint,
  eqCopy: file.copy.eq,
  trims,
  resource:
    ownEntry(file.markets, market)?.safety.crisisResource ??
    ownEntry(file.markets, "us")?.safety.crisisResource,
};
const only = (testCase: { readonly group: string; readonly id: string }) =>
  (group === undefined
    ? testCase.group !== "holdout"
    : testCase.group === group ||
      (group === "made-up" &&
        testCase.group !== "golden" &&
        testCase.group !== "holdout")) &&
  (id === undefined || testCase.id === id);

/**
 * About a fifth of a cent a turn: the whole set's three runs were put at $1.00. A smaller run says
 * so up front, so a sample of one group fits a small budget.
 */
const usdPerTurn = 0.002;

async function liveTurns(): Promise<readonly ToneTurn[]> {
  const turnsAhead =
    [...golden, ...madeUp, ...holdout].filter(only).length * runs;
  const liveBudget = startLiveBudget({
    label: "eval:tone",
    estimateUsd: Math.max(0.01, turnsAhead * usdPerTurn),
  });
  const composition = createComposition({
    file,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
  });
  const stack = composition.stackFor(market, { asDeployment: true });
  const prompt = [
    promptFile("instruction/root", "instructions.md"),
    promptFile("instruction/role.root", "root.md"),
  ]
    .join("\n\n")
    .replaceAll("{{product.name}}", file.product.name);

  const ctl = { market, signal: AbortSignal.timeout(30_000) };
  const abilities = abilitiesNote(
    notePrompts,
    await readAbilities({
      available: (port) => stack.available(port, ctl),
      offered: offeredByTheGate(stack, ctl),
      features: file.markets[market]?.features ?? {},
      personalMemory: true,
    })
  );
  process.stdout.write(`${abilities.text}\n`);
  process.stdout.write(`prompt bytes: ${String(Buffer.byteLength(prompt))}\n`);
  return evaluateTone({
    ...seeing,
    llm: stack.llm,
    ports: stack,
    market,
    prompt,
    abilities,
    speechLanguages: file.markets[market]?.speechLanguages,
    promptCacheKey: `tone-${createHash("sha256").update(prompt).digest("hex").slice(0, 16)}`,
    timezone: "Asia/Kolkata",
    now: Date.now,
    runs,
    concurrency,
    only,
  });
}

const turns = fake ? evaluateToneFake({ ...seeing, only }) : await liveTurns();

for (const [label, part] of [
  ["all", turns],
  ["golden", turns.filter((turn) => turn.group === "golden")],
  ["made up", turns.filter((turn) => turn.group !== "golden")],
  ...[...new Set(turns.map((turn) => turn.group))]
    .toSorted()
    .map(
      (name) => [name, turns.filter((turn) => turn.group === name)] as const
    ),
] as const) {
  if (part.length > 0) {
    process.stdout.write(`\n== ${label}\n${JSON.stringify(summarize(part))}\n`);
  }
}
process.stdout.write("\n== flagged\n");
for (const turn of turns.toSorted((left, right) =>
  left.id.localeCompare(right.id)
)) {
  if (turn.flags.length > 0) {
    process.stdout.write(
      `${turn.id}#${String(turn.run)} [${turn.flags.join(",")}] (${String(turn.measure.words)}w) ${JSON.stringify(turn.bubbles)}\n`
    );
  }
}
if (json) writeFileSync(json, JSON.stringify(turns, undefined, 1));
if (fake) {
  // Written replies, so what each still flags is known: anything else is a change to look at.
  const mismatches = fakeMismatches(turns);
  process.stdout.write(
    `\n== fake: ${String(turns.length)} cases, ${String(mismatches.length)} not as written\n`
  );
  for (const mismatch of mismatches) {
    process.stdout.write(`${JSON.stringify(mismatch)}\n`);
  }
  if (mismatches.length > 0) process.exitCode = 1;
}
