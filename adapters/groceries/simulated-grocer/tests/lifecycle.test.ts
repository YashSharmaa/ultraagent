/**
 * A grocery order's whole lifecycle against the replica (GRQ9), with each fault food meets plus
 * the grocery ones: a list read and matched, substitutions the person allows, a delivery slot
 * chosen and held, an honest quote, a place after a yes, the shopper's swaps judged, tracking,
 * cancel and issues. Made-up stores and items; nothing reaches a provider.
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
import { matchLine, readLine } from "@core/groceries/list";
import { pickSlot, reslot } from "@core/groceries/slots";
import { answerSwaps, withRules } from "@core/groceries/substitutions";
import type { SubstitutionPrefs } from "@core/groceries/substitutions";
import { SlotRefusedError, slotOf } from "@core/ports/booking/groceries";
import type { GroceryCart, GroceryPort } from "@core/ports/booking/groceries";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type { CartLine } from "@core/ports/booking/on-demand";
import type { Ctl } from "@core/ports/common";
import { GroceryReplica } from "@tests/helpers/grocery-replica";
import { simulatedGrocerDefinition } from "../definition";

const now = Date.parse("2026-11-14T02:00:00Z");
const ctl: Ctl = { market: "au", signal: new AbortController().signal };
const to = { address: "1 Sample Street, Sampleton" };

function setUp() {
  const replica = new GroceryReplica({ now: () => now });
  const port = simulatedGrocerDefinition().create({
    env: {},
    fetch: replica.fetch,
    now: () => now,
    routeFor: () => ({ model: "unused" }),
  });
  return { replica, port };
}

const prefs: SubstitutionPrefs = {
  rules: {
    milk: { mode: "same_brand", maxRisePercent: 20 },
    bread: { mode: "same_brand" },
    eggs: { mode: "none" },
  },
  fallback: { mode: "similar" },
  avoid: ["peanut"],
};

/** The list as the person said it, matched line by line in one store. */
async function cartFor(
  port: GroceryPort,
  said: readonly string[],
  storeId = "st-fresh"
): Promise<CartLine[]> {
  const lines: CartLine[] = [];
  for (const text of said) {
    const read = readLine(text);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one search per list line, in order.
    const found = await port.products(storeId, read.name, to, ctl);
    const match = matchLine(read, found);
    if (match.kind !== "matched") throw new Error(`${text}: ${match.kind}`);
    lines.push({
      itemId: match.item.itemId,
      name: match.item.name,
      quantity: read.quantity,
    });
  }
  return withRules(lines, prefs);
}

async function quoted(
  port: GroceryPort,
  said: readonly string[] = [
    "2 milk",
    "Sunloaf wholemeal bread",
    "a dozen eggs",
  ]
) {
  const slots = await port.slots({ storeId: "st-fresh", to, days: 2 }, ctl);
  const choice = pickSlot(slots, { after: "17:00", before: "19:30" }, now);
  if (choice.kind !== "chosen") throw new Error(choice.kind);
  await port.holdSlot("st-fresh", choice.slot.slotId, ctl);
  const lines = await cartFor(port, said);
  const cart: GroceryCart = {
    vertical: "grocery",
    storeId: "st-fresh",
    lines,
    to,
    slotId: choice.slot.slotId,
    rules: Object.fromEntries(
      lines.map((line) => [
        line.itemId,
        line.substitution === "none"
          ? { mode: "none" }
          : { mode: "same_brand" },
      ])
    ),
  };
  const quote = await port.quote(cart, ctl);
  return startOrder({
    id: "g1",
    ownerRef: "ref-a",
    supplier: port.supplier,
    route: port.route,
    quote,
    now,
  });
}

async function place(port: GroceryPort, record: OrderRecord, key = "k1") {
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
    // A slot refusal is thrown on, so the test can reslot it as the order tool will (GR-2).
    if (error instanceof SlotRefusedError) throw error;
    if (error instanceof OrderRefusedError)
      return applyRefused(approved, error.refusal, now);
    return applyLost(approved, now);
  }
}

const money = (amountMinor: number) => ({ amountMinor, currency: "AUD" });

function orderIdOf(record: OrderRecord) {
  if (!record.orderId) throw new Error("no order id");
  return record.orderId;
}

describe("GR the happy path", () => {
  it("reads the list, sets each line's rule, picks and holds a slot, quotes honestly and places once after a yes", async () => {
    const { replica, port } = setUp();
    const record = await quoted(port);
    expect(checkQuote(record.quote)).toEqual([]);
    expect(slotOf(record.quote)?.slotId).toBe("sl-1800");
    expect(quoteLines(record.quote)).toContain("Evening slot: AUD 3.00");
    expect(
      record.quote.lines.map((line) => [
        line.name,
        line.quantity,
        line.substitution,
      ])
    ).toEqual([
      ["Dairyfarm Milk", 2, "allow"],
      ["Sunloaf Wholemeal Bread", 1, "allow"],
      ["Free Range Eggs", 1, "none"],
    ]);
    expect(mayPlace(record, record.quote.total, port.can, now)).toEqual({
      ok: true,
    });
    const placed = await place(port, record);
    expect(placed.status).toBe("placed");
    expect(replica.orders).toHaveLength(1);
    expect(
      replica.seen.find((row) => row.path === "/v1/orders")?.headers[
        "idempotency-key"
      ]
    ).toBe("k1");
    replica.advance(orderIdOf(placed), "delivered");
    const done = applyTracked(
      placed,
      await port.track(orderIdOf(placed), ctl),
      now
    );
    expect(done.record.status).toBe("delivered");
    expect(done.record.receipts.map((receipt) => receipt.kind)).toContain(
      "delivered"
    );
  });
});

