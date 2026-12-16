/**
 * Route 2 for groceries (GRQ12): each site's recipes, replayed on a made-up replica of its signed-in
 * pages with faults, with no model in the loop. Pass lines: the list goes in, substitutions are set
 * as allowed, the chosen slot is taken, the final press waits for the yes's exact total, and
 * nothing is pressed on a wall, a drift, a missing line, a gone slot or a moved total.
 */
import { describe, expect, it } from "vitest";
import type { ActOutcome } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import {
  siteReplicaOf,
  replicaProducts,
} from "@tests/helpers/grocery-site-replica";
import type {
  SiteFault,
  SiteReplica,
} from "@tests/helpers/grocery-site-replica";
import { orderNumberOn, pageTotal, runGroceryOrder } from "../site-run";
import type { SiteLine, SitePress } from "../site-run";
import { grocerySite, grocerySites, groceryRecipe } from "../sites";
import type { GrocerySite } from "../sites";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };

function siteOf(id: string): GrocerySite {
  const found = grocerySite(id);
  if (!found) throw new Error(id);
  return found;
}

const lines = [
  { query: "milk", product: replicaProducts[0].name },
  { query: "bread", product: replicaProducts[1].name },
];

async function run(
  site: GrocerySite,
  options: {
    faults?: SiteFault[];
    slot?: string;
    allow?: boolean;
    total?: number;
    list?: readonly SiteLine[];
    journal?: Set<string>;
  } = {}
) {
  const replica: SiteReplica = siteReplicaOf(site, options.faults ?? []);
  const presses: SitePress[] = [];
  const pressed = options.journal ?? new Set<string>();
  const journal = (key: string) => {
    if (pressed.has(key)) return false;
    pressed.add(key);
    return true;
  };
  // The total the person said yes to: what the replica would charge with no fault.
  const expected = 310 + 400 + (site.quick ? 0 : 900);
  const outcome = await runGroceryOrder({
    port: replica.port,
    sessionId: "s1",
    ctl,
    site,
    lines: options.list ?? lines,
    binding: {
      total: {
        amountMinor: options.total ?? expected,
        currency: site.currency,
      },
      slot: site.quick ? undefined : (options.slot ?? "6pm to 7pm"),
      allowSubstitutions: options.allow ?? true,
      approvalId: "a1",
    },
    mayGo: (address) =>
      Promise.resolve(address.startsWith(`https://${site.host}/`)),
    beforePress: (key) => Promise.resolve(journal(key)),
    press: async (press): Promise<ActOutcome | "lost"> => {
      presses.push(press);
      try {
        return await replica.port.act("s1", press.action, ctl);
      } catch {
        return "lost";
      }
    },
  });
  return { outcome, replica, presses };
}

