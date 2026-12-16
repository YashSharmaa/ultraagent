/**
 * `pnpm exec tsx scripts/speed-cache-ab.ts`: the speed round's live measurement (decisions SPD5,
 * SPD6 and SPD8). Two parts, made-up words only, through the live budget:
 *
 * 1. **Probes per provider.** A fixed made-up prompt to each provider a route may use: OpenAI
 *    directly, and on OpenRouter each provider a model is pinned to (zero retention, no data
 *    collection, no fallback, so the time is that provider's). Headers, first token and end, n
 *    each, counters only.
 * 2. **The cached beginning, before and after, for a sparse chat's first call.** On the reply
 *    route's own settings (Terra, no reasoning, low verbosity, `store: false`, a cache key), at two
 *    sizes: the reply route's (about 3,900 tokens, as `test:e2e-speed` measured it) and the
 *    coordinator's (about 20,000). The prefix is our own instructions, nobody's words. Arms, one
 *    call each per round, interleaved:
 *    - `cold`: a beginning the vendor has never seen, as a sparse chat's first call is today (92%
 *      of the measured spend started cold, LS10);
 *    - `implicit`: the shared beginning warmed by an earlier call, the person's own part new, on
 *      today's request shape (no breakpoint): does another call's prefix get read at all?
 *    - `breakpoint`: the same, with an explicit cache breakpoint at the end of the shared beginning,
 *      which is what the warmer needs.
 *
 * The reply route holds its whole answer until complete (SP4), so a call's end is what the first
 * bubble waits on. First bubble here = the stack's own time before the model (`--pre-ms`, 382 ms by
 * default: webhook to the model's start, the median of n = 20 on the real stack)
 * + the model's time to its end. Run from wherever this
 * machine is; the decisive figures need a host in the cell's region (SP6).
 *
 *   pnpm exec tsx scripts/speed-cache-ab.ts [--rounds 20] [--coord-rounds 5] [--implicit-rounds 8]
 *        [--probes 8] [--skip-probes] [--skip-ab] [--json <file>]
 *
 * Needs OPENAI_API_KEY (and OPENROUTER_API_KEY for the OpenRouter probes) in the shell; never prints
 * either.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  quantileDifference,
  readArm,
  shownQuantile,
} from "@core/speed/compare";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { z } from "zod";
import { startLiveBudget } from "./lib/live-budget";

/* oxlint-disable eslint/no-await-in-loop -- Timed calls go one at a time, interleaved, so no call's time includes another's. */

const { values: options } = parseArgs({
  options: {
    rounds: { type: "string", default: "20" },
    "coord-rounds": { type: "string", default: "5" },
    "implicit-rounds": { type: "string", default: "8" },
    probes: { type: "string", default: "8" },
    "pre-ms": { type: "string", default: "382" },
    "skip-probes": { type: "boolean", default: false },
    "skip-ab": { type: "boolean", default: false },
    json: { type: "string" },
  },
});

const rounds = Number(options.rounds);
const coordRounds = Number(options["coord-rounds"]);
const implicitRounds = Number(options["implicit-rounds"]);
const probeCount = Number(options.probes);
const preMs = Number(options["pre-ms"]);

/** Terra's list price, dollars a million tokens (adapters/llm/openai/prices.ts, read 2026-11-10). */
const terra = { input: 1, cached: 0.05, write: 1.25, output: 5 };
/** Opus 5.5 at OpenRouter's list price, used only where a reply carries no cost. */
const opus = { input: 5, output: 25 };

const estimateUsd =
  // reply size: cold and implicit write about 3,900 tokens each, breakpoint reads most of it
  (rounds + implicitRounds) * 0.0049 +
  rounds * 0.0012 +
  // coordinator size: cold writes 20,000, breakpoint reads 18,000 and writes 2,000
  coordRounds * 0.025 +
  coordRounds * 0.0035 +
  // warm-ups, outputs and probes
  0.03 +
  (rounds * 2 + implicitRounds + coordRounds * 2) * 0.0003 +
  (options["skip-probes"] ? 0 : probeCount * 4 * 0.001);

const budget = startLiveBudget({ label: "speed-cache-ab", estimateUsd });

const openaiKey = readEnvironmentVariable("OPENAI_API_KEY");
const openrouterKey = readEnvironmentVariable("OPENROUTER_API_KEY");

