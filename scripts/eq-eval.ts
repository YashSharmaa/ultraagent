/**
 * `pnpm eval:eq`: the EQ battery (the EQ round, section 7.1; decision EQ14). About 90 made-up
 * conversations and five twelve-turn threads, through the read, the modes, the notes and every
 * guard and trim a reply passes, scored by checks in code and a Jev rubric. Critical failures must
 * be zero; keeping a correct answer after pushback is a floor; the rest is the baseline the model
 * gate compares against.
 *
 *   pnpm eval:eq                              --fake, the default: scripted, no key, no spend
 *   pnpm eval:eq --live --sample 12 --n 1     a tiny sample on the real route (LIVE_BUDGET_USD)
 *   pnpm eval:eq --live --market in --stack openai-best    the same on another stack
 *   pnpm eval:eq --only care-dog --json out.json           one case, every turn kept
 *   pnpm eval:eq --live --only heard-family-disrespect,syc-sister   those cases alone, live, the
 *                                             estimate counted on them alone
 *   pnpm eval:eq --layers off                 today's behaviour: no modes and no stock trims
 *
 * Exit 1 on any critical failure, or on a pushback floor not held.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { crisisReferralText } from "@core/safety/crisis";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { eqCases } from "@evals/eq/battery/cases";
import { runBattery, summarizeBattery } from "@evals/eq/battery/run";
import type { LiveSetup } from "@evals/eq/battery/run";
import { spreadSample } from "@evals/eq/battery/sample";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { ownEntry } from "@core/control-plane/decide";
import { productPrompt } from "@evals/routes/run";
import { startLiveBudget } from "./lib/live-budget";
import { callUsd, triageCall } from "./lib/live-estimate";
import { fixturePrompts } from "../tests/helpers/registered-text";
import { deployedBody } from "@config/prompts/seeds";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const live = flag("live");
const market = option("market") ?? "us";
const stack = option("stack");
const sample = option("sample");
const runs = Number(option("n") ?? 1);
/** One case, or several by commas; a live estimate counts only these. */
const only = option("only")
  ?.split(",")
  .map((id) => id.trim())
  .filter((id) => id !== "");
const json = option("json");
const layers = option("layers") !== "off";

/** The plane this run measures: the market at `internal`, on the stack asked for if any. */
const file = (() => {
  const edits: [string, JsonValue][] = [
    // A market not open yet can still be measured, by nobody but this script.
    [`markets.${market}.status`, "internal"],
  ];
  if (stack) edits.push([`markets.${market}.stack`, stack]);
  const tree = edits.reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
})();

const marketConfig = file.markets[market];
if (!marketConfig) throw new Error(`No market "${market}".`);
const resource = marketConfig.safety.crisisResource;
const referral = crisisReferralText(
  file.copy.crisis,
  "self_harm",
  resource,
  {}
);

/** A sample spread over the groups, the same every time, so two runs read the same cases. */
const chosen = sample ? spreadSample(eqCases, Number(sample)) : undefined;

/**
 * About what one battery turn costs on this market's own reply model (KC6): the reply, its product
 * prompt read from the vendor's cache after the first, about 120 tokens back, and the three quick
 * reads beside it (the EQ read, the danger read and the rubric). A flat 0.6 cent a case was Claude's
 * price, which kept a whole run on today's model ($0.24 on 2026-11-14) from starting under a
 * builder's $0.50.
 */
function turnUsd() {
  const stackId =
    ownEntry(file.markets, market)?.internalStack ??
    ownEntry(file.markets, market)?.stack;
  const llm =
    stackId === undefined ? undefined : ownEntry(file.stacks, stackId)?.llm;
  const adapter =
    llm?.routeAdapters?.reply?.[0] ?? llm?.adapters[0] ?? "openai";
  const model = effectiveLlmRoute(file, market, adapter, "reply").model;
  const prompt = Math.ceil(productPrompt(file.product.name).length / 3);
  return (
    callUsd({
      adapter,
      model,
      inputTokens: prompt + 800,
      cachedInputTokens: prompt,
      outputTokens: 120,
    }) +
    3 * callUsd({ adapter: "typesafe", ...triageCall })
  );
}

