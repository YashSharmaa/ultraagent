/**
 * The landing site's list on the operator console (WLM30, WLM32, WLM33, WLM35), on the real page,
 * the real route, the real service and real SQL: a founder invites a lead with one single-use
 * invite, issued as `pnpm ctl beta invite` issues one and marked due for the sweep, or takes one
 * off; every check of the route fails closed in the prompt registry's order; and the page lists the
 * leads masked, never a name, filtered by its address, with the pop-up's forms for a founder alone.
 * The only boundaries faked are which database `@db` is, and the request's cookies. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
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
import controlPlane from "@config/control-plane";
import { closedBeta, waitlistInvite } from "@config/settings";
import { inviteHours, isInviteCode } from "@core/beta/invite";
import { auditEvents } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { complianceSignoffs } from "@db/schema/compliance";
import {
  waitlistBlockedDomains,
  waitlistBlockedLeads,
  waitlistLeads,
} from "@db/schema/waitlist";
import { signedSignoffRow } from "@db/services/compliance";
import { consentWordingDigest } from "@db/services/waitlist";
import {
  founderFormTokenOf,
  mintFounderAccess,
} from "@shared/identity/founder-access";
import type { WaitlistChange } from "@shared/identity/founder-access";
import {
  mintOperatorSession,
  readOperatorSession,
} from "@shared/identity/operator-access";
import { subjectHash } from "@shared/identity/subject-hash";
import { everySignoff } from "@tests/helpers/compliance";

const pglite = new PGlite();
/** The statements the database is asked, kept only while a test listens for them. */
const heard: string[] = [];
const asked = { listening: false, statements: heard };
const testDb = drizzle(pglite, {
  logger: {
    logQuery(statement) {
      if (asked.listening) asked.statements.push(statement);
    },
  },
});

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = jar.get(name);
        return value === undefined ? undefined : { value };
      },
    }),
}));

const { POST } = await import("../change/route");
const { default: WaitlistPage } = await import("../page");
const { openNotice } = await import("../../_lib/notice");
const { ledgerKeyring } = await import("@app/_lib/ledger-keyring");
const {
  inviteWaitlistLead,
  joinWaitlistLead,
  leadHashOf,
  leadRef,
  leaveWaitlistLead,
  openLeadInvite,
  placeThroughLeadLink,
} = await import("@db/services/waitlist-leads");
const { inviteCodeHash } = await import("@db/services/beta");

const token = "operator-token-for-a-test-0123456789";
const origin = "https://example.com";
const founder = "0123456789abcdef";
const actor = `founder:${founder}`;
const secret = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const name = "Avery Quill";
const addressOf = (index: number) => `lead.${String(index)}@example.com`;
const otherDomain = "lead.9@elsewhere.example.org";
const agreed = consentWordingDigest(controlPlane.copy.waitlistLead.consent);
const refOf = (email: string) =>
  leadRef(leadHashOf(email), closedBeta.refLength);

let sittingId = "";

/** A sitting, and a founder signed in to it, as the cookies a browser would send. */
function signIn(options: { readonly founder?: boolean } = {}) {
  const now = Date.now();
  const minted = mintOperatorSession(now);
  const sitting = readOperatorSession(minted?.value, now);
  if (!minted || !sitting) throw new Error("The console should be on.");
  sittingId = sitting.id;
  jar.clear();
  jar.set("ops_session", minted.value);
  if (options.founder !== false) {
    const access = mintFounderAccess({ sitting, founder, now });
    if (!access) throw new Error("A founder's cookie should be made.");
    jar.set("ops_founder", access.value);
  }
}

const tokenFor = (change: WaitlistChange, ref: string) =>
  founderFormTokenOf({
    sitting: sittingId,
    founder,
    artifactId: `waitlist-lead/${ref}`,
    change,
  }) ?? "";

/** A token drawn for the page's blocked domains (WLA9), as the panel's forms carry one. */
const domainTokenFor = (change: WaitlistChange) =>
  founderFormTokenOf({
    sitting: sittingId,
    founder,
    artifactId: "waitlist-domains",
    change,
  }) ?? "";

/** A lead's own change from its pop-up: block, unblock, remove or block its email's domain. */
const leadPost = (
  change: WaitlistChange,
  ref: string,
  extra: Readonly<Record<string, string>> = {}
) =>
  post({
    intent: change,
    csrf: tokenFor(change, ref),
    lead: ref,
    reason: "Spam sign-ups",
    ...extra,
  });

/** A typed domain's change from the blocked domains panel. */
const domainPost = (change: WaitlistChange, domain: string) =>
  post({
    intent: change,
    csrf: domainTokenFor(change),
    domain,
    reason: "Spam sign-ups",
  });

function post(
  form: Readonly<Record<string, string>>,
  options: { readonly origin?: string | null; readonly site?: string } = {}
) {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
    "sec-fetch-site": options.site ?? "same-origin",
  });
  if (options.origin !== null) headers.set("origin", options.origin ?? origin);
  return POST(
    new Request(`${origin}/ops/waitlist/change`, {
      method: "POST",
      headers,
      body: new URLSearchParams(form).toString(),
    })
  );
}

