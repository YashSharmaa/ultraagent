/**
 * The operator API on real SQL (PGlite with the tree's schema), through its real routes: the door,
 * the ledger before every read, the closed lists, small-cell suppression and the answers' shapes
 * (requirements R10, R11 and R18, as far as one process can show them). The only boundaries
 * faked are which database `@db` is, which pool a role reads through, and the running plane, so a
 * market can stand at `beta` in a test. `scripts/e2e-ops.ts` runs the same routes on a real server.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane, MarketStatus } from "@core/control-plane/types";
import {
  auditEvents,
  costLedger,
  costSpendWindows,
  telemetryPoints,
  telemetrySpans,
} from "@db/schema/audit";
import { opsAlertStates } from "@db/schema/alerts";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import type * as Ladder from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import type * as Ledger from "@db/services/audit/ledger";
import { answerSchemas, envelopeSchema } from "../answers/schemas";
import { z } from "zod";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "operator-token-for-a-test-0123456789";
const subject = "ab".repeat(16);
const traceId = "c".repeat(32);

interface Wiring {
  standing: MarketStatus;
  readers: string[];
  failLedger: boolean;
}

const wiring = vi.hoisted((): Wiring => ({
  standing: "internal",
  readers: [],
  failLedger: false,
}));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("@app/ops/_lib/pool", () => ({
  readAs: async <T>(
    reader: string,
    read: (database: typeof testDb) => Promise<T>
  ) => {
    wiring.readers.push(reader);
    return read(testDb);
  },
}));
vi.mock("@app/_lib/running-plane", () => ({
  readRunningPlane: (now: number) => {
    const us = controlPlane.markets.us;
    if (!us) throw new Error("The plane has no us market.");
    const plane: ControlPlane = {
      ...controlPlane,
      markets: {
        ...controlPlane.markets,
        us: { ...us, status: wiring.standing },
      },
    };
    return Promise.resolve({
      plane,
      now,
      signoffs: [],
      rejected: [],
      unreadable: false,
    });
  },
}));
vi.mock("@core/compliance/ladder", async (original) => ({
  ...(await original<typeof Ladder>()),
  marketStanding: (_world: LadderWorld, market: string) => ({
    status: market === "us" ? wiring.standing : "waitlist",
    heldBecause: undefined,
  }),
}));
vi.mock("@db/services/audit/ledger", async (original) => {
  const real = await original<typeof Ledger>();
  return {
    ...real,
    appendAuditEvent: (...args: Parameters<typeof real.appendAuditEvent>) =>
      wiring.failLedger
        ? Promise.reject(new Error("ledger down"))
        : real.appendAuditEvent(...args),
  };
});

const routes = {
  meta: await import("../meta/route"),
  overview: await import("../overview/route"),
  series: await import("../series/route"),
  "spans/series": await import("../spans/series/route"),
  "spans/breakdown": await import("../spans/breakdown/route"),
  models: await import("../models/route"),
  tools: await import("../tools/route"),
  vendors: await import("../vendors/route"),
  cost: await import("../cost/route"),
  traffic: await import("../traffic/route"),
  resources: await import("../resources/route"),
  slo: await import("../slo/route"),
  counters: await import("../counters/route"),
  alerts: await import("../alerts/route"),
  traces: await import("../traces/route"),
  kpis: await import("../kpis/route"),
  "kpis/catalogue": await import("../kpis/catalogue/route"),
  cohorts: await import("../cohorts/route"),
  funnels: await import("../funnels/route"),
} as const;
const traceRoute = await import("../traces/[id]/route");
const schemaRoute = await import("../schema.json/route");

let cookie = "";
const now = Date.now();

function asked(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("cookie") && cookie !== "") {
    headers.set("cookie", `ops_session=${cookie}`);
  }
  return new Request(`https://example.com/ops/api/v1${path}`, {
    ...init,
    headers,
  });
}

const alphabetical = (left: string, right: string) => left.localeCompare(right);

/** What `/schema.json` holds: one JSON Schema per answer, by its name. */
const schemaAnswer = z.looseObject({
  data: z.strictObject({
    title: z.string(),
    endpoints: z.record(z.string(), z.looseObject({})),
  }),
});

