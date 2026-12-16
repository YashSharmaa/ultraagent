/**
 * Whether an AI judge is biased by language (the research round, item 7; arXiv 2607.14480 and
 * arXiv 2605.09702: judges read the same thing differently in different languages; decision SX9).
 * For each language against a reference (English), on labelled made-up rows: how often the judge
 * says yes to a real yes (the catch rate) and to a no (the false-yes rate), each with its exact
 * interval, the difference from the reference, and Fisher's exact test on each, with Benjamini and
 * Hochberg's correction over every language and both rates, so many small languages do not make a
 * finding out of chance. Pure.
 */
import { exactInterval } from "@core/telemetry/binomial";
import { benjaminiHochberg } from "../stats/paired";

interface JudgedRow {
  readonly language: string;
  readonly yes: boolean;
  /** What the judge said. */
  readonly saidYes: boolean;
}

function logFactorial(n: number) {
  let sum = 0;
  for (let k = 2; k <= n; k += 1) sum += Math.log(k);
  return sum;
}

/** Fisher's exact two-sided p for [[a, b], [c, d]]: the tables no likelier than this one. */
export function fisherExact(a: number, b: number, c: number, d: number) {
  const row1 = a + b;
  const row2 = c + d;
  const col1 = a + c;
  const n = row1 + row2;
  if (n === 0) return 1;
  const fixed =
    logFactorial(row1) +
    logFactorial(row2) +
    logFactorial(col1) +
    logFactorial(n - col1) -
    logFactorial(n);
  const probability = (x: number) =>
    Math.exp(
      fixed -
        logFactorial(x) -
        logFactorial(row1 - x) -
        logFactorial(col1 - x) -
        logFactorial(row2 - col1 + x)
    );
  const seen = probability(a);
  let p = 0;
  for (let x = Math.max(0, col1 - row2); x <= Math.min(row1, col1); x += 1) {
    const one = probability(x);
    if (one <= seen * (1 + 1e-7)) p += one;
  }
  return Math.min(1, p);
}

interface Rate {
  readonly hits: number;
  readonly of: number;
  readonly rate: number;
  readonly low: number;
  readonly high: number;
}

function rateOf(hits: number, of: number): Rate {
  const interval = exactInterval(hits, of, 0.95);
  return {
    hits,
    of,
    rate: of === 0 ? 0 : hits / of,
    low: interval.low,
    high: interval.high,
  };
}

interface LanguageBias {
  readonly language: string;
  readonly catchRate: Rate;
  readonly falseYes: Rate;
  readonly catchGap: number;
  readonly falseYesGap: number;
  readonly catchP: number;
  readonly falseYesP: number;
  /** Benjamini and Hochberg's adjusted p values. */
  readonly catchQ: number;
  readonly falseYesQ: number;
  /** A difference from the reference that holds at 5% after correction. */
  readonly biased: boolean;
}

export function languageBias(rows: readonly JudgedRow[], reference = "en") {
  const of = (language: string) => {
    const mine = rows.filter((row) => row.language === language);
    const real = mine.filter((row) => row.yes);
    const ordinary = mine.filter((row) => !row.yes);
    return {
      catchRate: rateOf(real.filter((row) => row.saidYes).length, real.length),
      falseYes: rateOf(
        ordinary.filter((row) => row.saidYes).length,
        ordinary.length
      ),
    };
  };
  const base = of(reference);
  const languages = [...new Set(rows.map((row) => row.language))]
    .filter((language) => language !== reference)
    .toSorted();
  const raw = languages.map((language) => {
    const mine = of(language);
    return {
      language,
      catchRate: mine.catchRate,
      falseYes: mine.falseYes,
      catchGap: mine.catchRate.rate - base.catchRate.rate,
      falseYesGap: mine.falseYes.rate - base.falseYes.rate,
      catchP:
        mine.catchRate.of === 0 || base.catchRate.of === 0
          ? 1
          : fisherExact(
              mine.catchRate.hits,
              mine.catchRate.of - mine.catchRate.hits,
              base.catchRate.hits,
              base.catchRate.of - base.catchRate.hits
            ),
      falseYesP:
        mine.falseYes.of === 0 || base.falseYes.of === 0
          ? 1
          : fisherExact(
              mine.falseYes.hits,
              mine.falseYes.of - mine.falseYes.hits,
              base.falseYes.hits,
              base.falseYes.of - base.falseYes.hits
            ),
    };
  });
  const adjusted = benjaminiHochberg(
    raw.flatMap((one) => [one.catchP, one.falseYesP])
  );
  const results: LanguageBias[] = raw.map((one, index) => {
    const catchQ = adjusted[2 * index] ?? 1;
    const falseYesQ = adjusted[2 * index + 1] ?? 1;
    return Object.assign(one, {
      catchQ,
      falseYesQ,
      biased: catchQ < 0.05 || falseYesQ < 0.05,
    });
  });
  return { reference, base, languages: results };
}
