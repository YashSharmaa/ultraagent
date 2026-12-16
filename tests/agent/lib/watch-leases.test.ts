/**
 * OR-WATCH-LEASES on real SQL (PGlite with the tree's schema), a fake browser and a fake clock
 * (decisions RW8 to RW10; orchestration review area 5, F5 and F6). Made-up watches and routes only.
 *
 * - Seven four-date fare watches due at once, each date read at its 40 s bound: 1,120 s of reads
 *   under a 240 s lease. The next sweep comes at 300 s. With each item renewing the sweep's lease,
 *   nothing is read after its lease, nothing is fenced and nothing is read twice. Run the way the
 *   sweep was before RW8 (no renewal), the next sweep takes the tail, reads it again, and the slow
 *   sweep's readings of it are thrown away by the fence.
 * - Two fare watches on one route and date take one slot of the site's budget and one read.
 * - A browser pool that is full is no failure, on the fare, slot and price-by-browser reads: put off
 *   one sweep, never counted toward the six that stop a watch.
 * - Two looks of one chain released together at the leg's check start one leg, not two.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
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
import { jobWords } from "@tests/helpers/job-words";
import controlPlane from "@config/control-plane";
import { ownEntry } from "@core/control-plane/decide";
import { BrowserBusyError } from "@core/ports/browser";
import { monitorStateSchema, monitorTargetSchema } from "@core/monitors/model";
import type { MonitorTarget } from "@core/monitors/model";
import { user } from "@db/schema/auth";
import { monitors } from "@db/schema/monitors";
import { requestWindows } from "@db/schema/request-windows";
import { backgroundTasks } from "@db/schema/tasks";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import type * as MonitorServices from "@db/services/monitors";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface World {
  database?: ReturnType<typeof drizzle>;
  /** The fake clock every lease is read against. */
  now: number;
  /** Renew the sweep's lease per item, as shipped. Off, the sweep behaves as before RW8. */
  renew: boolean;
  /** Each date read: which watch, at what time, and whether its lease still held then. */
  readonly reads: { id: string; at: number; leased: boolean }[];
  /** How long one date takes in the browser. */
  readMs: number;
  /** Whether the browser pool is full. */
  busy: boolean;
  /** Run once, at the first read at or after this time: the next scheduled sweep. */
  nextSweepAt?: number | undefined;
  nextSweep?: (() => Promise<void>) | undefined;
  readonly metrics: {
    name: string;
    labels: Readonly<Record<string, string>>;
  }[];
}

const world = vi.hoisted((): World => ({
  now: 0,
  renew: true,
  reads: [],
  readMs: 40_000,
  busy: false,
  metrics: [],
}));

// The pause gate every background claim reads first (SAF42), at its own boundary: never paused
// here. It is read on real SQL, paused and unreadable, in tests/rights/pause.test.ts.
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: () => Promise.resolve({ runs: true }),
  mayRunIn: () => Promise.resolve({ runs: true }),
}));
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => Promise.resolve({ plane: controlPlane }),
    },
    stackFor: () => ({}),
  },
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  reachPerson: () => Promise.resolve({ outcome: "sent" }),
}));
vi.mock("@agent/lib/messaging/subject", () => ({
  subjectHash: () => "c".repeat(32),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: (
    name: string,
    _value: number,
    labels: Readonly<Record<string, string>> = {}
  ) => {
    world.metrics.push({ name, labels });
  },
}));
vi.mock("@db/services/proactive", async (original) => ({
  ...(await original<object>()),
  readConversationForProactive: () =>
    Promise.resolve({
      channel: "telegram",
      externalId: "8100",
      timezone: "America/New_York",
      timezoneSource: "stated",
      timezoneUntil: null,
      country: "US",
      phoneE164: null,
    }),
}));
vi.mock("@db/services/monitors", async (original) => {
  const actual = await original<typeof MonitorServices>();
  return {
    ...actual,
    renewMonitorLeases: async (
      database: Parameters<typeof actual.renewMonitorLeases>[0],
      input: Parameters<typeof actual.renewMonitorLeases>[1]
    ) => {
      if (world.renew) return actual.renewMonitorLeases(database, input);
      // Before RW8 nothing was renewed and nothing checked: every item of the batch was read.
      const rows = await database.select({ id: monitors.id }).from(monitors);
      return new Set(rows.map(({ id }) => id));
    },
  };
});

