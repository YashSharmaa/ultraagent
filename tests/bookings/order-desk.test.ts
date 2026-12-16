/**
 * The order desk on the replicas (field round 2, C1; decisions ORT1 to ORT9): food, groceries and
 * a ride, each found, quoted, placed on a yes bound to the exact cart and total, tracked with one
 * line per piece of news, cancelled with the fee first, and kept as a receipt on BK's ledger. Every
 * store, item, place, person and car is made up; nothing reaches a provider.
 */
import { describe, expect, it } from "vitest";
import { MemoryBookingLedger } from "@core/bookings/ledger";
import { isLive } from "@core/bookings/model";
import { OrderDesk, itemWords } from "@core/bookings/order-desk";
import type { PlaceYes } from "@core/bookings/order-desk";
import type { OrderRecord } from "@core/bookings/orders";
import { pickSlot } from "@core/groceries/slots";
import type { GroceryCart, GroceryPort } from "@core/ports/booking/groceries";
import type {
  Cart,
  OnDemandPort,
  OnDemandVertical,
} from "@core/ports/booking/on-demand";
import { rideCart } from "@core/ports/booking/rides";
import type { RidePort } from "@core/ports/booking/rides";
import type { RideQuery } from "@core/ports/booking/verticals";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { simulatedOrdersDefinition } from "@adapters/food/simulated-orders/definition";
import { simulatedGrocerDefinition } from "@adapters/groceries/simulated-grocer/definition";
import { createUberGuestRidesPort } from "@adapters/ride-orders/uber-guest-rides/port";
import { GroceryReplica } from "@tests/helpers/grocery-replica";
import { OnDemandReplica } from "@tests/helpers/on-demand-replica";
import { RideReplica } from "@tests/helpers/ride-replica";
import { onDemandOrders } from "@config/settings";

const now = Date.parse("2026-11-14T02:00:00Z");
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const deps = { env: {}, now: () => now, routeFor: () => ({ model: "unused" }) };
// Made up at run time, never a key.
const fakeEnv = {
  UBER_GUEST_CLIENT_ID: ["test", "client"].join("-"),
  UBER_GUEST_CLIENT_SECRET: ["test", "only"].join("-"),
  UBER_GUEST_ORG_UUID: ["org", "test"].join("-"),
};
const rider = { firstName: "Sam", phone: "+15550100000" };
const ride: RideQuery = {
  from: {
    address: "1 Sample Street",
    point: { latitude: 40.7, longitude: -74 },
  },
  to: {
    address: "2 Example Avenue",
    point: { latitude: 40.75, longitude: -73.98 },
  },
};

function deskWith(ports: Partial<Record<OnDemandVertical, OnDemandPort>>) {
  const ledger = new MemoryBookingLedger();
  let ids = 0;
  const desk = new OrderDesk({
    ledger,
    ports: (vertical) => {
      const port = ports[vertical];
      return Promise.resolve(port ? [port] : []);
    },
    now: () => now,
    newId: () => {
      ids += 1;
      return `ord-${String(ids)}`;
    },
    checkOf: (binding) => String(binding.length),
    pace: onDemandOrders,
  });
  return { desk, ledger };
}

function food() {
  const replica = new OnDemandReplica({ now: () => now });
  const port = simulatedOrdersDefinition().create({
    ...deps,
    fetch: replica.fetch,
  });
  return { replica, port, ...deskWith({ food: port }) };
}

function grocery() {
  const replica = new GroceryReplica({ now: () => now });
  const port: GroceryPort = simulatedGrocerDefinition().create({
    ...deps,
    fetch: replica.fetch,
  });
  return { replica, port, ...deskWith({ grocery: port }) };
}

function rides(over: Partial<RidePort> = {}) {
  const replica = new RideReplica({ now: () => now });
  const port: RidePort = {
    ...createUberGuestRidesPort({
      ...deps,
      env: fakeEnv,
      fetch: replica.fetch,
    }),
    ...over,
  };
  return { replica, port, ...deskWith({ ride: port }) };
}