describe("GR substitutions on the replica", () => {
  it("accepts a same-brand swap within the cap, and the total follows", async () => {
    const { replica, port } = setUp();
    replica.faults.add("out_at_pick");
    const placed = await place(
      port,
      await quoted(port, ["Sunloaf wholemeal bread", "2 milk"])
    );
    replica.pick(orderIdOf(placed), "fm-bread-white");
    const proposals = await port.proposedSubstitutions(orderIdOf(placed), ctl);
    expect(proposals.map((p) => p.replacementName)).toEqual([
      "Sunloaf White Bread",
    ]);
    const judged = answerSwaps(proposals, prefs);
    expect(judged).toEqual({
      answers: [{ proposalId: proposals[0]?.proposalId, accept: true }],
      ask: [],
    });
    await port.answerSubstitutions(
      orderIdOf(placed),
      judged.answers,
      "sub-k1",
      ctl
    );
    const order = replica.orders[0];
    expect(order?.totalMinor).toBe(placed.quote.total.amountMinor - 20);
    expect(await port.proposedSubstitutions(orderIdOf(placed), ctl)).toEqual(
      []
    );
  });

  it("refuses another brand where the rule is same brand, and the line is refunded", async () => {
    const { replica, port } = setUp();
    replica.faults.add("out_at_pick");
    const placed = await place(
      port,
      await quoted(port, ["Sunloaf wholemeal bread"])
    );
    replica.pick(orderIdOf(placed), "fm-bread-other");
    const judged = answerSwaps(
      await port.proposedSubstitutions(orderIdOf(placed), ctl),
      prefs
    );
    expect(judged.answers.map((a) => a.accept)).toEqual([false]);
    await port.answerSubstitutions(
      orderIdOf(placed),
      judged.answers,
      "sub-k2",
      ctl
    );
    expect(replica.orders[0]?.refunded).toEqual(["fm-bread"]);
  });

  it("asks the person when a swap costs more than the cap, and sends nothing for it", async () => {
    const { replica, port } = setUp();
    replica.faults.add("out_at_pick");
    const placed = await place(port, await quoted(port, ["2 milk"]));
    replica.pick(orderIdOf(placed), "fm-milk-oat");
    const judged = answerSwaps(
      await port.proposedSubstitutions(orderIdOf(placed), ctl),
      prefs
    );
    expect(judged.answers).toEqual([]);
    expect(judged.ask.map((a) => a.why)).toEqual(["costs_more"]);
  });

  it("never swaps a line whose rule is none: the shopper refunds it", async () => {
    const { replica, port } = setUp();
    replica.faults.add("out_at_pick");
    const placed = await place(
      port,
      await quoted(port, ["a dozen eggs", "2 milk"])
    );
    replica.pick(orderIdOf(placed), "fm-banana");
    expect(await port.proposedSubstitutions(orderIdOf(placed), ctl)).toEqual(
      []
    );
    expect(replica.orders[0]?.refunded).toEqual(["fm-eggs"]);
  });

  it("refuses a swap naming something they avoid, whatever the rule", () => {
    const judged = answerSwaps(
      [
        {
          proposalId: "p1",
          itemId: "x",
          originalName: "Sample Muesli Bar",
          originalPrice: money(300),
          replacementId: "y",
          replacementName: "Sample Peanut Bar",
          replacementPrice: money(250),
          quantity: 1,
        },
      ],
      prefs
    );
    expect(judged.answers).toEqual([{ proposalId: "p1", accept: false }]);
  });
});

