/**
 * Proof, framed and grouped (CD3): the crop is the page's own focus mapped onto the capture, the
 * frame holds only a picture we encoded and our own words, and an album gets one caption.
 */
import { describe, expect, it } from "vitest";
import { toneOfName } from "@core/cards/palette";
import {
  albumCaption,
  cropOf,
  proofFrameHtml,
  proofName,
  siteInLine,
  stageOfName,
} from "@core/cards/proof";

const capture = "data:image/jpeg;base64,/9j/AAAA";
/** Our mark as `core/brand/mark.ts` makes it; `tests/brand` checks it comes from config. */
const mark = { name: "Zephyr", line: "Made by Zephyr, an AI agent" };

describe("the part that matters", () => {
  it("maps the page's box onto the capture's pixels, with a little room round it", () => {
    // The page was 1280 wide in view; the capture is 2560 wide, at twice its pixels.
    expect(
      cropOf({
        width: 2560,
        height: 1600,
        focus: { x: 40, y: 210, width: 1200, height: 300, viewportWidth: 1280 },
      })
    ).toEqual({ left: 68, top: 408, width: 2424, height: 624 });
  });

  it("shows the whole capture for a box too small, too large or absent", () => {
    const shot = { width: 1280, height: 800 };
    expect(cropOf(shot)).toBeUndefined();
    expect(
      cropOf({
        ...shot,
        focus: { x: 0, y: 0, width: 200, height: 60, viewportWidth: 1280 },
      })
    ).toBeUndefined();
    expect(
      cropOf({
        ...shot,
        focus: { x: 0, y: 0, width: 1280, height: 790, viewportWidth: 1280 },
      })
    ).toBeUndefined();
  });
});

describe("the frame", () => {
  const tone = toneOfName("vijaysales.com");

  it("names the site and the step, escaped, round a picture we encoded, with our mark", () => {
    const html =
      proofFrameHtml(
        { picture: capture, width: 1280, height: 800 },
        { site: `<b>shop</b>.example`, stage: "cart" },
        tone,
        mark
      ) ?? "";
    expect(html).toContain("&lt;b&gt;shop&lt;/b&gt;.example");
    expect(html).toContain('<span class="stage">Cart</span>');
    expect(html).toContain(`src="${capture}"`);
    expect(html).toContain(`default-src 'none'; img-src data:`);
    expect(html).toContain("Made by <b>Zephyr</b>, an AI agent");
  });

  it("is nothing round a picture anyone else serves", () => {
    expect(
      proofFrameHtml(
        { picture: "https://evil.example/cart.png", width: 1, height: 1 },
        { site: "shop.example", stage: "cart" },
        tone
      )
    ).toBeUndefined();
  });

  it("shows only the crop, clipped, with nothing of the page round it", () => {
    const html =
      proofFrameHtml(
        {
          picture: capture,
          width: 1280,
          height: 800,
          focus: {
            x: 900,
            y: 200,
            width: 360,
            height: 420,
            viewportWidth: 1280,
          },
        },
        { site: "shop.example", stage: "checkout" },
        tone
      ) ?? "";
    // The order summary, 372 x 432 with its room, drawn at the frame's width and clipped there.
    expect(html).toMatch(
      /<div class="clip" style="width:[\d.]+px;height:[\d.]+px">/u
    );
    expect(html).toMatch(/left:-[\d.]+px;top:-[\d.]+px/u);
  });
});

describe("an album's one caption", () => {
  it("says nothing was bought for carts and checkouts nothing has confirmed", () => {
    expect(
      albumCaption([
        {
          stage: "cart",
          line: "On vijaysales.com, the cart.\nNothing is confirmed yet.",
        },
        {
          stage: "checkout",
          line: "On tatacliq.com, the checkout page.\nNothing is confirmed yet.",
        },
      ])
    ).toBe("Nothing was bought; here are the carts.");
  });

  it("never says nothing was bought once a press has committed them", () => {
    expect(
      albumCaption([
        { stage: "cart", line: "On vijaysales.com, the cart." },
        {
          stage: "cart",
          line: "On tatacliq.com, the cart.\nNothing is confirmed yet.",
        },
      ])
    ).toBe("The carts on vijaysales.com and tatacliq.com.");
  });

  it("names the stores for product pages, and the step for anything else", () => {
    expect(
      albumCaption([
        {
          stage: "product",
          line: "The product page on decathlon.in, as my browser saw it.",
        },
        {
          stage: "product",
          line: "The product page on calineo.in, as my browser saw it.",
        },
      ])
    ).toBe(
      "The product pages on decathlon.in and calineo.in, as my browser saw them."
    );
    expect(
      albumCaption([
        {
          stage: "product",
          line: "The product page on decathlon.in, as my browser saw it.",
        },
        {
          stage: "payment",
          line: "On decathlon.in, the last step before payment, total ₹19,999.\nNothing is paid or confirmed yet.",
        },
      ])
    ).toBe(
      "On decathlon.in, the last step before payment, total ₹19,999.\nNothing is paid or confirmed yet."
    );
    expect(albumCaption([])).toBe("");
  });

  it("knows a kept picture's step by its name, ours and the browser's of before", () => {
    expect(proofName("cart", "image/jpeg")).toBe("proof-cart.jpg");
    expect(stageOfName("proof-checkout.png")).toBe("checkout");
    expect(stageOfName("page.png")).toBe("product");
    expect(stageOfName("proof-anything.png")).toBeUndefined();
    expect(stageOfName("photo.jpg")).toBeUndefined();
    expect(siteInLine("On Vijaysales.com, the cart.")).toBe("vijaysales.com");
  });
});
