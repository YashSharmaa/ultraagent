/**
 * Memory search before and after (MX10, MX11), on the made-up set in `set.ts`. Run with the two
 * local model servers up (`pnpm exec tsx scripts/local-models/serve.ts --dir <models folder>`):
 *
 *   pnpm exec tsx evals/memory-search/measure.ts --out <file.json>
 *   ... --live      also ends replaced lines with the real quick-decision chain (LIVE_BUDGET_USD)
 *
 * Or on the hosted pair (round l12), with the keys the env loader reads and a dollar cap:
 *
 *   node --import ./shared/environment/load-env.ts --import tsx evals/memory-search/measure.ts \
 *     --hosted --cap 0.20 --arms before,vectors,hybrid,reranked --out <file.json>
 *
 * Arms: `before` is keywords with no dates, which is what finding a fact by its words gives;
 * `vectors` the embedder alone; `hybrid` keywords and vectors fused, with dates; `reranked` adds
 * the reranker; `supersede-oracle` adds the supersede check with the set's own labels for a judge,
 * which measures the search and the candidate step apart from any model; `supersede-live` asks
 * the real chain. A hit counts only where its line answers the question and holds as of the day
 * (a history question wants the old wording).
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  hostedMemorySearchModels,
  localMemorySearchModels,
} from "@compose/local-models";
import { memorySearchConfig } from "@config/settings";
import { createMemorySearch } from "@core/memory-search/search";
import type { MemoryHit, SearchMode } from "@core/memory-search/search";
import type { SupersedeJudge } from "@core/memory-search/supersede";
import { createVectorIndexInMemory } from "@core/memory-search/vectors";
import { readEnvironmentVariable as readKey } from "@shared/environment/env/control-plane";
import { isHealthLine } from "@core/rights/memory";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { promptSeeds } from "@config/prompts/seeds";
import type { MemoryEntry } from "@core/rights/memory";
import { asOf, people, questions } from "./set";
import type { Question } from "./set";

const { values } = parseArgs({
  options: {
    embed: { type: "string", default: "http://127.0.0.1:61501" },
    rerank: { type: "string", default: "http://127.0.0.1:61502" },
    out: { type: "string" },
    live: { type: "boolean", default: false },
    /**
     * The hosted pair instead (round l12): OpenAI's embedder and OpenRouter's reranker, on the keys
     * the env loader gives, stopped at `--cap` dollars by what each answer says it used.
     */
    hosted: { type: "boolean", default: false },
    cap: { type: "string", default: "0.20" },
    /** Only these arms, comma-separated, to keep a paid run inside its cap. */
    arms: { type: "string" },
  },
});

/** What the hosted run spent and how long each call took, from the answers themselves. */
interface HostedSpend {
  usd: number;
  failed: number;
  readonly embed: number[];
  readonly rerank: number[];
}
const hostedSpend: HostedSpend = { usd: 0, failed: 0, embed: [], rerank: [] };

/** What an answer says it used: OpenRouter states a cost, OpenAI its tokens. */
const usageSchema = z.object({
  usage: z
    .object({
      cost: z.number().optional(),
      prompt_tokens: z.number().optional(),
    })
    .optional(),
});

/** The same fetch, stopped at the cap and counting each answer's cost and time. */
function capped(send: typeof fetch, capUsd: number): typeof fetch {
  return async (input, init) => {
    if (hostedSpend.usd >= capUsd) {
      throw new Error(`The run's cap of $${String(capUsd)} is reached.`);
    }
    const url = input instanceof Request ? input.url : input.toString();
    const rerank = url.endsWith("/rerank");
    const started = performance.now();
    const response = await send(input, init).catch((cause: unknown) => {
      hostedSpend.failed += 1;
      throw cause;
    });
    (rerank ? hostedSpend.rerank : hostedSpend.embed).push(
      performance.now() - started
    );
    if (!response.ok) hostedSpend.failed += 1;
    const said = usageSchema.safeParse(
      await response
        .clone()
        .json()
        .catch(() => undefined)
    ).data?.usage;
    if (said?.cost !== undefined) hostedSpend.usd += said.cost;
    // text-embedding-3-large, $0.13 a million tokens.
    else if (said?.prompt_tokens !== undefined) {
      hostedSpend.usd += said.prompt_tokens * 0.13e-6;
    }
    // A rerank that said no cost: counted at $0.002, ten times what the 8B was billed a rerank.
    else if (response.ok && rerank) hostedSpend.usd += 0.002;
    return response;
  };
}

const { embedder, reranker } = values.hosted
  ? hostedMemorySearchModels(
      {
        OPENAI_API_KEY: readKey("OPENAI_API_KEY"),
        OPENROUTER_API_KEY: readKey("OPENROUTER_API_KEY"),
      },
      capped(fetch, Number(values.cap))
    )
  : localMemorySearchModels(
      { MEMORY_EMBED_URL: values.embed, MEMORY_RERANK_URL: values.rerank },
      fetch,
      // The deployed seeds' task line (registry batch 6, PRG190), as the product frames a question.
      () => Promise.resolve(seedSnapshot(promptSeeds).view())
    );

