/**
 * The world's page kit (face round, FCS3 to FCS7 and FCS20): its sRGB tokens are `app/styles/brand/world.css`'s
 * OKLCH values, light and dark, so the server-written pages and the React screens are one world;
 * the name it draws is today's `product.name` (a rename fails here until
 * `scripts/render-name-outline.py` runs again; it lives here, not in core, as it reads config); the text on each ground holds its contrast; and a
 * short page carries its heading safely, with nothing from another origin.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { nameOutline } from "@core/brand/name-outline";
import {
  markDrawing,
  worldColours,
  worldPageStyle,
  worldShortPage,
} from "@core/brand/page";
import { WorldFrame } from "@web/components/world/frame";

/** OKLCH to sRGB channels, 0 to 255 (Björn Ottosson's matrices, as CSS Color 4 gives them). */
function srgbOf(lightness: number, chroma: number, hue: number) {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3;
  const m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3;
  const s = (lightness - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3;
  const linear = [
    4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s,
    -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
    -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s,
  ];
  return linear.map((value) => {
    const clamped = Math.min(1, Math.max(0, value));
    const encoded =
      clamped <= 0.003_130_8
        ? 12.92 * clamped
        : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255);
  });
}

const channelsOf = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** Each `--name: oklch(l c h)` in one block of world.css. */
function oklchIn(block: string) {
  return new Map(
    [
      ...block.matchAll(
        /--([a-z-]+):\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)\);/gu
      ),
    ].map(([, name = "", l = "0", c = "0", h = "0"]) => [
      name,
      srgbOf(Number(l), Number(c), Number(h)),
    ])
  );
}

const css = readFileSync("app/styles/brand/world.css", "utf8");
const light = oklchIn(css.slice(css.indexOf(":root {"), css.indexOf("@media")));
const dark = oklchIn(
  css.slice(css.indexOf(':root[data-theme="dark"]'), css.lastIndexOf("@media"))
);

/** Kit name to world.css name. */
const sameAs = [
  ["ground", "ground"],
  ["sunk", "ground-sunk"],
  ["ink", "ink"],
  ["soft", "ink-soft"],
  ["action", "action"],
  ["press", "action-press"],
  ["on", "on-action"],
  ["orange", "orange"],
  ["focus", "focus"],
  ["glow", "glow"],
] as const;