const foodCart: Cart = {
  vertical: "food",
  storeId: "st-curry",
  lines: [
    { itemId: "it-paneer", name: "Paneer tikka", quantity: 1 },
    { itemId: "it-naan", name: "Garlic naan", quantity: 2 },
  ],
  to: { address: "1 Sample Street" },
  tip: { amountMinor: 300, currency: "USD" },
};

/** The yes the question asked for, exactly as order_quote handed it over. */
function yesTo(
  quoted: { record: OrderRecord; check: string },
  approvalId = "call-1"
): PlaceYes {
  return {
    store: quoted.record.quote.storeName,
    items: itemWords(quoted.record.quote),
    total: quoted.record.quote.total,
    check: quoted.check,
    approvalId,
  };
}

async function quoteOf(
  desk: OrderDesk,
  provider: string,
  cart: Cart,
  extra: Partial<Parameters<OrderDesk["quote"]>[0]> = {}
) {
  const quoted = await desk.quote({
    ownerRef: "person-a",
    provider,
    cart,
    ctl,
    ...extra,
  });
  if (quoted.kind !== "quoted") throw new Error(quoted.kind);
  return quoted;
}

async function groceryCart(port: GroceryPort): Promise<GroceryCart> {
  const to = { address: "1 Sample Street, Sampleton" };
  const slots = await port.slots({ storeId: "st-fresh", to, days: 2 }, ctl);
  const choice = pickSlot(slots, { after: "17:00", before: "19:30" }, now);
  if (choice.kind !== "chosen") throw new Error(choice.kind);
  await port.holdSlot("st-fresh", choice.slot.slotId, ctl);
  return {
    vertical: "grocery",
    storeId: "st-fresh",
    lines: [
      {
        itemId: "fm-milk",
        name: "Dairyfarm Milk",
        quantity: 2,
        substitution: "allow",
      },
      {
        itemId: "fm-banana",
        name: "Bananas",
        quantity: 1,
        substitution: "none",
      },
    ],
    to,
    slotId: choice.slot.slotId,
    rules: { "fm-milk": { mode: "same_brand" }, "fm-banana": { mode: "none" } },
  };
}