describe("GR grocery site recipes", () => {
  it.each(["woolworths", "blinkit"])(
    "MKV1 %s: one yes run twice, even in a fresh session after a lost answer, places once",
    async (id) => {
      const site = siteOf(id);
      const journal = new Set<string>();
      const first = await run(site, { faults: ["lost"], journal });
      expect(first.outcome).toMatchObject({ outcome: "unclear" });
      // The site has emptied the cart after the order, so the same yes builds it again exactly.
      const again = await run(site, { journal });
      expect(again.outcome).toEqual({ outcome: "already_pressed" });
      expect(first.presses.length + again.presses.length).toBe(1);
      expect(again.replica.commitsPressed).toHaveLength(0);
    }
  );

  it("has add and checkout recipes for every site, each parsed as a stored recipe is", () => {
    for (const site of grocerySites()) {
      expect(groceryRecipe(site, "add_item").steps).toHaveLength(4);
      const checkout = groceryRecipe(site, "checkout", true);
      expect(checkout.steps.at(-1)).toMatchObject({
        kind: "click",
        commit: true,
      });
      expect(
        checkout.steps.filter((step) => step.kind === "click" && step.commit)
      ).toHaveLength(1);
      expect(checkout.start.startsWith(`https://${site.host}/`)).toBe(true);
    }
    expect(grocerySites().map((site) => site.id)).toEqual([
      "walmart",
      "amazon-fresh",
      "woolworths",
      "coles",
      "bigbasket",
      "blinkit",
      "zepto",
      "swiggy-instamart",
      "instacart",
    ]);
  });

  it.each([
    "woolworths",
    "coles",
    "walmart",
    "amazon-fresh",
    "bigbasket",
    "instacart",
  ])(
    "%s: fills the list, allows substitutions, takes the slot, and presses once at the yes's total",
    async (id) => {
      const site = siteOf(id);
      const { outcome, replica, presses } = await run(site);
      expect(outcome).toMatchObject({
        outcome: "placed",
        orderNumber: "GRX2026111401",
      });
      expect([...replica.cart]).toEqual([
        [replicaProducts[0].name, 1],
        [replicaProducts[1].name, 1],
      ]);
      expect(replica.state.slot).toBe("6pm to 7pm");
      expect(replica.state.substitutions).toBe(
        site.labels.substitutions !== undefined
      );
      expect(presses.map((press) => press.target.name)).toEqual([
        site.labels.placeOrder,
      ]);
      expect(replica.commitsPressed).toHaveLength(1);
    }
  );

  it.each(["blinkit", "zepto", "swiggy-instamart"])(
    "%s (quick commerce, no slots): fills the list and presses once",
    async (id) => {
      const { outcome, replica } = await run(siteOf(id));
      expect(outcome).toMatchObject({ outcome: "placed" });
      expect(replica.state.slot).toBeNull();
      expect(replica.commitsPressed).toHaveLength(1);
    }
  );

  it("sets substitutions off when the person does not allow them", async () => {
    const { outcome, replica } = await run(siteOf("woolworths"), {
      allow: false,
    });
    expect(outcome.outcome).toBe("placed");
    expect(replica.state.substitutions).toBe(false);
  });

  it("names an out-of-stock line and presses nothing", async () => {
    const list = [
      ...lines,
      { query: "eggs", product: replicaProducts[2].name },
    ];
    const { outcome, replica } = await run(siteOf("woolworths"), {
      faults: ["out_of_stock"],
      list,
    });
    expect(outcome).toEqual({
      outcome: "lines_missing",
      missing: [replicaProducts[2].name],
    });
    expect(replica.cart.size).toBe(2);
    expect(replica.commitsPressed).toEqual([]);
  });

  it("says the slot is gone when every slot is full, and presses nothing", async () => {
    const { outcome, replica } = await run(siteOf("coles"), {
      faults: ["slot_full"],
    });
    expect(outcome).toEqual({ outcome: "slot_gone", slot: "6pm to 7pm" });
    expect(replica.commitsPressed).toEqual([]);
  });

  it("asks again when the checkout total is not the yes's, and presses nothing", async () => {
    const { outcome, replica } = await run(siteOf("walmart"), {
      faults: ["total_changed"],
    });
    expect(outcome).toEqual({
      outcome: "ask_again",
      pageTotal: { amountMinor: 1710, currency: "USD" },
    });
    expect(replica.commitsPressed).toEqual([]);
  });

  it("hands a sign-in or a CAPTCHA to the person, never working round it", async () => {
    for (const fault of ["sign_in", "captcha"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one fault at a time.
      const { outcome, replica } = await run(siteOf("woolworths"), {
        faults: [fault],
      });
      expect(outcome).toMatchObject({
        outcome: "handover",
        why: fault,
        link: "https://www.woolworths.com.au/shop/cart",
      });
      expect(replica.cart.size).toBe(0);
    }
  });

  it("stops on a redesign with the site's own page, and presses nothing", async () => {
    const { outcome, replica } = await run(siteOf("bigbasket"), {
      faults: ["redesign"],
    });
    expect(outcome).toMatchObject({
      outcome: "drifted",
      flow: "add_item",
      step: 3,
    });
    expect(replica.commitsPressed).toEqual([]);
  });

  it("a lost press or a page with no order number is unclear, pressed once and never again", async () => {
    for (const fault of ["lost", "failure_page"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one fault at a time.
      const { outcome, replica } = await run(siteOf("woolworths"), {
        faults: [fault],
      });
      expect(outcome.outcome).toBe("unclear");
      expect(replica.commitsPressed).toHaveLength(1);
    }
  });

  it("reads a page's total and order number strictly", () => {
    expect(
      pageTotal("Subtotal $7.10\nDelivery $9.00\nOrder total $16.10", "AUD")
    ).toEqual({ amountMinor: 1610, currency: "AUD" });
    expect(pageTotal("Item total ₹58\nTo Pay ₹1,062.50", "INR")).toEqual({
      amountMinor: 106_250,
      currency: "INR",
    });
    expect(pageTotal("Total items: 3", "USD")).toBeNull();
    expect(orderNumberOn("Your order number is 112-4455")).toBe("112-4455");
    expect(orderNumberOn("Your order is being placed")).toBeNull();
  });
});
