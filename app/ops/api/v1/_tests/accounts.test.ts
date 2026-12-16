/**
 * The tester list and card on real SQL (PGlite with the tree's schema), through their real routes
 * (observability plan 3.8, R9): an alias of the sitting and never a ref; counts, codes, days and
 * durations only; each card read on that person's own chain, worded for them as "An operator looked
 * at your usage counts"; a card found by the invite they took up, with no invite id said back; and,
 * until each founder has a credential of their own, a tester's card shut. Made-up people only.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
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
import type * as Ladder from "@core/compliance/ladder";
import type { LadderWorld } from "@core/compliance/ladder";
import { recordLine } from "@core/rights/record-words";
import { auditEvents, costLedger } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { usageAccounts, usageDays } from "@db/schema/usage";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { answerSchemas, envelopeSchema } from "../answers/schemas";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "operator-token-for-a-test-0123456789";

interface Wiring {
  standing: MarketStatus;
  readers: string[];
}

const wiring = vi.hoisted((): Wiring => ({
  standing: "internal",
  readers: [],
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

const routes = {
  list: await import("../accounts/route"),
  card: await import("../accounts/[alias]/route"),
  byInvite: await import("../accounts/by-invite/route"),
};

const dayMs = 86_400_000;
const now = Date.now();
const today = new Date(now).toISOString().slice(0, 10);
const daysAgo = (days: number) =>
  new Date(now - days * dayMs).toISOString().slice(0, 10);

const founder = { person: "f".repeat(32), subject: "fa".repeat(16) };
const tester = { person: "e".repeat(32), subject: "ea".repeat(16) };
const inviteId = "0f0e0d0c-0b0a-4908-8706-050403020100";
const testerInviteId = "1f0e0d0c-0b0a-4908-8706-050403020101";

let cookie = "";

function asked(path: string) {
  return new Request(`https://example.com/ops/api/v1${path}`, {
    headers: { cookie: `ops_session=${cookie}` },
  });
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
  const account = (
    who: { readonly person: string },
    identity: string,
    population: string
  ) => ({
    identityRef: identity,
    personRef: who.person,
    market: "us",
    channel: "telegram",
    population,
    signedUpAt: new Date(now - 20 * dayMs),
    signupDay: daysAgo(20),
    activatedAt: new Date(now - 19 * dayMs),
    firstValueKind: "search",
    firstValueMs: 95_000,
    lastActiveDay: daysAgo(1),
    activeDays: 6,
    sessions: 9,
    engagedSessions: 4,
    sessionMs: 9 * 300_000,
    activeMinutes: 41,
    turns: 30,
    failedTurns: 1,
    inboundByKind: { text: 25, voice: 5 },
    toolCallsByFamily: { search: { ok: 7, failed: 1, denied: 0 } },
    tasksByKind: { code: { started: 2, done: 1 } },
    valueEvents: 3,
  });
  await testDb
    .insert(usageAccounts)
    .values([
      account(founder, "1".repeat(32), "founder"),
      account(tester, "2".repeat(32), "tester"),
    ]);
  await testDb.insert(usageDays).values(
    [1, 3, 10].map((ago) => ({
      identityRef: "1".repeat(32),
      day: daysAgo(ago),
      personRef: founder.person,
      market: "us",
      channel: "telegram",
      population: "founder",
      sessions: 2,
      sessionMs: 2 * 240_000,
      activeMinutes: 8,
      turns: 6,
      toolCallsByFamily: { search: { ok: 2, failed: 0, denied: 0 } },
      deliveredScale: 3,
      deliveredZero: 0,
      deliveredOffset: 90,
      deliveredCounts: [3, 2, 1],
    }))
  );
  await testDb.insert(costLedger).values(
    [founder, tester].map((who, at) => ({
      at: new Date(now - 2 * dayMs),
      traceId: String(at + 7).repeat(32),
      subjectRef: who.subject,
      personRef: who.person,
      market: "us",
      port: "llm",
      adapter: "openai",
      kind: "model",
      model: "a-model",
      route: "reply",
      attempt: "first",
      work: "turn.reply",
      population: at === 0 ? "founder" : "tester",
      inputTokens: 1000,
      outputTokens: 100,
      costMicros: 2500,
    }))
  );
  await testDb.insert(betaInvites).values(
    [
      [inviteId, founder.subject],
      [testerInviteId, tester.subject],
    ].map(([id = "", acceptedBy = ""], at) => ({
      id,
      market: "us",
      codeHash: String(at).repeat(64),
      issuedBy: "founders",
      issuedAt: new Date(now - 21 * dayMs),
      expiresAt: new Date(now + 21 * dayMs),
      acceptedBy,
      acceptedAt: new Date(now - 20 * dayMs),
    }))
  );
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  wiring.standing = "internal";
  wiring.readers = [];
  cookie = mintOperatorSession(Date.now())?.value ?? "";
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
});

async function listed() {
  const response = await routes.list.GET(asked("/accounts"));
  expect(response.status).toBe(200);
  const text = await response.text();
  return {
    text,
    body: envelopeSchema(answerSchemas.accounts).parse(JSON.parse(text)),
  };
}

async function cardOf(alias: string) {
  const response = await routes.card.GET(asked(`/accounts/${alias}`), {
    params: Promise.resolve({ alias }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  return {
    text,
    body: envelopeSchema(answerSchemas["accounts/{alias}"]).parse(
      JSON.parse(text)
    ),
  };
}

const cardReads = () =>
  testDb
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.reasonCode, "ops.api.account"));

describe("the tester list (R9)", () => {
  it("lists the founders by an alias of the sitting, never a ref, and only counts the testers held back", async () => {
    const { text, body } = await listed();
    expect(body.data.accounts).toHaveLength(1);
    expect(body.data.accounts[0]).toMatchObject({
      population: "founder",
      market: "us",
      channels: 1,
      joined: daysAgo(20),
      lastActiveDay: daysAgo(1),
      sessions: 9,
    });
    expect(body.data.accounts[0]?.alias).toMatch(/^p[a-z2-9]{9}$/u);
    expect(body.data.heldBack).toBe(1);
    expect(text).not.toContain(founder.person);
    expect(text).not.toContain(tester.person);
    expect(wiring.readers).toEqual(["person"]);
  });
});

describe("the card (R9)", () => {
  it("holds counts, codes, days and durations, and goes on that person's own chain", async () => {
    const { body: list } = await listed();
    const alias = list.data.accounts[0]?.alias ?? "";
    const { text, body } = await cardOf(alias);
    const card = body.data.card;
    expect(body.data.held).toBeNull();
    expect(body.data.alias).toBe(alias);
    expect(card).toMatchObject({
      joined: daysAgo(20),
      tenureDays: 19,
      activatedDay: daysAgo(19),
      firstValueMs: 95_000,
      lastActiveDay: daysAgo(1),
      daysActive: { last7: 2, last28: 3, sinceJoining: 6 },
      sessions: { life: 9, last28: 6, medianMs: 240_000 },
      activeMinutes: { life: 41, last28: 24 },
      messagesByKind: { text: 25, voice: 5 },
      jobs: { code: { started: 2, done: 1 } },
      spend: { lifeMicros: 2500, unpricedCalls: 0 },
    });
    expect(card?.toolCalls.life[0]).toMatchObject({
      family: "search",
      calls: 8,
      failed: 1,
      errorRate: 1 / 8,
    });
    expect(card?.toolCalls.last28[0]).toMatchObject({ calls: 6 });
    expect(card?.speed.replies).toBe(18);
    expect(card?.speed.p50Ms).toBeGreaterThan(0);
    // No ref, and no time finer than a day anywhere in it.
    expect(text).not.toContain(founder.person);
    expect(text).not.toContain(founder.subject);
    expect(JSON.stringify(body.data)).not.toMatch(/T\d{2}:\d{2}/u);
    // Its read is on that person's own chain, in words written for them.
    const [row] = await cardReads();
    expect(row?.subjectRef).not.toBeNull();
    expect(row?.chainId.startsWith("system:")).toBe(false);
    expect(
      recordLine({
        type: "operator.audit_read",
        reasonCode: row?.reasonCode ?? null,
      })
    ).toBe("An operator looked at your usage counts.");
  });

  it("opens by the invite they took up, and never says the invite's id back", async () => {
    const response = await routes.byInvite.GET(
      asked(`/accounts/by-invite?invite=${inviteId}`)
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = envelopeSchema(answerSchemas["accounts/by-invite"]).parse(
      JSON.parse(text)
    );
    expect(body.data.card?.joined).toBe(daysAgo(20));
    expect(body.data.alias).toMatch(/^p[a-z2-9]{9}$/u);
    expect(text).not.toContain(inviteId);
    expect(text).not.toContain(founder.subject);
    const [row] = await cardReads();
    expect(row?.chainId.startsWith("system:")).toBe(false);
  });

  it("stays shut for a tester until each founder has a credential of their own, and says only why", async () => {
    const response = await routes.byInvite.GET(
      asked(`/accounts/by-invite?invite=${testerInviteId}`)
    );
    const body = envelopeSchema(answerSchemas["accounts/by-invite"]).parse(
      await response.json()
    );
    expect(body.data).toEqual({
      alias: null,
      card: null,
      held: "own_credentials",
    });
  });

  it("stays shut where the market stands at live, and for nobody by that alias", async () => {
    const { body: list } = await listed();
    const alias = list.data.accounts[0]?.alias ?? "";
    wiring.standing = "live";
    expect((await cardOf(alias)).body.data.held).toBe("market_not_open");
    wiring.standing = "internal";
    expect((await cardOf("pzzzzzzzzz")).body.data.held).toBe("not_found");
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });
});
