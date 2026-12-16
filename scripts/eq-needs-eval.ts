/**
 * `pnpm eval:eq-needs`: the EQ read on labelled made-up messages (the EQ round, section 8.2 A),
 * through the real port, in both option orders, every answer kept in a file:
 *
 *   pnpm eval:eq-needs --fake                      the fake TypeSafe, answering by the labels: the
 *                                                  plumbing and the scorer, at no cost
 *   pnpm eval:eq-needs --arm jev --out needs.jsonl Jev, live, under LIVE_BUDGET_USD
 *   pnpm eval:eq-needs --arm jev --speed 20        also the later half's time with the read and
 *                                                  without it, on 20 messages each
 *   pnpm eval:eq-needs --arm decisions --speed 20  the same on OpenAI Decisions, the failover, so
 *                                                  its later half's p90 can be read (F13);
 *                                                  --speed-only skips the labelled read
 *   pnpm eval:eq-needs --score needs.jsonl         score a kept run again, with no calls
 *
 * It asks the read's own questions, with the grave, bad-news, funny and asking Nouls the modes read
 * beside them, as the later triage half does where `features.eqModes` is on. About two cents.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { DecideQuestion, LlmMessage, LlmPort } from "@core/ports/llm";
import {
  eqQuestions,
  laterMessageBundle,
  laterTriageQuestions,
  quick,
} from "@core/turn/questions";
import type { ReplyNeedOrder } from "@core/turn/questions";
import { needsCases, needsHeldOut } from "@evals/eq/needs/cases";
import type { NeedsCase, NeedsNoul } from "@evals/eq/needs/cases";
import { needsReport, orderAgreement, scoreOrder } from "@evals/eq/needs/score";
import type { NeedsRow } from "@evals/eq/needs/score";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startFakeTypesafe } from "../tests/helpers/fake-typesafe.ts";
import type { FakeSystemOneCall } from "../tests/helpers/fake-typesafe.ts";
import { startLiveBudget } from "./lib/live-budget";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";

/** The questions as deployed: an eval measures the seeds, never a live row (registry design, D4). */
const seedPrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const rowSchema: z.ZodType<NeedsRow> = z.looseObject({
  id: z.string(),
  order: z.enum(["asked", "reversed"]),
  ms: z.number().optional(),
  failed: z.string().optional(),
  result: z
    .looseObject({
      answers: z.array(
        z.looseObject({
          id: z.string(),
          value: z.union([z.string(), z.boolean()]),
          probability: z.number().optional(),
          options: z.record(z.string(), z.number()).optional(),
          refused: z.literal(true).optional(),
        })
      ),
      usage: z.looseObject({
        inputTokens: z.number(),
        cachedInputTokens: z.number(),
        outputTokens: z.number(),
      }),
      model: z.string().optional(),
      asked: z.literal("one_judgment").optional(),
    })
    .optional(),
});

function rowsOf(file: string) {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => rowSchema.parse(JSON.parse(line)));
}

/** The tuned set, or the held-out one with `--set held-out`. */
const cases = option("set") === "held-out" ? needsHeldOut : needsCases;

function report(rows: readonly NeedsRow[]) {
  const orders: readonly ReplyNeedOrder[] = ["asked", "reversed"];
  const agreement = orderAgreement(rows);
  return [
    `## The EQ read on ${String(cases.length)} labelled messages${cases === needsHeldOut ? ", held out" : ""}`,
    "",
    `The two orders gave the same option on ${String(agreement.same)} of ${String(agreement.both)}.`,
    "",
    ...orders
      .filter((order) => rows.some((row) => row.order === order))
      .map((order) => needsReport(scoreOrder(order, rows, cases))),
  ].join("\n\n");
}

/** The conversation as triage sends it: what came before, then their message. */
function inputOf(item: Pick<NeedsCase, "before" | "message">): LlmMessage[] {
  return [
    ...(item.before ?? []).map(([from, text]): LlmMessage => ({
      role: from === "user" ? "user" : "assistant",
      content: [{ type: "text", text }],
    })),
    { role: "user", content: [{ type: "text", text: item.message }] },
  ];
}

/** The fake's answer for a labelled case: the label, sure of itself, and unsure where it is. */
const noulOfId: ReadonlyMap<string, NeedsNoul> = new Map([
  [quick.answersFeeling, "feeling"],
  [quick.ownGoodNews, "ownGoodNews"],
  [quick.riskyWin, "riskyWin"],
  [quick.leansOnAssistant, "leans"],
  [quick.asksAboutAssistant, "aboutUs"],
  [quick.flirts, "flirts"],
  [quick.soundsFinal, "final"],
  [quick.objectsToFollowUp, "objects"],
  [quick.grave, "grave"],
  [quick.badNews, "badNews"],
  [quick.funny, "funny"],
  [quick.asks, "asks"],
]);

/** A share's value among times kept, in order: p50 at .5, p95 at .95. */
function timeAt(values: readonly number[], share: number) {
  const ordered = values.toSorted((left, right) => left - right);
  return ordered[
    Math.min(ordered.length - 1, Math.ceil(share * ordered.length) - 1)
  ];
}