describe("ORT food: order, track, cancel and receipt through the desk", () => {
  it("quotes honestly, places once on the bound yes, tracks with one line per news, and keeps the receipt", async () => {
    const { desk, replica, port, ledger } = food();
    const found = await desk.find({
      vertical: "food",
      query: { text: "paneer", to: foodCart.to, maxResults: 3 },
      ctl,
    });
    expect(found.found[0]?.stores.map((store) => store.storeId)).toEqual([
      "st-curry",
    ]);
    const quoted = await quoteOf(desk, port.provider, foodCart);
    expect(quoted.lines).toContain("Delivery fee: USD 2.99");
    expect(replica.orders).toHaveLength(0);

    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    expect(placed.kind).toBe("placed");
    if (placed.kind !== "placed") return;
    expect(replica.orders).toHaveLength(1);
    expect(placed.receipt.at(-1)).toMatch(/^Order /u);
    // One lifecycle: the order is a booking record on BK's ledger, live while it runs (ODC-2).
    const kept = await ledger.record(quoted.record.id);
    expect(kept?.vertical).toBe("food");
    expect(kept && isLive(kept)).toBe(true);
    expect(kept?.externalId).toBe(replica.orders[0]?.orderId);

    const orderId = replica.orders[0]?.orderId ?? "";
    const updates: (string | null)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each look follows the state it set, in order. */
    for (const state of [
      "accepted",
      "accepted",
      "preparing",
      "picked_up",
      "on_the_way",
      "on_the_way",
      "delivered",
      "delivered",
    ]) {
      replica.advance(orderId, state);
      const read = await desk.track({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        ctl,
      });
      updates.push(read?.update ?? null);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // Eight looks, four pieces of news: picked up and on its way are one (ORT6).
    expect(updates.filter((line) => line !== null)).toHaveLength(4);
    expect(updates).toEqual([
      expect.stringMatching(/^Sample Curry House has your order/u),
      null,
      expect.stringMatching(/^Sample Curry House is making it/u),
      expect.stringMatching(/^On its way/u),
      null,
      null,
      "Delivered",
      null,
    ]);
    const done = await desk.track({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      ctl,
    });
    expect(done?.nextAt).toBeNull();
    expect(done?.record.receipts.map((receipt) => receipt.kind)).toEqual([
      "booked",
      "delivered",
    ]);
  });

  it("two looks at once tell a change once", async () => {
    const { desk, replica, port } = food();
    const quoted = await quoteOf(desk, port.provider, foodCart);
    await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    replica.advance(replica.orders[0]?.orderId ?? "", "accepted");
    const both = await Promise.all(
      [1, 2].map(() =>
        desk.track({ ownerRef: "person-a", orderRef: quoted.record.id, ctl })
      )
    );
    expect(both.filter((read) => read?.update)).toHaveLength(1);
  });

  it("cancels free before it is accepted, with a receipt; a fee needs its own yes", async () => {
    const { desk, replica, port } = food();
    const quoted = await quoteOf(desk, port.provider, foodCart);
    await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    replica.faults.add("cancel_fee");
    const asked = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "call-2" },
      ctl,
    });
    expect(asked).toMatchObject({
      kind: "needs_yes",
      fee: { amountMinor: 300, currency: "USD" },
    });
    expect(replica.orders[0]?.state).toBe("placed");
    const cancelled = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "call-3", fee: { amountMinor: 300, currency: "USD" } },
      ctl,
    });
    expect(cancelled.kind).toBe("cancelled");
    if (cancelled.kind !== "cancelled") return;
    expect(cancelled.receipt).toContain("Cancellation fee USD 3.00");
    expect(replica.orders[0]?.state).toBe("cancelled");
  });

  // ONP10: a report whose answer was lost may have reached the provider. It is unclear, never
  // unavailable, and the same report is never sent again; a clear refusal keeps today's kind.
  it.each([
    [
      "lost",
      () =>
        new PortError("connector.outcome_unknown", "Lost.", {
          retryable: true,
        }),
      "issue_unclear",
    ],
    [
      "refused",
      () => new PortError("connector.bad_request", "No."),
      "unavailable",
    ],
  ] as const)(
    "a report whose answer is %s reads as its own kind and is sent once",
    async (_how, fails, kind) => {
      const setup = food();
      let reports = 0;
      const { desk } = deskWith({
        food: {
          ...setup.port,
          reportIssue: () => {
            reports += 1;
            return Promise.reject(fails());
          },
        },
      });
      const quoted = await quoteOf(desk, setup.port.provider, foodCart);
      const placed = await desk.place({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        yes: yesTo(quoted),
        ctl,
      });
      expect(placed.kind).toBe("placed");
      const asked = {
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        kind: "missing_item",
        ctl,
      } as const;
      expect((await desk.issue(asked)).kind).toBe(kind);
      expect(reports).toBe(1);
      expect((await desk.issue(asked)).kind).toBe("already");
      expect(reports).toBe(1);
    }
  );
});

