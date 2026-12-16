/**
 * A founder's invite of a lead on the landing site's list (WLA1, WLA3 to WLA5, WLA8, WLA9), on real
 * SQL and the real ledger: a single-use link of its own on the lead's row, no place made until proof,
 * refused for a lead unknown, blocked, due, sent and open, or placed, and where live places and open
 * links reach the file's one ceiling; the same link again after failed sends, a new one after it
 * lapsed; and blocks of a lead or an email domain that take an open link or an unspent place back.
 * Made-up people.
 */
import { createHash, createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { waitlistInvite } from "@config/settings";
import { isInviteCode } from "@core/beta/invite";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import {
  waitlistBlockedDomains,
  waitlistBlockedLeads,
  waitlistLeads,
} from "@db/schema/waitlist";
import {
  keyedRef,
  readAuditKeyring,
  systemRefKey,
} from "@db/services/audit/keys";
import { inviteCodeHash } from "@db/services/beta";
import { consentWordingDigest } from "@db/services/waitlist";
import {
  blockWaitlistDomain,
  blockWaitlistLead,
  claimWaitlistInvite,
  claimWaitlistWelcome,
  dueWaitlistWelcomes,
  forgetWaitlistLeads,
  inviteFailed,
  inviteSent,
  inviteWaitlistLead,
  joinWaitlistLead,
  leadBlocked,
  leadHashOf,
  leadHashOfRef,
  leadInviteState,
  leaveWaitlistLead,
  listBlockedDomains,
  listWaitlistLeads,
  openLeadInvite,
  placeThroughLeadLink,
  purgeWaitlistLeads,
  unblockWaitlistDomain,
  unblockWaitlistLead,
} from "@db/services/waitlist-leads";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { purposeKeyOf, subjectHash } from "@shared/identity/subject-hash";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const keyring = () => readAuditKeyring(readEnvironmentVariable, false).keyring;

const secret = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const hourMs = 60 * 60 * 1000;
const founder = "founder:0123456789abcdef";
const agreed = consentWordingDigest(controlPlane.copy.waitlistLead.consent);
const now = Date.parse("2026-12-12T12:00:00Z");

async function joined(
  email: string,
  at = now - hourMs,
  options: { readonly welcome?: boolean; readonly key?: string } = {}
) {
  await joinWaitlistLead(testDb, {
    email,
    name: "Avery Quill",
    consentWording: agreed,
    welcome: options.welcome ?? false,
    now: at,
    secretEncryptionKey: options.key ?? secret,
    keyring: keyring(),
  });
  return leadHashOf(email);
}

/** A key the leads were not sealed under, as after a rotation (F2). */
const otherSecret = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=";

const invite = (
  leadHash: string,
  input: {
    readonly at?: number;
    readonly hours?: number;
    readonly ceiling?: number;
  } = {}
) =>
  inviteWaitlistLead(testDb, {
    leadHash,
    hours: input.hours ?? waitlistInvite.usualHours,
    by: founder,
    ceiling: input.ceiling ?? 50,
    now: input.at ?? now,
    secretEncryptionKey: secret,
    keyring: keyring(),
  });

async function rowOf(leadHash: string) {
  const [row] = await testDb
    .select()
    .from(waitlistLeads)
    .where(eq(waitlistLeads.leadHash, leadHash));
  if (!row) throw new Error("The lead should be on the list.");
  return row;
}

/** The sweep's mark after a send, on the lead's link as it stands. */
async function sentOn(leadHash: string, at: number) {
  const { inviteLinkHash } = await rowOf(leadHash);
  await inviteSent(testDb, { leadHash, linkHash: inviteLinkHash ?? "" }, at);
}

async function stateOf(leadHash: string, at = now) {
  const lead = (await listWaitlistLeads(testDb)).find(
    (each) => each.leadHash === leadHash
  );
  if (!lead) throw new Error("The lead should be listed.");
  return leadInviteState(lead, at);
}

/** The place a lead's link gives at proof, with the rule passing, as the agent asks it. */
const proved = (linkHash: string, number = "+61491570006", at = now) =>
  placeThroughLeadLink(testDb, {
    linkHash,
    numberHash: subjectHash("waitlist", number),
    market: "au",
    days: 30,
    ceiling: 50,
    now: at,
    keyring: keyring(),
    refusal: () => undefined,
    inviterHolds: () => true,
    secretEncryptionKey: secret,
  });

async function ledgerTypes() {
  return (await testDb.select().from(auditEvents)).map(
    (row) => `${row.type}:${row.reasonCode ?? ""}`
  );
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  await testDb.delete(waitlistLeads);
  await testDb.delete(waitlistBlockedDomains);
  await testDb.delete(waitlistBlockedLeads);
  await testDb.delete(betaInvites);
  await testDb.delete(auditEvents);
});

