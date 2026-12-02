import { backtestDataset, type Dataset, type DatasetBacktest } from "../dataset/dataset";
import type { BacktestOptions } from "../engine/backtest";
import type { Strategy } from "../engine/strategy";

/**
 * The forward test: a committed rule, run only on days that began after its commitment.
 *
 * A backtest on days the author could see can be tuned until it looks good. A day that had not
 * started when the rule was committed cannot have been. Proof shows both, so the gap between
 * "tested" and "after the commitment" is the measure of how much of the result was fitting.
 */

/** Where each day falls against the commitment, by its UTC window. */
export function splitByCommitment<T extends { window: { from: string; to: string } }>(
  days: T[],
  committedAt: number,
): { before: T[]; after: T[]; during: T[] } {
  const before: T[] = [];
  const after: T[] = [];
  const during: T[] = [];
  for (const d of days) {
    const from = Date.parse(d.window.from) / 1000;
    const to = Date.parse(d.window.to) / 1000;
    if (from >= committedAt) after.push(d);
    else if (to <= committedAt) before.push(d);
    // The day the rule was committed counts as neither: part of it was already visible.
    else during.push(d);
  }
  return { before, after, during };
}

/** Several datasets as one: coins, launches and SOL prices together, counts added up. */
export function mergeDatasets(ds: Dataset[]): Dataset {
  if (ds.length === 0) throw new Error("No datasets to merge.");
  if (ds.length === 1) return ds[0] as Dataset;
  const sorted = [...ds].sort((a, b) =>
    a.universe.window.from.localeCompare(b.universe.window.from),
  );
  const first = sorted[0] as Dataset;
  const last = sorted[sorted.length - 1] as Dataset;
  const sum = (f: (d: Dataset) => number) => sorted.reduce((a, d) => a + f(d), 0);
  const size = sum((d) => d.universe.sample.size);
  const total = sum((d) => d.universe.total);
  const prices = new Map<number, number>();
  for (const d of sorted) for (const [t, p] of d.solUsd) prices.set(t, p);
  return {
    ...first,
    builtAt: sorted.map((d) => d.builtAt).sort()[sorted.length - 1] as string,
    universe: {
      ...first.universe,
      window: { from: first.universe.window.from, to: last.universe.window.to },
      total,
      mayhem: sum((d) => d.universe.mayhem),
      sample: {
        size,
        every: size ? Math.round((total - sum((d) => d.universe.mayhem)) / size) : 0,
        offset: 0,
      },
    },
    launches: sorted.flatMap((d) => d.launches),
    coins: sorted.flatMap((d) => d.coins),
    missing: sorted.flatMap((d) => d.missing),
    solUsd: [...prices.entries()].sort((a, b) => a[0] - b[0]),
    calls: { total: sum((d) => d.calls.total), cached: sum((d) => d.calls.cached) },
  };
}

export interface ForwardResult {
  /** On days that ended before the commitment: what the author could see. */
  before: DatasetBacktest | null;
  /** On days that began after it: out of sample. */
  after: DatasetBacktest | null;
  beforeDays: number;
  afterDays: number;
  /** Days the commitment fell inside, left out of both. */
  duringDays: number;
}

export function forwardTest(
  rule: Strategy,
  committedAt: number,
  days: Dataset[],
  options: Omit<BacktestOptions, "solUsd"> = {},
): ForwardResult {
  const split = splitByCommitment(
    days.map((d) => ({ window: d.universe.window, d })),
    committedAt,
  );
  const run = (xs: { d: Dataset }[]) =>
    xs.length ? backtestDataset(mergeDatasets(xs.map((x) => x.d)), rule, options) : null;
  return {
    before: run(split.before),
    after: run(split.after),
    beforeDays: split.before.length,
    afterDays: split.after.length,
    duringDays: split.during.length,
  };
}