/** Never offered to the supersede check, as the product's own rule (MX4). */
function isFixed(entry: MemoryEntry) {
  return (
    entry.kind === "rule" ||
    isHealthLine(entry) ||
    entry.until !== undefined ||
    entry.moment !== undefined
  );
}

function oracleJudge(): SupersedeJudge & { asked: number } {
  const pairs = new Set(
    people.flatMap((person) =>
      person.replacements.map(({ older, newer }) => {
        const text = (at: number) =>
          person.entries.find((entry) => entry.index === at)?.text ?? "";
        return `${text(newer)}\n${text(older)}`;
      })
    )
  );
  const judge = {
    asked: 0,
    judge(newer: string, older: string) {
      judge.asked += 1;
      return Promise.resolve(
        pairs.has(`${newer}\n${older}`)
          ? ("replaces" as const)
          : ("both-hold" as const)
      );
    },
  };
  return judge;
}

async function liveJudge(): Promise<SupersedeJudge & { asked: number }> {
  const [
    { startLiveBudget },
    { adapterRegistry },
    { createComposition },
    plane,
    { validateControlPlane },
    { controlPlaneTree, setAtPath },
    { readEnvironmentVariable },
    { createDecideJudge },
  ] = await Promise.all([
    import("../../scripts/lib/live-budget"),
    import("@compose/registry"),
    import("@compose/stack"),
    import("@config/control-plane"),
    import("@core/control-plane/define"),
    import("@core/control-plane/overrides"),
    import("@shared/environment/env/control-plane"),
    import("@core/memory-search/supersede"),
  ]);
  const budget = startLiveBudget({
    label: "eval:memory-search",
    estimateUsd: 0.05,
  });
  const tree = setAtPath(
    controlPlaneTree(plane.default),
    "markets.dev.status",
    "internal"
  );
  const file = validateControlPlane(tree);
  if (!file.ok) throw new Error(file.issues.join("\n"));
  const composition = createComposition({
    file: file.plane,
    registry: adapterRegistry,
    readEnv: readEnvironmentVariable,
    production: false,
    fetch: budget.guard(fetch),
  });
  const llm = composition.stackFor("dev", { asDeployment: true }).llm;
  const inner = createDecideJudge({
    llm,
    route: "judge",
    family: "judge",
    ctl: () => ({ market: "dev", signal: AbortSignal.timeout(20_000) }),
    // The question as deployed: an eval measures the seeds, never a live row (registry design, D4).
    prompts: () => seedSnapshot(promptSeeds).view(),
  });
  const judge = {
    asked: 0,
    async judge(newer: string, older: string) {
      judge.asked += 1;
      return inner.judge(newer, older);
    },
  };
  return judge;
}

interface Arm {
  readonly name: string;
  readonly mode: SearchMode;
  readonly validity: boolean;
  readonly judge?: "oracle" | "live";
}

const everyArm: readonly Arm[] = [
  { name: "before", mode: "keywords", validity: false },
  { name: "vectors", mode: "vectors", validity: false },
  { name: "hybrid", mode: "hybrid", validity: true },
  { name: "reranked", mode: "reranked", validity: true },
  {
    name: "supersede-oracle",
    mode: "reranked",
    validity: true,
    judge: "oracle",
  },
  ...(values.live
    ? [
        {
          name: "supersede-live",
          mode: "reranked",
          validity: true,
          judge: "live",
        } as const,
      ]
    : []),
];
const arms = everyArm.filter(
  (arm) =>
    values.arms === undefined || values.arms.split(",").includes(arm.name)
);

function relevant(question: Question, hit: MemoryHit) {
  if (!question.want.includes(hit.entryIndex)) return false;
  return question.old ? !hit.current && !hit.holds : hit.holds;
}

interface Scored {
  readonly question: Question;
  readonly rank: number | undefined;
  readonly staleInTop3: boolean;
  readonly ms: number;
  readonly top: readonly string[];
}

