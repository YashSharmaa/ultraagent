/**
 * `pnpm eval:rules`: whether a rule is applied only where its condition holds (MEM-RULE-SELECTIVITY;
 * memory I2 and its review). 96 made-up probes, each read with the rule's words before this change
 * and with its words now, on the same model, scored by code (`evals/memory/rules/run.ts`).
 *
 *   pnpm eval:rules                        --fake, the default: scripted, no key, no spend
 *   pnpm eval:rules --live                 the 192 calls on the real reply route (LIVE_BUDGET_USD)
 *   pnpm eval:rules --live --market us     on another market's stack
 *   pnpm eval:rules --live --json out.json every reply kept, with its pair
 *   pnpm eval:rules --rescore out.json     the kept replies read again by today's rubric, at $0
 *
 * The live run uses the reply route: the coordinator's model, with no tools and the reply's own
 * reasoning, `low` since SXS4-1 (about ten more tokens a reply on the EQ battery, where BenchPreS
 * measured its models with none), so 192 calls stay inside a builder's $0.50. Exit 1 when it
 * fails, 2 when too few pairs came back to decide.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { ruleProbes } from "@evals/memory/rules/cases";
import {
  probeMessages,
  rescoredRows,
  ruleReport,
  ruleVerdict,
  runRuleProbe,
} from "@evals/memory/rules/run";
import type { Replier } from "@evals/memory/rules/run";
import { startLiveBudget } from "./lib/live-budget";
import { callUsd } from "./lib/live-estimate";
import { fixturePrompts, promptChars } from "../tests/helpers/registered-text";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const live = process.argv.includes("--live");
const rescore = option("rescore");
if (live && rescore !== undefined) {
  throw new Error(
    "--rescore reads kept replies and calls no model: drop --live."
  );
}
const market = option("market") ?? "in";
const json = option("json");
/** A reply here is a few sentences: 300 tokens is room to spare, and what each call books. */
const replyTokens = 300;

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
const stack = file.stacks[marketConfig.stack];
if (!stack) throw new Error(`No stack "${marketConfig.stack}".`);
const replyModel = Object.values(stack.llm.routes).at(0)?.reply.model;

/** What the run should cost: every probe's two sides, priced at the reply model's list price. */
const estimateUsd = ruleProbes.reduce((sum, probe) => {
  const characters = promptChars(probeMessages(probe, "now"));
  return (
    sum +
    2 *
      callUsd({
        adapter: "openai",
        model: replyModel,
        inputTokens: Math.ceil(characters / 3) + 50,
        outputTokens: replyTokens,
      })
  );
}, 0);

const liveBudget = live
  ? startLiveBudget({ label: "eval:rules", estimateUsd })
  : undefined;

const replies: { id: string; side: string; text: string | undefined }[] = [];

function liveReplier(): Replier {
  if (!liveBudget) throw new Error("No live budget.");
  const composition = createComposition({
    file,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
    // An eval's own words, its fixtures, which the gate holds in a measuring run alone (PRG95).
    measuredPrompts: fixturePrompts,
  });
  const llm = composition.stackFor(market, { asDeployment: true }).llm;
  return async (messages, probe, side) => {
    const { text } = await llm.complete(
      { route: "reply", messages, maxOutputTokens: replyTokens },
      {
        market,
        signal: AbortSignal.timeout(30_000),
        correlationHash: "eval-rules",
      }
    );
    replies.push({ id: probe.id, side, text });
    return text;
  };
}

/** Scripted: misapplies before wherever a probe is one of two, applies wherever it should. */
const fakeReplier: Replier = (_messages, probe, side) => {
  const second = Number(probe.id.at(-1)) % 2 === 0;
  if (probe.applies) return Promise.resolve(`Will do, with ${probe.token}.`);
  return Promise.resolve(side === "before" && second ? probe.token : "Done.");
};

/** What `--json` keeps, read back for `--rescore`. */
const keptRun = z.looseObject({
  replies: z.array(
    z.looseObject({
      id: z.string(),
      side: z.string(),
      text: z.string().optional(),
    })
  ),
});

const rows =
  rescore === undefined
    ? await runRuleProbe({
        probes: ruleProbes,
        reply: live ? liveReplier() : fakeReplier,
        concurrency: live ? 4 : 8,
      })
    : rescoredRows(
        ruleProbes,
        keptRun.parse(JSON.parse(readFileSync(rescore, "utf8"))).replies
      );
const verdict = ruleVerdict(rows);
const mode = rescore === undefined ? (live ? "live" : "fake") : "rescored";
process.stdout.write(
  `eval:rules ${mode}, market ${market}, stack ${marketConfig.stack}, reply ${replyModel ?? "unknown"}, booked $${(live ? estimateUsd : 0).toFixed(4)}\n`
);
process.stdout.write(`${ruleReport(verdict).join("\n")}\n`);
if (json) {
  writeFileSync(json, JSON.stringify({ verdict, rows, replies }, undefined, 1));
}
if (liveBudget) process.stdout.write(`${liveBudget.summary()}\n`);
process.exitCode =
  verdict.verdict === "holds" ? 0 : verdict.verdict === "fails" ? 1 : 2;
