import { ATTRIBUTION } from "../coingecko/attribution";
import type { CoingeckoPlan } from "../coingecko/client";
import type { Excluded, Launch } from "../coingecko/history";
import { type PricePoint, solUsdLookup } from "../coingecko/onchain";
import { type BacktestOptions, type BacktestResult, backtest } from "../engine/backtest";
import type { Strategy } from "../engine/strategy";
import type { Candle, CoinHistory, VenueSeries } from "../engine/types";

/**
 * A dataset is one sample of launches with each coin's Coingecko candles, saved once and tested
 * many times. Datasets hold Coingecko data, so they live in `data/` (git-ignored) or on the
 * server, never in a commit.
 */
export const DATASET_FORMAT = "crowlab-proof-dataset@1";

/** Where the coin list came from and how it was sampled. */
export interface Universe {
  source: string;
  window: { from: string; to: string };
  /** Launches in the window, before sampling. */
  total: number;
  /** Mayhem-mode launches in the window (a different curve), counted but not tested. */
  mayhem: number;
  sample: { size: number; every: number; offset: number };
  /** The index's first launch; deployer history before then is incomplete. */
  trackingSince: string | null;
}

/** A launch in the sample that has no history in the dataset, and why. */
export interface Missing {
  mint: string;
  reason: Excluded | "error";
  detail?: string;
}

export interface Dataset {
  format: typeof DATASET_FORMAT;
  builtAt: string;
  plan: CoingeckoPlan;
  universe: Universe;
  /** Every launch in the sample, whether or not it has candles. */
  launches: Launch[];
  /** Candles are loaded from launch to launch + this many hours (or the build time). */
  hoursPerCoin: number;
  coins: CoinHistory[];
  missing: Missing[];
  solUsd: PricePoint[];
  calls: { total: number; cached: number };
  attribution: string;
}

type PackedCandle = [number, number, number, number, number, number];
type PackedSeries = Omit<VenueSeries, "candles"> & { candles: PackedCandle[] };
type PackedCoin = Omit<CoinHistory, "series"> & { series: PackedSeries[] };
type PackedDataset = Omit<Dataset, "coins"> & { coins: PackedCoin[] };

const pack = (c: Candle): PackedCandle => [c.t, c.o, c.h, c.l, c.c, c.v];
const unpack = ([t, o, h, l, c, v]: PackedCandle): Candle => ({ t, o, h, l, c, v });

/** JSON with candles as arrays, which keeps a large dataset about a fifth smaller. */
export function encodeDataset(d: Dataset): string {
  const packed: PackedDataset = {
    ...d,
    coins: d.coins.map((coin) => ({
      ...coin,
      series: coin.series.map((s) => ({ ...s, candles: s.candles.map(pack) })),
    })),
  };
  return JSON.stringify(packed);
}

export function decodeDataset(text: string): Dataset {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Not a CrowLab Proof dataset: the file is not JSON.");
  }
  const d = raw as Partial<PackedDataset> | null;
  if (!d || d.format !== DATASET_FORMAT)
    throw new Error(
      `Not a CrowLab Proof dataset (expected format ${DATASET_FORMAT}, found ${String(d?.format)}).`,
    );
  if (!Array.isArray(d.coins) || !Array.isArray(d.launches) || !Array.isArray(d.solUsd))
    throw new Error("The dataset is incomplete: coins, launches or SOL prices are missing.");
  return {
    ...(d as PackedDataset),
    coins: d.coins.map((coin) => ({
      ...coin,
      series: coin.series.map((s) => ({ ...s, candles: s.candles.map(unpack) })),
    })),
  };
}

export interface Coverage {
  /** Launches in the window before sampling; the mayhem-mode ones; the rest, sampled from. */
  universe: number;
  mayhem: number;
  eligible: number;
  sampled: number;
  /** Sampled coins with at least one Coingecko candle. */
  withCandles: number;
  /** Sampled coins Coingecko has no candles for (most never traded after launch). */
  noCandles: number;
  /** Coins that reached PumpSwap. */
  graduated: number;
  /** Left out by rule (quoted in something other than SOL). */
  excluded: number;
  /** Failed to load; rebuild with --resume to retry them. */
  failed: number;
  /** Median minutes from launch to the first candle, coins with candles. */
  firstCandleDelayMedianMin: number | null;
  /** Share of sampled coins with candles, percent. */
  withCandlesPct: number;
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};

export function datasetCoverage(d: Dataset): Coverage {
  const delays: number[] = [];
  let withCandles = 0;
  let graduated = 0;
  for (const coin of d.coins) {
    const first = coin.series
      .flatMap((s) => (s.candles.length ? [(s.candles[0] as Candle).t] : []))
      .reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
    if (Number.isFinite(first)) {
      withCandles++;
      delays.push(Math.max(0, (first - coin.createdAt) / 60));
    }
    if (coin.series.some((s) => s.venue === "amm")) graduated++;
  }
  const sampled = d.launches.length;
  return {
    universe: d.universe.total,
    mayhem: d.universe.mayhem,
    eligible: d.universe.total - d.universe.mayhem,
    sampled,
    withCandles,
    noCandles: d.coins.length - withCandles,
    graduated,
    excluded: d.missing.filter((m) => m.reason !== "error").length,
    failed: d.missing.filter((m) => m.reason === "error").length,
    firstCandleDelayMedianMin: median(delays),
    withCandlesPct: sampled ? (withCandles / sampled) * 100 : 0,
  };
}

export type DatasetBacktest = BacktestResult & { coverage: Coverage };

/** Run a strategy over a dataset, with the dataset's own SOL prices. */
export function backtestDataset(
  d: Dataset,
  strategy: Strategy,
  options: Omit<BacktestOptions, "solUsd"> = {},
): DatasetBacktest {
  const result = backtest(d.coins, strategy, { ...options, solUsd: solUsdLookup(d.solUsd) });
  return { ...result, coverage: datasetCoverage(d) };
}

export const DATASET_ATTRIBUTION = `${ATTRIBUTION.onchain.text} (${ATTRIBUTION.onchain.href})`;
