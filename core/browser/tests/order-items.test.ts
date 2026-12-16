/**
 * The order a yes is for, bound and never named (decisions BW54, BW61): the order's own lines above
 * its total, read by code, compared whatever their case, spacing or order, and nothing made up where
 * the page shows none. No line is named to the person: code cannot tell an item from the other lines
 * a cart draws, so every line is bound instead, and a change to any of them asks again.
 */
import { describe, expect, it } from "vitest";
import {
  bindingOf,
  bindingText,
  fillCopy,
  orderBoundOf,
  orderWithValues,
} from "@core/browser/commit";

const at = { origin: "https://shop.example", name: "Pay now" };

const cart = (lines: readonly string[]) =>
  ["Shop", "Order summary", ...lines, "Total $39.00", "Pay now"].join("\n");

const totalled = (lines: readonly string[], total = "Total $39.00") =>
  ["Shop", ...lines, total, "Pay now"].join("\n");

describe("the order's lines, bound (BW54)", () => {
  it("binds the total's own line, before the word that says total", () => {
    expect(orderBoundOf("Your cart\nBlue kettle, total $39.00\nPay now")).toBe(
      JSON.stringify(["blue kettle"])
    );
  });

  it("binds every line above the total, wherever it sits: another item there is another order", () => {
    const page = cart([
      "Blue kettle",
      "$19.50",
      "Green mug",
      "Qty 1",
      "Tea $0.00",
    ]);
    expect(bindingOf(at, page).items).toBe(
      bindingOf(
        at,
        cart(["Green mug", "Qty 1", "Blue kettle", "$19.50", "Tea $0.00"])
      ).items
    );
    expect(bindingOf(at, page).items).not.toBe(
      bindingOf(
        at,
        cart(["Red kettle", "$19.50", "Green mug", "Qty 1", "Tea $0.00"])
      ).items
    );
  });

  it("leaves charges, stock notes and timers to the check's first part", () => {
    expect(
      orderBoundOf(
        cart([
          "Blue kettle $39.00",
          "Shipping $0.00",
          "Only 2 left",
          "Seats held for 9:59",
        ])
      )
    ).toBe(JSON.stringify(["blue kettle $39.00"]));
  });

  it("makes up nothing where the page shows no total, or no line above it", () => {
    expect(orderBoundOf("Blue kettle\n$39.00\nAdd to cart")).toBe("");
    expect(orderBoundOf("Total $39.00\nPay now")).toBe("");
    expect(bindingOf(at, "Total $39.00\nPay now").items).toBeUndefined();
  });

  it("a page with no order lines binds exactly what it bound before", () => {
    const page = "Total $39.00\nPay now";
    const binding = bindingOf(at, page);
    expect(bindingText(binding)).toBe(
      JSON.stringify([
        binding.origin,
        binding.name,
        binding.total,
        binding.facts,
      ])
    );
  });

  it("another item at the same total is another binding; a quantity changed is too", () => {
    const kettle = bindingOf(at, cart(["Blue kettle", "Qty 1", "$39.00"]));
    const mug = bindingOf(at, cart(["Green mug", "Qty 1", "$39.00"]));
    const two = bindingOf(at, cart(["Blue kettle", "Qty 2", "$39.00"]));
    // The amounts are the same, so the facts are: only the order tells them apart.
    expect(mug.facts).toBe(kettle.facts);
    expect(mug.items).not.toBe(kettle.items);
    expect(two.items).not.toBe(kettle.items);
    // The press once per task stays the binding's own (BW3): the order is bound by the check.
    expect(bindingText(mug)).toBe(bindingText(kettle));
  });

  it("a line added or taken out is another order", () => {
    const one = bindingOf(at, cart(["Blue kettle $39.00"]));
    const both = bindingOf(at, cart(["Blue kettle $39.00", "Free gift card"]));
    expect(both.items).not.toBe(one.items);
  });

  it("a harmless re-render keeps the order: space, case and the lines' order", () => {
    const first = cart(["Blue kettle $19.50", "Green mug $19.50"]);
    const again = cart(["GREEN MUG $19.50", "blue kettle $19.50 "]);
    expect(bindingOf(at, again).items).toBe(bindingOf(at, first).items);
  });
});

