/**
 * The contact block (WS-32, decision HX186): hours, a map link and a WhatsApp order button, each
 * link built by our renderer from the block's data alone, to a map and to WhatsApp's own address and
 * nowhere else, with the number shown only where they asked for contact details on the page; and a
 * page from code may hold one, since it still names no page of its own.
 */
import { describe, expect, it } from "vitest";
import {
  checkCodePage,
  leftOffThePage,
  ownNumberMatcher,
} from "../../compute/code-page";
import { assemblePage } from "../assemble";
import { pageInputSchema } from "../model";
import { pageHtml } from "../render";
import { pageCopy } from "@tests/fixtures/pages/sample";

const bakery = (keep: boolean) =>
  pageInputSchema.parse({
    kind: "guide",
    title: "Sunrise Bakery",
    keep_contact_details: keep,
    sections: [
      {
        heading: "Find us",
        blocks: [
          {
            type: "contact",
            hours: ["Closed Monday", "Tuesday to Sunday, 9 am to 9 pm"],
            map: {
              address: "12, 4th Cross, Example Layout, Bengaluru",
              label: "Open in Maps",
            },
            whatsapp: {
              number: "+919876543210",
              message: "Hi! I'd like to order: ",
              label: "Order on WhatsApp",
            },
          },
        ],
      },
    ],
  });

const drawn = (keep: boolean, isOwnNumber?: (number: string) => boolean) =>
  pageHtml(
    assemblePage(bakery(keep), {
      checkedAt: 0,
      until: 1,
      madeBy: "m",
      seen: new Map(),
      leftOff: { email: "[email left off]", number: "[number left off]" },
      isOwnNumber,
    }),
    { mode: "owner", copy: pageCopy }
  );

describe("how to reach a place, on a page", () => {
  it("draws the hours, a map link and a WhatsApp order with its message filled in", () => {
    const html = drawn(true);
    expect(html).toContain("<li>Closed Monday</li>");
    expect(html).toContain(
      'href="https://maps.google.com/?q=12%2C%204th%20Cross%2C%20Example%20Layout%2C%20Bengaluru"'
    );
    expect(html).toContain(
      'href="https://wa.me/919876543210?text=Hi!%20I%27d%20like%20to%20order%3A"'
    );
    expect(html).toContain(">Order on WhatsApp</a>");
    expect(html).toMatch(/rel="noopener noreferrer nofollow"/u);
  });

  it("leaves the number off, button and all, where they did not ask for contact details on it", () => {
    const html = drawn(false);
    expect(html).not.toContain("wa.me");
    expect(html).not.toContain("9876543210");
    expect(html).toContain("maps.google.com");
  });

  it("takes no number that is not one, so no other address can ride in its place", () => {
    expect(() =>
      pageInputSchema.parse({
        title: "x",
        sections: [
          {
            heading: "y",
            blocks: [
              {
                type: "contact",
                whatsapp: {
                  number: "https://evil.example/",
                  message: "hi",
                  label: "Order",
                },
              },
            ],
          },
        ],
      })
    ).toThrow(/pattern/u);
  });

  it("keeps the order button of a page from code when its number is one they gave, and only then (XH3)", () => {
    const checked = checkCodePage({
      text: JSON.stringify(bakery(true)),
      title: "Sunrise Bakery",
    });
    if (!checked.ok) throw new Error("refused");
    // A page from code never asks for contact details in its words: only the button can carry one.
    expect(checked.page.keep_contact_details).toBe(false);
    const typed = ownNumberMatcher({
      verified: "+919800000001",
      words:
        "make a website for my bakery, orders on whatsapp at +91 98765 43210",
    });
    const theirsOnly = ownNumberMatcher({
      verified: "+919800000001",
      words: "make a website for my bakery",
    });
    const page = (isOwnNumber: (number: string) => boolean) =>
      pageHtml(
        assemblePage(checked.page, {
          checkedAt: 0,
          until: 1,
          madeBy: "m",
          seen: new Map(),
          leftOff: { email: "[email left off]", number: "[number left off]" },
          isOwnNumber,
        }),
        { mode: "owner", copy: pageCopy }
      );
    expect(page(typed)).toContain("https://wa.me/919876543210?text=");
    expect(leftOffThePage(checked.page, typed)).toEqual([]);
    // The number on their menu photo is not one they gave: the button goes, and the job is told.
    expect(page(theirsOnly)).not.toContain("wa.me");
    expect(leftOffThePage(checked.page, theirsOnly)).toEqual([
      expect.stringMatching(/order button was left out.*ask them/iu),
    ]);
  });

  it("matches a number they gave however they wrote it, and nothing shorter or different", () => {
    const own = ownNumberMatcher({
      verified: "+61412345678",
      words: "call 98765 43210 or (080) 2345-6789",
    });
    expect(own("+919876543210")).toBe(true);
    expect(own("+61412345678")).toBe(true);
    expect(own("+918023456789")).toBe(true);
    // A national writing with its trunk zero, against the international one.
    expect(
      ownNumberMatcher({ words: "it's 0412 345 678" })("+61412345678")
    ).toBe(true);
    expect(own("+919876543211")).toBe(false);
    expect(ownNumberMatcher({ words: "my pin is 1234" })("+911234")).toBe(
      false
    );
    expect(ownNumberMatcher({})("+919876543210")).toBe(false);
  });

  it("is a block a page from code may hold", () => {
    const checked = checkCodePage({
      text: JSON.stringify(bakery(true)),
      title: "Sunrise Bakery",
    });
    expect(checked.ok).toBe(true);
  });
});
