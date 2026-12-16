/**
 * Reading a QR code a store's payment page shows and nothing else (decision FS9): the browser
 * adapter hands over a picture of a square element as dark and light pixels, and this finds the
 * code's three finder patterns, samples its modules on the grid they set, reads its format and
 * version, unmasks it, corrects its codewords with Reed-Solomon (a payment code often carries a
 * logo over its middle), and reads its text. What it reads is the page's own and untrusted: a UPI
 * payment in it is handed over only once the market's rail reads its payee and amount and the
 * amount is the page's own total. A code drawn upright or turned, at any size, and its mirror; not a
 * photo in perspective, which is no page's. Pure.
 */
import { alignmentCentres, blocksOf, levelOfBits } from "./tables";
import type { ErrorLevel } from "./tables";

/** A picture as dark (1) and light (0) pixels, row by row from the top left. */
export interface DarkPixels {
  readonly width: number;
  readonly height: number;
  readonly dark: (x: number, y: number) => boolean;
}

/** Packed rows of bits, most significant first, as the adapter sends a picture. */
export function darkPixelsOf(input: {
  readonly width: number;
  readonly height: number;
  readonly bits: Uint8Array;
}): DarkPixels {
  const { width, height, bits } = input;
  return {
    width,
    height,
    dark: (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const at = y * width + x;
      return ((bits[at >> 3] ?? 0) & (0x80 >> (at & 7))) !== 0;
    },
  };
}

// Galois field arithmetic for Reed-Solomon, over GF(256) with QR's polynomial ------------------

