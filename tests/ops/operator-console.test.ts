/**
 * What the console's own queries return, on real SQL. What its pages make of a row that should
 * not hold what it holds is in `app/ops/(console)/_tests`, and `scripts/e2e-ops.ts` puts the two
 * together on a real server.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appendAuditEvent,
  readSubjectDetails,
} from "@db/services/audit/ledger";
import { controlPlaneDecisions } from "@db/schema/control-plane";
import { rightsRequests } from "@db/schema/rights";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  consoleOverview,
  listRecentDecisions,
  listRecentTraces,
  listRightsRequests,
  searchAuditEvents,
} from "@db/services/operator-console";
import { takeRequestSlot } from "@db/services/request-windows";
import { writeSpans } from "@db/services/telemetry";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const now = Date.parse("2026-11-05T12:00:00Z");
const { keyring } = readAuditKeyring(() => undefined, false);
const options = { keyring, now: () => now };
const subject = "ab".repeat(16);

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await appendAuditEvent(
    testDb,
    {
      type: "operator.audit_read",
      actor: { kind: "operator", id: "ops:one" },
      reasonCode: "ops.audit",
    },
    options
  );
  await appendAuditEvent(
    testDb,
    {
      type: "consent.recorded",
      actor: { kind: "user" },
      subject,
      market: "us",
      traceId: "c".repeat(32),
      detail: { payee: "A payee nobody should see", amountMinor: 123 },
    },
    options
  );
  await testDb.insert(controlPlaneDecisions).values([
    {
      market: "us",
      port: "llm",
      adapter: "openai",
      policyVersion: "v1",
      outcome: "deny",
      reason: "market.waitlist",
      createdAt: new Date(now - 1000),
    },
    {
      market: "in",
      port: "llm",
      adapter: "brave",
      policyVersion: "v1",
      outcome: "exception",
      reason: "channel-platform",
      createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000),
    },
  ]);
  const opened = new Date(now - 40 * 24 * 60 * 60 * 1000);
  await testDb.insert(rightsRequests).values([
    {
      kind: "export",
      status: "closed",
      channel: "imessage",
      market: "us",
      openedAt: opened,
      dueWords: "45 days",
      targetAt: opened,
      closedAt: new Date(now - 1000),
      keepUntil: new Date(now + 1000),
    },
    {
      kind: "erase",
      status: "running",
      channel: "imessage",
      market: "us",
      subjectHash: subject,
      userId: "a-user",
      providerConversationId: "a-conversation",
      deliveryHint: "a-hint",
      openedAt: opened,
      dueAt: new Date(now - 1000),
      dueWords: "30 days",
      dueSource: "ca-pipeda/access-30-days",
      targetAt: opened,
      keepUntil: new Date(now + 1000),
    },
    {
      kind: "know",
      status: "asked",
      channel: "telegram",
      market: "in",
      openedAt: opened,
      dueAt: new Date(now + 1000),
      dueWords: "90 days",
      targetAt: opened,
      keepUntil: new Date(now + 1000),
    },
  ]);
  await writeSpans(testDb, [
    {
      traceId: "d".repeat(32),
      spanId: "1".repeat(16),
      name: "turn",
      startedAt: now,
      durationMs: 1,
      outcome: "ok",
      attributes: {},
    },
    {
      traceId: "d".repeat(32),
      spanId: "2".repeat(16),
      name: "model.call",
      startedAt: now + 1,
      durationMs: 1,
      outcome: "ok",
      attributes: {},
    },
  ]);
});

afterAll(async () => {
  await pglite.close();
});

describe("searching the ledger", () => {
  it("finds by what it is asked for, newest first", async () => {
    const all = await searchAuditEvents(testDb, {});
    expect(all.map((row) => row.type)).toEqual(
      expect.arrayContaining(["operator.audit_read", "consent.recorded"])
    );
    expect(
      (await searchAuditEvents(testDb, { type: "consent.recorded" })).map(
        (row) => row.market
      )
    ).toEqual(["us"]);
    expect(await searchAuditEvents(testDb, { market: "nowhere" })).toEqual([]);
    expect(
      await searchAuditEvents(testDb, { traceId: "c".repeat(32) })
    ).toHaveLength(1);
    expect(
      await searchAuditEvents(testDb, { actorKind: "operator" })
    ).toHaveLength(1);
    expect(
      await searchAuditEvents(testDb, { reasonCode: "ops.audit" })
    ).toHaveLength(1);
    expect(
      await searchAuditEvents(testDb, { until: new Date(now - 1) })
    ).toEqual([]);
    expect(
      await searchAuditEvents(testDb, { since: new Date(now + 1) })
    ).toEqual([]);
  });

  it("returns no sealed detail, though there is one to find", async () => {
    const opened = keyring
      ? await readSubjectDetails(testDb, { subjectHash: subject, keyring })
      : [];
    expect(JSON.stringify(opened)).toContain("A payee nobody should see");
    expect(JSON.stringify(await searchAuditEvents(testDb, {}))).not.toContain(
      "A payee nobody should see"
    );
  });
});

describe("listing decisions", () => {
  it("filters, and stays inside its window", async () => {
    expect(await listRecentDecisions(testDb, {})).toHaveLength(2);
    expect(await listRecentDecisions(testDb, { market: "us" })).toHaveLength(1);
    expect(
      await listRecentDecisions(testDb, { outcome: "exception" })
    ).toHaveLength(1);
    expect(
      await listRecentDecisions(testDb, { adapter: "brave" })
    ).toHaveLength(1);
    expect(
      await listRecentDecisions(testDb, { since: new Date(now - 60_000) })
    ).toHaveLength(1);
  });
});

describe("listing rights requests", () => {
  it("puts what is open first, soonest due first", async () => {
    const rows = await listRightsRequests(testDb);
    expect(rows.map((row) => row.kind)).toEqual(["erase", "know", "export"]);
  });

  it("brings back nothing about who asked", async () => {
    const rows = JSON.stringify(await listRightsRequests(testDb));
    for (const held of [subject, "a-user", "a-conversation", "a-hint"]) {
      expect(rows).not.toContain(held);
    }
  });
});

describe("the overview", () => {
  it("counts what is open, and the decisions in its window", async () => {
    const overview = await consoleOverview(testDb, new Date(now - 60_000));
    expect(overview).toMatchObject({
      openIncidents: 0,
      openRights: 2,
      recentDecisions: 1,
    });
    expect(overview.lastVerify).toBeUndefined();
  });
});

describe("recent traces", () => {
  it("lists each trace once, with how many spans it has", async () => {
    expect(await listRecentTraces(testDb)).toEqual([
      expect.objectContaining({ traceId: "d".repeat(32), spans: 2 }),
    ]);
  });
});

describe("a limit on a door", () => {
  const limit = {
    door: "a_door",
    source: "a-source",
    windowMs: 60_000,
    perSource: 2,
    perEveryone: 3,
    now,
  };

  it("counts across every source and refuses past either limit", async () => {
    expect(await takeRequestSlot(testDb, limit)).toBe(true);
    expect(await takeRequestSlot(testDb, limit)).toBe(true);
    expect(await takeRequestSlot(testDb, limit)).toBe(false);
    expect(
      await takeRequestSlot(testDb, { ...limit, source: "b-source" })
    ).toBe(true);
    expect(
      await takeRequestSlot(testDb, { ...limit, source: "c-source" })
    ).toBe(false);
    // A window later, nobody owes anything.
    expect(await takeRequestSlot(testDb, { ...limit, now: now + 60_000 })).toBe(
      true
    );
  });

  it("does not spend everyone's count on a source already over its own", async () => {
    const door = { ...limit, door: "b_door", perEveryone: 2, perSource: 1 };
    expect(await takeRequestSlot(testDb, door)).toBe(true);
    expect(await takeRequestSlot(testDb, door)).toBe(false);
    expect(await takeRequestSlot(testDb, door)).toBe(false);
    expect(await takeRequestSlot(testDb, { ...door, source: "other" })).toBe(
      true
    );
  });
});

/**
 * A list with no trace to start from leaves out a tester's or the public's rows, as the trace list
 * does (DOP2), and shows no subject's hash: in a small market a list of them says who was here and
 * when (cold audit 135, the stopgap; the population stamp on the ledger row is a later round).
 */