async function runArm(arm: Arm) {
  const judge =
    arm.judge === "oracle"
      ? oracleJudge()
      : arm.judge === "live"
        ? await liveJudge()
        : undefined;
  const search = createMemorySearch({
    embedder,
    reranker,
    index: createVectorIndexInMemory(),
    judge,
    isFixed,
    today: () => asOf,
    tuning: memorySearchConfig.tuning,
  });
  const syncMs: number[] = [];
  const ended: { person: string; key: string; by: string }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One person, then one question, at a time: each time is its own. */
  for (const person of people) {
    // Lines as they arrived: every line but the replacing ones first, then each replacing line,
    // so the supersede check sees a new line meet the old, as it would on a save.
    const late = new Set(person.replacements.map(({ newer }) => newer));
    const first = person.entries.filter((entry) => !late.has(entry.index));
    let started = performance.now();
    await search.sync(person.name, first);
    syncMs.push(performance.now() - started);
    started = performance.now();
    const result = await search.sync(person.name, person.entries);
    syncMs.push(performance.now() - started);
    for (const one of result.ended)
      ended.push({ person: person.name, key: one.key, by: one.by });
  }
  const scored: Scored[] = [];
  for (const question of questions) {
    const person = people.find((one) => one.name === question.person);
    if (!person) continue;
    const started = performance.now();
    const hits = await search.search(
      person.name,
      question.text,
      person.entries,
      {
        asOf,
        limit: 5,
        mode: arm.mode,
        validity: arm.validity,
        history: question.old === true,
      }
    );
    const ms = performance.now() - started;
    const at = hits.findIndex((hit) => relevant(question, hit));
    scored.push({
      question,
      rank: at === -1 ? undefined : at + 1,
      staleInTop3:
        question.old !== true && hits.slice(0, 3).some((hit) => !hit.holds),
      ms,
      top: hits
        .slice(0, 3)
        .map(
          (hit) =>
            `${String(hit.entryIndex)}${hit.holds ? "" : "(ended)"}: ${hit.text}`
        ),
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { scored, syncMs, ended, judgeAsked: judge?.asked ?? 0 };
}

function summary(rows: readonly Scored[]) {
  const n = rows.length;
  const share = (count: number) => Number((count / Math.max(1, n)).toFixed(4));
  const ms = rows.map((row) => row.ms).toSorted((a, b) => a - b);
  return {
    n,
    hit1: share(rows.filter((row) => row.rank === 1).length),
    hit3: share(
      rows.filter((row) => row.rank !== undefined && row.rank <= 3).length
    ),
    mrr5: Number(
      (
        rows.reduce((sum, row) => sum + (row.rank ? 1 / row.rank : 0), 0) /
        Math.max(1, n)
      ).toFixed(4)
    ),
    staleInTop3: share(rows.filter((row) => row.staleInTop3).length),
    p50ms: Number((ms[Math.floor(n / 2)] ?? 0).toFixed(1)),
    p95ms: Number((ms[Math.min(n - 1, Math.floor(n * 0.95))] ?? 0).toFixed(1)),
  };
}

type Summary = ReturnType<typeof summary>;

interface ArmReport {
  readonly overall: Summary;
  readonly bySlice: Readonly<Record<string, Summary>>;
  readonly byPerson: Readonly<Record<string, Summary>>;
  readonly syncMs: { readonly max: number; readonly all: readonly number[] };
  readonly ended: number;
  readonly judgeAsked: number;
  readonly misses: readonly {
    readonly q: string;
    readonly slice: string;
    readonly want: readonly number[];
    readonly rank: number | null;
    readonly top: readonly string[];
  }[];
}

function bySummary(rows: readonly Scored[], key: (row: Scored) => string) {
  const out: Record<string, Summary> = {};
  for (const name of new Set(rows.map(key))) {
    out[name] = summary(rows.filter((row) => key(row) === name));
  }
  return out;
}

function percentile(all: readonly number[], at: number) {
  const sorted = all.toSorted((a, b) => a - b);
  return Math.round(
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))] ?? 0
  );
}

function hostedReport() {
  const { embed, rerank } = hostedSpend;
  return {
    spentUsd: Number(hostedSpend.usd.toFixed(5)),
    failed: hostedSpend.failed,
    embedCalls: embed.length,
    embedMs: { p50: percentile(embed, 0.5), p95: percentile(embed, 0.95) },
    rerankCalls: rerank.length,
    rerankMs: { p50: percentile(rerank, 0.5), p95: percentile(rerank, 0.95) },
  };
}

const table: Record<string, ArmReport> = {};
/* oxlint-disable eslint/no-await-in-loop -- One arm at a time, so no arm's times include another's. */
for (const arm of arms) {
  const run = await runArm(arm);
  const sync = run.syncMs.toSorted((a, b) => a - b);
  table[arm.name] = {
    overall: summary(run.scored),
    bySlice: bySummary(run.scored, (row) => row.question.slice),
    byPerson: bySummary(run.scored, (row) => row.question.person),
    syncMs: {
      max: Number((sync.at(-1) ?? 0).toFixed(1)),
      all: sync.map((one) => Number(one.toFixed(1))),
    },
    ended: run.ended.length,
    judgeAsked: run.judgeAsked,
    misses: run.scored
      .filter((row) => row.rank !== 1)
      .map((row) => ({
        q: row.question.text,
        slice: row.question.slice,
        want: row.question.want,
        rank: row.rank ?? null,
        top: row.top,
      })),
  };
  process.stderr.write(`${arm.name} done\n`);
}
/* oxlint-enable eslint/no-await-in-loop */
const report = {
  asOf,
  questions: questions.length,
  measured: new Date().toISOString(),
  embedder: embedder.model,
  reranker: reranker.model,
  arms: table,
  // Left out of the file on a local run, as JSON leaves out what is undefined.
  hosted: values.hosted ? hostedReport() : undefined,
};
if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2));
const brief = Object.fromEntries(
  Object.entries(table).map(([name, arm]) => [
    name,
    {
      overall: arm.overall,
      bySlice: arm.bySlice,
      ended: arm.ended,
      judgeAsked: arm.judgeAsked,
    },
  ])
);
console.log(JSON.stringify(brief, null, 2));
if (values.hosted) console.log(JSON.stringify(hostedReport(), null, 2));