interface CallResult {
  readonly ok: boolean;
  readonly status: number;
  readonly headersMs: number;
  readonly firstTokenMs: number | undefined;
  readonly totalMs: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly writeTokens: number;
  readonly outputTokens: number;
  readonly usd: number;
}

/** Reads a server-sent event stream, calling back with each event the schema accepts. */
async function readEvents<Event>(
  response: Response,
  schema: z.ZodType<Event>,
  onEvent: (event: Event) => void
) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf("\n");
    while (cut !== -1) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (line.startsWith("data:")) {
        const data = line.slice(5).trim();
        if (data && data !== "[DONE]") {
          try {
            const parsed = schema.safeParse(JSON.parse(data));
            if (parsed.success) onEvent(parsed.data);
          } catch {
            // a partial or non-JSON line is skipped
          }
        }
      }
      cut = buffer.indexOf("\n");
    }
  }
}

/** What OpenAI's Responses stream says, read as far as this script needs. */
const responsesEvent = z.object({
  type: z.string(),
  response: z
    .object({
      usage: z
        .object({
          input_tokens: z.number().default(0),
          output_tokens: z.number().default(0),
          input_tokens_details: z
            .object({
              cached_tokens: z.number().default(0),
              cache_write_tokens: z.number().default(0),
            })
            .default({ cached_tokens: 0, cache_write_tokens: 0 }),
        })
        .optional(),
    })
    .optional(),
});

/** What a chat completions stream chunk says, read as far as this script needs. */
const chatChunk = z.object({
  choices: z
    .array(
      z.object({
        delta: z.object({ content: z.string().nullish() }).optional(),
      })
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number().default(0),
      completion_tokens: z.number().default(0),
      cost: z.number().optional(),
      prompt_tokens_details: z
        .object({ cached_tokens: z.number().default(0) })
        .nullish(),
    })
    .nullish(),
});

type CallUsageRead = Omit<
  CallResult,
  "ok" | "status" | "headersMs" | "firstTokenMs" | "totalMs"
>;

const noUsage: CallUsageRead = {
  inputTokens: 0,
  cachedTokens: 0,
  writeTokens: 0,
  outputTokens: 0,
  usd: 0,
};

async function timed<Event>(
  url: string,
  key: string,
  body: string,
  schema: z.ZodType<Event>,
  read: (event: Event, mark: () => void) => void,
  usage: () => CallUsageRead
): Promise<CallResult> {
  if (budget.reached()) throw new Error("live budget reached");
  const started = performance.now();
  let firstTokenMs: number | undefined;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body,
  });
  const headersMs = performance.now() - started;
  if (!response.ok) {
    const text = await response.text();
    process.stdout.write(
      `  ${String(response.status)} from ${new URL(url).host}: ${text.slice(0, 200)}\n`
    );
    if (response.status === 429 && text.includes("insufficient_quota")) {
      budget.noteQuotaGone();
    }
    return {
      ok: false,
      status: response.status,
      headersMs,
      firstTokenMs: undefined,
      totalMs: performance.now() - started,
      ...noUsage,
    };
  }
  await readEvents(response, schema, (event) => {
    read(event, () => {
      firstTokenMs ??= performance.now() - started;
    });
  });
  const totalMs = performance.now() - started;
  const used = usage();
  budget.noteUsd(used.usd);
  return {
    ok: true,
    status: response.status,
    headersMs,
    firstTokenMs,
    totalMs,
    ...used,
  };
}

