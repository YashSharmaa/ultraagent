/**
 * `compose/production.ts` itself: the lines that join the composition to the database. Each is one
 * line that can go missing with everything built on it still passing, because every other test
 * composes its own. So this loads the real module, over real SQL, with a fake vendor where the
 * global fetch would go, and reads the tables. A whole turn through them is in `pnpm test:e2e-gate`.
 */
import { inspect } from "node:util";
import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Ctl } from "@core/ports/common";
import { addMonths } from "@core/rights/retention";
import {
  auditEvents,
  costLedger,
  costSpendWindows,
  deliveredMessages,
  messageSources,
  telemetrySpans,
} from "@db/schema/audit";
import { controlPlaneDecisions } from "@db/schema/control-plane";
import { openVendorAccountIncidents } from "@db/services/compliance";
import { freshDatabase } from "@tests/rights/fixtures";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { seedPrompts } from "@tests/helpers/prompts";

interface HoistedDatabase {
  database?: ReturnType<typeof freshDatabase>["database"];
}
const context = vi.hoisted((): HoistedDatabase => ({}));
const { client, database, migrated } = freshDatabase();
context.database = database;

vi.mock("@db", () => ({
  get db() {
    return context.database;
  },
}));

const subject = "5".repeat(32);
const traceId = "a".repeat(32);

const fakeVendor = vi.fn<typeof fetch>((input) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  // The simulator's own app, on this machine, which has to say it took the bubble.
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  // An account with nothing left, which from its status alone looks like a rate limit.
  if (hostname === "api.openai.com") {
    return Promise.resolve(
      Response.json(
        {
          error: {
            code: "insufficient_quota",
            message: "You exceeded your current quota.",
          },
        },
        { status: 429 }
      )
    );
  }
  if (hostname !== "api.search.brave.com") {
    return Promise.reject(new Error(`Nothing should reach ${hostname}.`));
  }
  return Promise.resolve(
    Response.json({
      grounding: {
        generic: [
          {
            url: "https://clinic.example/page",
            title: "A page",
            snippets: ["About it."],
          },
        ],
      },
      sources: {},
    })
  );
});

vi.stubEnv("NODE_ENV", "test");
vi.stubEnv("BRAVE_SEARCH_API_KEY", "not-a-real-key");
vi.stubEnv("SIMULATOR_WEBHOOK_SECRET", "not-a-real-secret");
vi.stubEnv("SUBJECT_HASH_KEY", "not-a-real-key");
vi.stubEnv(
  "CONTROL_PLANE_OVERRIDES",
  JSON.stringify({
    "markets.dev.spend": {
      ceilingMicros: 100_000_000,
      window: "day",
      degradeAt: 0.5,
      degradeRoutes: { reply: "memory", coordinator: "memory" },
      unknownCallMicros: 1,
    },
  })
);
vi.stubGlobal("fetch", fakeVendor);

const { productionComposition } = await import("@compose/production");

const ctl = (extra: Partial<Ctl> = {}): Ctl => ({
  market: "dev",
  signal: new AbortController().signal,
  correlationHash: subject,
  trace: { traceId, turnKey: "turn-1" },
  ...extra,
});

async function settled() {
  await productionComposition.flushDecisions();
  await productionComposition.flushObservability();
}

beforeAll(async () => {
  await migrated();
});

beforeEach(async () => {
  await client.exec(`
    ALTER TABLE audit_events DISABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads DISABLE TRIGGER USER;
    TRUNCATE audit_events, audit_chain_heads, audit_event_details, audit_subjects,
      audit_subject_keys, cost_ledger, cost_spend_windows, delivered_messages,
      message_sources, telemetry_spans, telemetry_points, control_plane_decisions CASCADE;
    ALTER TABLE audit_events ENABLE TRIGGER USER;
    ALTER TABLE audit_chain_heads ENABLE TRIGGER USER;
  `);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await productionComposition.flushObservability();
  await client.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a call out of the production composition", () => {
  const searched = async () => {
    await productionComposition
      .stackFor("dev")
      .search.search({ text: "my secret illness" }, ctl());
    await settled();
  };

  it("has a row on the cost ledger", async () => {
    await searched();
    const rows = await database.select().from(costLedger);
    expect(rows).toEqual([
      expect.objectContaining({
        market: "dev",
        port: "search",
        adapter: "brave",
        traceId,
      }),
    ]);
  });

  it("has a span on its trace", async () => {
    await searched();
    const spans = await database
      .select({ name: telemetrySpans.name })
      .from(telemetrySpans)
      .where(eq(telemetrySpans.traceId, traceId));
    expect(spans.map(({ name }) => name)).toContain("search.query");
  });

  it("has what it read kept against the trace, as a hash and not the address", async () => {
    await searched();
    const rows = await database
      .select()
      .from(messageSources)
      .where(eq(messageSources.traceId, traceId));
    expect(rows.map((row) => row.sourceKind)).toContain("web");
    expect(JSON.stringify(rows)).not.toContain("clinic.example");
  });

  it("has the exception it went out under on the record", async () => {
    await searched();
    const rows = await database.select().from(controlPlaneDecisions);
    expect(rows).toContainEqual(
      expect.objectContaining({
        market: "dev",
        port: "search",
        adapter: "brave",
        outcome: "exception",
        reason: "public-web",
        traceId,
      })
    );
  });

  it("holds none of what was asked in any of these", async () => {
    await searched();
    const everything = await Promise.all([
      database.select().from(costLedger),
      database.select().from(controlPlaneDecisions),
      database.select().from(messageSources),
      database.select().from(telemetrySpans),
      database.select().from(auditEvents),
    ]);
    expect(inspect(everything, { depth: null })).not.toContain("illness");
  });

  it("is on the person's record as having read the web", async () => {
    await searched();
    const rows = await database
      .select({ type: auditEvents.type })
      .from(auditEvents)
      .orderBy(asc(auditEvents.at));
    expect(rows.map(({ type }) => type)).toContain("web.read");
  });
});

