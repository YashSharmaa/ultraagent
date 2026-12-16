/**
 * A founder's invite to a lead on the landing site's list (WLM31), mailed by the minute sweep's own
 * step on real SQL, the real ledger, the lead's own single-use link (WLA1) and the real 'ready'
 * letter, through a fake mail sender standing where the deployment's would: once a due row, from the
 * founders' address, with the link in its one button, in the welcome notes' day's room, never dropped
 * for being late, kept sealed after three failed sends, mailed nothing once blocked (WLA10), and with
 * no address, name, code or link in a log, a ledger row or a counter. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import { closedBeta, waitlistWelcome } from "@config/settings";
import { inviteHours } from "@core/beta/invite";
import { waitlistReadyEmail } from "@core/beta/waitlist-welcome";
import type { AgentMailOutgoing } from "@core/ports/agent-mail";
import { auditEvents, telemetryPoints } from "@db/schema/audit";
import { betaInvites } from "@db/schema/beta";
import { requestWindows } from "@db/schema/request-windows";
import { waitlistBlockedDomains, waitlistLeads } from "@db/schema/waitlist";
import type * as Leads from "@db/services/waitlist-leads";
import { consentWordingDigest } from "@db/services/waitlist";
import type * as Origin from "@shared/environment/origin";

const pglite = new PGlite();
const testDb = drizzle(pglite);

/** This deployment's own public address, which a test may take away. */
interface DeploymentAddress {
  origin: string | undefined;
}

const state = vi.hoisted(() => {
  const sent: AgentMailOutgoing[] = [];
  const opened: string[] = [];
  // This deployment's own public address, or none.
  const where: DeploymentAddress = {
    origin: "https://app.example.com",
  };
  return {
    sent,
    failing: false,
    slow: false,
    markFails: false,
    opened,
    ...where,
  };
});

const appOrigin = "https://app.example.com";

vi.mock("@shared/environment/origin", async (importOriginal) => {
  const actual = await importOriginal<typeof Origin>();
  return { ...actual, publicWebOrigin: () => state.origin };
});

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

// Which of a lead's sealed values the step opens, by kind alone.
vi.mock("@db/services/waitlist-leads", async (importOriginal) => {
  const actual = await importOriginal<typeof Leads>();
  return {
    ...actual,
    openLeadEmail: (...args: Parameters<typeof actual.openLeadEmail>) => {
      state.opened.push("email");
      return actual.openLeadEmail(...args);
    },
    openLeadName: (...args: Parameters<typeof actual.openLeadName>) => {
      state.opened.push("name");
      return actual.openLeadName(...args);
    },
    openLeadInvite: (...args: Parameters<typeof actual.openLeadInvite>) => {
      state.opened.push("invite");
      return actual.openLeadInvite(...args);
    },
    // The mark after a send, failing where a test says the database went away.
    inviteSent: (...args: Parameters<typeof actual.inviteSent>) =>
      state.markFails
        ? Promise.reject(new Error("db went away"))
        : actual.inviteSent(...args),
  };
});

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      statusMail: () =>
        Promise.resolve({
          adapter: "fake",
          port: {
            domain: () => "mail.example.com",
            send: async (mail: AgentMailOutgoing) => {
              if (state.failing) {
                // Naming the address and the link, in its words and its code, as a vendor's own
                // error may, so a step that logged a failure's words would show them.
                const words = `refused ${mail.to.join(" ")}: ${mail.text}`;
                throw Object.assign(new Error(words), { code: words });
              }
              // Slow enough that a second sweep at the same moment reads the row meanwhile.
              if (state.slow) {
                await new Promise((resolve) => {
                  setTimeout(resolve, 20);
                });
              }
              state.sent.push(mail);
              return { id: `m${String(state.sent.length)}` };
            },
          },
        }),
      source: { effective: () => Promise.resolve({ plane }) },
      telemetry: { metric: () => undefined },
    },
  };
});

const { sendWaitlistInvites } =
  await import("@agent/lib/messaging/waitlist-invite");