function luminance(hex: string) {
  const [red = 0, green = 0, blue = 0] = channelsOf(hex).map((value) => {
    const unit = value / 255;
    return unit <= 0.040_45 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const contrast = (one: string, other: string) => {
  const [high = 0, low = 0] = [luminance(one), luminance(other)].toSorted(
    (first, second) => second - first
  );
  return (high + 0.05) / (low + 0.05);
};

describe("the world's page kit", () => {
  it("is world.css in sRGB, light and dark, to one step a channel", () => {
    for (const [scheme, values] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      for (const [kit, world] of sameAs) {
        const expected = values.get(world);
        expect(expected, `${scheme} ${world}`).toBeDefined();
        const actual = channelsOf(worldColours[scheme][kit]);
        actual.forEach((channel, at) => {
          expect(
            Math.abs(channel - (expected?.[at] ?? -9)),
            `${scheme} ${kit}`
          ).toBeLessThanOrEqual(1);
        });
      }
    }
  });

  it("holds its contrast: text 7:1 and quiet text 4.5:1 on the ground, the action's words 4.5:1", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colour = worldColours[scheme];
      expect(contrast(colour.ink, colour.ground)).toBeGreaterThanOrEqual(7);
      expect(contrast(colour.soft, colour.ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour.soft, colour.sunk)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour.on, colour.action)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour.on, colour.press)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps orange off the action, and the dusk glow neutral, never brown (FCF3, FCF4)", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colour = worldColours[scheme];
      expect(colour.action).not.toBe(colour.orange);
      expect(colour.press).not.toBe(colour.orange);
    }
    const glow = channelsOf(worldColours.dark.glow);
    expect(Math.max(...glow) - Math.min(...glow)).toBeLessThanOrEqual(6);
  });

  it("draws today's name, and the master mark every icon is made from", () => {
    expect(nameOutline.nameSha256).toBe(
      createHash("sha256").update(controlPlane.product.name).digest("hex")
    );
    expect(nameOutline.path.startsWith("M")).toBe(true);
    const mark = readFileSync("public/brand/mark.svg", "utf8");
    expect(mark).toContain(`d="${markDrawing.stroke}"`);
    expect(mark).toContain(
      `cx="${String(markDrawing.dot.cx)}" cy="${String(markDrawing.dot.cy)}" r="${String(markDrawing.dot.r)}"`
    );
  });

  it("gives reduced motion no travel, and asks nothing of another origin", () => {
    expect(worldPageStyle()).toContain(
      "@media (prefers-reduced-motion:reduce){:root{--move:200ms;--arrive:240ms;--stagger:0ms;--travel:0}}"
    );
    expect(worldPageStyle()).not.toMatch(/url\(|@import|https?:/u);
  });

  it("writes a short page with its heading made safe and nothing from another origin", () => {
    const page = worldShortPage({
      title: "Connect <Google>",
      heading: "Connect <Google>",
      body: "<p>Done.</p>",
      productName: controlPlane.product.name,
    });
    expect(page).toContain(
      '<h1 class="type-page-title rise r1">Connect &lt;Google&gt;</h1>'
    );
    expect(page).toContain("<p>Done.</p>");
    expect(page).toContain(controlPlane.product.name);
    expect(page).not.toMatch(/(?:src|href)="(?:https?:)?\/\//u);
  });
});

/** Every rule of a sheet whose selector matches, joined. */
const rulesOf = (sheet: string, selector: RegExp) =>
  [...sheet.matchAll(selector)].map(([rule]) => rule).join("\n");

describe("the quiet nav, given way to the dock (WEB-4, WD13)", () => {
  it("is on no React page that does not ask for it: a private page's mark still links nowhere", () => {
    const frame = renderToStaticMarkup(WorldFrame({ children: undefined }));
    expect(frame).not.toContain("<nav");
    expect(frame).not.toContain("<a ");
  });

  it("gives way to the dock on the memory page once it is confirmed (WD1), and neither shows while it waits for its code", () => {
    const page = readFileSync("app/memory/page.tsx", "utf8");
    const layout = readFileSync("app/memory/layout.tsx", "utf8");
    // The layout cannot know whether the code came back, so the page draws its own frame.
    expect(layout).not.toContain("<WorldFrame");
    const waiting = page.slice(
      page.indexOf("if (scope instanceof UnconfirmedError)"),
      page.indexOf("const result = resultSchema")
    );
    expect(waiting).toContain("<WorldFrame>");
    expect(waiting).not.toContain("nav=");
    expect(waiting).not.toContain("dock=");
    expect(page.slice(page.indexOf("const result = resultSchema"))).toContain(
      '<WorldFrame dock="elsewhere">'
    );
  });

  it("is drawn nowhere now: no short page or React frame carries one, and no rule styles one", () => {
    const short = worldShortPage({
      title: "t",
      heading: "h",
      body: "",
      productName: controlPlane.product.name,
    });
    expect(short).not.toContain("<nav");
    expect(rulesOf(worldPageStyle(), /\.nav[^{}]*\{[^}]*\}/gu)).toBe("");
    expect(
      rulesOf(
        readFileSync("app/styles/brand/world-app.css", "utf8"),
        /\.world-nav[^{}]*\{[^}]*\}/gu
      )
    ).toBe("");
    for (const file of [
      "web/components/world/frame.tsx",
      "core/brand/page.ts",
      "agent/lib/account/pages.ts",
    ]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/signedInNav|nav="/u);
    }
  });
});