/** GF(256) with QR's polynomial (0x11d), made for each block read: 512 entries, no shared state. */
function galoisField() {
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let value = 1;
  for (let index = 0; index < 255; index += 1) {
    exp[index] = value;
    log[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let index = 255; index < 512; index += 1) {
    exp[index] = exp[index - 255] ?? 0;
  }
  const power = (of: number) => exp[((of % 255) + 255) % 255] ?? 1;
  const multiply = (left: number, right: number) =>
    left === 0 || right === 0
      ? 0
      : (exp[(log[left] ?? 0) + (log[right] ?? 0)] ?? 0);
  const inverse = (of: number) => exp[255 - (log[of] ?? 0)] ?? 0;
  /** A polynomial (lowest power first) at x. */
  const evaluate = (poly: readonly number[], x: number) => {
    let result = 0;
    for (let index = poly.length - 1; index >= 0; index -= 1) {
      result = multiply(result, x) ^ (poly[index] ?? 0);
    }
    return result;
  };
  return { power, multiply, inverse, evaluate };
}

/**
 * One block's codewords corrected in place, its first the highest power: Berlekamp-Massey for
 * where the errors are, Chien's search to find them and Forney's formula for how much. False when
 * it holds more errors than its error codewords can mend, or they do not check out.
 */
export function correctBlock(codewords: Uint8Array, ecCount: number) {
  const { power, multiply, inverse, evaluate } = galoisField();
  const n = codewords.length;
  // r(x) with codewords[0] the coefficient of x^(n-1); its value at a^i is the i-th syndrome.
  const received = Array.from(codewords).toReversed();
  const syndromes = Array.from({ length: ecCount }, (_, index) =>
    evaluate(received, power(index))
  );
  if (syndromes.every((value) => value === 0)) return true;
  // Berlekamp-Massey: the error locator, lowest power first.
  let locator = [1];
  let before = [1];
  let length = 0;
  let shift = 1;
  let discrepancyBefore = 1;
  for (let step = 0; step < ecCount; step += 1) {
    let discrepancy = syndromes[step] ?? 0;
    for (let index = 1; index <= length; index += 1) {
      discrepancy ^= multiply(
        locator[index] ?? 0,
        syndromes[step - index] ?? 0
      );
    }
    if (discrepancy === 0) {
      shift += 1;
      continue;
    }
    const scale = multiply(discrepancy, inverse(discrepancyBefore));
    const next = [...locator];
    for (let index = 0; index < before.length; index += 1) {
      const at = index + shift;
      next[at] = (next[at] ?? 0) ^ multiply(scale, before[index] ?? 0);
    }
    if (2 * length <= step) {
      before = locator;
      length = step + 1 - length;
      discrepancyBefore = discrepancy;
      shift = 1;
    } else {
      shift += 1;
    }
    locator = next;
  }
  if (length * 2 > ecCount) return false;
  // Chien: an error at power p where the locator is zero at a^-p.
  const powers: number[] = [];
  for (let degree = 0; degree < n; degree += 1) {
    if (evaluate(locator, power(-degree)) === 0) powers.push(degree);
  }
  if (powers.length !== length) return false;
  // Forney, for consecutive roots from a^0: e = X * omega(1/X) / locator'(1/X).
  const omega: number[] = [];
  for (let index = 0; index < ecCount; index += 1) {
    let sum = 0;
    for (let at = 0; at <= index; at += 1) {
      sum ^= multiply(syndromes[at] ?? 0, locator[index - at] ?? 0);
    }
    omega.push(sum);
  }
  const derivative = locator.map((coefficient, index) =>
    index % 2 === 1 ? coefficient : 0
  );
  derivative.shift();
  for (const degree of powers) {
    const x = power(degree);
    const xInverse = inverse(x);
    const denominator = evaluate(derivative, xInverse);
    if (denominator === 0) return false;
    const magnitude = multiply(
      multiply(x, evaluate(omega, xInverse)),
      inverse(denominator)
    );
    const position = n - 1 - degree;
    codewords[position] = (codewords[position] ?? 0) ^ magnitude;
  }
  const check = Array.from(codewords).toReversed();
  return Array.from({ length: ecCount }, (_, index) =>
    evaluate(check, power(index))
  ).every((value) => value === 0);
}

// The code's own layout ----------------------------------------------------------------------

/** A BCH code's remainder, for the format (generator 0x537) and version (0x1f25) information. */
function bchRemainder(value: number, generator: number, bits: number) {
  let remainder = value << bits;
  const top = 31 - Math.clz32(generator);
  for (let bit = 31 - Math.clz32(remainder); bit >= top; bit -= 1) {
    if (remainder & (1 << bit)) remainder ^= generator << (bit - top);
  }
  return remainder;
}

const formatCodes: readonly { readonly data: number; readonly code: number }[] =
  Array.from({ length: 32 }, (_, data) => ({
    data,
    code: ((data << 10) | bchRemainder(data, 0x537, 10)) ^ 0x5412,
  }));
const versionCodes: readonly {
  readonly version: number;
  readonly code: number;
}[] = Array.from({ length: 34 }, (_, at) => ({
  version: at + 7,
  code: ((at + 7) << 12) | bchRemainder(at + 7, 0x1f25, 12),
}));

function bitsApart(left: number, right: number) {
  let diff = left ^ right;
  let count = 0;
  while (diff) {
    count += diff & 1;
    diff >>>= 1;
  }
  return count;
}

/** The nearest of a code's valid words, within three bits, or undefined. */
function nearest<T extends { readonly code: number }>(
  valid: readonly T[],
  read: readonly number[]
) {
  let best: T | undefined;
  let distance = 4;
  for (const word of valid) {
    for (const value of read) {
      const apart = bitsApart(word.code, value);
      if (apart < distance) {
        best = word;
        distance = apart;
      }
    }
  }
  return best;
}

/** A square grid of modules, row by row. */
interface Grid {
  readonly size: number;
  readonly at: (row: number, column: number) => boolean;
}

function versionOfSize(size: number) {
  return (size - 17) / 4;
}

/** Where the code's own patterns are, which hold no data: finders, timing, alignment, info. */
function functionModules(version: number) {
  const size = 17 + 4 * version;
  const taken = new Uint8Array(size * size);
  const take = (row: number, column: number, rows: number, columns: number) => {
    for (let y = row; y < row + rows; y += 1) {
      for (let x = column; x < column + columns; x += 1) {
        if (y >= 0 && x >= 0 && y < size && x < size) taken[y * size + x] = 1;
      }
    }
  };
  take(0, 0, 9, 9);
  take(0, size - 8, 9, 8);
  take(size - 8, 0, 8, 9);
  const centres = alignmentCentres[version - 1] ?? [];
  const last = centres.length - 1;
  for (const [across, row] of centres.entries()) {
    for (const [down, column] of centres.entries()) {
      const corner =
        (across === 0 && (down === 0 || down === last)) ||
        (across === last && down === 0);
      if (!corner) take(row - 2, column - 2, 5, 5);
    }
  }
  take(6, 9, 1, size - 17);
  take(9, 6, size - 17, 1);
  if (version >= 7) {
    take(0, size - 11, 6, 3);
    take(size - 11, 0, 3, 6);
  }
  return {
    size,
    taken: (row: number, column: number) => taken[row * size + column] === 1,
  };
}

/** How many codewords a version's data region holds, whole. */
export function codewordsOf(version: number) {
  const { size, taken } = functionModules(version);
  let modules = 0;
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      if (!taken(row, column)) modules += 1;
    }
  }
  return Math.floor(modules / 8);
}

