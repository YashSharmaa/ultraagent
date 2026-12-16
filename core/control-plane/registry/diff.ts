/**
 * A line diff of two wordings, for `pnpm ctl prompt diff` and `/ops/prompts/<id>`. The longest
 * common run of lines stays; the rest is shown taken out and put in. Promise lines are marked, so a
 * reader sees at once that none moved.
 */

export interface DiffLine {
  readonly op: "same" | "out" | "in";
  readonly line: string;
  readonly promise: boolean;
}

/** Wordings are short; a body over this many lines is compared as two blocks. */
const mostLines = 2000;

export function lineDiff(
  before: string,
  after: string,
  promise: readonly string[] = []
): readonly DiffLine[] {
  const left = before.split("\n");
  const right = after.split("\n");
  const marked = (line: string) => promise.some((text) => line.includes(text));
  if (left.length > mostLines || right.length > mostLines) {
    return [
      ...left.map((line) => ({
        op: "out" as const,
        line,
        promise: marked(line),
      })),
      ...right.map((line) => ({
        op: "in" as const,
        line,
        promise: marked(line),
      })),
    ];
  }
  // lengths[i][j]: the longest common run of left[i..] and right[j..].
  const lengths = Array.from({ length: left.length + 1 }, () =>
    Array.from<number>({ length: right.length + 1 }).fill(0)
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      const row = lengths[i];
      if (!row) continue;
      row[j] =
        left[i] === right[j]
          ? (lengths[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(lengths[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    const here = left[i];
    const there = right[j];
    if (here !== undefined && here === there) {
      lines.push({ op: "same", line: here, promise: marked(here) });
      i += 1;
      j += 1;
    } else if (
      here !== undefined &&
      (there === undefined ||
        (lengths[i + 1]?.[j] ?? 0) >= (lengths[i]?.[j + 1] ?? 0))
    ) {
      lines.push({ op: "out", line: here, promise: marked(here) });
      i += 1;
    } else if (there !== undefined) {
      lines.push({ op: "in", line: there, promise: marked(there) });
      j += 1;
    }
  }
  return lines;
}

/** The diff as text, `-`, `+` or a space before each line, and `!` where a promise line sits. */
export function diffText(lines: readonly DiffLine[]) {
  return lines
    .map(
      ({ op, line, promise }) =>
        `${op === "out" ? "-" : op === "in" ? "+" : " "}${promise ? "!" : " "}${line}`
    )
    .join("\n");
}