const invite = (ref: string, extra: Readonly<Record<string, string>> = {}) =>
  post({
    intent: "invite",
    csrf: tokenFor("invite", ref),
    lead: ref,
    hours: String(inviteHours.usual),
    reason: "Met at the meetup",
    ...extra,
  });

/** What the page would be told: the notice sealed into the address it is sent back to. */
function noticeOf(response: Response, ref: string | undefined) {
  const url = new URL(response.headers.get("location") ?? "", origin);
  expect(url.pathname).toBe("/ops/waitlist");
  expect(url.searchParams.get("lead")).toBe(ref ?? null);
  return openNotice(url.searchParams.get("notice") ?? undefined, {
    sitting: sittingId,
    artifact: ref === undefined ? "waitlist-domains" : `waitlist-lead/${ref}`,
    now: Date.now(),
  });
}

async function joined(email: string, at = Date.now()) {
  await joinWaitlistLead(testDb, {
    email,
    name,
    consentWording: agreed,
    welcome: false,
    now: at,
    secretEncryptionKey: secret,
    keyring: ledgerKeyring(),
  });
}

const leadRow = async (email: string) =>
  (
    await testDb
      .select()
      .from(waitlistLeads)
      .where(eq(waitlistLeads.leadHash, leadHashOf(email)))
  )[0];

const page = async (query: Readonly<Record<string, string>> = {}) =>
  renderToStaticMarkup(
    await WaitlistPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve(query),
    })
  );

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
  // Every obligation signed, so the running plane's `au` stands where the env puts it: at beta.
  const keyring = ledgerKeyring();
  if (!keyring) throw new Error("The development keyring should be there.");
  await testDb.insert(complianceSignoffs).values(
    everySignoff.map((signoff) =>
      signedSignoffRow(keyring, {
        obligation: signoff.obligation,
        signedBy: signoff.by,
        evidence: signoff.evidence,
        expiresOn: signoff.expiresOn,
        recordedBy: "test-operator",
      })
    )
  );
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  vi.stubEnv(
    "CONTROL_PLANE_OVERRIDES",
    JSON.stringify({ "markets.au.status": "beta" })
  );
  await testDb.execute(
    sql`DROP TRIGGER IF EXISTS refuse_mark ON waitlist_leads`
  );
  await testDb.delete(waitlistLeads);
  await testDb.delete(waitlistBlockedDomains);
  await testDb.delete(waitlistBlockedLeads);
  await testDb.delete(betaInvites);
  await testDb.delete(auditEvents);
  signIn();
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
  vi.stubEnv("CONTROL_PLANE_OVERRIDES", undefined);
  vi.stubEnv("AUDIT_MASTER_KEY", undefined);
});

afterAll(async () => {
  await pglite.close();
});

const inviteNow = (email: string) =>
  inviteWaitlistLead(testDb, {
    leadHash: leadHashOf(email),
    hours: inviteHours.usual,
    by: actor,
    ceiling: closedBeta.placesCeiling,
    now: Date.now(),
    secretEncryptionKey: secret,
    keyring: ledgerKeyring(),
  });

const leadInvites = () =>
  testDb
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.type, "beta.lead_invited"));

/** Every market of the file that could take testers held at the waitlist, `au` included. */
const noMarketTakesTesters = Object.fromEntries(
  Object.entries(controlPlane.markets)
    .filter(
      ([id, market]) =>
        id === "au" || market.status === "internal" || market.status === "beta"
    )
    .map(([id]) => [`markets.${id}.status`, "waitlist"])
);

/** As many leads with an open link as the file's one ceiling allows, so no new link has room. */
async function fillTheCeiling() {
  const holders = Array.from(
    { length: closedBeta.placesCeiling },
    (_, index) => `holder.${String(index)}@ceiling.example`
  );
  /* oxlint-disable eslint/no-await-in-loop -- One join after another, as people come. */
  for (const email of holders) await joined(email);
  /* oxlint-enable eslint/no-await-in-loop */
  await testDb.execute(sql`
    UPDATE waitlist_leads
    SET invite_link_hash = md5(lead_hash) || md5(lead_hash),
      invite_expires_at = now() + interval '1 day',
      invited_at = now()
    WHERE lead_hash IN (${sql.join(
      holders.map((email) => sql`${leadHashOf(email)}`),
      sql`, `
    )})`);
}

