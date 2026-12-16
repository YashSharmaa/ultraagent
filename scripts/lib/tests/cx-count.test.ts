/**
 * CX-COUNT's estimators (decision IN13) on made-up rows, on real SQL with the tree's schema, in a
 * read-only transaction as the script runs them: warm and cold calls, cached and written tokens,
 * the gaps between one subject's calls, the tries by attempt, the compactions by outcome, and the
 * spans that carry the round's new fields. Every label a query returns is one of our own codes.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import { costLedger, telemetrySpans } from "@db/schema/audit";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { cxCountQueries } from "../cx-count";

const pglite = new PGlite();
const database = drizzle(pglite);
const now = Date.now();
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000);

beforeAll(async () => {
  await applyTreeSchema(pglite, database);
  const call = (
    minutes: number,
    route: string,
    cached: number,
    written: number,
    attempt = "first"
  ) => ({
    at: minutesAgo(minutes),
    traceId: "a".repeat(32),
    subjectRef: "b".repeat(32),
    market: "in",
    port: "llm",
    adapter: "openai",
    kind: "model",
    route,
    attempt,
    inputTokens: 1000,
    cachedTokens: cached,
    cacheWriteTokens: written,
    costMicros: 100,
  });
  await database
    .insert(costLedger)
    .values([
      call(40, "coordinator", 0, 900),
      call(39, "coordinator", 800, 0),
      call(10, "coordinator", 700, 0, "sentinel"),
      call(9, "reply", 0, 0),
    ]);
  await database.insert(telemetrySpans).values([
    {
      traceId: "c".repeat(32),
      spanId: "d".repeat(16),
      name: "compaction.run",
      startedAt: minutesAgo(5),
      durationMs: 4500,
      outcome: "ok",
      attributes: { market: "in", route: "chat" },
    },
    {
      traceId: "c".repeat(32),
      spanId: "e".repeat(16),
      name: "model.call",
      startedAt: minutesAgo(5),
      durationMs: 900,
      outcome: "ok",
      attributes: { route: "reply", fixed_tokens: 55_556 },
    },
  ]);
});

afterAll(async () => {
  await pglite.close();
});

async function read(sql: string) {
  await pglite.exec("BEGIN READ ONLY");
  try {
    const result = await pglite.query(sql);
    // Each row is a code of ours and its counts.
    return z.array(jsonObjectSchema).parse(result.rows);
  } finally {
    await pglite.exec("ROLLBACK");
  }
}

describe("CX-COUNT's estimators", () => {
  const queries = cxCountQueries(7);

  it("count warm calls, cached and written tokens by route", async () => {
    const rows = await read(queries.route);
    expect(rows.find((row) => row.code === "coordinator")).toMatchObject({
      calls: 3,
      warm_calls: 2,
      cached_tokens: 1500,
      cache_write_tokens: 900,
      calls_with_writes: 1,
    });
    expect(rows.find((row) => row.code === "reply")).toMatchObject({
      calls: 1,
      warm_calls: 0,
    });
  });

  it("count the cold first call of a trace on each route", async () => {
    const rows = await read(queries.firstCall);
    expect(rows.find((row) => row.code === "coordinator")).toMatchObject({
      first_calls: 1,
      cold_first_calls: 1,
    });
  });

  it("count the gaps between one subject's calls, never reading who", async () => {
    const rows = await read(queries.gaps);
    expect(rows.find((row) => row.code === "coordinator")).toMatchObject({
      lt_1m: 0,
      m1_5: 1,
      m5_30: 1,
    });
  });

  it("count tries by attempt, compactions by outcome, and the spans with the new fields", async () => {
    const attempts = await read(queries.attempt);
    expect(attempts.find((row) => row.code === "sentinel")).toMatchObject({
      calls: 1,
    });
    const compactions = await read(queries.compaction);
    expect(compactions.find((row) => row.code === "ok")).toMatchObject({
      runs: 1,
      duration_ms: 4500,
    });
    const fields = await read(queries.spanFields);
    expect(fields.find((row) => row.code === "fixed_tokens")).toMatchObject({
      spans: 1,
      carrying: 1,
    });
    expect(
      fields.find((row) => row.code === "tools_fingerprint")
    ).toMatchObject({ carrying: 0 });
  });

  it("returns only our own codes as labels", async () => {
    for (const sql of Object.values(queries)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One read-only transaction at a time.
      const rows = await read(sql);
      for (const row of rows) {
        expect(z.string().parse(row.code)).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/u);
      }
    }
  });
});
