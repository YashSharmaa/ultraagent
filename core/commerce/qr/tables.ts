/**
 * The QR code's own tables (ISO/IEC 18004), for reading a payment QR a store's page shows
 * (decision FS9): where each version's alignment patterns sit, and how its codewords split into
 * error-correction blocks at each level. `decode.test.ts` checks every block table against the
 * codewords each version's layout holds, and reads Core Image's own codes. Pure data.
 */

export const errorLevels = ["L", "M", "Q", "H"] as const;
export type ErrorLevel = (typeof errorLevels)[number];

/** The level a code's format information names, by its two bits: 0 is M, 1 L, 2 H and 3 Q. */
export const levelOfBits = [
  "M",
  "L",
  "H",
  "Q",
] as const satisfies readonly ErrorLevel[];

/** Each version's alignment pattern centres, from version 2 on (version 1 has none). */
export const alignmentCentres: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

/** One level's blocks: the error codewords each block has, and its groups of blocks. */
export interface BlockLayout {
  readonly ecPerBlock: number;
  /** [how many blocks, data codewords in each], one or two groups. */
  readonly groups: readonly (readonly [number, number])[];
}

type Row = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/**
 * Per version, for L, M, Q and H in turn: error codewords a block, then two groups of [blocks,
 * data codewords] (a group of no blocks is 0, 0).
 */
const rows: readonly Row[] = [
  [7, 1, 19, 0, 0, 10, 1, 16, 0, 0, 13, 1, 13, 17, 1, 9],
  [10, 1, 34, 0, 0, 16, 1, 28, 0, 0, 22, 1, 22, 28, 1, 16],
  [15, 1, 55, 0, 0, 26, 1, 44, 0, 0, 18, 2, 17, 22, 2, 13],
  [20, 1, 80, 0, 0, 18, 2, 32, 0, 0, 26, 2, 24, 16, 4, 9],
  [26, 1, 108, 0, 0, 24, 2, 43, 0, 0, 18, 2, 15, 22, 2, 11],
  [18, 2, 68, 0, 0, 16, 4, 27, 0, 0, 24, 4, 19, 28, 4, 15],
  [20, 2, 78, 0, 0, 18, 4, 31, 0, 0, 18, 2, 14, 26, 4, 13],
  [24, 2, 97, 0, 0, 22, 2, 38, 2, 39, 22, 4, 18, 26, 4, 14],
  [30, 2, 116, 0, 0, 22, 3, 36, 2, 37, 20, 4, 16, 24, 4, 12],
  [18, 2, 68, 2, 69, 26, 4, 43, 1, 44, 24, 6, 19, 28, 6, 15],
  [20, 4, 81, 0, 0, 30, 1, 50, 4, 51, 28, 4, 22, 24, 3, 12],
  [24, 2, 92, 2, 93, 22, 6, 36, 2, 37, 26, 4, 20, 28, 7, 14],
  [26, 4, 107, 0, 0, 22, 8, 37, 1, 38, 24, 8, 20, 22, 12, 11],
  [30, 3, 115, 1, 116, 24, 4, 40, 5, 41, 20, 11, 16, 24, 11, 12],
  [22, 5, 87, 1, 88, 24, 5, 41, 5, 42, 30, 5, 24, 24, 11, 12],
  [24, 5, 98, 1, 99, 28, 7, 45, 3, 46, 24, 15, 19, 30, 3, 15],
  [28, 1, 107, 5, 108, 28, 10, 46, 1, 47, 28, 1, 22, 28, 2, 14],
  [30, 5, 120, 1, 121, 26, 9, 43, 4, 44, 28, 17, 22, 28, 2, 14],
  [28, 3, 113, 4, 114, 26, 3, 44, 11, 45, 26, 17, 21, 26, 9, 13],
  [28, 3, 107, 5, 108, 26, 3, 41, 13, 42, 30, 15, 24, 28, 15, 15],
  [28, 4, 116, 4, 117, 26, 17, 42, 0, 0, 28, 17, 22, 30, 19, 16],
  [28, 2, 111, 7, 112, 28, 17, 46, 0, 0, 30, 7, 24, 24, 34, 13],
  [30, 4, 121, 5, 122, 28, 4, 47, 14, 48, 30, 11, 24, 30, 16, 15],
  [30, 6, 117, 4, 118, 28, 6, 45, 14, 46, 30, 11, 24, 30, 30, 16],
  [26, 8, 106, 4, 107, 28, 8, 47, 13, 48, 30, 7, 24, 30, 22, 15],
  [28, 10, 114, 2, 115, 28, 19, 46, 4, 47, 28, 28, 22, 30, 33, 16],
  [30, 8, 122, 4, 123, 28, 22, 45, 3, 46, 30, 8, 23, 30, 12, 15],
  [30, 3, 117, 10, 118, 28, 3, 45, 23, 46, 30, 4, 24, 30, 11, 15],
  [30, 7, 116, 7, 117, 28, 21, 45, 7, 46, 30, 1, 23, 30, 19, 15],
  [30, 5, 115, 10, 116, 28, 19, 47, 10, 48, 30, 15, 24, 30, 23, 15],
  [30, 13, 115, 3, 116, 28, 2, 46, 29, 47, 30, 42, 24, 30, 23, 15],
  [30, 17, 115, 0, 0, 28, 10, 46, 23, 47, 30, 10, 24, 30, 19, 15],
  [30, 17, 115, 1, 116, 28, 14, 46, 21, 47, 30, 29, 24, 30, 11, 15],
  [30, 13, 115, 6, 116, 28, 14, 46, 23, 47, 30, 44, 24, 30, 59, 16],
  [30, 12, 121, 7, 122, 28, 12, 47, 26, 48, 30, 39, 24, 30, 22, 15],
  [30, 6, 121, 14, 122, 28, 6, 47, 34, 48, 30, 46, 24, 30, 2, 15],
  [30, 17, 122, 4, 123, 28, 29, 46, 14, 47, 30, 49, 24, 30, 24, 15],
  [30, 4, 122, 18, 123, 28, 13, 46, 32, 47, 30, 48, 24, 30, 42, 15],
  [30, 20, 117, 4, 118, 28, 40, 47, 7, 48, 30, 43, 24, 30, 10, 15],
  [30, 19, 118, 6, 119, 28, 18, 47, 31, 48, 30, 34, 24, 30, 20, 15],
];