describe("inviting a lead (WLM30, WLA1)", () => {
  it("makes the lead's own single-use link and marks it due, its code sealed, with no place made", async () => {
    await joined(addressOf(1));
    const done = await inviteNow(addressOf(1));
    expect(done.outcome).toBe("invited");
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    const row = await leadRow(addressOf(1));
    expect(row?.inviteId).toBeNull();
    expect(row?.invitedBy).toBe(actor);
    expect(row?.inviteDueAt).not.toBeNull();
    expect(row?.inviteTries).toBe(0);
    expect(row?.invitedAt).toBeNull();
    // Sealed: no code in the clear, and it opens under the lead's own key to a real one.
    expect(row?.sealedInvite).not.toMatch(/inv-/u);
    const code = openLeadInvite(
      {
        leadHash: leadHashOf(addressOf(1)),
        sealedInvite: row?.sealedInvite ?? "",
      },
      secret
    );
    expect(isInviteCode(code)).toBe(true);
    expect(row?.inviteLinkHash).toBe(inviteCodeHash(code));
    const issued = await leadInvites();
    expect(issued).toHaveLength(1);
    expect(issued[0]?.actorKind).toBe("operator");
    expect(issued[0]?.actorRef).not.toBeNull();
    expect(issued[0]?.subjectRef).not.toBeNull();
  });

  it("refuses an unknown lead, one invited and one already due, making nothing", async () => {
    expect(await inviteNow(addressOf(7))).toEqual({
      outcome: "refused",
      refused: "lead.unknown",
    });
    await joined(addressOf(1));
    await joined(addressOf(2));
    // Sent, its link still open.
    await testDb
      .update(waitlistLeads)
      .set({
        invitedAt: new Date(),
        inviteLinkHash: "a".repeat(64),
        inviteExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      })
      .where(eq(waitlistLeads.leadHash, leadHashOf(addressOf(1))));
    // Due, its link made and open, as an invite leaves it: due is only ever set with a link
    // (a due mark with no open link is one that ran out, which gets a new link, WLA28).
    await testDb
      .update(waitlistLeads)
      .set({
        inviteDueAt: new Date(),
        inviteLinkHash: "b".repeat(64),
        inviteExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      })
      .where(eq(waitlistLeads.leadHash, leadHashOf(addressOf(2))));
    expect(await inviteNow(addressOf(1))).toMatchObject({
      refused: "lead.invited",
    });
    expect(await inviteNow(addressOf(2))).toMatchObject({
      refused: "lead.due",
    });
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    expect(await leadInvites()).toEqual([]);
  });

  it("changes nothing where the mark cannot be written, leaving no link and no ledger row", async () => {
    await joined(addressOf(1));
    await testDb.execute(sql`
      CREATE OR REPLACE FUNCTION refuse_mark() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'mark refused'; END $$ LANGUAGE plpgsql`);
    await testDb.execute(sql`
      CREATE TRIGGER refuse_mark BEFORE UPDATE ON waitlist_leads
      FOR EACH ROW EXECUTE FUNCTION refuse_mark()`);
    await expect(inviteNow(addressOf(1))).rejects.toThrow(/waitlist_leads/u);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    const row = await leadRow(addressOf(1));
    expect(row?.inviteLinkHash).toBeNull();
    expect(row?.sealedInvite).toBeNull();
    expect(await leadInvites()).toEqual([]);
  });

  it("sends a failed link again while it lasts, making no second one", async () => {
    await joined(addressOf(1));
    await inviteNow(addressOf(1));
    const first = (await leadRow(addressOf(1)))?.inviteLinkHash;
    // Three sends failed: the mark is cleared and the code kept, as the sweep leaves it.
    await testDb
      .update(waitlistLeads)
      .set({ inviteDueAt: null, inviteTries: 3 });
    expect((await inviteNow(addressOf(1))).outcome).toBe("again");
    const row = await leadRow(addressOf(1));
    expect(row?.inviteLinkHash).toBe(first);
    expect(row?.inviteTries).toBe(0);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });

  it("puts a send again on the ledger as the founder, about the same lead", async () => {
    await joined(addressOf(1));
    await inviteNow(addressOf(1));
    await testDb
      .update(waitlistLeads)
      .set({ inviteDueAt: null, inviteTries: 3 });
    const again = await inviteNow(addressOf(1));
    expect(again.outcome).toBe("again");
    const rows = await leadInvites();
    expect(rows).toHaveLength(2);
    const first = rows.find((row) => row.reasonCode !== "lead_resend");
    const resent = rows.find((row) => row.reasonCode === "lead_resend");
    expect(resent?.actorKind).toBe("operator");
    expect(resent?.actorRef).toBe(first?.actorRef);
    expect(resent?.subjectRef).toBe(first?.subjectRef);
    expect(resent?.actorRef).not.toBeNull();
  });

  it("makes one link where two posts for one lead come at once", async () => {
    await joined(addressOf(1));
    const both = await Promise.all([
      inviteNow(addressOf(1)),
      inviteNow(addressOf(1)),
    ]);
    expect(both.map((done) => done.outcome).toSorted()).toEqual([
      "invited",
      "refused",
    ]);
    expect(await leadInvites()).toHaveLength(1);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });

  // This test database runs one transaction at a time, so two posts at once cannot show the lock
  // itself: the statement is read instead. Without it, on a real server each post would make a
  // link before either marked the lead (WLM38; the cold verifier's finding).
  it("reads the lead's row with a lock that holds it for the whole invite", async () => {
    await joined(addressOf(2));
    asked.statements.length = 0;
    asked.listening = true;
    const done = await inviteNow(addressOf(2));
    asked.listening = false;
    expect(done.outcome).toBe("invited");
    expect(
      asked.statements.filter((statement) =>
        /from "waitlist_leads"[\s\S]*\bfor update\b/iu.test(statement)
      )
    ).toHaveLength(1);
  });
});

