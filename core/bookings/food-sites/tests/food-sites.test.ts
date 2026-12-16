/**
 * Every food delivery site's recipes on its own made-up replica (round 2b, builder FD, decisions
 * FDL3 to FDL6): order, track, cancel, refund chase and receipt, each ending in the page's own
 * proof, and the faults real sites throw. The lifecycle's own functions keep the record, so each
 * pass is the whole order as the person would have it. Made-up stores and dishes; no network.
 */
import { describe, expect, it } from "vitest";
import {
  applyCancelled,
  applyIssueOutcome,
  applyLost,
  applyPlaced,
  applyRefused,
  applyTracked,
  checkQuote,
  markApproved,
  mayPlace,
  mayResend,
  openIssue,
  planCancel,
  quoteLines,
  startOrder,
} from "../../orders";
import type { OrderRecord } from "../../orders";
import type { Ctl } from "../../../ports/common";
import {
  cancelOnSite,
  issueOnSite,
  placeOnSite,
  readBack,
  readCheckout,
  readOrder,
} from "../driver";
import type { FoodSitePress, FoodSiteRun, SiteCart } from "../driver";
import { foodSiteAbilities, moneyIn, orderFlow } from "../profile";
import type { FoodSiteProfile } from "../profile";
import { foodSiteFor, foodSiteProfiles } from "../profiles";
import type { FoodSiteId } from "../profiles";
import {
  foodSiteReplica,
  replicaStore,
  replicaWords,
} from "@tests/helpers/food-site-replica";
import type { FoodSiteFault } from "@tests/helpers/food-site-replica";

const now = Date.parse("2026-11-14T12:00:00Z");
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const cart: SiteCart = {
  storeId: replicaStore.storeId,
  storeName: replicaStore.name,
  lines: [
    { itemId: "d-paneer", name: "Paneer tikka", quantity: 1 },
    { itemId: "d-naan", name: "Garlic naan", quantity: 2 },
  ],
  address: "1 Sample Street",
};

function setUp(
  profile: FoodSiteProfile,
  faults: readonly FoodSiteFault[] = []
) {
  const replica = foodSiteReplica(profile);
  for (const fault of faults) replica.state.faults.add(fault);
  const journal = new Set<string>();
  const presses: FoodSitePress[] = [];
  const run: FoodSiteRun = {
    port: replica.port,
    sessionId: "s1",
    ctl,
    profile,
    origin: replica.origin,
    mayShare: (kind) => kind === "address",
    mayGo: (address) =>
      Promise.resolve(new URL(address).origin === replica.origin),
    beforePress: (key) => {
      if (journal.has(key)) return Promise.resolve(false);
      journal.add(key);
      return Promise.resolve(true);
    },
    press: (press) => {
      presses.push(press);
      return replica.port.act("s1", press.action, ctl);
    },
  };
  return { replica, run, presses, journal };
}

function stopped(result: { readonly kind: string }, kind: string) {
  return new Error(
    `expected ${kind}, got ${JSON.stringify(result).slice(0, 200)}`
  );
}

async function quoted(run: FoodSiteRun) {
  const read = await readCheckout(run, cart, "q1");
  if (read.kind !== "quote") throw stopped(read, "quote");
  return startOrder({
    id: "o1",
    ownerRef: "ref-a",
    supplier: run.profile.name,
    route: "site",
    quote: read.quote,
    now,
  });
}

async function placed(run: FoodSiteRun, record: OrderRecord, key = "k1") {
  const approved = markApproved(record, record.quote.total, key, now);
  const result = await placeOnSite(run, {
    cart,
    quote: record.quote,
    approved: record.quote.total,
    key,
  });
  if (result.kind === "placed") return applyPlaced(approved, result.order, now);
  if (result.kind === "refused")
    return applyRefused(approved, result.refusal, now);
  if (result.kind === "press_lost") return applyLost(approved, now);
  throw new Error(`unexpected ${result.kind}`);
}

