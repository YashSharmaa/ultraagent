/**
 * One made-up day of telemetry, money and use, written through the product's own writers and then
 * rolled up and folded by its own jobs (`createObservabilityJobs`: the minute rollup, the KPI fold
 * and the nightly merge), so `pnpm ctl cost`, `economics`, `kpis` and `slo` can be read over a day
 * that looks like one. Twelve people in three markets and three groups, each with turns, tools,
 * jobs and model calls spread over their day, every number drawn from a fixed seed.
 *
 *   SEED_DAY_THROWAWAY=1 DATABASE_URL=postgresql://…@127.0.0.1:…/… SUBJECT_HASH_KEY=… \
 *     tsx scripts/seed-telemetry-day.ts [--day 2026-11-09] [--json out.json]
 *
 * It refuses any database but one on this machine, and only when SEED_DAY_THROWAWAY=1 says it is a
 * throwaway: nothing here is a person, and none of it may land beside people's rows. It prints what
 * it wrote, exactly, so each command's numbers can be held to it.
 */
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import {
  closedListsFor,
  createObservabilityJobs,
} from "@compose/observability";
import controlPlane from "@config/control-plane";
import type { CallUsage } from "@core/ports/common";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import type { Population } from "@core/telemetry/population";
import type { UsageEvent } from "@core/telemetry/usage";
import { db } from "@db";
import { recordCost } from "@db/services/cost";
import type { CostRow } from "@db/services/cost";
import { writeMetricPoints, writeSpans } from "@db/services/telemetry";
import { applyUsage } from "@db/services/usage";
import type { UsageRow } from "@db/services/usage";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { usageIdentityRef, usagePersonRef } from "@shared/identity/usage-ref";

const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const dayMs = 24 * 60 * 60_000;
const yesterday = new Date(Date.now() - dayMs).toISOString().slice(0, 10);
const day = option("day") ?? yesterday;
if (!/^\d{4}-\d{2}-\d{2}$/u.test(day))
  throw new Error("--day takes 2026-11-09.");
const dayStart = Date.parse(`${day}T00:00:00Z`);

const databaseUrl = readEnvironmentVariable("DATABASE_URL") ?? "";
if (
  readEnvironmentVariable("SEED_DAY_THROWAWAY") !== "1" ||
  !/@127\.0\.0\.1:\d+\//u.test(databaseUrl)
) {
  throw new Error(
    "This writes made-up rows: set SEED_DAY_THROWAWAY=1 and point DATABASE_URL at a throwaway Postgres on 127.0.0.1."
  );
}
const subjectKey = readEnvironmentVariable("SUBJECT_HASH_KEY") ?? "";
if (subjectKey === "") throw new Error("Set SUBJECT_HASH_KEY.");

/** A fixed stream of numbers, so the same day comes out every time (mulberry32). */
let state = 20_261_109;
function random() {
  state = (state + 0x6d_2b_79_f5) | 0;
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
}
const between = (low: number, high: number) =>
  Math.round(low + random() * (high - low));
const hex = (length: number) =>
  Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join("");

interface Person {
  readonly telegramId: number;
  readonly market: string;
  readonly population: Population;
  readonly subject: string;
  readonly subjectRef: string;
  readonly personRef: string;
  readonly signedUpToday: boolean;
}

const plan: readonly (readonly [string, Population, number, boolean])[] = [
  ["us", "founder", 2, false],
  ["us", "tester", 2, false],
  ["us", "public", 2, true],
  ["in", "tester", 1, false],
  ["in", "public", 3, true],
  ["au", "tester", 1, false],
  ["au", "public", 1, true],
];
const people: Person[] = plan.flatMap(([market, population, count, fresh]) =>
  Array.from({ length: count }, (_, index) => {
    const telegramId = 7700 + Math.floor(random() * 1_000_000) + index;
    const subject = createHmac("sha256", subjectKey)
      .update(`telegram:${String(telegramId)}`)
      .digest("hex")
      // As the product's own subject hash keeps it (shared/identity/subject-hash.ts).
      .slice(0, 32);
    return {
      telegramId,
      market,
      population,
      subject,
      subjectRef: subject,
      personRef: usagePersonRef(`seed-${String(telegramId)}`),
      signedUpToday: fresh && index === 0,
    };
  })
);

/** What a call cost, as its adapter prices it, or nothing where the adapter has no price. */
function priced(adapter: string, usage: CallUsage) {
  return adapterRegistry.find(({ id }) => id === adapter)?.pricing?.(usage);
}

const spans: SpanRecord[] = [];
const points: MetricPoint[] = [];
const costs: CostRow[] = [];
const usage: UsageRow[] = [];
const samples = new Map<string, number[]>();
const sample = (key: string, value: number) => {
  samples.set(key, [...(samples.get(key) ?? []), value]);
};
const totals = {
  turns: 0,
  failedTurns: 0,
  tasks: 0,
  costMicrosByMarket: new Map<string, number>(),
  unpricedByMarket: new Map<string, number>(),
};

