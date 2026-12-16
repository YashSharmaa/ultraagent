/**
 * Making a QR code (ISO/IEC 18004), for the UPI payment an invoice carries (MY-03; decision MO6):
 * byte mode, error correction at M as UPI codes are printed, the smallest version that holds the
 * text, and the mask with the lowest penalty. The text is the market's own rail's link
 * (`PaymentsPort.handOffLink`), never built here, so NPCI's format still lives in its adapter
 * alone. `decode.ts` reads every code this makes in `qr.test.ts`, at several sizes. Pure.
 */
import { alignmentCentres, blocksOf } from "./tables";
import type { ErrorLevel } from "./tables";

/** A code's modules, row by row from the top left: true is dark. */
export interface QrModules {
  readonly version: number;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

/** The level's two bits in the format information: M is 0, L 1, H 2 and Q 3. */
const formatBitsOf: Readonly<Record<ErrorLevel, number>> = {
  M: 0,
  L: 1,
  H: 2,
  Q: 3,
};

/** GF(256) multiplication with QR's polynomial (0x11d), by Russian peasant multiplication. */
function multiply(left: number, right: number) {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = ((product << 1) ^ ((product >>> 7) * 0x11d)) & 0xff;
    product ^= ((right >>> bit) & 1) * left;
  }
  return product & 0xff;
}

/** The generator polynomial of this degree, highest power first and its leading 1 left out. */
function divisorOf(degree: number) {
  const result = Array.from({ length: degree }, () => 0);
  result[degree - 1] = 1;
  let root = 1;
  for (let step = 0; step < degree; step += 1) {
    for (let index = 0; index < degree; index += 1) {
      result[index] = multiply(result[index] ?? 0, root);
      if (index + 1 < degree)
        result[index] = (result[index] ?? 0) ^ (result[index + 1] ?? 0);
    }
    root = multiply(root, 0x02);
  }
  return result;
}

/** A block's error-correction codewords: the remainder of its data by the generator. */
function remainderOf(data: readonly number[], divisor: readonly number[]) {
  const result = Array.from({ length: divisor.length }, () => 0);
  for (const byte of data) {
    const factor = byte ^ (result[0] ?? 0);
    result.shift();
    result.push(0);
    for (let index = 0; index < result.length; index += 1) {
      result[index] =
        (result[index] ?? 0) ^ multiply(divisor[index] ?? 0, factor);
    }
  }
  return result;
}

/** The data codewords a version holds at a level. */
function dataCapacity(version: number, level: ErrorLevel) {
  const layout = blocksOf(version, level);
  if (!layout) return 0;
  return layout.groups.reduce((sum, [count, data]) => sum + count * data, 0);
}

/** Byte mode's character count is 8 bits up to version 9 and 16 from version 10. */
const countBitsOf = (version: number) => (version <= 9 ? 8 : 16);

/** The data codewords for these bytes at this version: mode, count, bytes, terminator, padding. */
function dataCodewords(bytes: Uint8Array, version: number, level: ErrorLevel) {
  const capacityBits = dataCapacity(version, level) * 8;
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit -= 1)
      bits.push((value >>> bit) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, countBitsOf(version));
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords: number[] = [];
  for (let at = 0; at < bits.length; at += 8) {
    let value = 0;
    for (let bit = 0; bit < 8; bit += 1)
      value = (value << 1) | (bits[at + bit] ?? 0);
    codewords.push(value);
  }
  for (
    let pad = 0xec;
    codewords.length < capacityBits / 8;
    pad ^= 0xec ^ 0x11
  ) {
    codewords.push(pad);
  }
  return codewords;
}

/** Every codeword in the order the code holds them: data interleaved by block, then their errors. */
function finalCodewords(
  data: readonly number[],
  version: number,
  level: ErrorLevel
) {
  const layout = blocksOf(version, level);
  if (!layout) throw new Error("No such version.");
  const divisor = divisorOf(layout.ecPerBlock);
  const blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  for (const [count, length] of layout.groups) {
    for (let block = 0; block < count; block += 1) {
      const slice = data.slice(at, at + length);
      at += length;
      blocks.push({ data: slice, ec: remainderOf(slice, divisor) });
    }
  }
  const longest = Math.max(...blocks.map((block) => block.data.length));
  const result: number[] = [];
  for (let index = 0; index < longest; index += 1) {
    for (const block of blocks) {
      if (index < block.data.length) result.push(block.data[index] ?? 0);
    }
  }
  for (let index = 0; index < layout.ecPerBlock; index += 1) {
    for (const block of blocks) result.push(block.ec[index] ?? 0);
  }
  return result;
}

/** One code under construction: its modules and which of them are function patterns. */
function grid(version: number) {
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const fixed = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const set = (x: number, y: number, dark: boolean) => {
    const row = modules[y];
    const mark = fixed[y];
    if (!row || !mark || x < 0 || x >= size) return;
    row[x] = dark;
    mark[x] = true;
  };
  return { size, modules, fixed, set };
}

type Grid = ReturnType<typeof grid>;

