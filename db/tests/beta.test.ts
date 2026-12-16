/**
 * Beta invites on real SQL: single use, capped, bound to a market, on the ledger, and taken back
 * off the allowlist when revoked. Made-up markets and hashes. Decision LB2.
 */
import { PGlite } from "@electric-sql/pglite";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  acceptBetaInvite,
  cohortCounts,
  extendBetaWindow,
  forgetBetaTester,
  holdBetaInvite,
  issueBetaInvite,
  listBetaInvites,
  markWindowNoticed,
  revokeBetaInvite,
  windowEndedFor,
  windowOfTester,
  windowsEnded,
  windowsToNotice,
} from "@db/services/beta";

const client = new PGlite();
const database = drizzle(client);
const { keyring } = readAuditKeyring(() => undefined, false);
const now = Date.parse("2026-11-07T12:00:00Z");
const hour = 60 * 60 * 1000;
const tester = "1".repeat(64);
const stranger = "2".repeat(64);
const cap = 2;

const issue = (market = "au", at = now) =>
  issueBetaInvite(database, {
    ceiling: 50,
    market,
    issuedBy: "founder-test",
    hours: 48,
    now: at,
    keyring,
    actor: { kind: "operator", id: "founder-test" },
    refusal: (taken) => (taken >= cap ? "beta.cap_reached" : undefined),
  });

const accept = (input: {
  subject: string;
  market?: string;
  code?: string;
  at?: number;
}) =>
  acceptBetaInvite(database, {
    ceiling: 50,
    subject: input.subject,
    market: input.market ?? "au",
    channel: "telegram",
    code: input.code,
    now: input.at ?? now,
    keyring,
    running: [],
    refusal: (invite, accepted) => {
      if (invite.revokedAt !== undefined) return "beta.invite_revoked";
      if (invite.acceptedAt !== undefined) return "beta.invite_used";
      if (invite.expiresAt <= (input.at ?? now)) return "beta.invite_expired";
      if (invite.market !== (input.market ?? "au"))
        return "beta.invite_wrong_market";
      return accepted >= cap ? "beta.cap_reached" : undefined;
    },
  });

async function allowlist(market = "au") {
  const [row] = await database
    .select()
    .from(controlPlaneOverrides)
    .where(eq(controlPlaneOverrides.path, `markets.${market}.beta.allowlist`));
  return row?.value;
}

/** The ledger keeps every row, so a test reads only what was added after its start. */
let ledgerStart: string[] = [];
async function allLedgerTypes() {
  const rows = await database
    .select({ type: auditEvents.type })
    .from(auditEvents);
  return rows.map((row) => row.type);
}
async function ledgerTypes() {
  const left = [...ledgerStart];
  return (await allLedgerTypes())
    .filter((type) => {
      const index = left.indexOf(type);
      if (index === -1) return true;
      left.splice(index, 1);
      return false;
    })
    .toSorted();
}

const issued = async (market = "au", at = now) => {
  const result = await issue(market, at);
  if (result.invite === undefined) throw new Error(result.refused);
  return result.invite;
};

beforeAll(async () => {
  // The migrations, then the tree's schema beyond them: the cohort and window columns arrive in
  // the round's one migration (WX1).
  await applyTreeSchema(client, database);
});

beforeEach(async () => {
  await database.delete(betaInvites);
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
  ledgerStart = await allLedgerTypes();
});

afterAll(async () => {
  await client.close();
});