const {
  blockWaitlistLead,
  inviteWaitlistLead,
  joinWaitlistLead,
  leadHashOf,
  leadInviteState,
  listWaitlistLeads,
  openLeadInvite,
} = await import("@db/services/waitlist-leads");
const { takeRequestSlot } = await import("@db/services/request-windows");
const { readAuditKeyring } = await import("@db/services/audit/keys");
const { readEnvironmentVariable } =
  await import("@shared/environment/env/control-plane");
const ledgerKeyring = () =>
  readAuditKeyring(readEnvironmentVariable, false).keyring;

const secret = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const hourMs = 60 * 60 * 1000;
const agreed = consentWordingDigest(controlPlane.copy.waitlistLead.consent);
const name = "Avery Quill";
const addressOf = (index: number) => `lead.${String(index)}@example.com`;
const leaveUrl = new URL("/waitlist", appOrigin).href;

/** A lead who joined, then was invited by a founder from the console at `at`: its link's hash. */
async function invited(
  index: number,
  at = Date.now(),
  hours: number = inviteHours.most
) {
  await joinWaitlistLead(testDb, {
    email: addressOf(index),
    name,
    consentWording: agreed,
    welcome: false,
    now: at,
    secretEncryptionKey: secret,
    keyring: ledgerKeyring(),
  });
  const done = await inviteWaitlistLead(testDb, {
    leadHash: leadHashOf(addressOf(index)),
    hours,
    by: "founder:0123456789abcdef",
    ceiling: closedBeta.placesCeiling,
    now: at,
    secretEncryptionKey: secret,
    keyring: ledgerKeyring(),
  });
  if (done.outcome !== "invited") throw new Error("The invite should issue.");
  const [row] = await testDb
    .select({ linkHash: waitlistLeads.inviteLinkHash })
    .from(waitlistLeads)
    .where(eq(waitlistLeads.leadHash, leadHashOf(addressOf(index))));
  if (!row?.linkHash) throw new Error("The link should be on the row.");
  return row.linkHash;
}

async function rowOf(index: number) {
  const [row] = await testDb
    .select()
    .from(waitlistLeads)
    .where(eq(waitlistLeads.leadHash, leadHashOf(addressOf(index))));
  return row;
}

async function counted() {
  const points = await testDb.select().from(telemetryPoints);
  return points
    .filter((point) => point.name === "waitlist.invite")
    .map((point) => point.labels);
}

let logged: string[] = [];

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  Object.assign(state, {
    sent: [],
    failing: false,
    slow: false,
    markFails: false,
    opened: [],
    origin: appOrigin,
  });
  logged = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
  await testDb.delete(waitlistLeads);
  await testDb.delete(waitlistBlockedDomains);
  await testDb.delete(betaInvites);
  await testDb.delete(requestWindows);
  await testDb.delete(telemetryPoints);
  await testDb.delete(auditEvents);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pglite.close();
});