describe("the ledger and decision lists, with no trace given", () => {
  const testerTrace = "f".repeat(32);

  beforeAll(async () => {
    await writeSpans(testDb, [
      {
        traceId: testerTrace,
        spanId: "3".repeat(16),
        name: "turn",
        startedAt: now - 2000,
        durationMs: 1,
        outcome: "ok",
        attributes: { population: "tester" },
      },
    ]);
    await appendAuditEvent(
      testDb,
      {
        type: "consent.recorded",
        actor: { kind: "user" },
        subject: "cd".repeat(16),
        market: "au",
        traceId: testerTrace,
      },
      { keyring, now: () => now - 2000 }
    );
    await testDb.insert(controlPlaneDecisions).values({
      market: "au",
      port: "llm",
      adapter: "openai",
      policyVersion: "v1",
      outcome: "deny",
      reason: "market.waitlist",
      traceId: testerTrace,
      createdAt: new Date(now - 20 * 24 * 60 * 60 * 1000),
    });
  });

  it("leaves out a tester's rows, which their own trace id still opens", async () => {
    const listed = await searchAuditEvents(testDb, {});
    expect(listed.map((row) => row.traceId)).not.toContain(testerTrace);
    expect(
      await searchAuditEvents(testDb, { traceId: testerTrace })
    ).toHaveLength(1);
    const decisions = await listRecentDecisions(testDb, {});
    expect(decisions.map((row) => row.traceId)).not.toContain(testerTrace);
  });

  it("shows no subject in a list, and the subject once a trace is given", async () => {
    const listed = await searchAuditEvents(testDb, {});
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((row) => row.subjectRef === null)).toBe(true);
    const [one] = await searchAuditEvents(testDb, { traceId: "c".repeat(32) });
    expect(one?.subjectRef).not.toBeNull();
  });
});
