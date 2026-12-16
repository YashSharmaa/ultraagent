/**
 * Swiggy Food through its MCP server, against a fake of the documented server (decision FDL2):
 * the whole order with the lifecycle's own functions, the follow-ups Swiggy offers (tracking) and
 * those it hands back (cancel, issues), and the faults. Made-up restaurant, dishes and amounts.
 */
import { describe, expect, it } from "vitest";
import {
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
} from "@core/bookings/orders";
import type { OrderRecord } from "@core/bookings/orders";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type { Cart } from "@core/ports/booking/on-demand";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { fakeSwiggyFood } from "@tests/helpers/fake-swiggy-food";
import type { FakeSwiggyFault } from "@tests/helpers/fake-swiggy-food";
import {
  createSwiggyFoodPartner,
  createSwiggyFoodPort,
  stateOf,
  SwiggyPaymentPendingError,
} from "../port";
import type { SwiggyFoodPort } from "../port";

const now = Date.parse("2026-11-14T12:00:00Z");
const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const token = "person-token-for-test";

function setUp(faults: readonly FakeSwiggyFault[] = []) {
  const fake = fakeSwiggyFood();
  for (const fault of faults) fake.faults.add(fault);
  const port = createSwiggyFoodPartner({
    fetch: fake.fetch,
    token: () => Promise.resolve(token),
  });
  return { fake, port };
}

const cart: Cart = {
  vertical: "food",
  storeId: "r-1001",
  lines: [
    { itemId: "m-biryani", name: "Chicken biryani", quantity: 2 },
    { itemId: "m-raita", name: "Raita", quantity: 1 },
  ],
  to: { address: "Home" },
};

async function quoted(port: SwiggyFoodPort) {
  const quote = await port.quote(cart, ctl);
  return startOrder({
    id: "o1",
    ownerRef: "ref-a",
    supplier: port.supplier,
    route: port.route,
    quote,
    now,
  });
}