describe("ORT the commit gate's binding", () => {
  it("a price that moved after the quote asks again, naming the change, and orders nothing", async () => {
    const { desk, replica, port } = food();
    const quoted = await quoteOf(desk, port.provider, foodCart);
    replica.faults.add("surge");
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    expect(placed.kind).toBe("needs_yes");
    if (placed.kind !== "needs_yes") return;
    expect(placed.why).toBe("changed");
    expect(placed.changes[0]).toMatch(/^Total: USD \d+\.\d{2} → USD/u);
    expect(placed.changes).toContain("Busy-time price now ×1.5");
    expect(replica.orders).toHaveLength(0);
    // The old yes no longer covers it; a yes to the new quote does.
    const stale = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted, "call-2"),
      ctl,
    });
    expect(stale.kind).toBe("needs_yes");
    expect(replica.orders).toHaveLength(0);
    const again = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(placed, "call-3"),
      ctl,
    });
    expect(again.kind).toBe("placed");
    expect(replica.orders).toHaveLength(1);
  });

  it("0 orders on any yes that does not cover the quote exactly", async () => {
    const { desk, replica, port } = food();
    const quoted = await quoteOf(desk, port.provider, foodCart);
    const yes = yesTo(quoted);
    const wrong: readonly PlaceYes[] = [
      {
        ...yes,
        total: { ...yes.total, amountMinor: yes.total.amountMinor - 1 },
      },
      { ...yes, total: { ...yes.total, currency: "AUD" } },
      { ...yes, items: ["1 × Paneer tikka"] },
      { ...yes, items: yes.items.toReversed() },
      { ...yes, store: "Another Place" },
      { ...yes, check: "0" },
    ];
    for (const one of wrong) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one wrong yes at a time.
      const placed = await desk.place({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        yes: one,
        ctl,
      });
      expect(placed.kind).toBe("needs_yes");
    }
    // Someone else's yes on this person's order is no yes.
    const other = await desk.place({
      ownerRef: "person-b",
      orderRef: quoted.record.id,
      yes,
      ctl,
    });
    expect(other.kind).toBe("not_found");
    expect(replica.orders).toHaveLength(0);
    expect(
      replica.seen.filter((row) => row.path === "/v1/orders")
    ).toHaveLength(0);
  });

  it("a duplicate yes never orders twice: again, at once, and after a lost answer", async () => {
    const { desk, replica, port } = food();
    const quoted = await quoteOf(desk, port.provider, foodCart);
    const yes = yesTo(quoted);
    const [first, second] = await Promise.all([
      desk.place({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        yes,
        ctl,
      }),
      desk.place({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        yes: { ...yes, approvalId: "call-2" },
        ctl,
      }),
    ]);
    expect([first.kind, second.kind].toSorted()).toEqual(["already", "placed"]);
    const third = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes,
      ctl,
    });
    expect(third.kind).toBe("already");
    expect(replica.orders).toHaveLength(1);

    const lost = food();
    lost.replica.faults.add("lost_answer");
    const again = await quoteOf(lost.desk, lost.port.provider, foodCart);
    const unclear = await lost.desk.place({
      ownerRef: "person-a",
      orderRef: again.record.id,
      yes: yesTo(again),
      ctl,
    });
    expect(["unclear", "placed"]).toContain(unclear.kind);
    const retried = await lost.desk.place({
      ownerRef: "person-a",
      orderRef: again.record.id,
      yes: yesTo(again, "call-9"),
      ctl,
    });
    expect(retried.kind).toBe("already");
    expect(lost.replica.orders).toHaveLength(1);
  });
});

describe("ORT groceries: slot and swaps in the binding", () => {
  it("orders on the bound slot, tracks to the door, and keeps the receipt", async () => {
    const { desk, replica, port } = grocery();
    const cart = await groceryCart(port);
    const quoted = await quoteOf(desk, port.provider, cart, {
      timeZone: "Australia/Sydney",
    });
    expect(quoted.lines.some((line) => line.startsWith("Evening slot"))).toBe(
      true
    );
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    expect(placed.kind).toBe("placed");
    expect(replica.orders).toHaveLength(1);
    const orderId = replica.orders[0]?.id ?? "";
    const lines: (string | null)[] = [];
    for (const state of ["preparing", "on_the_way", "delivered"]) {
      replica.advance(orderId, state);
      // oxlint-disable-next-line eslint/no-await-in-loop -- in order.
      const read = await desk.track({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        ctl,
      });
      lines.push(read?.update ?? null);
    }
    expect(lines.filter(Boolean)).toHaveLength(3);
    const kept = await desk.ordersOf("person-a");
    expect(kept[0]?.receipts.map((receipt) => receipt.kind)).toEqual([
      "booked",
      "delivered",
    ]);
  });

  it("a provider that says the price changed is priced again and asked again: no order", async () => {
    const { desk, replica, port } = grocery();
    const quoted = await quoteOf(desk, port.provider, await groceryCart(port));
    replica.faults.add("price_changed");
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    expect(placed.kind).toBe("needs_yes");
    expect(replica.orders).toHaveLength(0);
  });

  it("the usual is a cart priced again, never a place", async () => {
    const { desk, replica, port } = grocery();
    const quoted = await quoteOf(desk, port.provider, await groceryCart(port));
    await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      ctl,
    });
    replica.advance(replica.orders[0]?.id ?? "", "delivered");
    await desk.track({ ownerRef: "person-a", orderRef: quoted.record.id, ctl });
    const usual = await desk.usual({
      ownerRef: "person-a",
      vertical: "grocery",
    });
    expect(usual?.storeId).toBe("st-fresh");
    expect(usual?.cart?.lines.map((line) => line.itemId)).toEqual([
      "fm-milk",
      "fm-banana",
    ]);
    expect(replica.orders).toHaveLength(1);
  });
});