function cost(
  person: Person,
  at: number,
  traceId: string,
  row: {
    readonly port: string;
    readonly adapter: string;
    readonly kind: string;
    readonly work: string;
    readonly usage: CallUsage;
  }
) {
  const micros = priced(row.adapter, row.usage);
  if (micros === undefined) {
    totals.unpricedByMarket.set(
      person.market,
      (totals.unpricedByMarket.get(person.market) ?? 0) + 1
    );
  } else {
    totals.costMicrosByMarket.set(
      person.market,
      (totals.costMicrosByMarket.get(person.market) ?? 0) + micros
    );
  }
  costs.push({
    at,
    traceId,
    subjectRef: person.subjectRef,
    market: person.market,
    port: row.port,
    adapter: row.adapter,
    kind: row.kind,
    model: row.usage.model,
    route: row.usage.route,
    inputTokens: row.usage.inputTokens,
    cachedTokens: row.usage.cachedInputTokens,
    outputTokens: row.usage.outputTokens,
    audioSeconds: row.usage.audioSeconds,
    calls: row.usage.calls ?? 1,
    costMicros: micros,
    unknownReason: micros === undefined ? "no_price" : undefined,
    work: row.work,
    population: person.population,
    personRef: person.personRef,
    cpuSeconds: row.usage.cpuSeconds,
    memoryGbSeconds: row.usage.memoryGbSeconds,
    windowStarts: [dayStart],
  });
}

function note(person: Person, event: UsageEvent) {
  usage.push({
    identityRef: usageIdentityRef(person.subject),
    personRef: person.personRef,
    market: person.market,
    channel: "telegram",
    population: person.population,
    event,
  });
}

for (const person of people) {
  const turns = between(4, 14);
  const signUpAt = dayStart + between(8, 11) * 3_600_000;
  if (person.signedUpToday) {
    note(person, { type: "onboarding", at: signUpAt, mark: "first_bubble" });
    note(person, {
      type: "onboarding",
      at: signUpAt + 40_000,
      mark: "first_ask",
    });
  }
  for (let turn = 0; turn < turns; turn += 1) {
    const at =
      (person.signedUpToday ? signUpAt + 60_000 : dayStart + 7 * 3_600_000) +
      between(0, 13 * 3_600_000);
    const traceId = hex(32);
    const turnSpan = hex(16);
    const voice = random() < 0.2;
    const withTool = !voice && random() < 0.35;
    const failed = random() < 0.04;
    const kind = voice ? "voice" : withTool ? "one_tool" : "tool_free";
    const delivered = voice
      ? between(2600, 4300)
      : withTool
        ? between(3200, 5600)
        : between(1300, 2600);
    totals.turns += 1;
    if (failed) totals.failedTurns += 1;
    note(person, {
      type: "inbound",
      at,
      kind: voice ? "voice" : "text",
      day: new Date(at).toISOString().slice(0, 10),
    });
    note(person, {
      type: "turn",
      at: at + delivered,
      failed,
      bubbles: between(1, 3),
      deliveredMs: delivered,
    });
    note(person, { type: "bubbles", at: at + delivered, count: between(1, 3) });
    const presence = between(80, 260);
    const reaction = between(260, 640);
    points.push(
      {
        name: "presence.latency",
        value: presence,
        labels: { market: person.market },
        at: at + presence,
      },
      {
        name: "reaction.latency",
        value: reaction,
        labels: { market: person.market },
        at: at + reaction,
      },
      {
        name: withTool ? "turn.delivered_beside_tools" : "turn.delivered",
        value: delivered,
        labels: { market: person.market, kind },
        at: at + delivered,
      }
    );
    sample("presence.latency", presence);
    sample("reaction.latency", reaction);
    sample(`delivered:${kind}`, delivered);
    spans.push({
      traceId,
      spanId: turnSpan,
      name: "turn",
      startedAt: at,
      durationMs: delivered,
      outcome: failed ? "failed" : "ok",
      attributes: { market: person.market, channel: "telegram" },
    });
    const inputTokens = between(2500, 9000);
    const cached = Math.floor(inputTokens * random() * 0.7);
    const output = between(60, 420);
    spans.push({
      traceId,
      spanId: hex(16),
      parentSpanId: turnSpan,
      name: "model.call",
      startedAt: at + 120,
      durationMs: Math.max(200, delivered - 400),
      outcome: "ok",
      attributes: {
        market: person.market,
        adapter: "openai",
        model: "gpt-6.1-terra",
        route: "coordinator",
        input_tokens: inputTokens,
        cached_tokens: cached,
        output_tokens: output,
      },
    });
    cost(person, at + 300, traceId, {
      port: "llm",
      adapter: "typesafe",
      kind: "model",
      work: "turn.triage",
      usage: {
        kind: "model",
        state: "finished",
        model: "jev-1",
        route: "triage",
        inputTokens: between(600, 1400),
        outputTokens: between(10, 40),
      },
    });
    cost(person, at + delivered, traceId, {
      port: "llm",
      adapter: "openai",
      kind: "model",
      work: "turn.coordinator",
      usage: {
        kind: "model",
        state: "finished",
        model: "gpt-6.1-terra",
        route: "coordinator",
        inputTokens,
        cachedInputTokens: cached,
        outputTokens: output,
      },
    });
    if (voice) {
      const seconds = between(4, 40);
      cost(person, at + 200, traceId, {
        port: "voice",
        adapter: "openai-transcribe",
        kind: "transcribe",
        work: "turn.coordinator",
        usage: {
          kind: "transcribe",
          state: "finished",
          model: "gpt-transcribe",
          audioSeconds: seconds,
        },
      });
    }
    if (withTool) {
      const tool = random() < 0.6 ? "web_search" : "web_fetch";
      spans.push({
        traceId,
        spanId: hex(16),
        parentSpanId: turnSpan,
        name: "tool.execute",
        startedAt: at + 600,
        durationMs: between(400, 1800),
        outcome: "ok",
        attributes: {
          market: person.market,
          tool_name: tool,
          effect_class: "read",
        },
      });
      note(person, {
        type: "tool",
        at: at + 900,
        family: "search",
        outcome: "ok",
        value: true,
      });
      if (tool === "web_search") {
        cost(person, at + 700, traceId, {
          port: "search",
          adapter: "brave",
          kind: "search",
          work: "turn.coordinator",
          usage: { kind: "search", state: "finished", calls: 1 },
        });
      }
    }
    // Now and then a background job: research or code, with its own silence and its machine.
    if (!failed && random() < 0.18) {
      totals.tasks += 1;
      const code = random() < 0.5;
      const wallMs = between(45_000, 420_000);
      note(person, {
        type: "task",
        at: at + 1000,
        kind: code ? "code" : "research",
        phase: "started",
      });
      note(person, {
        type: "task",
        at: at + 1000 + wallMs,
        kind: code ? "code" : "research",
        phase: "done",
        wallMs,
      });
      const silence = between(20, 75);
      points.push({
        name: "job.silence_seconds",
        value: silence,
        labels: { market: person.market, kind: code ? "code" : "research" },
        at: at + 1000 + wallMs,
      });
      sample("job.silence_seconds", silence);
      cost(person, at + 1000 + wallMs, traceId, {
        port: "llm",
        adapter: "openai",
        kind: "model",
        work: code ? "job.code" : "job.research",
        usage: {
          kind: "model",
          state: "finished",
          model: "gpt-6.1-terra",
          route: "deep",
          inputTokens: between(20_000, 90_000),
          cachedInputTokens: between(5000, 20_000),
          outputTokens: between(800, 4000),
        },
      });
      if (code) {
        const held = Math.round(wallMs / 1000);
        cost(person, at + 1000 + wallMs, traceId, {
          port: "compute",
          adapter: "compute-pod",
          kind: "compute",
          work: "job.code",
          usage: {
            kind: "compute",
            state: "finished",
            cpuSeconds: held,
            memoryGbSeconds: held * 2,
          },
        });
      } else {
        cost(person, at + 1000 + wallMs, traceId, {
          port: "browser",
          adapter: "local-chromium",
          kind: "browser",
          work: "job.research",
          usage: { kind: "browser", state: "finished", calls: 1 },
        });
        note(person, {
          type: "browser",
          at: at + 1000 + wallMs,
          ms: between(20_000, 90_000),
        });
      }
    }
  }
}

