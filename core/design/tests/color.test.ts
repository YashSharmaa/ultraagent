/**
 * Brand colours brought into a readable range or refused with the reason (decision THM6).
 */
import { describe, expect, it } from "vitest";
import { clampBrandColor, contrast, normalHex } from "../color";
import { themes } from "../themes";

/** A small seeded generator, so the hundred inputs are the same on every run. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("colour arithmetic", () => {
  it("reads hex as a person writes it, and refuses what is not a colour", () => {
    expect(normalHex("#1e2761")).toBe("1E2761");
    expect(normalHex("abc")).toBe("AABBCC");
    expect(normalHex("navy")).toBeUndefined();
    expect(normalHex("#12345")).toBeUndefined();
  });

  it("matches WCAG's known ratios", () => {
    expect(contrast("000000", "FFFFFF")).toBeCloseTo(21, 5);
    expect(contrast("777777", "FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contrast("FFFFFF", "FFFFFF")).toBeCloseTo(1, 5);
  });
});

describe("a brand colour", () => {
  it("of 100 random inputs on light and dark grounds, every one reaches 4.5:1 or is refused with a reason", () => {
    const random = seeded(20_261_115);
    const grounds = [
      "FFFFFF",
      ...[...themes.values()].flatMap((theme) => [
        theme.colors.lt1,
        theme.colors.dk2,
      ]),
    ];
    const outs = Array.from({ length: 100 }, (_, index) => {
      const color = Math.floor(random() * 0x1_00_00_00)
        .toString(16)
        .padStart(6, "0");
      const ground = grounds[index % grounds.length] ?? "FFFFFF";
      return { ground, out: clampBrandColor({ color: `#${color}`, ground }) };
    });
    const reached = outs.flatMap(({ ground, out }) =>
      out.ok
        ? [{ ratio: contrast(out.color, ground), changed: out.changed }]
        : []
    );
    const reasons = outs.flatMap(({ out }) => (out.ok ? [] : [out.reason]));
    expect(reached.length + reasons.length).toBe(100);
    expect(reached.filter((each) => each.ratio < 4.5)).toEqual([]);
    expect(reasons.filter((reason) => reason.length <= 10)).toEqual([]);
    // Most brand colours are kept or moved, not refused: a clamp that refused everything would pass.
    expect(reached.length).toBeGreaterThanOrEqual(90);
    expect(reached.some((each) => each.changed)).toBe(true);
  });

  it("keeps the hue when it moves a colour, and refuses a ground no text can read on", () => {
    const out = clampBrandColor({ color: "FFD400", ground: "FFFFFF" });
    const moved = out.ok ? out.color : "";
    expect(out).toMatchObject({ ok: true, changed: true });
    // Still a yellow-brown: more red than blue.
    const value = Number.parseInt(moved, 16);
    expect((value >> 16) & 255).toBeGreaterThan(value & 255);
    const grey = clampBrandColor({
      color: "FF0000",
      ground: "767676",
      floor: 7,
    });
    expect(grey.ok).toBe(false);
    expect(grey.ok ? "" : grey.reason).toContain("No text colour");
    expect(
      clampBrandColor({ color: "brand blue", ground: "FFFFFF" })
    ).toMatchObject({
      ok: false,
    });
  });
});
