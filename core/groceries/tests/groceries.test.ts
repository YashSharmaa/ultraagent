/**
 * The grocery rules, pure (GRQ3 to GRQ7): a list line read and matched, the usual from history and
 * memory, a list split across stores, slots chosen, and swaps judged. Made-up items.
 */
import { describe, expect, it } from "vitest";
import type { OrderRecord } from "@core/bookings/orders";
import { startOrder } from "@core/bookings/orders";
import type { DeliverySlot } from "@core/ports/booking/groceries";
import type { Quote } from "@core/ports/booking/on-demand";
import { matchLine, readLine } from "../list";
import { fits, pickSlot, slotWords } from "../slots";
import { splitList } from "../split";
import { judgeSwap, ruleFor, withRules } from "../substitutions";
import { groceryUsual } from "../usual";

const aud = (amountMinor: number) => ({ amountMinor, currency: "AUD" });

describe("GR list lines", () => {
  it("reads a count, a unit and a name the ways people write them", () => {
    expect(readLine("2 litres of milk")).toEqual({
      name: "milk",
      quantity: 2,
      unit: "L",
    });
    expect(readLine("bananas x6")).toEqual({
      name: "bananas",
      quantity: 6,
      unit: undefined,
    });
    expect(readLine("a dozen eggs")).toEqual({
      name: "eggs",
      quantity: 1,
      unit: "dozen",
    });
    expect(readLine("two kg rice")).toEqual({
      name: "rice",
      quantity: 2,
      unit: "kg",
    });
    expect(readLine("coffee")).toEqual({
      name: "coffee",
      quantity: 1,
      unit: undefined,
    });
  });

  it("matches the plainest item, asks between equals at different prices, and says when it is out", () => {
    const item = (
      itemId: string,
      name: string,
      amount: number,
      available = true
    ) => ({
      itemId,
      name,
      price: aud(amount),
      available,
    });
    const shelf = [
      item("a", "Milk Chocolate", 300),
      item("b", "Cream Milk", 250),
      item("c", "Lite Milk", 240),
    ];
    expect(matchLine(readLine("milk"), shelf)).toEqual({
      kind: "ambiguous",
      items: [shelf[1], shelf[2]],
    });
    expect(matchLine(readLine("lite milk"), shelf)).toEqual({
      kind: "matched",
      item: shelf[2],
    });
    expect(matchLine(readLine("oat milk"), shelf)).toEqual({ kind: "none" });
    expect(
      matchLine(readLine("lite milk"), [item("c", "Lite Milk", 240, false)])
        .kind
    ).toBe("unavailable");
  });
});

function shop(
  id: string,
  at: number,
  lines: readonly [string, number][],
  status: OrderRecord["status"] = "delivered"
): OrderRecord {
  const quote: Quote = {
    quoteId: id,
    provider: "simulated-grocer",
    vertical: "grocery",
    storeId: "st",
    storeName: "Store",
    lines: lines.map(([name, quantity]) => ({
      itemId: name.toLowerCase(),
      name,
      quantity,
      unitPrice: aud(100),
      lineTotal: aud(100 * quantity),
    })),
    subtotal: aud(0),
    fees: [],
    taxes: [],
    promotions: [],
    total: aud(0),
    cancel: { possible: true },
  };
  return {
    ...startOrder({
      id,
      ownerRef: "o",
      supplier: "S",
      route: "partner",
      quote,
      now: at,
    }),
    status,
  };
}

describe("GR the usual", () => {
  const history = [
    shop("1", 1, [
      ["Milk", 2],
      ["Bread", 1],
      ["Eggs", 1],
    ]),
    shop("2", 2, [
      ["Milk", 2],
      ["Bread", 2],
      ["Cake", 1],
    ]),
    shop("3", 3, [
      ["Milk", 3],
      ["Eggs", 1],
    ]),
    shop("4", 4, [
      ["Milk", 2],
      ["Bread", 1],
    ]),
    shop("5", 5, [["Chips", 9]], "cancelled"),
  ];

  it("is what is in most recent shops at its usual quantity, never a cancelled one", () => {
    expect(
      groceryUsual(history).map((line) => [
        line.name,
        line.quantity,
        line.times,
      ])
    ).toEqual([
      ["Milk", 2, 4],
      ["Bread", 1, 3],
      ["Eggs", 1, 2],
    ]);
  });

  it("puts the saved list first and keeps dropped items off", () => {
    const usual = groceryUsual(history, {
      saved: [
        { name: "Coffee", quantity: 1 },
        { name: "milk", quantity: 1 },
      ],
      dropped: ["eggs"],
    });
    expect(usual.map((line) => [line.name, line.quantity, line.from])).toEqual([
      ["Coffee", 1, "saved"],
      ["milk", 1, "saved"],
      ["Bread", 1, "history"],
    ]);
  });
});