describe("beta invites", () => {
  it("stores a hash of the code and never the code", async () => {
    const invite = await issued();
    expect(invite.code).toMatch(/^inv-[a-z2-9]{12}$/u);
    expect(invite.expiresAt).toBe(now + 48 * hour);
    const [row] = await database.select().from(betaInvites);
    expect(row?.codeHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(row)).not.toContain(invite.code.slice(4));
  });

  it("lets one tester in through a held Telegram link, puts them on the allowlist and the ledger", async () => {
    const invite = await issued();
    expect(
      await holdBetaInvite(database, {
        code: invite.code,
        subject: tester,
        now,
      })
    ).toBe(true);
    // Someone else cannot take a link another person already opened.
    expect(
      await holdBetaInvite(database, {
        code: invite.code,
        subject: stranger,
        now,
      })
    ).toBe(false);
    const result = await accept({ subject: tester });
    expect(result).toMatchObject({ already: false });
    expect(await allowlist()).toEqual([tester]);
    const audit = await database.select().from(controlPlaneOverrideAudit);
    expect(audit.map((row) => row.actor)).toEqual(["beta-invite"]);
    // The allowlist row it stored is on the ledger too, or the night's verify reads it as put in
    // behind the ledger's back (`override_unrecorded`, decision DOP1).
    expect(await ledgerTypes()).toEqual([
      "beta.invite_accepted",
      "beta.invite_issued",
      "config.override_set",
    ]);
  });

  it("is single use: a second person with the same code is refused", async () => {
    const invite = await issued();
    expect(await accept({ subject: tester, code: invite.code })).toMatchObject({
      already: false,
    });
    expect(await accept({ subject: stranger, code: invite.code })).toEqual({
      refused: "beta.invite_used",
    });
    expect(await allowlist()).toEqual([tester]);
  });

  it("is bound to its market and refuses a number from another", async () => {
    const invite = await issued("au");
    expect(
      await accept({ subject: tester, code: invite.code, market: "in" })
    ).toEqual({
      refused: "beta.invite_wrong_market",
    });
    expect(await allowlist("in")).toBeUndefined();
    expect(await allowlist("au")).toBeUndefined();
  });

  it("is short lived", async () => {
    const invite = await issued();
    const later = now + 49 * hour;
    expect(
      await holdBetaInvite(database, {
        code: invite.code,
        subject: tester,
        now: later,
      })
    ).toBe(false);
    expect(
      await accept({ subject: tester, code: invite.code, at: later })
    ).toEqual({
      refused: "beta.invite_expired",
    });
  });

  it("caps a market, counting open invites, and frees a place when one is revoked", async () => {
    const first = await issued();
    await issued();
    expect(await issue()).toEqual({ refused: "beta.cap_reached" });
    // Another market has its own count.
    await issued("in");
    const revoked = await revokeBetaInvite(database, {
      id: first.id,
      by: "founder-test",
      reason: "Made by mistake",
      now,
      keyring,
      running: () => [],
    });
    expect(revoked).toMatchObject({ outcome: "revoked", testerRemoved: false });
    await issued();
    // Expired invites stop counting too.
    expect((await issue("au", now + 49 * hour)).invite?.code).toMatch(/^inv-/u);
  });

  it("takes a tester back off the allowlist when their invite is revoked", async () => {
    const invite = await issued();
    await accept({ subject: tester, code: invite.code });
    const second = await issued();
    await accept({ subject: stranger, code: second.code });
    expect(await allowlist()).toEqual([tester, stranger]);
    const revoked = await revokeBetaInvite(database, {
      id: invite.id,
      by: "founder-test",
      reason: "Left the beta",
      now,
      keyring,
      running: () => [],
    });
    expect(revoked).toMatchObject({ outcome: "revoked", testerRemoved: true });
    expect(await allowlist()).toEqual([stranger]);
    expect(await accept({ subject: tester, code: invite.code })).toEqual({
      refused: "beta.invite_revoked",
    });
    expect(
      await revokeBetaInvite(database, {
        id: invite.id,
        by: "founder-test",
        reason: "again",
        now,
        keyring,
        running: () => [],
      })
    ).toEqual({ outcome: "already" });
    expect(
      (await ledgerTypes()).filter((type) => type === "beta.invite_revoked")
    ).toHaveLength(1);
  });

  it("keeps whoever was already listed when it adds a tester", async () => {
    const invite = await issued();
    const listed = "3".repeat(64);
    await acceptBetaInvite(database, {
      ceiling: 50,
      subject: tester,
      market: "au",
      channel: "imessage",
      code: invite.code,
      now,
      keyring,
      running: [listed],
      refusal: () => undefined,
    });
    expect(await allowlist()).toEqual([listed, tester]);
  });

  it("lets nobody in when the ledger cannot take the row", async () => {
    const invite = await issued();
    const result = acceptBetaInvite(database, {
      ceiling: 50,
      subject: tester,
      market: "au",
      channel: "telegram",
      code: invite.code,
      now,
      keyring: undefined,
      running: [],
      refusal: () => undefined,
    });
    await expect(result).rejects.toThrow(/keys are not available/u);
    expect(await allowlist()).toBeUndefined();
    const [row] = await database.select().from(betaInvites);
    expect(row?.acceptedAt).toBeNull();
  });

  it("forgets a tester who deletes everything, and frees their place", async () => {
    const invite = await issued();
    await accept({ subject: tester, code: invite.code });
    const second = await issued();
    await holdBetaInvite(database, { code: second.code, subject: tester, now });
    expect(await allowlist()).toEqual([tester]);
    await database.transaction((transaction) =>
      forgetBetaTester(transaction, { subject: tester, now })
    );
    expect(await allowlist()).toEqual([]);
    const rows = await database.select().from(betaInvites);
    expect(JSON.stringify(rows)).not.toContain(tester);
    expect(rows.find((row) => row.id === invite.id)?.revokedBy).toBe("erasure");
    // The place it took is free again, and the open one still counts.
    expect((await issue()).invite?.code).toMatch(/^inv-/u);
  });

  it("answers nothing for someone holding no invite, and lists without codes", async () => {
    expect(await accept({ subject: tester })).toBeUndefined();
    await issued();
    const [listed] = await listBetaInvites(database, "au");
    expect(Object.keys(listed ?? {})).not.toContain("codeHash");
  });
});