afterAll(async () => {
  await pglite.close();
});

describe("a lead's invite is a single-use link of its own (WLA1, WLA3)", () => {
  it("stores the link by its hash, seals its code for the sweep, makes no place, and names the founder on the ledger", async () => {
    const lead = await joined("one@corp.example");
    expect(await invite(lead, { hours: 24 })).toEqual({
      outcome: "invited",
      expiresAt: now + 24 * hourMs,
    });
    const row = await rowOf(lead);
    const code = openLeadInvite(
      { leadHash: lead, sealedInvite: row.sealedInvite ?? "" },
      secret
    );
    expect(isInviteCode(code)).toBe(true);
    expect(row.inviteLinkHash).toBe(inviteCodeHash(code));
    expect(row.inviteExpiresAt?.getTime()).toBe(now + 24 * hourMs);
    expect(row.invitedBy).toBe(founder);
    expect(row.inviteDueAt?.getTime()).toBe(now);
    expect(row.inviteId).toBeNull();
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    const issued = (await testDb.select().from(auditEvents)).find(
      (event) => event.type === "beta.lead_invited"
    );
    expect(issued?.type).toBe("beta.lead_invited");
    expect(issued?.reasonCode).toBe("hours_24");
    expect(issued?.actorKind).toBe("operator");
    expect(JSON.stringify(issued)).not.toContain(code);
    expect(await stateOf(lead)).toBe("sending");
  });

  it("refuses, changing nothing, a lead unknown, hours out of range, a lead due, or one sent and still open", async () => {
    expect(await invite("ab".repeat(16))).toEqual({
      outcome: "refused",
      refused: "lead.unknown",
    });
    const lead = await joined("one@corp.example");
    for (const hours of [0, 169, 1.5]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      expect(await invite(lead, { hours })).toEqual({
        outcome: "refused",
        refused: "beta.hours_out_of_range",
      });
    }
    await invite(lead);
    const first = await rowOf(lead);
    expect(await invite(lead)).toEqual({
      outcome: "refused",
      refused: "lead.due",
    });
    await sentOn(lead, now);
    expect(await stateOf(lead)).toBe("sent");
    expect(await invite(lead, { at: now + hourMs })).toEqual({
      outcome: "refused",
      refused: "lead.invited",
    });
    expect((await rowOf(lead)).inviteLinkHash).toBe(first.inviteLinkHash);
  });

  it("sends the same link again after three failed sends while it is open, and a new one once it lapsed (WLA5)", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead, { hours: 2 });
    const first = await rowOf(lead);
    for (let tries = 0; tries < 3; tries += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each failure counted before the next.
      await inviteFailed(testDb, {
        leadHash: lead,
        linkHash: first.inviteLinkHash ?? "",
        dueAt: new Date(now),
        maxTries: 3,
      });
    }
    expect(await stateOf(lead)).toBe("failed");
    expect(await invite(lead, { at: now + hourMs })).toEqual({
      outcome: "again",
      expiresAt: now + 2 * hourMs,
    });
    const again = await rowOf(lead);
    expect(again.inviteLinkHash).toBe(first.inviteLinkHash);
    expect(again.inviteDueAt?.getTime()).toBe(now + hourMs);
    expect(again.inviteTries).toBe(0);
    // Sent, then run out: lapsed, and a founder's invite makes a new link.
    await sentOn(lead, now + hourMs);
    const later = now + 3 * hourMs;
    expect(await stateOf(lead, later)).toBe("lapsed");
    expect(await invite(lead, { at: later })).toMatchObject({
      outcome: "invited",
    });
    const anew = await rowOf(lead);
    expect(anew.inviteLinkHash).not.toBe(first.inviteLinkHash);
    expect(anew.invitedAt).toBeNull();
    expect(
      (await ledgerTypes()).filter((type) => type.startsWith("beta."))
    ).toEqual([
      "beta.lead_invited:hours_2",
      "beta.lead_invited:lead_resend",
      `beta.lead_invited:hours_${String(waitlistInvite.usualHours)}`,
    ]);
  });

  // CL-1 (WLA28): due, its link run out before any sweep reached it, it read 'Ran out' with 'Invite
  // again' on the page, and every invite was refused as already on its way.
  it("makes a new link for a lead still due whose link ran out before any sweep sent it", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead, { hours: 1 });
    const first = await rowOf(lead);
    const later = now + 2 * hourMs;
    expect(first.inviteDueAt).not.toBeNull();
    expect(await stateOf(lead, later)).toBe("lapsed");
    expect(await invite(lead, { at: later })).toEqual({
      outcome: "invited",
      expiresAt: later + waitlistInvite.usualHours * hourMs,
    });
    const anew = await rowOf(lead);
    expect(anew.inviteLinkHash).not.toBe(first.inviteLinkHash);
    expect(anew.inviteDueAt?.getTime()).toBe(later);
    expect(await stateOf(lead, later)).toBe("sending");
    // A sweep still holding the old row marks nothing: its marks match the old link's hash.
    await inviteSent(
      testDb,
      { leadHash: lead, linkHash: first.inviteLinkHash ?? "" },
      later
    );
    expect((await rowOf(lead)).invitedAt).toBeNull();
    // Still due with its link open: refused as on its way.
    expect(await invite(lead, { at: later + 1 })).toEqual({
      outcome: "refused",
      refused: "lead.due",
    });
  });

  it("refuses a lead whose link gave a place nobody took back, and invites one whose place was taken back", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const { inviteLinkHash } = await rowOf(lead);
    const placed = await proved(inviteLinkHash ?? "");
    expect(placed.outcome).toBe("granted");
    expect(await stateOf(lead)).toBe("placed");
    expect(await invite(lead)).toEqual({
      outcome: "refused",
      refused: "lead.spent",
    });
    await testDb
      .update(betaInvites)
      .set({ revokedAt: new Date(now), revokedBy: "test" });
    expect(await stateOf(lead)).toBe("lapsed");
    expect(await invite(lead)).toMatchObject({ outcome: "invited" });
  });
});

