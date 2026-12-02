import type { CoinHistory, VenueSeries } from "../engine/types";
import type { Coingecko } from "./client";
import { candleSeconds, PUMP_CURVE_DEX, PUMPSWAP_DEX, poolOhlcv, tokenPools } from "./onchain";

export const WSOL = "So11111111111111111111111111111111111111112";

/** What CrowLab's index knows about a launch at the moment it happened. */
export interface Launch {
  mint: string;
  symbol?: string;
  /** Unix seconds. */
  createdAt: number;
  deployerPriorLaunches?: number;
}

/** Coins left out of a test, counted and shown. Coins with no pool stay in (most never traded). */
export type Excluded = "not_sol_quoted";

export type LoadedCoin =
  | { ok: true; coin: CoinHistory }
  | { ok: false; mint: string; reason: Excluded };

/**
 * One coin's price history from Coingecko: its Pump curve pool, then the PumpSwap pool it
 * graduated into, as minute candles in SOL. A coin Coingecko has no candles for still comes back
 * (with empty series) so it is counted, not silently dropped.
 */
export async function loadCoinHistory(
  cg: Coingecko,
  launch: Launch,
  until: number,
): Promise<LoadedCoin> {
  const pools = (await tokenPools(cg, launch.mint)).filter((p) => p.baseToken === launch.mint);
  const curve = pools.find((p) => p.dex === PUMP_CURVE_DEX);
  const amm = pools
    .filter((p) => p.dex === PUMPSWAP_DEX)
    .sort(
      (a, b) =>
        (a.createdAt ?? Number.POSITIVE_INFINITY) - (b.createdAt ?? Number.POSITIVE_INFINITY),
    )[0];
  if ([curve, amm].some((p) => p && p.quoteToken !== WSOL))
    return { ok: false, mint: launch.mint, reason: "not_sol_quoted" };

  const res = candleSeconds("minute");
  const graduatedAt = amm?.createdAt ?? null;
  const series: VenueSeries[] = [];
  if (curve) {
    const to = Math.min(until, graduatedAt ?? until);
    const candles = await poolOhlcv(cg, curve.address, {
      timeframe: "minute",
      from: launch.createdAt,
      to,
      currency: "token",
    });
    series.push({
      venue: "curve",
      pool: curve.address,
      resolution: res,
      candles,
      source: "coingecko",
    });
  }
  if (amm && graduatedAt !== null && graduatedAt < until) {
    const candles = await poolOhlcv(cg, amm.address, {
      timeframe: "minute",
      from: graduatedAt,
      to: until,
      currency: "token",
    });
    series.push({ venue: "amm", pool: amm.address, resolution: res, candles, source: "coingecko" });
  }
  return {
    ok: true,
    coin: {
      mint: launch.mint,
      symbol: launch.symbol,
      createdAt: launch.createdAt,
      series,
      dataUntil: until,
      deployerPriorLaunches: launch.deployerPriorLaunches,
    },
  };
}