/** Our browser on the fake clock: each read takes `readMs`, and a full pool refuses at once. */
async function browserRead(watchId: string) {
  if (world.busy) throw new BrowserBusyError();
  const startedAt = world.now;
  const [row] = (await world.database
    ?.select({ leaseUntil: monitors.leaseUntil })
    .from(monitors)
    .where(eq(monitors.id, watchId))) ?? [undefined];
  world.reads.push({
    id: watchId,
    at: startedAt,
    leased: (row?.leaseUntil?.getTime() ?? 0) > startedAt,
  });
  world.now += world.readMs;
  if (
    world.nextSweepAt !== undefined &&
    world.now >= world.nextSweepAt &&
    world.nextSweep
  ) {
    const next = world.nextSweep;
    world.nextSweep = undefined;
    await next();
  }
}

vi.mock("@agent/lib/monitors/read", async (original) => ({
  ...(await original<object>()),
  readFareDate: async (input: { readonly workspaceId: string }) => {
    await browserRead(input.workspaceId);
    return {
      read: { outcome: "read", cheapestMinor: 41_000, rows: [] },
      link: "https://www.google.com/travel/flights/search?tfs=fake",
    };
  },
  readSlotPage: async (input: { readonly workspaceId: string }) => {
    await browserRead(input.workspaceId);
    throw new Error("a slot page is not read in these scenarios");
  },
  priceSeenInBrowser: async (input: { readonly workspaceId: string }) => {
    await browserRead(input.workspaceId);
    throw new Error("a price page is not read in these scenarios");
  },
}));

const { checkMonitors } = await import("@agent/lib/monitors/sweep");
const { createMonitor, claimDueMonitors } =
  await import("@db/services/monitors");
const { renewMonitorLeases } = await vi.importActual<typeof MonitorServices>(
  "@db/services/monitors"
);
const { ensureConversation, provisionChannelIdentity } =
  await import("@db/services/messaging");
const { createTask } = await import("@db/services/tasks");

// Real SQL and real sockets with the clock compressed: room for a loaded machine.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const t0 = Date.parse("2026-11-20T09:00:00Z");
const leaseMs = 4 * 60_000;
const scope = { userId: "someone", workspaceId: "w-shared" };

/** A workspace of its own for each watch, so the fake browser can tell whose read it is. */
async function withWorkspace(id: string) {
  await database.insert(workspaces).values({ id }).onConflictDoNothing();
  await database
    .insert(workspaceMemberships)
    .values({ workspaceId: id, userId: scope.userId, role: "owner" })
    .onConflictDoNothing();
}

/** A fare watch due at t0, whose id is also its workspace's. */
async function fareWatch(input: {
  readonly from: string;
  readonly to: string;
  readonly dates: readonly string[];
}) {
  const id = randomUUID();
  await withWorkspace(id);
  const target: MonitorTarget = {
    kind: "fare",
    from: input.from,
    to: input.to,
    dates: [...input.dates],
    adults: 1,
    cabin: "economy",
    currency: "USD",
  };
  const made = await createMonitor(database, {
    scope: { userId: scope.userId, workspaceId: id },
    market: "us",
    conversationChannel: "telegram",
    conversationId: "c1",
    label: `${input.from} to ${input.to}`,
    target,
    state: {},
    host: "google.com",
    everyMinutes: 120,
    fasterAgreed: false,
    afterHit: "keep",
    offer: "none",
    id,
    nextCheckAt: t0,
    expiresAt: t0 + 30 * 24 * 60 * 60_000,
    now: t0 - 60_000,
  });
  if (made.outcome !== "created") throw new Error("no watch");
  return id;
}

