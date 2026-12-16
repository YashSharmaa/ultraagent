/**
 * A waitlist lead's own link at proof (WLA2, WLA10), on real SQL, the real services, the real rule
 * and the real founders' check, with the plane faked where a market stands at `internal`: the
 * person's own message proving the number typed on the visit that carried the link gives one place,
 * bound to that number, and nothing else does: no second number through the same link, nothing for a
 * lead blocked, a link run out, an inviter no longer listed, a market that takes no testers, a rail
 * that moves money, or a full ceiling. The sign-up page's read (`inviteLinkWouldPlace`) says the
 * same and writes nothing. Made-up people.
 */
import { createHmac } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import { closedBeta } from "@config/settings";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { waitlistLeads } from "@db/schema/waitlist";
import { purposeKeyOf, subjectHash } from "@shared/identity/subject-hash";
import { everySignoff } from "@tests/helpers/compliance";

const pglite = new PGlite();
const testDb = drizzle(pglite);

interface State {
  au: "internal" | "beta" | "waitlist" | "live";
  rails: boolean;
  founders: Set<string>;
  counted: Record<string, string>[];
}

const state = vi.hoisted((): State => ({
  au: "internal",
  rails: false,
  founders: new Set<string>(),
  counted: [],
}));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

/** The file with au at the test's standing, as a running plane would read it. */
function planeNow() {
  const au = controlPlane.markets.au;
  if (au === undefined) throw new Error("The file should name au.");
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      au: {
        ...au,
        status: state.au,
        features: { ...au.features, paymentRails: state.rails },
        payments: state.rails
          ? { ...au.payments, railsAt: [state.au] }
          : au.payments,
      },
    },
  };
}

vi.mock("@compose/production", async () => {
  const { readAuditKeyring } = await import("@db/services/audit/keys");
  const { readEnvironmentVariable } =
    await import("@shared/environment/env/control-plane");
  const keyring = readAuditKeyring(readEnvironmentVariable, false).keyring;
  return {
    productionComposition: {
      source: {
        effective: () =>
          Promise.resolve({ plane: planeNow(), signoffs: everySignoff }),
      },
      internalSubjects: () => ({ hashes: state.founders }),
      telemetry: {
        metric: (
          _name: string,
          _value: number,
          labels: Record<string, string>
        ) => {
          state.counted.push(labels);
        },
      },
    },
    ledgerKeyring: () => keyring,
  };
});

const { inviteLinkWouldPlace, placeThroughVisit } =
  await import("@agent/lib/account/invites");
const { isListedFounderRef } = await import("@agent/lib/founders");
const { inviteCodeHash } = await import("@db/services/beta");
const { consentWordingDigest } = await import("@db/services/waitlist");
const { inviteWaitlistLead, joinWaitlistLead, leadHashOf, openLeadInvite } =
  await import("@db/services/waitlist-leads");

const { readAuditKeyring } = await import("@db/services/audit/keys");
const { readEnvironmentVariable } =
  await import("@shared/environment/env/control-plane");
const ledger = () => readAuditKeyring(readEnvironmentVariable, false).keyring;

const secret = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const hourMs = 60 * 60 * 1000;
const number = "+61491570006";
const now = Date.now();
const founderSubject = subjectHash("telegram", "4242");
const founderRef = createHmac(
  "sha256",
  purposeKeyOf("operator-console-founder-v1")
)
  .update(founderSubject)
  .digest("hex")
  .slice(0, 16);

/** A lead joined and invited by a listed founder from the console: its link's code. */
async function invitedLead(
  email = "one@corp.example",
  input: { readonly hours?: number; readonly by?: string } = {}
) {
  await joinWaitlistLead(testDb, {
    email,
    name: "Avery Quill",
    consentWording: consentWordingDigest(
      controlPlane.copy.waitlistLead.consent
    ),
    welcome: false,
    now: now - hourMs,
    secretEncryptionKey: secret,
    keyring: ledger(),
  });
  const done = await inviteWaitlistLead(testDb, {
    leadHash: leadHashOf(email),
    hours: input.hours ?? 168,
    by: input.by ?? `founder:${founderRef}`,
    ceiling: closedBeta.placesCeiling,
    now: now - hourMs + 1,
    secretEncryptionKey: secret,
    keyring: ledger(),
  });
  if (done.outcome !== "invited") throw new Error("The invite should issue.");
  const [row] = await testDb
    .select()
    .from(waitlistLeads)
    .where(eq(waitlistLeads.leadHash, leadHashOf(email)));
  return openLeadInvite(
    { leadHash: leadHashOf(email), sealedInvite: row?.sealedInvite ?? "" },
    secret
  );
}

