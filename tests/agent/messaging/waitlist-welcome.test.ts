/**
 * The welcome note of the landing site's list (WLM3, WLM4), sent by the minute sweep's own step on
 * real SQL, the real ledger and the real letter, through a fake mail sender standing where the
 * deployment's would: once a due row, from the founders' address, never twice, within the day's
 * room and a day of the join, and with no address, name or subject in a log, a ledger row or a
 * counter.
 */
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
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
import type * as Settings from "@config/settings";
import { closedBeta, waitlistWelcome } from "@config/settings";
import { waitlistWelcomeEmail } from "@core/beta/waitlist-welcome";
import type { AgentMailOutgoing } from "@core/ports/agent-mail";
import { auditEvents, telemetryPoints } from "@db/schema/audit";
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
    serving: true,
    onJoin: true,
    opened,
    markFails: false,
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

vi.mock("@config/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof Settings>();
  return {
    ...actual,
    get waitlistWelcome() {
      return { ...actual.waitlistWelcome, onJoin: state.onJoin };
    },
  };
});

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
    // The mark after a send, failing where a test says the database went away.
    welcomeSent: (...args: Parameters<typeof actual.welcomeSent>) =>
      state.markFails
        ? Promise.reject(new Error("db went away"))
        : actual.welcomeSent(...args),
  };
});

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      statusMail: () =>
        Promise.resolve(
          state.serving
            ? {
                adapter: "fake",
                port: {
                  domain: () => "mail.example.com",
                  send: (mail: AgentMailOutgoing) => {
                    if (state.failing) {
                      // Naming the address and the subject, as a vendor's own error may, so a
                      // step that logged a failure's words would show them.
                      return Promise.reject(
                        new Error(
                          `refused ${mail.to.join(" ")}: ${mail.subject}`
                        )
                      );
                    }
                    state.sent.push(mail);
                    return Promise.resolve({
                      id: `m${String(state.sent.length)}`,
                    });
                  },
                },
              }
            : undefined
        ),
      source: { effective: () => Promise.resolve({ plane }) },
      telemetry: { metric: () => undefined },
    },
  };
});

const { sendWaitlistWelcomes } =
  await import("@agent/lib/messaging/waitlist-welcome");
const { joinWaitlistLead, leadHashOf, leaveWaitlistLead } =
  await import("@db/services/waitlist-leads");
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

async function joined(index: number, at: number, welcome = true) {
  await joinWaitlistLead(testDb, {
    email: addressOf(index),
    name,
    consentWording: agreed,
    welcome,
    now: at,
    secretEncryptionKey: secret,
    keyring: ledgerKeyring(),
  });
}

async function rows() {
  return testDb.select().from(waitlistLeads);
}