describe("a founder's invite from the minute sweep (WLM31)", () => {
  it("mails one 'ready' note a due row, with the invite's link in its button, and never twice", async () => {
    const now = Date.now();
    const at = now - 60_000;
    const linkHash = await invited(1, at);
    const before = await rowOf(1);
    const code = openLeadInvite(
      {
        leadHash: leadHashOf(addressOf(1)),
        sealedInvite: before?.sealedInvite ?? "",
      },
      secret
    );
    state.opened = [];
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 1,
      failed: 0,
      held: 0,
      blocked: 0,
    });
    const link = new URL(`/i/${code}`, appOrigin).href;
    const letter = waitlistReadyEmail({
      copy: controlPlane.copy,
      name: controlPlane.product.name,
      link,
      leaveUrl,
      until: at + inviteHours.most * hourMs,
      sentAt: now,
    });
    expect(state.sent).toEqual([
      {
        from: {
          address: `${closedBeta.acceptanceSender}@mail.example.com`,
          name: controlPlane.product.name,
        },
        to: [addressOf(1)],
        subject: "Your invite is here",
        text: letter.text,
        html: letter.html,
        idempotencyKey: `waitlist-invite-${leadHashOf(addressOf(1))}-${linkHash.slice(0, 32)}`,
      },
    ]);
    expect(state.sent[0]?.html).toContain(`href="${link}"`);
    expect(state.sent[0]?.text).toContain(link);
    const after = await rowOf(1);
    expect(after?.invitedAt?.getTime()).toBe(now);
    expect(after?.inviteDueAt).toBeNull();
    expect(after?.sealedInvite).toBeNull();
    // The link stays open once it went, and no place is made until their own proof (WLA2).
    expect(after?.inviteLinkHash).toBe(linkHash);
    expect(after?.inviteId).toBeNull();
    expect(await testDb.select().from(betaInvites)).toEqual([]);
    await sendWaitlistInvites(now + 60_000);
    expect(state.sent).toHaveLength(1);
    expect(await counted()).toEqual([{ result: "sent" }]);
  });

  it("mails nothing and changes nothing where the deployment has no public address of its own", async () => {
    const now = Date.now();
    await invited(1, now - 60_000);
    const before = await rowOf(1);
    state.origin = undefined;
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 0,
      failed: 0,
      held: 0,
      blocked: 0,
    });
    expect(state.sent).toEqual([]);
    expect(state.opened).toEqual([]);
    expect(await rowOf(1)).toEqual(before);
    expect(await counted()).toEqual([]);
  });

  it("opens the email and the code alone, and the name is in no mail", async () => {
    const now = Date.now();
    await invited(1, now);
    state.opened = [];
    await sendWaitlistInvites(now);
    expect(state.opened.toSorted()).toEqual(["email", "invite"]);
    const mail = JSON.stringify(state.sent);
    expect(mail).not.toContain("Avery");
    expect(mail).not.toContain("Quill");
  });

  it("never drops an invite for being late", async () => {
    const now = Date.now();
    await invited(1, now - 3 * 24 * hourMs);
    expect(await sendWaitlistInvites(now)).toMatchObject({ sent: 1 });
  });

  it("shares the welcome notes' day's room, and waits for it", async () => {
    const now = Date.now();
    await invited(1, now);
    /* oxlint-disable eslint/no-await-in-loop -- The day's welcome notes, one after another. */
    for (let note = 0; note < waitlistWelcome.perDay; note += 1) {
      await takeRequestSlot(testDb, {
        door: "waitlist_welcome",
        source: "sweep",
        windowMs: 24 * hourMs,
        perSource: waitlistWelcome.perDay,
        perEveryone: waitlistWelcome.perDay,
        now,
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 0,
      failed: 0,
      held: 1,
      blocked: 0,
    });
    expect(state.sent).toEqual([]);
    expect((await rowOf(1))?.inviteDueAt).not.toBeNull();
    expect(await counted()).toEqual([{ result: "held" }]);
  });

  it("keeps a failed row due, stops at the third failure with its code kept, and writes no address, code or link", async () => {
    const now = Date.now();
    await invited(1, now);
    const sealed = (await rowOf(1))?.sealedInvite ?? "";
    const code = openLeadInvite(
      { leadHash: leadHashOf(addressOf(1)), sealedInvite: sealed },
      secret
    );
    state.failing = true;
    /* oxlint-disable eslint/no-await-in-loop -- A sweep a minute, each read after it, in order. */
    for (let sweep = 0; sweep < 3; sweep += 1) {
      await sendWaitlistInvites(now + sweep * 60_000);
      const row = await rowOf(1);
      expect(row?.inviteTries).toBe(sweep + 1);
      expect(row?.inviteDueAt === null).toBe(sweep === 2);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await sendWaitlistInvites(now + 4 * 60_000);
    const row = await rowOf(1);
    expect(row?.inviteTries).toBe(3);
    expect(row?.invitedAt).toBeNull();
    expect(row?.sealedInvite).toBe(sealed);
    expect(await counted()).toEqual([
      { result: "failed" },
      { result: "failed" },
      { result: "failed" },
    ]);
    expect(logged.length).toBeGreaterThan(0);
    const written = async (table: string) =>
      (
        await pglite.query<{ row: string }>(
          `SELECT t::text AS row FROM ${table} t`
        )
      ).rows.map(({ row: text }) => text);
    const everything = [
      ...logged,
      ...(await written("audit_events")),
      ...(await written("telemetry_points")),
      ...(await written("request_windows")),
    ].join("\n");
    expect(everything).not.toContain("example.com");
    expect(everything).not.toContain("Avery");
    expect(everything).not.toContain(code);
    expect(everything).not.toContain("/i/");
  });
});

