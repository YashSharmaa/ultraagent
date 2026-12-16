/**
 * Our name on every visual we make (decision VS3), from `product.name` alone: rename the product
 * in a copy of config and every card, page and caption says the new name, and none the old.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { aiImageLine, madeByLine, visualMark } from "@core/brand/mark";
import { linkCardHtml, linkCardOf } from "@core/cards/link-card";
import { cardModel, pickListText } from "@core/cards/options";
import { toneOfName } from "@core/cards/palette";
import { proofFrameHtml } from "@core/cards/proof";
import { optionsCardHtml } from "@core/cards/template";
import { optionsCardSvg } from "@core/commerce/options";
import { pageHtml } from "@core/pages/render";
import type { ControlPlane } from "@core/control-plane/types";
import { pageCopyOf } from "@agent/lib/pages/copy";
import { samplePage } from "@tests/fixtures/pages/sample";

/** The real config, with only the product's name changed. */
const renamed: ControlPlane = {
  ...controlPlane,
  product: { ...controlPlane.product, name: "Zephyr" },
};
const today = controlPlane.product.name;

describe("the mark's words", () => {
  it("say the product's name from config, and that an AI made it", () => {
    expect(madeByLine(renamed)).toBe("Made by Zephyr, an AI agent");
    expect(aiImageLine(renamed)).toBe("Picture made with AI by Zephyr");
    expect(madeByLine(controlPlane)).toBe(`Made by ${today}, an AI agent`);
  });

  it("keep a market's own label word for word, with our name beside it", () => {
    const kr = Object.entries(renamed.markets).find(
      ([, market]) => market.notices.outputLabel !== undefined
    );
    expect(kr).toBeDefined();
    const [id, market] = kr ?? ["", undefined];
    expect(madeByLine(renamed, id)).toBe(
      `${market?.notices.outputLabel ?? ""} · Zephyr`
    );
    // A market with none gets ours.
    expect(madeByLine(renamed, "us")).toBe("Made by Zephyr, an AI agent");
  });
});

const model = cardModel({
  kind: "product",
  heading: "Cabin suitcases",
  options: [
    {
      title: "Cabin Pro",
      supplier: "valisetta.example",
      price: { amountMinor: 1_499_900, currency: "INR" },
      link: "https://www.valisetta.example/products/cabin-pro?utm_source=x",
    },
    {
      title: "Cabin Lite",
      supplier: "valisetta.example",
      price: { amountMinor: 999_900, currency: "INR" },
      link: "https://www.valisetta.example/products/cabin-lite",
    },
  ],
});

describe("the mark on each visual", () => {
  it("is on the option card, small, with the name in bold", () => {
    const html = optionsCardHtml(
      model,
      new Map(),
      new Map(),
      visualMark(renamed)
    );
    expect(html).toContain(
      '<div class="brand"><i></i><span>Made by <b>Zephyr</b>, an AI agent</span></div>'
    );
    expect(html).not.toContain(today);
  });

  it("is on our link card and the frame round a proof (CD1, CD3), small, with the name in bold", () => {
    const card = linkCardOf({
      kind: "product",
      url: "https://www.valisetta.example/products/cabin-pro",
      name: "Cabin Pro",
      images: ["https://cdn.valisetta.example/cabin-pro.jpg"],
      logos: [],
    });
    const picture = "data:image/jpeg;base64,/9j/AAAA";
    const mark =
      '<div class="brand"><i></i><span>Made by <b>Zephyr</b>, an AI agent</span></div>';
    const link =
      card === undefined
        ? ""
        : (linkCardHtml(
            card,
            {
              photo: picture,
              photoWidth: 800,
              photoHeight: 800,
              tone: toneOfName("valisetta.example"),
            },
            visualMark(renamed)
          ) ?? "");
    const proof =
      proofFrameHtml(
        { picture, width: 1280, height: 800 },
        { site: "valisetta.example", stage: "cart" },
        toneOfName("valisetta.example"),
        visualMark(renamed)
      ) ?? "";
    for (const html of [link, proof]) {
      expect(html).toContain(mark);
      expect(html).not.toContain(today);
    }
  });

  it("is on the plain card of before", () => {
    const svg = optionsCardSvg(
      {
        heading: "Cabin suitcases",
        partial: false,
        offers: [
          {
            id: "1",
            vertical: "product",
            title: "Cabin Pro",
            supplier: "valisetta.example",
            price: { amountMinor: 1_499_900, currency: "INR" },
            completion: "link",
          },
        ],
      },
      visualMark(renamed)
    );
    expect(svg).toContain("Made by Zephyr, an AI agent");
    expect(svg).not.toContain(today);
  });

  it("is on a hosted page's foot and in its link preview, on both views", () => {
    // The page as the tool keeps it, with the foot `fileLabel` gives it, drawn with config's copy.
    const page = { ...samplePage(), madeBy: madeByLine(renamed) };
    for (const mode of ["owner", "shared"] as const) {
      const html = pageHtml(page, { mode, copy: pageCopyOf(renamed) });
      expect(html).toContain(
        '<p class="madeby">Made by Zephyr, an AI agent</p>'
      );
      expect(html).toContain('<meta property="og:site_name" content="Zephyr">');
      expect(html).not.toContain(today);
    }
  });

  it("is under a picture a model drew, as made with AI", () => {
    expect(aiImageLine(renamed)).toMatch(/made with AI by Zephyr$/u);
  });
});

describe("every product a card names carries its link", () => {
  it("puts each link under its line, with trackers off", () => {
    expect(pickListText(model)).toBe(
      [
        "1. Cabin Pro · ₹14,999 · valisetta.example",
        "https://www.valisetta.example/products/cabin-pro",
        "2. Cabin Lite · ₹9,999 · valisetta.example (cheapest)",
        "https://www.valisetta.example/products/cabin-lite",
      ].join("\n")
    );
  });

  it("leaves off a link that opens no one option: a front page, or one every row shares", () => {
    const read = cardModel({
      kind: "product",
      heading: "Cabin Pro search results",
      options: [
        { title: "Cabin Pro", link: "https://valisetta.example/" },
        {
          title: "Em Cabin Pro",
          link: "https://valisetta.example/search?q=cabin",
        },
        {
          title: "Transit Cabin Pro",
          link: "https://valisetta.example/search?q=cabin",
        },
      ],
    });
    expect(pickListText(read)).toBe(
      ["1. Cabin Pro", "2. Em Cabin Pro", "3. Transit Cabin Pro"].join("\n")
    );
  });

  it("drops every link rather than cut one, when they would not fit", () => {
    const long = `https://www.valisetta.example/products/${"x".repeat(250)}`;
    const crowded = cardModel({
      kind: "product",
      heading: "Many",
      options: Array.from({ length: 6 }, (_, at) => ({
        title: `Bag ${String(at + 1)}`,
        link: `${long}${String(at)}`,
      })),
    });
    const text = pickListText(crowded);
    expect(text).not.toContain("https://");
    expect(text.split("\n")).toHaveLength(6);
  });
});
