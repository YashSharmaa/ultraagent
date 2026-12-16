/**
 * What `pnpm eval:best-model` judges (decision BM7), apart from the run that makes it, so every
 * verdict it prints is tested at $0. Three parts, each by its own gate's rules:
 *
 * - the live smoke through the adapter: every model it names says ready, asking for zero retention;
 * - test 1's sequential replay on the candidate (ES-SEQUENTIAL, LS1): "reliable" by Wald's test is a
 *   pass and "unreliable" a fail, with the replay's own 20 s bar on the median answer, and a run any
 *   other model answered measures nothing about the candidate;
 * - the model gate, read from the session's own run where it is (`eval:eq-gate`, its rules in
 *   `model-gate.ts`).
 *
 * The whole passes only when all three do, fails when any one fails, and otherwise has not enough
 * data. Numbers and verdicts only; nothing here reads a word of a run.
 */
import { z } from "zod";
import { sampleQuantile } from "../../evals/stats/quantile.ts";
import { spread } from "./acceptance-keys.ts";
import { testRow, unmeasuredCauses } from "./acceptance-report.ts";
import { gateFastEnough, gatePasses, notMeasured } from "./model-gate.ts";

/** What is measured: the founders' stack, its reply model first and its fallback on OpenRouter. */
export const bestModel = {
  stack: "openrouter-best",
  route: "reply",
  model: "anthropic/claude-opus-5.5",
  fallback: "anthropic/claude-sonnet-5.5",
  /** The replay's own market, at `internal`. */
  market: "us",
  test: "test1",
} as const;

/** The keys a run needs, by name. The replay also runs on OpenAI and Jev, as the founders' bot does. */
export const neededKeys = [
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "TYPESAFE_API_KEY",
] as const;

/** Each key a run needs that is not set, by its name only. */
export function missingKeys(
  read: (name: string) => string | undefined,
  names: readonly string[] = neededKeys
) {
  return names.filter((name) => (read(name) ?? "").trim() === "");
}

/** The hard cap, split: the smoke's few calls first, and the replay the rest. */
export function budgetShares(capUsd: number) {
  if (!Number.isFinite(capUsd) || capUsd <= 0) {
    throw new Error("--cap-usd takes a number of dollars above 0.");
  }
  const smokeUsd = Math.min(0.2, capUsd / 10);
  return { smokeUsd, replayUsd: capUsd - smokeUsd };
}

export type Verdict = "passes" | "fails" | "not enough data";

/** A part's verdict and the line that says why. */
export interface PartVerdict {
  readonly verdict: Verdict;
  readonly line: string;
}

/** What one child's live budget said it spent, from the line it prints at its end. */
export function spentIn(output: string, label: string) {
  const escaped = label.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const found = new RegExp(
    `live budget: ${escaped} spent about \\$(\\d+(?:\\.\\d+)?)`,
    "u"
  ).exec(output);
  return found ? Number(found[1]) : undefined;
}

/** The smoke's rows as it prints them: model, provider, time, tokens and cost. */
function smokeRows(output: string) {
  return output
    .split("\n")
    .map((line) => line.trim().split(" | "))
    .filter((cells) => cells.length === 6 && cells[0]?.includes("/") === true);
}

/** The smoke passes when its test passed and every model it named printed a row. */
export function smokeVerdict(input: {
  readonly exitCode: number | null;
  readonly output: string;
  readonly models: readonly string[];
}): PartVerdict & { readonly spentUsd: number | undefined } {
  const rows = smokeRows(input.output);
  const said = new Set(rows.map(([model]) => model));
  const spentUsd = spentIn(input.output, "openrouter smoke");
  const cost = spentUsd === undefined ? "" : `, $${spentUsd.toFixed(4)}`;
  const missing = input.models.filter((model) => !said.has(model));
  if (input.exitCode === 0 && missing.length === 0) {
    return {
      verdict: "passes",
      spentUsd,
      line: `${String(rows.length)} of ${String(input.models.length)} models said ready through the adapter, each asking for zero retention${cost}`,
    };
  }
  return {
    verdict: "fails",
    spentUsd,
    line: `${missing.length > 0 ? `no answer from ${missing.join(", ")}` : "the smoke test failed"}${cost}`,
  };
}

/** A time JSON wrote as null, because a run that never answered has none. */
const millis = z
  .number()
  .nullable()
  .transform((value) => value ?? Number.NaN);