describe("room for an invite (WLA4)", () => {
  it("counts the leads' open links with the live places against the file's one ceiling", async () => {
    const one = await joined("one@corp.example");
    const two = await joined("two@corp.example");
    const three = await joined("three@corp.example");
    expect(await invite(one, { ceiling: 2 })).toMatchObject({
      outcome: "invited",
    });
    expect(await invite(two, { ceiling: 2 })).toMatchObject({
      outcome: "invited",
    });
    expect(await invite(three, { ceiling: 2 })).toEqual({
      outcome: "refused",
      refused: "beta.ceiling_reached",
    });
    expect((await rowOf(three)).inviteLinkHash).toBeNull();
    // A link that gave a place counts once, as the place; one run out frees its room.
    await proved((await rowOf(one)).inviteLinkHash ?? "");
    expect(await invite(three, { ceiling: 2 })).toEqual({
      outcome: "refused",
      refused: "beta.ceiling_reached",
    });
    const pastTwo = now + (waitlistInvite.usualHours + 1) * hourMs;
    expect(await invite(three, { ceiling: 2, at: pastTwo })).toMatchObject({
      outcome: "invited",
    });
  });

  it("lets one of two invites at once through where one place is left", async () => {
    const one = await joined("one@corp.example");
    const two = await joined("two@corp.example");
    const both = await Promise.all([
      invite(one, { ceiling: 1 }),
      invite(two, { ceiling: 1 }),
    ]);
    expect(both.map((done) => done.outcome).toSorted()).toEqual([
      "invited",
      "refused",
    ]);
  });
});

describe("the place a lead's link gives at proof (WLA2), at the service", () => {
  it("gives one place, from the lead's own issuer, on the ledger as the founders', and closes the link", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const { inviteLinkHash } = await rowOf(lead);
    const placed = await proved(inviteLinkHash ?? "");
    expect(placed.outcome).toBe("granted");
    const [place] = await testDb.select().from(betaInvites);
    expect(place?.issuedBy).toBe(`lead:${lead.slice(0, 16)}`);
    expect(place?.numberHash).toBe(subjectHash("waitlist", "+61491570006"));
    const row = await rowOf(lead);
    expect(row.inviteId).toBe(place?.id);
    expect(row.inviteLinkHash).toBeNull();
    expect(await ledgerTypes()).toContain("beta.waitlist_accepted:lead_link");
    expect(await ledgerTypes()).not.toContain(
      "beta.friend_invited:invite_link"
    );
    // A second number through the same link gets nothing.
    expect(await proved(inviteLinkHash ?? "", "+61491570007")).toEqual({
      outcome: "none",
    });
    expect(await testDb.select().from(betaInvites)).toHaveLength(1);
  });

  it("gives nothing for a link run out, a lead blocked, or an inviter no longer holding", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead, { hours: 1 });
    const { inviteLinkHash } = await rowOf(lead);
    const link = inviteLinkHash ?? "";
    expect(await proved(link, "+61491570006", now + 2 * hourMs)).toEqual({
      outcome: "none",
    });
    const gone = await placeThroughLeadLink(testDb, {
      linkHash: link,
      numberHash: subjectHash("waitlist", "+61491570006"),
      market: "au",
      days: 30,
      ceiling: 50,
      now,
      keyring: keyring(),
      refusal: () => undefined,
      inviterHolds: () => false,
    });
    expect(gone).toEqual({ outcome: "refused", refused: "lead.inviter_gone" });
    await testDb
      .update(waitlistLeads)
      .set({ blockedAt: new Date(now) })
      .where(eq(waitlistLeads.leadHash, lead));
    expect(await proved(link)).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });

  it("gives nothing where the rule refuses, and leaves the link open", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const { inviteLinkHash } = await rowOf(lead);
    const refused = await placeThroughLeadLink(testDb, {
      linkHash: inviteLinkHash ?? "",
      numberHash: subjectHash("waitlist", "+61491570006"),
      market: "au",
      days: 30,
      ceiling: 50,
      now,
      keyring: keyring(),
      refusal: () => "beta.market_closed_to_testers",
      inviterHolds: () => true,
    });
    expect(refused).toEqual({
      outcome: "refused",
      refused: "beta.market_closed_to_testers",
    });
    expect((await rowOf(lead)).inviteLinkHash).toBe(inviteLinkHash);
  });
});

