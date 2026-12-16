/**
 * The web's places on real SQL (WD5, WD6): a person's link to connect is the same until renewed,
 * works once, and a renewed one stops the old at once; an invite link places each number once,
 * stops at the inviter's own count, is refused where the caller's rule refuses the market, frees a
 * count when an operator takes a place back, and is spent by the number's own proven message as a
 * `beta accept` place is; the People page lists only requests whose card reached them; and every
 * link goes with an erasure. Made-up ids, numbers and hashes.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { auditEvents } from "@db/schema/audit";
import { user, verification } from "@db/schema/auth";
import { betaInvites } from "@db/schema/beta";
import { connectorAccounts } from "@db/schema/connectors";
import { controlPlaneOverrides } from "@db/schema/control-plane";
import { circleRequests } from "@db/schema/people";
import { readAuditKeyring } from "@db/services/audit/keys";
import { appendAuditEvent } from "@db/services/audit/ledger";
import type { AuditEventInput } from "@core/audit/events";
import {
  acceptBetaInvite,
  grantFromInviteLink,
  inviteCodeHash,
  invitesUsedBy,
  issueBetaInvite,
  revokeBetaInvite,
} from "@db/services/beta";
import { googlePlacesOverview } from "@db/services/operator-console";
import { requestsWaitingFor } from "@db/services/people";
import {
  ensurePersonalLink,
  erasePersonalLinksOf,
  inviteLinkOwnerByHash,
  personalLinkOwner,
  renewPersonalLink,
  spendPersonalLink,
} from "@db/services/personal-links";

const client = new PGlite();
const database = drizzle(client);
const { keyring } = readAuditKeyring(() => undefined, false);
const now = Date.parse("2026-11-26T12:00:00Z");
const at = new Date(now);
const issuer = "friends:1111111111111111";
const inviter = "1".repeat(32);

beforeAll(async () => {
  await applyTreeSchema(client, database);
});

beforeEach(async () => {
  await database.delete(verification);
  await database.delete(betaInvites);
  await database.delete(circleRequests);
  await database.delete(user);
  await database.insert(user).values([
    { id: "owner", name: "n", email: "owner@channel.invalid" },
    { id: "friend", name: "n", email: "friend@channel.invalid" },
  ]);
});

afterAll(async () => {
  await client.close();
});

describe("a link to connect", () => {
  const link = { kind: "connect", userId: "owner", now: at, days: 14 } as const;

  it("is the same link until it is renewed, and is the owner's", async () => {
    const code = await ensurePersonalLink(database, link);
    expect(code).toMatch(/^pc-[a-z2-9]{12}$/u);
    expect(await ensurePersonalLink(database, link)).toBe(code);
    expect(
      await personalLinkOwner(database, { kind: "connect", code, now: at })
    ).toBe("owner");
    // The code itself is never stored: only its hash names the row.
    const rows = await database.select().from(verification);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it("works once: of two opens, one finds the owner", async () => {
    const code = await ensurePersonalLink(database, link);
    const spend = () =>
      spendPersonalLink(database, { kind: "connect", code, now: at });
    expect(await spend()).toBe("owner");
    expect(await spend()).toBeUndefined();
  });

  it("stops the old link the moment a new one is made", async () => {
    const old = await ensurePersonalLink(database, link);
    const fresh = await renewPersonalLink(database, link);
    expect(fresh).not.toBe(old);
    expect(
      await spendPersonalLink(database, { kind: "connect", code: old, now: at })
    ).toBeUndefined();
    expect(
      await spendPersonalLink(database, {
        kind: "connect",
        code: fresh,
        now: at,
      })
    ).toBe("owner");
  });

  it("runs out, and a code of the other kind is never one", async () => {
    const code = await ensurePersonalLink(database, link);
    const later = new Date(now + 15 * 86_400_000);
    expect(
      await spendPersonalLink(database, { kind: "connect", code, now: later })
    ).toBeUndefined();
    expect(
      await personalLinkOwner(database, { kind: "invite", code, now: at })
    ).toBeUndefined();
  });

  it("goes with an erasure, and leaves anyone else's", async () => {
    await ensurePersonalLink(database, link);
    await ensurePersonalLink(database, { ...link, userId: "friend" });
    await ensurePersonalLink(database, { ...link, kind: "invite" });
    expect(await erasePersonalLinksOf(database, "owner")).toBe(2);
    expect(await database.select().from(verification)).toHaveLength(1);
  });
});

describe("an invite link, found through the sign-up visit that carried it (WD18)", () => {
  const link = { kind: "invite", userId: "owner", now: at, days: 90 } as const;
  const owner = (code: string, when = at) =>
    inviteLinkOwnerByHash(database, {
      codeHash: inviteCodeHash(code),
      now: when,
    });

  it("is found by the hash a visit keeps of its code, read and never spent", async () => {
    const code = await ensurePersonalLink(database, link);
    expect(code).toMatch(/^inv-[a-z2-9]{12}$/u);
    expect(await owner(code)).toBe("owner");
    expect(await owner(code)).toBe("owner");
    // The code itself is never stored, nor the hash a visit keeps of it in any other form.
    const rows = await database.select().from(verification);
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it("finds nothing through a link made new since, one run out, or a link to connect", async () => {
    const old = await ensurePersonalLink(database, link);
    const fresh = await renewPersonalLink(database, link);
    expect(await owner(old)).toBeUndefined();
    expect(await owner(fresh)).toBe("owner");
    expect(await owner(fresh, new Date(now + 91 * 86_400_000))).toBeUndefined();
    const connect = await ensurePersonalLink(database, {
      ...link,
      kind: "connect",
      days: 14,
    });
    expect(await owner(connect)).toBeUndefined();
    expect(
      await inviteLinkOwnerByHash(database, { codeHash: "not-a-hash", now: at })
    ).toBeUndefined();
  });

  it("keeps the places a link gave, counted as the founder's own, when the link is made new", async () => {
    await ensurePersonalLink(database, link);
    const given = await grantFromInviteLink(database, {
      ceiling: 50,
      numberHash: "a".repeat(32),
      market: "au",
      issuedBy: issuer,
      inviterSubject: inviter,
      each: 2,
      days: 30,
      now,
      keyring,
      refusal: () => undefined,
    });
    expect(given.granted?.id).toBeDefined();
    await renewPersonalLink(database, link);
    expect(await invitesUsedBy(database, issuer, now)).toBe(1);
    expect(await database.select().from(betaInvites)).toHaveLength(1);
  });
});

describe("an invite link's places", () => {
  const grant = (
    numberHash: string,
    refusal: () => "beta.market_closed_to_testers" | undefined = () => undefined
  ) =>
    grantFromInviteLink(database, {
      ceiling: 50,
      numberHash,
      market: "au",
      issuedBy: issuer,
      inviterSubject: inviter,
      each: 2,
      days: 30,
      now,
      keyring,
      refusal,
    });

  it("places a number once, so a form sent twice counts once", async () => {
    const first = await grant("a".repeat(32));
    expect(first.granted?.id).toBeDefined();
    const again = await grant("a".repeat(32));
    expect(again.already?.id).toBe(first.granted?.id);
    expect(await invitesUsedBy(database, issuer, now)).toBe(1);
  });

  it("stops at the inviter's own count", async () => {
    await grant("a".repeat(32));
    await grant("b".repeat(32));
    const third = await grant("c".repeat(32));
    expect(third.refused).toBe("beta.none_left");
    expect(await database.select().from(betaInvites)).toHaveLength(2);
  });

  it("writes nothing where the market may not serve them so", async () => {
    const refused = await grant(
      "a".repeat(32),
      () => "beta.market_closed_to_testers"
    );
    expect(refused.refused).toBe("beta.market_closed_to_testers");
    expect(await database.select().from(betaInvites)).toHaveLength(0);
  });

  it("is on the ledger, and an operator taking one back frees its count", async () => {
    // The ledger only grows, so this counts what one place adds to it.
    const ledger = async () =>
      (
        await database
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.type, "beta.friend_invited"))
      ).length;
    const before = await ledger();
    const first = await grant("a".repeat(32));
    expect(await ledger()).toBe(before + 1);
    await revokeBetaInvite(database, {
      id: first.granted?.id ?? "",
      by: "operator",
      reason: "test",
      now,
      keyring,
      running: () => [],
    });
    expect(await invitesUsedBy(database, issuer, now)).toBe(0);
  });

  it("is spent by the number's own proven message, as a place from the waitlist is", async () => {
    await grant("a".repeat(32));
    const spent = await acceptBetaInvite(database, {
      ceiling: 50,
      subject: "f".repeat(32),
      market: "au",
      channel: "telegram",
      numberHash: "a".repeat(32),
      now,
      keyring,
      running: [],
      refusal: () => undefined,
    });
    expect(spent).toMatchObject({ already: false });
    expect(await invitesUsedBy(database, issuer, now)).toBe(1);
    const overview = await googlePlacesOverview(database, at);
    expect(overview).toMatchObject({ friendsIn: 1, friendsWaiting: 0 });
  });

  it("counts a link's place, a code and a code's spending against the one ceiling on every place (OBR3)", async () => {
    // Two live places elsewhere fill a ceiling of two.
    await database.insert(betaInvites).values(
      ["inv-xxxxxxxxxxxx", "inv-yyyyyyyyyyyy"].map((each) => ({
        market: "in",
        codeHash: inviteCodeHash(each),
        issuedBy: "operator",
        issuedAt: at,
        expiresAt: new Date(now + 86_400_000),
      }))
    );
    const linked = await grantFromInviteLink(database, {
      ceiling: 2,
      numberHash: "a".repeat(32),
      market: "au",
      issuedBy: issuer,
      inviterSubject: inviter,
      each: 2,
      days: 30,
      now,
      keyring,
      refusal: () => undefined,
    });
    expect(linked.refused).toBe("beta.ceiling_reached");
    const coded = await issueBetaInvite(database, {
      ceiling: 2,
      market: "au",
      issuedBy: "operator",
      hours: 48,
      now,
      keyring,
      actor: { kind: "operator" },
      refusal: () => undefined,
    });
    expect(coded.refused).toBe("beta.ceiling_reached");
    expect(await database.select().from(betaInvites)).toHaveLength(2);
    // Both spent: a code made before the ceiling came down is not spent past it.
    await database
      .update(betaInvites)
      .set({ acceptedAt: at, acceptedBy: "e".repeat(32) });
    await database.insert(betaInvites).values({
      market: "au",
      codeHash: inviteCodeHash("inv-abcdefghjkmn"),
      issuedBy: "operator",
      issuedAt: at,
      expiresAt: new Date(now + 86_400_000),
    });
    const spent = await acceptBetaInvite(database, {
      ceiling: 2,
      subject: "f".repeat(32),
      market: "au",
      channel: "telegram",
      code: "inv-abcdefghjkmn",
      now,
      keyring,
      running: [],
      refusal: () => undefined,
    });
    expect(spent).toEqual({ refused: "beta.ceiling_reached" });
  });
  it("gives and spends no place where a row has switched a rail that moves money on, read under the market's lock (OBR4)", async () => {
    await database.insert(controlPlaneOverrides).values({
      path: "markets.au.features.paymentRails",
      value: true,
      updatedBy: "test",
      reason: "test",
    });
    try {
      const linked = await grantFromInviteLink(database, {
        ceiling: 50,
        numberHash: "a".repeat(32),
        market: "au",
        issuedBy: issuer,
        inviterSubject: inviter,
        each: 2,
        days: 30,
        now,
        keyring,
        refusal: () => undefined,
      });
      expect(linked.refused).toBe("beta.rails_on");
      const coded = await issueBetaInvite(database, {
        ceiling: 50,
        market: "au",
        issuedBy: "operator",
        hours: 48,
        now,
        keyring,
        actor: { kind: "operator" },
        refusal: () => undefined,
      });
      expect(coded.refused).toBe("beta.rails_on");
      await database.insert(betaInvites).values({
        market: "au",
        codeHash: inviteCodeHash("inv-abcdefghjkmn"),
        issuedBy: "operator",
        issuedAt: at,
        expiresAt: new Date(now + 86_400_000),
      });
      const spent = await acceptBetaInvite(database, {
        ceiling: 50,
        subject: "f".repeat(32),
        market: "au",
        channel: "telegram",
        code: "inv-abcdefghjkmn",
        now,
        keyring,
        running: [],
        refusal: () => undefined,
      });
      expect(spent).toEqual({ refused: "beta.rails_on" });
    } finally {
      await database.delete(controlPlaneOverrides);
    }
  });
});

describe("Google's places on /ops (WD8, WD17)", () => {
  /** A connected account's row, with made-up seals: only its keys are counted. */
  const account = (
    userId: string,
    provider: string,
    accountKey: string | null
  ) => ({
    userId,
    provider,
    account: provider.includes("#")
      ? (provider.split("#")[1] ?? "x")
      : "primary",
    accountKey,
    subjectHash: "e".repeat(32),
    market: "au",
    abilities: ["mail.read"],
    sealedKey: "sealed",
    sealedAccess: "sealed",
    accessExpiresAt: at,
  });

  /** A finished connection's ledger row, naming its service as rows do now, or as older ones did. */
  const connected = (adapter: string | undefined) => {
    const event: AuditEventInput = {
      type: "connector.connected",
      actor: { kind: "user" },
      subject: "d".repeat(32),
      market: "au",
      target: { kind: "connector", id: adapter ?? "google" },
      itemCount: 1,
    };
    return appendAuditEvent(
      database,
      adapter === undefined ? event : { ...event, adapter },
      { keyring, now: () => now }
    );
  };

  it("counts each Google account once, a person's second one too, and every connection the ledger keeps", async () => {
    await database
      .insert(user)
      .values({ id: "third", name: "n", email: "third@channel.invalid" });
    // The ledger only grows, so this counts what these rows add to it.
    const before = await googlePlacesOverview(database, at);
    await database.insert(connectorAccounts).values([
      account("owner", "google", "key-a"),
      // A second and a third Google account of one person: Google counts each, so each counts.
      account("owner", "google#work", "key-b"),
      account("owner", "google#home", "key-c"),
      // The same Google account connected by someone else counts once.
      account("friend", "google", "key-a"),
      // A row from before keys were kept, beside keyed ones it could be: not counted again.
      account("owner", "google#old", null),
      // One with no key whose person holds no keyed Google row: one account at least.
      account("third", "google", null),
      // Another service is never Google's.
      account("friend", "microsoft", "key-m"),
    ]);
    await connected("google");
    await connected("google");
    await connected("microsoft");
    // A row from before the ledger named the service, which could be any.
    await connected(undefined);
    const after = await googlePlacesOverview(database, at);
    // Four accounts, held by three people: a count by person said three.
    expect(after.googleAccountsNow - before.googleAccountsNow).toBe(4);
    expect(after.googleConnections - before.googleConnections).toBe(2);
    expect(after.connectionsUnnamed - before.connectionsUnnamed).toBe(1);
    // Disconnected, the account leaves the first figure and stays in the ledger's.
    await database.delete(connectorAccounts);
    const gone = await googlePlacesOverview(database, at);
    expect(gone.googleAccountsNow).toBe(0);
    expect(gone.googleConnections).toBe(after.googleConnections);
  });
});

describe("the requests the People page lists", () => {
  const request = (cardKey: string | null, expires = now + 86_400_000) =>
    database.insert(circleRequests).values({
      fromUserId: "friend",
      toUserId: "owner",
      shown: "Owner",
      cardKey,
      createdAt: at,
      expiresAt: new Date(expires),
    });

  it("shows only an open request whose card reached them, still in time", async () => {
    await request("pq:1");
    await request(null);
    await request("-");
    await request("pq:2", now - 1);
    const shown = await requestsWaitingFor(database, "owner", now);
    expect(shown.map((row) => row.cardKey)).toEqual(["pq:1"]);
  });
});