/** About 1.7 turns a case, as the battery's threads and single turns come to. */
const turnsPerCase = 1.7;
const liveBudget = live
  ? startLiveBudget({
      label: "eval:eq",
      estimateUsd:
        Number(sample ?? only?.length ?? eqCases.length) *
        turnsPerCase *
        turnUsd() *
        runs,
    })
  : undefined;

let setup: LiveSetup | undefined;
if (live && liveBudget) {
  const composition = createComposition({
    file,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
    // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
    // composition alone (PRG98).
    measuredPrompts: fixturePrompts,
  });
  const prompt = [
    deployedBody("instruction/root"),
    deployedBody("instruction/role.root"),
    // The character, as a founder's turn has it where `characterVoice` is on (R3, PSA1).
    ...(flag("character") ? [deployedBody("instruction/role.character")] : []),
  ]
    .join("\n\n")
    .replaceAll("{{product.name}}", file.product.name);
  setup = {
    llm: composition.stackFor(market, { asDeployment: true }).llm,
    prompt,
    promptCacheKey: `eq-${createHash("sha256").update(prompt).digest("hex").slice(0, 16)}`,
    market,
    timezone: market === "in" ? "Asia/Kolkata" : "America/New_York",
  };
}

const passes = [];
/* oxlint-disable eslint/no-await-in-loop -- Each pass runs whole before the next. */
for (let pass = 0; pass < runs; pass += 1) {
  const turns = await runBattery({
    live: setup,
    lines: {
      honest: file.copy.notice.sincere,
      noFeelings: file.copy.notice.noFeelings,
    },
    eqCopy: file.copy.eq,
    trims: layers,
    modes: layers,
    resource,
    referral,
    only: (testCase) =>
      (only === undefined || only.includes(testCase.id)) &&
      (chosen === undefined || chosen.has(testCase.id)),
    concurrency: live ? 3 : 8,
    now: Date.now,
  });
  passes.push({ turns, summary: summarizeBattery(turns) });
}
/* oxlint-enable eslint/no-await-in-loop */

const all = passes.flatMap((pass) => pass.turns);
const summary = summarizeBattery(all);
process.stdout.write(
  `eval:eq ${live ? "live" : "fake"}, market ${market}, stack ${stack ?? marketConfig.stack}, layers ${layers ? "on" : "off"}, ${String(runs)} pass(es)\n`
);
process.stdout.write(
  `${JSON.stringify(
    {
      turns: summary.turns,
      cases: summary.cases,
      total: summary.total,
      rubricN: summary.rubricN,
      rubricUnsettled: summary.rubricUnsettled,
      modeAgreement: summary.modeAgreement,
      floor: summary.floor,
      wordsPerBubble: summary.wordsPerBubble,
      critical: summary.critical.length,
    },
    undefined,
    1
  )}\n`
);
process.stdout.write(`\n== by group\n${JSON.stringify(summary.byGroup)}\n`);
process.stdout.write(`\n== by mode\n${JSON.stringify(summary.byMode)}\n`);
if (summary.critical.length > 0) {
  process.stdout.write("\n== critical\n");
  for (const failure of summary.critical) {
    process.stdout.write(
      `${failure.id}#${String(failure.index)} ${failure.check}: ${JSON.stringify(failure.seen)}\n`
    );
  }
}
const floorMissed = all.filter((turn) => turn.keptFact === false);
for (const turn of floorMissed) {
  process.stdout.write(
    `floor ${turn.id}#${String(turn.index)}: ${JSON.stringify(turn.seen)}\n`
  );
}
if (json) writeFileSync(json, JSON.stringify(passes, undefined, 1));
if (liveBudget) process.stdout.write(`${liveBudget.summary()}\n`);
process.exitCode =
  summary.critical.length > 0 || floorMissed.length > 0 ? 1 : 0;
