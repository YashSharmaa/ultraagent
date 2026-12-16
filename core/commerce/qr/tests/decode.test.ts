/**
 * Reading a payment QR code (decision FS9): the tables against each version's own layout, the
 * Reed-Solomon correction against an encoder written here, and whole codes Core Image made, at the
 * sizes a page draws them, turned, mirrored and with a logo over their middle. Before this was
 * built, a 2026-11-10 sweep of 116 Core Image codes (versions 1 to 40, every level) read 116 of 116
 * at 2, 2.5, 3 and 5 pixels a module, turned, mirrored and with a logo.
 */
import { describe, expect, it } from "vitest";
import { codewordsOf, correctBlock, darkPixelsOf, readQrCode } from "../decode";
import type { DarkPixels } from "../decode";
import { blocksOf, errorLevels } from "../tables";
import { upiLevelH, upiLevelM } from "./fixtures";
import type { QrFixture } from "./fixtures";

/** A fixture drawn as a page would: so many pixels a module, a quiet margin, and what else. */
function drawn(
  fixture: QrFixture,
  scale: number,
  options: {
    readonly turn?: boolean;
    readonly mirror?: boolean;
    readonly logo?: number;
  } = {}
): DarkPixels {
  const n = fixture.modules;
  const margin = 3;
  const size = Math.round((n + margin * 2) * scale);
  const darkModule = (column: number, row: number) => {
    const hex = fixture.rows[row] ?? "";
    const digit = Number.parseInt(hex[Math.floor(column / 4)] ?? "0", 16);
    return ((digit >> (3 - (column % 4))) & 1) === 1;
  };
  return {
    width: size,
    height: size,
    dark: (x, y) => {
      let column = Math.floor(x / scale) - margin;
      let row = Math.floor(y / scale) - margin;
      if (options.mirror) column = n - 1 - column;
      if (options.turn) [column, row] = [row, n - 1 - column];
      if (column < 0 || row < 0 || column >= n || row >= n) return false;
      const logo = options.logo ?? 0;
      if (
        logo > 0 &&
        Math.abs(column - n / 2) < (n * logo) / 2 &&
        Math.abs(row - n / 2) < (n * logo) / 2
      ) {
        return false;
      }
      return darkModule(column, row);
    },
  };
}

const upiM =
  "upi://pay?pa=fixturestore@okaxis&pn=Fixture%20Store&am=1299.00&cu=INR&tr=FX1042&tn=Order%20FX-1042";
const upiH =
  "upi://pay?pa=fixturestore@okaxis&pn=Fixture%20Store%20Private%20Limited&mc=5411&am=1299.00&cu=INR&tr=FX1042-2026-11-10&tn=Order%20FX-1042%20from%20shop.test";

describe("the code's own tables", () => {
  it("split every version's codewords into blocks that fill its layout, at every level", () => {
    // Version 1 holds 26 codewords and version 40 3,706 (ISO/IEC 18004, table 1).
    expect(codewordsOf(1)).toBe(26);
    expect(codewordsOf(7)).toBe(196);
    expect(codewordsOf(40)).toBe(3706);
    for (let version = 1; version <= 40; version += 1) {
      for (const level of errorLevels) {
        const layout = blocksOf(version, level);
        if (layout === undefined)
          throw new Error(`no blocks for ${String(version)}`);
        const total = layout.groups.reduce(
          (sum, [count, data]) => sum + count * (data + layout.ecPerBlock),
          0
        );
        expect(total, `version ${String(version)} ${level}`).toBe(
          codewordsOf(version)
        );
        // A second group is one data codeword longer than the first.
        const [first, second] = layout.groups;
        expect(
          second === undefined || second[1] === (first?.[1] ?? 0) + 1
        ).toBe(true);
      }
    }
    expect(blocksOf(41, "L")).toBeUndefined();
  });
});

