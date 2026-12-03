/**
 * How sure an average trade is. A handful of trades can average anything, and memecoin returns
 * are lopsided: most trades lose a little and a few win many times over, so a plain "± from the
 * bell curve" would be wrong on both sides. The backtest's range is a bootstrap instead, which
 * follows that shape: the same trades are drawn again, with replacement, a thousand times, and
 * the middle 95% of those averages is the range. The draws are seeded, so the same trades always
 * give the same range, on every machine.
 *
 * Comparing a live run with its backtest uses the usual two-sample range (Welch, normal
 * approximation) because the live side reports only its count, average and spread. It asks for
 * more trades on each side before it says anything.
 */

export interface Interval {
  lo: number;
  hi: number;
}

/** Fewer trades than this get no range: too few to tell a rule from luck. */
export const MIN_TRADES_FOR_RANGE = 10;

/** Each side needs this many trades before a live run is compared with its backtest. */
export const MIN_TRADES_TO_COMPARE = 30;

const Z95 = 1.959964;

/** mulberry32: small, fast and the same on every JavaScript engine. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The 95% bootstrap range of the average of `xs`, or null for fewer than MIN_TRADES_FOR_RANGE
 * values. Costs `resamples × xs.length` draws: about 5 ms for a thousand trades.
 */
export function meanInterval(xs: readonly number[], resamples = 1_000, seed = 1): Interval | null {
  const n = xs.length;
  if (n < MIN_TRADES_FOR_RANGE) return null;
  const next = seeded(seed);
  const means = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += xs[Math.floor(next() * n)] as number;
    means[b] = s / n;
  }
  means.sort();
  return {
    lo: means[Math.floor(0.025 * resamples)] as number,
    hi: means[Math.ceil(0.975 * resamples) - 1] as number,
  };
}

/** An average with what a comparison needs: how many values, and their spread. */
export interface Sample {
  n: number;
  mean: number;
  /** Sample standard deviation. */
  sd: number;
}

export function sampleOf(xs: readonly number[]): Sample {
  const n = xs.length;
  const mean = n ? xs.reduce((a, b) => a + b, 0) / n : 0;
  const ss = xs.reduce((a, x) => a + (x - mean) ** 2, 0);
  return { n, mean, sd: n > 1 ? Math.sqrt(ss / (n - 1)) : 0 };
}

/** A sample from a count, its average and its average square: what a SQL `avg` can give. */
export function sampleFromMoments(n: number, mean: number, meanSq: number): Sample {
  const variance = n > 1 ? (Math.max(0, meanSq - mean * mean) * n) / (n - 1) : 0;
  return { n, mean, sd: Math.sqrt(variance) };
}

/**
 * The 95% range of `b`'s average minus `a`'s, or null when either side has fewer than
 * MIN_TRADES_TO_COMPARE values.
 */
export function diffInterval(a: Sample, b: Sample): Interval | null {
  if (a.n < MIN_TRADES_TO_COMPARE || b.n < MIN_TRADES_TO_COMPARE) return null;
  const se = Math.sqrt((a.sd * a.sd) / a.n + (b.sd * b.sd) / b.n);
  const d = b.mean - a.mean;
  return { lo: d - Z95 * se, hi: d + Z95 * se };
}