function offer(
  storeId: string,
  fee: number,
  lines: Record<number, number>,
  minimum = 0
) {
  return {
    provider: "p",
    storeId,
    storeName: storeId,
    currency: "AUD",
    deliveryFeeMinor: fee,
    minimumOrderMinor: minimum,
    lines: Object.fromEntries(
      Object.entries(lines).map(([index, price]) => [
        index,
        {
          itemId: `${storeId}-${index}`,
          name: `item ${index}`,
          priceMinor: price,
        },
      ])
    ),
  };
}

describe("GR splitting a list across stores", () => {
  it("keeps one store when one has everything, even when a second is cheaper per item", () => {
    const plan = splitList(
      [
        offer("big", 500, { 0: 300, 1: 300, 2: 300 }),
        offer("small", 0, { 0: 250, 1: 250 }),
      ],
      3
    );
    expect(plan.parts.map((part) => part.storeId)).toEqual(["big"]);
    expect(plan.missing).toEqual([]);
    expect(plan.total).toEqual(aud(1400));
  });

  it("splits across two when neither has it all, each line at the cheaper store, and names what nobody has", () => {
    const plan = splitList(
      [offer("a", 300, { 0: 200, 1: 400 }), offer("b", 0, { 1: 350, 2: 100 })],
      4
    );
    expect(
      plan.parts.map((part) => [
        part.storeId,
        part.lines.map((line) => line.index),
      ])
    ).toEqual([
      ["a", [0]],
      ["b", [1, 2]],
    ]);
    expect(plan.missing).toEqual([3]);
  });

  it("counts a small-order shortfall against a store", () => {
    const plan = splitList(
      [
        offer("a", 0, { 0: 100, 1: 100 }, 1000),
        offer("b", 0, { 0: 120, 1: 120 }),
      ],
      2
    );
    expect(plan.parts.map((part) => part.storeId)).toEqual(["b"]);
  });
});

describe("GR slots", () => {
  const slot = (
    slotId: string,
    start: string,
    end: string,
    fee = 0,
    available = true
  ): DeliverySlot => ({
    slotId,
    start: `2026-11-15T${start}:00+10:00`,
    end: `2026-11-15T${end}:00+10:00`,
    fee: aud(fee),
    available,
  });
  const now = Date.parse("2026-11-15T00:30:00+10:00");
  const taken = slot("c", "18:00", "19:00", 0, false);
  const evening = slot("d", "19:00", "20:00", 200);
  const slots = [
    slot("a", "08:00", "09:00", 500),
    slot("b", "09:00", "10:00"),
    taken,
    evening,
  ];

  it("picks the cheapest that fits, then the soonest, and never a taken or past slot", () => {
    const choice = pickSlot(slots, { day: "2026-11-15" }, now);
    expect(
      choice.kind === "chosen" && [
        choice.slot.slotId,
        choice.others.map((s) => s.slotId),
      ]
    ).toEqual(["b", ["d", "a"]]);
    expect(fits(taken, {}, now)).toBe(false);
    expect(
      pickSlot(slots, {}, Date.parse("2026-11-15T21:00:00+10:00"))
    ).toEqual({ kind: "none_open" });
  });

  it("holds to a fee cap and an evening window", () => {
    const choice = pickSlot(slots, { after: "17:00", maxFee: aud(100) }, now);
    expect(choice.kind).toBe("none_fit");
    const late = pickSlot(slots, { after: "17:00" }, now);
    expect(late.kind === "chosen" && late.slot.slotId).toBe("d");
    expect(slotWords(evening)).toBe("Sun 15 Nov, 19:00 to 20:00");
  });
});

describe("GR substitution rules", () => {
  const prefs = {
    rules: {
      milk: { mode: "specific" as const, replacement: "Lite Milk" },
      "it-9": { mode: "none" as const },
    },
  };

  it("finds a line's rule by id, then by a word of its name, else no swap", () => {
    expect(ruleFor(prefs, { itemId: "it-9", name: "Milk" })).toEqual({
      mode: "none",
    });
    expect(ruleFor(prefs, { itemId: "x", name: "Full Cream Milk" }).mode).toBe(
      "specific"
    );
    expect(ruleFor(prefs, { itemId: "x", name: "Buttermilk" })).toEqual({
      mode: "none",
    });
    expect(
      withRules(
        [{ itemId: "x", name: "Full Cream Milk", quantity: 1 }],
        prefs
      )[0]
    ).toMatchObject({
      substitution: "allow",
      note: "If out, only Lite Milk",
    });
  });

  it("accepts only the named replacement, and asks with no rules at all", () => {
    const proposal = {
      proposalId: "p",
      itemId: "x",
      originalName: "Full Cream Milk",
      originalPrice: aud(250),
      replacementId: "y",
      replacementName: "Lite Milk 2L",
      replacementPrice: aud(250),
      quantity: 1,
    };
    expect(judgeSwap(proposal, prefs)).toEqual({ verdict: "accept" });
    expect(
      judgeSwap({ ...proposal, replacementName: "Oat Milk" }, prefs)
    ).toEqual({ verdict: "reject", why: "not_the_named_one" });
    expect(judgeSwap(proposal, undefined)).toEqual({
      verdict: "ask",
      why: "no_rule",
    });
  });
});