describe("taking a lead off with a place its link gave unspent (WLM39)", () => {
  /** The lead's link proved by a number, as the agent gives the place (WLA2). */
  const placed = async (email: string, number: string) => {
    await inviteNow(email);
    const done = await placeThroughLeadLink(testDb, {
      linkHash: (await leadRow(email))?.inviteLinkHash ?? "",
      numberHash: subjectHash("waitlist", number),
      market: "au",
      days: closedBeta.grantDays,
      ceiling: closedBeta.placesCeiling,
      now: Date.now(),
      keyring: ledgerKeyring(),
      refusal: () => undefined,
      inviterHolds: () => true,
    });
    if (done.outcome !== "granted") throw new Error("A place should be given.");
    return done.id;
  };

  it("revokes the unspent place where a founder takes the lead off", async () => {
    await joined(addressOf(1));
    await placed(addressOf(1), "+61491570006");
    const ref = refOf(addressOf(1));
    const response = await post({
      intent: "remove",
      csrf: tokenFor("remove", ref),
      lead: ref,
      reason: "Asked us by email",
    });
    expect(noticeOf(response, ref)?.outcome).toBe("removed");
    const [kept] = await testDb.select().from(betaInvites);
    expect(kept?.revokedAt).not.toBeNull();
  });

  // CL-7 (WLA33): a place given and never used past its end read 'Link taken back'.
  it("says a place given and never taken up ran out unused, and offers a new link", async () => {
    await joined(addressOf(1));
    const id = await placed(addressOf(1), "+61491570006");
    await testDb
      .update(betaInvites)
      .set({
        issuedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - 60_000),
      })
      .where(eq(betaInvites.id, id));
    const html = await page();
    expect(html).toContain("Place ran out unused ");
    expect(html).not.toContain("Link taken back");
    expect(html).toContain("Invite again");
  });

  it("revokes an unspent place where the person leaves, and keeps a spent one", async () => {
    await joined(addressOf(1));
    await joined(addressOf(2));
    const unspent = await placed(addressOf(1), "+61491570006");
    const spent = await placed(addressOf(2), "+61491570007");
    await testDb
      .update(betaInvites)
      .set({ acceptedAt: new Date(), acceptedBy: "c".repeat(32) })
      .where(eq(betaInvites.id, spent));
    const leave = (email: string) =>
      leaveWaitlistLead(testDb, {
        leadHash: leadHashOf(email),
        now: Date.now(),
        keyring: ledgerKeyring(),
      });
    expect(await leave(addressOf(1))).toBe(true);
    expect(await leave(addressOf(2))).toBe(true);
    const invites = await testDb.select().from(betaInvites);
    const revokedOf = (id: string) =>
      invites.find((one) => one.id === id)?.revokedAt ?? null;
    expect(revokedOf(unspent)).not.toBeNull();
    expect(invites.find((one) => one.id === spent)).toBeDefined();
    expect(revokedOf(spent)).toBeNull();
  });
});

