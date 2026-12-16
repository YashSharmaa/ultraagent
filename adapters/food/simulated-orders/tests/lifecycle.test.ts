/**
 * The whole on-demand lifecycle against the replica, with each fault an order can meet (ODC9):
 * find, cart, honest quote, place after a yes, track, cancel with the fee first, chase an issue,
 * keep the receipt, and the usual. Made-up stores and items; nothing reaches a provider.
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
  theUsual,
} from "@core/bookings/orders";
import type { OrderRecord } from "@core/bookings/orders";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type { Cart, OnDemandPort } from "@core/ports/booking/on-demand";
import type { Ctl } from "@core/ports/common";
import { OnDemandReplica } from "@tests/helpers/on-demand-replica";
import { simulatedOrdersDefinition } from "../definition";

function orderIdOf(record: OrderRecord) {
  if (!record.orderId) throw new Error("no order id");
  return record.orderId;
}

const now = Date.parse("2026-11-14T12:00:00Z");
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function setUp() {
  const replica = new OnDemandReplica({ now: () => now });
  const port: OnDemandPort = simulatedOrdersDefinition().create({
    env: {},
    fetch: replica.fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { replica, port };
}

const paneer = { itemId: "it-paneer", name: "Paneer tikka", quantity: 1 };

const cart: Cart = {
  vertical: "food",
  storeId: "st-curry",
  lines: [paneer, { itemId: "it-naan", name: "Garlic naan", quantity: 2 }],
  to: { address: "1 Sample Street" },
  tip: { amountMinor: 300, currency: "USD" },
};

async function quoted(port: OnDemandPort, c: Cart = cart) {
  const quote = await port.quote(c, ctl);
  return startOrder({
    id: "o1",
    ownerRef: "ref-a",
    supplier: port.supplier,
    route: port.route,
    quote,
    now,
  });
}

async function place(port: OnDemandPort, record: OrderRecord, key = "k1") {
  const approved = markApproved(record, record.quote.total, key, now);
  try {
    const order = await port.place(
      {
        quote: approved.quote,
        approved: record.quote.total,
        idempotencyKey: key,
      },
      ctl
    );
    return applyPlaced(approved, order, now);
  } catch (error) {
    if (error instanceof OrderRefusedError)
      return applyRefused(approved, error.refusal, now);
    return applyLost(approved, now);
  }
}

describe("the happy path", () => {
  it("finds, quotes honestly, places once after a yes, tracks, delivers and keeps the receipt", async () => {
    const { replica, port } = setUp();
    const stores = await port.search(
      { text: "paneer", to: cart.to, maxResults: 3 },
      ctl
    );
    expect(stores.map((s) => s.storeId)).toEqual(["st-curry"]);
    const items = await port.menu("st-curry", ctl);
    expect(items.every((item) => item.available)).toBe(true);

    const record = await quoted(port);
    expect(checkQuote(record.quote)).toEqual([]);
    const lines = quoteLines(record.quote);
    expect(lines).toContain("Delivery fee: USD 2.99");
    expect(lines).toContain("Tip: USD 3.00");
    expect(lines.at(-2)).toBe("About 30 min");
    expect(mayPlace(record, record.quote.total, port.can, now)).toEqual({
      ok: true,
    });
    expect(
      mayPlace(record, { ...record.quote.total, amountMinor: 1 }, port.can, now)
    ).toEqual({
      ok: false,
      reason: "not_what_was_approved",
    });

    let placed = await place(port, record);
    expect(placed.status).toBe("placed");
    expect(placed.orderId).toBe(replica.orders[0]?.orderId);
    expect(placed.receipts.map((r) => r.kind)).toEqual(["booked"]);
    expect(
      replica.seen.find((r) => r.path === "/v1/orders")?.headers[
        "idempotency-key"
      ]
    ).toBe("k1");

    const updates: (string | null)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each read follows the state it set, in order. */
    for (const state of ["accepted", "accepted", "on_the_way", "delivered"]) {
      replica.advance(orderIdOf(placed), state);
      const read = applyTracked(
        placed,
        await port.track(orderIdOf(placed), ctl),
        now
      );
      placed = read.record;
      updates.push(read.update);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(updates).toEqual([
      "Sample Curry House has your order, about 20 min",
      null,
      "On its way, about 20 min",
      "Delivered",
    ]);
    expect(placed.status).toBe("delivered");
    expect(placed.receipts.map((r) => r.kind)).toEqual(["booked", "delivered"]);
    expect(replica.orders).toHaveLength(1);
  });
});