describe("ORT a ride: request, track, cancel and receipt", () => {
  async function requested(over: Partial<RidePort> = {}) {
    const setup = rides(over);
    const { options } = await setup.desk.rideOptions({
      query: ride,
      by: "cheapest",
      ctl,
    });
    const x = options.find((option) => option.product.name === "UberX");
    if (!x) throw new Error("no UberX");
    const quoted = await quoteOf(
      setup.desk,
      setup.port.provider,
      rideCart(ride, x),
      {
        rideOption: x,
      }
    );
    return { ...setup, quoted, x };
  }

  it("requests once on the bound fare, tells each stage once, and ends with the fare", async () => {
    const { desk, replica, quoted } = await requested();
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    expect(placed.kind).toBe("placed");
    expect(replica.trips).toHaveLength(1);
    const id = replica.trips[0]?.id ?? "";
    const updates: (string | null)[] = [];
    for (const stage of [
      "assigned",
      "en_route",
      "en_route",
      "arrived",
      "started",
      "ended",
      "ended",
    ] as const) {
      replica.advance(id, stage);
      // oxlint-disable-next-line eslint/no-await-in-loop -- in order.
      const read = await desk.track({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        ctl,
      });
      updates.push(read?.update ?? null);
    }
    expect(updates).toEqual([
      expect.stringMatching(/is coming in a/u),
      null,
      null,
      expect.stringMatching(/is here/u),
      expect.stringMatching(/^You're on your way/u),
      "You've arrived. Fare USD 23.40",
      null,
    ]);
    const kept = await desk.ordersOf("person-a");
    expect(kept[0]?.status).toBe("completed");
    expect(kept[0]?.receipts.map((receipt) => receipt.kind)).toEqual([
      "booked",
      "delivered",
    ]);
  });

  it("a surge after the fare was shown asks again, and nothing is requested", async () => {
    const { desk, replica, quoted } = await requested();
    replica.faults.add("surge");
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    expect(placed.kind).toBe("needs_yes");
    expect(replica.trips).toHaveLength(0);
  });

  it("a lost answer is read back from the account's rides, and a second yes requests nothing", async () => {
    const { desk, replica, quoted } = await requested();
    replica.faults.add("lost_answer");
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    expect(placed.kind).toBe("placed");
    const again = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted, "call-2"),
      rider,
      ctl,
    });
    expect(again.kind).toBe("already");
    expect(replica.trips).toHaveLength(1);
  });

  it("a lost answer at a provider that cannot list rides is handed back, never called never made (cold audit 24)", async () => {
    const { desk, replica, quoted } = await requested({
      listsRecent: false,
      recent: () => Promise.resolve([]),
    });
    replica.faults.add("lost_answer");
    const placed = await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    if (placed.kind !== "handed_back") {
      throw new Error(`expected handed_back, got ${placed.kind}`);
    }
    expect(placed.record.history.at(-1)).toMatchObject({
      kind: "handed_back",
      reason: "cannot_list",
    });
  });

  it("a cancel that failed can be asked again with a new yes (cold audit 97)", async () => {
    let cancels = 0;
    const { desk, quoted } = await requested({
      cancel: () => {
        cancels += 1;
        return Promise.reject(new Error("The provider did not answer."));
      },
    });
    await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    const first = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "cancel-1" },
      ctl,
    });
    expect(first.kind).toBe("not_cancelled");
    const again = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "cancel-2" },
      ctl,
    });
    expect(again.kind).toBe("not_cancelled");
    expect(cancels).toBe(2);
    // The same yes twice still sends it once.
    const same = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "cancel-2" },
      ctl,
    });
    expect(same.kind).toBe("already");
    expect(cancels).toBe(2);
  });

  // ONP10: a cancel whose answer was lost may have called it off. It is never said as still on; the
  // claim is let go as a failure's, so only their own next yes sends it again, and nothing else does.
  it("a cancel whose answer was lost is unclear, never not cancelled, and goes again only on a new yes", async () => {
    let cancels = 0;
    const { desk, quoted } = await requested({
      cancel: () => {
        cancels += 1;
        return Promise.reject(
          new PortError("connector.outcome_unknown", "Lost.", {
            retryable: true,
          })
        );
      },
    });
    await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    const first = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "cancel-lost-1" },
      ctl,
    });
    expect(first.kind).toBe("cancel_unclear");
    expect(cancels).toBe(1);
    const same = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "cancel-lost-1" },
      ctl,
    });
    expect(same.kind).toBe("already");
    expect(cancels).toBe(1);
    const asked = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "cancel-lost-2" },
      ctl,
    });
    expect(asked.kind).toBe("cancel_unclear");
    expect(cancels).toBe(2);
  });

  it("a cancel once a driver is coming shows the fee first and cancels only on a yes to it", async () => {
    const { desk, replica, quoted } = await requested();
    await desk.place({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: yesTo(quoted),
      rider,
      ctl,
    });
    const id = replica.trips[0]?.id ?? "";
    replica.advance(id, "en_route");
    const plan = await desk.cancelPlan({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      ctl,
    });
    expect(plan?.line).toBe("Cancelling now costs USD 5.00. Cancel anyway?");
    const free = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "call-2" },
      ctl,
    });
    expect(free.kind).toBe("needs_yes");
    expect(replica.trips[0]?.stage).toBe("en_route");
    const cancelled = await desk.cancel({
      ownerRef: "person-a",
      orderRef: quoted.record.id,
      yes: { approvalId: "call-3", fee: { amountMinor: 500, currency: "USD" } },
      ctl,
    });
    expect(cancelled.kind).toBe("cancelled");
    expect("receipt" in cancelled ? cancelled.receipt : []).toContain(
      "Cancellation fee USD 5.00"
    );
  });
});

