/**
 * The waitlist, on the real routes, the real config, the real ledger and real SQL. The law this
 * reads is research, not legal advice. What it holds is the code: a place held or denied leaves
 * nothing at all, and consent is recorded here and nowhere in a chat.
 */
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
import { marketsKeepingNoList, waitlistAnswer } from "@core/compliance/blocks";
import { fillName } from "@core/turn/entry";
import { auditEvents, auditSubjects } from "@db/schema/audit";
import { controlPlaneOverrides } from "@db/schema/control-plane";
import { requestWindows } from "@db/schema/request-windows";
import { waitlistEntries } from "@db/schema/waitlist";
import {
  consentWordingDigest,
  openWaitlistEmail,
  openWaitlistNumber,
  purgeWaitlist,
} from "@db/services/waitlist";
import { subjectHash } from "@shared/identity/subject-hash";

const pglite = new PGlite();
const testDb = drizzle(pglite);

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

const { POST: join } = await import("@app/waitlist/join/route");
const { POST: leave } = await import("@app/waitlist/leave/route");

const secret = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const unlisted = "+51912345678";
const held = "+447400123456";
const denied = "+79161234567";

function posted(
  route: "join" | "leave",
  form: Readonly<Record<string, string>>,
  options: { readonly source?: string; readonly origin?: string } = {}
) {
  const request = new Request(`https://example.com/waitlist/${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: options.origin ?? "https://example.com",
      "x-forwarded-for": options.source ?? "198.51.100.1",
    },
    body: new URLSearchParams(form).toString(),
  });
  return route === "join" ? join(request) : leave(request);
}

async function allRows() {
  const [entries, windows, events, subjects] = await Promise.all([
    testDb.select().from(waitlistEntries),
    testDb.select().from(requestWindows),
    testDb.select().from(auditEvents),
    testDb.select().from(auditSubjects),
  ]);
  return { entries, windows, events, subjects };
}

const nothingAtAll = { entries: [], windows: [], events: [], subjects: [] };

type LadderWorld = Parameters<typeof waitlistAnswer>[0];

/** The real plane, with one market changed in a way a stored row may not. */
function worldWhere(
  market: string,
  change: Partial<LadderWorld["plane"]["markets"][string]>
): LadderWorld {
  const original = controlPlane.markets[market];
  if (!original) throw new Error(`No market ${market}.`);
  return {
    plane: {
      regimes: controlPlane.regimes,
      markets: {
        ...controlPlane.markets,
        [market]: { ...original, ...change },
      },
    },
    now: Date.now(),
  };
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  // Each test counts from nothing. The triggers that stop this have tests of their own.
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  await testDb.delete(waitlistEntries);
  await testDb.delete(requestWindows);
  await testDb.delete(controlPlaneOverrides);
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
  await testDb.execute(
    sql`TRUNCATE audit_subjects, audit_subject_keys CASCADE`
  );
});

afterAll(async () => {
  await pglite.close();
});

describe("a place held or denied", () => {
  it.each([
    ["the UK, which is held", held, "no_capture"],
    ["Germany, in the EU, which is held", "+4915112345678", "no_capture"],
    ["Switzerland, which is held", "+41791234567", "no_capture"],
    ["Russia, which is denied", denied, "refuse"],
    ["Iran, which is denied", "+989121234567", "refuse"],
  ])("leaves nothing at all from %s", async (_place, number, answer) => {
    const response = await posted("join", { number, consent: "yes" });
    expect(response.headers.get("location")).toBe(`/waitlist?result=${answer}`);
    expect(await allRows()).toEqual(nothingAtAll);
  });

  it("leaves nothing once a market goes on hold, the moment the row is set", async () => {
    await testDb.insert(controlPlaneOverrides).values({
      path: "markets.pe.status",
      value: "hold",
      updatedBy: "a test",
      reason: "a test",
    });
    const response = await posted("join", { number: unlisted, consent: "yes" });
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=no_capture"
    );
    expect(await allRows()).toEqual(nothingAtAll);
  });

  it("reaches a sub-national key through its country", () => {
    const world = worldWhere("us", { status: "hold" });
    expect(waitlistAnswer(world, "us-ny")).toBe("no_capture");
    expect(marketsKeepingNoList(world)).toContain("us-ny");
  });
});

describe("keeping nothing for what is not a sign-up", () => {
  it("keeps nothing without the box ticked", async () => {
    const response = await posted("join", { number: unlisted });
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=needs_consent"
    );
    expect(await allRows()).toEqual(nothingAtAll);
  });

  it("does not count a value that is not the box's own", async () => {
    const response = await posted("join", { number: unlisted, consent: "on" });
    expect(response.headers.get("location")).toBe(
      "/waitlist?result=needs_consent"
    );
  });

  it.each(["12345", "not a number", "", "+0", "+1 555"])(
    "keeps nothing for %j",
    async (number) => {
      const response = await posted("join", { number, consent: "yes" });
      expect(response.headers.get("location")).toBe("/waitlist?result=invalid");
      expect(await allRows()).toEqual(nothingAtAll);
    }
  );

  it("keeps nothing while an emergency kill may be in force that nobody can read", async () => {
    vi.stubEnv("CONTROL_PLANE_OVERRIDES", "{ not json");
    try {
      const response = await posted("join", {
        number: unlisted,
        consent: "yes",
      });
      expect(response.headers.get("location")).toBe("/waitlist?result=busy");
      expect(await allRows()).toEqual(nothingAtAll);
    } finally {
      vi.stubEnv("CONTROL_PLANE_OVERRIDES", undefined);
    }
  });

  it("keeps nothing from another site's form", async () => {
    const response = await posted(
      "join",
      { number: unlisted, consent: "yes" },
      { origin: "https://elsewhere.example" }
    );
    expect(response.status).toBe(403);
    expect(await allRows()).toEqual(nothingAtAll);
  });

  it("has nothing to keep for a market open to everyone", () => {
    // Nothing stands in its way, which a real market gets to by being signed off.
    const world = worldWhere("pe", { status: "live", regimes: [], holds: [] });
    expect(waitlistAnswer(world, "pe")).toBe("open");
  });

  it("goes by where a market stands, so one set to live and held down still keeps a list", () => {
    const world = worldWhere("pe", { status: "live" });
    expect(waitlistAnswer(world, "pe")).toBe("keep");
  });
});

describe("joining from a place with a list", () => {
  const hash = () => subjectHash("waitlist", unlisted);

  it("keeps the number sealed, with a digest of the words on the page", async () => {
    const response = await posted("join", { number: unlisted, consent: "yes" });
    expect(response.headers.get("location")).toBe("/waitlist?result=joined");
    const [row] = await testDb.select().from(waitlistEntries);
    expect(row).toMatchObject({
      numberHash: hash(),
      country: "PE",
      market: "pe",
      consentWording: consentWordingDigest(
        fillName(controlPlane, controlPlane.copy.waitlistPage.consent)
      ),
    });
    expect(JSON.stringify(row)).not.toContain(unlisted);
    expect(JSON.stringify(row)).not.toContain(unlisted.slice(1));
    // It can only be read back with this deployment's key: another key's tag refuses it (Node 24
    // says it cannot authenticate the data, Node 26's OpenSSL "bad decrypt").
    expect(row && openWaitlistNumber(row, secret)).toBe(unlisted);
    expect(() =>
      row
        ? openWaitlistNumber(
            row,
            "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="
          )
        : undefined
    ).toThrow(/authenticate|bad decrypt/u);
  });

  // CBT8: one optional field, used once to say a place is ready; blank keeps nothing.
  it("keeps no email when the field is blank, adds none by a later join, and an email sealed when the entry is made with one (OBR5)", async () => {
    await posted("join", { number: unlisted, consent: "yes", email: "  " });
    const [blank] = await testDb.select().from(waitlistEntries);
    expect(blank?.sealedEmail).toBeNull();
    // The address is bound when the entry is made: a later join, by anyone who knows the number,
    // adds none (OBR5).
    await posted("join", {
      number: unlisted,
      consent: "yes",
      email: "late@example.com",
    });
    const [later] = await testDb.select().from(waitlistEntries);
    expect(later?.sealedEmail).toBeNull();
    await testDb.delete(waitlistEntries);
    await posted("join", {
      number: unlisted,
      consent: "yes",
      email: "Someone@Example.com",
    });
    const [row] = await testDb.select().from(waitlistEntries);
    expect(row?.sealedEmail).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain("someone");
    expect(row && openWaitlistEmail(row, secret)).toBe("someone@example.com");
  });

  it("keeps nothing at all for an email that is not one", async () => {
    const response = await posted("join", {
      number: unlisted,
      consent: "yes",
      email: "not an email",
    });
    expect(response.headers.get("location")).toBe("/waitlist?result=invalid");
    expect(await allRows()).toEqual(nothingAtAll);
  });

  it("keeps it for 12 months", async () => {
    const before = Date.now();
    await posted("join", { number: unlisted, consent: "yes" });
    const [row] = await testDb.select().from(waitlistEntries);
    const days =
      ((row?.expiresAt.getTime() ?? 0) - before) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(364.9);
    expect(days).toBeLessThan(365.1);
  });

  it("records the consent on the ledger, with no number on it", async () => {
    await posted("join", { number: unlisted, consent: "yes" });
    const events = await testDb.select().from(auditEvents);
    expect(events.map((event) => event.type).toSorted()).toEqual([
      "consent.recorded",
      "gate.waitlist_joined",
    ]);
    expect(JSON.stringify(events)).not.toContain(unlisted.slice(1));
    expect(events.every((event) => event.actorKind === "user")).toBe(true);
    expect(events.every((event) => event.channel === "waitlist_page")).toBe(
      true
    );
  });

  it("stands or falls with its row on the ledger", async () => {
    await testDb.execute(sql`ALTER TABLE audit_chain_heads RENAME TO away`);
    try {
      const response = await posted("join", {
        number: unlisted,
        consent: "yes",
      });
      expect(response.headers.get("location")).toBe("/waitlist?result=busy");
      expect(await testDb.select().from(waitlistEntries)).toEqual([]);
    } finally {
      await testDb.execute(sql`ALTER TABLE away RENAME TO audit_chain_heads`);
    }
  });

  it("renews rather than repeats, however the number is typed", async () => {
    await posted("join", { number: unlisted, consent: "yes" });
    await posted("join", { number: "+51 (912) 345-678", consent: "yes" });
    expect(await testDb.select().from(waitlistEntries)).toHaveLength(1);
  });

  it("stops a source past its limit, and keeps nothing for that try", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
      await posted(
        "join",
        { number: `+5198765${String(1000 + attempt)}`, consent: "yes" },
        { source: "198.51.100.9" }
      );
    }
    const before = await testDb.select().from(waitlistEntries);
    const response = await posted(
      "join",
      { number: unlisted, consent: "yes" },
      { source: "198.51.100.9" }
    );
    expect(response.headers.get("location")).toBe("/waitlist?result=busy");
    expect(await testDb.select().from(waitlistEntries)).toHaveLength(
      before.length
    );
  });
});

describe("leaving", () => {
  it("takes a number off, and the ledger keeps that the consent ended", async () => {
    await posted("join", { number: unlisted, consent: "yes" });
    const response = await posted("leave", { number: "+51 912 345 678" });
    expect(response.headers.get("location")).toBe("/waitlist?result=left");
    expect(await testDb.select().from(waitlistEntries)).toEqual([]);
    expect(
      await testDb
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.type, "consent.revoked"))
    ).toHaveLength(1);
  });

  it("takes off a number typed with its national trunk zero, as joining stored it (finding 6)", async () => {
    const typed = "+81 090 1234 5678";
    const joined = await posted("join", { number: typed, consent: "yes" });
    expect(joined.headers.get("location")).toBe("/waitlist?result=joined");
    expect(await testDb.select().from(waitlistEntries)).toHaveLength(1);
    const response = await posted("leave", { number: typed });
    expect(response.headers.get("location")).toBe("/waitlist?result=left");
    expect(
      await testDb.select().from(waitlistEntries),
      "the number is still on the list after leaving"
    ).toEqual([]);
    expect(
      await testDb
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.type, "consent.revoked"))
    ).toHaveLength(1);
  });

  it("says the same for a number that was never there, and writes no row for it", async () => {
    const response = await posted("leave", { number: "+51911111111" });
    expect(response.headers.get("location")).toBe("/waitlist?result=left");
    expect(await testDb.select().from(auditEvents)).toEqual([]);
    expect(await testDb.select().from(auditSubjects)).toEqual([]);
  });

  it("has the same limit as joining, so it cannot be used to try numbers", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
      await posted(
        "leave",
        { number: `+5198765${String(1000 + attempt)}` },
        { source: "198.51.100.8" }
      );
    }
    const response = await posted(
      "leave",
      { number: unlisted },
      { source: "198.51.100.8" }
    );
    expect(response.headers.get("location")).toBe("/waitlist?result=busy");
  });

  it("refuses what is not a number, and another site's form", async () => {
    expect(
      (await posted("leave", { number: "x" })).headers.get("location")
    ).toBe("/waitlist?result=invalid");
    expect(
      (
        await posted(
          "leave",
          { number: unlisted },
          { origin: "https://elsewhere.example" }
        )
      ).status
    ).toBe(403);
  });
});

describe("the purge the sweep runs", () => {
  async function stored(market: string, expiresAt: Date, numberHash: string) {
    await testDb.insert(waitlistEntries).values({
      numberHash,
      sealedNumber: "sealed",
      country: "PE",
      market,
      consentWording: "0123456789abcdef",
      consentedAt: new Date(),
      expiresAt,
    });
  }

  it("takes what is past its date, and what a closed market holds, and nothing else", async () => {
    const now = Date.now();
    const future = new Date(now + 60_000);
    await stored("pe", new Date(now - 1000), "expired");
    await stored("held-now", future, "closed");
    await stored("pe", future, "kept");
    const purged = await purgeWaitlist(testDb, {
      closedMarkets: ["held-now"],
      now,
    });
    expect(purged).toBe(2);
    const left = await testDb.select().from(waitlistEntries);
    expect(left.map((row) => row.numberHash)).toEqual(["kept"]);
  });

  it("is what the sweep calls, with what the running plane closes", async () => {
    const { readFileSync } = await import("node:fs");
    const sweep = readFileSync("agent/lib/messaging/sweep.ts", "utf8");
    expect(sweep).toMatch(/purgeWaitlist\(db, \{/u);
    expect(sweep).toMatch(
      /marketsKeepingNoList\(\{ plane, now, signoffs \}\)/u
    );
  });

  it("names every held and denied market as closed, on the real config", () => {
    const closed = marketsKeepingNoList({
      plane: controlPlane,
      now: Date.now(),
    });
    for (const market of [
      "uk",
      "eu",
      "ch",
      "ru",
      "ir",
      "__held__",
      "__deny__",
    ]) {
      expect(closed).toContain(market);
    }
    for (const market of ["us", "ca", "in", "pe"]) {
      expect(closed).not.toContain(market);
    }
  });
});