/** One call on OpenAI's Responses API, as the reply route makes it. */
async function terraCall(input: {
  readonly shared: string;
  readonly tail: string;
  readonly cacheKey: string;
  readonly breakpoint: boolean;
  readonly maxOutput: number;
  readonly model?: string;
}) {
  if (!openaiKey) throw new Error("OPENAI_API_KEY is not set");
  let read: CallUsageRead = noUsage;
  const model = input.model ?? "gpt-6.1-terra";
  const price =
    model === "gpt-6-luna"
      ? { input: 0.1, cached: 0.01, write: 0.125, output: 0.5 }
      : terra;
  const shared = input.breakpoint
    ? {
        type: "input_text",
        text: input.shared,
        prompt_cache_breakpoint: { mode: "explicit" },
      }
    : { type: "input_text", text: input.shared };
  return timed(
    "https://api.openai.com/v1/responses",
    openaiKey,
    JSON.stringify({
      model,
      store: false,
      stream: true,
      reasoning: { effort: "none" },
      text: { verbosity: "low" },
      max_output_tokens: input.maxOutput,
      prompt_cache_key: input.cacheKey,
      input: [
        {
          role: "developer",
          content: [shared],
        },
        { role: "user", content: [{ type: "input_text", text: input.tail }] },
      ],
    }),
    responsesEvent,
    (event, mark) => {
      if (event.type === "response.output_text.delta") mark();
      const usage = event.response?.usage;
      if (event.type !== "response.completed" || !usage) return;
      const inputTokens = usage.input_tokens;
      const cachedTokens = usage.input_tokens_details.cached_tokens;
      const writeTokens = usage.input_tokens_details.cache_write_tokens;
      const outputTokens = usage.output_tokens;
      const plain = Math.max(0, inputTokens - cachedTokens - writeTokens);
      read = {
        inputTokens,
        cachedTokens,
        writeTokens,
        outputTokens,
        usd:
          (plain * price.input +
            cachedTokens * price.cached +
            writeTokens * price.write +
            outputTokens * price.output) /
          1e6,
      };
    },
    () => read
  );
}

/** One call on OpenRouter, held to one pinned provider with zero retention and no fallback. */
async function openrouterCall(input: {
  readonly model: string;
  readonly provider: string;
  readonly text: string;
  readonly claude: boolean;
}) {
  if (!openrouterKey) throw new Error("OPENROUTER_API_KEY is not set");
  let read: CallUsageRead = noUsage;
  const limit = input.claude
    ? { max_tokens: 64, reasoning_effort: "low" }
    : { max_completion_tokens: 64, reasoning_effort: "low" };
  return timed(
    "https://openrouter.ai/api/v1/chat/completions",
    openrouterKey,
    JSON.stringify({
      model: input.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "user", content: input.text }],
      ...limit,
      provider: {
        zdr: true,
        data_collection: "deny",
        only: [input.provider],
        allow_fallbacks: false,
      },
    }),
    chatChunk,
    (chunk, mark) => {
      if (chunk.choices?.[0]?.delta?.content) mark();
      const usage = chunk.usage;
      if (!usage) return;
      read = {
        inputTokens: usage.prompt_tokens,
        cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
        writeTokens: 0,
        outputTokens: usage.completion_tokens,
        usd:
          usage.cost ??
          (usage.prompt_tokens * opus.input +
            usage.completion_tokens * opus.output) /
            1e6,
      };
    },
    () => read
  );
}

/** Our own instructions, repeated to the size asked: nobody's words. */
function ownText(tokens: number) {
  const root = join(
    import.meta.dirname,
    "..",
    "agent",
    "instructions",
    "content"
  );
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).toSorted(
      (a, b) => a.name.localeCompare(b.name)
    )) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".md"))
        files.push(readFileSync(path, "utf8"));
    }
  };
  walk(root);
  const all = files.join("\n\n");
  let text = "";
  while (text.length < tokens * 4) text += `${all}\n\n`;
  return text.slice(0, tokens * 4);
}

/** A made-up conversation of about the size asked, ending in a made-up question. */
function madeUpTail(tokens: number, nonce: string) {
  const turns = [
    "user: hey, did you see the weather for saturday? thinking of a picnic",
    "assistant: Saturday looks mild, about 24 degrees with a light breeze. Good picnic weather.",
    "user: nice. any park near the lake you'd pick?",
    "assistant: The east shore park has shade and tables near the water, and it is quieter before noon.",
  ];
  let text = `(conversation ${nonce})\n`;
  while (text.length < tokens * 4) text += `${turns.join("\n")}\n`;
  return `${text.slice(0, tokens * 4)}\nuser: what should I bring if it gets windy?`;
}

const nonce = () => Math.random().toString(36).slice(2, 10);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

type ArmRows = Record<string, CallResult[]>;

