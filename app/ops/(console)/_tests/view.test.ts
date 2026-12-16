/**
 * The check every page starts with, on its own, because the proxy in front of it would hide a
 * page that forgot. The session is read here and the row is written here, on real SQL, and the
 * only thing faked is what a request's cookies and `@db` are.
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
import { z } from "zod";
import { auditEvents } from "@db/schema/audit";
import {
  mintOperatorSession,
  operatorCookie,
} from "@shared/identity/operator-access";

const pglite = new PGlite();
const testDb = drizzle(pglite);
interface HoistedWiring {
  cookie?: string;
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_session" && state.cookie !== undefined
          ? { value: state.cookie }
          : undefined,
    }),
}));

const { openOperatorView } = await import("../_lib/view");

const framework = z.object({ digest: z.string() });

/** Where the framework was told to send this page, which it does by throwing. */
async function refusalOf(open: Promise<number>) {
  try {
    await open;
  } catch (error) {
    return framework.parse(error).digest;
  }
  throw new Error("It opened.");
}

const token = "operator-token-for-a-test-0123456789";

function signedIn() {
  const session = mintOperatorSession(Date.now());
  if (!session) throw new Error("The console should be on.");
  state.cookie = session.value;
  return session;
}

async function rows() {
  return testDb.select().from(auditEvents);
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  state.cookie = undefined;
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
});

afterAll(async () => {
  await pglite.close();
});

describe("opening a console page", () => {
  it("has the same name for its cookie as what signs someone in", () => {
    expect(operatorCookie.name).toBe("ops_session");
  });

  it("is not found with no token, and writes nothing", async () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect(await refusalOf(openOperatorView("markets"))).toContain("404");
    expect(await rows()).toEqual([]);
  });

  it("goes to sign in with no session, whatever the proxy did, and writes nothing", async () => {
    expect(await refusalOf(openOperatorView("markets"))).toContain(
      "/ops/login"
    );
    expect(await rows()).toEqual([]);
  });

  it("goes to sign in with a cookie that proves nothing", async () => {
    state.cookie =
      "v1.9999999999999.00000000000000000000000000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    expect(await refusalOf(openOperatorView("markets"))).toContain(
      "/ops/login"
    );
    expect(await rows()).toEqual([]);
  });

  it("writes one row before anything is read, naming the page", async () => {
    const { id } = signedIn();
    await openOperatorView("markets");
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      type: "operator.audit_read",
      actorKind: "operator",
      reasonCode: "ops.markets",
    });
    // Which sitting, as a keyed hash of it and never the thing itself.
    expect(row?.actorRef).toMatch(/^[a-f0-9]+$/u);
    expect(JSON.stringify(row)).not.toContain(id);
  });

  it("says which trace was read", async () => {
    signedIn();
    const traceId = "a".repeat(32);
    await openOperatorView("trace", traceId);
    const [row] = await testDb
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "operator.trace_read"));
    expect(row).toMatchObject({ traceId, reasonCode: "ops.trace" });
  });

  it("ties two pages of one sitting together, and tells another sitting apart", async () => {
    signedIn();
    await openOperatorView("markets");
    await openOperatorView("audit");
    signedIn();
    await openOperatorView("slo");
    const refs = (await rows()).map((row) => row.actorRef);
    expect(new Set(refs).size).toBe(2);
  });

  it("shows nothing when the row cannot be written", async () => {
    signedIn();
    await testDb.execute(sql`ALTER TABLE audit_chain_heads RENAME TO away`);
    try {
      await expect(openOperatorView("markets")).rejects.toThrow(
        /audit_chain_heads/u
      );
    } finally {
      await testDb.execute(sql`ALTER TABLE away RENAME TO audit_chain_heads`);
    }
    expect(await rows()).toEqual([]);
  });
});
