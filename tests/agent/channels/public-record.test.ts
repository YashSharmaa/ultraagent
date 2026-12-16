/**
 * The two routes the web app asks the agent's server, on the real channel and a real
 * composition on the real config. The route is the only way the web app can reach declarations,
 * because the layer law keeps it from importing them.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveChannels from "eve/channels";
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
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import type { Composition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type { AuditEventInput } from "@core/audit/events";
import { recordCrisisCountReview } from "@db/services/telemetry";
import {
  adapterRecordsSchema,
  crisisCountsSchema,
  publicStatementSchema,
} from "@core/compliance/public-record";
import { crisisReferralCounts } from "@db/schema/audit";
import { requestWindows } from "@db/schema/request-windows";

const token = "operator-token-for-a-test-0123456789";
const pglite = new PGlite();
const testDb = drizzle(pglite);

interface HoistedWiring {
  composition?: Composition;
  unreadable?: boolean;
  ledgerDown?: boolean;
  rows?: AuditEventInput[];
}
const state = vi.hoisted((): HoistedWiring => ({}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return {
      world: () =>
        state.unreadable
          ? Promise.reject(new Error("The plane cannot be read."))
          : state.composition?.world(),
      ledger: {
        require: (event: AuditEventInput) => {
          if (state.ledgerDown) {
            return Promise.reject(new Error("The ledger is down."));
          }
          state.rows?.push(event);
          return Promise.resolve();
        },
      },
    };
  },
}));

const { default: channel } = await import("@agent/channels/public-record");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    handler(request: Request): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these
// are the parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

function ask(path: string, authorization?: string, source?: string) {
  const route = routes.find((candidate) => candidate.path === path);
  if (!route) throw new Error(`No route at ${path}.`);
  const headers = new Headers();
  if (authorization) headers.set("authorization", authorization);
  if (source) headers.set("x-forwarded-for", source);
  return route.handler(new Request(`https://example.com${path}`, { headers }));
}

beforeAll(async () => {
  await migrate(testDb, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  await testDb.delete(requestWindows);
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  state.unreadable = false;
  state.ledgerDown = false;
  state.rows = [];
  state.composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: true,
    readEnv: (name) =>
      name === "OPENAI_API_KEY" ? "a-secret-value" : undefined,
  });
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
});

describe("the statement", () => {
  it("is public, and is what the page reads", async () => {
    const response = await ask("/record/statement");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const statement = publicStatementSchema.parse(await response.json());
    expect(statement.productName).toBe(controlPlane.product.name);
  });

  it("names the vendors whose keys this server holds, and no key", async () => {
    const response = await ask("/record/statement");
    const body = await response.text();
    expect(body).not.toContain("a-secret-value");
    const statement = publicStatementSchema.parse(JSON.parse(body));
    expect(statement.vendors.map((line) => line.adapter)).toContain("openai");
    expect(statement.vendors.map((line) => line.adapter)).not.toContain(
      "telegram"
    );
  });

  it("holds nothing that is only an operator's business", async () => {
    const body = await (await ask("/record/statement")).text();
    expect(body).not.toContain("Founder");
    expect(body).not.toContain("requiredEnv");
    expect(body).not.toContain("OPENAI_API_KEY");
  });

  it("says it cannot answer, rather than guess", async () => {
    state.unreadable = true;
    const response = await ask("/record/statement");
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  });
});

describe("the count of crisis referrals", () => {
  const lastYear = new Date().getUTCFullYear() - 1;
  const count = (day: string, where: string, referrals: number) =>
    testDb.insert(crisisReferralCounts).values({
      day,
      state: where,
      market: "us",
      referrals,
    });

  beforeEach(async () => {
    await testDb.delete(crisisReferralCounts);
  });

  const reviewed = (
    states: readonly { readonly state: string; readonly referrals: number }[]
  ) =>
    recordCrisisCountReview(testDb, {
      year: lastYear,
      states,
      reviewedBy: "An operator",
      at: new Date(),
    });

  it("publishes no number until a person has looked at it, whatever has been counted", async () => {
    await count(`${String(lastYear)}-03-01`, "WA", 2);
    const response = await ask("/record/crisis-counts");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(crisisCountsSchema.parse(await response.json())).toEqual({
      reviewed: false,
      year: lastYear,
    });
  });

  it("publishes what the person looked at, each a state and a number", async () => {
    await reviewed([
      { state: "WA", referrals: 3 },
      { state: "unknown", referrals: 4 },
    ]);
    // A referral counted after they looked is in no figure until someone looks again.
    await count(`${String(lastYear)}-12-31`, "WA", 100);
    const response = await ask("/record/crisis-counts");
    expect(crisisCountsSchema.parse(await response.json())).toEqual({
      reviewed: true,
      year: lastYear,
      total: 7,
      states: [
        { state: "unknown", referrals: 4 },
        { state: "WA", referrals: 3 },
      ],
    });
  });

  it("says nobody was referred, rather than nothing, when a person has said that is the record", async () => {
    await reviewed([]);
    const response = await ask("/record/crisis-counts");
    expect(crisisCountsSchema.parse(await response.json())).toMatchObject({
      reviewed: true,
      total: 0,
      states: [],
    });
  });

  it("leaves out names of who looked, since that is not what is being published", async () => {
    await reviewed([{ state: "WA", referrals: 1 }]);
    expect(await (await ask("/record/crisis-counts")).text()).not.toContain(
      "An operator"
    );
  });
});

describe("the adapters", () => {
  it("do not exist with no token", async () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect((await ask("/record/adapters")).status).toBe(404);
    expect((await ask("/record/adapters", `Bearer ${token}`)).status).toBe(404);
  });

  it("do not exist with a token too short to count", async () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", "too-short");
    expect((await ask("/record/adapters", "Bearer too-short")).status).toBe(
      404
    );
  });

  it("need the token, and nothing near it", async () => {
    expect((await ask("/record/adapters")).status).toBe(401);
    expect((await ask("/record/adapters", token)).status).toBe(401);
    expect((await ask("/record/adapters", "Bearer guess")).status).toBe(401);
    expect((await ask("/record/adapters", `Bearer ${token}x`)).status).toBe(
      401
    );
  });

  it("say what each adapter needs by name, and never its value", async () => {
    const response = await ask("/record/adapters", `Bearer ${token}`);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("a-secret-value");
    const { adapters } = adapterRecordsSchema.parse(JSON.parse(body));
    expect(adapters.find(({ id }) => id === "openai")?.available).toBe(true);
    expect(adapters.find(({ id }) => id === "telegram")).toMatchObject({
      available: false,
      missingEnv: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET_TOKEN"],
    });
  });
});

describe("reading the adapters with the token", () => {
  it("goes on the ledger, whether or not a page asked", async () => {
    await ask("/record/adapters", `Bearer ${token}`);
    expect(state.rows).toEqual([
      expect.objectContaining({
        type: "operator.audit_read",
        reasonCode: "ops.record_adapters",
      }),
    ]);
  });

  it("does not happen if that row cannot be written", async () => {
    state.ledgerDown = true;
    const response = await ask("/record/adapters", `Bearer ${token}`);
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  });

  it("writes nothing for a request with no token, and counts nothing", async () => {
    await ask("/record/adapters");
    expect(state.rows).toEqual([]);
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it("puts a wrong token on the ledger, as signing in does", async () => {
    await ask("/record/adapters", "Bearer guess");
    expect(state.rows).toEqual([
      expect.objectContaining({
        type: "operator.signin_failed",
        reasonCode: "ops.record_adapters",
      }),
    ]);
  });

  it("gives nothing away if a wrong token cannot be written down", async () => {
    state.ledgerDown = true;
    const response = await ask("/record/adapters", "Bearer guess");
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  });

  it("is not needed for the public statement", async () => {
    await ask("/record/statement");
    expect(state.rows).toEqual([]);
  });
});

/** One after another, as each has to be counted before the next. */
async function tryMany(tries: number, sourceOfTry: (index: number) => string) {
  /* oxlint-disable eslint/no-await-in-loop -- Each try has to be counted before the next. */
  for (let index = 0; index < tries; index += 1) {
    await ask("/record/adapters", "Bearer guess", sourceOfTry(index));
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

describe("guessing at the token here", () => {
  it("stops a source at the limit, even with the right token", async () => {
    await tryMany(60, () => "203.0.113.1");
    const limited = await ask(
      "/record/adapters",
      `Bearer ${token}`,
      "203.0.113.1"
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("900");
    expect(await limited.text()).toBe("");
  });

  it("does not stop another source, until everyone together reaches theirs", async () => {
    await tryMany(60, () => "203.0.113.1");
    expect(
      (await ask("/record/adapters", `Bearer ${token}`, "203.0.113.2")).status
    ).toBe(200);
    await tryMany(59, (index) => `198.51.100.${String(index)}`);
    const past = await ask(
      "/record/adapters",
      `Bearer ${token}`,
      "203.0.113.3"
    );
    expect(past.status).toBe(429);
  });

  it("writes no row past the limit, so a flood cannot fill the ledger", async () => {
    await tryMany(60, () => "203.0.113.1");
    expect(state.rows).toHaveLength(60);
    await tryMany(5, () => "203.0.113.1");
    expect(state.rows).toHaveLength(60);
  });

  it("holds an address only as a keyed hash", async () => {
    await ask("/record/adapters", "Bearer guess", "203.0.113.77");
    const windows = await testDb.select().from(requestWindows);
    expect(windows.length).toBeGreaterThan(0);
    expect(JSON.stringify(windows)).not.toContain("203.0.113.77");
  });

  it("does not count against the public statement", async () => {
    await ask("/record/statement");
    expect(await testDb.select().from(requestWindows)).toEqual([]);
  });

  it("refuses when the limit cannot be counted", async () => {
    await pglite.exec(
      "ALTER TABLE request_windows RENAME TO request_windows_x"
    );
    try {
      const response = await ask("/record/adapters", `Bearer ${token}`);
      expect(response.status).toBe(503);
      expect(state.rows).toEqual([]);
    } finally {
      await pglite.exec(
        "ALTER TABLE request_windows_x RENAME TO request_windows"
      );
    }
  });
});

describe("how the web app reaches these", () => {
  const paths = routes.map((route) => route.path);

  it("has only these, and each only reads", () => {
    expect(paths).toEqual([
      "/record/statement",
      "/record/crisis-counts",
      "/record/adapters",
    ]);
    const source = readFileSync("agent/channels/public-record.ts", "utf8");
    expect(source).toMatch(/\bGET\(/u);
    expect(source).not.toMatch(/\b(?:POST|PUT|PATCH|DELETE)\(/u);
  });

  it("goes through the rewrite that already serves webhooks, on any host", () => {
    const config = readFileSync("next.config.ts", "utf8");
    expect(config).toContain('source: "/record/:path*"');
    const ingress = readFileSync("deploy/Caddyfile", "utf8");
    const toAgent = /@agent path (?<paths>.+)/u.exec(ingress)?.groups?.paths;
    for (const path of paths) {
      const prefix = `/${path.split("/")[1] ?? ""}/*`;
      expect(toAgent?.split(" ")).toContain(prefix);
    }
  });
});