describe("GR delivery slots on the replica", () => {
  it("offers nothing when every slot is full, and never picks one for them", async () => {
    const { replica, port } = setUp();
    replica.faults.add("slot_full");
    const slots = await port.slots({ storeId: "st-fresh", to, days: 2 }, ctl);
    expect(pickSlot(slots, {}, now)).toEqual({ kind: "none_open" });
    await expect(
      port.holdSlot("st-fresh", "sl-0800", ctl)
    ).rejects.toBeInstanceOf(SlotRefusedError);
  });

  it("offers the nearest open slots when none fits the wish", async () => {
    const { port } = setUp();
    const slots = await port.slots({ storeId: "st-fresh", to, days: 2 }, ctl);
    const choice = pickSlot(slots, { after: "22:00" }, now);
    expect(choice.kind).toBe("none_fit");
    expect(
      choice.kind === "none_fit" && choice.nearest.map((s) => s.slotId)
    ).toEqual(["sl-0800", "sl-1200", "sl-1800"]);
  });

  it("a slot taken between the quote and the place: refused, a new slot, a new quote, one order", async () => {
    const { replica, port } = setUp();
    replica.faults.add("slot_taken");
    const record = await quoted(port);
    await expect(place(port, record)).rejects.toBeInstanceOf(SlotRefusedError);
    expect(replica.orders).toHaveLength(0);
    replica.faults.delete("slot_taken");
    const again = reslot(
      await port.slots({ storeId: "st-fresh", to, days: 2 }, ctl),
      "sl-1800",
      { after: "17:00" },
      now
    );
    expect(again.kind === "chosen" && again.slot.slotId).toBe("sl-2000");
    if (again.kind !== "chosen") return;
    const cart: GroceryCart = {
      vertical: "grocery",
      storeId: "st-fresh",
      lines: record.quote.lines,
      to,
      slotId: again.slot.slotId,
    };
    const quote = await port.quote(cart, ctl);
    const placed = await place(
      port,
      startOrder({
        id: "g2",
        ownerRef: "ref-a",
        supplier: port.supplier,
        route: port.route,
        quote,
        now,
      }),
      "k2"
    );
    expect(placed.status).toBe("placed");
    expect(replica.orders).toHaveLength(1);
  });

  it("will not quote without a slot", async () => {
    const { port } = setUp();
    await expect(
      port.quote(
        {
          vertical: "grocery",
          storeId: "st-fresh",
          lines: [{ itemId: "fm-milk", name: "Milk", quantity: 1 }],
          to,
        },
        ctl
      )
    ).rejects.toMatchObject({ refusal: "not_allowed" });
  });
});

describe("GR the faults food meets", () => {
  it("item unavailable, store closed and out of range stop at the quote", async () => {
    for (const fault of [
      "item_unavailable",
      "store_closed",
      "out_of_range",
    ] as const) {
      const { replica, port } = setUp();
      replica.faults.add(fault);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one fault at a time.
      await expect(quoted(port)).rejects.toBeInstanceOf(Error);
      expect(replica.orders).toHaveLength(0);
    }
  });

  it("a price changed after the quote and a declined payment place nothing", async () => {
    for (const [fault, refusal] of [
      ["price_changed", "price_changed"],
      ["payment_declined", "payment_declined"],
    ] as const) {
      const { replica, port } = setUp();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one fault at a time.
      const record = await quoted(port);
      replica.faults.add(fault);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one fault at a time.
      const after = await place(port, record);
      expect(after.status).not.toBe("placed");
      expect(after.history.at(-1)?.reason).toBe(refusal);
      expect(replica.orders).toHaveLength(0);
    }
  });

  it("a repeated submit with the same key orders once", async () => {
    const { replica, port } = setUp();
    replica.faults.add("duplicate_submit");
    const record = await quoted(port);
    await place(port, record, "same");
    await place(port, record, "same");
    expect(replica.orders).toHaveLength(1);
  });

  it("a lost answer is read back, never sent blind; the resend with the same key orders once", async () => {
    const { replica, port } = setUp();
    replica.faults.add("lost_answer");
    const lost = await place(port, await quoted(port));
    expect(lost.status).toBe("unclear");
    expect(replica.orders).toHaveLength(1);
    expect(mayResend(lost, port.can)).toBeTruthy();
    replica.faults.delete("lost_answer");
    const order = await port.place(
      { quote: lost.quote, approved: lost.quote.total, idempotencyKey: "k1" },
      ctl
    );
    expect(applyPlaced(lost, order, now).status).toBe("placed");
    expect(replica.orders).toHaveLength(1);
  });

  it("cancel: a fee is shown first, a closed window is too late, free before it is packed", async () => {
    const { replica, port } = setUp();
    const placed = await place(port, await quoted(port));
    const id = orderIdOf(placed);
    expect(
      planCancel(placed, port.can, await port.cancelQuote(id, ctl))
    ).toEqual({ kind: "free" });
    replica.faults.add("cancel_fee");
    expect(
      planCancel(placed, port.can, await port.cancelQuote(id, ctl))
    ).toEqual({
      kind: "fee",
      fee: { amountMinor: 500, currency: "AUD" },
    });
    replica.faults.add("no_cancel");
    expect(
      planCancel(placed, port.can, await port.cancelQuote(id, ctl)).kind
    ).toBe("too_late");
    expect(replica.orders[0]?.state).toBe("placed");
  });

  it("a missing item is chased to a refund with a receipt", async () => {
    const { replica, port } = setUp();
    const placed = await place(port, await quoted(port));
    replica.advance(orderIdOf(placed), "delivered");
    const delivered = applyTracked(
      placed,
      await port.track(orderIdOf(placed), ctl),
      now
    ).record;
    const outcome = await port.reportIssue(
      {
        orderId: orderIdOf(placed),
        kind: "missing_item",
        itemIds: ["fm-milk"],
        idempotencyKey: "i1",
      },
      ctl
    );
    const settled = applyIssueOutcome(
      openIssue(delivered, "missing_item", now),
      outcome,
      now
    );
    expect(settled.receipts.map((receipt) => receipt.kind)).toContain(
      "refunded"
    );
  });
});
