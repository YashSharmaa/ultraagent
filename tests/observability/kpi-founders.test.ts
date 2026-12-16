/**
 * The company's numbers where only the founders and their testers are served (OV10, 2026-11-30):
 * their days show whatever their size, and every market at `beta` or `live` keeps the floor
 * (TP-SMALL-CELLS, DY5), across the cell too, so no difference of answers gives a small market
 * back. Real SQL (PGlite with the tree's schema); made-up figures only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foundersOnlyMarkets } from "@core/telemetry/population";
import { kpiDaily } from "@db/schema/kpis";
import { kpiDays } from "@db/services/observability/kpis";
import { kpiExemptMarkets } from "../../scripts/ctl/kpis";
import { applyTreeSchema } from "@tests/helpers/living-world";

const pglite = new PGlite();
const testDb = drizzle(pglite);
const day = "2026-11-28";

beforeAll(async () => {
  await applyTreeSchema(pglite, testDb);
  await testDb.insert(kpiDaily).values([
    // The founders' own market: one of them, one day.
    {
      day,
      market: "au",
      population: "founder",
      peopleDau: 1,
      peopleWau: 1,
      peopleMau28: 1,
      accountsDau: 1,
      turns: 7,
      valueEvents: 2,
    },
    // A market at beta with 3 testers: under the floor.
    {
      day,
      market: "us",
      population: "tester",
      peopleDau: 3,
      peopleWau: 3,
      peopleMau28: 3,
      accountsDau: 3,
      turns: 30,
      valueEvents: 9,
    },
  ]);
});

afterAll(async () => {
  await pglite.close();
});

const query = {
  from: day,
  to: day,
  populations: ["founder", "tester", "public", "none"] as const,
};

describe("the company's numbers where only the founders are served (OV10)", () => {
  it("names the markets at internal, and none that serves or may have served anyone else", () => {
    // A market at hold, off, waitlist or deny serves nobody now, but its days in the window may be
    // of testers or the public from when it stood at beta or live: those keep the floor.
    expect(
      foundersOnlyMarkets({
        au: { status: "internal" },
        in: { status: "internal" },
        us: { status: "beta" },
        gb: { status: "live" },
        de: { status: "waitlist" },
        nz: { status: "hold" },
        fr: { status: "off" },
        ru: { status: "deny" },
      })
    ).toEqual(["au", "in"]);
  });

  it("exempts only what the running plane and the file both put at internal (ctl kpis)", () => {
    const file = {
      au: { status: "internal" },
      in: { status: "internal" },
    } as const;
    // Nothing read of the running plane: nothing is exempt.
    expect(kpiExemptMarkets(file, undefined)).toEqual([]);
    // The database moved au to beta: au keeps the floor though the file says internal.
    expect(
      kpiExemptMarkets(file, {
        au: { status: "beta" },
        in: { status: "internal" },
      })
    ).toEqual(["in"]);
  });

  it("shows the founders' own day, whatever its size", async () => {
    const [shown] = await kpiDays(testDb, {
      ...query,
      market: "au",
      exemptMarkets: ["au"],
    });
    expect(shown?.peopleDau).toEqual({ value: 1, small: false });
    expect(shown?.valueEvents).toEqual({ value: 2, small: false });
  });

  it("keeps the floor without the exemption, as before", async () => {
    expect(await kpiDays(testDb, { ...query, market: "au" })).toEqual([]);
  });

  it("holds a beta market's small day back, alone and across the cell", async () => {
    expect(
      await kpiDays(testDb, { ...query, market: "us", exemptMarkets: ["au"] })
    ).toEqual([]);
    const [cell] = await kpiDays(testDb, { ...query, exemptMarkets: ["au"] });
    // Only the founders' market is in the cell's day: the testers' 3 stay out of every figure.
    expect(cell?.peopleDau).toEqual({ value: 1, small: false });
    expect(cell?.valueEvents).toEqual({ value: 2, small: false });
  });
});