describe("the change route, POST /ops/waitlist/change (WLM35)", () => {
  it("invites a lead for a signed-in founder, on the ledger as them", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const response = await invite(ref);
    expect(response.status).toBe(303);
    expect(noticeOf(response, ref)?.outcome).toBe("invited");
    // The lead's own link (WLA1), by the founder, with no market and no place made.
    const row = await leadRow(addressOf(1));
    expect(row?.inviteDueAt).not.toBeNull();
    expect(row?.inviteLinkHash).not.toBeNull();
    expect(row?.invitedBy).toBe(actor);
    expect(
      (row?.inviteExpiresAt?.getTime() ?? 0) -
        (row?.inviteDueAt?.getTime() ?? 0)
    ).toBe(inviteHours.usual * 60 * 60 * 1000);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    const [issued, ...more] = await leadInvites();
    expect(more).toEqual([]);
    expect(issued?.actorKind).toBe("operator");
    expect(issued?.actorRef).not.toBeNull();
    expect(issued?.reasonCode).toBe(`hours_${String(inviteHours.usual)}`);
    // Asked again, it is refused in the rule's own words, and nothing more is made.
    const again = await invite(ref);
    expect(noticeOf(again, ref)).toMatchObject({
      outcome: "refused",
      lines: ["Their invite is already on its way."],
    });
    expect(await leadInvites()).toHaveLength(1);
    expect((await leadRow(addressOf(1)))?.inviteLinkHash).toBe(
      row?.inviteLinkHash
    );
  });

  it("takes the usual hours where the form sends none, and no market at all (WLA1)", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const response = await post({
      intent: "invite",
      csrf: tokenFor("invite", ref),
      lead: ref,
      reason: "Met at the meetup",
    });
    expect(noticeOf(response, ref)?.outcome).toBe("invited");
    expect((await leadInvites())[0]?.reasonCode).toBe(
      `hours_${String(waitlistInvite.usualHours)}`
    );
  });

  it("refuses an invite in the rule's own words: hours out of range, a blocked lead, no room under the ceiling", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const long = await invite(ref, { hours: String(inviteHours.most + 1) });
    expect(noticeOf(long, ref)).toMatchObject({
      outcome: "refused",
      lines: [
        `An invite lasts a whole number of hours from 1 to ${String(inviteHours.most)}.`,
      ],
    });
    await leadPost("block", ref);
    expect(noticeOf(await invite(ref), ref)).toMatchObject({
      outcome: "refused",
      lines: ["They are blocked, by their own entry or their email's domain."],
    });
    await leadPost("unblock", ref);
    await fillTheCeiling();
    expect(noticeOf(await invite(ref), ref)).toMatchObject({
      outcome: "refused",
      lines: [
        `Every place the file allows is taken or held by an open link: ${String(closedBeta.placesCeiling)} in every market together.`,
      ],
    });
    expect(await leadInvites()).toEqual([]);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });

  it("answers the page, not an empty 503, where the change breaks, and nothing of it stays (WLM38)", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    await testDb.execute(sql`
      CREATE OR REPLACE FUNCTION refuse_mark() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'mark refused'; END $$ LANGUAGE plpgsql`);
    await testDb.execute(sql`
      CREATE TRIGGER refuse_mark BEFORE UPDATE ON waitlist_leads
      FOR EACH ROW EXECUTE FUNCTION refuse_mark()`);
    const response = await invite(ref);
    expect(response.status).toBe(303);
    expect(noticeOf(response, ref)).toMatchObject({
      outcome: "refused",
      lines: [
        "Something broke on the server before the change was written. Nothing was sent.",
      ],
    });
    expect((await leadRow(addressOf(1)))?.inviteLinkHash).toBeNull();
    expect(await leadInvites()).toEqual([]);
  });

  it("takes a lead off the list, on the ledger as a founder's removal", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const response = await post({
      intent: "remove",
      csrf: tokenFor("remove", ref),
      lead: ref,
      reason: "Asked us by email",
    });
    expect(noticeOf(response, ref)?.outcome).toBe("removed");
    expect(await leadRow(addressOf(1))).toBeUndefined();
    const [revoked] = await testDb
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "consent.revoked"));
    expect(revoked?.reasonCode).toBe("lead_removed");
    expect(revoked?.actorKind).toBe("operator");
    expect(revoked?.actorRef).not.toBeNull();
  });

  it("asks a founder to sign in first, and changes nothing without one", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    signIn({ founder: false });
    const response = await invite(ref);
    expect(noticeOf(response, ref)?.outcome).toBe("signin");
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    expect((await leadRow(addressOf(1)))?.inviteDueAt).toBeNull();
  });

  it("takes no form whose token was drawn for another change, lead or sitting", async () => {
    await joined(addressOf(1));
    await joined(addressOf(2));
    const ref = refOf(addressOf(1));
    for (const csrf of [
      tokenFor("remove", ref),
      tokenFor("invite", refOf(addressOf(2))),
      "",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const response = await invite(ref, { csrf });
      expect(response.status).toBe(403);
    }
    const drawn = tokenFor("invite", ref);
    signIn();
    expect((await invite(ref, { csrf: drawn })).status).toBe(403);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    expect(await leadRow(addressOf(1))).toBeDefined();
  });

  it("takes a post from our own origin alone", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    for (const options of [
      { origin: "https://elsewhere.example", site: "cross-site" },
      { origin: null },
      { site: "same-site" },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, as a request.
      const response = await post(
        {
          intent: "invite",
          csrf: tokenFor("invite", ref),
          lead: ref,
          hours: "48",
          reason: "Met at the meetup",
        },
        options
      );
      expect(response.status).toBe(403);
    }
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });

  it("refuses, changing nothing, where the ledger's keys are not on the server", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    vi.stubEnv("AUDIT_MASTER_KEY", "short");
    const response = await invite(ref);
    expect(noticeOf(response, ref)).toMatchObject({ outcome: "refused" });
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    expect((await leadRow(addressOf(1)))?.inviteDueAt).toBeNull();
  });

  it("is no route with the console off, and sends a post with no sitting to sign in", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    jar.clear();
    const away = await invite(ref);
    expect(away.status).toBe(303);
    expect(away.headers.get("location")).toBe("/ops/login");
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect((await invite(ref)).status).toBe(404);
    expect(await testDb.select().from(betaInvites)).toEqual([]);
  });
});