const masks: readonly ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_row, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => ((row * column) % 2) + ((row * column) % 3) === 0,
  (row, column) => (((row * column) % 2) + ((row * column) % 3)) % 2 === 0,
  (row, column) => (((row + column) % 2) + ((row * column) % 3)) % 2 === 0,
];

/** One more bit on the end of what has been read. */
const push = (bit: boolean, into: number) => (into << 1) | (bit ? 1 : 0);

function readFormat(grid: Grid) {
  const { size, at } = grid;
  let first = 0;
  for (let column = 0; column <= 5; column += 1)
    first = push(at(8, column), first);
  first = push(at(8, 7), first);
  first = push(at(8, 8), first);
  first = push(at(7, 8), first);
  for (let row = 5; row >= 0; row -= 1) first = push(at(row, 8), first);
  let second = 0;
  for (let row = size - 1; row >= size - 7; row -= 1)
    second = push(at(row, 8), second);
  for (let column = size - 8; column < size; column += 1) {
    second = push(at(8, column), second);
  }
  const found = nearest(formatCodes, [first, second]);
  if (found === undefined) return undefined;
  const level = levelOfBits[(found.data >> 3) & 3];
  return level === undefined ? undefined : { level, mask: found.data & 7 };
}

function readVersionInfo(grid: Grid) {
  const { size, at } = grid;
  let topRight = 0;
  for (let row = 5; row >= 0; row -= 1) {
    for (let column = size - 9; column >= size - 11; column -= 1) {
      topRight = (topRight << 1) | (at(row, column) ? 1 : 0);
    }
  }
  let bottomLeft = 0;
  for (let column = 5; column >= 0; column -= 1) {
    for (let row = size - 9; row >= size - 11; row -= 1) {
      bottomLeft = (bottomLeft << 1) | (at(row, column) ? 1 : 0);
    }
  }
  return nearest(versionCodes, [topRight, bottomLeft])?.version;
}

/** The codewords in the order the code lays them, unmasked. */
function readCodewords(grid: Grid, version: number, mask: number) {
  const { size, taken } = functionModules(version);
  const masked = masks[mask] ?? (() => false);
  const total = codewordsOf(version);
  const out = new Uint8Array(total);
  let filled = 0;
  let current = 0;
  let bits = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let count = 0; count < size; count += 1) {
      const row = upward ? size - 1 - count : count;
      for (let side = 0; side < 2; side += 1) {
        const column = right - side;
        if (taken(row, column)) continue;
        current =
          (current << 1) |
          (grid.at(row, column) !== masked(row, column) ? 1 : 0);
        bits += 1;
        if (bits === 8) {
          if (filled < total) out[filled] = current;
          filled += 1;
          bits = 0;
          current = 0;
        }
      }
    }
    upward = !upward;
  }
  return filled >= total ? out : undefined;
}

/** The data codewords, block by block de-interleaved and corrected, in order. */
function dataOf(raw: Uint8Array, version: number, level: ErrorLevel) {
  const layout = blocksOf(version, level);
  if (layout === undefined) return undefined;
  const sizes = layout.groups.flatMap(([count, data]) =>
    Array.from({ length: count }, () => data)
  );
  const blocks = sizes.map((data) => new Uint8Array(data + layout.ecPerBlock));
  let offset = 0;
  const next = () => {
    const value = raw[offset] ?? 0;
    offset += 1;
    return value;
  };
  // The data codewords go round the blocks in turn, a longer block's last one after the rest,
  // then the error codewords round them all the same way.
  for (let index = 0; index < Math.max(...sizes); index += 1) {
    for (const [block, data] of sizes.entries()) {
      const into = blocks[block];
      if (into !== undefined && index < data) into[index] = next();
    }
  }
  for (let index = 0; index < layout.ecPerBlock; index += 1) {
    for (const [block, data] of sizes.entries()) {
      const into = blocks[block];
      if (into !== undefined) into[data + index] = next();
    }
  }
  const data: number[] = [];
  for (const [block, codewords] of blocks.entries()) {
    if (!correctBlock(codewords, layout.ecPerBlock)) return undefined;
    data.push(...codewords.slice(0, sizes[block] ?? 0));
  }
  return Uint8Array.from(data);
}