/**
 * The second groups of Q and H, which the rows above leave out to stay one line each: [version,
 * level, blocks, data codewords]. Every one is a data codeword longer than its first group's.
 */
const secondGroups: readonly (readonly [number, ErrorLevel, number, number])[] =
  [
    [5, "Q", 2, 16],
    [5, "H", 2, 12],
    [7, "Q", 4, 15],
    [7, "H", 1, 14],
    [8, "Q", 2, 19],
    [8, "H", 2, 15],
    [9, "Q", 4, 17],
    [9, "H", 4, 13],
    [10, "Q", 2, 20],
    [10, "H", 2, 16],
    [11, "Q", 4, 23],
    [11, "H", 8, 13],
    [12, "Q", 6, 21],
    [12, "H", 4, 15],
    [13, "Q", 4, 21],
    [13, "H", 4, 12],
    [14, "Q", 5, 17],
    [14, "H", 5, 13],
    [15, "Q", 7, 25],
    [15, "H", 7, 13],
    [16, "Q", 2, 20],
    [16, "H", 13, 16],
    [17, "Q", 15, 23],
    [17, "H", 17, 15],
    [18, "Q", 1, 23],
    [18, "H", 19, 15],
    [19, "Q", 4, 22],
    [19, "H", 16, 14],
    [20, "Q", 5, 25],
    [20, "H", 10, 16],
    [21, "Q", 6, 23],
    [21, "H", 6, 17],
    [22, "Q", 16, 25],
    [23, "Q", 14, 25],
    [23, "H", 14, 16],
    [24, "Q", 16, 25],
    [24, "H", 2, 17],
    [25, "Q", 22, 25],
    [25, "H", 13, 16],
    [26, "Q", 6, 23],
    [26, "H", 4, 17],
    [27, "Q", 26, 24],
    [27, "H", 28, 16],
    [28, "Q", 31, 25],
    [28, "H", 31, 16],
    [29, "Q", 37, 24],
    [29, "H", 26, 16],
    [30, "Q", 25, 25],
    [30, "H", 25, 16],
    [31, "Q", 1, 25],
    [31, "H", 28, 16],
    [32, "Q", 35, 25],
    [32, "H", 35, 16],
    [33, "Q", 19, 25],
    [33, "H", 46, 16],
    [34, "Q", 7, 25],
    [34, "H", 1, 17],
    [35, "Q", 14, 25],
    [35, "H", 41, 16],
    [36, "Q", 10, 25],
    [36, "H", 64, 16],
    [37, "Q", 10, 25],
    [37, "H", 46, 16],
    [38, "Q", 14, 25],
    [38, "H", 32, 16],
    [39, "Q", 22, 25],
    [39, "H", 67, 16],
    [40, "Q", 34, 25],
    [40, "H", 61, 16],
  ];

/** A version's blocks at a level, or undefined for a version that is not 1 to 40. */
export function blocksOf(
  version: number,
  level: ErrorLevel
): BlockLayout | undefined {
  const row = rows[version - 1];
  if (row === undefined) return undefined;
  const at = errorLevels.indexOf(level);
  const groups: (readonly [number, number])[] = [];
  if (level === "L" || level === "M") {
    const base = at * 5;
    const [ec, count, data, count2, data2] = row.slice(base, base + 5);
    if (count) groups.push([count, data ?? 0]);
    if (count2) groups.push([count2, data2 ?? 0]);
    return { ecPerBlock: ec ?? 0, groups };
  }
  const base = 10 + (at - 2) * 3;
  const [ec, count, data] = row.slice(base, base + 3);
  if (count) groups.push([count, data ?? 0]);
  const second = secondGroups.find(
    ([which, of]) => which === version && of === level
  );
  if (second) groups.push([second[2], second[3]]);
  return { ecPerBlock: ec ?? 0, groups };
}
