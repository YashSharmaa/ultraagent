/**
 * The figures on a page: amounts, dates, account and tax numbers, every token with a digit in it
 * (MX18). A misread word costs little; a misread figure is a wrong bill check or a wrong balance.
 * So OCR is scored by how many of a page's figures it read exactly, and two readings of one page
 * (a local OCR and a model's photo reading) can be held to each other the same way: a figure only
 * one of them has is a figure someone should look at.
 *
 * Grouping is not the figure: "1,63,183.38" and "163,183.38" are the same amount, so commas and
 * spaces inside a figure go before comparing. The rupee sign, "Rs." and "रु" are not figures.
 */

/** Every figure, normalised, in reading order, with repeats. */
export function figuresIn(text: string): readonly string[] {
  const out: string[] = [];
  for (const [token] of text
    .normalize("NFKC")
    .matchAll(/[\p{L}\p{N}](?:[\p{L}\p{N}./:-]|(?<=\p{N}),(?=\p{N}))*/gu)) {
    if (!/\p{N}/u.test(token)) continue;
    const plain = token
      .replaceAll(/(?<=\p{N}),(?=\p{N})/gu, "")
      .replace(/[.,:/-]+$/u, "")
      .toUpperCase();
    const digits = plain.replaceAll(/\D/gu, "");
    if (digits.length < 3) continue;
    out.push(plain);
  }
  return out;
}

/** How many of `truth`'s figures `reading` has, each counted as often as it occurs. */
export function figureRecall(truth: string, reading: string) {
  const wanted = figuresIn(truth);
  const have = new Map<string, number>();
  for (const figure of figuresIn(reading)) {
    have.set(figure, (have.get(figure) ?? 0) + 1);
  }
  let found = 0;
  const missed: string[] = [];
  for (const figure of wanted) {
    const left = have.get(figure) ?? 0;
    if (left > 0) {
      found += 1;
      have.set(figure, left - 1);
    } else missed.push(figure);
  }
  return { found, of: wanted.length, missed };
}
