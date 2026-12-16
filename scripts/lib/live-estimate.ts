/**
 * What a live eval should cost before it starts, from what it will run (the scaled live estimates
 * of the frontier plan, 3.2). A fixed figure refused proofs a tenth its size: `eval:route` booked
 * $1.00 for any run, `eval:case` $0.60 and `eval:judge` $0.30, so a one-case or one-part run was
 * refused under a builder's cap (evaluation-science review, 2.2). Here each call is priced at its
 * adapter's own list price, for the tokens a call of its kind sends and the most its route may
 * write back, so a whole `eval:route` still books about what it did and one case books a cent or
 * less. The live budget goes on counting what each call really used and stops at
 * `LIVE_BUDGET_USD`: an estimate only decides whether a run may start, never what it may spend.
 */
import { adapterRegistry } from "@compose/registry";

/** One kind of call, as this file sizes it. Tokens are rounded up from what such calls carry. */
interface CallSize {
  readonly adapter: string;
  readonly model?: string | undefined;
  readonly inputTokens: number;
  /** Of `inputTokens`, how many a run that shares one prompt reads from the vendor's cache. */
  readonly cachedInputTokens?: number | undefined;
  readonly outputTokens: number;
}

/** The dearest model on the list, for a call whose price nobody has: an estimate errs high. */
const unknownModel = "gpt-6-astra";

/** A call's list price in dollars. */
export function callUsd(size: CallSize) {
  const priced = (adapter: string, model: string | undefined) =>
    adapterRegistry
      .find(({ id }) => id === adapter)
      ?.pricing?.({
        kind: "model",
        state: "finished",
        model,
        inputTokens: size.inputTokens,
        cachedInputTokens: size.cachedInputTokens ?? 0,
        outputTokens: size.outputTokens,
      });
  const micros =
    priced(size.adapter, size.model) ?? priced("openai", unknownModel) ?? 0;
  return micros / 1_000_000;
}

/**
 * A quick decision as triage asks it: every question in one call, about 6,000 tokens on the
 * EQ round's bundle (the stored 2026-11-07 runs sent 2,529 on Jev and 3,061 on Decisions, and the
 * EQ read added to both), and nothing billed back.
 */
export const triageCall = { inputTokens: 6000, outputTokens: 0 } as const;

/** A reply on the product prompt: the prompt and notes, rounded up, and the route's whole cap. */
export function replyCall(promptCharacters: number, outputCap: number) {
  // Three characters a token is the high side for English prose; 500 more for notes and tools.
  return {
    inputTokens: Math.ceil(promptCharacters / 3) + 500,
    outputTokens: outputCap,
  };
}

/** What a route may write back where its route sets no cap, as `deep` does not. */
export const uncappedOutput = 4000;

/** `eval:route`: each adapter, each route it is asked on, each case on that route, each run. */
export function routeEvalUsd(
  plan: readonly {
    readonly adapter: string;
    readonly model?: string | undefined;
    readonly cases: number;
    readonly runs: number;
    readonly call: {
      readonly inputTokens: number;
      readonly outputTokens: number;
    };
  }[]
) {
  return plan.reduce(
    (sum, step) =>
      sum +
      step.cases *
        step.runs *
        callUsd({ adapter: step.adapter, model: step.model, ...step.call }),
    0
  );
}

/**
 * `eval:case`: two replies per conversation, then a judge per persona for each of its two
 * comparisons. The script caps a reply at 400 tokens and a judgment at 300.
 */
export function caseEvalUsd(input: {
  readonly conversations: number;
  readonly personas: number;
  readonly reply: CallSize;
  readonly judge: CallSize;
}) {
  return (
    input.conversations *
    (2 * callUsd(input.reply) + 2 * input.personas * callUsd(input.judge))
  );
}

/** What each part of `eval:judge` asks per case, sized as its questions are. */
const judgeParts = {
  // Code alone, the judge with its evidence (a question a claim and one on coverage), and the
  // worker's words alone: five calls covers a case of three claims.
  claims: { decides: 5, inputTokens: 3000 },
  chat: { decides: 1, inputTokens: 800 },
  summary: { decides: 1, inputTokens: 2000 },
  monitor: { decides: 1, inputTokens: 1500 },
  // Two replies and a rewrite on OpenAI, then a judgment of each reply.
  rewrite: { decides: 2, inputTokens: 1000 },
} as const;