const routeNames = [
  "meta",
  "overview",
  "series",
  "spans/series",
  "spans/breakdown",
  "models",
  "tools",
  "vendors",
  "cost",
  "traffic",
  "resources",
  "slo",
  "counters",
  "alerts",
  "traces",
  "kpis",
  "kpis/catalogue",
  "cohorts",
  "funnels",
] as const satisfies readonly (keyof typeof routes)[];

/** The query each endpoint is asked with, for the shape check. */
const queries: Readonly<Record<keyof typeof routes, string>> = {
  meta: "",
  overview: "?window=24h",
  series: "?name=turn.delivered&window=24h&step=hour&by=market",
  "spans/series": "?name=tool.execute&window=24h&by=tool_name",
  "spans/breakdown": "?name=tool.execute,subagent.run&by=tool_name,outcome",
  models: "?window=24h",
  tools: "?window=24h",
  vendors: "?window=24h",
  cost: "?by=adapter&window=7d",
  traffic: "?window=24h",
  resources: "?window=24h",
  slo: "?window=24h",
  counters: "?window=24h",
  alerts: "?window=7d",
  traces: "",
  kpis: "",
  "kpis/catalogue": "",
  cohorts: "",
  funnels: "?window=30d",
};

async function rowsOf(type: "operator.audit_read" | "operator.trace_read") {
  return testDb.select().from(auditEvents).where(eq(auditEvents.type, type));
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
  const at = new Date(now - 10 * 60_000);
  await testDb.insert(telemetrySpans).values([
    {
      traceId,
      spanId: "1".repeat(16),
      name: "turn",
      startedAt: at,
      durationMs: 1800,
      outcome: "ok",
      attributes: { market: "us", population: "founder" },
    },
    {
      traceId,
      spanId: "2".repeat(16),
      parentSpanId: "1".repeat(16),
      name: "tool.execute",
      startedAt: at,
      durationMs: 300,
      outcome: "ok",
      attributes: {
        market: "us",
        tool_name: "web_search",
        effect_class: "read",
        population: "founder",
      },
    },
    {
      traceId,
      spanId: "3".repeat(16),
      parentSpanId: "1".repeat(16),
      name: "tool.execute",
      startedAt: at,
      durationMs: 300,
      outcome: "failed",
      // One word under a name with its own list: it reads as a code, so only the list stops it.
      attributes: {
        market: "us",
        tool_name: "PLANTEDONEWORD",
        population: "founder",
      },
    },
    {
      traceId,
      spanId: "4".repeat(16),
      parentSpanId: "1".repeat(16),
      name: "model.call",
      startedAt: at,
      durationMs: 900,
      outcome: "ok",
      attributes: {
        market: "us",
        adapter: "openai",
        model: "planted-model-name",
        ttft_ms: 400,
        population: "founder",
      },
    },
  ]);
  await testDb.insert(telemetryPoints).values([
    {
      name: "turn.delivered",
      value: 1800,
      labels: { market: "us", kind: "tool_free" },
      at,
    },
    {
      name: "vendor.refusals",
      value: 1,
      labels: { adapter: "openai", error_tag: "status_404" },
      at,
    },
    {
      name: "resource.memory_bytes",
      value: 200_000_000,
      labels: { class: "agent", instance: "agent-1" },
      at: new Date(now - 60_000),
    },
  ]);
  await testDb.insert(costLedger).values([
    {
      at,
      traceId,
      subjectRef: subject,
      market: "us",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: "planted-model-name",
      route: "reply",
      attempt: "first",
      work: "turn.reply",
      population: "founder",
      inputTokens: 1000,
      outputTokens: 100,
      costMicros: 1500,
    },
  ]);
  await testDb.insert(costSpendWindows).values({
    subjectRef: subject,
    market: "us",
    windowStart: new Date(Math.floor(now / 86_400_000) * 86_400_000),
    knownMicros: 1500,
    unknownCalls: 0,
  });
  await testDb.insert(opsAlertStates).values({
    rule: "AL3",
    scope: "cell",
    firing: "ticket",
    since: at,
    value: 0.05,
    evaluatedAt: at,
  });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  wiring.standing = "internal";
  wiring.readers = [];
  wiring.failLedger = false;
  cookie = mintOperatorSession(Date.now())?.value ?? "";
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
});