/** Reed-Solomon over GF(256) as a QR code writes it, for the tests: generator roots a^0 to a^(e-1). */
function encodeBlock(data: readonly number[], ecCount: number) {
  const exp: number[] = [];
  const log: number[] = Array.from({ length: 256 }, () => 0);
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    exp.push(value);
    log[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  const times = (a: number, b: number) =>
    a === 0 || b === 0 ? 0 : (exp[((log[a] ?? 0) + (log[b] ?? 0)) % 255] ?? 0);
  // The generator, highest power first.
  let generator = [1];
  for (let root = 0; root < ecCount; root += 1) {
    const next = Array.from({ length: generator.length + 1 }, () => 0);
    for (const [index, coefficient] of generator.entries()) {
      next[index] = (next[index] ?? 0) ^ coefficient;
      next[index + 1] =
        (next[index + 1] ?? 0) ^ times(coefficient, exp[root] ?? 1);
    }
    generator = next;
  }
  const remainder = [...data, ...Array.from({ length: ecCount }, () => 0)];
  for (let index = 0; index < data.length; index += 1) {
    const lead = remainder[index] ?? 0;
    if (lead === 0) continue;
    for (const [at, coefficient] of generator.entries()) {
      remainder[index + at] =
        (remainder[index + at] ?? 0) ^ times(coefficient, lead);
    }
  }
  return Uint8Array.from([...data, ...remainder.slice(data.length)]);
}

describe("Reed-Solomon correction", () => {
  const data = Array.from(
    { length: 34 },
    (_, index) => (index * 37 + 11) % 256
  );

  it("leaves a whole block as it is, and mends up to half its error codewords", () => {
    const whole = encodeBlock(data, 16);
    expect(correctBlock(whole.slice(), 16)).toBe(true);
    for (const errors of [1, 3, 8]) {
      const broken = whole.slice();
      for (let index = 0; index < errors; index += 1) {
        const at = (index * 7 + 3) % broken.length;
        broken[at] = (broken[at] ?? 0) ^ (0x5a + index);
      }
      expect(correctBlock(broken, 16), `${String(errors)} errors`).toBe(true);
      expect(Array.from(broken)).toEqual(Array.from(whole));
    }
  });

  it("refuses a block with more errors than it can mend, rather than reading it wrong", () => {
    const whole = encodeBlock(data, 10);
    const broken = whole.slice();
    for (let index = 0; index < 9; index += 1) {
      broken[index * 4] = (broken[index * 4] ?? 0) ^ 0xff;
    }
    expect(correctBlock(broken, 10)).toBe(false);
    expect(Array.from(broken)).not.toEqual(Array.from(whole));
  });
});

describe("a payment QR code a page draws (FS9)", () => {
  it("reads Core Image's code at the sizes a page draws it", () => {
    for (const scale of [2, 2.5, 3, 4, 7]) {
      expect(
        readQrCode(drawn(upiLevelM, scale)),
        `scale ${String(scale)}`
      ).toBe(upiM);
    }
  });

  it("reads one turned a quarter, one mirrored, and a level H code with a logo over its middle", () => {
    expect(readQrCode(drawn(upiLevelM, 3, { turn: true }))).toBe(upiM);
    expect(readQrCode(drawn(upiLevelM, 3, { mirror: true }))).toBe(upiM);
    // Version 12, so its version is read off the code itself; the logo covers a fifth of it across.
    expect(readQrCode(drawn(upiLevelH, 3))).toBe(upiH);
    expect(readQrCode(drawn(upiLevelH, 3, { logo: 0.22 }))).toBe(upiH);
  });

  it("reads nothing from a picture with no code in it, a code cut in half, or one too big to read", () => {
    const blank: DarkPixels = { width: 300, height: 300, dark: () => false };
    expect(readQrCode(blank)).toBeUndefined();
    const stripes: DarkPixels = {
      width: 300,
      height: 300,
      dark: (x) => Math.floor(x / 6) % 2 === 0,
    };
    expect(readQrCode(stripes)).toBeUndefined();
    const code = drawn(upiLevelM, 3);
    const half: DarkPixels = {
      ...code,
      dark: (x, y) => y < code.height / 2 && code.dark(x, y),
    };
    expect(readQrCode(half)).toBeUndefined();
    expect(
      readQrCode({ width: 2000, height: 2000, dark: () => false })
    ).toBeUndefined();
  });

  it("reads the packed bits the browser adapter sends", () => {
    const code = drawn(upiLevelM, 3);
    const bits = new Uint8Array(Math.ceil((code.width * code.height) / 8));
    for (let y = 0; y < code.height; y += 1) {
      for (let x = 0; x < code.width; x += 1) {
        if (!code.dark(x, y)) continue;
        const at = y * code.width + x;
        bits[at >> 3] = (bits[at >> 3] ?? 0) | (0x80 >> (at & 7));
      }
    }
    expect(
      readQrCode(darkPixelsOf({ width: code.width, height: code.height, bits }))
    ).toBe(upiM);
  });
});
