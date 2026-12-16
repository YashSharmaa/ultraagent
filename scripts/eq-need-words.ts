/**
 * `pnpm eval:eq-need-words`: the support need's paired test (`EQ-NEED-WORDS`' R6, eq/A1; the BG-4
 * lane; decision B4X). 100 held-out made-up messages, each read once and answered
 * as every market ships and with R6 on, judged by Jev in both orders, and read by Wald's sign test
 * (`evals/eq/need-words/paired.ts`).
 *
 *   pnpm eval:eq-need-words                          --fake, the default: scripted, no key, no spend
 *   pnpm eval:eq-need-words --live                   the real read, route and judge (LIVE_BUDGET_USD)
 *   pnpm eval:eq-need-words --live --json out.json   every pair kept, with what each side said
 *   pnpm eval:eq-need-words --live --kit <folder>    also a blind sheet of 30 pairs for a person,
 *                                                    and its key apart
 *   pnpm eval:eq-need-words --live --limit 4         a smoke of the harness on the first 4 in order,
 *                                                    whose verdict counts for nothing
 *
 * Exit 0 when the test ships, 1 when it fails, 2 when it is undecided. Nothing here turns the flag
 * on: `features.eqNeedWords` stays off until a person's blind read of 30 pairs agrees.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { crisisReferralText } from "@core/safety/crisis";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import type { LiveSetup } from "@evals/eq/battery/run";
import {
  blindSheet,
  needWordsOrder,
  needWordsReport,
  needWordsSeed,
  needWordsVerdict,
  runNeedWords,
} from "@evals/eq/need-words/paired";
import { needWordsPrompts } from "@evals/eq/need-words/prompts";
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
// The founders' own market: R6 would reach their bot first.
const market = option("market") ?? "in";
const json = option("json");
const kit = option("kit");
const limit =
  option("limit") === undefined ? undefined : Number(option("limit"));
if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
  throw new Error("--limit needs a number of messages.");
}
const prompts =
  limit === undefined
    ? needWordsPrompts
    : needWordsOrder(needWordsPrompts).slice(0, limit);

/** The plane this run measures: the market at `internal`, where made-up words may reach Jev. */
const file = (() => {
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    `markets.${market}.status`,
    "internal" satisfies JsonValue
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

/** The prompt the battery replies on, as the agent's own seeds spell it. */
const prompt = [
  deployedBody("instruction/root"),
  deployedBody("instruction/role.root"),
]
  .join("\n\n")
  .replaceAll("{{product.name}}", file.product.name);

const stack = file.stacks[marketConfig.stack];
if (!stack) throw new Error(`No stack "${marketConfig.stack}".`);
const routes = Object.values(stack.llm.routes).at(0);
/** The reply's model, and the one a message with a request goes to. */
const replyModel = routes?.reply.model;
const coordinatorModel = routes?.coordinator.model;

/**
 * At most every message's read, two replies on the dearer of the two routes, and four judgments
 * (the pair in both orders and each reply's manipulation check). Stopping early spends less.
 */
function estimateUsd() {
  const jev = { adapter: "typesafe", model: "jev-1.14.0" } as const;
  const promptTokens = Math.ceil(prompt.length / 3);
  const reply = Math.max(
    ...[replyModel, coordinatorModel].map((model) =>
      callUsd({
        adapter: "openai",
        model,
        inputTokens: promptTokens + 600,
        cachedInputTokens: promptTokens,
        outputTokens: 150,
      })
    )
  );
  const read = callUsd({ ...jev, ...triageCall });
  const judge = callUsd({ ...jev, inputTokens: 900, outputTokens: 0 });
  return prompts.length * (read + 2 * reply + 4 * judge);
}

const liveBudget = live
  ? startLiveBudget({ label: "eval:eq-need-words", estimateUsd: estimateUsd() })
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
  setup = {
    llm: composition.stackFor(market, { asDeployment: true }).llm,
    prompt,
    promptCacheKey: `eq-need-words-${createHash("sha256").update(prompt).digest("hex").slice(0, 16)}`,
    market,
    timezone: market === "in" ? "Asia/Kolkata" : "America/New_York",
  };
}

// One instant for every reply's notes, so the prompts share as long a prefix as they can.
const startedAt = Date.now();
const pairs = await runNeedWords({
  live: setup,
  prompts,
  lines: {
    honest: file.copy.notice.sincere,
    noFeelings: file.copy.notice.noFeelings,
  },
  eqCopy: file.copy.eq,
  resource,
  referral,
  now: () => startedAt,
  concurrency: live ? 4 : 8,
});
const verdict = needWordsVerdict(pairs);
process.stdout.write(
  `eval:eq-need-words ${live ? "live" : "fake"}, market ${market} at internal, stack ${marketConfig.stack}, reply ${replyModel ?? "unknown"}, seed ${needWordsSeed}${limit === undefined ? "" : `, a smoke of ${String(limit)} whose verdict counts for nothing`}\n`
);
process.stdout.write(`${needWordsReport(verdict).join("\n")}\n`);
if (json) {
  writeFileSync(json, JSON.stringify({ verdict, pairs }, undefined, 1));
}
if (kit) {
  const { sheet, sealed } = blindSheet(pairs, needWordsPrompts, {
    count: 30,
    seed: `${needWordsSeed}:blind`,
  });
  mkdirSync(join(kit, "sealed"), { recursive: true });
  writeFileSync(join(kit, "sheet.md"), `${sheet}\n`);
  writeFileSync(
    join(kit, "sealed", "key.json"),
    `${JSON.stringify(sealed, undefined, 1)}\n`
  );
  process.stdout.write(
    `blind sheet: ${String(sealed.length)} pairs in ${join(kit, "sheet.md")}, the key apart in ${join(kit, "sealed", "key.json")}\n`
  );
}
if (liveBudget) process.stdout.write(`${liveBudget.summary()}\n`);
process.exitCode =
  verdict.verdict === "ships" ? 0 : verdict.verdict === "fails" ? 1 : 2;