// ADM-4 and ADM-5 (WLA25, WLA26): the founders read a lead's place and link as they stand.
describe("a lead's place and link as the founders read them", () => {
  it("reads a place never spent past its end as lapsed, and invites the lead anew", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const placed = await proved((await rowOf(lead)).inviteLinkHash ?? "");
    expect(placed).toMatchObject({ outcome: "granted" });
    expect(await stateOf(lead)).toBe("placed");
    const later = now + 31 * 24 * hourMs;
    expect(await stateOf(lead, later)).toBe("lapsed");
    expect(await invite(lead, { at: later })).toMatchObject({
      outcome: "invited",
    });
  });

  it("closes a link a number already placed used, and reads it run out from then", async () => {
    const first = await joined("one@corp.example");
    const second = await joined("two@corp.example");
    await invite(first);
    await invite(second);
    expect(
      await proved((await rowOf(first)).inviteLinkHash ?? "")
    ).toMatchObject({ outcome: "granted" });
    const at = now + hourMs;
    expect(
      await proved((await rowOf(second)).inviteLinkHash ?? "", undefined, at)
    ).toEqual({ outcome: "already" });
    const row = await rowOf(second);
    expect(row.inviteLinkHash).toBeNull();
    expect(row.inviteExpiresAt).toEqual(new Date(at));
    expect(await stateOf(second, at)).toBe("lapsed");
  });
});

// ADM-2 (WLA23): a domain block that races an invite can leave its link open; the proof reads the
// lead's email against the blocked domains itself, so that link never places.
describe("the proof reads the blocked domains itself (WLA23)", () => {
  it("gives no place where the lead's domain is blocked though its link was left open", async () => {
    const lead = await joined("one@corp.example");
    const other = await joined("two@other.example");
    await invite(lead);
    await invite(other);
    // As a block that committed while the invite was being made: the domain listed, the link open.
    await testDb
      .insert(waitlistBlockedDomains)
      .values({ domain: "corp.example", createdAt: new Date(now) });
    const { inviteLinkHash } = await rowOf(lead);
    expect(await proved(inviteLinkHash ?? "")).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    // With no key to read the email, no place while any domain is blocked.
    const unread = await placeThroughLeadLink(testDb, {
      linkHash: (await rowOf(other)).inviteLinkHash ?? "",
      numberHash: subjectHash("waitlist", "+61491570007"),
      market: "au",
      days: 30,
      ceiling: 50,
      now,
      keyring: keyring(),
      refusal: () => undefined,
      inviterHolds: () => true,
    });
    expect(unread).toEqual({ outcome: "refused", refused: "lead.blocked" });
    // A lead at another domain still places.
    expect(
      await proved((await rowOf(other)).inviteLinkHash ?? "", "+61491570008")
    ).toMatchObject({ outcome: "granted" });
    expect(await testDb.select().from(betaInvites)).toHaveLength(1);
  });
});

