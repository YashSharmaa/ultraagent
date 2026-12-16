/**
 * Signing in, on the real route, the real limit and real SQL. The only boundary faked is which
 * database `@db` is. `scripts/e2e-ops.ts` runs the same thing through a real web server.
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
import { auditEvents } from "@db/schema/audit";
import { requestWindows } from "@db/schema/request-windows";
import { readOperatorSession } from "@shared/identity/operator-access";

const pglite = new PGlite();
const testDb = drizzle(pglite);

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));

const { POST } = await import("@app/ops/session/route");

const token = "operator-token-for-a-test-0123456789";

function signIn(
  form: Readonly<Record<string, string>>,
  options: {
    readonly source?: string;
    readonly origin?: string;
    readonly fetchSite?: string;
    readonly contentType?: string;
  } = {}
) {
  const headers = new Headers({
    "content-type": options.contentType ?? "application/x-www-form-urlencoded",
    origin: options.origin ?? "https://example.com",
    "x-forwarded-for": options.source ?? "198.51.100.1",
  });
  if (options.fetchSite) headers.set("sec-fetch-site", options.fetchSite);
  return POST(
    new Request("https://example.com/ops/session", {
      method: "POST",
      headers,
      body: new URLSearchParams(form).toString(),
    })
  );
}

async function rowsOf(type: "operator.signin" | "operator.signin_failed") {
  const rows = await testDb
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.type, type));
  return rows;
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  // Each test counts from nothing. The triggers that stop this have tests of their own.
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  await testDb.delete(requestWindows);
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
});

afterAll(async () => {
  await pglite.close();
});

describe("signing in to the operator console", () => {
  it("does not exist with no token", async () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    const response = await signIn({ token });
    expect(response.status).toBe(404);
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it("sets a short-lived httpOnly secure cookie on the right token, and it is on the ledger", async () => {
    const response = await signIn({ token });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/ops");
    const cookie = response.headers.getSetCookie().join("; ");
    expect(cookie).toMatch(/ops_session=/u);
    expect(cookie).toMatch(/HttpOnly/iu);
    expect(cookie).toMatch(/Secure/iu);
    expect(cookie).toMatch(/SameSite=strict/iu);
    expect(cookie).toMatch(/Path=\/ops/iu);
    expect(cookie).toMatch(/Max-Age=1800/iu);
    expect(cookie).not.toContain(token);
    const value = /ops_session=([^;]+)/u.exec(cookie)?.[1];
    expect(readOperatorSession(value, Date.now())).toBeDefined();

    const [row] = await rowsOf("operator.signin");
    expect(row).toMatchObject({ actorKind: "operator" });
    // Which sitting, as a keyed hash, and never the session itself.
    expect(row?.actorRef).toMatch(/^[a-f0-9]+$/u);
    expect(JSON.stringify(row)).not.toContain(value);
  });

  it("sets nothing on the wrong token, and it is on the ledger", async () => {
    const response = await signIn({ token: "not the token" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/ops/login?error=denied");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await rowsOf("operator.signin_failed")).toHaveLength(1);
    expect(await rowsOf("operator.signin")).toEqual([]);
  });

  it("treats no token at all as the wrong one", async () => {
    const response = await signIn({});
    expect(response.headers.get("location")).toBe("/ops/login?error=denied");
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("stops a sixth try from one source, even with the right token, and writes no more rows", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
      const answer = await signIn(
        { token: "guess" },
        { source: "198.51.100.9" }
      );
      expect(answer.status).toBe(303);
    }
    const limited = await signIn({ token }, { source: "198.51.100.9" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("900");
    expect(limited.headers.getSetCookie()).toEqual([]);
    expect(await rowsOf("operator.signin_failed")).toHaveLength(5);
    expect(await rowsOf("operator.signin")).toEqual([]);
    // Someone else can still get in.
    const elsewhere = await signIn({ token }, { source: "198.51.100.10" });
    expect(elsewhere.status).toBe(303);
    expect(elsewhere.headers.get("location")).toBe("/ops");
  });

  it("stops everyone past the limit for everyone, because a source can lie about itself", async () => {
    // The limit counts in fixed 15-minute windows, so the clock holds still while it counts: a run
    // that crossed a window's edge mid-loop counted its tries in two windows (LPZ5).
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each is counted before the next.
        await signIn(
          { token: "guess" },
          { source: `203.0.113.${String(attempt)}` }
        );
      }
      const limited = await signIn({ token }, { source: "203.0.113.200" });
      expect(limited.status).toBe(429);
      expect(limited.headers.getSetCookie()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps no address, only a keyed hash of where a try came from", async () => {
    await signIn({ token: "guess" }, { source: "198.51.100.77" });
    const windows = await testDb.select().from(requestWindows);
    expect(windows.length).toBeGreaterThan(0);
    expect(JSON.stringify(windows)).not.toContain("198.51.100.77");
  });

  it("clears a window that has passed, so a hash does not outlive it", async () => {
    await testDb.insert(requestWindows).values({
      door: "ops_login",
      source: "old-hash",
      windowStart: new Date(Date.now() - 60 * 60 * 1000),
      used: 3,
    });
    await signIn({ token: "guess" });
    const windows = await testDb.select().from(requestWindows);
    expect(JSON.stringify(windows)).not.toContain("old-hash");
  });

  it("refuses a post from another site, and counts nothing for it", async () => {
    const offsite = await signIn(
      { token },
      { origin: "https://elsewhere.example" }
    );
    expect(offsite.status).toBe(403);
    const crossSite = await signIn({ token }, { fetchSite: "cross-site" });
    expect(crossSite.status).toBe(403);
    // What a sandboxed frame says, and a browser on a page with a `no-referrer` policy too.
    const noOrigin = await signIn({ token }, { origin: "null" });
    expect(noOrigin.status).toBe(403);
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it("refuses anything that is not a small form", async () => {
    expect(
      (await signIn({ token }, { contentType: "application/json" })).status
    ).toBe(400);
    const long = await signIn({ token: "x".repeat(5000) });
    expect(long.status).toBe(400);
  });

  it("signs out by clearing the cookie, with no limit to run into", async () => {
    const response = await signIn({ intent: "sign_out" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/ops/login");
    const cleared = response.headers.getSetCookie().join("; ");
    expect(cleared).toMatch(/ops_session=;/u);
    expect(cleared).toMatch(/Max-Age=0/iu);
    // A cookie is only cleared on the path it was set on.
    expect(cleared).toMatch(/Path=\/ops/iu);
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it("ends a founder's say on the sitting with it (PRG117)", async () => {
    const response = await signIn({ intent: "sign_out" });
    const cookies = response.headers.getSetCookie();
    const founder = cookies.find((cookie) => cookie.startsWith("ops_founder="));
    expect(founder).toMatch(/^ops_founder=;/u);
    expect(founder).toMatch(/Max-Age=0/iu);
    expect(founder).toMatch(/Path=\/ops/iu);
  });

  it("gives no session when the row could not be written", async () => {
    await testDb.execute(sql`ALTER TABLE audit_chain_heads RENAME TO away`);
    try {
      const response = await signIn({ token });
      expect(response.status).toBe(503);
      expect(response.headers.getSetCookie()).toEqual([]);
    } finally {
      await testDb.execute(sql`ALTER TABLE away RENAME TO audit_chain_heads`);
    }
  });
});
