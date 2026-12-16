/**
 * The beta-gate round's counters (consolidated plan 7.2; decisions IN12 to IN16). Every name is on
 * the port and closed at the hub, at the rollups and in the operator API; a word in a code's place
 * is dropped and counted, and the database refuses one itself, on a point, on a span and on a
 * turn's tool counts. The tool counts are proved on a scripted turn: one valid call, one with input
 * that is not JSON, one that names a tool nobody offered, one parked result, two families. Made-up
 * values only, on real SQL (PGlite) with the tree's schema.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { usageTools } from "@config/usage";
import {
  checkCode,
  neverServedMetrics,
  servedMetrics,
  unweighedMetrics,
} from "@app/ops/api/v1/answers/codes";
import { closedListsFor } from "@compose/observability";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { usageFamilies, usageToolOf } from "@core/control-plane/usage";
import { metricNames, spanAttributeNames } from "@core/ports/telemetry";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import {
  closeCounterLabels,
  closeCounterSpan,
  counterDayCountNames,
  counterLabelList,
  counterPointNames,
  isCounterDayCount,
  pageTextBucketOf,
  toolListFingerprint,
  toolOutputBucketOf,
} from "@core/telemetry/counters";
import {
  familiesOfMask,
  familyCountOf,
  toolCallFaultOf,
  turnToolCountsOf,
} from "@core/telemetry/turn-tools";
import type { ToolCallFault } from "@core/telemetry/turn-tools";
import { telemetryPoints, telemetrySpans } from "@db/schema/audit";
import { user } from "@db/schema/auth";
import { conversations, turnToolCounts } from "@db/schema/messaging";
import {
  countTurnToolFault,
  openConversationTurn,
  readTurnToolCounts,
  recordTurnToolCounts,
} from "@db/services/messaging";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { refusal } from "@tests/observability/fixtures";

const planted = "hello";

function capturing() {
  const points: MetricPoint[] = [];
  const spans: SpanRecord[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: () => Promise.reject(new Error("no host")),
    readEnv: () => undefined,
    onObservabilityError: () => undefined,
    telemetrySink: {
      writeSpans: (written) => {
        spans.push(...written);
        return Promise.resolve();
      },
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  return { composition, points, spans };
}

/** A tool's family, from the usage table, as the turn's row reads it. */
function familyOf(tool: string) {
  return usageToolOf(usageTools, tool)?.family;
}

const counted = (points: readonly MetricPoint[], name: string) =>
  points
    .filter((point) => point.name === name)
    .reduce((sum, point) => sum + point.value, 0);

describe("the names", () => {
  it("are every point on the port, and no day count is a name a point can carry", () => {
    for (const name of counterPointNames) {
      expect(metricNames).toContain(name);
    }
    const onPort = new Set<string>(metricNames);
    const points = new Set<string>(counterPointNames);
    for (const name of counterDayCountNames) {
      expect(onPort.has(name) && !points.has(name)).toBe(false);
    }
    expect(metricNames).not.toContain("memory.capture");
    expect(metricNames).not.toContain("memory.consent");
    expect(metricNames).not.toContain("memory.health");
    expect(isCounterDayCount("memory.merge", "refused_health")).toBe(true);
    expect(isCounterDayCount("memory.merge", "accepted")).toBe(false);
    for (const attribute of [
      "cache_write_tokens",
      "fixed_tokens",
      "unsent_tool_tokens",
      "tools_fingerprint",
      "text_bucket",
    ]) {
      expect(spanAttributeNames).toContain(attribute);
    }
  });

  it("are each weighed by the operator API, the danger reading and a forget held back", () => {
    expect(unweighedMetrics()).toEqual([]);
    for (const name of ["crisis.read", "crisis.tool_first", "forget.rows"]) {
      expect(neverServedMetrics.has(name)).toBe(true);
      expect(servedMetrics).not.toContain(name);
    }
    expect(servedMetrics).toContain("turn.tools");
    expect(servedMetrics).toContain("browser.run");
    expect(checkCode("outcome", "ceiling")).toEqual({ shown: "ceiling" });
    expect(checkCode("route", "trap")).toEqual({ shown: "trap" });
  });
});