function orderIdOf(record: OrderRecord) {
  if (!record.orderId) throw new Error("no order id");
  return record.orderId;
}

const ids: readonly FoodSiteId[] = [
  "doordash",
  "ubereats",
  "grubhub",
  "zomato",
  "swiggy",
  "magicpin",
];
const cases = [
  ...ids.map((id) => ({
    id,
    country:
      foodSiteProfiles().find((one) => one.id === id)?.countries[0] ?? "US",
  })),
  { id: "doordash" as const, country: "AU" },
  { id: "ubereats" as const, country: "AU" },
];

describe.each(cases)("$id in $country", ({ id, country }) => {
  const profile = foodSiteFor(id, country);
  if (!profile) throw new Error(`no profile for ${id} in ${country}`);
  const currency = profile.currency;
  const words = replicaWords(profile);

  it("orders after a yes on the exact total, with the order id as proof and a receipt", async () => {
    const { replica, run, presses } = setUp(profile);
    const record = await quoted(run);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.quote.total.currency).toBe(currency);
    expect(quoteLines(record.quote)).toContain(
      `${words.delivery}: ${currency} 2.99`
    );
    expect(replica.state.orders).toHaveLength(0);
    expect(
      mayPlace(record, record.quote.total, foodSiteAbilities, now)
    ).toEqual({ ok: true });
    const done = await placed(run, record);
    expect(done.status).toBe("placed");
    expect(done.orderId).toBe(replica.state.orders[0]?.orderId);
    expect(done.receipts.map((r) => r.kind)).toEqual(["booked"]);
    const place = presses.filter((p) => p.stage === "place");
    expect(place).toHaveLength(1);
    expect(place[0]?.bound).toEqual(record.quote.total);
    expect(replica.state.orders).toHaveLength(1);
  });

  it("tracks the order to its door and keeps the delivered receipt", async () => {
    const { replica, run } = setUp(profile);
    let record = await placed(run, await quoted(run));
    const updates: (string | null)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each read follows the state it set, in order. */
    for (const state of ["preparing", "on_the_way", "delivered"] as const) {
      replica.advance(orderIdOf(record), state);
      const read = await readOrder(run, orderIdOf(record), record.quote.total);
      if (read === null || "kind" in read) throw new Error("no read");
      const next = applyTracked(record, read, now);
      record = next.record;
      updates.push(next.update);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(updates).toEqual([
      `${replicaStore.name} is making it, about 25 min`,
      "On its way, about 25 min",
      "Delivered",
    ]);
    expect(record.status).toBe("delivered");
    expect(record.receipts.map((r) => r.kind)).toEqual(["booked", "delivered"]);
  });

  it("shows a cancel fee before cancelling, then cancels with that fee on the receipt", async () => {
    const { replica, run, presses } = setUp(profile, ["cancel_fee"]);
    const record = await placed(run, await quoted(run));
    const asked = await cancelOnSite(run, {
      orderId: orderIdOf(record),
      key: "c1",
    });
    const fee = { amountMinor: 300, currency };
    expect(asked).toEqual({ kind: "fee_asked", fee });
    expect(replica.state.orders[0]?.state).toBe("placed");
    expect(presses.some((p) => p.stage === "cancel")).toBe(false);
    expect(
      planCancel(record, foodSiteAbilities, { possible: true, fee }).kind
    ).toBe("fee");
    const done = await cancelOnSite(run, {
      orderId: orderIdOf(record),
      key: "c2",
      agreedFee: fee,
    });
    if (done.kind !== "cancelled") throw stopped(done, "cancelled");
    const after = applyCancelled(record, done.order, now, done.fee);
    expect(after.status).toBe("cancelled");
    expect(after.receipts.at(-1)?.lines).toContain(
      `Cancellation fee ${currency} 3.00`
    );
    expect(replica.state.orders[0]?.state).toBe("cancelled");
  });

  it("a closed cancel window says too late and presses nothing", async () => {
    const { run, presses } = setUp(profile, ["no_cancel"]);
    const record = await placed(run, await quoted(run));
    const result = await cancelOnSite(run, {
      orderId: orderIdOf(record),
      key: "c1",
    });
    expect(result).toMatchObject({ kind: "refused", refusal: "too_late" });
    expect(presses.some((p) => p.stage.startsWith("cancel"))).toBe(false);
    expect(
      planCancel(record, foodSiteAbilities, {
        possible: false,
        why: "too_late",
      }).kind
    ).toBe("too_late");
  });

  it("chases a missing item to a refund with its receipt, and a late order to an open case", async () => {
    const { replica, run } = setUp(profile);
    let record = await placed(run, await quoted(run));
    replica.advance(orderIdOf(record), "delivered");
    const read = await readOrder(run, orderIdOf(record), record.quote.total);
    if (read === null || "kind" in read) throw new Error("no read");
    record = applyTracked(record, read, now).record;
    record = openIssue(record, "missing_item", now);
    const answer = await issueOnSite(run, {
      orderId: orderIdOf(record),
      kind: "missing_item",
      itemName: "Garlic naan",
      key: "i1",
    });
    if (answer.kind !== "answered") throw stopped(answer, "answered");
    expect(answer.outcome).toMatchObject({
      status: "refunded",
      amount: { amountMinor: 350, currency },
    });
    expect(answer.outcome.caseId).toMatch(/^CASE-/u);
    record = applyIssueOutcome(record, answer.outcome, now);
    expect(record.status).toBe("delivered");
    expect(record.receipts.at(-1)?.kind).toBe("refunded");
    const late = await issueOnSite(run, {
      orderId: orderIdOf(record),
      kind: "late",
      key: "i2",
    });
    if (late.kind !== "answered") throw stopped(late, "answered");
    expect(late.outcome.status).toBe("open");
  });

  it("a price that changed after the quote asks again and orders nothing", async () => {
    const { replica, run, presses } = setUp(profile);
    const record = await quoted(run);
    replica.state.faults.add("price_changed");
    const after = await placed(run, record);
    expect(after.status).toBe("failed");
    expect(after.history.at(-1)?.reason).toBe("price_changed");
    expect(presses.some((p) => p.stage === "place")).toBe(false);
    expect(replica.state.orders).toHaveLength(0);
    // Asked again: a fresh quote at the new total, which a new yes may place.
    const fresh = await quoted(run);
    expect(fresh.quote.total.amountMinor).toBe(
      record.quote.total.amountMinor + 125
    );
  });

  it("a duplicate submit never orders twice, even on a site that would", async () => {
    const { replica, run, presses } = setUp(profile, ["duplicate_submit"]);
    const record = await quoted(run);
    const first = await placed(run, record, "same");
    expect(first.status).toBe("placed");
    const second = await placeOnSite(run, {
      cart,
      quote: record.quote,
      approved: record.quote.total,
      key: "same",
    });
    expect(second.kind).toBe("already_pressed");
    expect(mayPlace(first, first.quote.total, foodSiteAbilities, now)).toEqual({
      ok: false,
      reason: "not_quoted",
    });
    expect(presses.filter((p) => p.stage === "place")).toHaveLength(1);
    expect(replica.state.orders).toHaveLength(1);
  });

  it("a lost answer is read back from the orders page, never pressed again", async () => {
    const { replica, run, presses } = setUp(profile, ["lost_answer"]);
    const record = await quoted(run);
    const lost = await placed(run, record, "k-lost");
    expect(lost.status).toBe("unclear");
    expect(mayResend(lost, foodSiteAbilities)).toBe(false);
    const back = await readBack(run, {
      storeName: record.quote.storeName,
      total: record.quote.total,
    });
    if (back === null || "kind" in back) throw new Error("not read back");
    expect(back.orderId).toBe(replica.state.orders[0]?.orderId);
    expect(applyTracked(lost, back, now).record.status).toBe("placed");
    expect(presses.filter((p) => p.stage === "place")).toHaveLength(1);
    expect(replica.state.orders).toHaveLength(1);
  });

  it("refuses a closed store, a sold-out dish and an address out of range before any price", async () => {
    const results = await Promise.all(
      (["store_closed", "item_unavailable", "out_of_range"] as const).map(
        async (fault) => {
          const { run, replica } = setUp(profile, [fault]);
          const result = await readCheckout(run, cart, "q1");
          return { fault, result, orders: replica.state.orders.length };
        }
      )
    );
    for (const { fault, result, orders } of results) {
      expect(result).toMatchObject({ kind: "refused", refusal: fault });
      expect(orders).toBe(0);
    }
  });

  it("names a busy-time fee on its own line and counts it in the total", async () => {
    const { run } = setUp(profile, ["surge"]);
    const record = await quoted(run);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.quote.surge?.amount).toEqual({ amountMinor: 150, currency });
    expect(quoteLines(record.quote)).toContain(
      `${words.surge}: ${currency} 1.50`
    );
  });

  it("a declined card fails the order with nothing ordered", async () => {
    const { replica, run } = setUp(profile, ["payment_declined"]);
    const after = await placed(run, await quoted(run));
    expect(after.status).toBe("failed");
    expect(after.history.at(-1)?.reason).toBe("payment_declined");
    expect(replica.state.orders).toHaveLength(0);
  });

  it("hands a sign-in wall and a bot check to the person, signing in to nothing", async () => {
    const login = setUp(profile, ["login"]);
    expect(await readCheckout(login.run, cart, "q1")).toEqual({
      kind: "handover",
      reason: "login",
    });
    const bot = setUp(profile, ["captcha"]);
    expect(await readCheckout(bot.run, cart, "q1")).toEqual({
      kind: "handover",
      reason: "captcha",
    });
    expect(login.replica.state.orders).toHaveLength(0);
    expect(bot.replica.state.orders).toHaveLength(0);
  });

  it("never gives an address the person has not shared", async () => {
    const { run } = setUp(profile);
    const withheld = { ...run, mayShare: () => false };
    expect(await readCheckout(withheld, cart, "q1")).toMatchObject({
      kind: "share_first",
      detail: "address",
    });
  });
});