describe("one note an invite, whatever happens around the send (WLM36)", () => {
  it("mails once where two sweeps run at the same moment", async () => {
    const now = Date.now();
    await invited(1, now - 1000);
    state.slow = true;
    const both = await Promise.all([
      sendWaitlistInvites(now),
      sendWaitlistInvites(now),
    ]);
    expect(state.sent.map((mail) => mail.to)).toEqual([[addressOf(1)]]);
    expect(
      both.map((done) => done.sent).toSorted((one, two) => one - two)
    ).toEqual([0, 1]);
    expect(await counted()).toEqual([{ result: "sent" }]);
  });

  it("mails nothing again where the mark after a send fails, and counts the one sent", async () => {
    const now = Date.now();
    await invited(1, now);
    state.markFails = true;
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 1,
      failed: 0,
      held: 0,
      blocked: 0,
    });
    state.markFails = false;
    expect(await sendWaitlistInvites(now + 60_000)).toMatchObject({ sent: 0 });
    expect(state.sent).toHaveLength(1);
    expect((await rowOf(1))?.inviteDueAt).toBeNull();
    expect(await counted()).toEqual([{ result: "sent" }]);
  });

  // M4 (WLA18): the founder's path, which the console and `--invite` offer for a row reading
  // 'failed': the row reads 'sent' from the sweep's claim, so 'send it again' is refused and the
  // person is mailed once, whatever the mail service's own window keeps.
  it("refuses a founder's invite again where the mark after a send failed, and mails once", async () => {
    const now = Date.now();
    await invited(1, now);
    state.markFails = true;
    expect(await sendWaitlistInvites(now)).toMatchObject({ sent: 1 });
    state.markFails = false;
    const [listed] = await listWaitlistLeads(testDb);
    expect(listed === undefined ? "none" : leadInviteState(listed, now)).toBe(
      "sent"
    );
    const later = now + 25 * hourMs;
    expect(
      await inviteWaitlistLead(testDb, {
        leadHash: leadHashOf(addressOf(1)),
        hours: inviteHours.most,
        by: "founder:0123456789abcdef",
        ceiling: closedBeta.placesCeiling,
        now: later,
        secretEncryptionKey: secret,
        keyring: ledgerKeyring(),
      })
    ).toEqual({ outcome: "refused", refused: "lead.invited" });
    expect(await sendWaitlistInvites(later)).toMatchObject({ sent: 0 });
    expect(state.sent).toHaveLength(1);
  });
});