async function cacheAb(
  size: "reply" | "coordinator",
  sharedTokens: number,
  tailTokens: number,
  arms: Readonly<Record<string, number>>
) {
  const shared = ownText(sharedTokens);
  const run = nonce();
  const keys = {
    implicit: `sp-ab-${size}-implicit-${run}`,
    breakpoint: `sp-ab-${size}-breakpoint-${run}`,
  };
  const rows: ArmRows = Object.fromEntries(
    Object.keys(arms).map((arm) => [arm, []])
  );
  const maxOutput = 60;
  // The warm-ups: one call each on the warm arms' shapes, not measured.
  if (arms.implicit) {
    await terraCall({
      shared,
      tail: "Reply with the single word: ready.",
      cacheKey: keys.implicit,
      breakpoint: false,
      maxOutput: 16,
    });
  }
  if (arms.breakpoint) {
    await terraCall({
      shared,
      tail: "Reply with the single word: ready.",
      cacheKey: keys.breakpoint,
      breakpoint: true,
      maxOutput: 16,
    });
  }
  await pause(1500);
  const most = Math.max(...Object.values(arms));
  for (let round = 0; round < most; round += 1) {
    for (const arm of Object.keys(arms)) {
      if (round >= (arms[arm] ?? 0) || budget.reached()) continue;
      const tail = madeUpTail(tailTokens, nonce());
      const result =
        arm === "cold"
          ? await terraCall({
              shared: `(session ${nonce()})\n${shared}`,
              tail,
              cacheKey: `sp-ab-${size}-cold-${run}`,
              breakpoint: false,
              maxOutput,
            })
          : await terraCall({
              shared,
              tail,
              cacheKey: arm === "implicit" ? keys.implicit : keys.breakpoint,
              breakpoint: arm === "breakpoint",
              maxOutput,
            });
      rows[arm]?.push(result);
      process.stdout.write(
        `  ${size} ${arm.padEnd(10)} first token ${String(Math.round(result.firstTokenMs ?? -1))} ms, end ${String(Math.round(result.totalMs))} ms, cached ${String(result.cachedTokens)} of ${String(result.inputTokens)}, wrote ${String(result.writeTokens)}, $${result.usd.toFixed(5)}\n`
      );
      await pause(300);
    }
  }
  return rows;
}

function armSummary(results: readonly CallResult[]) {
  const ok = results.filter((row) => row.ok);
  const first = ok.flatMap(({ firstTokenMs }) =>
    firstTokenMs === undefined ? [] : [firstTokenMs]
  );
  const ends = ok.map(({ totalMs }) => totalMs);
  const bubbles = ends.map((ms) => ms + preMs);
  const input = ok.reduce((sum, row) => sum + row.inputTokens, 0);
  const cached = ok.reduce((sum, row) => sum + row.cachedTokens, 0);
  return {
    n: results.length,
    failed: results.length - ok.length,
    firstTokenMs: {
      p50: shownQuantile(readArm(first).p50),
      p90: shownQuantile(readArm(first).p90),
    },
    endMs: {
      p50: shownQuantile(readArm(ends).p50),
      p90: shownQuantile(readArm(ends).p90),
    },
    firstBubbleMs: {
      p50: shownQuantile(readArm(bubbles).p50),
      p90: shownQuantile(readArm(bubbles).p90),
    },
    cachedShare: input > 0 ? Number((cached / input).toFixed(3)) : 0,
    costPerCallUsd:
      ok.length > 0
        ? Number(
            (ok.reduce((sum, row) => sum + row.usd, 0) / ok.length).toFixed(5)
          )
        : 0,
    samples: {
      firstTokenMs: first.map(Math.round),
      endMs: ends.map(Math.round),
      cached: ok.map(({ cachedTokens }) => cachedTokens),
      written: ok.map(({ writeTokens }) => writeTokens),
    },
  };
}

function endsOf(list: readonly CallResult[]) {
  return list.map(({ totalMs }) => totalMs);
}

function firstsOf(list: readonly CallResult[]) {
  return list.flatMap(({ firstTokenMs }) =>
    firstTokenMs === undefined ? [] : [firstTokenMs]
  );
}

function shownDifference(d: ReturnType<typeof quantileDifference>) {
  return d.difference === undefined
    ? "too few"
    : `${String(Math.round(d.difference))} [${String(Math.round(d.low ?? 0))} to ${String(Math.round(d.high ?? 0))}]`;
}

/** Each arm, and the warm beginning against the cold one (after − before; negative is faster). */
function summarise(rows: ArmRows) {
  const arms = Object.fromEntries(
    Object.entries(rows).map(([arm, results]) => [arm, armSummary(results)])
  );
  const cold = rows.cold?.filter(({ ok }) => ok) ?? [];
  const after = rows.breakpoint?.filter(({ ok }) => ok) ?? [];
  const versus =
    cold.length > 0 && after.length > 0
      ? {
          firstTokenP50: shownDifference(
            quantileDifference(firstsOf(cold), firstsOf(after), 0.5)
          ),
          firstTokenP90: shownDifference(
            quantileDifference(firstsOf(cold), firstsOf(after), 0.9)
          ),
          firstBubbleP50: shownDifference(
            quantileDifference(endsOf(cold), endsOf(after), 0.5)
          ),
          firstBubbleP90: shownDifference(
            quantileDifference(endsOf(cold), endsOf(after), 0.9)
          ),
        }
      : undefined;
  return { arms, breakpointMinusCold: versus };
}