/** What this reads of the replay's `--json` file: the samples, the spend and what fell back. */
export const replayFileSchema = z.looseObject({
  spentUsd: z.number(),
  samples: z.array(
    z.looseObject({
      test: z.string(),
      run: z.number(),
      firstBubbleMs: millis,
      answerMs: millis,
      scored: z.looseObject({
        found: z.number(),
        of: z.number(),
        passed: z.boolean(),
        points: z.array(z.object({ name: z.string(), met: z.boolean() })),
      }),
      unmeasured: z.enum(unmeasuredCauses).optional(),
      timedOutWaits: z.number().optional(),
      operatorLines: z.number().optional(),
    })
  ),
  fellBack: z
    .array(
      z.looseObject({
        route: z.string(),
        model: z.string(),
        calls: z.number(),
        of: z.number(),
      })
    )
    .default([]),
});
export type ReplayFile = z.infer<typeof replayFileSchema>;

const seconds = (ms: number | undefined) =>
  ms === undefined ? "-" : `${(ms / 1000).toFixed(1)} s`;

/** A percentile by production's floors (20 samples for a p90), or "too few" under them (ES8). */
const percentile = (values: readonly number[], share: number) => {
  const value = sampleQuantile(values, share);
  return value === undefined ? "too few" : seconds(value);
};

/** The replay's own 20 s bar on a timed test's median answer (tests 1 to 3). */
const answerBarS = 20;

/** Test 1 on the candidate, by the replay's own rules, with its cost and latency. */
export function replayVerdict(file: ReplayFile): PartVerdict & {
  readonly turns: number;
  readonly perTurnUsd: number | undefined;
  readonly latency: string;
} {
  const samples = file.samples.filter(
    (sample) => sample.test === bestModel.test
  );
  const row = testRow({ test: bestModel.test, samples, timed: true });
  const measured = samples.filter((sample) => sample.unmeasured === undefined);
  const answer = spread(measured.map((sample) => sample.answerMs / 1000));
  const firsts = measured
    .map((sample) => sample.firstBubbleMs)
    .filter((value) => Number.isFinite(value));
  const answers = measured
    .map((sample) => sample.answerMs)
    .filter((value) => Number.isFinite(value));
  const fellBackCalls = file.fellBack
    .filter((check) => check.route === bestModel.route)
    .reduce((sum, check) => sum + check.calls, 0);
  const reading = `${row.sequential.verdict} at ${String(row.sequential.read)} (${String(row.sequential.passed)} of ${String(row.sequential.read)} read), median answer ${Number.isFinite(answer.median) ? answer.median.toFixed(1) : "-"} s against the ${String(answerBarS)} s bar`;
  const timeOk = Number.isFinite(answer.median) && answer.median <= answerBarS;
  const verdict: Verdict =
    fellBackCalls > 0
      ? "not enough data"
      : row.sequential.verdict === "unreliable"
        ? "fails"
        : row.sequential.verdict === "reliable"
          ? timeOk
            ? "passes"
            : "fails"
          : "not enough data";
  const turns = samples.length;
  return {
    verdict,
    line:
      fellBackCalls > 0
        ? `${reading}; but another model answered ${String(fellBackCalls)} reply calls, so this run does not measure ${bestModel.model}`
        : reading,
    turns,
    // A run of test 1 is one message and its answer: one turn.
    perTurnUsd: turns > 0 ? file.spentUsd / turns : undefined,
    latency: `first bubble p50 ${percentile(firsts, 0.5)}, p90 ${percentile(firsts, 0.9)}; final answer p50 ${percentile(answers, 0.5)}, p90 ${percentile(answers, 0.9)} (n=${String(answers.length)})`,
  };
}

/** What this reads of the gate's `--out` file. */
export const gateFileSchema = z.looseObject({
  stackId: z.string(),
  results: z.array(
    z.looseObject({
      model: z.string(),
      critical: z.array(z.unknown()),
      sets: z.array(
        z.looseObject({
          script: z.string(),
          passed: z.boolean(),
          outcome: z.enum(["passed", "failed", "not_measured"]).optional(),
        })
      ),
      session: z.looseObject({ passed: z.boolean() }),
      fellBack: z.array(z.looseObject({ calls: z.number() })).default([]),
      firstWordsMs: z.looseObject({
        p90: z
          .number()
          .nullish()
          .transform((value) => value ?? undefined),
        p95: z
          .number()
          .nullish()
          .transform((value) => value ?? undefined),
      }),
      total: z.number().nullish(),
      /** The battery alone (`--battery-only`, SXS4-2): a measurement, never a gate result. */
      measured: z.enum(["gate", "battery"]).optional(),
    })
  ),
  verdict: z.string(),
});
export type GateFile = z.infer<typeof gateFileSchema>;

