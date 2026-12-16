/**
 * Wave 7's monitors on real SQL (decisions WT5, WT6 and WT9), with the tree's schema as it stands,
 * since the wave's one migration comes at integration (WX1): a chaser waiting on them is live and
 * listed, a tap settles it once from the status it was read against, a button's eight characters
 * find only their own, a stop drops a chaser's held draft, briefs have an allowance of their own,
 * and the export carries each watch with its draft while it is held.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTreeSchema } from "@tests/helpers/living-world";
import { monitors } from "@db/schema/monitors";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { user } from "@db/schema/auth";
import {
  createMonitor,
  forgetInMonitors,
  listMonitors,
  monitorByHandle,
  monitorsForExport,
  setMonitorStatus,
  settleMonitor,
} from "@db/services/monitors";
import type { NewMonitor } from "@db/services/monitors";
import { monitorLimits } from "@core/monitors/model";

const client = new PGlite();
const database = drizzle(client);
const now = Date.parse("2026-11-10T12:00:00Z");
const scope = { userId: "someone", workspaceId: "w1" };
const other = { userId: "another", workspaceId: "w2" };

const chaser = (extra: Partial<NewMonitor> = {}): NewMonitor => ({
  scope,
  market: "in",
  conversationChannel: "telegram",
  conversationId: "c1",
  label: "Chase Neha",
  target: {
    kind: "reply",
    from: "Neha",
    threadId: "t-proposal",
    chase: { at: now + 3 * 24 * 60 * 60_000, to: "neha@northwind.example" },
  },
  state: {
    reply: {
      since: now,
      seen: [],
      chase: { firedAt: now, words: "Hi Neha, any thoughts? Cheers, Yash" },
    },
  },
  host: undefined,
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

const brief = (): NewMonitor => ({
  ...chaser(),
  id: randomUUID(),
  label: "Your work day",
  target: { kind: "brief", brief: "day", at: "08:00", days: [1, 2, 3, 4, 5] },
  state: {},
  everyMinutes: 24 * 60,
  afterHit: "keep",
});

beforeAll(async () => {
  await applyTreeSchema(client, database);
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

describe("a chaser waiting on them", () => {
  it("is live, settles once from the status it was read against, and is found only by its owner", async () => {
    const made = await createMonitor(database, chaser());
    if (made.outcome !== "created") throw new Error("not made");
    const id = made.monitor.id;
    await settleMonitor(database, {
      scope,
      id,
      from: "active",
      to: "waiting",
      now,
    });
    expect(
      (await listMonitors(database, scope)).map((row) => row.status)
    ).toEqual(["waiting"]);
    const handle = id.slice(0, 8);
    expect((await monitorByHandle(database, { scope, handle }))?.id).toBe(id);
    expect(
      await monitorByHandle(database, { scope: other, handle })
    ).toBeUndefined();
    // The first tap settles it; a second, read against the same status, finds nothing to do.
    const sent = await settleMonitor(database, {
      scope,
      id,
      from: "waiting",
      to: "done",
      now,
    });
    expect(sent?.status).toBe("done");
    expect(
      await settleMonitor(database, {
        scope,
        id,
        from: "waiting",
        to: "done",
        now,
      })
    ).toBeUndefined();
  });

  it("drops its held draft when stopped, and the export carries one while it is held", async () => {
    const kept = await createMonitor(database, chaser());
    const stopped = await createMonitor(
      database,
      chaser({ label: "Chase Ana" })
    );
    if (kept.outcome !== "created" || stopped.outcome !== "created") {
      throw new Error("not made");
    }
    await setMonitorStatus(database, {
      scope,
      id: stopped.monitor.id,
      status: "stopped",
      now,
    });
    const exported = await monitorsForExport(database, scope.workspaceId);
    expect(
      exported.map(({ label, status, draftHeldForYou }) => [
        label,
        status,
        draftHeldForYou,
      ])
    ).toEqual([
      ["Chase Neha", "active", "Hi Neha, any thoughts? Cheers, Yash"],
      ["Chase Ana", "stopped", null],
    ]);
    expect(await monitorsForExport(database, other.workspaceId)).toEqual([]);
  });
});

describe("forgetting what a watch is about (decision XA8)", () => {
  it("stops every watch and chaser of theirs that names it, drops the draft, and the rows go", async () => {
    const neha = await createMonitor(database, chaser());
    const ana = await createMonitor(
      database,
      chaser({
        label: "Chase Ana",
        target: { kind: "reply", from: "ana@acme.example" },
        state: {},
      })
    );
    // Someone else's watch on the same person is theirs, and stays.
    const theirs = await createMonitor(database, chaser({ scope: other }));
    if (
      neha.outcome !== "created" ||
      ana.outcome !== "created" ||
      theirs.outcome !== "created"
    ) {
      throw new Error("not made");
    }
    expect(
      await forgetInMonitors(database, {
        scope,
        terms: ["Neha"],
        held: false,
        now,
      })
    ).toEqual({ stopped: 1, removed: 1 });
    expect(
      (await listMonitors(database, scope)).map(({ label }) => label)
    ).toEqual(["Chase Ana"]);
    expect(await listMonitors(database, other)).toHaveLength(1);
  });

  it("still stops it under a legal hold, and keeps the row as it is", async () => {
    const made = await createMonitor(database, chaser());
    if (made.outcome !== "created") throw new Error("not made");
    expect(
      await forgetInMonitors(database, {
        scope,
        terms: ["neha@northwind.example"],
        held: true,
        now,
      })
    ).toEqual({ stopped: 1, removed: 0 });
    const [kept] = await monitorsForExport(database, scope.workspaceId);
    expect(kept).toMatchObject({
      status: "stopped",
      label: "Chase Neha",
      draftHeldForYou: "Hi Neha, any thoughts? Cheers, Yash",
    });
  });

  it("leaves a watch that only shares a word's letters", async () => {
    await createMonitor(
      database,
      chaser({
        label: "Chase Nehal",
        target: { kind: "reply", from: "nehal@acme.example" },
        state: {},
      })
    );
    expect(
      await forgetInMonitors(database, {
        scope,
        terms: ["Neha"],
        held: false,
        now,
      })
    ).toEqual({ stopped: 0, removed: 0 });
  });
});

describe("briefs", () => {
  it("have an allowance of their own, beside the ten watches", async () => {
    for (let index = 0; index < monitorLimits.briefsPerPerson; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In order, as a person sets them.
      expect((await createMonitor(database, brief())).outcome).toBe("created");
    }
    expect((await createMonitor(database, brief())).outcome).toBe("full");
    // A watch still has its own places.
    expect((await createMonitor(database, chaser())).outcome).toBe("created");
  });
});