const alphanumerics = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

/** The text a code's data codewords hold: numeric, alphanumeric and byte segments, ECI skipped. */
function textOf(data: Uint8Array, version: number) {
  let position = 0;
  const read = (count: number) => {
    let value = 0;
    for (let index = 0; index < count; index += 1) {
      const byte = data[position >> 3] ?? 0;
      value = (value << 1) | ((byte >> (7 - (position & 7))) & 1);
      position += 1;
    }
    return value;
  };
  const left = () => data.length * 8 - position;
  const band = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  const countBits = {
    numeric: [10, 12, 14][band] ?? 14,
    alphanumeric: [9, 11, 13][band] ?? 13,
    byte: [8, 16, 16][band] ?? 16,
  };
  let text = "";
  const bytes: number[] = [];
  const flush = () => {
    if (bytes.length === 0) return;
    text += new TextDecoder("utf-8", { fatal: false }).decode(
      Uint8Array.from(bytes)
    );
    bytes.length = 0;
  };
  while (left() >= 4) {
    const mode = read(4);
    if (mode === 0) break;
    if (mode === 1) {
      flush();
      let count = read(countBits.numeric);
      while (count >= 3) {
        text += String(read(10)).padStart(3, "0");
        count -= 3;
      }
      if (count === 2) text += String(read(7)).padStart(2, "0");
      if (count === 1) text += String(read(4));
    } else if (mode === 2) {
      flush();
      let count = read(countBits.alphanumeric);
      while (count >= 2) {
        const pair = read(11);
        text += `${alphanumerics[Math.floor(pair / 45)] ?? ""}${alphanumerics[pair % 45] ?? ""}`;
        count -= 2;
      }
      if (count === 1) text += alphanumerics[read(6)] ?? "";
    } else if (mode === 4) {
      const count = read(countBits.byte);
      if (left() < count * 8) return undefined;
      for (let index = 0; index < count; index += 1) bytes.push(read(8));
    } else if (mode === 7) {
      const first = read(8);
      if ((first & 0xc0) === 0x80) read(8);
      else if ((first & 0xe0) === 0xc0) read(16);
    } else if (mode === 3) {
      read(16);
    } else if (mode === 5 || mode === 9) {
      if (mode === 9) read(8);
    } else {
      // Kanji and anything else: not a payment's.
      return undefined;
    }
  }
  flush();
  return text;
}

// Finding the code in the picture ------------------------------------------------------------

interface Finder {
  x: number;
  y: number;
  module: number;
  hits: number;
}

/** Five runs, dark light dark light dark, in the finder's 1:1:3:1:1. */
function finderRatio(runs: readonly number[]) {
  const total = runs.reduce((sum, run) => sum + run, 0);
  if (total < 7) return undefined;
  const unit = total / 7;
  const slack = unit * 0.6;
  const [a = 0, b = 0, c = 0, d = 0, e = 0] = runs;
  const ok =
    Math.abs(a - unit) < slack &&
    Math.abs(b - unit) < slack &&
    Math.abs(c - 3 * unit) < slack * 3 &&
    Math.abs(d - unit) < slack &&
    Math.abs(e - unit) < slack;
  return ok ? unit : undefined;
}