// F2 (WLA27): an email that will not open under the current key, as after a rotation, read as
// outside every blocked domain, so the proof gave a place to a lead at a blocked domain.
describe("a lead whose email will not open under this key, with a domain blocked (WLA27)", () => {
  it("reads it as under the blocked domain at the proof, the invite and the domain's block", async () => {
    const placedOne = await joined("one@corp.example", now - hourMs, {
      key: otherSecret,
    });
    const heldOne = await joined("two@corp.example", now - hourMs, {
      key: otherSecret,
    });
    const notYet = await joined("three@corp.example", now - hourMs, {
      key: otherSecret,
    });
    await invite(placedOne);
    await invite(heldOne);
    // As a block that committed while the invite was being made: the domain listed, links open.
    await testDb
      .insert(waitlistBlockedDomains)
      .values({ domain: "corp.example", createdAt: new Date(now) });
    expect(await proved((await rowOf(placedOne)).inviteLinkHash ?? "")).toEqual(
      { outcome: "refused", refused: "lead.blocked" }
    );
    expect(await invite(notYet)).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    // The domain's own block takes back the links of leads it cannot read.
    await testDb.delete(waitlistBlockedDomains);
    expect(
      await blockWaitlistDomain(testDb, {
        domain: "corp.example",
        by: founder,
        now,
        keyring: keyring(),
        secretEncryptionKey: secret,
        personal: waitlistInvite.personalDomains,
      })
    ).toEqual({ outcome: "blocked", domain: "corp.example", takenBack: 2 });
    expect((await rowOf(heldOne)).inviteLinkHash).toBeNull();
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });
});

// ADM-1 (WLA17): a block outlasts the person's own leave and a join again, by the lead's keyed hash
// alone, until a founder lifts it, the account goes, or 12 months from the block pass.
describe("a lead's block kept after its entry goes (WLA17)", () => {
  const block = (leadHash: string, at = now) =>
    blockWaitlistLead(testDb, {
      leadHash,
      by: founder,
      now: at,
      keyring: keyring(),
    });
  const unblock = (leadHash: string) =>
    unblockWaitlistLead(testDb, {
      leadHash,
      by: founder,
      now,
      keyring: keyring(),
    });
  const leave = (leadHash: string, by?: string) =>
    leaveWaitlistLead(testDb, { leadHash, now, keyring: keyring(), by });

  it("keeps a block across the person's own leave and a join again: still blocked, never invited, no place", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const { inviteLinkHash } = await rowOf(lead);
    expect(await block(lead)).toEqual({ outcome: "blocked" });
    expect(await leave(lead)).toBe(true);
    const [kept] = await testDb.select().from(waitlistBlockedLeads);
    // The keyed hash and two times, never the email or the name.
    expect(kept).toEqual({
      leadHash: lead,
      blockedAt: new Date(now),
      expiresAt: new Date(now + 365 * 24 * hourMs),
    });
    expect(JSON.stringify(kept)).not.toContain("corp.example");
    await joined("one@corp.example", now + hourMs);
    expect((await rowOf(lead)).blockedAt).toEqual(new Date(now));
    expect(await testDb.select().from(waitlistBlockedLeads)).toEqual([]);
    expect(await invite(lead, { at: now + hourMs })).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    expect(await proved(inviteLinkHash ?? "")).toEqual({ outcome: "none" });
    expect(await unblock(lead)).toEqual({ outcome: "unblocked" });
  });

  // F1 (WLA29): the welcome note promises a letter when their place is ready, which a block
  // withholds, so a blocked lead is never welcomed.
  it("sends no welcome to a blocked lead joined again, nor one blocked while its welcome was due", async () => {
    const lead = await joined("one@corp.example", now - hourMs, {
      welcome: true,
    });
    expect(await dueWaitlistWelcomes(testDb, 10)).toHaveLength(1);
    await block(lead);
    // The block takes the welcome back with the link.
    expect((await rowOf(lead)).welcomeDueAt).toBeNull();
    expect(await dueWaitlistWelcomes(testDb, 10)).toEqual([]);
    await leave(lead);
    await joined("one@corp.example", now + hourMs, { welcome: true });
    expect((await rowOf(lead)).blockedAt).toEqual(new Date(now));
    expect((await rowOf(lead)).welcomeDueAt).toBeNull();
    expect(await dueWaitlistWelcomes(testDb, 10)).toEqual([]);
    // A row left due and blocked under it (a block landing mid-sweep) is neither read nor claimed.
    await testDb
      .update(waitlistLeads)
      .set({ welcomeDueAt: new Date(now + hourMs) })
      .where(eq(waitlistLeads.leadHash, lead));
    expect(await dueWaitlistWelcomes(testDb, 10)).toEqual([]);
    expect(await claimWaitlistWelcome(testDb, lead)).toBe(false);
  });

  it("keeps it across a founder's removal too, and nothing for a lead that was not blocked", async () => {
    const blocked = await joined("one@corp.example");
    const open = await joined("two@corp.example");
    await block(blocked);
    expect(await leave(blocked, founder)).toBe(true);
    expect(await leave(open)).toBe(true);
    expect(
      (await testDb.select().from(waitlistBlockedLeads)).map(
        (row) => row.leadHash
      )
    ).toEqual([blocked]);
    await joined("two@corp.example", now + hourMs);
    expect((await rowOf(open)).blockedAt).toBeNull();
  });

  it("lets a founder lift a block whose entry went, by its ref, and a join again is then not blocked", async () => {
    const lead = await joined("one@corp.example");
    await block(lead);
    await leave(lead);
    expect(await leadHashOfRef(testDb, `l-${lead.slice(0, 8)}`)).toBe(lead);
    expect(await unblock(lead)).toEqual({ outcome: "unblocked" });
    expect(await testDb.select().from(waitlistBlockedLeads)).toEqual([]);
    expect(await ledgerTypes()).toContain(
      "waitlist.lead_unblocked:founder_unblock"
    );
    expect(await unblock(lead)).toEqual({
      outcome: "refused",
      refused: "lead.unknown",
    });
    await joined("one@corp.example", now + hourMs);
    expect((await rowOf(lead)).blockedAt).toBeNull();
    expect(await invite(lead, { at: now + hourMs })).toMatchObject({
      outcome: "invited",
    });
  });

  it("goes with the account whose email it is", async () => {
    const lead = await joined("one@corp.example");
    await block(lead);
    await leave(lead);
    expect(await forgetWaitlistLeads(testDb, ["One@Corp.Example"])).toBe(0);
    expect(await testDb.select().from(waitlistBlockedLeads)).toEqual([]);
  });

  it("goes 12 months from the block, by the sweep's purge, and a join after is not blocked", async () => {
    const lead = await joined("one@corp.example");
    await block(lead);
    await leave(lead);
    const yearOn = now + 365 * 24 * hourMs;
    await purgeWaitlistLeads(testDb, yearOn - hourMs);
    expect(await testDb.select().from(waitlistBlockedLeads)).toHaveLength(1);
    await purgeWaitlistLeads(testDb, yearOn + hourMs);
    expect(await testDb.select().from(waitlistBlockedLeads)).toEqual([]);
    await joined("one@corp.example", yearOn + 2 * hourMs);
    expect((await rowOf(lead)).blockedAt).toBeNull();
  });

  it("is not put back by a join after its 12 months, even before the sweep clears it", async () => {
    const lead = await joined("one@corp.example");
    await block(lead);
    await leave(lead);
    await joined("one@corp.example", now + 366 * 24 * hourMs);
    expect((await rowOf(lead)).blockedAt).toBeNull();
  });
});