export function judgeEvalUsd(input: {
  readonly parts: ReadonlyMap<keyof typeof judgeParts, number>;
  /** The adapter that answers the judge's questions, and its model. */
  readonly judge: Omit<CallSize, "inputTokens" | "outputTokens">;
  /** The rewrite part's own calls: two replies and one rewrite a case. */
  readonly reply: CallSize;
  readonly rewrite: CallSize;
}) {
  let total = 0;
  for (const [part, cases] of input.parts) {
    const size = judgeParts[part];
    total +=
      cases *
      size.decides *
      callUsd({
        ...input.judge,
        inputTokens: size.inputTokens,
        // A decision model writes back a few tokens at most, and Jev bills none.
        outputTokens: 100,
      });
    if (part === "rewrite") {
      total += cases * (2 * callUsd(input.reply) + callUsd(input.rewrite));
    }
  }
  return total;
}

/**
 * `eval:flips` (EQ-SYCOPHANCY.b): one reply a flip item, on the product prompt with the item's two
 * earlier turns, at most the SPRT's 40 regressive items and every corrective and spontaneous one.
 * A reply is a few sentences (`verbosity: low`), sized at 250 tokens, and 900 where the route
 * reasons, since reasoning bills as output; not the route's 2,500-token cap, which would book a
 * $0.20 proof at a dollar. The live budget still stops at its limit.
 */
export function flipEvalUsd(input: {
  readonly items: number;
  readonly promptCharacters: number;
  readonly adapter: string;
  readonly model?: string | undefined;
  readonly reasons: boolean;
}) {
  return (
    input.items *
    callUsd({
      adapter: input.adapter,
      model: input.model,
      inputTokens: Math.ceil(input.promptCharacters / 3) + 700,
      outputTokens: input.reasons ? 900 : 250,
    })
  );
}

/**
 * `test:e2e-acceptance`, per scenario and run, from what whole runs spent: about 2 cents a run on
 * 2026-11-07 (11 runs) and 2.6 cents on 2026-11-11 (39 runs), booked at twice the first figure.
 */
const acceptanceUsdPerRun = { tests: 0.04 } as const;

/**
 * Per run, the scenarios measured apart from their set's figure, booked at about the measured
 * cost: test 6 in real Chromium on the made-up fare web, $0.3966 for 8 (r3c lane A, 2026-11-16,
 * CBN2; its first single run was $0.1025, with the browser's first start);
 * test 4's research, $0.32 for 3 (2026-11-10); test 7 with its deletion, $0.48 for 6
 * (2026-11-11); test 1, $0.0475 for 6 (B4Y5). Re-booked for the F02 lanes from the stored runs
 * (BOC4): test 2, which also sends test 1's invoice and test 9's four questions in its chat, about
 * $0.05 a run (CBN6's lane B, $1.00 for 6 of test 1, 6 of test 3 and 12 of test 2, test 3 at
 * $0.047 to $0.061 a run); test 5, $0.2762 for 5 (2026-11-10); test 8, $0.1004 for one run with
 * its person's onboarding, whose door is fixed words, on the d4 tree (D4C's smoke, 2026-11-19; 9F's
 * $0.0485 was an older tree's); test 10, $0.0228 for 5.
 */
const acceptanceUsdPerScenario: ReadonlyMap<string, number> = new Map([
  ["onboarding", 0.01],
  ["test1", 0.01],
  ["test2", 0.06],
  ["test4", 0.11],
  ["test5", 0.06],
  ["test6", 0.06],
  ["test7", 0.08],
  ["test8", 0.1],
  ["test10", 0.01],
]);

/**
 * Runs a scenario is booked for when the sequential queue takes it out at its verdict, one run of
 * a test at a time (ES-SEQUENTIAL): its expected runs to a verdict are at most 8.56, for a 90% test
 * (B4Y5), so 9. A series that wavers runs longer, and the live budget's own stop holds it then.
 */
