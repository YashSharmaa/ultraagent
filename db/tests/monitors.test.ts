/**
 * Monitors on real SQL with the real migrations (decisions MN2, MN4 and MN9): ten a person and no
 * more, theirs alone to list and stop, claimed under a lease so two replicas never check one at
 * once, a stop mid-check left standing, faster than hourly refused without a yes by the table
 * itself, and gone with their workspace membership on erasure.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { monitors } from "@db/schema/monitors";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { user } from "@db/schema/auth";
import {
  claimDueMonitors,
  createMonitor,
  finishMonitorCheck,
  listMonitors,
  monitorStatusOf,
  setMonitorStatus,
  stopAllMonitors,
} from "@db/services/monitors";
import type { NewMonitor } from "@db/services/monitors";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const scope = { userId: "someone", workspaceId: "w1" };
const other = { userId: "another", workspaceId: "w2" };

const fresh = (extra: Partial<NewMonitor> = {}): NewMonitor => ({
  scope,
  market: "us",
  conversationChannel: "telegram",
  conversationId: "c1",
  label: "Headphones under $300",
  target: {
    kind: "price",
    url: "https://shop.example/headphones",
    belowMinor: 30_000,
    restock: false,
  },
  state: {},
  host: "shop.example",
  everyMinutes: 60,
  fasterAgreed: false,
  afterHit: "stop",
  offer: "none",
  id: randomUUID(),
  nextCheckAt: now,
  expiresAt: now + 30 * 24 * 60 * 60_000,
  now,
  ...extra,
});

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

beforeEach(async () => {
  await database.delete(monitors);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  for (const one of [scope, other]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two rows, in order, for the foreign keys.
    await database.insert(user).values({
      id: one.userId,
      name: "n",
      email: `${one.userId}@channel.invalid`,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await database.insert(workspaces).values({ id: one.workspaceId });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await database.insert(workspaceMemberships).values({
      workspaceId: one.workspaceId,
      userId: one.userId,
      role: "owner",
    });
  }
});

afterAll(async () => {
  await client.close();
});

describe("a monitor", () => {
  it("is capped at ten a person, and a stopped one frees its place", async () => {
    for (let index = 0; index < 10; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The cap is counted one at a time.
      const made = await createMonitor(database, fresh());
      expect(made.outcome).toBe("created");
    }
    expect((await createMonitor(database, fresh())).outcome).toBe("full");
    expect(
      (await createMonitor(database, fresh({ scope: other }))).outcome
    ).toBe("created");
    const [first] = await listMonitors(database, scope);
    if (!first) throw new Error("expected one");
    await setMonitorStatus(database, {
      scope,
      id: first.id,
      status: "stopped",
      now,
    });
    expect((await createMonitor(database, fresh())).outcome).toBe("created");
  });

  it("is theirs alone to list and stop", async () => {
    const made = await createMonitor(database, fresh());
    if (made.outcome !== "created") throw new Error("expected created");
    expect(await listMonitors(database, other)).toEqual([]);
    expect(
      await setMonitorStatus(database, {
        scope: other,
        id: made.monitor.id,
        status: "stopped",
        now,
      })
    ).toBeUndefined();
    expect(await monitorStatusOf(database, made.monitor.id)).toBe("active");
    await createMonitor(
      database,
      fresh({
        label: "Priya's reply",
        target: { kind: "reply", from: "Priya" },
        host: undefined,
      })
    );
    const stopped = await stopAllMonitors(database, { scope, now });
    expect(stopped.map(({ label }) => label).toSorted()).toEqual([
      "Headphones under $300",
      "Priya's reply",
    ]);
    expect(await listMonitors(database, scope)).toEqual([]);
  });

  it("is claimed once under a lease, and a stop mid-check stands", async () => {
    const made = await createMonitor(database, fresh());
    if (made.outcome !== "created") throw new Error("expected created");
    const claimed = await claimDueMonitors(database, {
      now,
      limit: 10,
      leaseMs: 60_000,
    });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.monitor?.target.kind).toBe("price");
    // A second replica in the same minute finds nothing.
    expect(
      await claimDueMonitors(database, { now, limit: 10, leaseMs: 60_000 })
    ).toEqual([]);
    // They stop it while it is being checked.
    await setMonitorStatus(database, {
      scope,
      id: made.monitor.id,
      status: "stopped",
      now,
    });
    const token = claimed[0]?.token ?? "";
    expect(
      await finishMonitorCheck(database, {
        id: made.monitor.id,
        token: randomUUID(),
        now,
        nextCheckAt: now + 3_600_000,
      })
    ).toBe(false);
    expect(
      await finishMonitorCheck(database, {
        id: made.monitor.id,
        token,
        now,
        nextCheckAt: now + 3_600_000,
        hit: true,
        status: "done",
        state: { price: { firstMinor: 1, lastMinor: 1 } },
      })
    ).toBe(true);
    expect(await monitorStatusOf(database, made.monitor.id)).toBe("stopped");
    const [row] = await database
      .select()
      .from(monitors)
      .where(eq(monitors.id, made.monitor.id));
    expect(row).toMatchObject({ hits: 1, leaseToken: null });
  });

  it("is free again once a dead replica's lease runs out, and is not due before its time", async () => {
    await createMonitor(database, fresh({ nextCheckAt: now + 60_000 }));
    expect(
      await claimDueMonitors(database, { now, limit: 10, leaseMs: 1000 })
    ).toEqual([]);
    expect(
      await claimDueMonitors(database, {
        now: now + 60_000,
        limit: 10,
        leaseMs: 1000,
      })
    ).toHaveLength(1);
    expect(
      await claimDueMonitors(database, {
        now: now + 60_500,
        limit: 10,
        leaseMs: 1000,
      })
    ).toEqual([]);
    expect(
      await claimDueMonitors(database, {
        now: now + 62_000,
        limit: 10,
        leaseMs: 1000,
      })
    ).toHaveLength(1);
  });

  it("cannot check faster than hourly without a yes, nor faster than every 15 minutes at all", async () => {
    await expect(
      createMonitor(database, fresh({ everyMinutes: 30 }))
    ).rejects.toThrow(/insert into "monitors"/u);
    expect(
      (
        await createMonitor(
          database,
          fresh({ everyMinutes: 30, fasterAgreed: true })
        )
      ).outcome
    ).toBe("created");
    await expect(
      createMonitor(database, fresh({ everyMinutes: 5, fasterAgreed: true }))
    ).rejects.toThrow(/insert into "monitors"/u);
  });

  it("goes with their workspace membership", async () => {
    await createMonitor(database, fresh());
    await database
      .delete(workspaceMemberships)
      .where(eq(workspaceMemberships.userId, scope.userId));
    expect(await database.select().from(monitors)).toEqual([]);
  });
});