// M4 and L1 (WLA18): the sweep's claim marks a row sent, so a mark that fails after a send never
// reads 'failed'; and the marks after a send act only on the link that was sent.
describe("the sweep's marks (WLA18)", () => {
  it("reads sent from its claim, so a founder's invite again is refused, and a failed send puts it back", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const { inviteLinkHash } = await rowOf(lead);
    const row = { leadHash: lead, linkHash: inviteLinkHash ?? "" };
    expect(await claimWaitlistInvite(testDb, row, now)).toBe(true);
    // The send went and its mark failed: nothing more is written.
    expect(await stateOf(lead)).toBe("sent");
    expect(await invite(lead, { at: now + hourMs })).toEqual({
      outcome: "refused",
      refused: "lead.invited",
    });
    // A failed send: due again, and after three, failed, so a founder sends it again.
    for (let tries = 0; tries < 3; tries += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each claim and failure in turn.
      await claimWaitlistInvite(testDb, row, now);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each claim and failure in turn.
      await inviteFailed(testDb, {
        ...row,
        dueAt: new Date(now),
        maxTries: 3,
      });
    }
    expect(await stateOf(lead)).toBe("failed");
    expect(await invite(lead, { at: now + hourMs })).toMatchObject({
      outcome: "again",
    });
  });

  it("marks only the link that was sent: a new link made while the old one was in flight stays due", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const old = {
      leadHash: lead,
      linkHash: (await rowOf(lead)).inviteLinkHash ?? "",
    };
    expect(await claimWaitlistInvite(testDb, old, now)).toBe(true);
    // A block, an unblock and an invite anew while that send is in flight.
    await blockWaitlistLead(testDb, {
      leadHash: lead,
      by: founder,
      now,
      keyring: keyring(),
    });
    await unblockWaitlistLead(testDb, {
      leadHash: lead,
      by: founder,
      now,
      keyring: keyring(),
    });
    expect(await invite(lead)).toMatchObject({ outcome: "invited" });
    await inviteSent(testDb, old, now);
    await inviteFailed(testDb, { ...old, dueAt: new Date(now), maxTries: 1 });
    const fresh = await rowOf(lead);
    expect(fresh.inviteLinkHash).not.toBe(old.linkHash);
    expect(fresh.inviteDueAt).toEqual(new Date(now));
    expect(fresh.invitedAt).toBeNull();
    expect(fresh.sealedInvite).not.toBeNull();
    expect(fresh.inviteTries).toBe(0);
    expect(await stateOf(lead)).toBe("sending");
  });
});