describe("faults", () => {
  it("an item that sold out refuses the quote, so a new cart is priced", async () => {
    const { replica, port } = setUp();
    replica.faults.add("item_unavailable");
    expect((await port.menu("st-curry", ctl))[0]?.available).toBe(false);
    await expect(port.quote(cart, ctl)).rejects.toMatchObject({
      refusal: "item_unavailable",
    });
  });

  it("a price that changed after the quote is refused, never charged, and asks for a new quote", async () => {
    const { replica, port } = setUp();
    const record = await quoted(port);
    replica.faults.add("price_changed");
    const after = await place(port, record);
    expect(after.status).toBe("failed");
    expect(after.history.at(-1)?.reason).toBe("price_changed");
    expect(replica.orders).toHaveLength(0);
  });

  it("a closed store and an address out of range are refused before any price", async () => {
    const refused = ["store_closed", "out_of_range"] as const;
    await Promise.all(
      refused.map(async (fault) => {
        const { replica, port } = setUp();
        replica.faults.add(fault);
        await expect(port.quote(cart, ctl)).rejects.toMatchObject({
          refusal: fault,
        });
      })
    );
  });

  it("surge is named on its own line and counted in the total", async () => {
    const { replica, port } = setUp();
    replica.faults.add("surge");
    const record = await quoted(port);
    expect(record.quote.surge?.multiplier).toBe(1.5);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(quoteLines(record.quote)).toContain(
      "Busy-time price ×1.5 (in the fees above)"
    );
  });

  it("a declined payment fails the order with nothing placed", async () => {
    const { replica, port } = setUp();
    replica.faults.add("payment_declined");
    const after = await place(port, await quoted(port));
    expect(after.status).toBe("failed");
    expect(after.history.at(-1)?.reason).toBe("payment_declined");
    expect(replica.orders).toHaveLength(0);
  });

  it("a second submit with the same key gets the same order, never a second one", async () => {
    const { replica, port } = setUp();
    replica.faults.add("duplicate_submit");
    const record = await quoted(port);
    const first = await place(port, record, "same");
    const second = await place(port, record, "same");
    expect(second.orderId).toBe(first.orderId);
    expect(replica.orders).toHaveLength(1);
  });

  it("a second submit with another key for the same quote is a duplicate, read back, not ordered", async () => {
    const { replica, port } = setUp();
    const record = await quoted(port);
    await place(port, record, "a");
    const response = await replica.fetch("https://replica.invalid/v1/orders", {
      method: "POST",
      body: JSON.stringify({ quote_id: record.quote.quoteId }),
    });
    expect(response.status).toBe(409);
    expect(applyRefused(record, "duplicate", now).status).toBe("unclear");
    expect(replica.orders).toHaveLength(1);
  });

  it("a lost answer is unclear, read back, and only resent with the same key", async () => {
    const { replica, port } = setUp();
    replica.faults.add("lost_answer");
    const lost = await place(port, await quoted(port), "k-lost");
    expect(lost.status).toBe("unclear");
    expect(lost.orderId).toBeUndefined();
    expect(mayResend(lost, port.can)).toBe(true);
    expect(mayResend(lost, { ...port.can, idempotentPlace: false })).toBe(
      false
    );
    replica.faults.delete("lost_answer");
    const again = await port.place(
      {
        quote: lost.quote,
        approved: lost.quote.total,
        idempotencyKey: "k-lost",
      },
      ctl
    );
    expect(replica.orders).toHaveLength(1);
    expect(applyTracked(lost, again, now).record.status).toBe("placed");
  });
});