describe("a link that lapsed while it waited (WLM37, WLA5)", () => {
  it("mails nothing for one run out, shows it lapsed, and a founder's invite again makes a new link", async () => {
    const now = Date.now();
    const first = await invited(1, now - 3 * hourMs, 1);
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 0,
      failed: 1,
      held: 0,
      blocked: 0,
    });
    expect(state.sent).toEqual([]);
    const row = await rowOf(1);
    expect(row?.inviteDueAt).toBeNull();
    expect(row?.sealedInvite).not.toBeNull();
    const [listed] = await listWaitlistLeads(testDb);
    expect(listed === undefined ? "none" : leadInviteState(listed, now)).toBe(
      "lapsed"
    );
    const again = await inviteWaitlistLead(testDb, {
      leadHash: leadHashOf(addressOf(1)),
      hours: inviteHours.most,
      by: "founder:0123456789abcdef",
      ceiling: closedBeta.placesCeiling,
      now,
      secretEncryptionKey: secret,
      keyring: ledgerKeyring(),
    });
    expect(again.outcome).toBe("invited");
    const second = (await rowOf(1))?.inviteLinkHash ?? "";
    expect(second).not.toBe(first);
    expect(await sendWaitlistInvites(now + 60_000)).toMatchObject({ sent: 1 });
    expect(state.sent[0]?.idempotencyKey).toContain(second.slice(0, 32));
  });

  it("mails nothing for one a founder blocked while it waited: the block took it back", async () => {
    const now = Date.now();
    await invited(1, now - 1000);
    expect(
      await blockWaitlistLead(testDb, {
        leadHash: leadHashOf(addressOf(1)),
        by: "founder:0123456789abcdef",
        now: now - 500,
        keyring: ledgerKeyring(),
      })
    ).toEqual({ outcome: "blocked" });
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 0,
      failed: 0,
      held: 0,
      blocked: 0,
    });
    expect(state.sent).toEqual([]);
    const row = await rowOf(1);
    expect(row?.inviteDueAt).toBeNull();
    expect(row?.inviteLinkHash).toBeNull();
    expect(row?.sealedInvite).toBeNull();
  });
});

describe("a lead blocked by the time its link is sent (WLA10)", () => {
  it("mails nothing to a lead whose mark is set, takes its link back and uses no room", async () => {
    const now = Date.now();
    await invited(1, now - 1000);
    await testDb
      .update(waitlistLeads)
      .set({ blockedAt: new Date(now - 500) })
      .where(eq(waitlistLeads.leadHash, leadHashOf(addressOf(1))));
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 0,
      failed: 0,
      held: 0,
      blocked: 1,
    });
    expect(state.sent).toEqual([]);
    const row = await rowOf(1);
    expect(row?.inviteLinkHash).toBeNull();
    expect(row?.inviteDueAt).toBeNull();
    expect(row?.sealedInvite).toBeNull();
    expect(await testDb.select().from(requestWindows)).toEqual([]);
    expect(await counted()).toEqual([{ result: "blocked" }]);
  });

  it("mails nothing to a lead whose email is under a blocked domain, and still mails the others", async () => {
    const now = Date.now();
    await invited(1, now - 2000);
    await joinWaitlistLead(testDb, {
      email: "someone@mail.corp.example",
      name,
      consentWording: agreed,
      welcome: false,
      now: now - 1000,
      secretEncryptionKey: secret,
      keyring: ledgerKeyring(),
    });
    expect(
      await inviteWaitlistLead(testDb, {
        leadHash: leadHashOf("someone@mail.corp.example"),
        hours: inviteHours.most,
        by: "founder:0123456789abcdef",
        ceiling: closedBeta.placesCeiling,
        now: now - 1000,
        secretEncryptionKey: secret,
        keyring: ledgerKeyring(),
      })
    ).toMatchObject({ outcome: "invited" });
    // Blocked as a row alone, as if between the invite and the send.
    await testDb
      .insert(waitlistBlockedDomains)
      .values({ domain: "corp.example", createdAt: new Date(now - 500) });
    expect(await sendWaitlistInvites(now)).toEqual({
      sent: 1,
      failed: 0,
      held: 0,
      blocked: 1,
    });
    expect(state.sent.map((mail) => mail.to)).toEqual([[addressOf(1)]]);
    const [blocked] = await testDb
      .select()
      .from(waitlistLeads)
      .where(
        eq(waitlistLeads.leadHash, leadHashOf("someone@mail.corp.example"))
      );
    expect(blocked?.inviteLinkHash).toBeNull();
    const written = async (table: string) =>
      (
        await pglite.query<{ row: string }>(
          `SELECT t::text AS row FROM ${table} t`
        )
      ).rows.map(({ row: text }) => text);
    const everything = [
      ...logged,
      ...(await written("audit_events")),
      ...(await written("telemetry_points")),
    ].join("\n");
    expect(everything).not.toContain("corp.example");
  });
});