describe("closing a point", () => {
  it("keeps a code on its list and the plane's codes, and drops a word or a label it may not carry", () => {
    const closed = closeCounterLabels("turn.tools", {
      market: "us",
      population: "founder",
      kind: "invalid_input",
      route: "coordinator",
    });
    expect(closed).toEqual({
      clean: {
        market: "us",
        population: "founder",
        kind: "invalid_input",
        route: "coordinator",
      },
      notAllowed: 0,
      offList: 0,
    });
    const word = closeCounterLabels("turn.tools", {
      market: "us",
      kind: planted,
      surface: "chat",
    });
    expect(word).toEqual({
      clean: { market: "us" },
      notAllowed: 1,
      offList: 1,
    });
    // A name outside the round is left to its own lists.
    expect(closeCounterLabels("turn.ttft", { kind: planted }).offList).toBe(0);
  });

  it("drops it at the hub and counts it, so a word never reaches a row", async () => {
    const { composition, points } = capturing();
    composition.telemetry.metric("browser.run", 1, {
      market: "us",
      outcome: planted,
      stage: "review",
    });
    composition.telemetry.metric("memory.merge", 1, {
      market: "in",
      result: "refused_health",
    });
    await composition.flushObservability();
    const runs = points.filter((point) => point.name === "browser.run");
    expect(runs.map((point) => point.labels)).toEqual([
      { market: "us", stage: "review" },
    ]);
    // A health refusal is a day count, never a point's code.
    const merges = points.filter((point) => point.name === "memory.merge");
    expect(merges.map((point) => point.labels)).toEqual([{ market: "in" }]);
    expect(counted(points, "telemetry.content_canary")).toBe(2);
    expect(JSON.stringify(points)).not.toContain(planted);
  });

  it("is held to the same lists at the rollup", () => {
    const lists = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
    });
    expect(lists.label("turn.tools", "kind")?.has("parked")).toBe(true);
    expect(lists.label("turn.tools", "kind")?.has(planted)).toBe(false);
    expect(lists.label("turn.tools", "surface")?.has("chat")).toBe(false);
    expect(lists.label("routine.held", "outcome")?.has("ceiling")).toBe(true);
    expect(lists.label("task.calls", "route")?.has("browserWorker")).toBe(true);
    // The plane's own lists stand behind a market, a channel and an adapter.
    expect(lists.label("turn.route", "channel")?.has("telegram")).toBe(true);
    expect(lists.label("browser.seconds", "class")?.has("job")).toBe(true);
    expect(counterLabelList("turn.ttft", "kind")).toBeUndefined();
  });
});

describe("closing a span", () => {
  it("keeps a call's counts and fingerprint on model.call only, and a page read's bucket on page.read", () => {
    const fingerprint = toolListFingerprint(["web_search", "web_fetch"]);
    expect(fingerprint).toMatch(/^[0-9a-f]{8}$/u);
    expect(toolListFingerprint(["web_fetch", "web_search", "web_fetch"])).toBe(
      fingerprint
    );
    expect(toolListFingerprint(["web_search"])).not.toBe(fingerprint);
    expect(
      closeCounterSpan("model.call", {
        cache_write_tokens: 4096,
        fixed_tokens: 55_600,
        tools_fingerprint: fingerprint,
        route: "coordinator",
      })
    ).toEqual({
      clean: {
        cache_write_tokens: 4096,
        fixed_tokens: 55_600,
        tools_fingerprint: fingerprint,
        route: "coordinator",
      },
      notAllowed: 0,
      offList: 0,
    });
    expect(
      closeCounterSpan("model.call", {
        tools_fingerprint: planted,
        fixed_tokens: -1,
        text_bucket: "le_4k",
      })
    ).toEqual({ clean: {}, notAllowed: 1, offList: 2 });
    expect(closeCounterSpan("page.read", { text_bucket: "gt_24k" })).toEqual({
      clean: { text_bucket: "gt_24k" },
      notAllowed: 0,
      offList: 0,
    });
  });

  it("drops one at the hub and counts it", async () => {
    const { composition, points, spans } = capturing();
    composition.telemetry.span({
      traceId: "c".repeat(32),
      name: "model.call",
      startedAt: Date.now(),
      durationMs: 5,
      outcome: "ok",
      attributes: { tools_fingerprint: planted, cache_write_tokens: 12 },
    });
    await composition.flushObservability();
    expect(spans.map((span) => span.attributes)).toEqual([
      { cache_write_tokens: 12 },
    ]);
    expect(counted(points, "telemetry.content_canary")).toBe(1);
  });

  it("buckets lengths the way the rows read them", () => {
    expect(toolOutputBucketOf(24_000)).toBe("le_24k");
    expect(toolOutputBucketOf(24_001)).toBe("le_31k");
    expect(toolOutputBucketOf(31_001)).toBe("gt_31k");
    expect(pageTextBucketOf(4000)).toBe("le_4k");
    expect(pageTextBucketOf(12_001)).toBe("le_24k");
  });
});