describe("follow-ups", () => {
  it("shows a cancel fee before cancelling, then cancels and keeps that receipt", async () => {
    const { replica, port } = setUp();
    const placed = await place(port, await quoted(port));
    expect(
      planCancel(
        placed,
        port.can,
        await port.cancelQuote(orderIdOf(placed), ctl)
      )
    ).toEqual({ kind: "free" });
    replica.advance(orderIdOf(placed), "preparing");
    const plan = planCancel(
      placed,
      port.can,
      await port.cancelQuote(orderIdOf(placed), ctl)
    );
    expect(plan).toEqual({
      kind: "fee",
      fee: { amountMinor: 300, currency: "USD" },
    });
    const done = applyCancelled(
      placed,
      await port.cancel(orderIdOf(placed), "c1", ctl),
      now,
      plan.kind === "fee" ? plan.fee : undefined
    );
    expect(done.status).toBe("cancelled");
    expect(done.receipts.at(-1)?.lines).toContain("Cancellation fee USD 3.00");
  });

  it("a closed window says too late, and a provider that cannot cancel hands back its link", async () => {
    const { replica, port } = setUp();
    const placed = await place(port, await quoted(port));
    replica.faults.add("no_cancel");
    expect(
      planCancel(
        placed,
        port.can,
        await port.cancelQuote(orderIdOf(placed), ctl)
      ).kind
    ).toBe("too_late");
    const link =
      port.link({ kind: "order", orderId: orderIdOf(placed) }) ?? undefined;
    expect(
      planCancel(placed, { ...port.can, cancel: false }, null, link)
    ).toEqual({
      kind: "hand_back",
      link: `https://replica.invalid/orders/${orderIdOf(placed)}`,
    });
  });

  it("chases a missing item to a refund with a receipt", async () => {
    const { replica, port } = setUp();
    let order = await place(port, await quoted(port));
    replica.advance(orderIdOf(order), "delivered");
    order = applyTracked(
      order,
      await port.track(orderIdOf(order), ctl),
      now
    ).record;
    order = openIssue(order, "missing_item", now);
    expect(order.status).toBe("issue");
    const outcome = await port.reportIssue(
      {
        orderId: orderIdOf(order),
        kind: "missing_item",
        itemIds: ["it-naan"],
        idempotencyKey: "i1",
      },
      ctl
    );
    order = applyIssueOutcome(order, outcome, now);
    expect(order.status).toBe("delivered");
    expect(order.receipts.at(-1)).toMatchObject({ kind: "refunded" });
  });

  it("the usual is the most frequent past cart, priced again before any yes", async () => {
    const { replica, port } = setUp();
    const past: OrderRecord[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Past orders are placed one after another, as a person would. */
    for (const [i, c] of [cart, cart, { ...cart, lines: [paneer] }].entries()) {
      let record = {
        ...(await place(port, await quoted(port, c), `u${String(i)}`)),
        id: `o${String(i)}`,
      };
      replica.advance(orderIdOf(record), "delivered");
      record = applyTracked(
        record,
        await port.track(orderIdOf(record), ctl),
        now
      ).record;
      past.push(record);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const usual = theUsual(past, { vertical: "food" });
    expect(usual).toMatchObject({ storeId: "st-curry", times: 2 });
    expect(usual?.lines.map((l) => [l.itemId, l.quantity])).toEqual([
      ["it-naan", 2],
      ["it-paneer", 1],
    ]);
    const requote = await quoted(port, { ...cart, lines: usual?.lines ?? [] });
    expect(requote.status).toBe("quoted");
  });
});