async function watchRow(id: string) {
  const [row] = await database
    .select()
    .from(monitors)
    .where(eq(monitors.id, id));
  if (!row) throw new Error("no watch");
  return { ...row, state: monitorStateSchema.parse(row.state) };
}

async function slotsTaken() {
  const rows = await database
    .select({ used: requestWindows.used })
    .from(requestWindows)
    .where(
      and(
        eq(requestWindows.door, "monitor-site"),
        eq(requestWindows.source, "google.com")
      )
    );
  return rows.reduce((total, { used }) => total + used, 0);
}

const dates = ["2026-12-04", "2026-12-11", "2026-12-18", "2026-12-25"];

function fail(): never {
  throw new Error("the plane has no us market");
}
const airports = ["DEL", "BOM", "BLR", "MAA", "HYD", "CCU", "GOI"];

beforeAll(async () => {
  await applyTreeSchema(client, database);
  world.database = database;
  vi.spyOn(Date, "now").mockImplementation(() => world.now);
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await client.close();
});

beforeEach(async () => {
  await database.delete(monitors);
  await database.delete(requestWindows);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database.insert(user).values({
    id: scope.userId,
    name: "n",
    email: "someone@channel.invalid",
  });
  world.now = t0;
  world.renew = true;
  world.reads.length = 0;
  world.readMs = 40_000;
  world.busy = false;
  world.nextSweepAt = undefined;
  world.nextSweep = undefined;
  world.metrics.length = 0;
});

async function sevenFares() {
  const made: string[] = [];
  for (const from of airports) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Seven rows, one after another.
    made.push(await fareWatch({ from, to: "SYD", dates }));
  }
  return made;
}

