/**
 * Exact binomial arithmetic: a tail, an exact interval, and the bound a run with no failures (or no
 * successes) supports. Worked in log space, so a set of a few thousand is still exact to the
 * precision a printed figure needs. Pure, with no state. One owner of the statistic: the evals'
 * printers read it through `evals/stats/binomial.ts` (EVAL-PRINTERS) and the speed certificate in
 * `slo.ts` reads it here (SPEED-CERT, decision SS1), so the two can never count a tail apart.
 */

/** Lanczos' coefficients for g = 7, accurate to about 15 digits over the range we use. */
const lanczos = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
] as const;

function logGamma(x: number): number {
  if (x < 0.5) {
    // Reflection, for completeness: no count here is below one half.
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const shifted = x - 1;
  let sum = lanczos[0];
  for (let index = 1; index < lanczos.length; index += 1) {
    sum += (lanczos[index] ?? 0) / (shifted + index);
  }
  const t = shifted + 7.5;
  return (
    0.5 * Math.log(2 * Math.PI) +
    (shifted + 0.5) * Math.log(t) -
    t +
    Math.log(sum)
  );
}

function logChoose(n: number, k: number) {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/** P(X = k) for X ~ Binomial(n, p). */
export function binomialPmf(k: number, n: number, p: number) {
  if (k < 0 || k > n) return 0;
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  // The two ends exactly, where the log-gamma's last digit would otherwise show.
  if (k === 0) return (1 - p) ** n;
  if (k === n) return p ** n;
  return Math.exp(
    logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p)
  );
}

/** P(X ≤ k), summed from the nearer end so a small tail keeps its digits. */
export function binomialCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  if (k < n * p) {
    let sum = 0;
    for (let index = 0; index <= k; index += 1) {
      sum += binomialPmf(index, n, p);
    }
    return Math.min(1, sum);
  }
  return Math.max(0, 1 - binomialAtLeast(k + 1, n, p));
}

/** P(X ≥ k). */
export function binomialAtLeast(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  if (k > n * p) {
    let sum = 0;
    for (let index = k; index <= n; index += 1) {
      sum += binomialPmf(index, n, p);
    }
    return Math.min(1, sum);
  }
  return Math.max(0, 1 - binomialCdf(k - 1, n, p));
}

/** The p at which a monotone tail crosses a level, by bisection on [0, 1]. */
function crossing(tail: (p: number) => number, level: number) {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 100; step += 1) {
    const middle = (low + high) / 2;
    // Every tail here falls as p rises, so a tail still above the level means p is too low.
    if (tail(middle) > level) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/**
 * Clopper and Pearson's exact interval (Biometrika 1934): never narrower than the truth allows,
 * which is what a claim about safety wants. Two-sided, at 95% unless told otherwise.
 */
export function exactInterval(k: number, n: number, confidence = 0.95) {
  if (n === 0) return { low: 0, high: 1 };
  const alpha = (1 - confidence) / 2;
  const low =
    k === 0 ? 0 : 1 - crossing((q) => binomialCdf(n - k, n, q), alpha);
  const high = k === n ? 1 : crossing((p) => binomialCdf(k, n, p), alpha);
  return { low, high };
}

/** The continued fraction behind the regularised incomplete beta (Lentz; Numerical Recipes 6.4). */
function betaFraction(a: number, b: number, x: number) {
  const tiny = 1e-300;
  const guard = (value: number) => (Math.abs(value) < tiny ? tiny : value);
  let c = 1;
  let d = 1 / guard(1 - ((a + b) * x) / (a + 1));
  let fraction = d;
  for (let m = 1; m <= 400; m += 1) {
    const twice = 2 * m;
    const even = (m * (b - m) * x) / ((a - 1 + twice) * (a + twice));
    d = 1 / guard(1 + even * d);
    c = guard(1 + even / c);
    fraction *= d * c;
    const odd = (-(a + m) * (a + b + m) * x) / ((a + twice) * (a + 1 + twice));
    d = 1 / guard(1 + odd * d);
    c = guard(1 + odd / c);
    const step = d * c;
    fraction *= step;
    if (Math.abs(step - 1) < 1e-15) break;
  }
  return fraction;
}

/** I_x(a, b), the regularised incomplete beta: the chance a Beta(a, b) value is under x. */
function incompleteBeta(a: number, b: number, x: number) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(
    logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x)
  );
  return x < (a + 1) / (a + b + 2)
    ? (front * betaFraction(a, b, x)) / a
    : 1 - (front * betaFraction(b, a, 1 - x)) / b;
}

/**
 * Clopper and Pearson's interval as `exactInterval` gives it, at chance `alpha` of missing in all,
 * read from the beta quantiles: `exactInterval` sums the binomial, which at a week of beta traffic
 * (10,000 turns) is millions of terms a look, and this is the same interval in a hundred steps
 * (BG4-A's two-sample bound reads it each minute; decision SQ3).
 */
export function exactIntervalAt(k: number, n: number, alpha: number) {
  if (n <= 0) return { low: 0, high: 1 };
  const hits = Math.min(n, Math.max(0, Math.round(k)));
  const quantile = (a: number, b: number, chance: number) =>
    crossing((x) => 1 - incompleteBeta(a, b, x), 1 - chance);
  return {
    low: hits === 0 ? 0 : quantile(hits, n - hits + 1, alpha / 2),
    high: hits === n ? 1 : quantile(hits + 1, n - hits, 1 - alpha / 2),
  };
}

/**
 * The exact one-sided bound a clean run supports: with n of n it is at least α^(1/n), and with
 * 0 of n at most 1 − α^(1/n). "3 of 3" is at least 36.8% at 95%, not "100%".
 */
export function cleanRunBound(n: number, alpha = 0.05) {
  return n === 0 ? 0 : alpha ** (1 / n);
}

/** The two-sided normal quantiles an interval here is drawn at. */
const twoSidedZ = { 0.9: 1.6448536269514722, 0.95: 1.959963984540054 } as const;

/**
 * Wilson's score interval, two-sided at 95% unless told 90%. Not what a rate is printed with (that
 * is `exactInterval`), but what Newcombe's paired interval is built from, as he defined it. A
 * one-sided 95% bound, as a non-inferiority gate wants, is one end of the 90% interval.
 */
export function wilsonInterval(
  k: number,
  n: number,
  confidence: keyof typeof twoSidedZ = 0.95
) {
  if (n === 0) return { low: 0, high: 1 };
  const z = twoSidedZ[confidence];
  const share = k / n;
  const denominator = 1 + z ** 2 / n;
  const centre = share + z ** 2 / (2 * n);
  const margin =
    z * Math.sqrt((share * (1 - share)) / n + z ** 2 / (4 * n ** 2));
  return {
    low: Math.max(0, (centre - margin) / denominator),
    high: Math.min(1, (centre + margin) / denominator),
  };
}