function labelledAnswer(id: string, call: FakeSystemOneCall) {
  const state = z
    .looseObject({ latest_message: z.string().optional() })
    .safeParse(call.body.state);
  const item = cases.find(
    (each) => each.message === state.data?.latest_message
  );
  if (!item) return undefined;
  if (id === quick.replyNeeds) return item.need[0];
  const noul = noulOfId.get(id);
  if (noul === undefined) return undefined;
  if (item.either?.includes(noul)) return 0.5;
  return item.yes.includes(noul) ? 0.92 : 0.04;
}

const scoring = process.argv.indexOf("--score");
if (scoring !== -1) {
  const file = process.argv[scoring + 1];
  if (!file) throw new Error("--score needs a file.");
  process.stdout.write(`${report(rowsOf(file))}\n`);
} else {
  const fake = process.argv.includes("--fake");
  const arm = option("arm") ?? (fake ? "jev" : undefined);
  // Jev answers the read where it is on; Decisions is the failover a market falls to (F13).
  const adapters = { jev: "typesafe", decisions: "openai" } as const;
  if (arm !== "jev" && arm !== "decisions") {
    throw new Error("--arm jev or decisions, or --fake.");
  }
  if (fake && arm !== "jev") {
    throw new Error("--fake answers as Jev only.");
  }
  const adapter = adapters[arm];
  const out =
    option("out") ?? (fake ? "eq-needs-fake.jsonl" : "eq-needs.jsonl");
  const orders: readonly ReplyNeedOrder[] =
    option("orders") === "asked" ? ["asked"] : ["asked", "reversed"];
  const speed = Number(option("speed") ?? "0");
  const speedOnly = speed > 0 && process.argv.includes("--speed-only");
  const jev = fake ? await startFakeTypesafe() : undefined;
  jev?.rule((id, _question, call) => labelledAnswer(id, call));
  const budget = startLiveBudget({
    label: `eval:eq-needs ${arm}`,
    // Decisions reads every question as tokens on a larger model: about four times Jev's.
    estimateUsd: fake ? 0 : arm === "jev" ? 0.05 : 0.2,
  });
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    "markets.dev.overrides.llm.decide",
    {
      message: [adapter],
      picture: [adapter],
      safety: [adapter],
      second_reading: [adapter],
    }
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const composition = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: (name) =>
      fake && name === "TYPESAFE_API_KEY"
        ? "fake-typesafe-key"
        : readEnvironmentVariable(name),
    production: false,
    fetch: jev ? jev.fetch : budget.guard(fetch),
  });
  const market = "dev";
  const llm: LlmPort = composition.stackFor(market, {
    asDeployment: true,
  }).llm;
  const ctl = () => ({ market, signal: AbortSignal.timeout(15_000) });
  const ask = async (
    item: Pick<NeedsCase, "before" | "message">,
    questions: readonly DecideQuestion[],
    oneJudgment: readonly DecideQuestion[]
  ) => {
    const started = performance.now();
    const result = await llm.decide(
      {
        route: "triage",
        family: "message",
        input: inputOf(item),
        questions,
        oneJudgment,
        promptCacheKey: "eq-needs-eval-v1",
      },
      ctl()
    );
    return { result, ms: Math.round(performance.now() - started) };
  };
  writeFileSync(out, "");
  const rows: NeedsRow[] = [];
  for (const order of speedOnly ? [] : orders) {
    for (const item of cases) {
      if (budget.reached()) break;
      const asking = {
        order,
        followUpLast: item.set === "objection",
      };
      const { combined, oneJudgment } = eqQuestions(seedPrompts, asking);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so a time means something.
      const row: NeedsRow = await ask(item, combined, oneJudgment).then(
        ({ result, ms }) => ({ id: item.id, order, ms, result }),
        (cause: unknown) => ({
          id: item.id,
          order,
          failed: cause instanceof Error ? cause.name : "failed",
        })
      );
      rows.push(row);
      appendFileSync(out, `${JSON.stringify(row)}\n`);
    }
  }
  if (!speedOnly) process.stdout.write(`${report(rows)}\n`);
  if (speed > 0) {
    // The later half as a turn sends it, with the read and without, alternating, so the hour is
    // the same for both (founder review: its p95 may not grow by more than 10%).
    const without: number[] = [];
    const withRead: number[] = [];
    const trials = { crisis: false, age: false, stop: false };
    for (const item of [...needsCases, ...needsHeldOut].slice(0, speed)) {
      if (budget.reached()) break;
      for (const eq of [false, true]) {
        const on = { ...trials, eq };
        // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so a time means something.
        const timed = await ask(
          item,
          laterTriageQuestions(seedPrompts, on),
          laterMessageBundle(seedPrompts, on)
        ).catch(() => undefined);
        if (timed) (eq ? withRead : without).push(timed.ms);
      }
    }
    process.stdout.write(
      `\nThe later half on ${arm}, n = ${String(without.length)} each: without the read p50 ${String(timeAt(without, 0.5))} ms, p90 ${String(timeAt(without, 0.9))} ms, p95 ${String(timeAt(without, 0.95))} ms; with it p50 ${String(timeAt(withRead, 0.5))} ms, p90 ${String(timeAt(withRead, 0.9))} ms, p95 ${String(timeAt(withRead, 0.95))} ms.\n`
    );
  }
  process.stdout.write(`${budget.summary()}\n`);
  await jev?.close();
}