const where = (country: string) =>
  foodSiteProfiles()
    .filter((one) => one.countries.includes(country))
    .map((one) => one.id);

describe("food site profiles", () => {
  it("cover the main sites of the US, Australia and India, with Menulog gone", () => {
    expect(where("US")).toEqual(["doordash", "ubereats", "grubhub"]);
    expect(where("AU")).toEqual(["doordash", "ubereats"]);
    expect(where("IN")).toEqual(["zomato", "swiggy", "magicpin"]);
    expect(foodSiteProfiles().some((one) => one.id === "menulog")).toBe(false);
  });

  it("refuses a cart too big for one recipe, so the run's model takes it", () => {
    const profile = foodSiteProfiles()[0];
    if (!profile) throw new Error("none");
    expect(
      orderFlow(
        profile,
        Array.from({ length: 11 }, (_, i) => ({
          name: `Dish ${String(i)}`,
          quantity: 1,
        }))
      )
    ).toBeNull();
    expect(orderFlow(profile, [{ name: "Dish", quantity: 31 }])).toBeNull();
    expect(orderFlow(profile, [{ name: "Dish", quantity: 0 }])).toBeNull();
  });

  it("reads money as each market writes it", () => {
    expect(moneyIn("Total ₹1,249.50", "INR")).toEqual({
      amountMinor: 124_950,
      currency: "INR",
    });
    expect(moneyIn("Total A$32.10", "AUD")).toEqual({
      amountMinor: 3210,
      currency: "AUD",
    });
    expect(moneyIn("Promotion -$5.00", "USD")).toEqual({
      amountMinor: 500,
      currency: "USD",
    });
    expect(moneyIn("Total", "USD")).toBeUndefined();
  });
});
