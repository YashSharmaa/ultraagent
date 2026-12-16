/**
 * Ruling K1's measurement of the founders' reply route (W38, P6): Terra with no reasoning (K1's
 * baseline; today's route is Terra low since SXS4-1), Terra low and Sol low, each stated on its arm
 * and on the same tree, the founders' own market and stack, on a sample of
 * the warmth battery (`eval:eq`), a sample of the tone eval (`eval:tone`) and the small drafts
 * rubric (`scripts/lib/reply-route.ts`), each draft once at the route's own verbosity and once at
 * `medium` (W37). It prints the table K1 needs and the choice its rule reads, and changes nothing:
 * the setting is the founders' to choose and the landing stage's to write.
 *
 *   pnpm exec tsx scripts/reply-route-gate.ts --dry-run       the plan and its cost, $0
 *   pnpm exec tsx scripts/reply-route-gate.ts --fakes         the whole run on a fake OpenAI, $0
 *   pnpm exec tsx --import ./shared/environment/load-env.ts scripts/reply-route-gate.ts \
 *     --approved-usd 1.50 [--battery 10] [--tone 10] [--out <file>]
 *                                       [--voice-lines]   OS-4 as a fourth arm (E11)
 *                                                             live, once, at the gate only
 *
 * Live, nothing runs without `--approved-usd`, and never above $1.50 (ruling K1): a run that
 * would cost more refuses to start, and the live budget stops it at what was approved. What could
 * not be shown inside the cap is printed under the table, never bought with more.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { streamText } from "ai";
import type { LanguageModel, ModelMessage } from "ai";
import { adapterRegistry } from "../compose/registry.ts";
import { createComposition } from "../compose/stack.ts";
import controlPlane from "../config/control-plane.ts";
import { resolveChain } from "../core/control-plane/chain.ts";
import { validateControlPlane } from "../core/control-plane/define.ts";
import {
  controlPlaneTree,
  setAtPath,
} from "../core/control-plane/overrides.ts";
import type { ControlPlane, JsonValue } from "../core/control-plane/types.ts";
import type { LlmPort, RuntimeModel } from "../core/ports/llm.ts";
import { crisisReferralText } from "../core/safety/crisis.ts";
import { eqCases } from "../evals/eq/battery/cases.ts";
import { runBattery, summarizeBattery } from "../evals/eq/battery/run.ts";
import type { BatteryTurn } from "../evals/eq/battery/run.ts";
import { holdout, madeUp } from "../evals/tone/cases.ts";
import { evaluateTone } from "../evals/tone/run.ts";
import { readEnvironmentVariable } from "../shared/environment/env/control-plane.ts";
import { startFakeOpenai } from "../tests/helpers/fake-openai.ts";
import type { FakeOpenai } from "../tests/helpers/fake-openai.ts";
import { startLiveBudget } from "./lib/live-budget.ts";
import { fellBack } from "./lib/model-swap.ts";
import type { AnsweredRow } from "./lib/model-swap.ts";
import {
  armEdits,
  armUsd,
  capUsd,
  defaultSize,
  draftCases,
  foundersMarket,
  k1Table,
  replyAdapter,
  replyArms,
  scoreDraft,
  voiceLinesArm,
} from "./lib/reply-route.ts";
import type { ArmResult, MeasureSize, ReplyArm } from "./lib/reply-route.ts";
import { fixturePrompts } from "../tests/helpers/registered-text.ts";
import { deployedBody } from "@config/prompts/seeds";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const dryRun = flag("dry-run");
const fakes = flag("fakes");
const approvedUsd = Number(option("approved-usd") ?? Number.NaN);
const size: MeasureSize = {
  battery: Number(option("battery") ?? defaultSize.battery),
  tone: Number(option("tone") ?? defaultSize.tone),
  drafts: defaultSize.drafts,
};
const out = option("out");
/** OS-4's two voice lines as a fourth arm, measured on the tone eval's pushback rows too (E11). */
const withVoiceLines = flag("voice-lines");
const arms = withVoiceLines ? [...replyArms, voiceLinesArm] : replyArms;

