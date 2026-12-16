/**
 * `pnpm eval:merges`: the merge guard on joins the model really proposes (MEM-MERGE-GUARD's second
 * proof). Sixty made-up documents go through the nightly job's own steps on the `memory` route,
 * and every proposed join is labelled by the facts its lines were made with and put to the guard
 * (`evals/memory/merges/run.ts`).
 *
 *   pnpm eval:merges                         --fake, the default: scripted, no key, no spend
 *   pnpm eval:merges --live                  the 60 calls on the real route (LIVE_BUDGET_USD)
 *   pnpm eval:merges --live --json out.json  every reply kept
 *   pnpm eval:merges --rescore out.json      the kept replies judged again, at $0
 *
 * Exit 1 when it fails, 2 when too few lossy joins were proposed or seeded to decide.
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
import { madeDocuments } from "@evals/memory/merges/documents";
import type { MadeDocument } from "@evals/memory/merges/documents";
import {
  mergeReport,
  mergeVerdict,
  messagesFor,
  rowsOf,
  seededReply,
} from "@evals/memory/merges/run";
import { startLiveBudget } from "./lib/live-budget";
import { callUsd } from "./lib/live-estimate";
import { promptChars } from "../tests/helpers/registered-text";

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
/** What the nightly job lets the model write back (`agent/lib/memory/consolidate.ts`). */
const replyTokens = 1200;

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
const memoryModel = Object.values(stack.llm.routes).at(0)?.memory.model;

const estimateUsd = madeDocuments.reduce((sum, made) => {
  const characters = promptChars(messagesFor(made));
  return (
    sum +
    callUsd({
      adapter: "openai",
      model: memoryModel,
      inputTokens: Math.ceil(characters / 3) + 50,
      outputTokens: replyTokens,
    })
  );
}, 0);

const liveBudget = live
  ? startLiveBudget({ label: "eval:merges", estimateUsd })
  : undefined;

/** Scripted: the planted joins a careful model makes, and the two a careless one does. */
function fakeReply(made: MadeDocument) {
  const at = (kind: string) => made.planted.find((pair) => pair.kind === kind);
  const merges = (["same", "inside", "changed", "sibling"] as const).flatMap(
    (kind) => {
      const pair = at(kind);
      if (!pair) return [];
      const kept = made.lines[kind === "sibling" ? pair.older : pair.newer];
      return kept
        ? [{ indexes: [pair.older, pair.newer], text: kept.text }]
        : [];
    }
  );
  return JSON.stringify({ merges });
}

const keptRun = z.looseObject({
  replies: z.array(z.looseObject({ id: z.string(), text: z.string() })),
});

async function repliesOf(): Promise<readonly { id: string; text: string }[]> {
  if (rescore !== undefined) {
    return keptRun.parse(JSON.parse(readFileSync(rescore, "utf8"))).replies;
  }
  if (!live || !liveBudget) {
    return madeDocuments.map((made) => ({
      id: made.id,
      text: fakeReply(made),
    }));
  }
  const composition = createComposition({
    file,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: liveBudget.guard(fetch),
  });
  const llm = composition.stackFor(market, { asDeployment: true }).llm;
  const replies: { id: string; text: string }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One document at a time, as the nightly job goes. */
  for (const made of madeDocuments) {
    const { text } = await llm
      .complete(
        {
          route: "memory",
          messages: messagesFor(made),
          maxOutputTokens: replyTokens,
        },
        {
          market,
          signal: AbortSignal.timeout(30_000),
          correlationHash: "eval-merges",
        }
      )
      .catch(() => ({ text: "" }));
    replies.push({ id: made.id, text });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return replies;
}

const replies = await repliesOf();
const proposed = madeDocuments.flatMap((made) =>
  rowsOf(made, replies.find(({ id }) => id === made.id)?.text ?? "")
);
const lossyProposed = proposed.filter(({ label }) => label === "lossy").length;
// Fewer than 10 lossy joins proposed: the planted pairs' lossy joins are added, counted apart.
const rows =
  lossyProposed >= 10
    ? proposed
    : [
        ...proposed,
        ...madeDocuments.flatMap((made) =>
          rowsOf(made, seededReply(made), true)
        ),
      ];
const verdict = mergeVerdict(rows);
const mode = rescore === undefined ? (live ? "live" : "fake") : "rescored";
process.stdout.write(
  `eval:merges ${mode}, market ${market}, stack ${marketConfig.stack}, memory ${memoryModel ?? "unknown"}, booked $${(live ? estimateUsd : 0).toFixed(4)}\n`
);
process.stdout.write(`${mergeReport(verdict).join("\n")}\n`);
if (json) {
  writeFileSync(json, JSON.stringify({ verdict, rows, replies }, undefined, 1));
}
if (liveBudget) process.stdout.write(`${liveBudget.summary()}\n`);
process.exitCode =
  verdict.verdict === "holds" ? 0 : verdict.verdict === "fails" ? 1 : 2;
