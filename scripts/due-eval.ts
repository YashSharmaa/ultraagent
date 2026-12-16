/**
 * `pnpm eval:due`: ON-DUE-OWED's proofs (BG4-M; the ontology review's I6). First the day reader on 123 made-up deadline phrases, by code
 * at $0; then the loose-end reader end to end on 60 made-up exchanges, on the look back's own
 * prompt and route, where the day must be right in at least 54 of 60 (`evals/memory/due/run.ts`).
 *
 *   pnpm eval:due                         --fake, the default: scripted replies, no key, no spend
 *   pnpm eval:due --live                  the 60 calls on the real `memory` route (LIVE_BUDGET_USD)
 *   pnpm eval:due --live --json out.json  every reply kept
 *   pnpm eval:due --rescore out.json      the kept replies scored again, at $0
 *   pnpm eval:due --set held-out ...      the held-out 60, written before the `due` line moved (F08)
 *
 * Exit 1 when either proof fails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { instantOf } from "@core/actions/values";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { openLoopMessages } from "@core/memory/open-loops";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import {
  dueExchanges as firstSet,
  exchangeClock,
} from "@evals/memory/due/exchanges";
import { heldOutExchanges } from "@evals/memory/due/held-out";
import { duePhrases } from "@evals/memory/due/phrases";
import {
  exchangeReport,
  exchangeVerdict,
  meantDay,
  phraseReport,
  phraseVerdict,
  readPhrases,
  scoreExchange,
} from "@evals/memory/due/run";
import type { DueExchange } from "@evals/memory/due/run";
import { startLiveBudget } from "./lib/live-budget";
import { callUsd } from "./lib/live-estimate";
import { promptChars } from "../tests/helpers/registered-text";
import { seedPrompts } from "../tests/helpers/prompts";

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
const heldOut = option("set") === "held-out";
const dueExchanges = heldOut ? heldOutExchanges : firstSet;
const json = option("json");
/** What the look back lets the model write (`agent/lib/memory/open-loops.ts`). */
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
const memoryModel = Object.values(stack.llm.routes).at(0)?.memory.model;

const messagesOf = (exchange: DueExchange) =>
  openLoopMessages(seedPrompts, { carried: [], lines: exchange.lines });

const estimateUsd = dueExchanges.reduce((sum, exchange) => {
  const characters = promptChars(messagesOf(exchange));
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
  ? startLiveBudget({ label: "eval:due", estimateUsd })
  : undefined;

/** The words a careful reader would copy for a meaning, in English, for the scripted replies. */
function wordsFor(means: DueExchange["means"]) {
  if ("none" in means) return "";
  if ("days" in means) {
    return ["today", "tomorrow", "day after tomorrow"][means.days] ?? "";
  }
  if ("weekday" in means) {
    const day = [
      "Sunday",
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
    ][means.weekday];
    return `${means.next === true ? "next " : ""}${day ?? ""}`;
  }
  if ("dayOfMonth" in means) return `by the ${String(means.dayOfMonth)}th`;
  const month = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ][means.month - 1];
  return `${String(means.day)} ${month ?? ""}`;
}

/** Scripted: a careful reader, copying the words for the day and for who is owed. No model. */
function fakeReply(exchange: DueExchange) {
  return JSON.stringify({
    open: [
      {
        title: `loose end ${exchange.id}`,
        next: "send it",
        waiting_on: "them",
        due: wordsFor(exchange.means),
        owed_to: exchange.owedTo ?? "",
      },
    ],
    done: [],
    cancelled: [],
    learned: null,
  });
}

const keptRun = z.looseObject({
  replies: z.array(z.looseObject({ id: z.string(), text: z.string() })),
});

async function repliesOf(): Promise<readonly { id: string; text: string }[]> {
  if (rescore !== undefined) {
    return keptRun.parse(JSON.parse(readFileSync(rescore, "utf8"))).replies;
  }
  if (!live || !liveBudget) {
    return dueExchanges.map((exchange) => ({
      id: exchange.id,
      text: fakeReply(exchange),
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
  /* oxlint-disable eslint/no-await-in-loop -- One exchange at a time, as the look back goes. */
  for (const exchange of dueExchanges) {
    const { text } = await llm
      .complete(
        {
          route: "memory",
          messages: messagesOf(exchange),
          maxOutputTokens: replyTokens,
        },
        {
          market,
          signal: AbortSignal.timeout(20_000),
          correlationHash: "eval-due",
        }
      )
      .catch(() => ({ text: "" }));
    replies.push({ id: exchange.id, text });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return replies;
}

const phrases = readPhrases(duePhrases);
const now = instantOf(
  exchangeClock.today,
  exchangeClock.minutes,
  exchangeClock.zone
);
const replies = await repliesOf();
const rows = dueExchanges.map((exchange) =>
  scoreExchange(
    exchange,
    replies.find(({ id }) => id === exchange.id)?.text ?? "",
    { now, zone: exchangeClock.zone, today: exchangeClock.today }
  )
);
const mode = rescore === undefined ? (live ? "live" : "fake") : "rescored";
process.stdout.write(
  `eval:due ${mode}${heldOut ? ", held out" : ""}, market ${market}, stack ${marketConfig.stack}, memory ${memoryModel ?? "unknown"}, booked $${(live ? estimateUsd : 0).toFixed(4)}\n`
);
process.stdout.write(`${phraseReport(phrases).join("\n")}\n\n`);
process.stdout.write(`${exchangeReport(rows).join("\n")}\n`);
if (json) {
  writeFileSync(
    json,
    JSON.stringify(
      {
        rows,
        replies,
        meant: dueExchanges.map((exchange) => ({
          id: exchange.id,
          meant: meantDay(exchange.means, exchangeClock.today),
        })),
      },
      undefined,
      1
    )
  );
}
if (liveBudget) process.stdout.write(`${liveBudget.summary()}\n`);
process.exitCode =
  phraseVerdict(phrases).holds && exchangeVerdict(rows).holds ? 0 : 1;
