/**
 * One plan's cards as one picture (decision SXS2-P3b-8): the parts' last cards stacked in the
 * plan's order on the cards' own ground, under the card's own policy, every card narrowed alike
 * where together they would pass the tallest a card may be. Made-up pictures only.
 */
import { describe, expect, it } from "vitest";
import { cardLimits } from "../limits";
import { planCardHtml, planCardName } from "../plan";

const picture = (height: number) => ({
  uri: "data:image/png;base64,iVBORw0KGgo=",
  width: cardLimits.card.widthPx * cardLimits.card.scale,
  height: height * cardLimits.card.scale,
});

describe("a plan's cards as one picture (SXS2-P3b-8)", () => {
  it("stacks two cards at the card's width, in their order, as a card of options", () => {
    const html = planCardHtml([picture(800), picture(600)]);
    expect(html).toContain('<div id="card">');
    expect(html).toContain("width:720px;height:800px");
    expect(html).toContain("width:720px;height:600px");
    expect(html?.indexOf("height:800px")).toBeLessThan(
      html?.indexOf("height:600px") ?? 0
    );
    expect(html).toContain("default-src 'none'");
    expect(planCardName.startsWith("options.")).toBe(true);
  });

  it("narrows every card alike where together they would be taller than a card may be", () => {
    const html = planCardHtml([picture(1800), picture(1800)]) ?? "";
    const heights = [...html.matchAll(/height:(\d+)px/gu)].map((match) =>
      Number(match[1])
    );
    expect(heights).toHaveLength(2);
    expect(
      heights.reduce((sum, height) => sum + height, 0)
    ).toBeLessThanOrEqual(cardLimits.card.maxHeightPx);
    expect(heights[0]).toBe(heights[1]);
  });

  it("draws nothing from one card alone or from a picture that is not one of ours", () => {
    expect(planCardHtml([picture(800)])).toBeUndefined();
    expect(
      planCardHtml([
        picture(800),
        { uri: "https://cards.example/a.png", width: 1440, height: 1600 },
      ])
    ).toBeUndefined();
  });
});
