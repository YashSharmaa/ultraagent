/**
 * Take over asks the market again at the tap (decisions SW3 and N7): a watch opened at `internal`
 * and left open while the market moves to `beta` takes nothing over, and the browser is not
 * touched; at `internal` the same tap hands the browser to the person. Real SQL, made-up people,
 * and a browser port that only records what it is asked.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { browserSessions } from "@db/schema";
import {
  claimLiveHandoff,
  liveHandoffForToken,
  mintLiveWatch,
} from "@db/services/live-handoffs";
import {
  applyTreeSchema,
  seedJob,
  seedPerson,
} from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  calls: string[];
}

const state = vi.hoisted((): Hoisted => ({ calls: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { takeOverWatch } = await import("@agent/lib/live/watch");
const { createBrowserSession } = await import("@db/services/browsers");
const { accessScopeForUser } = await import("@shared/identity/access-scope");

const declarations = adapterRegistry.map((each) => each.handling);

function compositionAt(status: "internal" | "beta") {
  const markets = Object.fromEntries(
    Object.entries(controlPlane.markets).map(([id, market]) => [
      id,
      { ...market, status },
    ])
  );
  const { plane } = buildEffectiveControlPlane({
    file: { ...controlPlane, markets },
    declarations,
    layers: [],
  });
  return {
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({
      browser: {
        hold: (id: string) => {
          state.calls.push(`hold:${id}`);
          return Promise.resolve();
        },
        control: (id: string, who: string) => {
          state.calls.push(`control:${id}:${who}`);
          return Promise.resolve();
        },
      },
    }),
    ledger: {
      require: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    telemetry: {
      metric: () => undefined,
      span: () => undefined,
      newTraceId: () => "0".repeat(32),
    },
  };
}

const client = new PGlite();
const database = drizzle(client);
const site = "https://www.example-store.test/search?q=cabin";
const taskId = "55555555-5555-4555-8555-555555555555";
const sessionId = "local-chromium~gate";
let row: Awaited<ReturnType<typeof liveHandoffForToken>>;

async function holderOf() {
  const [session] = await database
    .select()
    .from(browserSessions)
    .where(eq(browserSessions.sessionId, sessionId));
  return session?.heldBy ?? null;
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  state.composition = compositionAt("internal");
  const { userId, conversationId } = await seedPerson(database, {
    chat: 6464,
    disclosedAt: new Date(),
  });
  await seedJob(database, {
    id: taskId,
    conversationId,
    userId,
    label: "A cabin bag",
    createdAt: new Date(),
  });
  const scope = accessScopeForUser(`better-auth:${userId}`);
  await createBrowserSession(scope, {
    createdAt: new Date().toISOString(),
    sessionId,
    workerSessionId: null,
    taskId,
  });
  const minted = await mintLiveWatch(database, {
    userId,
    workspaceId: scope.workspaceId,
    browserSessionId: sessionId,
    taskId,
    conversationId,
    channel: "telegram",
    market: "us",
    now: Date.now(),
    linkMs: 60 * 60_000,
  });
  if (!minted) throw new Error("no watch was minted at internal");
  await claimLiveHandoff(database, {
    token: minted.token,
    surface: "mini_app",
    mayMove: true,
    now: Date.now(),
    sessionMs: 60 * 60_000,
  });
  row = await liveHandoffForToken(database, minted.token);
});

afterAll(async () => {
  await client.close();
});

describe("taking over a watch asks the market again at the tap", () => {
  it("takes nothing over, and touches no browser, once the market has moved to beta", async () => {
    if (!row) throw new Error("no watch row");
    state.composition = compositionAt("beta");
    state.calls.length = 0;
    const refused = await takeOverWatch(row, site);
    expect(refused).toEqual(expect.any(String));
    expect(state.calls).toEqual([]);
    await expect(holderOf()).resolves.toBeNull();
  });

  it("hands the browser to the person at internal", async () => {
    if (!row) throw new Error("no watch row");
    state.composition = compositionAt("internal");
    state.calls.length = 0;
    await expect(takeOverWatch(row, site)).resolves.toBeUndefined();
    expect(state.calls).toEqual([
      `hold:${sessionId}`,
      `control:${sessionId}:person`,
    ]);
    await expect(holderOf()).resolves.toBe("person");
  });
});
