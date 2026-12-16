/**
 * A page watch's before-and-after card (XH4; WS-28): drawn only for a change that held, from words
 * a judge already cleaned, every one escaped, under our own policy, with no script and nothing
 * fetched; and its words for a reader that cannot see it.
 */
import { describe, expect, it } from "vitest";
import { changeCardHtml, changeCardOf, changeCardText } from "../change-card";
import { monitorTargetSchema } from "../model";

const target = monitorTargetSchema.parse({
  kind: "page",
  url: "https://pricing.example/pricing",
});
const brand = { name: "Agent", line: "Made by Agent, an AI" };

describe("a page change's before-and-after card", () => {
  it("is drawn for a change that held, never for a phrase showing up", () => {
    expect(
      changeCardOf(
        {
          kind: "page",
          how: "changed",
          before: "₹999 a month",
          after: "₹1,199 a month",
        },
        target
      )
    ).toEqual({
      site: "pricing.example",
      before: "₹999 a month",
      after: "₹1,199 a month",
    });
    expect(
      changeCardOf({ kind: "page", how: "appears", phrase: "In stock" }, target)
    ).toBeUndefined();
    expect(
      changeCardOf({ kind: "page", how: "changed" }, target)
    ).toBeUndefined();
  });

  it("shows what it said struck through and what it says now, every word escaped, under our policy", () => {
    const html = changeCardHtml(
      {
        site: "pricing.example",
        before: "Team <b>plan</b>",
        after: "Business & co",
        labels: { before: "Before", now: "Now" },
      },
      brand
    );
    expect(html).toContain(
      '<div class="row was"><b>Before</b><p>Team &lt;b&gt;plan&lt;/b&gt;</p></div>'
    );
    expect(html).toContain(
      '<div class="row now"><b>Now</b><p>Business &amp; co</p></div>'
    );
    expect(html).toContain("text-decoration:line-through");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script|https?:\/\//iu);
  });

  it("leaves out a side it has no words for, and says the rest for a reader", () => {
    const words = {
      site: "pricing.example",
      after: "Annual plans now include priority support.",
      labels: { before: "Before", now: "Now" },
    };
    expect(changeCardHtml(words, brand)).not.toContain('class="row was"');
    expect(changeCardText(words)).toBe(
      "pricing.example\nNow: Annual plans now include priority support."
    );
  });
});