const visitWith = (code: string, e164 = number) =>
  placeThroughVisit({ inviteHash: inviteCodeHash(code), e164, now });

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  state.au = "internal";
  state.rails = false;
  state.founders = new Set([founderSubject]);
  state.counted = [];
  await testDb.delete(waitlistLeads);
  await testDb.delete(betaInvites);
  await testDb.delete(auditEvents);
});

afterAll(async () => {
  await pglite.close();
});

describe("a lead's own link at proof (WLA2)", () => {
  it("gives the proven number one place in its own market at internal, as the founders' place for a lead", async () => {
    const code = await invitedLead();
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(true);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    expect(await visitWith(code)).toBe("granted");
    const [place] = await testDb.select().from(betaInvites);
    expect(place?.market).toBe("au");
    expect(place?.numberHash).toBe(subjectHash("waitlist", number));
    expect(place?.issuedBy).toBe(
      `lead:${leadHashOf("one@corp.example").slice(0, 16)}`
    );
    expect(state.counted).toEqual([{ outcome: "lead_granted" }]);
    const types = (await testDb.select().from(auditEvents)).map(
      (row) => `${row.type}:${row.reasonCode ?? ""}`
    );
    expect(types).toContain("beta.waitlist_accepted:lead_link");
    expect(types).not.toContain("beta.friend_invited:invite_link");
  });

  it("gives a second number through the same link nothing", async () => {
    const code = await invitedLead();
    expect(await visitWith(code)).toBe("granted");
    expect(
      await inviteLinkWouldPlace({ code, e164: "+61491570007", now })
    ).toBe(false);
    expect(await visitWith(code, "+61491570007")).toBe("none");
    expect(await testDb.select().from(betaInvites)).toHaveLength(1);
  });

  it("gives nothing for a lead blocked (WLA10), or a link run out", async () => {
    const code = await invitedLead();
    await testDb
      .update(waitlistLeads)
      .set({ blockedAt: new Date(now) })
      .where(eq(waitlistLeads.leadHash, leadHashOf("one@corp.example")));
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
    expect(await visitWith(code)).toBe("refused");
    const shortLived = await invitedLead("two@corp.example", { hours: 1 });
    // Its hour ran out a moment before the proof.
    await testDb
      .update(waitlistLeads)
      .set({ inviteExpiresAt: new Date(now - 1) })
      .where(eq(waitlistLeads.leadHash, leadHashOf("two@corp.example")));
    expect(
      await inviteLinkWouldPlace({ code: shortLived, e164: number, now })
    ).toBe(false);
    expect(await visitWith(shortLived)).toBe("none");
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });

  it("gives nothing where the founder who invited from the console is no longer listed, and a command's invite still holds", async () => {
    expect(isListedFounderRef(founderRef)).toBe(true);
    const code = await invitedLead();
    state.founders = new Set();
    expect(isListedFounderRef(founderRef)).toBe(false);
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
    expect(await visitWith(code)).toBe("refused");
    const byCommand = await invitedLead("two@corp.example", { by: "yash" });
    expect(await visitWith(byCommand)).toBe("granted");
  });

  it("gives nothing where the number's own market takes no testers, or a rail that moves money is open", async () => {
    const code = await invitedLead();
    for (const status of ["waitlist", "live"] as const) {
      state.au = status;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One standing after another.
      expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(
        false
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- One standing after another.
      expect(await visitWith(code)).toBe("refused");
    }
    state.au = "internal";
    state.rails = true;
    expect(await visitWith(code)).toBe("refused");
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    // The link stays open for when the rule allows it.
    state.rails = false;
    expect(await visitWith(code)).toBe("granted");
  });

  it("gives nothing once the file's one ceiling is full", async () => {
    const code = await invitedLead();
    await testDb.insert(betaInvites).values(
      Array.from({ length: closedBeta.placesCeiling }, (_, index) => ({
        market: "au",
        codeHash: inviteCodeHash(`inv-${String(index).padStart(12, "a")}`),
        issuedBy: "founders",
        issuedAt: new Date(now - hourMs),
        expiresAt: new Date(now + 24 * hourMs),
      }))
    );
    expect(await inviteLinkWouldPlace({ code, e164: number, now })).toBe(false);
    expect(await visitWith(code)).toBe("refused");
  });
});
