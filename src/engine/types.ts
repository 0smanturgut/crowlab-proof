/**
 * One OHLCV candle in the pool's quote token, as Coingecko returns it with `currency=token` for a
 * SOL-quoted pool: prices are SOL per whole token, volume is SOL.
 */
export interface Candle {
  /** Candle open time, unix seconds. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Traded volume in SOL. */
  v: number;
}

/** Where a coin trades: its Pump bonding curve, or the PumpSwap pool it graduates into. */
export type Venue = "curve" | "amm";

/** Where a candle series came from. Shown next to every result. */
export type DataSource = "coingecko" | "chain";

export interface VenueSeries {
  venue: Venue;
  /** Pool address on Solana (the curve account, or the PumpSwap pool). */
  pool: string;
  /** Candle length in seconds (60 for minute candles). */
  resolution: number;
  /** Ascending by `t`. Missing minutes simply have no candle (no trades). */
  candles: Candle[];
  source: DataSource;
}

/** Everything the engine knows about one coin. Facts here must be known at launch time. */
export interface CoinHistory {
  mint: string;
  symbol?: string;
  /** Launch time, unix seconds (block time of the create transaction). */
  createdAt: number;
  /** Curve first, then the AMM pool after graduation. Ascending, non-overlapping. */
  series: VenueSeries[];
  /** Candles were fetched up to this unix time; no candle after it means "not fetched". */
  dataUntil: number;
  /** How many coins the same deployer launched before this one (from CrowLab's index). */
  deployerPriorLaunches?: number;
}

/** SOL price in USD at a unix time (seconds). */
export type SolUsd = (t: number) => number;
