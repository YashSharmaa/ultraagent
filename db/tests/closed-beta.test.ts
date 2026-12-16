/**
 * The closed beta's places on real SQL (FD2; decisions CBT7 to CBT12): a waitlist entry the
 * founders accept gets a place bound to its number, counted against the cap, spent only by that
 * number's own proven message, which takes the waitlist row off; revoking takes it back; and its
 * optional email is sealed, the latest one kept, and gone in the same transaction that gives the
 * place (CBT20). Made-up numbers and hashes.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import {
  controlPlaneOverrideAudit,
  controlPlaneOverrides,
} from "@db/schema/control-plane";
import { waitlistEntries } from "@db/schema/waitlist";
import { readAuditKeyring } from "@db/services/audit/keys";
import {
  acceptBetaInvite,
  acceptFromWaitlist,
  forgetBetaTester,
  grantHolds,
  revokeBetaInvite,
  setPlaceTerms,
} from "@db/services/beta";
import {
  joinWaitlist,
  leaveWaitlist,
  listWaitlist,
  openWaitlistEmail,
} from "@db/services/waitlist";

const client = new PGlite();
const database = drizzle(client);
const { keyring } = readAuditKeyring(() => undefined, false);
const now = Date.parse("2026-11-24T12:00:00Z");
const secret = Buffer.alloc(32, 7).toString("base64");
const number = "+61491570006";
const numberHash = "a".repeat(32);
const otherHash = "b".repeat(32);
const tester = "1".repeat(32);
const stranger = "2".repeat(32);
const cap = 2;

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

beforeEach(async () => {
  await database.delete(betaInvites);
  await database.delete(waitlistEntries);
  await database.delete(controlPlaneOverrides);
  await database.delete(controlPlaneOverrideAudit);
});

afterAll(async () => {
  await client.close();
});

const join = (hash: string, email?: string) =>
  joinWaitlist(database, {
    numberHash: hash,
    number,
    country: "AU",
    market: "au",
    consentWording: "c".repeat(16),
    now,
    secretEncryptionKey: secret,
    keyring,
    email,
  });

const give = (hash = numberHash, at = now) =>
  acceptFromWaitlist(database, {
    testerDayMicros: 3_000_000,
    numberHash: hash,
    market: "au",
    issuedBy: "founder-test",
    days: 30,
    now: at,
    keyring,
    refusal: (taken) => (taken >= cap ? "beta.cap_reached" : undefined),
    how: "by_ref",
  });

const spend = (subject: string, hash: string, at = now) =>
  acceptBetaInvite(database, {
    ceiling: 50,
    subject,
    market: "au",
    channel: "telegram",
    numberHash: hash,
    now: at,
    keyring,
    running: [],
    refusal: (invite) =>
      invite.expiresAt <= at ? "beta.invite_expired" : undefined,
  });

const ledger = async () =>
  (await database.select().from(auditEvents)).map((row) => row.type);

describe("a place from the waitlist (CBT7)", () => {
  it("is a beta invite bound to the number, on the ledger, and counts against the cap", async () => {
    await join(numberHash);
    const first = await give();
    expect(first.granted?.id).toBeDefined();
    const [row] = await database.select().from(betaInvites);
    expect(row?.numberHash).toBe(numberHash);
    expect(row?.expiresAt.getTime()).toBe(now + 30 * 24 * 60 * 60 * 1000);
    expect(await ledger()).toContain("beta.waitlist_accepted");
    expect((await give(otherHash)).granted).toBeDefined();
    expect((await give("c".repeat(32))).refused).toBe("beta.cap_reached");
  });

  it("gives one number one place in force, and says it already has one", async () => {
    const first = await give();
    const again = await give();
    expect(again.already?.id).toBe(first.granted?.id);
    expect(await database.select().from(betaInvites)).toHaveLength(1);
  });

  it("holds on the sign-up page for that number in its market only, and nothing is written", async () => {
    await give();
    expect(await grantHolds(database, { numberHash, market: "au", now })).toBe(
      true
    );
    expect(await grantHolds(database, { numberHash, market: "in", now })).toBe(
      false
    );
    expect(
      await grantHolds(database, { numberHash: otherHash, market: "au", now })
    ).toBe(false);
  });
});

describe("spending a place by the proven number (CBT10)", () => {
  it("is spent by that number's own message, not by another's, and the waitlist row goes", async () => {
    await join(numberHash);
    await give();
    expect(await spend(stranger, otherHash)).toBeUndefined();
    const spent = await spend(tester, numberHash);
    expect(spent).toMatchObject({ already: false });
    const [row] = await database.select().from(betaInvites);
    expect(row?.acceptedBy).toBe(tester);
    expect(
      await database
        .select()
        .from(waitlistEntries)
        .where(eq(waitlistEntries.numberHash, numberHash))
    ).toEqual([]);
    const stored = await database.select().from(controlPlaneOverrides);
    expect(
      stored.find((entry) => entry.path === "markets.au.beta.allowlist")?.value
    ).toEqual([tester]);
    const accepted = (await database.select().from(auditEvents)).find(
      (event) => event.type === "beta.invite_accepted"
    );
    expect(accepted?.reasonCode).toBe("number_grant");
    // Spent once: the next message from the same number finds nothing left to spend.
    expect(await spend(stranger, numberHash)).toBeUndefined();
  });

  it("is not spent once it is out of date", async () => {
    await give();
    expect(
      await spend(tester, numberHash, now + 31 * 24 * 60 * 60 * 1000)
    ).toMatchObject({
      refused: "beta.invite_expired",
    });
  });
});

describe("taking a place back (CBT12)", () => {
  const revoke = (id: string) =>
    revokeBetaInvite(database, {
      id,
      by: "founder-test",
      reason: "Test over",
      now,
      keyring,
      running: () => [tester],
    });

  it("means an unspent one can no longer be spent, and keeps their place on the list", async () => {
    await join(numberHash);
    const given = await give();
    await revoke(given.granted?.id ?? "");
    expect(await grantHolds(database, { numberHash, market: "au", now })).toBe(
      false
    );
    expect(await spend(tester, numberHash)).toBeUndefined();
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
  });

  it("takes a tester who spent one off the allowlist at once", async () => {
    const given = await give();
    await spend(tester, numberHash);
    const done = await revoke(given.granted?.id ?? "");
    expect(done).toMatchObject({ outcome: "revoked", testerRemoved: true });
    const stored = await database.select().from(controlPlaneOverrides);
    expect(
      stored.find((entry) => entry.path === "markets.au.beta.allowlist")?.value
    ).toEqual([]);
  });
});

describe("the waitlist's optional email (CBT8, CBT20)", () => {
  it("keeps nothing when it is left out, adds none by a later join, and keeps the one it had when joined again blank (OBR5)", async () => {
    await join(otherHash);
    await join(otherHash, "late@example.com");
    expect(
      (await listWaitlist(database)).find(
        (each) => each.numberHash === otherHash
      )?.hasEmail
    ).toBe(false);
    await join(numberHash, "someone@example.com");
    await join(numberHash);
    const entry = (await listWaitlist(database)).find(
      (each) => each.numberHash === numberHash
    );
    expect(entry?.hasEmail).toBe(true);
    expect(entry?.sealedEmail).not.toContain("someone");
    expect(entry && openWaitlistEmail(entry, secret)).toBe(
      "someone@example.com"
    );
  });

  it("keeps the first email when the number joins again with another: the address is bound when the entry is made (OBR5)", async () => {
    await join(numberHash, "first@example.com");
    // Anyone who knows the number can join it again: that never replaces the address (OBR5).
    await join(numberHash, "second@example.com");
    const [entry] = await listWaitlist(database);
    expect(entry && openWaitlistEmail(entry, secret)).toBe("first@example.com");
    expect(await database.select().from(waitlistEntries)).toHaveLength(1);
  });

  it("is gone in the transaction that gives the place, even if nothing runs after it (CBT20)", async () => {
    await join(numberHash, "someone@example.com");
    const given = await give();
    // The place is given and nothing else runs, as if the command stopped right here: the address
    // is already deleted, and only the accept's own answer carries it, sealed, to print once.
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
    const [row] = await database.select().from(waitlistEntries);
    expect(row?.sealedEmail).toBeNull();
    const handed = given.granted?.sealedEmail ?? null;
    expect(handed).not.toBeNull();
    expect(handed).not.toContain("someone");
    expect(openWaitlistEmail({ numberHash, sealedEmail: handed }, secret)).toBe(
      "someone@example.com"
    );
    // Asked again, the place is already given and no address comes back.
    expect(await give()).toMatchObject({ already: { spent: false } });
  });

  it("goes with the row when the number is taken off the list", async () => {
    await join(numberHash, "someone@example.com");
    await leaveWaitlist(database, { numberHashes: [numberHash], now, keyring });
    expect(await database.select().from(waitlistEntries)).toEqual([]);
    // Joining again blank brings nothing back.
    await join(numberHash);
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
  });

  it("stays when no place is given, and is nothing when there was none", async () => {
    await join(numberHash, "someone@example.com");
    await join(otherHash);
    const refused = await acceptFromWaitlist(database, {
      testerDayMicros: 3_000_000,
      numberHash,
      market: "au",
      issuedBy: "founder-test",
      days: 30,
      now,
      keyring,
      refusal: () => "beta.cap_reached",
      how: "by_ref",
    });
    expect(refused.refused).toBe("beta.cap_reached");
    const entries = await listWaitlist(database);
    expect(
      entries.find((each) => each.numberHash === numberHash)?.hasEmail
    ).toBe(true);
    expect((await give(otherHash)).granted?.sealedEmail).toBeNull();
  });

  it("keeps no email a later join brings, while the place it was for is open or once it is gone (OBR5)", async () => {
    await join(numberHash, "first@example.com");
    const given = await give();
    // The place took its email: a later one would never be used, so none is kept.
    await join(numberHash, "later@example.com");
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
    await revokeBetaInvite(database, {
      id: given.granted?.id ?? "",
      by: "founder-test",
      reason: "Test over",
      now,
      keyring,
      running: () => [tester],
    });
    // The place was taken back: the entry is still the one made before, so a join adds none.
    await join(numberHash, "again@example.com");
    expect((await listWaitlist(database))[0]?.hasEmail).toBe(false);
  });
});

describe("a seat in the market of places alone (CBA3)", () => {
  const home = "closed-beta";
  const seat = (hash = numberHash) =>
    acceptFromWaitlist(database, {
      testerDayMicros: 3_000_000,
      numberHash: hash,
      market: home,
      issuedBy: "founder-test",
      days: 30,
      now,
      keyring,
      refusal: (taken) => (taken >= cap ? "beta.cap_reached" : undefined),
      how: "by_ref",
      seatedFrom: "gh",
    });
  const spendIn = (market: string, subject = tester) =>
    acceptBetaInvite(database, {
      ceiling: 50,
      subject,
      market,
      channel: "telegram",
      numberHash,
      now,
      keyring,
      running: [],
      runningSeats: {},
      refusal: () => undefined,
    });
  const stored = async () =>
    Object.fromEntries(
      (await database.select().from(controlPlaneOverrides)).map((row) => [
        row.path,
        row.value,
      ])
    );

  it("keeps where they are from on the place's row and on the ledger, never their number", async () => {
    await seat();
    const [row] = await database.select().from(betaInvites);
    expect(row?.market).toBe(home);
    expect(row?.seatedFrom).toBe("gh");
    const reasons = (await database.select().from(auditEvents)).map(
      (event) => event.reasonCode
    );
    expect(reasons).toContain("by_ref.from.gh");
  });

  it("lists and seats them in one transaction when it is spent", async () => {
    await seat();
    const spent = await spendIn(home);
    expect(spent).toMatchObject({ already: false });
    expect(await stored()).toEqual({
      [`markets.${home}.beta.allowlist`]: [tester],
      [`markets.${home}.beta.seats`]: { [tester]: "gh" },
    });
  });

  it("is never spent in another market than the one it was given in", async () => {
    await seat();
    expect(await spendIn("gh")).toEqual({
      refused: "beta.invite_wrong_market",
    });
    expect(await stored()).toEqual({});
    const [row] = await database.select().from(betaInvites);
    expect(row?.acceptedAt).toBeNull();
  });

  it("goes with the list on revoke, and with everything on erasure", async () => {
    const first = await seat();
    await spendIn(home);
    await revokeBetaInvite(database, {
      id: first.granted?.id ?? "",
      by: "founder-test",
      reason: "Changed our minds",
      now,
      keyring,
      running: () => [tester],
      runningSeats: () => ({ [tester]: "gh" }),
    });
    expect(await stored()).toEqual({
      [`markets.${home}.beta.allowlist`]: [],
      [`markets.${home}.beta.seats`]: {},
    });

    await database.delete(betaInvites);
    await seat(otherHash);
    await acceptBetaInvite(database, {
      ceiling: 50,
      subject: stranger,
      market: home,
      channel: "telegram",
      numberHash: otherHash,
      now,
      keyring,
      running: [],
      runningSeats: {},
      refusal: () => undefined,
    });
    await database.transaction((transaction) =>
      forgetBetaTester(transaction, { subject: stranger, now })
    );
    expect(await stored()).toEqual({
      [`markets.${home}.beta.allowlist`]: [],
      [`markets.${home}.beta.seats`]: {},
    });
  });
});

describe("a place's own terms, through its spend, a change and its end (CBA12)", () => {
  const stored = async () =>
    Object.fromEntries(
      (await database.select().from(controlPlaneOverrides)).map((row) => [
        row.path,
        row.value,
      ])
    );

  it("goes with the place as it is spent, changes by setPlaceTerms in one transaction, and goes with a revoke", async () => {
    await join(numberHash);
    const given = await acceptFromWaitlist(database, {
      testerDayMicros: 3_000_000,
      numberHash,
      market: "au",
      issuedBy: "founder-test",
      days: 30,
      now,
      keyring,
      refusal: () => undefined,
      how: "by_ref",
      level: "founder",
      windowDays: 30,
    });
    const id = given.granted?.id ?? "";
    const [row] = await database.select().from(betaInvites);
    expect(row).toMatchObject({ level: "founder", windowDays: null });
    expect(await spend(tester, numberHash)).toMatchObject({ already: false });
    expect((await stored())["markets.au.beta.terms"]).toEqual({
      [tester]: { level: "founder" },
    });
    const paused = await setPlaceTerms(database, {
      testerDayMicros: 3_000_000,
      id,
      change: { paused: true, off: ["imageGeneration"], level: "tester" },
      by: "founder-test",
      reason: "A pause",
      now,
      keyring,
      runningTerms: () => ({}),
      refusal: () => undefined,
    });
    expect(paused).toMatchObject({ outcome: "set", spent: true });
    expect((await stored())["markets.au.beta.terms"]).toEqual({
      [tester]: { off: ["imageGeneration"], paused: true },
    });
    expect(await ledger()).toContain("beta.terms_changed");
    const founders = await setPlaceTerms(database, {
      testerDayMicros: 3_000_000,
      id,
      change: { level: "founder" },
      by: "founder-test",
      reason: "Back",
      now,
      keyring,
      runningTerms: () => ({}),
      refusal: ({ becomesFounder, founders: count }) =>
        becomesFounder && count >= 0 ? "No more founder level." : undefined,
    });
    expect(founders).toEqual({
      outcome: "refused",
      refused: "No more founder level.",
    });
    await revokeBetaInvite(database, {
      id,
      by: "founder-test",
      reason: "Done",
      now,
      keyring,
      running: () => [tester],
      runningTerms: () => ({}),
    });
    expect((await stored())["markets.au.beta.terms"]).toEqual({});
  });

  it("counts every live founder-level place inside the accept's own transaction, under the lock over every place (CBA14)", async () => {
    const other = "e".repeat(64);
    await join(numberHash);
    await join(other);
    const seen: number[] = [];
    const founderAt = (hash: string) =>
      acceptFromWaitlist(database, {
        testerDayMicros: 3_000_000,
        numberHash: hash,
        market: "au",
        issuedBy: "founder-test",
        days: 30,
        now,
        keyring,
        refusal: (_taken, _everywhere, founders) => {
          seen.push(founders);
          return founders >= 1 ? "beta.founder_level_full" : undefined;
        },
        how: "by_ref",
        level: "founder",
      });
    expect((await founderAt(numberHash)).granted).toBeDefined();
    expect(await founderAt(other)).toEqual({
      refused: "beta.founder_level_full",
    });
    expect(seen).toEqual([0, 1]);
    expect(await database.select().from(betaInvites)).toHaveLength(1);
  });

  it("counts a tester-level place given a day above a tester's against founder level's most (OBR8)", async () => {
    const other = "e".repeat(64);
    await join(numberHash);
    await join(other);
    const given = await acceptFromWaitlist(database, {
      testerDayMicros: 3_000_000,
      numberHash,
      market: "au",
      issuedBy: "founder-test",
      days: 30,
      now,
      keyring,
      refusal: () => undefined,
      how: "by_ref",
    });
    const raise = (day: number) =>
      setPlaceTerms(database, {
        testerDayMicros: 3_000_000,
        id: given.granted?.id ?? "",
        change: { dayMicros: day, windowDays: null },
        by: "founder-test",
        reason: "A founder's day by hand",
        now,
        keyring,
        runningTerms: () => ({}),
        refusal: ({ becomesFounder, founders }) =>
          becomesFounder && founders >= 0
            ? "Founder level is full."
            : undefined,
      });
    // A tester's own day at or below a tester's is a tester's.
    expect(await raise(3_000_000)).toMatchObject({ outcome: "set" });
    expect(await raise(30_000_000)).toEqual({
      outcome: "refused",
      refused: "Founder level is full.",
    });
    // Once there by a lower bar, the high-day place counts for the next accept at founder level.
    await setPlaceTerms(database, {
      testerDayMicros: 3_000_000,
      id: given.granted?.id ?? "",
      change: { dayMicros: 30_000_000 },
      by: "founder-test",
      reason: "Allowed",
      now,
      keyring,
      runningTerms: () => ({}),
      refusal: () => undefined,
    });
    const seen: number[] = [];
    await acceptFromWaitlist(database, {
      testerDayMicros: 3_000_000,
      numberHash: other,
      market: "au",
      issuedBy: "founder-test",
      days: 30,
      now,
      keyring,
      refusal: (_taken, _everywhere, founders) => {
        seen.push(founders);
        return undefined;
      },
      how: "by_ref",
      level: "founder",
    });
    expect(seen).toEqual([1]);
  });

  it("is gone with an erasure", async () => {
    await join(numberHash);
    await acceptFromWaitlist(database, {
      testerDayMicros: 3_000_000,
      numberHash,
      market: "au",
      issuedBy: "founder-test",
      days: 30,
      now,
      keyring,
      refusal: () => undefined,
      how: "by_ref",
      level: "founder",
    });
    await spend(tester, numberHash);
    await database.transaction((transaction) =>
      forgetBetaTester(transaction, { subject: tester, now })
    );
    expect((await stored())["markets.au.beta.terms"]).toEqual({});
  });
});