describe("one left edge on every signed-in page (WEB-5)", () => {
  const app = readFileSync("app/styles/brand/world-app.css", "utf8");
  const ruleOf = (selector: string) => {
    const at = app.indexOf(`${selector} {`);
    return at < 0 ? "" : app.slice(at, app.indexOf("}", at));
  };

  it("pads the React pages' column by the gutter, as the short pages' frame does, and never centres it", () => {
    const column = ruleOf(".world > main.world-column");
    const wide = ruleOf(".world > main.world-wide");
    expect(column).toContain("var(--gutter)");
    expect(column).toContain("27rem");
    expect(wide).toContain("46rem");
    for (const rule of [column, wide]) {
      expect(rule).not.toMatch(/margin[^;]*auto/u);
    }
    // The short pages: the frame pads by the gutter, the column is 27rem and starts there.
    expect(worldPageStyle()).toContain("padding:1.25rem var(--gutter) 1.5rem");
    expect(worldPageStyle()).toContain(".column{width:100%;max-width:27rem}");
  });

  // The code page is the first screen a /memory or /vault link shows (the cold verifier's minor 3;
  // the web builder's open item): it stands on the same edge (the fix stage, UIV7).
  it("has no centred <main> on the memory page, the vault's form or the page waiting for its code", () => {
    const files = [
      "app/memory/page.tsx",
      "app/vault/confirm/code-view.tsx",
      ...readdirSync("app/vault/(form)", { recursive: true })
        .map(String)
        .filter((file) => file.endsWith(".tsx") && !file.includes("_tests"))
        .map((file) => `app/vault/(form)/${file}`),
    ];
    const centred = files.flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /<main\b[^>]*className="(?<classes>[^"]*)"/gu
        ),
      ]
        .filter(({ groups }) =>
          /\bmx-auto\b|\bjustify-center\b/u.test(groups?.classes ?? "")
        )
        .map(() => file)
    );
    expect(centred).toEqual([]);
    expect(readFileSync("app/memory/page.tsx", "utf8")).toMatch(
      /<main className="world-wide\b/u
    );
    expect(readFileSync("app/vault/(form)/page.tsx", "utf8")).toMatch(
      /<main className="world-wide\b/u
    );
    expect(readFileSync("app/vault/confirm/code-view.tsx", "utf8")).toMatch(
      /<main className="world-column\b/u
    );
  });
});

// DESIGN.md: "App card: no box. A row between hairlines", and glass on the sign-up card alone (the
// design review's finding 1; the fix stage, UIV9). The vault's four sections opened as bordered,
// rounded, shadowed cards with gaps; they are rows between hairlines now, flush to the column.
describe("the vault's sections (UIV9)", () => {
  const app = readFileSync("app/styles/brand/world-app.css", "utf8");
  const ruleOf = (selector: string) => {
    const at = app.indexOf(`${selector} {`);
    return at < 0 ? "" : app.slice(at, app.indexOf("}", at));
  };

  it("are rows between hairlines, never cards", () => {
    const section = readFileSync(
      "app/vault/(form)/_components/section.tsx",
      "utf8"
    );
    const page = readFileSync("app/vault/(form)/page.tsx", "utf8");
    expect(section).not.toContain('variant="surface"');
    expect(section).toContain('className="world-row"');
    expect(page).toContain('<div className="world-rows">');
    const row = ruleOf(".world .world-row");
    expect(row).toContain("border-bottom: 1px solid var(--line)");
    expect(row).toMatch(/border-radius:\s*0/u);
    expect(row).toMatch(/min-height:\s*(?:2\.75|[3-9](?:\.\d+)?)rem/u);
    expect(row).not.toMatch(/box-shadow:\s*(?!\s|none)/u);
    expect(ruleOf(".world .world-rows")).toContain(
      "border-top: 1px solid var(--line)"
    );
  });
});