describe("the waitlist page, /ops/waitlist (WLM33)", () => {
  it("lists each lead masked, newest first, with no name and no whole address", async () => {
    await joined(addressOf(1), Date.now() - 60_000);
    await joined(otherDomain);
    const html = await page();
    expect(html).toContain("l•••@example.com");
    expect(html).toContain("l•••@elsewhere.example.org");
    expect(html.indexOf(refOf(otherDomain))).toBeLessThan(
      html.indexOf(refOf(addressOf(1)))
    );
    expect(html).not.toContain(addressOf(1));
    expect(html).not.toContain(otherDomain);
    expect(html).not.toContain("Avery");
    expect(html).not.toContain("Quill");
    // No script of the page's own: the pop-up is the browser's own popover.
    expect(html).not.toContain("<script");
    // The console's nav names the page, after the sign-up funnel.
    expect(html).toMatch(
      /Sign-up<\/a><\/li><li><a[^>]*href="\/ops\/waitlist"/u
    );
  });

  it("filters by invited, not invited and a search on a reference or a domain", async () => {
    await joined(addressOf(1));
    await joined(otherDomain);
    await invite(refOf(addressOf(1)));
    const invitedOnly = await page({ show: "invited" });
    expect(invitedOnly).toContain(refOf(addressOf(1)));
    expect(invitedOnly).not.toContain(refOf(otherDomain));
    expect(invitedOnly).toContain("Sending");
    const open = await page({ show: "open" });
    expect(open).toContain(refOf(otherDomain));
    expect(open).not.toContain(refOf(addressOf(1)));
    const byDomain = await page({ q: "elsewhere.example" });
    expect(byDomain).toContain(refOf(otherDomain));
    expect(byDomain).not.toContain(refOf(addressOf(1)));
    const byRef = await page({ q: refOf(addressOf(1)) });
    expect(byRef).toContain(refOf(addressOf(1)));
    expect(byRef).not.toContain(refOf(otherDomain));
  });

  it("gives a signed-in founder the pop-up's two forms, each with its own token", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const html = await page();
    // An attribute's name is read without regard to case, as a browser's parser reads it.
    expect(html.toLowerCase()).toContain(`popovertarget="invite-${ref}"`);
    expect(html).toContain(`id="invite-${ref}" popover="auto"`);
    expect(html).toContain('action="/ops/waitlist/change"');
    expect(html).toContain(`value="${tokenFor("invite", ref)}"`);
    expect(html).toContain(`value="${tokenFor("remove", ref)}"`);
    expect(html).toContain(`value="${tokenFor("block", ref)}"`);
    expect(html).toContain(`value="${tokenFor("block-domain", ref)}"`);
    // No market is asked (WLA7): the hours, a reason, and where a place can be given now.
    expect(html).not.toContain('name="market"');
    expect(html).toContain('name="hours"');
    expect(html).toContain(
      "A place can be given to a mobile number from: Australia"
    );
    expect(html).toContain(
      "Anywhere else, the sign-up page tells the person so."
    );
    expect(html).toContain(">Invite</button>");
    expect(html).toContain("Block this entry");
    expect(html).toContain("Block everyone at example.com");
    expect(html).toContain("Take off the list");
    // The blocked domains panel, its typed form drawn for the domains.
    expect(html).toContain("Blocked domains");
    expect(html).toContain(`value="${domainTokenFor("block-domain")}"`);
  });

  it("offers no block of a whole personal-mail domain, only of the entry", async () => {
    await joined("someone@gmail.com");
    const html = await page();
    expect(html).toContain("Block this entry");
    expect(html).not.toContain("Block everyone at");
  });

  it("asks no market or hours where a failed invite still open goes again, and asks them where a new one is issued", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    await invite(ref);
    // Three sends failed: the mark is cleared and the code kept, as the sweep leaves it.
    await testDb
      .update(waitlistLeads)
      .set({ inviteDueAt: null, inviteTries: 3 });
    const open = await page();
    expect(open).toContain("so the same link goes again");
    expect(open).toContain("Send it again");
    expect(open).toContain(
      `<input type="hidden" name="hours" value="${String(waitlistInvite.usualHours)}"/>`
    );
    expect(open).not.toContain('name="market"');
    expect(open).not.toContain("Hours it lasts");
    expect(open).not.toContain("Invite again");
    expect(open).toContain(">Failed<");
    // CL-6 (WLA32): failed with its link still open, it holds a place, so it reads as invited.
    expect(await page({ show: "invited" })).toContain(ref);
    expect(await page({ show: "open" })).not.toContain(ref);
    // The link ran out: a new one, with the hours asked.
    await testDb.update(waitlistLeads).set({
      inviteExpiresAt: new Date(Date.now() - 60_000),
    });
    const lapsed = await page();
    expect(lapsed).toContain("ran out or was taken back, so this makes a new");
    expect(lapsed).toContain("Hours it lasts");
    expect(lapsed).toContain("Invite again");
    expect(lapsed).not.toContain("Send it again");
    expect(lapsed).toContain("Ran out ");
    // CL-1 (WLA28): due as well, its link run out before any sweep reached it. The page offers a
    // new link, and the invite makes one rather than saying it is already on its way.
    await testDb
      .update(waitlistLeads)
      .set({ inviteDueAt: new Date(Date.now() - 120_000) });
    const dueLapsed = await page();
    expect(dueLapsed).toContain("Invite again");
    expect(dueLapsed).toContain("Ran out ");
    expect(await inviteNow(addressOf(1))).toMatchObject({
      outcome: "invited",
    });
  });

  it("offers no form without a founder's sign-in, and says where to sign in", async () => {
    await joined(addressOf(1));
    signIn({ founder: false });
    const html = await page();
    expect(html).toContain("Inviting takes a founder&#x27;s sign-in");
    expect(html).toContain('href="/ops/prompts"');
    expect(html).not.toContain('<form action="/ops/waitlist/change"');
    expect(html).not.toContain('name="csrf"');
  });

  // CL-2 (WLA31): a subdivision was folded into its whole country, both ways.
  it.each([
    [
      "California's area codes alone",
      { "markets.us-ca.status": "internal" },
      "A place can be given to a mobile number from: US-CA (United States, by area code).",
    ],
    [
      "the United States' own market alone",
      { "markets.us.status": "internal" },
      "A place can be given to a mobile number from: United States (except US-CA, US-CO, US-NY by area code).",
    ],
    [
      "Canada, with Quebec held",
      {
        "markets.ca.status": "internal",
        "markets.ca-qc.status": "internal",
      },
      "A place can be given to a mobile number from: Canada (except CA-QC by area code).",
    ],
  ])(
    "names where a place can be given per market, never a whole country for a part: %s",
    async (_what, standing, line) => {
      await joined(addressOf(1));
      vi.stubEnv(
        "CONTROL_PLANE_OVERRIDES",
        JSON.stringify({ ...noMarketTakesTesters, ...standing })
      );
      expect(await page()).toContain(line);
    }
  );

  it("says no invite can be made where no country takes testers, and shows no invite form", async () => {
    await joined(addressOf(1));
    vi.stubEnv("CONTROL_PLANE_OVERRIDES", JSON.stringify(noMarketTakesTesters));
    const html = await page();
    expect(html).toContain(
      "No invite can be made now: no country takes testers of its own today, so a link could give nobody a place."
    );
    expect(html).not.toContain('name="hours"');
    expect(html).not.toContain("A place can be given");
    expect(html).toContain("Block this entry");
    expect(html).toContain("Take off the list");
  });

  it("says no invite can be made where the ceiling has no room, and shows no invite form", async () => {
    await joined(addressOf(1));
    await fillTheCeiling();
    const html = await page({ q: refOf(addressOf(1)) });
    expect(html).toContain(
      `No invite can be made now: every place the file allows (${String(closedBeta.placesCeiling)}) is taken or held by an open link.`
    );
    expect(html).not.toContain('name="hours"');
  });

  it("shows what a change came to, sealed for this sitting", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const response = await invite(ref);
    const url = new URL(response.headers.get("location") ?? "", origin);
    const html = await page(Object.fromEntries(url.searchParams));
    expect(html).toContain(
      "Invited. Their link is made, and the note with it goes out within a few minutes."
    );
    // Another sitting's address shows nothing.
    signIn();
    expect(await page(Object.fromEntries(url.searchParams))).not.toContain(
      "Invited."
    );
  });
});