describe("a turn's tool counts, on a scripted turn", () => {
  const offered = new Map<string, unknown>([
    [
      "web_search",
      {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string" } },
        additionalProperties: false,
      },
    ],
    [
      "calendar-list-events",
      {
        type: "object",
        properties: { days: { type: "integer" } },
      },
    ],
    ["gmail-search", { type: "object", properties: {} }],
  ]);
  // What the route model's stream carried: tool-call parts, as the vendor wrote them.
  const stream = [
    { toolName: "web_search", input: '{"query":"trains to Pune"}' },
    { toolName: "calendar-list-events", input: '{"days": 3}' },
    { toolName: "calendar-list-events", input: '{"days": ' },
    { toolName: "book_it_now", input: "{}" },
  ];

  it("names each bad call by its fault, never by what it said", () => {
    expect(stream.map((part) => toolCallFaultOf(part, offered))).toEqual([
      undefined,
      undefined,
      "invalid_input",
      "unknown_name",
    ]);
    // Input that is JSON but does not fit the schema is invalid too, as the AI SDK reads it.
    expect(
      toolCallFaultOf({ toolName: "web_search", input: { query: 3 } }, offered)
    ).toBe("invalid_input");
    expect(
      toolCallFaultOf({ toolName: "web_search", input: "{}" }, offered)
    ).toBe("invalid_input");
    expect(
      toolCallFaultOf(
        { toolName: "web_search", input: '{"query":"x","extra":1}' },
        offered
      )
    ).toBe("invalid_input");
    expect(
      toolCallFaultOf({ toolName: "gmail-search", input: "" }, offered)
    ).toBe(undefined);
  });

  const pglite = new PGlite();
  const database = drizzle(pglite);
  const turnKey = "turn-tools-1";

  beforeAll(async () => {
    await applyTreeSchema(pglite, database);
    await database.insert(user).values({
      id: "user-tools",
      name: "Made Up",
      email: "made.up@example.com",
    });
    const [conversation] = await database
      .insert(conversations)
      .values({
        channel: "telegram",
        providerConversationId: "chat-tools",
        userId: "user-tools",
        market: "us",
      })
      .returning({ id: conversations.id });
    await openConversationTurn(database, {
      turnKey,
      conversationId: conversation?.id ?? "",
      market: "us",
      stages: {},
      tags: {},
    });
  });

  afterAll(async () => {
    await pglite.close();
  });

  it("keeps exactly those counts on the turn's row: one invalid, one unknown, one parked, two families", async () => {
    const faults = stream
      .map((part) => toolCallFaultOf(part, offered))
      .filter((fault): fault is ToolCallFault => fault !== undefined);
    // Counted as the stream sees them, before the turn ends, two at once.
    await Promise.all(
      faults.map((fault) => countTurnToolFault(database, turnKey, fault))
    );
    const counts = turnToolCountsOf({
      path: "coordinator",
      offered: [...offered.keys()],
      called: ["web_search", "calendar-list-events"],
      familyOf,
      families: usageFamilies,
      modelCalls: 3,
      parkedSizes: [41_000],
      connections: "google",
    });
    await recordTurnToolCounts(database, turnKey, counts);
    const row = await readTurnToolCounts(database, turnKey);
    expect(row).toMatchObject({
      path: "coordinator",
      modelCalls: 3,
      toolCalls: 2,
      invalidInput: 1,
      unknownName: 1,
      parked: 1,
      largestResult: "lt_64k",
      connections: "google",
    });
    expect(familyCountOf(row?.familiesCalled ?? 0)).toBe(2);
    expect(familiesOfMask(row?.familiesCalled ?? 0, usageFamilies)).toEqual([
      "lookup",
      "calendar",
    ]);
    expect(familiesOfMask(row?.familiesOffered ?? 0, usageFamilies)).toEqual([
      "lookup",
      "mail",
      "calendar",
    ]);
  });

  it("is refused by the database with a word in a code's place", async () => {
    expect(
      await refusal(
        database
          .update(turnToolCounts)
          .set({ path: planted })
          .where(eq(turnToolCounts.turnKey, turnKey))
      )
    ).toMatch(/violates check constraint/u);
    expect(
      await refusal(
        database
          .update(turnToolCounts)
          .set({ connections: "my own words" })
          .where(eq(turnToolCounts.turnKey, turnKey))
      )
    ).toMatch(/violates check constraint/u);
    expect(
      await refusal(
        database
          .update(turnToolCounts)
          .set({ invalidInput: -1 })
          .where(eq(turnToolCounts.turnKey, turnKey))
      )
    ).toMatch(/violates check constraint/u);
  });

  it("goes with its turn", async () => {
    await pglite.exec(
      `DELETE FROM conversation_turns WHERE turn_key = '${turnKey}'`
    );
    expect(await readTurnToolCounts(database, turnKey)).toBeUndefined();
  });

  it("refuses a sentence in any telemetry label or span attribute, at the database (IN14)", async () => {
    expect(
      await refusal(
        database.insert(telemetryPoints).values({
          name: "turn.tools",
          value: 1,
          labels: { kind: "my dog died this morning" },
          at: new Date(),
        })
      )
    ).toMatch(/violates check constraint/u);
    expect(
      await refusal(
        database.insert(telemetrySpans).values({
          traceId: "d".repeat(32),
          spanId: "e".repeat(16),
          name: "model.call",
          startedAt: new Date(),
          durationMs: 1,
          outcome: "ok",
          attributes: { route: "two words", input_tokens: 4 },
        })
      )
    ).toMatch(/violates check constraint/u);
    // A code, a number and a flag are what they are for.
    await database.insert(telemetrySpans).values({
      traceId: "d".repeat(32),
      spanId: "f".repeat(16),
      name: "model.call",
      startedAt: new Date(),
      durationMs: 1,
      outcome: "ok",
      attributes: { route: "reply", input_tokens: 4, cost_unknown: true },
    });
    await database.insert(telemetryPoints).values({
      name: "turn.tools",
      value: 1,
      labels: { kind: "calls", market: "us" },
      at: new Date(),
    });
  });
});