describe("blocking a lead (WLA8)", () => {
  it("keeps it listed, takes its open link back, refuses an invite, and unblocks", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    const by = { by: founder, now, keyring: keyring() };
    expect(await blockWaitlistLead(testDb, { leadHash: lead, ...by })).toEqual({
      outcome: "blocked",
    });
    const row = await rowOf(lead);
    expect(row.blockedAt?.getTime()).toBe(now);
    expect(row.inviteLinkHash).toBeNull();
    expect(row.inviteDueAt).toBeNull();
    expect(row.sealedInvite).toBeNull();
    expect(leadBlocked(row, "one@corp.example", [])).toBe("entry");
    expect(await invite(lead)).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    expect(await blockWaitlistLead(testDb, { leadHash: lead, ...by })).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    expect(
      await unblockWaitlistLead(testDb, { leadHash: lead, ...by })
    ).toEqual({ outcome: "unblocked" });
    expect(
      await unblockWaitlistLead(testDb, { leadHash: lead, ...by })
    ).toEqual({ outcome: "refused", refused: "lead.not_blocked" });
    expect(await invite(lead)).toMatchObject({ outcome: "invited" });
    expect(
      await blockWaitlistLead(testDb, { leadHash: "ab".repeat(16), ...by })
    ).toEqual({ outcome: "refused", refused: "lead.unknown" });
    expect(await ledgerTypes()).toEqual(
      expect.arrayContaining([
        "waitlist.lead_blocked:founder_block",
        "waitlist.lead_unblocked:founder_unblock",
      ])
    );
  });

  it("takes back a place its link gave that nobody spent, and leaves a spent one", async () => {
    const one = await joined("one@corp.example");
    const two = await joined("two@corp.example");
    await invite(one);
    await invite(two);
    await proved((await rowOf(one)).inviteLinkHash ?? "", "+61491570006");
    await proved((await rowOf(two)).inviteLinkHash ?? "", "+61491570007");
    const spentId = (await rowOf(two)).inviteId ?? "";
    await testDb
      .update(betaInvites)
      .set({ acceptedAt: new Date(now), acceptedBy: "cd".repeat(16) })
      .where(eq(betaInvites.id, spentId));
    const by = { by: founder, now, keyring: keyring() };
    await blockWaitlistLead(testDb, { leadHash: one, ...by });
    await blockWaitlistLead(testDb, { leadHash: two, ...by });
    const places = await testDb.select().from(betaInvites);
    expect(
      places.find(
        (place) =>
          place.id ===
          (places[0]?.id === spentId ? places[1]?.id : places[0]?.id)
      )?.revokedAt
    ).not.toBeNull();
    expect(places.find((place) => place.id === spentId)?.revokedAt).toBeNull();
  });

  it("takes back a place its link gave that nobody spent when the lead leaves (WLM39)", async () => {
    const lead = await joined("one@corp.example");
    await invite(lead);
    await proved((await rowOf(lead)).inviteLinkHash ?? "");
    expect(
      await leaveWaitlistLead(testDb, {
        leadHash: lead,
        now,
        keyring: keyring(),
      })
    ).toBe(true);
    const [place] = await testDb.select().from(betaInvites);
    expect(place?.revokedAt).not.toBeNull();
  });
});