describe("the door (R11)", () => {
  it("does not exist with no token", async () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    const response = await routes.meta.GET(asked(""));
    expect(response.status).toBe(404);
  });

  it("answers no sitting with a 401, never a redirect", async () => {
    const response = await routes.meta.GET(
      asked("", { headers: { cookie: "x=y" } })
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
  });

  it("refuses any Authorization header, even beside a good cookie", async () => {
    const response = await routes.meta.GET(
      asked("", { headers: { authorization: `Bearer ${token}` } })
    );
    expect(response.status).toBe(401);
    expect(await rowsOf("operator.audit_read")).toEqual([]);
  });

  it("refuses a token in the address, and a parameter it does not take", async () => {
    expect((await routes.overview.GET(asked(`?token=${token}`))).status).toBe(
      401
    );
    expect(
      (await routes.overview.GET(asked("?window=24h&color=red"))).status
    ).toBe(400);
    expect(
      (await routes.overview.GET(asked("?window=24h&window=7d"))).status
    ).toBe(400);
    expect((await routes.overview.GET(asked("?market=nowhere"))).status).toBe(
      400
    );
    expect(
      (await routes.series.GET(asked("?name=crisis.referral"))).status
    ).toBe(400);
    expect(
      (await routes.series.GET(asked("?name=turn.inbound&by=local_hour")))
        .status
    ).toBe(400);
  });

  it("writes one row per sitting, view and minute, before it reads", async () => {
    await routes.tools.GET(asked("?window=24h"));
    await routes.tools.GET(asked("?window=7d"));
    await routes.models.GET(asked("?window=24h"));
    const rows = await rowsOf("operator.audit_read");
    expect(
      rows.map((row) => row.reasonCode ?? "").toSorted(alphabetical)
    ).toEqual(["ops.api.models", "ops.api.tools"]);
    expect(rows.every((row) => row.actorKind === "operator")).toBe(true);
  });

  it("reads nothing when the row cannot be written: a 503 and no read", async () => {
    wiring.failLedger = true;
    const response = await routes.tools.GET(asked("?window=24h"));
    expect(response.status).toBe(503);
    expect(wiring.readers).toEqual([]);
  });

  it("writes a trace read on its person's own chain, as the person reader", async () => {
    const response = await traceRoute.GET(asked(`/traces/${traceId}`), {
      params: Promise.resolve({ id: traceId }),
    });
    expect(response.status).toBe(200);
    const [row] = await rowsOf("operator.trace_read");
    expect(row?.traceId).toBe(traceId);
    // On a person's chain: the ledger's own random id for them, never the system's chain.
    expect(row?.subjectRef).not.toBeNull();
    expect(row?.chainId.startsWith("system:")).toBe(false);
    expect(wiring.readers).toEqual(["person", "person"]);
    const body = envelopeSchema(answerSchemas["traces/{id}"]).parse(
      await response.json()
    );
    expect(JSON.stringify(body)).not.toContain("PLANTEDONEWORD");
  });

  it("puts the content policy, no-store and no CORS header on every answer", async () => {
    const response = await routes.overview.GET(asked("?window=1h"));
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    );
    expect(response.headers.get("cache-control")).toBe(
      "no-store, no-transform"
    );
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("every endpoint, against its own schema (R18)", () => {
  for (const name of routeNames) {
    it(`${name} answers 200 with a valid body`, async () => {
      const response = await routes[name].GET(asked(queries[name]));
      expect(response.status).toBe(200);
      const parsed = envelopeSchema(answerSchemas[name]).safeParse(
        await response.json()
      );
      expect(parsed.error?.issues ?? []).toEqual([]);
    });
  }

  it("serves the schema of every answer", async () => {
    const response = await schemaRoute.GET(asked(""));
    const body = schemaAnswer.parse(await response.json());
    expect(Object.keys(body.data.endpoints).toSorted(alphabetical)).toEqual(
      Object.keys(answerSchemas).toSorted(alphabetical)
    );
  });
});

describe("the round's counters (BG1-I's names, BG2-OPS)", () => {
  it("serves each name by its own labels, and holds back a code off its own list", async () => {
    const at = new Date(now - 5 * 60_000);
    await testDb.insert(telemetryPoints).values([
      {
        name: "turn.tools",
        value: 1,
        labels: {
          market: "us",
          population: "founder",
          kind: "invalid_input",
          route: "coordinator",
        },
        at,
      },
      {
        name: "result.send",
        value: 1,
        // `parked` is a word on another name's list, never on this one's.
        labels: { market: "us", population: "founder", outcome: "parked" },
        at,
      },
    ]);
    const response = await routes.counters.GET(asked("?window=24h"));
    const body = envelopeSchema(answerSchemas.counters).parse(
      await response.json()
    );
    const tools = body.data.names.find((name) => name.name === "turn.tools");
    expect(tools?.points).toBe(1);
    expect(tools?.labels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: "kind",
          code: "invalid_input",
          points: 1,
        }),
        expect.objectContaining({
          label: "route",
          code: "coordinator",
          points: 1,
        }),
      ])
    );
    const sends = body.data.names.find((name) => name.name === "result.send");
    // A label a point did not carry is grouped under `none`, as `/series` does.
    expect(sends?.labels.filter((label) => label.label === "outcome")).toEqual([
      expect.objectContaining({ code: null, points: 1 }),
    ]);
    expect(body.meta.suppressedValues).toBeGreaterThan(0);
    // The danger reading's timing and a forget are never served, here or anywhere (IN12).
    expect(body.data.names.map((name) => name.name)).not.toContain(
      "crisis.read"
    );
    expect(body.data.names.map((name) => name.name)).not.toContain(
      "forget.rows"
    );
    await testDb
      .delete(telemetryPoints)
      .where(inArray(telemetryPoints.name, ["turn.tools", "result.send"]));
  });
});