/** The finder's centre on a line through (x, y), along dx, dy, and its module size, or undefined. */
function centreAlong(
  picture: DarkPixels,
  x: number,
  y: number,
  dx: number,
  dy: number
) {
  const dark = (step: number) => picture.dark(x + dx * step, y + dy * step);
  if (!dark(0)) return undefined;
  const limit = Math.max(picture.width, picture.height);
  const runs = [0, 0, 0, 0, 0];
  let back = 0;
  // The centre's dark run, then outwards each way: light, dark.
  while (back < limit && dark(-back)) back += 1;
  let forward = 0;
  while (forward < limit && dark(forward)) forward += 1;
  runs[2] = back + forward - 1;
  let at = -back;
  for (const [index, wanted] of [
    [1, false],
    [0, true],
  ] as const) {
    let length = 0;
    while (length < limit && dark(at - length) === wanted) length += 1;
    runs[index] = length;
    at -= length;
  }
  at = forward;
  for (const [index, wanted] of [
    [3, false],
    [4, true],
  ] as const) {
    let length = 0;
    while (length < limit && dark(at + length) === wanted) length += 1;
    runs[index] = length;
    at += length;
  }
  const unit = finderRatio(runs);
  if (unit === undefined) return undefined;
  return { offset: (forward - back + 1) / 2 - 0.5, unit };
}

/**
 * Whether a whole 7 by 7 finder sits at a centre: its dark core three modules across, the light
 * ring round it and the dark ring outside, each module read at its middle. Data that only looks
 * like 1:1:3:1:1 along two lines, as a big code's middle often does, fails it.
 */
function wholeFinderAt(
  picture: DarkPixels,
  x: number,
  y: number,
  unit: number
) {
  let wrong = 0;
  for (let dy = -3; dy <= 3; dy += 1) {
    for (let dx = -3; dx <= 3; dx += 1) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      const wanted = ring !== 2;
      const seen = picture.dark(
        Math.round(x + dx * unit),
        Math.round(y + dy * unit)
      );
      if (seen !== wanted) wrong += 1;
    }
  }
  return wrong <= 2;
}

function findFinders(picture: DarkPixels) {
  const found: Finder[] = [];
  for (let y = 0; y < picture.height; y += 1) {
    const runs: { dark: boolean; start: number; length: number }[] = [];
    for (let x = 0; x < picture.width; x += 1) {
      const dark = picture.dark(x, y);
      const last = runs.at(-1);
      if (last?.dark === dark) last.length += 1;
      else runs.push({ dark, start: x, length: 1 });
    }
    for (let index = 0; index + 4 < runs.length; index += 1) {
      const five = runs.slice(index, index + 5);
      if (five[0]?.dark !== true) continue;
      const unit = finderRatio(five.map((run) => run.length));
      const middle = five[2];
      if (unit === undefined || middle === undefined) continue;
      const cx = Math.floor(middle.start + middle.length / 2);
      const down = centreAlong(picture, cx, y, 0, 1);
      if (down === undefined) continue;
      const cy = y + down.offset;
      const across = centreAlong(picture, cx, Math.round(cy), 1, 0);
      if (across === undefined) continue;
      const fx = cx + across.offset;
      const size = (unit + down.unit + across.unit) / 3;
      if (!wholeFinderAt(picture, fx, cy, size)) continue;
      const same = found.find(
        (finder) =>
          Math.abs(finder.x - fx) < size * 3 &&
          Math.abs(finder.y - cy) < size * 3
      );
      if (same) {
        same.x = (same.x * same.hits + fx) / (same.hits + 1);
        same.y = (same.y * same.hits + cy) / (same.hits + 1);
        same.module = (same.module * same.hits + size) / (same.hits + 1);
        same.hits += 1;
      } else {
        found.push({ x: fx, y: cy, module: size, hits: 1 });
      }
    }
  }
  return found;
}

const distance = (a: Finder, b: Finder) => Math.hypot(a.x - b.x, a.y - b.y);

