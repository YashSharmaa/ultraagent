/**
 * A team kit on a hosted page (field round 2, B9; TMK7): the page's CSS variables from the kit's
 * roles, every ink at 4.5:1 and every series mark at 3:1 on its ground in both themes, even when
 * the kit's own colours would not read, and the kit's fonts first with the system ones behind.
 */
import { describe, expect, it } from "vitest";
import { contrast } from "@core/design/color";
import { brandCss } from "@core/pages/style";
import { fixtureFonts, fixtureScheme } from "@tests/helpers/brand-files";

function variables(block: string) {
  const found = new Map<string, string>();
  for (const match of block.matchAll(/--([a-z0-9-]+):#([0-9a-fA-F]{6})/gu)) {
    found.set(match[1] ?? "", (match[2] ?? "").toUpperCase());
  }
  return (name: string) => found.get(name) ?? "missing";
}

describe("a kit's page look", () => {
  it("keeps every ink and mark over its floor in light and dark, with a weak link colour", () => {
    const css = brandCss({
      colors: { ...fixtureScheme, hlink: "9AD8FF", accent2: "FFF3B0" },
      fonts: fixtureFonts,
    });
    const [light, dark] = css.split("@media (prefers-color-scheme:dark)");
    const day = variables(light ?? "");
    const night = variables(dark ?? "");
    expect(contrast(day("ink"), day("bg"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(day("accent"), day("bg"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(day("accent"), "FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(night("accent"), "1B1B1B")).toBeGreaterThanOrEqual(4.5);
    for (const series of ["s1", "s2", "s3", "s4"]) {
      expect(contrast(day(series), "FFFFFF")).toBeGreaterThanOrEqual(3);
      expect(contrast(night(series), "1B1B1B")).toBeGreaterThanOrEqual(3);
    }
    // The kit's own accent is used where it reads.
    expect(day("s1")).toBe(fixtureScheme.accent1);
  });

  it("sets the light grounds only outside dark mode, and the kit's fonts first", () => {
    const css = brandCss({ colors: fixtureScheme, fonts: fixtureFonts });
    expect(css).toContain(
      "@media not all and (prefers-color-scheme:dark){:root{--bg:#FFFFFF"
    );
    expect(css).toContain('body{font-family:"Lato",');
    expect(css).toContain('h1,h2,h3{font-family:"Playfair Display",');
  });
});
