/**
 * The queue a deletion waits in, the consent ledger and an export link, on real SQL. Every claim
 * here is a single statement, because replicas race for these. That two connections really do
 * race is checked by the shape of the statement here and on a real server in the e2e.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { user } from "@db/schema/auth";
import {
  breakGlassGrants,
  consentRecords,
  erasureReceipts,
  exportLinks,
  rightsRequests,
} from "@db/schema/rights";
import {
  approveAskedErasure,
  claimDueErasures,
  claimExportLink,
  claimReceiptsOwed,
  closeLapsedBreakGlass,
  closeRightsRequest,
  closeUnusedExports,
  countOpenRightsRequests,
  createExportLink,
  erasureUnderway,
  expireAskedErasures,
  findAskedErasure,
  forgetErasedSubjects,
  lastErasedAt,
  listRightsRequests,
  markReceiptOwed,
  openBreakGlass,
  openRightsRequest,
  purgeEndedConsent,
  purgeEndedExportLinks,
  purgeEndedReceipts,
  purgeEndedRequests,
  readLiveBreakGlass,
  recordConsent,
  releaseExportLink,
  settleConsentEnds,
} from "@db/services/rights";
import { rightsTimer } from "@core/rights/timer";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

const now = new Date("2026-11-05T10:00:00.000Z");
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
const timer = rightsTimer({
  regimes: [],
  marketRegimes: [],
  openedAt: now.getTime(),
});

let count = 0;
function request(
  status: "asked" | "approved" | "running",
  overrides: {
    readonly kind?: "know" | "did" | "export" | "erase" | "consent";
    readonly subject?: string;
    readonly userId?: string;
    readonly openedAt?: Date;
  } = {}
) {
  count += 1;
  return openRightsRequest(database, {
    kind: overrides.kind ?? "erase",
    status,
    subjectHash: overrides.subject ?? `subject-${String(count)}`,
    userId: overrides.userId ?? `user-${String(count)}`,
    workspaceId: `workspace-${String(count)}`,
    channel: "telegram",
    market: "us",
    providerConversationId: `thread-${String(count)}`,
    timer,
    openedAt: overrides.openedAt ?? minutes(-10),
  });
}

const claim = (at = now, onlyId?: string) =>
  claimDueErasures(database, {
    now: at,
    leaseMs: 5 * 60_000,
    limit: 5,
    approvedBefore: minutes(-1),
    onlyId,
  });

beforeAll(async () => {
  await context.migrated();
});

beforeEach(async () => {
  await database.delete(rightsRequests);
  await database.delete(consentRecords);
  await database.delete(erasureReceipts);
  await database.delete(exportLinks);
  await database.delete(breakGlassGrants);
});

afterAll(async () => {
  await client.close();
});

describe("a deletion waiting in the queue", () => {
  it("needs their yes: a question nobody answered is never taken", async () => {
    await request("asked");
    expect(await claim()).toEqual([]);
  });

  it("goes to one caller, however many are asking", async () => {
    const id = await request("approved");
    const [first, second] = [await claim(), await claim()];
    expect(first.map((row) => row.id)).toEqual([id]);
    expect(second).toEqual([]);
  });

  it("comes round again if whoever took it died", async () => {
    const id = await request("approved");
    await claim();
    expect(await claim(minutes(4))).toEqual([]);
    expect((await claim(minutes(6))).map((row) => row.id)).toEqual([id]);
  });

  it("is left a moment for the process that took the yes, and the sweep takes it after that", async () => {
    const id = await request("approved", { openedAt: minutes(-0.5) });
    expect(await claim()).toEqual([]);
    expect((await claim(now, id)).map((row) => row.id)).toEqual([id]);
  });

  it("stops anything more of theirs starting, from their yes until it has finished", async () => {
    const asked = await request("asked", { userId: "me" });
    expect(await erasureUnderway(database, "me")).toBe(false);
    expect(await approveAskedErasure(database, asked)).toBe(true);
    expect(await erasureUnderway(database, "me")).toBe(true);
    await markReceiptOwed(database, asked, { receiptId: asked });
    expect(await erasureUnderway(database, "me")).toBe(false);
  });

  it("takes one yes once", async () => {
    const asked = await request("asked");
    expect(await approveAskedErasure(database, asked)).toBe(true);
    expect(await approveAskedErasure(database, asked)).toBe(false);
  });

  it("forgets a question left unanswered, and keeps no way back to them", async () => {
    const old = await request("asked", { openedAt: minutes(-120) });
    const recent = await request("asked", { openedAt: minutes(-5) });
    expect(await expireAskedErasures(database, { before: minutes(-60) })).toBe(
      1
    );
    const [row] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.id, old));
    expect(row).toMatchObject({
      status: "closed",
      outcome: "expired",
      providerConversationId: null,
    });
    expect(
      await findAskedErasure(database, {
        subjectHash: "subject-none",
        since: minutes(-60),
      })
    ).toBeUndefined();
    const [left] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.id, recent));
    expect(left?.status).toBe("asked");
  });
});

describe("a receipt still owed", () => {
  const claimReceipts = (at = now, limit = 5) =>
    claimReceiptsOwed(database, { now: at, leaseMs: 60_000, limit });

  async function owed(openedAt = minutes(-10)) {
    const id = await request("running", { openedAt });
    await markReceiptOwed(database, id, { receiptId: id });
    return id;
  }

  it("is sent by one replica", async () => {
    const id = await owed();
    expect((await claimReceipts()).map((row) => row.id)).toEqual([id]);
    expect(await claimReceipts()).toEqual([]);
  });

  it("is tried again once that replica has had its moment", async () => {
    const id = await owed();
    await claimReceipts();
    expect(await claimReceipts(minutes(0.5))).toEqual([]);
    expect((await claimReceipts(minutes(2))).map((row) => row.id)).toEqual([
      id,
    ]);
  });

  it("cannot be held up by one nobody can deliver", async () => {
    const [stuck, waiting] = [await owed(), await owed()];
    expect((await claimReceipts(now, 1)).map((row) => row.id)).toHaveLength(1);
    const first = (await claimReceipts(minutes(2), 1)).map((row) => row.id);
    const second = (await claimReceipts(minutes(2), 1)).map((row) => row.id);
    expect([...first, ...second].toSorted()).toEqual(
      [stuck, waiting].toSorted()
    );
  });
});

describe("a closed request", () => {
  it("keeps nothing that could reach them", async () => {
    const id = await request("running");
    await closeRightsRequest(database, id, { outcome: "answered", at: now });
    const [row] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.id, id));
    expect(row).toMatchObject({
      status: "closed",
      providerConversationId: null,
      deliveryHint: null,
    });
  });

  it("can tell a stale webhook from someone new for 30 days, and then forgets who asked", async () => {
    const id = await request("running", { subject: "gone" });
    await closeRightsRequest(database, id, {
      outcome: "completed",
      at: days(-29),
    });
    expect(await lastErasedAt(database, "gone")).toEqual(days(-29));
    expect(await forgetErasedSubjects(database, now)).toBe(0);
    await closeRightsRequest(database, id, {
      outcome: "completed",
      at: days(-31),
    });
    expect(await forgetErasedSubjects(database, now)).toBe(1);
    expect(await lastErasedAt(database, "gone")).toBeUndefined();
  });

  it("forgets the second pass's hashes and person ref with who asked (finding 132)", async () => {
    const id = await request("running", { subject: "gone-late" });
    await database
      .update(rightsRequests)
      .set({ lateSubjects: ["gone-late", "gone-late-2"], latePersonRef: "ref" })
      .where(eq(rightsRequests.id, id));
    await closeRightsRequest(database, id, {
      outcome: "completed",
      at: days(-31),
    });
    await forgetErasedSubjects(database, now);
    const [row] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.id, id));
    expect(
      { lateSubjects: row?.lateSubjects, latePersonRef: row?.latePersonRef },
      "a closed erasure kept every hash of the person past its 30 days"
    ).toEqual({ lateSubjects: null, latePersonRef: null });
  });

  it("goes at the end of the 24 months the log is kept, and never while it is open", async () => {
    const open = await request("asked");
    const closed = await request("running");
    await closeRightsRequest(database, closed, {
      outcome: "answered",
      at: now,
    });
    await database.update(rightsRequests).set({ keepUntil: days(-1) });
    expect(await purgeEndedRequests(database, now)).toBe(1);
    const left = await database
      .select({ id: rightsRequests.id })
      .from(rightsRequests);
    expect(left.map((row) => row.id)).toEqual([open]);
  });
});

describe("what an operator sees", () => {
  it("lists what is open, soonest deadline first", async () => {
    const later = await request("asked");
    const sooner = await request("asked");
    const done = await request("running");
    await closeRightsRequest(database, done, { outcome: "answered", at: now });
    await database
      .update(rightsRequests)
      .set({ dueAt: days(30) })
      .where(eq(rightsRequests.id, later));
    await database
      .update(rightsRequests)
      .set({ dueAt: days(5) })
      .where(eq(rightsRequests.id, sooner));
    const rows = await listRightsRequests(database, {
      openOnly: true,
      limit: 10,
    });
    expect(rows.map((row) => row.id)).toEqual([sooner, later]);
  });

  it("counts them by kind and market, with how long the oldest has waited", async () => {
    await request("asked", { openedAt: days(-3) });
    await request("asked", { openedAt: days(-1) });
    const rows = await countOpenRightsRequests(database);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "erase", market: "us" });
    expect(Number(rows[0]?.open)).toBe(2);
    expect(Date.parse(String(rows[0]?.oldest))).toBe(days(-3).getTime());
  });
});

describe("the consent ledger", () => {
  const entry = (
    action: "given" | "withdrawn",
    at: Date,
    subjectHash = "subject"
  ) =>
    recordConsent(database, {
      subjectHash,
      channel: "telegram",
      market: "us",
      scope: "proactive",
      action,
      source: "natural_language",
      at,
    });
  const ends = async () =>
    database
      .select({ keepUntil: consentRecords.keepUntil })
      .from(consentRecords);

  it("adds a row for every change and rewrites none", async () => {
    await entry("given", days(-3));
    await entry("withdrawn", days(-2));
    await entry("given", days(-1));
    expect(await database.select().from(consentRecords)).toHaveLength(3);
  });

  it("ends a withdrawn scope's record on the market's schedule, and no standing one's", async () => {
    await entry("given", days(-3));
    await settleConsentEnds(database, { market: "us", keptMonths: 60 });
    expect((await ends())[0]?.keepUntil).toBeNull();

    await entry("withdrawn", days(-2));
    await settleConsentEnds(database, { market: "us", keptMonths: 60 });
    const ended = await ends();
    expect(ended).toHaveLength(2);
    for (const row of ended) {
      expect(row.keepUntil?.getUTCFullYear()).toBe(2031);
    }

    // They came back. Nothing about this scope ends now.
    await entry("given", days(-1));
    await settleConsentEnds(database, { market: "us", keptMonths: 60 });
    for (const row of await ends()) expect(row.keepUntil).toBeNull();
  });

  it("uses the market's own period, which is shorter in India", async () => {
    await recordConsent(database, {
      subjectHash: "indian",
      channel: "imessage",
      market: "in",
      scope: "proactive",
      action: "withdrawn",
      source: "stop_request",
      at: days(-2),
    });
    await settleConsentEnds(database, { market: "us", keptMonths: 60 });
    expect((await ends())[0]?.keepUntil).toBeNull();
    await settleConsentEnds(database, { market: "in", keptMonths: 12 });
    expect((await ends())[0]?.keepUntil?.getUTCFullYear()).toBe(2027);
  });

  it("goes once its end has come, and not a moment before", async () => {
    await entry("withdrawn", days(-2));
    await database.update(consentRecords).set({ keepUntil: days(1) });
    expect(await purgeEndedConsent(database, now)).toBe(0);
    await database.update(consentRecords).set({ keepUntil: days(-1) });
    expect(await purgeEndedConsent(database, now)).toBe(1);
  });

  it("refuses a source or a template that is anything but a code", async () => {
    await expect(
      recordConsent(database, {
        subjectHash: "s",
        channel: "telegram",
        scope: "proactive",
        action: "given",
        // SAFETY: what a bug would pass, and the table is what stops it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The table's check is what is under test.
        source: "they said: please stop messaging me" as never,
      })
    ).rejects.toThrow(/Failed query/u);
  });
});

describe("an export link", () => {
  async function link(tokenHash: string, expiresAt = minutes(60)) {
    const userId = `owner-${tokenHash}`;
    await database.insert(user).values({
      id: userId,
      name: "Messaging user",
      email: `${userId}@messaging.invalid`,
    });
    const requestId = await request("running", {
      kind: "export",
      userId,
    });
    await createExportLink(database, {
      tokenHash,
      requestId,
      userId,
      expiresAt,
    });
    return requestId;
  }

  it("works once, however many clicks", async () => {
    const requestId = await link("once");
    expect((await claimExportLink(database, "once", now))?.requestId).toBe(
      requestId
    );
    expect(await claimExportLink(database, "once", now)).toBeUndefined();
  });

  it("does nothing past its time", async () => {
    await link("late", minutes(-1));
    expect(await claimExportLink(database, "late", now)).toBeUndefined();
  });

  it("does nothing for a token nobody issued", async () => {
    expect(await claimExportLink(database, "nobody", now)).toBeUndefined();
  });

  it("has its one use back when the file could not be made", async () => {
    await link("failed");
    await claimExportLink(database, "failed", now);
    await releaseExportLink(database, "failed");
    expect(await claimExportLink(database, "failed", now)).toBeDefined();
  });

  it("closes its request as unused when it lapses, and then goes", async () => {
    const requestId = await link("unused", minutes(-1));
    expect(await closeUnusedExports(database, now)).toBe(1);
    const [row] = await database
      .select()
      .from(rightsRequests)
      .where(eq(rightsRequests.id, requestId));
    expect(row).toMatchObject({ status: "closed", outcome: "link_expired" });
    expect(await purgeEndedExportLinks(database, now)).toBe(1);
  });

  it("never holds anything but a hash", async () => {
    const columns = Object.keys(exportLinks);
    expect(columns).toContain("tokenHash");
    expect(columns).not.toContain("token");
  });
});

describe("a signed receipt", () => {
  it("goes at the end of what it was kept for", async () => {
    const body = {
      version: 1,
      id: "6f4e1c9a-1111-4a2b-8c3d-0123456789ab",
      requestedAt: now.toISOString(),
      completedAt: now.toISOString(),
      market: "us",
      deleted: [],
      held: [],
      outside: [],
      channel: "telegram",
      incomplete: [],
      elsewhere: [],
    } as const;
    await database.insert(erasureReceipts).values({
      id: body.id,
      body: {
        ...body,
        deleted: [...body.deleted],
        held: [...body.held],
        outside: [...body.outside],
        incomplete: [...body.incomplete],
        elsewhere: [...body.elsewhere],
      },
      keyId: "k",
      signature: "s",
      keepUntil: days(1),
    });
    expect(await purgeEndedReceipts(database, now)).toBe(0);
    expect(await purgeEndedReceipts(database, days(2))).toBe(1);
  });
});

describe("a break-glass grant", () => {
  async function grant(expiresAt: Date) {
    count += 1;
    await client.query(
      `INSERT INTO "user" (id, name, email) VALUES ('bg', 'x', 'bg@messaging.invalid') ON CONFLICT DO NOTHING`
    );
    const made = await client.query<{ id: string }>(
      `INSERT INTO conversations (channel, provider_conversation_id, user_id, market)
       VALUES ('telegram', $1, 'bg', 'us') RETURNING id::text AS id`,
      [`bg-${String(count)}`]
    );
    return openBreakGlass(database, {
      conversationId: made.rows[0]?.id ?? "",
      subjectHash: "s",
      openedBy: "alice",
      reasonCode: "debugging",
      expiresAt,
    });
  }

  it("reads only while it is open and inside its time", async () => {
    const id = await grant(minutes(60));
    expect(await readLiveBreakGlass(database, id, now)).toBeDefined();
    expect(await readLiveBreakGlass(database, id, minutes(61))).toBeUndefined();
  });

  it("is closed by the job once it has lapsed, so a list of what is open tells the truth", async () => {
    const lapsed = await grant(minutes(-1));
    const live = await grant(minutes(60));
    const closed = await closeLapsedBreakGlass(database, now);
    expect(closed.map((row) => row.id)).toEqual([lapsed]);
    const [row] = await database
      .select()
      .from(breakGlassGrants)
      .where(and(eq(breakGlassGrants.id, live)));
    expect(row?.closedAt).toBeNull();
  });
});