describe("a message sent through the production composition", () => {
  it("has a row saying how it landed", async () => {
    await productionComposition.stackFor("dev").channel.say(
      {
        channel: "simulator",
        conversationId: "a-thread",
        deliveryHint: "http://127.0.0.1:9/inbox",
      },
      [{ text: "hello there" }],
      { idempotencyKey: "say-1" },
      ctl()
    );
    await settled();
    const rows = await database.select().from(deliveredMessages);
    expect(rows).toContainEqual(
      expect.objectContaining({ channel: "simulator", traceId })
    );
    expect(JSON.stringify(rows)).not.toContain("hello there");
  });
});

describe("a person at their ceiling on the production composition", () => {
  it("is read from what is in the database, and stops the next call", async () => {
    const at = Date.now();
    const spentIt = "c".repeat(32);
    await database.insert(costSpendWindows).values({
      subjectRef: spentIt,
      market: "dev",
      windowStart: new Date(
        Date.UTC(
          new Date(at).getUTCFullYear(),
          new Date(at).getUTCMonth(),
          new Date(at).getUTCDate()
        )
      ),
      knownMicros: 1_000_000_000,
      unknownCalls: 0,
    });
    await productionComposition.source.effective();
    expect(await productionComposition.meter.spendState("dev", spentIt)).toBe(
      "ceiling"
    );
    const calls = fakeVendor.mock.calls.length;
    await expect(
      productionComposition
        .stackFor("dev")
        .search.search({ text: "anything" }, ctl({ correlationHash: spentIt }))
    ).rejects.toThrow("spend ceiling");
    expect(fakeVendor.mock.calls.length).toBe(calls);
  });
});

describe("the production ledger", () => {
  const aRow = (market: string) =>
    productionComposition.ledger.require({
      type: "policy.denied",
      actor: { kind: "system" },
      market,
      subject,
      decision: "deny",
      reasonCode: "for_this_test",
    });

  it("writes what it is given, to the database", async () => {
    await aRow("us");
    const rows = await database.select().from(auditEvents);
    expect(rows).toEqual([
      expect.objectContaining({
        type: "policy.denied",
        market: "us",
        reasonCode: "for_this_test",
      }),
    ]);
  });

  it("ends a row when its market's own law says, and not only when its tier does", async () => {
    // A day India's seed says its floor has started, and where it is shorter than the tier.
    const at = Date.parse("2027-06-01T12:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    await aRow("in");
    await aRow("us");
    const [india] = await database
      .select({ expiresAt: auditEvents.expiresAt })
      .from(auditEvents)
      .where(eq(auditEvents.market, "in"));
    const [states] = await database
      .select({ expiresAt: auditEvents.expiresAt })
      .from(auditEvents)
      .where(eq(auditEvents.market, "us"));
    expect(india?.expiresAt.getTime()).toBe(addMonths(at, 12));
    expect(states?.expiresAt.getTime()).not.toBe(india?.expiresAt.getTime());
  });
});

describe("a vendor that says this account has nothing left", () => {
  const decideOnce = () =>
    productionComposition.stackFor("dev", { asDeployment: true }).llm.decide(
      {
        route: "triage",
        input: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        // A deployed question: production's composition holds the live registry's words alone,
        // and a test's own fixture is stray there (decision PRG95).
        questions: [
          asDecideQuestion(
            seedPrompts.question("question/agent-mail.name-not-one-person")
          ),
        ],
      },
      ctl()
    );

  it("is not a rate limit, is not retried, and is on the incident list and the ledger", async () => {
    vi.stubEnv("OPENAI_API_KEY", "not-a-real-key");
    const before = fakeVendor.mock.calls.length;
    await expect(decideOnce()).rejects.toMatchObject({ code: "llm.billing" });
    expect(fakeVendor.mock.calls.length - before).toBe(1);
    await vi.waitFor(async () => {
      const [row] = await openVendorAccountIncidents(database);
      expect(row?.adapter).toBe("openai");
    });
    await vi.waitFor(async () => {
      const rows = await database.select().from(auditEvents);
      expect(
        rows.some(
          (row) =>
            row.type === "incident.opened" &&
            row.reasonCode === "vendor_account"
        )
      ).toBe(true);
    });
    // However many calls say the same, there is one thing for an operator to close.
    await expect(decideOnce()).rejects.toMatchObject({ code: "llm.billing" });
    expect(await openVendorAccountIncidents(database)).toHaveLength(1);
    await settled();
  });
});