async function probes() {
  const text =
    "Made-up probe. Reply with one short friendly sentence about a sunny afternoon.";
  const targets = [
    {
      name: "openai/gpt-6.1-terra (direct)",
      run: () =>
        terraCall({
          shared: text,
          tail: "Go.",
          cacheKey: "sp-probe",
          breakpoint: false,
          maxOutput: 32,
        }),
    },
    {
      name: "openai/gpt-6-luna (direct)",
      run: () =>
        terraCall({
          shared: text,
          tail: "Go.",
          cacheKey: "sp-probe",
          breakpoint: false,
          maxOutput: 32,
          model: "gpt-6-luna",
        }),
    },
    {
      name: "openrouter anthropic/claude-opus-5.5 @ amazon-bedrock",
      run: () =>
        openrouterCall({
          model: "anthropic/claude-opus-5.5",
          provider: "amazon-bedrock",
          text,
          claude: true,
        }),
    },
    {
      name: "openrouter anthropic/claude-opus-5.5 @ google-vertex",
      run: () =>
        openrouterCall({
          model: "anthropic/claude-opus-5.5",
          provider: "google-vertex",
          text,
          claude: true,
        }),
    },
    {
      name: "openrouter openai/gpt-6.1-terra @ azure",
      run: () =>
        openrouterCall({
          model: "openai/gpt-6.1-terra",
          provider: "azure",
          text,
          claude: false,
        }),
    },
  ];
  const results = new Map<string, CallResult[]>();
  for (let round = 0; round < probeCount; round += 1) {
    for (const target of targets) {
      if (budget.reached()) break;
      const list = results.get(target.name) ?? [];
      try {
        list.push(await target.run());
      } catch (error) {
        process.stdout.write(
          `  ${target.name}: ${error instanceof Error ? error.message : "failed"}\n`
        );
      }
      results.set(target.name, list);
      await pause(200);
    }
  }
  return Object.fromEntries(
    [...results].map(([name, list]) => {
      const ok = list.filter(({ ok: good }) => good);
      const metric = (pick: (row: CallResult) => number | undefined) =>
        ok.flatMap((row) => {
          const value = pick(row);
          return value === undefined ? [] : [value];
        });
      return [
        name,
        {
          n: list.length,
          failed: list.length - ok.length,
          headersMs: shownQuantile(readArm(metric((row) => row.headersMs)).p50),
          firstTokenMs: shownQuantile(
            readArm(metric((row) => row.firstTokenMs)).p50
          ),
          endMs: shownQuantile(readArm(metric((row) => row.totalMs)).p50),
          samplesFirstTokenMs: metric((row) => row.firstTokenMs).map(
            Math.round
          ),
        },
      ];
    })
  );
}

const probed = options["skip-probes"]
  ? undefined
  : (process.stdout.write("probes per provider\n"), await probes());
let reply: ReturnType<typeof summarise> | undefined;
let coordinator: ReturnType<typeof summarise> | undefined;
if (!options["skip-ab"]) {
  process.stdout.write("cached beginning, reply size\n");
  reply = summarise(
    await cacheAb("reply", 3200, 700, {
      cold: rounds,
      breakpoint: rounds,
      implicit: implicitRounds,
    })
  );
  process.stdout.write("cached beginning, coordinator size\n");
  coordinator = summarise(
    await cacheAb("coordinator", 18_000, 2000, {
      cold: coordRounds,
      breakpoint: coordRounds,
    })
  );
}
const report = {
  ranAt: new Date().toISOString(),
  preModelMs: preMs,
  settings:
    "reply route: gpt-6.1-terra, reasoning none, verbosity low, store false, 60 output tokens",
  probes: probed,
  reply,
  coordinator,
  spentUsd: Number(budget.spentUsd().toFixed(4)),
};
const shown = JSON.stringify(report, null, 2);
process.stdout.write(`${shown}\n`);
if (options.json) writeFileSync(options.json, shown);