describe("closed lists, not patterns (OV19)", () => {
  it("hides a code off its list, says so, and counts it on the canary", async () => {
    const before = await testDb
      .select()
      .from(telemetryPoints)
      .where(eq(telemetryPoints.name, "telemetry.content_canary"));
    const response = await routes.tools.GET(asked("?window=24h"));
    const text = await response.text();
    expect(text).not.toContain("PLANTEDONEWORD");
    const body = envelopeSchema(answerSchemas.tools).parse(JSON.parse(text));
    expect(body.data.rows.map((row) => row.tool)).toContain("web_search");
    expect(body.data.rows.map((row) => row.tool)).toContain(null);
    expect(body.meta.suppressedValues).toBeGreaterThan(0);
    const after = await testDb
      .select()
      .from(telemetryPoints)
      .where(
        and(
          eq(telemetryPoints.name, "telemetry.content_canary"),
          sql`${telemetryPoints.labels} ->> 'type' = 'api'`
        )
      );
    expect(after.length).toBeGreaterThan(before.length);
  });

  it("folds a model off the plane's routes into `other`, without a canary", async () => {
    const response = await routes.models.GET(asked("?window=24h"));
    const body = envelopeSchema(answerSchemas.models).parse(
      await response.json()
    );
    expect(body.data.calls.map((row) => row.model)).toEqual(["other"]);
    expect(JSON.stringify(body)).not.toContain("planted-model-name");
  });

  it("keys no row on a value its check held back, in traffic or resources", async () => {
    // As if they got in wrong: an off-list market on a turn's span, and off-list labels on the
    // gauges each answer reads. Each answer's row key is what a page keys on. A sentence cannot
    // get in at all now, since the database refuses one in a span's attributes (IN14), so the
    // span's plant is a one-word code off its list, which only the API's lists can hold back.
    const at = new Date(now - 2 * 60_000);
    const sentence = "planted sentence nobody should see";
    const spanWord = "PLANTEDSPANMARKET";
    const word = "PLANTEDLABELWORD";
    const spanId = "9".repeat(16);
    await expect(
      testDb.insert(telemetrySpans).values({
        traceId,
        spanId: "8".repeat(16),
        name: "turn",
        startedAt: at,
        durationMs: 100,
        outcome: "ok",
        attributes: { market: sentence, population: "founder" },
      })
    ).rejects.toMatchObject({
      cause: { constraint: "telemetry_spans_attributes_code_check" },
    });
    const planted: (typeof telemetryPoints.$inferInsert)[] = [
      {
        name: "load.turns_in_flight",
        value: 1,
        labels: { market: word, kind: word },
        at,
      },
      {
        name: "resource.memory_bytes",
        value: 1,
        labels: { class: word, instance: word, kind: word },
        at,
      },
      {
        name: "db.connections",
        value: 1,
        labels: { class: word, state: word, kind: word },
        at,
      },
      {
        name: "resource.restarts",
        value: 1,
        labels: { class: word, instance: word, kind: word },
        at,
      },
      { name: "browser.kills", value: 1, labels: { kind: word }, at },
    ];
    await testDb.insert(telemetrySpans).values({
      traceId,
      spanId,
      name: "turn",
      startedAt: at,
      durationMs: 100,
      outcome: "ok",
      attributes: { market: spanWord, population: "founder" },
    });
    const points = await testDb
      .insert(telemetryPoints)
      .values(planted)
      .returning({ id: telemetryPoints.id });
    try {
      const answers = await Promise.all(
        [routes.traffic, routes.resources].map(async (route) => {
          const response = await route.GET(asked("?window=24h"));
          return { status: response.status, text: await response.text() };
        })
      );
      for (const answer of answers) {
        expect(answer.status).toBe(200);
        expect(answer.text).not.toContain(spanWord);
        expect(answer.text).not.toContain(word);
      }
    } finally {
      await testDb
        .delete(telemetrySpans)
        .where(eq(telemetrySpans.spanId, spanId));
      await testDb.delete(telemetryPoints).where(
        inArray(
          telemetryPoints.id,
          points.map(({ id }) => id)
        )
      );
    }
  });

  it("names people by an alias of this sitting, from the person reader, never a hash", async () => {
    const response = await routes.cost.GET(asked("?by=user&window=7d"));
    const text = await response.text();
    expect(text).not.toContain(subject);
    expect(wiring.readers).toEqual(["person"]);
  });
});