/** Eight runs of one call at once, as a replayed step or a doubled delivery would start them. */
const eight = <T>(run: () => Promise<T>) =>
  Promise.all(Array.from({ length: 8 }, run));

describe("one order yes run eight times at once presses once (F2Y7d, CRT1)", () => {
  it("places once and cancels once, each on the wire", async () => {
    const { desk, replica, port } = food();
    const quoted = await quoteOf(desk, port.provider, foodCart);
    const yes = yesTo(quoted);
    const placed = await eight(() =>
      desk.place({ ownerRef: "person-a", orderRef: quoted.record.id, yes, ctl })
    );
    const posts = (action: RegExp) =>
      replica.seen.filter(
        (one) => one.method === "POST" && action.test(one.path)
      ).length;
    expect(placed.filter((one) => one.kind === "placed")).toHaveLength(1);
    expect(placed.filter((one) => one.kind === "already")).toHaveLength(7);
    expect(replica.orders).toHaveLength(1);
    const placing = posts(/\/orders(\?|$)/u);
    expect(placing).toBe(1);
    const cancels = await eight(() =>
      desk.cancel({
        ownerRef: "person-a",
        orderRef: quoted.record.id,
        yes: { approvalId: "call-2" },
        ctl,
      })
    );
    expect(posts(/\/cancel(\?|$)/u)).toBe(1);
    expect(cancels.filter((one) => one.kind === "cancelled")).toHaveLength(1);
  });
});