/** The three finders, as top left, top right and bottom left, or undefined. */
function cornersOf(finders: readonly Finder[]) {
  const best = finders.toSorted((a, b) => b.hits - a.hits).slice(0, 10);
  let chosen: [Finder, Finder, Finder] | undefined;
  let score = Infinity;
  for (let i = 0; i < best.length; i += 1) {
    for (let j = i + 1; j < best.length; j += 1) {
      for (let k = j + 1; k < best.length; k += 1) {
        const [a, b, c] = [best[i], best[j], best[k]];
        if (a === undefined || b === undefined || c === undefined) continue;
        const units = [a.module, b.module, c.module];
        const spread = Math.max(...units) / Math.min(...units);
        if (spread > 1.5) continue;
        // The corner is the one whose two sides are the short, equal ones.
        const sides: [Finder, Finder, Finder, number][] = [
          [a, b, c, distance(b, c)],
          [b, a, c, distance(a, c)],
          [c, a, b, distance(a, b)],
        ];
        for (const [corner, one, two, opposite] of sides) {
          const first = distance(corner, one);
          const second = distance(corner, two);
          const off =
            Math.abs(first - second) / Math.max(first, second) +
            Math.abs(opposite - Math.hypot(first, second)) / opposite;
          if (off < 0.2 && off < score) {
            score = off;
            // Top right is the one a quarter turn clockwise from bottom left about the corner.
            const cross =
              (one.x - corner.x) * (two.y - corner.y) -
              (one.y - corner.y) * (two.x - corner.x);
            chosen = cross > 0 ? [corner, one, two] : [corner, two, one];
          }
        }
      }
    }
  }
  return chosen;
}

/** The grid of modules the three finders set, for a size, read at each module's centre. */
function sampleGrid(
  picture: DarkPixels,
  corners: readonly [Finder, Finder, Finder],
  size: number,
  mirrored: boolean
): Grid {
  const [topLeft, topRight, bottomLeft] = corners;
  const span = size - 7;
  const across = {
    x: (topRight.x - topLeft.x) / span,
    y: (topRight.y - topLeft.y) / span,
  };
  const down = {
    x: (bottomLeft.x - topLeft.x) / span,
    y: (bottomLeft.y - topLeft.y) / span,
  };
  const cells = new Uint8Array(size * size);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const u = column - 3;
      const v = row - 3;
      const x = topLeft.x + u * across.x + v * down.x;
      const y = topLeft.y + u * across.y + v * down.y;
      cells[row * size + column] = picture.dark(Math.round(x), Math.round(y))
        ? 1
        : 0;
    }
  }
  return {
    size,
    at: (row, column) =>
      cells[mirrored ? column * size + row : row * size + column] === 1,
  };
}

/** A grid's text, or undefined when it does not read as a whole, correct code. */
function readGrid(grid: Grid) {
  const version = versionOfSize(grid.size);
  if (!Number.isInteger(version) || version < 1 || version > 40)
    return undefined;
  const format = readFormat(grid);
  if (format === undefined) return undefined;
  const raw = readCodewords(grid, version, format.mask);
  if (raw === undefined) return undefined;
  const data = dataOf(raw, version, format.level);
  return data === undefined ? undefined : textOf(data, version);
}

/** The most pixels a picture may have, so a page cannot make this read for long. */
const mostPixels = 1_200_000;

/**
 * The text of the one QR code in a picture, or undefined when it holds none this can read whole.
 * Every codeword is checked by its error correction, so a misread is not handed on as text.
 */
export function readQrCode(picture: DarkPixels): string | undefined {
  if (
    picture.width < 21 ||
    picture.height < 21 ||
    picture.width * picture.height > mostPixels
  ) {
    return undefined;
  }
  const corners = cornersOf(findFinders(picture));
  if (corners === undefined) return undefined;
  const [topLeft, topRight, bottomLeft] = corners;
  const unit = (topLeft.module + topRight.module + bottomLeft.module) / 3;
  const across =
    (distance(topLeft, topRight) + distance(topLeft, bottomLeft)) / 2 / unit;
  let size = Math.round(across) + 7;
  // A code is 17 + 4n modules across: the nearest such size, then its neighbours.
  const remainder = (size - 17) % 4;
  size += remainder === 0 ? 0 : remainder <= 2 ? -remainder : 4 - remainder;
  const sizes = [size, size + 4, size - 4].filter(
    (candidate) => candidate >= 21 && candidate <= 177
  );
  for (const candidate of sizes) {
    for (const mirrored of [false, true]) {
      const grid = sampleGrid(picture, corners, candidate, mirrored);
      // From version 7 the code says its own version: sample again at that size if it differs.
      const said = candidate >= 45 ? readVersionInfo(grid) : undefined;
      const exact =
        said !== undefined && 17 + 4 * said !== candidate
          ? sampleGrid(picture, corners, 17 + 4 * said, mirrored)
          : grid;
      const text = readGrid(exact);
      if (text !== undefined) return text;
    }
  }
  return undefined;
}
