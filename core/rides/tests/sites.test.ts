/**
 * The ride recipes on their replicas (round 2b, builder RD, decision RDE10): request up to the
 * final press with the fare on the page, the press only after the yes, the status read off the
 * page by its words, a cancel that shows its fee before its last press, and the faults real sites
 * throw, none of which presses anything. No model anywhere.
 */
import { describe, expect, it } from "vitest";
import { recipeSchema } from "../../browser/recipes/recipe";
import { replayRecipe } from "../../browser/recipes/replay";
import type { ReplayGuard } from "../../browser/recipes/replay";
import type { Ctl } from "../../ports/common";
import { readRidePage, rideSiteFor, rideSites } from "../sites";
import type { RideSite } from "../sites";
import { rideSiteReplica } from "@tests/helpers/ride-site-replica";
import type {
  RideSiteFault,
  RideSiteReplica,
} from "@tests/helpers/ride-site-replica";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };

function siteOf(provider: string): RideSite {
  const site = rideSiteFor(provider);
  if (!site) throw new Error(`no site ${provider}`);
  return site;
}

const where = {
  pickup: "1 Sample Street",
  pickup_choice: "1 Sample Street, Sample City",
  dropoff: "2 Example Road",
  dropoff_choice: "2 Example Road, Sample City",
};

function valuesFor(provider: string) {
  return provider === "uber"
    ? { ...where, product: "UberX", request_button: "Request UberX" }
    : {
        ...where,
        rider_name: "Sam",
        rider_phone: "+61400000000",
        payment_choice: "Pay the driver",
      };
}

function guard(origin: string, mayShare = true): ReplayGuard {
  return {
    commits: () => false,
    mayShare: () => mayShare,
    mayGo: (address) => Promise.resolve(new URL(address).origin === origin),
  };
}

function setUp(provider: string, faults: readonly RideSiteFault[] = []) {
  const site = siteOf(provider);
  const replica = rideSiteReplica(site);
  replica.faults = new Set(faults);
  return {
    site,
    replica,
    origin: new URL(site.recipes.request_ride.start).origin,
  };
}

async function request(
  site: RideSite,
  replica: RideSiteReplica,
  origin: string,
  mayShare = true
) {
  return replayRecipe({
    port: replica.port,
    sessionId: "s1",
    ctl,
    recipe: site.recipes.request_ride,
    values: valuesFor(site.provider),
    guard: guard(origin, mayShare),
  });
}

describe("ride recipes", () => {
  it("are recipes the replay reads", () => {
    for (const site of rideSites()) {
      expect(recipeSchema.safeParse(site.recipes.request_ride).success).toBe(
        true
      );
      expect(recipeSchema.safeParse(site.recipes.cancel_ride).success).toBe(
        true
      );
    }
  });

  for (const provider of ["13cabs", "uber"]) {
    it(`${provider}: request stops at the final press with the fare shown, and presses only after the yes`, async () => {
      const { site, replica, origin } = setUp(provider);
      const result = await request(site, replica, origin);
      expect(result.outcome).toBe("at_commit");
      if (result.outcome !== "at_commit") return;
      expect(result.target.name).toBe(
        provider === "uber" ? "Request UberX" : "Request booking"
      );
      expect(result.page.text).toContain(
        provider === "uber" ? "UberX $32.40" : "Fare estimate A$32.40"
      );
      expect(replica.presses).toEqual([]);
      // The yes, bound to that fare: now the press.
      await replica.port.act("s1", result.action, ctl);
      const reading = readRidePage(site, replica.page().text);
      expect(reading.stage).toBe("requested");
      expect(reading.reference).toMatch(/^(?:BK|TRP)7101$/u);
    });

    it(`${provider}: the status is read off the page, and a cancel shows its fee before its last press`, async () => {
      const { site, replica, origin } = setUp(provider, ["cancel_fee"]);
      const made = await request(site, replica, origin);
      if (made.outcome !== "at_commit") throw new Error("no commit");
      await replica.port.act("s1", made.action, ctl);
      const stages = [
        ["Your driver Priya is on the way.", "driver_en_route"],
        ["Priya has arrived.", "driver_arrived"],
        ["On your way to 2 Example Road.", "started"],
      ] as const;
      for (const [words, stage] of stages) {
        replica.advance(words);
        expect(readRidePage(site, replica.page().text).stage).toBe(stage);
      }
      replica.advance("Your driver Priya is on the way.");
      const cancel = await replayRecipe({
        port: replica.port,
        sessionId: "s1",
        ctl,
        recipe: site.recipes.cancel_ride,
        values: {},
        guard: guard(origin),
      });
      expect(cancel.outcome).toBe("at_commit");
      if (cancel.outcome !== "at_commit") return;
      expect(readRidePage(site, cancel.page.text).cancelFee).toEqual({
        amountMinor: 1000,
        currency: site.currency,
      });
      expect(replica.presses).toHaveLength(1);
      await replica.port.act("s1", cancel.action, ctl);
      expect(readRidePage(site, replica.page().text).stage).toBe("cancelled");
      expect(replica.presses).toHaveLength(2);
    });
  }
});

describe("ride recipe faults: nothing is pressed", () => {
  it("a login is the person's: the page says so and the replay stops", async () => {
    const { site, replica, origin } = setUp("uber", ["login"]);
    const result = await request(site, replica, origin);
    expect(result.outcome).toBe("failed");
    expect(result.page.signals.login).toBe(true);
    expect(replica.presses).toEqual([]);
  });

  it("a bot check stops it and is never worked around", async () => {
    const { site, replica, origin } = setUp("13cabs", ["captcha"]);
    const result = await request(site, replica, origin);
    expect(result.outcome).toBe("failed");
    expect(result.page.signals.captcha).toBe(true);
    expect(replica.presses).toEqual([]);
  });

  it("an address goes in only after they agree to share it with the site", async () => {
    const { site, replica, origin } = setUp("13cabs");
    const result = await request(site, replica, origin, false);
    expect(result).toMatchObject({
      outcome: "refused",
      why: "share_first",
      kind: "address",
      step: 0,
    });
  });

  it("a renamed final button fails the recipe instead of pressing something else", async () => {
    const { site, replica, origin } = setUp("13cabs", ["form_changed"]);
    const result = await request(site, replica, origin);
    expect(result).toMatchObject({ outcome: "failed", cause: "missing" });
    expect(replica.presses).toEqual([]);
  });

  it("no cars stops before any ride type is chosen, and a busy-time price is on the page before the yes", async () => {
    const none = setUp("uber", ["no_cabs"]);
    const stopped = await request(none.site, none.replica, none.origin);
    expect(stopped).toMatchObject({ outcome: "failed" });
    expect(stopped.page.text).toContain("No cars available");
    const busy = setUp("uber", ["surge"]);
    const priced = await request(busy.site, busy.replica, busy.origin);
    expect(priced.page.text).toContain(
      "Fares are higher due to increased demand"
    );
    expect(priced.page.text).toContain("UberX $48.60");
  });
});