function drawFunctionPatterns(code: Grid, version: number) {
  const { size, set } = code;
  // Timing patterns.
  for (let index = 0; index < size; index += 1) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  // Finders, with their separators.
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) {
          set(x, y, distance !== 2 && distance !== 4);
        }
      }
    }
  }
  // Alignment patterns, except where a finder sits.
  const centres = alignmentCentres[version - 1] ?? [];
  const last = centres.length - 1;
  centres.forEach((cy, row) => {
    centres.forEach((cx, column) => {
      if (
        (row === 0 && column === 0) ||
        (row === 0 && column === last) ||
        (row === last && column === 0)
      ) {
        return;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });
  // The format areas are reserved now and drawn with the mask; the version areas from version 7.
  drawFormatBits(code, 0);
  if (version >= 7) {
    let remainder = version;
    for (let step = 0; step < 12; step += 1) {
      remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    }
    const bits = (version << 12) | remainder;
    for (let index = 0; index < 18; index += 1) {
      const dark = ((bits >>> index) & 1) === 1;
      const a = size - 11 + (index % 3);
      const b = Math.floor(index / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }
}

/** The format information: the level and the mask, BCH-coded, in both of its places. */
function drawFormatBits(code: Grid, mask: number, level: ErrorLevel = "M") {
  const { size, set } = code;
  const data = (formatBitsOf[level] << 3) | mask;
  let remainder = data;
  for (let step = 0; step < 10; step += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  }
  const bits = ((data << 10) | remainder) ^ 0x5412;
  const bit = (index: number) => ((bits >>> index) & 1) === 1;
  for (let index = 0; index <= 5; index += 1) set(8, index, bit(index));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let index = 9; index < 15; index += 1) set(14 - index, 8, bit(index));
  for (let index = 0; index < 8; index += 1)
    set(size - 1 - index, 8, bit(index));
  for (let index = 8; index < 15; index += 1)
    set(8, size - 15 + index, bit(index));
  set(8, size - 8, true);
}

/** The codewords' bits in the zigzag, upward and downward in column pairs from the right. */
function drawCodewords(code: Grid, codewords: readonly number[]) {
  const { size, modules, fixed } = code;
  let at = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let side = 0; side < 2; side += 1) {
        const x = right - side;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        const row = modules[y];
        if (!row || fixed[y]?.[x] === true) continue;
        if (at < codewords.length * 8) {
          row[x] = (((codewords[at >>> 3] ?? 0) >>> (7 - (at & 7))) & 1) === 1;
          at += 1;
        }
      }
    }
  }
}

const masks: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(code: Grid, mask: number) {
  const flip = masks[mask];
  if (!flip) return;
  code.modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (code.fixed[y]?.[x] !== true && flip(x, y)) row[x] = !dark;
    });
  });
}

/** The standard's penalty: long runs, 2x2 blocks, finder-like runs, and an unbalanced share of dark. */
function penaltyOf(modules: readonly (readonly boolean[])[]) {
  const size = modules.length;
  let score = 0;
  const lineAt = (index: number, vertical: boolean) =>
    Array.from({ length: size }, (_, at) =>
      vertical
        ? (modules[at]?.[index] ?? false)
        : (modules[index]?.[at] ?? false)
    );
  const finderLike = [true, false, true, true, true, false, true];
  for (let index = 0; index < size; index += 1) {
    for (const vertical of [false, true]) {
      const line = lineAt(index, vertical);
      let run = 1;
      for (let at = 1; at <= size; at += 1) {
        if (at < size && line[at] === line[at - 1]) {
          run += 1;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      for (let at = 0; at + 7 <= size; at += 1) {
        if (!finderLike.every((dark, offset) => line[at + offset] === dark))
          continue;
        const lightBefore = [1, 2, 3, 4].every(
          (back) => line[at - back] !== true
        );
        const lightAfter = [7, 8, 9, 10].every(
          (ahead) => line[at + ahead] !== true
        );
        if (lightBefore || lightAfter) score += 40;
      }
    }
  }
  for (let y = 0; y + 1 < size; y += 1) {
    for (let x = 0; x + 1 < size; x += 1) {
      const dark = modules[y]?.[x];
      if (
        modules[y]?.[x + 1] === dark &&
        modules[y + 1]?.[x] === dark &&
        modules[y + 1]?.[x + 1] === dark
      ) {
        score += 3;
      }
    }
  }
  const darkCount = modules.reduce(
    (sum, row) => sum + row.filter(Boolean).length,
    0
  );
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  return score + Math.max(0, k) * 10;
}

/**
 * The code for this text, at level M, or undefined when it is past what version 40 holds. The
 * same text always makes the same code.
 */
export function makeQrCode(
  text: string,
  level: ErrorLevel = "M"
): QrModules | undefined {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  for (; version <= 40; version += 1) {
    const needed = 4 + countBitsOf(version) + bytes.length * 8;
    if (needed <= dataCapacity(version, level) * 8) break;
  }
  if (version > 40) return undefined;
  const codewords = finalCodewords(
    dataCodewords(bytes, version, level),
    version,
    level
  );
  let best: { mask: number; score: number; modules: boolean[][] } | undefined;
  for (let mask = 0; mask < 8; mask += 1) {
    const code = grid(version);
    drawFunctionPatterns(code, version);
    drawCodewords(code, codewords);
    applyMask(code, mask);
    drawFormatBits(code, mask, level);
    const score = penaltyOf(code.modules);
    if (best === undefined || score < best.score) {
      best = { mask, score, modules: code.modules };
    }
  }
  if (!best) return undefined;
  return { version, size: 17 + version * 4, modules: best.modules };
}

/**
 * The code drawn as dark and light pixels, so many to a module with a quiet zone round it, as a
 * page would show it: what the reader in `decode.ts` takes.
 */
export function pixelsOfCode(code: QrModules, scale = 4, quiet = 4) {
  const side = (code.size + quiet * 2) * scale;
  return {
    width: side,
    height: side,
    dark: (x: number, y: number) => {
      const mx = Math.floor(x / scale) - quiet;
      const my = Math.floor(y / scale) - quiet;
      return code.modules[my]?.[mx] === true;
    },
  };
}