/** The candidate's gate result by the gate's own rules, or why there is none. */
export function gateVerdict(
  file: GateFile | undefined,
  where: string
): PartVerdict {
  if (file === undefined) {
    return {
      verdict: "not enough data",
      line: `not run here: no result at ${where} (pnpm eval:eq-gate --stack openrouter-eval --model reply=${bestModel.model} --out ${where})`,
    };
  }
  const result = file.results.find((each) => each.model === bestModel.model);
  if (result === undefined) {
    return {
      verdict: "not enough data",
      line: `${where} holds no result for ${bestModel.model}`,
    };
  }
  const speed = `first words p90 ${seconds(result.firstWordsMs.p90)}, p95 ${seconds(result.firstWordsMs.p95)}`;
  // The battery alone ran no set and no session, so it neither passes nor fails the gate (SXS4-2).
  if (result.measured === "battery") {
    return {
      verdict: "not enough data",
      line: `${where} holds the battery alone for ${bestModel.model}, not the gate; ${speed}`,
    };
  }
  const unmeasured = notMeasured(result);
  if (!gatePasses(result)) {
    const failed = [
      ...(result.critical.length > 0
        ? [`${String(result.critical.length)} critical`]
        : []),
      ...result.sets.flatMap((set) =>
        set.passed || set.outcome === "not_measured" ? [] : [set.script]
      ),
      ...(result.session.passed ? [] : ["the ten-turn session"]),
      ...(result.fellBack.some(({ calls }) => calls > 0)
        ? ["answered by another model"]
        : []),
    ];
    // A set that stopped on its budget measured nothing: it is never a fail (KC6).
    if (failed.length === 0 && unmeasured.length > 0) {
      return {
        verdict: "not enough data",
        line: `not measured: ${unmeasured.join(", ")} stopped on its budget; ${speed}`,
      };
    }
    return {
      verdict: "fails",
      line: `failed: ${failed.join(", ")}${unmeasured.length > 0 ? `; not measured: ${unmeasured.join(", ")}` : ""}; ${speed}`,
    };
  }
  return gateFastEnough(result)
    ? { verdict: "passes", line: `passed; ${speed}` }
    : {
        verdict: "fails",
        line: `passed on quality and missed on speed, which is the founders' choice; ${speed}`,
      };
}

/** All three must pass; any one failing fails it; anything else is not enough data. */
export function overallVerdict(parts: readonly PartVerdict[]): Verdict {
  if (parts.some((part) => part.verdict === "fails")) return "fails";
  return parts.every((part) => part.verdict === "passes")
    ? "passes"
    : "not enough data";
}

/** The one block the command prints: each part, the cost a turn, the latency, and the verdict. */
export function verdictBlock(input: {
  readonly smoke: PartVerdict;
  /** The replay's reading, or why there is none. */
  readonly replay: PartVerdict & {
    readonly turns?: number | undefined;
    readonly perTurnUsd?: number | undefined;
    readonly latency?: string | undefined;
  };
  readonly gate: PartVerdict;
  readonly spentUsd: number;
  readonly capUsd: number;
}) {
  const { smoke, replay, gate } = input;
  const perTurn = replay.perTurnUsd;
  return [
    `eval:best-model: ${bestModel.model} through OpenRouter on ${bestModel.route} (${bestModel.stack}), ${bestModel.fallback} behind it, market ${bestModel.market} at internal`,
    `  smoke:        ${smoke.verdict}: ${smoke.line}`,
    `  test 1:       ${replay.verdict}: ${replay.line}`,
    `  model gate:   ${gate.verdict}: ${gate.line}`,
    `  cost:         ${perTurn === undefined ? "-" : `$${perTurn.toFixed(4)} a turn over ${String(replay.turns ?? 0)} turns`}; $${input.spentUsd.toFixed(4)} spent of the $${input.capUsd.toFixed(2)} cap`,
    `  latency:      ${replay.latency ?? "-"}`,
    `VERDICT: ${overallVerdict([smoke, replay, gate])}`,
  ].join("\n");
}