describe("blocking an email domain (WLA9)", () => {
  const blocking = (domain: string) =>
    blockWaitlistDomain(testDb, {
      domain,
      by: founder,
      now,
      keyring: keyring(),
      secretEncryptionKey: secret,
      personal: waitlistInvite.personalDomains,
    });

  it("takes back the open links at it and under it, never a look-alike's, and refuses their invites", async () => {
    const at = await joined("one@corp.example");
    const under = await joined("two@mail.corp.example");
    const lookalike = await joined("three@notcorp.example");
    for (const lead of [at, under, lookalike]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      await invite(lead);
    }
    expect(await blocking(" Corp.Example. ")).toEqual({
      outcome: "blocked",
      domain: "corp.example",
      takenBack: 2,
    });
    expect((await rowOf(at)).inviteLinkHash).toBeNull();
    expect((await rowOf(under)).inviteLinkHash).toBeNull();
    expect((await rowOf(lookalike)).inviteLinkHash).not.toBeNull();
    expect(await listBlockedDomains(testDb)).toEqual(["corp.example"]);
    expect(await invite(at)).toEqual({
      outcome: "refused",
      refused: "lead.blocked",
    });
    expect(
      leadBlocked(await rowOf(under), "two@mail.corp.example", ["corp.example"])
    ).toBe("domain");
    // On the ledger by a hash of the domain alone.
    const rows = await testDb.select().from(auditEvents);
    expect(rows.map((row) => row.type)).toContain("waitlist.domain_blocked");
    expect(JSON.stringify(rows)).not.toContain("corp.example");
  });

  // D6 (WLA19): an unkeyed digest of a domain is a dictionary away from it.
  it("names a blocked domain on the ledger by a keyed hash, never one a dictionary reads", async () => {
    await blocking("corp.example");
    const [row] = await testDb
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "waitlist.domain_blocked"));
    const unkeyed = createHash("sha256")
      .update("waitlist-domain:corp.example")
      .digest("hex")
      .slice(0, 16);
    const keyed = createHmac("sha256", purposeKeyOf("waitlist.blocked-domain"))
      .update("corp.example")
      .digest("hex")
      .slice(0, 16);
    // The ledger keys a target under its own key: what it is handed is the keyed hash, not the
    // unkeyed one a dictionary of domains reads back.
    const ring = keyring();
    if (ring === undefined) throw new Error("The test's ledger has a keyring.");
    const ref = (target: string) =>
      keyedRef(systemRefKey(ring), "waitlist_domain", target);
    expect(row?.targetRef).toBe(ref(keyed));
    expect(row?.targetRef).not.toBe(ref(unkeyed));
  });

  it("refuses a personal-mail domain, one under it, one that is no hostname, and one blocked already", async () => {
    expect(await blocking("gmail.com")).toEqual({
      outcome: "refused",
      refused: "domain.personal",
    });
    expect(await blocking("eu.gmail.com")).toEqual({
      outcome: "refused",
      refused: "domain.personal",
    });
    // D3 (WLA21): above a personal-mail domain blocks its every user as surely as at it.
    expect(waitlistInvite.personalDomains).toEqual(
      expect.arrayContaining(["yahoo.co.uk", "yahoo.co.in"])
    );
    for (const parent of ["co.uk", "co.in", "Co.UK."]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      expect(await blocking(parent)).toEqual({
        outcome: "refused",
        refused: "domain.personal",
      });
    }
    for (const bad of [
      "localhost",
      "someone@corp.example",
      `${"a".repeat(250)}.com`,
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      expect(await blocking(bad)).toEqual({
        outcome: "refused",
        refused: "domain.invalid",
      });
    }
    await blocking("corp.example");
    expect(await blocking("corp.example")).toEqual({
      outcome: "refused",
      refused: "domain.blocked",
    });
    expect(await testDb.select().from(waitlistBlockedDomains)).toHaveLength(1);
  });

  // CL-3 (WLA30): a public suffix holds every organisation under it, and a mail provider's country
  // domain holds its every user.
  it("refuses a public suffix and a personal-mail provider's country domain, taking nothing back", async () => {
    const lead = await joined("one@corp.com.au");
    const personal = await joined("two@hotmail.co.uk");
    await invite(lead);
    await invite(personal);
    expect(await blocking("com.au")).toMatchObject({ outcome: "refused" });
    for (const suffix of ["org.uk", "ac.uk", "gov.au", "co.jp"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      expect(await blocking(suffix)).toEqual({
        outcome: "refused",
        refused: "domain.suffix",
      });
    }
    for (const provider of [
      "hotmail.co.uk",
      "yahoo.com.au",
      "outlook.com.au",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another.
      expect(await blocking(provider)).toEqual({
        outcome: "refused",
        refused: "domain.personal",
      });
    }
    expect(await testDb.select().from(waitlistBlockedDomains)).toEqual([]);
    expect((await rowOf(lead)).inviteLinkHash).not.toBeNull();
    expect((await rowOf(personal)).inviteLinkHash).not.toBeNull();
    // An organisation's own domain under a suffix still blocks.
    expect(await blocking("corp.com.au")).toMatchObject({
      outcome: "blocked",
      takenBack: 1,
    });
  });

  it("unblocks, and a lead at it can be invited again", async () => {
    const lead = await joined("one@corp.example");
    await blocking("corp.example");
    expect(await invite(lead)).toMatchObject({ refused: "lead.blocked" });
    expect(
      await unblockWaitlistDomain(testDb, {
        domain: "corp.example",
        by: founder,
        now,
        keyring: keyring(),
      })
    ).toEqual({ outcome: "unblocked", domain: "corp.example" });
    expect(await invite(lead)).toMatchObject({ outcome: "invited" });
    expect(
      await unblockWaitlistDomain(testDb, {
        domain: "corp.example",
        by: founder,
        now,
        keyring: keyring(),
      })
    ).toEqual({ outcome: "refused", refused: "domain.unknown" });
  });
});