/** Testers with a billed call just now, as the writer stamps their spend windows. */
async function testersActive(count: number) {
  await testDb.insert(costSpendWindows).values(
    Array.from({ length: count }, (_, index) => ({
      subjectRef: `tester-${String(index)}`,
      market: "us",
      windowStart: new Date(Math.floor(now / 86_400_000) * 86_400_000),
      knownMicros: 100,
      unknownCalls: 0,
      population: "tester",
      updatedAt: new Date(now - 60_000),
    }))
  );
}

async function clearTesters() {
  await testDb
    .delete(costSpendWindows)
    .where(eq(costSpendWindows.population, "tester"));
}

describe("small cells (R10)", () => {
  it("shows the founders' own figures at internal, where nobody else is", async () => {
    const response = await routes.overview.GET(asked("?window=24h&market=us"));
    const body = envelopeSchema(answerSchemas.overview).parse(
      await response.json()
    );
    expect(body.meta.small).toBe(false);
    expect(body.data.tiles.turns).toBe(1);
    expect(body.data.tiles.spentMicros).toBe(1500);
  });

  it("hides a beta market's figures under 5 testers, as null and small, never 0", async () => {
    wiring.standing = "beta";
    // Three testers with a billed call in the window: the floor counts the window's own (TP-SMALL-CELLS).
    await testersActive(3);
    const response = await routes.overview.GET(
      asked("?window=24h&market=us&population=tester,public,founder")
    );
    const body = envelopeSchema(answerSchemas.overview).parse(
      await response.json()
    );
    expect(body.meta.small).toBe(true);
    expect(body.data.tiles.turns).toBeNull();
    expect(body.data.tiles.spentMicros).toBeNull();
    // Asking for the founders alone is exempt: nobody in it needs hiding from them.
    const founders = await routes.overview.GET(
      asked("?window=24h&market=us&population=founder")
    );
    const exempt = envelopeSchema(answerSchemas.overview).parse(
      await founders.json()
    );
    expect(exempt.meta.small).toBe(false);
    expect(exempt.data.tiles.turns).toBe(1);
    await clearTesters();
  });

  it("leaves the founders out by default at beta, and counts them when asked", async () => {
    wiring.standing = "beta";
    await testersActive(12);
    const quiet = await routes.overview.GET(asked("?window=24h&market=us"));
    const byDefault = envelopeSchema(answerSchemas.overview).parse(
      await quiet.json()
    );
    expect(byDefault.meta.population).toEqual(["tester", "public"]);
    expect(byDefault.data.tiles.turns).toBe(0);
    const withThem = await routes.overview.GET(
      asked("?window=24h&market=us&population=founder,tester")
    );
    const withFounders = envelopeSchema(answerSchemas.overview).parse(
      await withThem.json()
    );
    expect(withFounders.data.tiles.turns).toBe(1);
    await clearTesters();
  });

  it("says how many people are active now only as `<5` when they are few", async () => {
    wiring.standing = "beta";
    await testersActive(2);
    const response = await routes.overview.GET(asked("?window=1h&market=us"));
    const body = envelopeSchema(answerSchemas.overview).parse(
      await response.json()
    );
    expect(body.data.tiles.peopleActiveNow).toBe("<5");
    await clearTesters();
  });

  it("counts only the founders as here now in a view of the founders, where testers can be", async () => {
    wiring.standing = "beta";
    await testersActive(2);
    // The founder's own window row says no group (it predates the column), so nobody is counted:
    // never the two testers, whose number the founders would read off their own.
    const response = await routes.overview.GET(
      asked("?window=1h&market=us&population=founder")
    );
    const body = envelopeSchema(answerSchemas.overview).parse(
      await response.json()
    );
    expect(body.data.tiles.peopleActiveNow).toBe(0);
    await clearTesters();
  });

  it("does not count the founders a tester's count could be read off, once testers can be there", async () => {
    wiring.standing = "beta";
    // Only the founder's own window row is there: at beta, who is here now counts testers alone.
    const response = await routes.overview.GET(asked("?window=1h&market=us"));
    const body = envelopeSchema(answerSchemas.overview).parse(
      await response.json()
    );
    expect(body.data.tiles.peopleActiveNow).toBe(0);
  });
});

describe("alerts", () => {
  it("lists what is firing, by rule and scope, with the rule's name", async () => {
    const response = await routes.alerts.GET(asked("?window=7d"));
    const body = envelopeSchema(answerSchemas.alerts).parse(
      await response.json()
    );
    expect(body.data.firing).toEqual([
      expect.objectContaining({
        rule: "AL3",
        name: "unpriced_spend",
        severity: "ticket",
        scope: "cell",
      }),
    ]);
    // Re-baselined in the open (B4X): BG-4 added AL19 to AL21 (SQ2, SQ4, SQ6), and BM4 added AL22
    // (a model route that moved to its fallback), so 22 rules.
    expect(body.data.rules).toHaveLength(22);
  });
});