/** The exact median, as `pnpm ctl slo`'s p50 should come within 4.5% of (XE15). */
function median(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

await writeSpans(db, spans);
await writeMetricPoints(db, points);
/* oxlint-disable eslint/no-await-in-loop -- Each row through the ledger's own writer, in order. */
for (const row of costs) await recordCost(db, row);
/* oxlint-enable eslint/no-await-in-loop */
const counted = await applyUsage(db, usage);
const jobs = createObservabilityJobs({
  database: db,
  telemetry: { metric: () => undefined },
  lists: closedListsFor({ plane: controlPlane, registry: adapterRegistry }),
  now: Date.now,
});
await jobs.minute();
await jobs.fold();
await jobs.nightly();

const report = {
  day,
  people: people.length,
  byMarket: Object.fromEntries(
    ["us", "in", "au"].map((market) => [
      market,
      {
        people: people.filter((person) => person.market === market).length,
        byPopulation: Object.fromEntries(
          ["founder", "tester", "public"].map((population) => [
            population,
            people.filter(
              (person) =>
                person.market === market && person.population === population
            ).length,
          ])
        ),
        costMicros: totals.costMicrosByMarket.get(market) ?? 0,
        unpricedCalls: totals.unpricedByMarket.get(market) ?? 0,
      },
    ])
  ),
  signedUpToday: people.filter((person) => person.signedUpToday).length,
  turns: totals.turns,
  failedTurns: totals.failedTurns,
  tasks: totals.tasks,
  rows: {
    spans: spans.length,
    points: points.length,
    costs: costs.length,
    usageEvents: usage.length,
    usageCounted: counted,
  },
  medians: Object.fromEntries(
    [...samples].map(([key, values]) => [
      key,
      { p50: median(values), n: values.length },
    ])
  ),
};
console.log(JSON.stringify(report, null, 2));
const out = option("json");
if (out !== undefined) writeFileSync(out, JSON.stringify(report, null, 2));
process.exit(0);