describe("blocking from the console (WLA8, WLA9, WLA11)", () => {
  const ledgerOf = (type: string) =>
    testDb.select().from(auditEvents).where(eq(auditEvents.type, type));

  it("blocks and unblocks a lead, on the ledger as the founder, and takes its open link back", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    await invite(ref);
    const blocked = await leadPost("block", ref);
    expect(noticeOf(blocked, ref)?.outcome).toBe("blocked");
    const row = await leadRow(addressOf(1));
    expect(row?.blockedAt).not.toBeNull();
    expect(row?.inviteLinkHash).toBeNull();
    expect(row?.inviteDueAt).toBeNull();
    const [mark] = await ledgerOf("waitlist.lead_blocked");
    expect(mark?.actorKind).toBe("operator");
    expect(mark?.actorRef).not.toBeNull();
    // Blocked twice is refused in the rule's own words.
    expect(noticeOf(await leadPost("block", ref), ref)).toMatchObject({
      outcome: "refused",
      lines: ["They are blocked, by their own entry or their email's domain."],
    });
    const html = await page();
    expect(html).toContain("Blocked: this entry");
    expect(html).toContain(">Unblock</button>");
    expect(html).not.toContain('name="hours"');
    expect(await page({ show: "blocked" })).toContain(ref);
    expect(await page({ show: "open" })).not.toContain(ref);
    expect(noticeOf(await leadPost("unblock", ref), ref)?.outcome).toBe(
      "unblocked"
    );
    expect((await leadRow(addressOf(1)))?.blockedAt).toBeNull();
    expect(await ledgerOf("waitlist.lead_unblocked")).toHaveLength(1);
    expect(noticeOf(await leadPost("unblock", ref), ref)).toMatchObject({
      outcome: "refused",
      lines: ["They are not blocked."],
    });
  });

  // CL-8 (WLA34): a hand-made post for a row whose email will not open answered that the server broke.
  it("refuses, in words, a domain's block from a row whose email will not open, blocking nothing", async () => {
    await joinWaitlistLead(testDb, {
      email: addressOf(1),
      name,
      consentWording: agreed,
      welcome: false,
      now: Date.now(),
      secretEncryptionKey: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
      keyring: ledgerKeyring(),
    });
    const ref = refOf(addressOf(1));
    expect(noticeOf(await leadPost("block-domain", ref), ref)).toMatchObject({
      outcome: "refused",
      lines: [
        "Their email will not open under the server's key, so its domain cannot be read: block the entry instead.",
      ],
    });
    expect(await testDb.select().from(waitlistBlockedDomains)).toEqual([]);
  });

  it("blocks a domain from a lead's row by the lead's own email, never a domain the form carries", async () => {
    await joined(addressOf(1));
    await joined(otherDomain);
    const ref = refOf(addressOf(1));
    const response = await leadPost("block-domain", ref, {
      domain: "elsewhere.example.org",
    });
    expect(noticeOf(response, ref)?.outcome).toBe("domain_blocked");
    const html = await page();
    expect(html).toContain(
      '<span class="type-compact-code">example.com</span>'
    );
    expect(html).not.toContain(
      '<span class="type-compact-code">elsewhere.example.org</span>'
    );
    const blockedOnly = await page({ show: "blocked" });
    expect(blockedOnly).toContain(ref);
    expect(blockedOnly).toContain("Blocked: their email&#x27;s domain");
    expect(blockedOnly).not.toContain(refOf(otherDomain));
    // The domain is on the ledger by a hash of it, never in the clear.
    const [mark] = await ledgerOf("waitlist.domain_blocked");
    expect(JSON.stringify(mark)).not.toContain("example.com");
    // A domain-blocked lead is refused an invite.
    expect(noticeOf(await invite(ref), ref)).toMatchObject({
      outcome: "refused",
    });
  });

  it("blocks and unblocks a typed domain from the panel, on its own token, and refuses a personal-mail one", async () => {
    await joined(addressOf(1));
    const blocked = await domainPost("block-domain", "Example.com");
    expect(noticeOf(blocked, undefined)?.outcome).toBe("domain_blocked");
    // Nothing of the domain is in the address the page is sent back to.
    expect(blocked.headers.get("location")).not.toContain("example");
    expect(await page({ show: "blocked" })).toContain(refOf(addressOf(1)));
    expect(
      noticeOf(await domainPost("block-domain", "example.com"), undefined)
    ).toMatchObject({
      outcome: "refused",
      lines: ["That domain is blocked already."],
    });
    expect(
      noticeOf(await domainPost("block-domain", "gmail.com"), undefined)
    ).toMatchObject({
      outcome: "refused",
      lines: [
        "That is a personal-mail domain, which is never blocked whole: block the entry instead.",
      ],
    });
    expect(
      noticeOf(await domainPost("block-domain", "not a domain"), undefined)
    ).toMatchObject({
      outcome: "refused",
      lines: ["That is not a domain: type one like example.com, with no @."],
    });
    const unblocked = await domainPost("unblock-domain", "example.com");
    expect(noticeOf(unblocked, undefined)?.outcome).toBe("domain_unblocked");
    expect(await page({ show: "blocked" })).not.toContain(refOf(addressOf(1)));
    expect(
      noticeOf(await domainPost("unblock-domain", "example.com"), undefined)
    ).toMatchObject({
      outcome: "refused",
      lines: ["That domain is not blocked."],
    });
  });

  it("takes no domain's change on a lead's token, and no lead's on the domains'", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    const onLeadToken = await post({
      intent: "block-domain",
      csrf: tokenFor("block-domain", ref),
      domain: "example.com",
      reason: "Spam sign-ups",
    });
    expect(onLeadToken.status).toBe(403);
    const onDomainsToken = await post({
      intent: "block",
      csrf: domainTokenFor("block"),
      lead: ref,
      reason: "Spam sign-ups",
    });
    expect(onDomainsToken.status).toBe(403);
    // A domain's unblock names a domain, never a lead.
    const unblockByLead = await post({
      intent: "unblock-domain",
      csrf: tokenFor("unblock-domain", ref),
      lead: ref,
      reason: "Spam sign-ups",
    });
    expect(unblockByLead.status).toBe(400);
    expect((await leadRow(addressOf(1)))?.blockedAt).toBeNull();
    expect(await ledgerOf("waitlist.domain_blocked")).toEqual([]);
  });

  it("shows an entry that left while blocked in the Blocked panel, and unblocks it by its reference (WLA17)", async () => {
    await joined(addressOf(1));
    const ref = refOf(addressOf(1));
    await leadPost("block", ref);
    expect(
      await leaveWaitlistLead(testDb, {
        leadHash: leadHashOf(addressOf(1)),
        now: Date.now(),
        keyring: ledgerKeyring(),
      })
    ).toBe(true);
    const html = await page();
    expect(html).toContain("Entries that left the list while blocked");
    expect(html).toContain(
      `<span class="type-compact-code">${ref}</span> blocked`
    );
    expect(html).toContain(`value="${tokenFor("unblock", ref)}"`);
    expect(noticeOf(await leadPost("unblock", ref), ref)?.outcome).toBe(
      "unblocked"
    );
    expect(await page()).not.toContain(
      "Entries that left the list while blocked"
    );
  });

  it("filters work and personal email by the settings' personal-mail list", async () => {
    await joined(addressOf(1));
    await joined("someone@gmail.com");
    const work = await page({ show: "work" });
    expect(work).toContain(refOf(addressOf(1)));
    expect(work).not.toContain(refOf("someone@gmail.com"));
    const personal = await page({ show: "personal" });
    expect(personal).toContain(refOf("someone@gmail.com"));
    expect(personal).not.toContain(refOf(addressOf(1)));
  });
});