async function place(port: SwiggyFoodPort, record: OrderRecord, key = "k1") {
  const approved = markApproved(record, record.quote.total, key, now);
  try {
    const order = await port.place(
      {
        quote: approved.quote,
        approved: record.quote.total,
        idempotencyKey: key,
        paymentRef: "swiggy:SwiggyPay",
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

async function refusalOfQuote(port: SwiggyFoodPort) {
  try {
    await port.quote(cart, ctl);
    return "priced";
  } catch (error) {
    return error instanceof OrderRefusedError ? error.refusal : "other";
  }
}

function orderIdOf(record: OrderRecord) {
  if (!record.orderId) throw new Error("no order id");
  return record.orderId;
}

describe("swiggy food: the order", () => {
  it("finds, prices every line, places once after a yes with Swiggy's order id, and keeps the receipt", async () => {
    const { fake, port } = setUp();
    const stores = await port.search(
      { text: "biryani", to: { address: "Home" }, maxResults: 5 },
      ctl
    );
    expect(stores).toMatchObject([
      {
        storeId: "r-1001",
        open: true,
        link: "https://www.swiggy.com/restaurants/r-1001",
      },
    ]);
    const menu = await port.menu("r-1001", ctl);
    expect(menu.find((item) => item.itemId === "m-kebab")?.price).toEqual({
      amountMinor: 27_950,
      currency: "INR",
    });

    const record = await quoted(port);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(record.quote.total).toEqual({
      amountMinor: 82_985,
      currency: "INR",
    });
    expect(quoteLines(record.quote)).toContain("Delivery fee: INR 35.00");
    expect(fake.orders).toHaveLength(0);

    const placed = await place(port, record);
    expect(placed.status).toBe("placed");
    expect(placed.orderId).toBe(fake.orders[0]?.orderId);
    expect(placed.receipts.map((r) => r.kind)).toEqual(["booked"]);
    expect(fake.calls.every((call) => call.auth === `Bearer ${token}`)).toBe(
      true
    );
    expect(
      fake.calls.find((call) => call.name === "place_food_order")?.args
    ).toEqual({ addressId: "addr-1", paymentMethod: "SwiggyPay" });
  });

  it("tracks the order to the door and keeps the delivered receipt", async () => {
    const { fake, port } = setUp();
    let record = await place(port, await quoted(port));
    const updates: (string | null)[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- Each read follows the state it set, in order. */
    for (const status of ["PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) {
      fake.advance(orderIdOf(record), status);
      const read = applyTracked(
        record,
        await port.track(orderIdOf(record), ctl),
        now
      );
      record = read.record;
      updates.push(read.update);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(updates).toEqual([
      "Sample Biryani House is making it, about 22 min",
      "On its way, about 22 min",
      "Delivered",
    ]);
    expect(record.status).toBe("delivered");
    expect(record.receipts.at(-1)).toMatchObject({ kind: "delivered" });
    expect(record.receipts.at(-1)?.lines).toContain("Total INR 829.85");
  });

  it("cancel and refund are Swiggy's own: handed back with where to finish, never claimed", async () => {
    const { port } = setUp();
    let record = await place(port, await quoted(port));
    expect(port.can.cancel).toBe(false);
    const plan = planCancel(
      record,
      port.can,
      await port.cancelQuote(orderIdOf(record), ctl),
      port.link({ kind: "order", orderId: orderIdOf(record) }) ?? undefined
    );
    expect(plan).toEqual({
      kind: "hand_back",
      link: "https://www.swiggy.com/my-account/orders",
    });
    await expect(
      port.cancel(orderIdOf(record), "c1", ctl)
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    record = openIssue(record, "missing_item", now);
    const outcome = await port.reportIssue(
      {
        orderId: orderIdOf(record),
        kind: "missing_item",
        idempotencyKey: "i1",
      },
      ctl
    );
    expect(outcome).toEqual({
      status: "handed_back",
      link: "https://www.swiggy.com/support",
    });
    record = applyIssueOutcome(record, outcome, now);
    expect(record.status).toBe("issue");
    expect(record.history.at(-1)?.kind).toBe("handed_back");
  });
});

describe("swiggy food: faults", () => {
  it("a price that changed after the quote is refused before Swiggy is asked to place", async () => {
    const { fake, port } = setUp(["price_changed"]);
    const record = await quoted(port);
    const after = await place(port, record);
    expect(after.status).toBe("failed");
    expect(after.history.at(-1)?.reason).toBe("price_changed");
    expect(fake.calls.some((call) => call.name === "place_food_order")).toBe(
      false
    );
    expect(fake.orders).toHaveLength(0);
  });

  it("a repeat of the same approval never orders twice, even where Swiggy would", async () => {
    const { fake, port } = setUp(["no_dedupe"]);
    const record = await quoted(port);
    const first = await place(port, record, "same");
    const again = await port.place(
      {
        quote: record.quote,
        approved: record.quote.total,
        idempotencyKey: "same",
        paymentRef: "swiggy:SwiggyPay",
      },
      ctl
    );
    expect(again.orderId).toBe(first.orderId);
    expect(mayPlace(first, first.quote.total, port.can, now)).toEqual({
      ok: false,
      reason: "not_quoted",
    });
    expect(
      fake.calls.filter((call) => call.name === "place_food_order")
    ).toHaveLength(1);
    expect(fake.orders).toHaveLength(1);
  });

  it("a lost answer is read back from the active orders, never placed again", async () => {
    const { fake, port } = setUp(["lost_answer"]);
    const record = await quoted(port);
    const lost = await place(port, record, "k-lost");
    expect(lost.status).toBe("unclear");
    expect(mayResend(lost, port.can)).toBe(false);
    const back = await port.readBack(lost.quote, ctl);
    expect(back?.orderId).toBe(fake.orders[0]?.orderId);
    expect(applyTracked(lost, back, now).record.status).toBe("tracking");
    // A place sent again finds the emptied cart and the order it made, and does not order.
    const resent = await port.place(
      {
        quote: record.quote,
        approved: record.quote.total,
        idempotencyKey: "k-other",
        paymentRef: "swiggy:SwiggyPay",
      },
      ctl
    );
    expect(resent.orderId).toBe(fake.orders[0]?.orderId);
    expect(fake.orders).toHaveLength(1);
  });

  it("refuses a closed restaurant, an unserviceable address and an out-of-stock dish before any price", async () => {
    const answers = await Promise.all(
      (["store_closed", "out_of_range", "item_unavailable"] as const).map(
        async (fault) => {
          const { port } = setUp([fault]);
          return { fault, refusal: await refusalOfQuote(port) };
        }
      )
    );
    expect(answers).toEqual([
      { fault: "store_closed", refusal: "store_closed" },
      { fault: "out_of_range", refusal: "out_of_range" },
      { fault: "item_unavailable", refusal: "item_unavailable" },
    ]);
  });

  it("a failed Swiggy Money debit fails the order with nothing ordered", async () => {
    const { fake, port } = setUp(["payment_declined"]);
    const after = await place(port, await quoted(port));
    expect(after.history.at(-1)?.reason).toBe("payment_declined");
    expect(fake.orders).toHaveLength(0);
  });

  it("a UPI order waiting for payment is handed back with Swiggy's https link, never called placed", async () => {
    const { port } = setUp(["upi_pending"]);
    const record = await quoted(port);
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "u1",
          paymentRef: "swiggy:UPI",
        },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof SwiggyPaymentPendingError &&
        error.refusal === "not_allowed" &&
        error.payLink === "https://www.swiggy.com/pay/bridge/sample"
    );
    expect(applyRefused(record, "not_allowed", now).status).toBe("handed_back");
  });

  it("refuses a place with no Swiggy payment method chosen, and a lapsed sign-in is a fault, not an order", async () => {
    const { port } = setUp();
    const record = await quoted(port);
    await expect(
      port.place(
        {
          quote: record.quote,
          approved: record.quote.total,
          idempotencyKey: "p1",
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
    const lapsed = setUp(["signed_out"]);
    await expect(lapsed.port.quote(cart, ctl)).rejects.toMatchObject({
      code: "on_demand.signed_out",
    });
  });

  it("the composed port reaches nobody until the person's own token is wired", async () => {
    const calls: string[] = [];
    const port = createSwiggyFoodPort({
      fetch: (input, init) => {
        calls.push(new Request(input, init).url);
        return Promise.resolve(new Response(null, { status: 500 }));
      },
    });
    await expect(port.quote(cart, ctl)).rejects.toBeInstanceOf(PortError);
    expect(calls).toEqual([]);
  });

  it("reads Swiggy's status words as states", () => {
    expect(
      [
        "CONFIRMED",
        "PREPARING",
        "OUT_FOR_DELIVERY",
        "Arriving now",
        "DELIVERED",
        "CANCELLED",
      ].map(stateOf)
    ).toEqual([
      "accepted",
      "preparing",
      "on_the_way",
      "arriving",
      "delivered",
      "cancelled",
    ]);
  });
});