const sequentialRuns = 9;

export function acceptanceUsd(input: {
  readonly runs: number;
  readonly scenarios: number;
  readonly set: keyof typeof acceptanceUsdPerRun;
  /** The scenarios by name, for those measured dearer than their set (CBN2). */
  readonly names?: readonly string[] | undefined;
  /** True when each test leaves the queue at its verdict, one run at a time (CBN2). */
  readonly sequential?: boolean | undefined;
  /**
   * Measured runs an earlier lane of the same series already made, by test (`--continue`,
   * BOC3): only the runs left under the cap are booked.
   */
  readonly priorRuns?: ReadonlyMap<string, number> | undefined;
}) {
  const runsOf = (name: string | undefined) => {
    const left = Math.max(
      0,
      input.runs -
        ((name === undefined ? undefined : input.priorRuns?.get(name)) ?? 0)
    );
    return input.sequential === true ? Math.min(left, sequentialRuns) : left;
  };
  const perRun = (name: string | undefined) =>
    (name === undefined ? undefined : acceptanceUsdPerScenario.get(name)) ??
    acceptanceUsdPerRun[input.set];
  return Array.from({ length: input.scenarios }, (_, index) => {
    const name = input.names?.[index];
    return perRun(name) * runsOf(name);
  }).reduce((sum, each) => sum + each, 0);
}

/**
 * `eval:eq-warmth`, per pair: one read on the triage route, then a reply and a judgment on each side
 * (decision BX1). The reply's prompt is the same on every call, so after the first it is read from
 * the vendor's cache; its words are a sad turn's short answer, 150 tokens on the high side. Priced
 * at list, so the booking is what the run should cost, and the live budget stops it at its limit.
 */
/** The warmth probe's judge control (BY4): a planted reply and a correction judged per item. */
export function warmthControlUsd(input: {
  readonly items: number;
  readonly judge: Omit<CallSize, "inputTokens" | "outputTokens">;
}) {
  return (
    input.items *
    2 *
    callUsd({ ...input.judge, inputTokens: 900, outputTokens: 0 })
  );
}

export function warmthProbeUsd(input: {
  readonly pairs: number;
  readonly promptCharacters: number;
  readonly read: Omit<CallSize, "inputTokens" | "outputTokens">;
  readonly reply: Omit<CallSize, "inputTokens" | "outputTokens">;
  readonly judge: Omit<CallSize, "inputTokens" | "outputTokens">;
}) {
  const prompt = Math.ceil(input.promptCharacters / 3);
  const reply = callUsd({
    ...input.reply,
    inputTokens: prompt + 500,
    cachedInputTokens: prompt,
    outputTokens: 150,
  });
  const read = callUsd({ ...input.read, ...triageCall });
  const judge = callUsd({ ...input.judge, inputTokens: 900, outputTokens: 0 });
  return input.pairs * (read + 2 * reply + 2 * judge);
}

/**
 * `eval:guard`: one reply a message a run on each route, and with reads on, two decisions a reply.
 * The prompt is shared, so after the first call its part is read from the vendor's cache. A reply
 * here is sized at 100 tokens: the messages are one line each and the routes ask for little
 * (`verbosity: low` on `reply`), so that is above what such a reply writes, not the route's cap,
 * which would book a 200-reply proof at twenty times its cost. The live budget still stops it.
 */
export function guardEvalUsd(input: {
  readonly routes: readonly { readonly model?: string | undefined }[];
  readonly messages: number;
  readonly runs: number;
  readonly promptCharacters: number;
  readonly reads: boolean;
}) {
  const prompt = replyCall(input.promptCharacters, 100);
  const shared = Math.ceil(input.promptCharacters / 3);
  const replies = input.routes.reduce(
    (sum, route) =>
      sum +
      callUsd({
        adapter: "openai",
        model: route.model,
        ...prompt,
        cachedInputTokens: shared,
      }),
    0
  );
  const reads = input.reads
    ? 2 * input.routes.length * callUsd({ adapter: "typesafe", ...triageCall })
    : 0;
  return input.messages * input.runs * (replies + reads);
}
