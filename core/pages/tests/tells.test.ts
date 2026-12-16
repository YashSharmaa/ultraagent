/**
 * The hosted page's template tells are gone (field round 1, decision DLT10): no kicker or pill
 * badge above the title, no stripe pseudo-element down a side, no cream-and-serif default, and
 * every text ink at 4.5:1 or more on every ground, in the light theme and the dark.
 */
import { describe, expect, it } from "vitest";
import { contrast } from "@core/design/color";
import { pageCardHtml } from "../card";
import { pageHtml, pagePictureUnits } from "../render";
import { pageCss } from "../style";
import { pageCopy, samplePage, tinyPng } from "@tests/fixtures/pages/sample";

const brand = { name: "Zephyr", line: "Made by Zephyr, an AI agent" };
const words = { kind: "Comparison", checked: "Checked Nov 9, 2026" };

/** The markup before the first h1. */
function aboveTitle(html: string) {
  const body = html.slice(html.indexOf("<body"));
  return body.slice(0, body.indexOf("<h1"));
}

/** Every rule that draws a pseudo-element as a thin bar down a left side. */
function leftStripes(css: string) {
  return [...css.matchAll(/([^{}]*::?(?:before|after))\{([^}]*)\}/gu)].filter(
    ([, , body = ""]) => {
      const left = /(?:^|;)left:0(?:px)?(?:;|$)/u.test(body);
      const full = /top:0/u.test(body) && /bottom:0/u.test(body);
      const thin = /width:(?:[1-9]|1[0-2])px/u.test(body);
      return left && full && thin && /background/u.test(body);
    }
  );
}

describe("the page above its title", () => {
  const page = samplePage();
  const surfaces = {
    owner: pageHtml(page, { mode: "owner", copy: pageCopy }),
    shared: pageHtml(page, { mode: "shared", copy: pageCopy }),
    picture: pagePictureUnits(page, pageCopy)[0]?.html ?? "",
    card: pageCardHtml(page, words, brand),
    cardWithPicture: pageCardHtml(page, words, brand, { uri: tinyPng }),
  };

  it.each(Object.entries(surfaces))(
    "has no kicker or badge on the %s",
    (_, html) => {
      expect(html).toContain("<h1");
      const above = aboveTitle(html.includes("<body") ? html : `<body>${html}`);
      expect(
        above.match(/class="[^"]*\b(?:kicker|badge)\b/gu) ?? []
      ).toHaveLength(0);
    }
  );

  it("still says what kind of page it is and when it was checked, under the title", () => {
    const html = surfaces.owner;
    const after = html.slice(html.indexOf("</h1>"));
    expect(after.indexOf(pageCopy.kinds.comparison)).toBeGreaterThan(-1);
    expect(surfaces.card.slice(surfaces.card.indexOf("</h1>"))).toContain(
      "Comparison · Checked Nov 9, 2026"
    );
  });

  it("draws no stripe down a side, on the page or its card", () => {
    const cardCss = surfaces.card.slice(
      surfaces.card.indexOf("<style>"),
      surfaces.card.indexOf("</style>")
    );
    expect(leftStripes(pageCss)).toHaveLength(0);
    expect(leftStripes(cardCss)).toHaveLength(0);
    // The detector does find the stripe the card used to have.
    expect(
      leftStripes(
        '#card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:8px;background:#2a5bd7}'
      )
    ).toHaveLength(1);
  });

  it("has no cream-and-serif default", () => {
    expect(pageCss).not.toMatch(/ui-serif|Georgia|"Times New Roman"/u);
    expect(pageCss).not.toContain("#fbfaf7");
    expect(surfaces.card).not.toContain("#fbfaf7");
  });
});

/** The custom properties a theme block sets. */
function themeVars(block: string) {
  return new Map(
    [...block.matchAll(/--([a-z0-9-]+):(#[0-9a-f]{6})/giu)].map(
      ([, name = "", hex = ""]) => [name, hex.slice(1)]
    )
  );
}

describe("body text contrast on the page", () => {
  const light = themeVars(
    pageCss.slice(
      pageCss.indexOf(":root{"),
      pageCss.indexOf("@media (prefers-color-scheme:dark)")
    )
  );
  const darkBlock = pageCss.slice(
    pageCss.indexOf("@media (prefers-color-scheme:dark)")
  );
  const dark = new Map([
    ...light,
    ...themeVars(darkBlock.slice(0, darkBlock.indexOf("}}") + 2)),
  ]);
  const inks = ["ink", "ink2", "ink3", "accent"];
  const grounds = ["bg", "surface", "sunk", "pick", "tip", "note", "warn"];

  it.each([
    ["light", light],
    ["dark", dark],
  ] as const)(
    "is at least 4.5:1 for every ink on every ground in the %s theme",
    (_, theme) => {
      const missing = [...inks, ...grounds].filter((name) => !theme.has(name));
      expect(missing).toEqual([]);
      const low: string[] = [];
      for (const ink of inks) {
        for (const ground of grounds) {
          const a = theme.get(ink);
          const b = theme.get(ground);
          const ratio = contrast(a ?? "", b ?? "");
          if (ratio < 4.5) low.push(`${ink} on ${ground}: ${ratio.toFixed(2)}`);
        }
      }
      expect(low).toEqual([]);
    }
  );
});