describe("cohorts and windows (B6; decisions TV3 to TV5)", () => {
  const day = 24 * hour;
  const windowed = async (
    days: number,
    cohort: "investor" | "everyday" = "investor"
  ) => {
    const result = await issueBetaInvite(database, {
      ceiling: 50,
      market: "au",
      issuedBy: "founder-test",
      hours: 48,
      now,
      keyring,
      actor: { kind: "operator", id: "founder-test" },
      refusal: () => undefined,
      cohort,
      windowDays: days,
    });
    if (result.invite === undefined) throw new Error(result.refused);
    return result.invite;
  };

  it("keeps a cohort and a window on the invite, and lists them, never the code", async () => {
    const invite = await windowed(30);
    const [listed] = await listBetaInvites(database, "au");
    expect(listed).toMatchObject({
      id: invite.id,
      cohort: "investor",
      windowDays: 30,
      noticedSoonAt: null,
      noticedLastAt: null,
    });
    expect(JSON.stringify(listed)).not.toContain(invite.code.slice(4));
  });

  it("refuses a word where a cohort goes, and a window past 90 days, in the database itself", async () => {
    const invite = await windowed(30);
    await expect(
      client.query(
        "update beta_invites set cohort = 'Yash Sharma' where id = $1",
        [invite.id]
      )
    ).rejects.toThrow(/beta_invites_cohort_check/u);
    await expect(
      client.query("update beta_invites set window_days = 365 where id = $1", [
        invite.id,
      ])
    ).rejects.toThrow(/beta_invites_window_check/u);
  });

  it("counts the window from the day it is spent, and owes its lines once each", async () => {
    const invite = await windowed(30);
    // Nothing is owed by an invite nobody has spent.
    expect(
      await windowsToNotice(database, { now: now + 23 * day, limit: 10 })
    ).toEqual([]);
    const spentAt = now + 2 * hour;
    await accept({ subject: tester, code: invite.code, at: spentAt });
    expect(await windowOfTester(database, tester)).toEqual({
      acceptedAt: spentAt,
      days: 30,
      cohort: "investor",
    });
    const [owed] = await windowsToNotice(database, {
      now: spentAt + 23 * day,
      limit: 10,
    });
    expect(owed).toEqual({
      id: invite.id,
      market: "au",
      tester,
      window: {
        acceptedAt: spentAt,
        days: 30,
        soonSentAt: undefined,
        lastSentAt: undefined,
      },
    });
    expect(
      await markWindowNoticed(database, {
        id: invite.id,
        notice: "soon",
        at: spentAt + 23 * day,
      })
    ).toBe(true);
    // A second run marks nothing: the line went once.
    expect(
      await markWindowNoticed(database, {
        id: invite.id,
        notice: "soon",
        at: spentAt + 24 * day,
      })
    ).toBe(false);
    await markWindowNoticed(database, {
      id: invite.id,
      notice: "last",
      at: spentAt + 29 * day,
    });
    expect(
      await windowsToNotice(database, { now: spentAt + 29.5 * day, limit: 10 })
    ).toEqual([]);
  });

  it("lists a window as ended only at its end, and the end flow takes its tester off, on the ledger", async () => {
    const invite = await windowed(30);
    await accept({ subject: tester, code: invite.code });
    expect(await allowlist()).toEqual([tester]);
    expect(await windowsEnded(database, { now: now + 30 * day - 1 })).toEqual(
      []
    );
    const [ended] = await windowsEnded(database, { now: now + 30 * day });
    expect(ended).toMatchObject({
      id: invite.id,
      market: "au",
      windowDays: 30,
    });
    expect(await windowEndedFor(database, tester)).toBe(false);
    const done = await revokeBetaInvite(database, {
      id: invite.id,
      by: "founder-test",
      reason: "beta ended",
      now: now + 30 * day,
      keyring,
      running: () => [tester],
      windowEnded: true,
    });
    expect(done).toMatchObject({ outcome: "revoked", testerRemoved: true });
    expect(await allowlist()).toEqual([]);
    expect(await windowEndedFor(database, tester)).toBe(true);
    const [row] = await database
      .select({ reason: auditEvents.reasonCode })
      .from(auditEvents)
      .where(eq(auditEvents.type, "beta.invite_revoked"))
      .orderBy(desc(auditEvents.at))
      .limit(1);
    expect(row?.reason).toBe("window_ended");
    expect(await windowsEnded(database, { now: now + 31 * day })).toEqual([]);
  });

  it("says nothing ended for a tester taken off before their window's end", async () => {
    const invite = await windowed(30);
    await accept({ subject: stranger, code: invite.code });
    await revokeBetaInvite(database, {
      id: invite.id,
      by: "founder-test",
      reason: "Asked to leave",
      now: now + 5 * day,
      keyring,
      running: () => [stranger],
    });
    expect(await windowEndedFor(database, stranger)).toBe(false);
  });

  it("gives a window more days at a founder's word, owes its lines again, and puts it on the ledger", async () => {
    const invite = await windowed(30);
    await accept({ subject: tester, code: invite.code });
    await markWindowNoticed(database, {
      id: invite.id,
      notice: "soon",
      at: now + 23 * day,
    });
    const extended = await extendBetaWindow(database, {
      id: invite.id,
      days: (current) => Math.min(90, (current ?? 0) + 60),
      by: "founder-test",
      now: now + 24 * day,
      keyring,
    });
    expect(extended).toEqual({ outcome: "extended", market: "au", days: 90 });
    expect((await windowOfTester(database, tester))?.days).toBe(90);
    const [owed] = await windowsToNotice(database, {
      now: now + 83 * day,
      limit: 10,
    });
    expect(owed?.window.soonSentAt).toBeUndefined();
    expect(await ledgerTypes()).toContain("beta.window_extended");
    expect(
      (
        await extendBetaWindow(database, {
          id: "00000000-0000-4000-8000-000000000000",
          days: () => 10,
          by: "founder-test",
          now,
          keyring,
        })
      ).outcome
    ).toBe("unknown");
  });

  it("counts each market's and cohort's invites, never naming anyone", async () => {
    const one = await windowed(30);
    await windowed(30, "everyday");
    await accept({ subject: tester, code: one.code });
    const counts = await cohortCounts(database, { now: now + 25 * day });
    expect(counts).toEqual([
      {
        market: "au",
        cohort: "everyday",
        issued: 1,
        open: 0,
        testers: 0,
        endingSoon: 0,
        ended: 0,
        revoked: 0,
      },
      {
        market: "au",
        cohort: "investor",
        issued: 1,
        open: 0,
        testers: 1,
        endingSoon: 1,
        ended: 0,
        revoked: 0,
      },
    ]);
    expect(JSON.stringify(counts)).not.toContain(tester);
  });
});
