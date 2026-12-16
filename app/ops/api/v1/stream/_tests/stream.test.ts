/**
 * The live feed in one process (requirement R12, as far as a test without Caddy shows it): one
 * read per tick however many watch, `minute` frames with a minute number for `Last-Event-ID`, a
 * sitting checked on every tick, a ledger row each minute, and a stream that closes when either
 * fails. `scripts/e2e-ops.ts` and live check 4 run it on a built server behind the real Caddy.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
import { auditEvents } from "@db/schema/audit";
import { mintOperatorSession } from "@shared/identity/operator-access";
import { applyTreeSchema } from "@tests/helpers/living-world";
import type * as Ledger from "@db/services/audit/ledger";
import type { StreamSubscriber } from "../_lib/poller";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const token = "operator-token-for-a-test-0123456789";

const wiring = vi.hoisted(() => ({ failLedger: false }));

vi.mock("@db", () => ({
  get db() {
    return testDb;
  },
}));
vi.mock("@app/ops/_lib/pool", () => ({
  readAs: async <T>(
    _reader: string,
    read: (database: typeof testDb) => Promise<T>
  ) => read(testDb),
}));
vi.mock("@app/_lib/running-plane", () => ({
  readRunningPlane: (now: number) =>
    Promise.resolve({
      plane: controlPlane,
      now,
      signoffs: [],
      rejected: [],
      unreadable: false,
    }),
}));
vi.mock("@db/services/audit/ledger", async (original) => {
  const real = await original<typeof Ledger>();
  return {
    ...real,
    appendAuditEvent: (...args: Parameters<typeof real.appendAuditEvent>) =>
      wiring.failLedger
        ? Promise.reject(new Error("ledger down"))
        : real.appendAuditEvent(...args),
  };
});

const { streamPoller, frameOf } = await import("../_lib/poller");
const route = await import("../route");

function watcher(cookie: string, sitting = "s".repeat(32)) {
  const frames: string[] = [];
  let closed = false;
  const subscriber: StreamSubscriber = {
    sitting: { id: sitting, expiresAt: Date.now() + 30 * 60_000 },
    cookie,
    topics: new Set(["overview", "resources", "traffic"]),
    market: undefined,
    send(frame) {
      frames.push(frame);
    },
    close() {
      closed = true;
    },
  };
  return { subscriber, frames, closed: () => closed };
}

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  await testDb.execute(sql`ALTER TABLE audit_events DISABLE TRIGGER USER`);
  await testDb.execute(sql`ALTER TABLE audit_chain_heads DISABLE TRIGGER USER`);
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  wiring.failLedger = false;
  globalThis.opsStreamPoller = undefined;
  await testDb.delete(auditEvents);
  await testDb.execute(sql`DELETE FROM audit_chain_heads`);
});

describe("the poller (R12)", () => {
  it("reads once a tick, whether one watches or ten", async () => {
    const now = Date.now();
    const poller = streamPoller();
    const viewers = Array.from({ length: 10 }, (_, index) =>
      watcher(
        mintOperatorSession(now)?.value ?? "",
        String(index).padStart(32, "a")
      )
    );
    const leave = viewers.map((viewer) => poller.add(viewer.subscriber));
    await poller.tick(now);
    expect(poller.reads).toBe(1);
    for (const viewer of viewers) {
      expect(
        viewer.frames.filter((frame) => frame.startsWith("event: tick"))
      ).toHaveLength(1);
    }
    for (const stop of leave) stop();
  });

  it("sends a minute with its number as the id, and replays it for Last-Event-ID", async () => {
    const minute = Math.floor(Date.now() / 60_000);
    const poller = streamPoller();
    const viewer = watcher(mintOperatorSession(Date.now())?.value ?? "");
    const leave = poller.add(viewer.subscriber);
    await poller.tick((minute + 1) * 60_000 + 1000);
    const closed = viewer.frames.find((frame) =>
      frame.startsWith("event: minute")
    );
    expect(closed).toContain(`id: ${String(minute)}`);
    expect(poller.replay(minute - 1, viewer.subscriber)).toHaveLength(1);
    expect(poller.replay(minute, viewer.subscriber)).toEqual([]);
    // Too far back to replay: the client is told to start again.
    expect(poller.replay(minute - 100, viewer.subscriber)).toBeUndefined();
    leave();
  });

  it("ends a stream whose sitting has run out, and one whose token changed, within one tick", async () => {
    const poller = streamPoller();
    const stale = watcher(
      mintOperatorSession(Date.now() - 31 * 60_000)?.value ?? ""
    );
    const fresh = watcher(
      mintOperatorSession(Date.now())?.value ?? "",
      "b".repeat(32)
    );
    poller.add(stale.subscriber);
    poller.add(fresh.subscriber);
    await poller.tick(Date.now());
    expect(stale.frames).toEqual([frameOf("expired", { v: 1 })]);
    expect(stale.closed()).toBe(true);
    expect(fresh.closed()).toBe(false);
    vi.stubEnv("OPS_ACCESS_TOKEN", "another-operator-token-0123456789-xyz");
    await poller.tick(Date.now());
    expect(fresh.closed()).toBe(true);
    expect(poller.count()).toBe(0);
  });

  it("writes the stream's row each minute, and ends a stream whose row cannot be written", async () => {
    const poller = streamPoller();
    const viewer = watcher(mintOperatorSession(Date.now())?.value ?? "");
    poller.add(viewer.subscriber);
    await poller.tick(Date.now());
    const rows = await testDb
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.reasonCode, "ops.api.stream"));
    expect(rows).toHaveLength(1);
    wiring.failLedger = true;
    await poller.tick(Date.now() + 61_000);
    expect(viewer.closed()).toBe(true);
  });

  it("holds a sitting to three streams", () => {
    const poller = streamPoller();
    const cookie = mintOperatorSession(Date.now())?.value ?? "";
    for (let index = 0; index < 3; index += 1)
      poller.add(watcher(cookie).subscriber);
    expect(poller.admits("s".repeat(32))).toBe(false);
    expect(poller.admits("t".repeat(32))).toBe(true);
  });
});

describe("the stream's route", () => {
  function opened(
    path: string,
    headers: Readonly<Record<string, string>> = {}
  ) {
    const cookie = mintOperatorSession(Date.now())?.value ?? "";
    return route.GET(
      new Request(`https://example.com/ops/api/v1/stream${path}`, {
        headers: { cookie: `ops_session=${cookie}`, ...headers },
      })
    );
  }

  it("opens with hello, as an event stream nothing may buffer or compress", async () => {
    const response = await opened("?topics=overview,alerts");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toBe(
      "no-cache, no-transform"
    );
    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toMatch(/^event: hello\n/u);
    await reader?.cancel();
    const rows = await testDb
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.reasonCode, "ops.api.stream"));
    expect(rows).toHaveLength(1);
  });

  it("refuses a topic not on the list, and any token in the address", async () => {
    expect((await opened("?topics=overview,conversations")).status).toBe(400);
    expect((await opened(`?topics=overview&token=${token}`)).status).toBe(401);
    expect(
      (await opened("", { authorization: `Bearer ${token}` })).status
    ).toBe(401);
  });
});
