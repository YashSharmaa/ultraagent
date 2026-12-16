/**
 * A shopping answer (decisions SH1, SH3): after the card and photos, one
 * bubble of why each pick with the fine print folded in, and one of the offer; and a card narrower
 * than what was read is sent back once to be widened from the pages already read. Made-up stores.
 */
import { describe, expect, it } from "vitest";
import { shoppingBubbles } from "@core/orchestration/fan-in";
import {
  cardIsNarrow,
  handBackAskedIds,
  sendBackFor,
} from "@core/orchestration/hand-back";
import { workerKinds } from "@core/orchestration/kinds";
import type { EvidenceItem, KeptOptions } from "@core/orchestration/report";
import { composeBubbles, composeSettled } from "@core/turn/style-guard";

const offer =
  "Want me to open the store and take it to the step before payment?";

describe("one bubble of why, one of the offer (SH1)", () => {
  const why =
    "1. Hamilton, top pick for its three height levels and lockable wheels.\n2. Malmo converts to a toddler bed.\n3. Sniglar is the simplest, solid beech.";
  const notes = [
    "Heads up: the store's shipping policy says free shipping only above ₹499, but the product page says free shipping.",
    "toys.example asked us to slow down, so I left it alone: https://toys.example/cots",
    "Couldn't confirm: delivery to Bangalore",
  ];

  it("folds the fine print, a refused store and a gap into the why, and ends on the offer", () => {
    const bubbles = composeSettled(
      shoppingBubbles({ why, notes, ending: offer })
    );
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]?.startsWith("1. Hamilton")).toBe(true);
    expect(bubbles[0]).toContain("Couldn't confirm: delivery to Bangalore.");
    // The why's three lines, the clauses up to the link, and the clause after it.
    expect(bubbles[0]?.split("\n")).toEqual([
      "1. Hamilton, top pick for its three height levels and lockable wheels.",
      "2. Malmo converts to a toddler bed.",
      "3. Sniglar is the simplest, solid beech.",
      "Heads up: the store's shipping policy says free shipping only above ₹499, but the product page says free shipping. toys.example asked us to slow down, so I left it alone: https://toys.example/cots",
      "Couldn't confirm: delivery to Bangalore.",
    ]);
    expect(bubbles[1]).toBe(offer);
  });

  it("is what the live run's five bubbles become", () => {
    // The same words through the packer, as they went before: five bubbles.
    const before = composeBubbles(
      [why, ...notes, "That doesn't cover everything you asked.", offer].join(
        "\n"
      ),
      "depth"
    ).bubbles;
    expect(before.length).toBeGreaterThan(2);
    expect(
      composeSettled(shoppingBubbles({ why, notes, ending: offer }))
    ).toHaveLength(2);
  });

  it("is one bubble with no ending, and never an empty one", () => {
    expect(shoppingBubbles({ why, notes: [] })).toEqual([why]);
    expect(
      shoppingBubbles({ why: "", notes: ["", " "], ending: offer })
    ).toEqual([offer]);
    expect(composeSettled(["**Hamilton** — the pick", "  "])).toEqual([
      "Hamilton, the pick",
    ]);
  });
});

const shopping = workerKinds.shopping.tools;

const page = (url: string, name: string): EvidenceItem => ({
  id: `e-${url}`,
  kind: "page",
  source: "web_fetch",
  url,
  text: `${name}\n₹12,999\nAdd to cart`,
});

function card(links: readonly string[]): EvidenceItem {
  const kept: KeptOptions = {
    heading: "Baby cots",
    vertical: "product",
    offers: links.map((link, at) => ({
      id: String(at),
      title: `Cot ${String(at)}`,
      supplier: new URL(link).hostname,
      price: { amountMinor: 1_299_900, currency: "INR" },
      link,
    })),
  };
  return {
    id: `card-${links.join()}`,
    kind: "options",
    source: "report_options",
    text: JSON.stringify(kept),
  };
}

describe("a card as wide as what was read (SH3)", () => {
  const a1 = "https://cots.example/products/hamilton";
  const a2 = "https://www.cots.example/products/malmo";
  const a3 = "https://cots.example/products/sniglar";
  const b1 = "https://cribs.example/p/dream";

  it("is narrow with picks from one store when another store's product page was read", () => {
    const read = [page(a1, "Hamilton"), page(a2, "Malmo"), page(b1, "Dream")];
    expect(cardIsNarrow([...read, card([a1, a2])])).toBe(true);
    expect(cardIsNarrow([...read, card([a1, a2, b1])])).toBe(false);
    // Only one store was read: two picks from it is all there is.
    expect(
      cardIsNarrow([page(a1, "Hamilton"), page(a2, "Malmo"), card([a1, a2])])
    ).toBe(false);
  });

  it("is narrow with fewer than three picks when three store pages or more were read", () => {
    const read = [page(a1, "Hamilton"), page(a3, "Sniglar"), page(b1, "Dream")];
    expect(cardIsNarrow([...read, card([a1, b1])])).toBe(true);
    expect(cardIsNarrow([...read, card([a1, a3, b1])])).toBe(false);
  });

  it("sends finish_task back once to widen it, and never again", () => {
    const read = [page(a1, "Hamilton"), page(a2, "Malmo"), page(b1, "Dream")];
    const room = {
      stepsUsed: 8,
      stepLimit: 14,
      spentMicros: 160_000,
      budgetMicros: 300_000,
    };
    const back = (evidence: EvidenceItem[], left = room) =>
      sendBackFor({
        kind: "shopping",
        granted: shopping,
        evidence,
        room: left,
      });
    expect(back([...read, card([a1, a2])])).toBe("wider");
    // On its last steps, or its last money, it is not asked to widen, only for the photo it owes:
    // the live run stopped on its limit.
    expect(back([...read, card([a1, a2])], { ...room, stepsUsed: 12 })).toBe(
      "photo"
    );
    expect(
      back([...read, card([a1, a2])], { ...room, spentMicros: 250_000 })
    ).toBe("photo");
    expect(
      sendBackFor({
        kind: "shopping",
        granted: shopping,
        evidence: [...read, card([a1, a2])],
      })
    ).toBe("photo");
    expect(
      back([
        ...read,
        card([a1, a2]),
        {
          id: handBackAskedIds.wider,
          kind: "tool_result",
          source: "finish_task",
          text: "sent back",
        },
      ])
    ).toBeUndefined();
  });
});