/**
 * Carts in the shapes real shops draw, the cold check's among them (BW61): whatever the lines are
 * (an item, a seller, a control, a policy, a line in another language), each is in the binding, so
 * a change to it is another order; none is ever said to the person as what is being bought.
 */
describe("every line of a cart is bound, whatever it is (BW61)", () => {
  const changes: readonly (readonly [
    string,
    readonly string[],
    string,
    string,
  ])[] = [
    [
      "the item above its price, a seller, two controls and a policy between",
      [
        "Your cart",
        "Blue kettle",
        "Sold by Kettle Co",
        "Remove",
        "Save for later",
        "Free returns",
        "$39.00",
      ],
      "Blue kettle",
      "Green mug",
    ],
    [
      "two items with a quantity stepper each",
      [
        "Your basket",
        "Blue kettle",
        "−",
        "1",
        "+",
        "$29.00",
        "Green mug",
        "−",
        "2",
        "+",
        "$10.00",
      ],
      "Green mug",
      "Gold watch",
    ],
    [
      "a plan and its period on lines of their own",
      ["Order summary", "Pro plan", "Billed monthly", "$12.00 / month"],
      "Pro plan",
      "Team plan",
    ],
    [
      "a ticket with its seat",
      [
        "Order summary",
        "The Show, 12 May",
        "General admission × 2",
        "Section B, Row F, Seats 11–12",
        "$160.00",
      ],
      "Seats 11–12",
      "Seats 13–14",
    ],
    [
      "a cart in German, its quantity on a line of its own",
      ["Warenkorb", "Blauer Wasserkocher", "Menge: 1", "39,00 €", "Entfernen"],
      "Menge: 1",
      "Menge: 2",
    ],
    [
      "an upsell's button with a price of its own",
      ["Your cart", "Blue kettle × 1", "Add gift wrap for $5.00", "$39.00"],
      "Blue kettle × 1",
      "Blue kettle × 2",
    ],
  ];
  for (const [cartDrawn, lines, from, to] of changes) {
    it(`${cartDrawn}: bound, and "${from}" changed to "${to}" is another order`, () => {
      const page = totalled(lines);
      expect(orderBoundOf(page)).not.toBe("");
      expect(bindingOf(at, page.replace(from, to)).items).not.toBe(
        bindingOf(at, page).items
      );
    });
  }
});

describe("an order bound over stand-ins, once their values replace them (WQ3, BW61)", () => {
  const review = (who: string) =>
    cart([
      `Guest: ${who}`,
      "Contact: " +
        (who === "Standin Placeholder"
          ? "stand-in@example.com"
          : "asha@example.com"),
      "Table for 2 $84.00",
    ]);
  const swaps = [
    { from: "Standin Placeholder", to: "Asha Rao" },
    { from: "stand-in@example.com", to: "asha@example.com" },
  ];
  it("reads as the order the page shows with their details in", () => {
    expect(
      orderWithValues(orderBoundOf(review("Standin Placeholder")), swaps)
    ).toBe(orderBoundOf(review("Asha Rao")));
  });
  it("another order, with their details in, is still another order", () => {
    expect(
      orderWithValues(orderBoundOf(review("Standin Placeholder")), swaps)
    ).not.toBe(
      orderBoundOf(review("Asha Rao").replace("Table for 2", "Table for 6"))
    );
  });
  it("a page with no order lines stays so", () => {
    expect(orderWithValues("", swaps)).toBe("");
  });
});

describe("a copy line's slots (BW54)", () => {
  it("fills its slots once, so page words that look like a slot stay as they are", () => {
    expect(
      fillCopy("{{site}} on {{page}}", {
        site: "{{page}} pay",
        page: "shop.example",
      })
    ).toBe("{{page}} pay on shop.example");
  });
});