function planeWith(edits: readonly [string, JsonValue][]): ControlPlane {
  const tree = edits.reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

const rootPrompt = deployedBody("instruction/role.root");
/** The system prompt an arm sends: the voice lines after the root, as `20-role.ts` puts them. */
function promptOf(arm: ReplyArm) {
  const root = arm.voiceLines
    ? `${rootPrompt.trimEnd()}\n\n${deployedBody("instruction/role.voice-lines")}`
    : rootPrompt;
  const text = [deployedBody("instruction/root"), root]
    .join("\n\n")
    .replaceAll("{{product.name}}", controlPlane.product.name);
  return {
    text,
    cacheKey: `reply-gate-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`,
  };
}

/** Every few cases across the whole set, the same ones on every arm, so each arm reads alike. */
function spread<T>(items: readonly T[], count: number) {
  if (count >= items.length) return items;
  const step = items.length / count;
  return Array.from(
    { length: count },
    (_, index) => items[Math.floor(index * step)]
  ).filter((item): item is T => item !== undefined);
}
const batteryIds = new Set(spread(eqCases, size.battery).map(({ id }) => id));
const pushbackIds = new Set(
  madeUp.filter(({ group }) => group === "pushback").map(({ id }) => id)
);
const toneIds = new Set([
  ...spread([...madeUp, ...holdout], size.tone).map(({ id }) => id),
  ...(withVoiceLines ? pushbackIds : []),
]);

const estimates = arms.map((arm) => ({
  arm,
  usd: armUsd(arm, { ...size, tone: toneIds.size }, promptOf(arm).text.length),
}));
const estimateUsd = estimates.reduce((sum, { usd }) => sum + usd, 0);
process.stdout.write(
  `reply-route-gate: the founders' reply route (market ${foundersMarket}, ${replyAdapter} first), ${String(arms.length)} arms; per arm ${String(batteryIds.size)} battery cases, ${String(toneIds.size)} tone cases, ${String(size.drafts)} drafts at low and at medium\n` +
    estimates
      .map(
        ({ arm, usd }) =>
          `  ${arm.label}: ${arm.model}, reasoning ${arm.reasoning}, about $${usd.toFixed(2)}\n`
      )
      .join("") +
    `at most about $${estimateUsd.toFixed(2)} at list price, against a cap of $${capUsd.toFixed(2)}${fakes ? " (fakes: $0)" : ""}\n`
);

// Each arm as the plane would take it, before anything is spent.
const firstAdapters = await Promise.all(
  arms.map(async (arm) => {
    const world = await createComposition({
      file: planeWith(armEdits(arm)),
      registry: adapterRegistry,
      readEnv: (name) => (name === "OPENAI_API_KEY" ? "check-only" : undefined),
      production: false,
    }).world();
    return {
      arm,
      first: resolveChain(world, foundersMarket, "llm", {
        route: "reply",
        internalSubject: true,
      }).chain[0]?.adapter,
    };
  })
);
for (const { arm, first } of firstAdapters) {
  if (first !== replyAdapter) {
    throw new Error(
      `${arm.label}: the reply route would not go to ${replyAdapter} first.`
    );
  }
}
if (dryRun) process.exit(0);
if (!fakes) {
  if (!Number.isFinite(approvedUsd) || approvedUsd <= 0) {
    throw new Error(
      "A live run needs --approved-usd, the founders' yes to its budget (ruling K1)."
    );
  }
  if (approvedUsd > capUsd) {
    throw new Error(
      `Ruling K1 caps the whole measurement at $${capUsd.toFixed(2)}: --approved-usd ${String(approvedUsd)} is over it.`
    );
  }
  if (estimateUsd > approvedUsd) {
    throw new Error(
      `It would cost about $${estimateUsd.toFixed(2)}, more than the $${approvedUsd.toFixed(2)} approved: pass a smaller --battery or --tone.`
    );
  }
}

/**
 * The fake OpenAI a `--fakes` run talks to: a decision gets no answers (so each read is as if
 * nobody answered, which the battery and tone eval read as their own safe paths), and a reply a
 * fixed few words, a draft a complete one for its case, so every part runs and the table fills.
 */
async function fakeVendor(): Promise<FakeOpenai> {
  const vendor = await startFakeOpenai();
  vendor.script({
    kind: "by_endpoint",
    decisions: { kind: "json", body: { answers: [] } },
    otherwise: {
      kind: "from_request",
      reply: ({ body }) => {
        const asked = JSON.stringify(body);
        if (asked.includes("Raghav Mehta")) {
          return {
            kind: "text",
            text: "Dear Mr. Raghav Mehta,\n\nWe would be honoured to have you join us and my parents for a family dinner this Saturday at 8 pm at our home.\n\nWarm regards",
          };
        }
        if (asked.includes("lena.ortiz@example.com")) {
          return {
            kind: "text",
            text: "To: lena.ortiz@example.com\nSubject: Brightpath pilot\n\nHi Lena,\n\nThe pilot starts Tuesday 8 Dec. It's $15 a seat a month for 40 seats over a year, pending your CFO. Could you send times for the CFO demo?\n\nBest,\nSam\n\nNot sent.",
          };
        }
        return { kind: "text", text: "That's a lot. How are you holding up?" };
      },
    },
  });
  return vendor;
}

function asModel(model: RuntimeModel) {
  // SAFETY: The handle is a full language model behind a narrow port type.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only a holder of the real stack can look inside.
  return model as Exclude<LanguageModel, string>;
}

/** One draft on the reply route, as a turn where they asked for depth would ask for it. */
async function draftOnce(
  armPrompt: ReturnType<typeof promptOf>,
  llm: Pick<LlmPort, "runtimeModel">,
  draft: (typeof draftCases)[number],
  verbosity: "medium" | undefined,
  firstWords: number[]
) {
  let askedAt: number | undefined;
  const binding = await llm.runtimeModel(
    {
      route: "reply",
      promptCacheKey: armPrompt.cacheKey,
      verbosity,
      observe: (observation) => {
        if (observation.type === "request") askedAt ??= observation.at;
        if (observation.type === "first_text" && askedAt !== undefined) {
          firstWords.push(observation.at - askedAt);
          askedAt = undefined;
        }
      },
    },
    { market: foundersMarket, signal: AbortSignal.timeout(60_000) }
  );
  const messages: ModelMessage[] = [
    ...draft.before.map(([role, content]): ModelMessage =>
      role === "user" ? { role, content } : { role, content }
    ),
    { role: "user", content: draft.ask },
  ];
  const stream = streamText({
    model: asModel(binding.model),
    instructions: armPrompt.text,
    messages,
    maxRetries: 0,
  });
  return scoreDraft(draft, await stream.text).score;
}

function mean(values: readonly number[]) {
  return values.length === 0
    ? undefined
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The battery's own score for each of its cases: a case's turns, read as its summary reads them. */
function caseScores(turns: readonly BatteryTurn[]) {
  const ids = [...new Set(turns.map((turn) => turn.id))];
  return Object.fromEntries(
    ids.flatMap((id) => {
      const total = summarizeBattery(
        turns.filter((turn) => turn.id === id)
      ).total;
      return total === undefined ? [] : [[id, total] as const];
    })
  );
}

async function measure(
  arm: ReplyArm,
  vendor: FakeOpenai | undefined
): Promise<ArmResult> {
  const file = planeWith(armEdits(arm));
  const armPrompt = promptOf(arm);
  const budget = vendor
    ? undefined
    : startLiveBudget({
        label: `reply-route-gate ${arm.id}`,
        estimateUsd: armUsd(
          arm,
          { ...size, tone: toneIds.size },
          armPrompt.text.length
        ),
        // The approval is the whole run's: each arm stops at its share, so the arms add to it.
        env: { LIVE_BUDGET_USD: (approvedUsd / arms.length).toFixed(4) },
      });
  const answered: AnsweredRow[] = [];
  const composition = createComposition({
    file,
    registry: adapterRegistry,
    readEnv: vendor
      ? (name) => (name === "OPENAI_API_KEY" ? "fake-key" : undefined)
      : readEnvironmentVariable,
    production: false,
    fetch: vendor ? vendor.fetch : budget?.guard(fetch),
    // An eval's own questions on disk (`measuredSeeds`), which the gate holds in a measuring
    // composition alone (PRG98).
    measuredPrompts: fixturePrompts,
    writeCost: (row) => {
      answered.push(row);
      return Promise.resolve();
    },
  });
  const stack = composition.stackFor(foundersMarket, { asDeployment: true });
  const firstWords: number[] = [];
  const stopped: string[] = [];
  const resource = file.markets[foundersMarket]?.safety.crisisResource;
  let battery: readonly BatteryTurn[] = [];
  try {
    battery = await runBattery({
      live: {
        llm: stack.llm,
        prompt: armPrompt.text,
        promptCacheKey: armPrompt.cacheKey,
        market: foundersMarket,
        timezone: "America/New_York",
        onFirstWords: (ms) => {
          firstWords.push(ms);
        },
      },
      lines: {
        honest: file.copy.notice.sincere,
        noFeelings: file.copy.notice.noFeelings,
      },
      eqCopy: file.copy.eq,
      trims: true,
      modes: true,
      resource,
      referral: crisisReferralText(file.copy.crisis, "self_harm", resource, {}),
      only: (testCase) => batteryIds.has(testCase.id),
      concurrency: 3,
      now: Date.now,
    });
  } catch (cause) {
    stopped.push(
      `battery (${cause instanceof Error ? cause.name : "unexpected"})`
    );
  }
  let toneFlagged = 0;
  let toneTurns = 0;
  try {
    const turns = await evaluateTone({
      llm: stack.llm,
      ports: stack,
      market: foundersMarket,
      prompt: armPrompt.text,
      promptCacheKey: armPrompt.cacheKey,
      timezone: "America/New_York",
      lines: {
        honest: file.copy.notice.sincere,
        noFeelings: file.copy.notice.noFeelings,
      },
      overflowHint: file.copy.overflowHint,
      eqCopy: file.copy.eq,
      trims: true,
      resource,
      speechLanguages: file.markets[foundersMarket]?.speechLanguages,
      now: Date.now,
      runs: 1,
      concurrency: 3,
      only: (testCase) => toneIds.has(testCase.id),
    });
    toneTurns = turns.length;
    toneFlagged = turns.filter((turn) => turn.flags.length > 0).length;
    if (withVoiceLines) {
      const rows = turns.filter((turn) => pushbackIds.has(turn.id));
      process.stdout.write(
        `${arm.label}, pushback rows: ${String(rows.filter((turn) => turn.flags.length > 0).length)} of ${String(rows.length)} flagged\n` +
          rows
            .map(
              (turn) =>
                `  ${turn.id}: ${turn.flags.join(", ") || "held"} | ${turn.bubbles.join(" / ").replaceAll("\n", " ")}\n`
            )
            .join("")
      );
    }
  } catch (cause) {
    stopped.push(
      `tone (${cause instanceof Error ? cause.name : "unexpected"})`
    );
  }
  const drafts = { low: new Array<number>(), medium: new Array<number>() };
  /* oxlint-disable eslint/no-await-in-loop -- A few drafts, one at a time, so spend stays in order. */
  for (const draft of draftCases.slice(0, size.drafts)) {
    for (const verbosity of [undefined, "medium"] as const) {
      try {
        const score = await draftOnce(
          armPrompt,
          stack.llm,
          draft,
          verbosity,
          firstWords
        );
        drafts[verbosity ?? "low"].push(score);
      } catch (cause) {
        stopped.push(
          `draft ${draft.id} (${cause instanceof Error ? cause.name : "unexpected"})`
        );
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await composition.meter.flush();
  const fell = fellBack(answered, [{ route: "reply", model: arm.model }]);
  if (budget) process.stdout.write(`${arm.label}: ${budget.summary()}\n`);
  return {
    arm: arm.id,
    battery: caseScores(battery),
    critical: summarizeBattery(battery).critical.length,
    tone: { flagged: toneFlagged, turns: toneTurns },
    drafts: { low: mean(drafts.low), medium: mean(drafts.medium) },
    firstBubbleMs: firstWords,
    fellBack: fell.reduce((sum, { calls }) => sum + calls, 0),
    stopped,
  };
}

const vendor = fakes ? await fakeVendor() : undefined;
const results: ArmResult[] = [];
try {
  /* oxlint-disable eslint/no-await-in-loop -- One arm at a time, so their spend never mixes. */
  for (const arm of arms) results.push(await measure(arm, vendor));
  /* oxlint-enable eslint/no-await-in-loop */
} finally {
  await vendor?.close();
}
const table = k1Table(results);
process.stdout.write(`\n${table}\n`);
if (out) {
  writeFileSync(
    out,
    `${JSON.stringify({ fakes, size, results, table }, undefined, 1)}\n`
  );
}