async function counted() {
  const points = await testDb.select().from(telemetryPoints);
  return points
    .filter((point) => point.name === "waitlist.welcome")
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
    serving: true,
    onJoin: true,
    opened: [],
    markFails: false,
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

describe("the welcome note from the minute sweep (WLM3)", () => {
  it("sends one mail a due row, from the founders' address, and never twice", async () => {
    const now = Date.now();
    await joined(1, now - 60_000);
    await joined(2, now - 30_000);
    await joined(3, now, false);
    expect(await sendWaitlistWelcomes(now)).toEqual({
      sent: 2,
      failed: 0,
      late: 0,
      held: 0,
      repeat: 0,
      blocked: 0,
    });
    const letter = waitlistWelcomeEmail({
      copy: controlPlane.copy,
      name: controlPlane.product.name,
      leaveUrl: new URL("/waitlist", appOrigin).href,
    });
    expect(state.sent).toEqual(
      [1, 2].map((index) => ({
        from: {
          address: `${closedBeta.acceptanceSender}@mail.example.com`,
          name: controlPlane.product.name,
        },
        to: [addressOf(index)],
        subject: letter.subject,
        text: letter.text,
        html: letter.html,
        idempotencyKey: `waitlist-welcome-${leadHashOf(addressOf(index))}`,
      }))
    );
    const after = await rows();
    for (const index of [1, 2]) {
      const row = after.find(
        (each) => each.leadHash === leadHashOf(addressOf(index))
      );
      expect(row?.welcomedAt?.getTime()).toBe(now);
      expect(row?.welcomeDueAt).toBeNull();
    }
    // The next sweep, and a join again, send nothing more.
    await joined(1, now + 1000);
    await sendWaitlistWelcomes(now + 60_000);
    expect(state.sent).toHaveLength(2);
    expect(await counted()).toEqual([{ result: "sent" }, { result: "sent" }]);
  });

  it("opens the email alone, and the name is in no mail", async () => {
    const now = Date.now();
    await joined(1, now);
    await sendWaitlistWelcomes(now);
    expect(state.opened).toEqual(["email"]);
    const mail = JSON.stringify(state.sent);
    expect(mail).not.toContain("Avery");
    expect(mail).not.toContain("Quill");
  });

  it("stops at the day's room: the 91st waits for the next day", async () => {
    const now = Date.now();
    for (let index = 0; index < 91; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One join after another, in order.
      await joined(index, now - 91_000 + index * 1000);
    }
    for (let sweep = 0; sweep < 19; sweep += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A sweep a minute, in order.
      await sendWaitlistWelcomes(now);
    }
    expect(state.sent).toHaveLength(waitlistWelcome.perDay);
    const due = (await rows()).filter((row) => row.welcomeDueAt !== null);
    expect(due.map((row) => row.leadHash)).toEqual([leadHashOf(addressOf(90))]);
    expect(await counted()).toContainEqual({ result: "held" });
  }, 60_000);

  it("clears a row a day old unsent, and counts it late", async () => {
    const now = Date.now();
    await joined(1, now - (waitlistWelcome.withinHours * hourMs + 60_000));
    expect(await sendWaitlistWelcomes(now)).toMatchObject({ late: 1, sent: 0 });
    expect(state.sent).toEqual([]);
    const [row] = await rows();
    expect(row?.welcomeDueAt).toBeNull();
    expect(row?.welcomedAt).toBeNull();
    expect(await counted()).toEqual([{ result: "late" }]);
  });

  it("keeps a failed row due, and clears it at the third failure, logging no address", async () => {
    const now = Date.now();
    await joined(1, now);
    state.failing = true;
    /* oxlint-disable eslint/no-await-in-loop -- A sweep a minute, each read after it, in order. */
    for (let sweep = 0; sweep < 3; sweep += 1) {
      await sendWaitlistWelcomes(now + sweep * 60_000);
      const [row] = await rows();
      expect(row?.welcomeTries).toBe(sweep + 1);
      expect(row?.welcomeDueAt === null).toBe(sweep === 2);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await sendWaitlistWelcomes(now + 4 * 60_000);
    expect((await rows())[0]?.welcomeTries).toBe(3);
    expect(await counted()).toEqual([
      { result: "failed" },
      { result: "failed" },
      { result: "failed" },
    ]);
    expect(logged.length).toBeGreaterThan(0);
    // Every row of the ledger, the counters and the windows, as the database writes it out.
    const written = async (table: string) =>
      (
        await pglite.query<{ row: string }>(
          `SELECT t::text AS row FROM ${table} t`
        )
      ).rows.map(({ row }) => row);
    const everything = [
      ...logged,
      ...(await written("audit_events")),
      ...(await written("telemetry_points")),
      ...(await written("request_windows")),
    ].join("\n");
    expect(everything).not.toContain("example.com");
    expect(everything).not.toContain("Avery");
    expect(everything).not.toContain(
      waitlistWelcomeEmail({
        copy: controlPlane.copy,
        name: controlPlane.product.name,
        leaveUrl: appOrigin,
      }).subject
    );
  });

  it.each([
    ["no mail sender serves the deployment", { serving: false }],
    ["the note is switched off", { onJoin: false }],
    ["the deployment has no public address of its own", { origin: undefined }],
  ])("sends nothing and changes nothing where %s", async (_what, change) => {
    const now = Date.now();
    await joined(1, now);
    Object.assign(state, change);
    expect(await sendWaitlistWelcomes(now)).toEqual({
      sent: 0,
      failed: 0,
      late: 0,
      held: 0,
      repeat: 0,
      blocked: 0,
    });
    expect(state.sent).toEqual([]);
    expect(state.opened).toEqual([]);
    const [row] = await rows();
    expect(row?.welcomeDueAt?.getTime()).toBe(now);
    expect(await counted()).toEqual([]);
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  // F1 (WLA29): the note promises a letter when their place is ready, which a domain's block
  // withholds, so a lead at a blocked domain is cleared unsent, using none of the day's room.
  it("clears a lead at a blocked domain unsent, counts it blocked, and sends the rest", async () => {
    const now = Date.now();
    await joined(1, now - 1000);
    await joinWaitlistLead(testDb, {
      email: "someone@mail.blocked.example",
      name,
      consentWording: agreed,
      welcome: true,
      now,
      secretEncryptionKey: secret,
      keyring: ledgerKeyring(),
    });
    await testDb
      .insert(waitlistBlockedDomains)
      .values({ domain: "blocked.example", createdAt: new Date(now) });
    expect(await sendWaitlistWelcomes(now)).toEqual({
      sent: 1,
      failed: 0,
      late: 0,
      held: 0,
      repeat: 0,
      blocked: 1,
    });
    expect(state.sent.map((mail) => mail.to)).toEqual([[addressOf(1)]]);
    expect((await rows()).filter((row) => row.welcomeDueAt !== null)).toEqual(
      []
    );
    const welcomed = (await rows()).find(
      (row) => row.leadHash === leadHashOf("someone@mail.blocked.example")
    );
    expect(welcomed?.welcomedAt).toBeNull();
    expect(await counted()).toEqual(
      expect.arrayContaining([{ result: "sent" }, { result: "blocked" }])
    );
    expect(JSON.stringify(logged)).not.toContain("blocked.example");
  });

  it("clears a row a day old unsent where the note is switched off, and sends nothing", async () => {
    const now = Date.now();
    await joined(1, now - (waitlistWelcome.withinHours * hourMs + 60_000));
    await joined(2, now);
    state.onJoin = false;
    expect(await sendWaitlistWelcomes(now)).toMatchObject({ late: 1, sent: 0 });
    expect(state.sent).toEqual([]);
    const due = (await rows()).filter((row) => row.welcomeDueAt !== null);
    expect(due.map((row) => row.leadHash)).toEqual([leadHashOf(addressOf(2))]);
  });
});

describe("one note an address, whatever happens around the send (WLM8)", () => {
  it("sends once where two sweeps run at the same moment", async () => {
    const now = Date.now();
    await joined(1, now);
    const both = await Promise.all([
      sendWaitlistWelcomes(now),
      sendWaitlistWelcomes(now),
    ]);
    expect(state.sent.map((mail) => mail.to)).toEqual([[addressOf(1)]]);
    expect(
      both.map((done) => done.sent).toSorted((one, two) => one - two)
    ).toEqual([0, 1]);
  });

  it("sends nothing again where the mark after a send fails", async () => {
    const now = Date.now();
    await joined(1, now);
    state.markFails = true;
    await expect(sendWaitlistWelcomes(now)).rejects.toThrow("db went away");
    state.markFails = false;
    expect(await sendWaitlistWelcomes(now + 60_000)).toMatchObject({ sent: 0 });
    expect(state.sent).toHaveLength(1);
    const [row] = await rows();
    expect(row?.welcomeDueAt).toBeNull();
  });

  it("sends one a day to an address taken off and joined again, and counts the rest as repeats", async () => {
    // An hour into a day, so the three rounds fall in one day's window.
    const now = Math.floor(Date.now() / (24 * hourMs)) * 24 * hourMs + hourMs;
    for (let round = 0; round < 3; round += 1) {
      const at = now + round * 60_000;
      /* oxlint-disable eslint/no-await-in-loop -- Join, sweep and leave, in order. */
      await joined(1, at);
      await sendWaitlistWelcomes(at);
      await leaveWaitlistLead(testDb, {
        leadHash: leadHashOf(addressOf(1)),
        now: at + 1000,
        keyring: ledgerKeyring(),
      });
      /* oxlint-enable eslint/no-await-in-loop */
    }
    expect(state.sent).toHaveLength(1);
    expect(await counted()).toEqual([
      { result: "sent" },
      { result: "repeat" },
      { result: "repeat" },
    ]);
  });
});