describe("a sweep inside its lease (OR-WATCH-LEASES)", () => {
  it("reads 7 four-date fares at 40 s a date with nothing after the lease, nothing fenced and nothing read twice", async () => {
    const ids = await sevenFares();
    const second: { claimed: number }[] = [];
    world.nextSweepAt = t0 + 5 * 60_000;
    world.nextSweep = async () => {
      // The schedule's next run, five minutes on, while this one is still reading.
      const tally = await checkMonitors(t0 + 5 * 60_000);
      second.push({
        claimed: Object.values(tally).reduce((sum, n) => sum + n, 0),
      });
    };
    const tally = await checkMonitors(t0);
    expect(world.now - t0).toBe(7 * 4 * 40_000);
    expect(tally.quiet).toBe(7);
    expect(second).toEqual([{ claimed: 0 }]);
    expect(world.reads).toHaveLength(28);
    expect(world.reads.filter(({ leased }) => !leased)).toEqual([]);
    expect(
      world.metrics.filter(({ name }) => name === "monitor.fenced")
    ).toEqual([]);
    for (const id of ids) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Seven reads of the row.
      const row = await watchRow(id);
      expect(row.leaseToken).toBeNull();
      expect(row.lastCheckedAt?.getTime()).toBe(t0);
      expect(row.state.fare?.dates).toHaveLength(4);
    }
  });

  it("before RW8, the next sweep took the tail, read it again, and the slow sweep's readings were fenced", async () => {
    await sevenFares();
    world.renew = false;
    world.nextSweepAt = t0 + 5 * 60_000;
    world.nextSweep = async () => {
      await checkMonitors(t0 + 5 * 60_000);
    };
    await checkMonitors(t0);
    const fenced = world.metrics.filter(
      ({ name }) => name === "monitor.fenced"
    );
    // Claimed at t0 under 240 s, every watch past the first two had lost its lease by its turn.
    expect(world.reads.filter(({ leased }) => !leased).length).toBeGreaterThan(
      0
    );
    expect(world.reads.length).toBeGreaterThan(28);
    expect(fenced.length).toBeGreaterThan(0);
    expect(fenced[0]?.labels).toMatchObject({ market: "us", kind: "fare" });
  });

  it("gives two fare watches on one route and date one slot and one read each date", async () => {
    await fareWatch({ from: "DEL", to: "SYD", dates });
    const twin = await fareWatch({ from: "DEL", to: "SYD", dates });
    const tally = await checkMonitors(t0);
    expect(tally.quiet).toBe(2);
    expect(world.reads).toHaveLength(4);
    expect(await slotsTaken()).toBe(4);
    expect((await watchRow(twin)).state.fare?.dates).toHaveLength(4);
    // A different route is its own read.
    world.reads.length = 0;
    await fareWatch({ from: "BOM", to: "SYD", dates });
    await checkMonitors(t0 + 1000);
    expect(world.reads).toHaveLength(4);
    expect(await slotsTaken()).toBe(8);
  });

  it("puts off a fare, a slot and a browser price read one sweep when every browser is busy, counting no failure", async () => {
    const fare = await fareWatch({ from: "DEL", to: "SYD", dates });
    const slot = randomUUID();
    const price = randomUUID();
    await withWorkspace(slot);
    await withWorkspace(price);
    for (const [id, target, state] of [
      [
        slot,
        {
          kind: "slot",
          url: "https://tables.example/book",
          times: [],
        },
        {},
      ],
      [
        price,
        {
          kind: "price",
          url: "https://shop.example/headphones",
          belowMinor: 30_000,
          restock: false,
          currency: "USD",
        },
        {
          via: "browser",
          price: { firstMinor: 34_900, lastMinor: 34_900, currency: "USD" },
        },
      ],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two rows, in order.
      const made = await createMonitor(database, {
        scope: { userId: scope.userId, workspaceId: id },
        market: "us",
        conversationChannel: "telegram",
        conversationId: "c1",
        label: "a watch",
        target: monitorTargetSchema.parse(target),
        state,
        host: new URL(target.url).hostname,
        everyMinutes: 60,
        fasterAgreed: false,
        afterHit: "stop",
        offer: "none",
        id,
        nextCheckAt: t0,
        expiresAt: t0 + 30 * 24 * 60 * 60_000,
        now: t0 - 60_000,
      });
      expect(made.outcome).toBe("created");
    }
    world.busy = true;
    const tally = await checkMonitors(t0);
    expect(tally.deferred).toBe(3);
    expect(tally.unreadable).toBe(0);
    for (const id of [fare, slot, price]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Three reads of the rows.
      const row = await watchRow(id);
      expect(row.failures).toBe(0);
      expect(row.lastCheckedAt).toBeNull();
      expect(row.nextCheckAt.getTime()).toBe(t0 + 5 * 60_000);
    }
    // A fare whose browser was refused spent its slot, and that is all: no read, nothing failed.
    expect(world.reads).toHaveLength(0);
  });
});

