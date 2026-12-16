/**
 * The stress report's sums and its printing, on made-up readings, and that it can hold no content:
 * no query reads a column with words in it, and nothing printed names a person or a hash. Against
 * a real Postgres it runs inside `pnpm stress:run`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildReport,
  bytesOf,
  formatReport,
  parseDockerStats,
  parseSamples,
  readTelemetry,
  spreadOf,
} from "../report";
import type { Query, Sample, TelemetryReading } from "../report";

const megabyte = 1024 * 1024;
const since = Date.parse("2026-11-07T10:00:00Z");
const until = since + 20 * 60_000;

const telemetry: TelemetryReading = {
  people: [
    {
      subjectRef: "hash-of-person-a-never-printed",
      inputTokens: 40_000,
      cachedTokens: 30_000,
      outputTokens: 2000,
      reasoningTokens: 500,
      costMicros: 12_000,
      unpricedCalls: 0,
      calls: 60,
      turns: 20,
    },
    {
      subjectRef: "hash-of-person-b-never-printed",
      inputTokens: 80_000,
      cachedTokens: 50_000,
      outputTokens: 4000,
      reasoningTokens: 900,
      costMicros: 30_000,
      unpricedCalls: 1,
      calls: 90,
      turns: 30,
    },
  ],
  turnCosts: [
    { tokens: 2000, costMicros: 500 },
    { tokens: 3000, costMicros: 900 },
    { tokens: 2500, costMicros: 700 },
  ],
  messagesIn: 50,
  messagesOut: 70,
  turns: [
    { stages: { webhook: 0, typing: 40, delivered: 1800 } },
    { stages: { webhook: 0, typing: 60, delivered: 2400 } },
    { stages: { webhook: 0 } },
  ],
  metrics: [
    { name: "turn.delivered", kind: "tool_free", value: 1700 },
    { name: "turn.delivered", kind: "tool_free", value: 2100 },
  ],
  database: {
    kind: "database",
    at: until,
    bytes: 20 * megabyte,
    tables: {
      conversation_messages: 600_000,
      cost_ledger: 300_000,
      audit_events: 100_000,
    },
    people: 2,
  },
};

const samples: Sample[] = [
  {
    kind: "database",
    at: since,
    bytes: 18 * megabyte,
    tables: {
      conversation_messages: 100_000,
      cost_ledger: 100_000,
      audit_events: 100_000,
    },
    people: 0,
  },
  {
    kind: "process",
    at: since,
    group: "server",
    processes: 1,
    memoryBytes: 300 * megabyte,
    cpuPercent: 12,
  },
  {
    kind: "process",
    at: since + 5000,
    group: "server",
    processes: 1,
    memoryBytes: 320 * megabyte,
    cpuPercent: 30,
  },
  {
    kind: "process",
    at: since,
    group: "chromium",
    processes: 12,
    memoryBytes: 500 * megabyte,
    cpuPercent: 8,
  },
  {
    kind: "supervisor",
    at: since + 5000,
    browsers: 2,
    processes: 12,
    memoryBytes: 480 * megabyte,
    largestBrowserBytes: 260 * megabyte,
    cpuPercent: 5,
    killed: { memory: 0, cpu: 0, orphan: 0 },
  },
  {
    kind: "exchange",
    at: since,
    person: 1,
    replyMs: 1900,
    typingMs: 120,
    status: 200,
    closing: false,
  },
  {
    kind: "exchange",
    at: since,
    person: 2,
    replyMs: null,
    typingMs: null,
    status: 200,
    closing: false,
  },
  // "ok thanks", answered with a reaction: not a miss.
  {
    kind: "exchange",
    at: since,
    person: 2,
    replyMs: null,
    typingMs: null,
    status: 200,
    closing: true,
  },
  { kind: "browser", at: since, person: 1, step: "observe", ms: 140, ok: true },
  {
    kind: "browser",
    at: since,
    person: 2,
    step: "observe",
    ms: 220,
    ok: false,
  },
];

describe("the stress report", () => {
  it("sums cost per person and per message, latency, resources, browsers and database growth", () => {
    const report = buildReport({ since, until, telemetry, samples });
    expect(report.cost).toMatchObject({
      people: 2,
      usd: 0.042,
      messagesIn: 50,
      usdPerMessageIn: 0.042 / 50,
      unpricedCalls: 1,
    });
    // The dearest first, by number, never by who.
    expect(
      report.cost.perPerson.map((one) => [one.person, one.usd, one.turns])
    ).toEqual([
      [1, 0.03, 30],
      [2, 0.012, 20],
    ]);
    expect(report.cost.perTurnUsd).toMatchObject({
      n: 3,
      p50: 0.0007,
      max: 0.0009,
    });
    expect(report.latency.fromWebhookMs.delivered).toMatchObject({
      n: 2,
      p50: 1800,
      max: 2400,
    });
    expect(report.latency.phoneReplyMs).toMatchObject({ n: 1, p50: 1900 });
    expect(report.latency.unanswered).toBe(1);
    expect(report.latency).toMatchObject({
      asked: 2,
      sent: 3,
      closingAnswered: 0,
    });
    expect(report.latency.metrics["turn.delivered tool_free"]).toMatchObject({
      n: 2,
    });
    expect(report.resources.server?.memoryMb).toMatchObject({ max: 320 });
    expect(report.browsers.supervisor).toMatchObject({
      browsersMax: 2,
      killed: { memory: 0 },
    });
    expect(report.browsers.steps.observe).toMatchObject({ failed: 1 });
    expect(report.database).toMatchObject({ newPeople: 2, perPersonKb: 1024 });
    expect(report.database.largestGrowth[0]).toEqual({
      table: "conversation_messages",
      kb: 488,
    });
  });

  it("prints numbers, and no hash, no person's name and no words", () => {
    const printed = formatReport(
      buildReport({ since, until, telemetry, samples })
    );
    expect(printed).not.toContain("never-printed");
    expect(printed).toContain("person 1: $0.030, 30 turns");
    expect(printed).toContain("webhook to delivered: p50 1800 ms");
    expect(printed).toContain("killed 0 for memory");
    expect(printed).toContain("1024 KB a person");
  });

  it("says when there is nothing, rather than a made-up zero", () => {
    const empty = buildReport({
      since,
      until,
      telemetry: {
        ...telemetry,
        people: [],
        turnCosts: [],
        messagesIn: 0,
        turns: [],
        metrics: [],
      },
      samples: [],
    });
    expect(empty.cost.usdPerMessageIn).toBeUndefined();
    expect(formatReport(empty)).toContain("per turn: no data");
    expect(formatReport(empty)).toContain("no supervisor samples");
    expect(empty.database.baseline).toBe(false);
    expect(formatReport(empty)).toContain("no growth");
  });

  it("reads samples a run wrote, leaving out a line it does not know", () => {
    const lines = [
      JSON.stringify(samples[1]),
      JSON.stringify({ kind: "something-new", at: 1 }),
      "",
      JSON.stringify(samples[5]),
    ].join("\n");
    expect(parseSamples(lines).map((one) => one.kind)).toEqual([
      "process",
      "exchange",
    ]);
  });

  it("reads docker stats, as a host with Docker prints them", () => {
    expect(bytesOf("512.5MiB")).toBe(512.5 * megabyte);
    expect(bytesOf("1GiB")).toBe(1024 * megabyte);
    expect(bytesOf("2kB")).toBe(2000);
    expect(
      parseDockerStats(
        [
          '{"Name":"agent-agent-1","CPUPerc":"12.50%","MemUsage":"312.4MiB / 512MiB","MemPerc":"61.02%","PIDs":"23"}',
          '{"Name":"agent-browser-1","CPUPerc":"80.00%","MemUsage":"900MiB / 1GiB","PIDs":"301"}',
          "not json",
        ].join("\n")
      )
    ).toEqual([
      {
        service: "agent",
        container: "agent-agent-1",
        cpuPercent: 12.5,
        memoryBytes: 312.4 * megabyte,
        limitBytes: 512 * megabyte,
        pids: 23,
      },
      {
        service: "browser",
        container: "agent-browser-1",
        cpuPercent: 80,
        memoryBytes: 900 * megabyte,
        limitBytes: 1024 * megabyte,
        pids: 301,
      },
    ]);
  });

  it("takes percentiles from what there is", () => {
    expect(spreadOf([5, 1, 3, 2, 4])).toEqual({
      n: 5,
      p50: 3,
      p95: 5,
      max: 5,
      mean: 3,
    });
    expect(spreadOf([Number.NaN])).toMatchObject({ n: 0, p50: undefined });
  });

  it("asks Postgres for no column with words in it, only counts, sums, stage times and sizes", async () => {
    const asked: string[] = [];
    const client: Query = {
      query: (text) => {
        asked.push(text);
        if (text.includes("pg_database_size"))
          return Promise.resolve({ rows: [{ bytes: "100" }] });
        if (text.includes("count(*) as n from conversations"))
          return Promise.resolve({ rows: [{ n: "0" }] });
        return Promise.resolve({ rows: [] });
      },
    };
    const reading = await readTelemetry(client, { since, until });
    expect(reading.messagesIn).toBe(0);
    const source = readFileSync("scripts/stress/report.ts", "utf8");
    for (const words of ["body", "text", "content", "caption", "summary"]) {
      for (const query of asked) {
        expect(query).not.toMatch(new RegExp(`\\b${words}\\b`, "u"));
      }
    }
    // The only mention of the messages table is a count by direction.
    expect(source.match(/from conversation_messages/gu)).toHaveLength(1);
  });
});