describe("one leg of a chain (OR-WATCH-LEASES, RW10)", () => {
  it("starts one task when two looks of a chain both found no leg and both started it", async () => {
    const { identity } = await provisionChannelIdentity(database, {
      channel: "telegram",
      externalId: "8101",
      market: "us",
      method: "channel_sender",
      syntheticEmail: "person-8101@channel.invalid",
    });
    const conversationId = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: "8101",
      userId: identity.userId,
      market: "us",
    });
    const origin = `chain:${randomUUID()}:1:0:1`;
    const start = (traceId: string) =>
      createTask(database, {
        conversationId,
        userId: identity.userId,
        market: "us",
        channel: "telegram",
        subjectHash: "subject-of-the-chain",
        originTurnKey: origin,
        kind: "research",
        label: "a leg",
        ...jobWords({
          request: "made-up request",
          assignment: "made-up assignment",
        }),
        vouchedHosts: [],
        grantedTools: ["web_search"],
        readOnly: true,
        tainted: false,
        stepLimit: 8,
        deadlineAt: new Date(t0 + 15 * 60_000),
        askedMicros: 50_000,
        ceiling: undefined,
        limits: {
          ...(ownEntry(controlPlane.markets, "us")?.tasks ?? fail()),
          openPerPerson: 10,
        },
        traceIdFor: () => traceId.padEnd(32, "0"),
        now: t0,
      });
    // The barrier: both looks are past their check before either writes.
    const [one, two] = await Promise.allSettled([start("a"), start("b")]);
    const outcomes = [one, two].map((each) =>
      each.status === "fulfilled" ? each.value.outcome : "threw"
    );
    expect(outcomes).toEqual(["created", "created"]);
    const existing = [one, two].filter(
      (each) =>
        each.status === "fulfilled" &&
        each.value.outcome === "created" &&
        each.value.existing === true
    );
    expect(existing).toHaveLength(1);
    const legs = await database
      .select({ id: backgroundTasks.id })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.originTurnKey, origin));
    expect(legs).toHaveLength(1);
    const taken = [one, two].flatMap((each) =>
      each.status === "fulfilled" && each.value.outcome !== "refused"
        ? [each.value.root.id]
        : []
    );
    expect(new Set(taken)).toEqual(new Set([legs[0]?.id]));
  });

  it("without the leg's unique index, the schema before RW10, nothing stopped the second leg", async () => {
    const before = new PGlite();
    const old = drizzle(before);
    await migrate(old, { migrationsFolder: "db/migrations" });
    // The round's migration adds the index once it is generated; before RW10 there was none.
    await before.exec("DROP INDEX IF EXISTS background_tasks_chain_leg_uidx");
    const origin = `chain:${randomUUID()}:1:0:1`;
    const leg = () => {
      const id = randomUUID();
      return old.insert(backgroundTasks).values({
        id,
        rootId: id,
        conversationId: randomUUID(),
        userId: "someone",
        market: "us",
        channel: "telegram",
        subjectHash: "s",
        originTurnKey: origin,
        kind: "research",
        label: "a leg",
        request: "",
        assignment: "",
        grantedTools: [],
        readOnly: true,
        tainted: false,
        stepLimit: 8,
        deadlineAt: new Date(t0),
        budgetMicros: 0,
        traceId: "0".repeat(32),
      });
    };
    await old.execute("SET session_replication_role = replica");
    await leg();
    await leg();
    const legs = await old
      .select({ id: backgroundTasks.id })
      .from(backgroundTasks)
      .where(eq(backgroundTasks.originTurnKey, origin));
    expect(legs).toHaveLength(2);
    await before.close();
  }, 120_000);

  it("renews only what its own token still holds inside the lease, and never another sweep's claim", async () => {
    const mine = await fareWatch({ from: "DEL", to: "SYD", dates });
    const theirs = await fareWatch({ from: "BOM", to: "SYD", dates });
    const claimed = await claimDueMonitors(database, {
      now: t0,
      limit: 2,
      leaseMs,
    });
    const token = claimed[0]?.token ?? "";
    expect(claimed.map(({ row }) => row.id).toSorted()).toEqual(
      [mine, theirs].toSorted()
    );
    // Another sweep took one over: its token is not this one's.
    await database
      .update(monitors)
      .set({ leaseToken: randomUUID() })
      .where(eq(monitors.id, theirs));
    expect(
      await renewMonitorLeases(database, { token, now: t0 + 60_000, leaseMs })
    ).toEqual(new Set([mine]));
    expect((await watchRow(mine)).leaseUntil?.getTime()).toBe(
      t0 + 60_000 + leaseMs
    );
    // Past its lease it is lost, and renewing does not bring it back.
    expect(
      await renewMonitorLeases(database, {
        token,
        now: t0 + 60_000 + leaseMs + 1,
        leaseMs,
      })
    ).toEqual(new Set());
  });
});
