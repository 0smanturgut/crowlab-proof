import type { Candle } from "../engine/types";
import type { Coingecko } from "./client";

export const SOLANA = "solana";

/** Coingecko's dex ids for Pump's bonding curve and its AMM. */
export const PUMP_CURVE_DEX = "pump-fun";
export const PUMPSWAP_DEX = "pumpswap";

export interface PoolSummary {
  address: string;
  dex: string;
  name: string;
  /** Unix seconds, or null when Coingecko has none. */
  createdAt: number | null;
  reserveUsd: number | null;
  baseToken: string;
  quoteToken: string;
}

interface PoolsResponse {
  data: {
    attributes: {
      address: string;
      name: string;
      pool_created_at: string | null;
      reserve_in_usd: string | null;
    };
    relationships: {
      dex: { data: { id: string } };
      base_token: { data: { id: string } };
      quote_token: { data: { id: string } };
    };
  }[];
}

/** "solana_<address>" → "<address>" */
const stripNetwork = (id: string) => id.slice(id.indexOf("_") + 1);
const num = (s: string | null | undefined) => (s == null || s === "" ? null : Number(s));

/** The pools a token trades in (Coingecko: Top Pools by Token Address). */
export async function tokenPools(
  cg: Coingecko,
  token: string,
  network = SOLANA,
): Promise<PoolSummary[]> {
  const res = await cg.get<PoolsResponse>(
    `/onchain/networks/${network}/tokens/${token}/pools`,
    {},
    300,
  );
  return res.data.map((p) => ({
    address: p.attributes.address,
    dex: p.relationships.dex.data.id,
    name: p.attributes.name,
    createdAt: p.attributes.pool_created_at
      ? Date.parse(p.attributes.pool_created_at) / 1000
      : null,
    reserveUsd: num(p.attributes.reserve_in_usd),
    baseToken: stripNetwork(p.relationships.base_token.data.id),
    quoteToken: stripNetwork(p.relationships.quote_token.data.id),
  }));
}

export type Timeframe = "second" | "minute" | "hour" | "day";

const SECONDS: Record<Timeframe, number> = { second: 1, minute: 60, hour: 3600, day: 86_400 };

export interface OhlcvOptions {
  timeframe: Timeframe;
  aggregate?: number;
  /** Unix seconds, inclusive. */
  from: number;
  /** Unix seconds, inclusive. */
  to: number;
  /** "token": prices and volume in the pool's quote token (SOL for Pump pools). */
  currency: "usd" | "token";
  /** Safety stop for very long ranges. Default 30 pages of 1,000 candles. */
  maxPages?: number;
}

interface OhlcvResponse {
  data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } };
}

/** Candle length in seconds for a timeframe and aggregate. */
export const candleSeconds = (timeframe: Timeframe, aggregate = 1) =>
  SECONDS[timeframe] * aggregate;

/**
 * A pool's candles between two times, ascending. Pages back from `to` with before_timestamp, as
 * the docs describe (oldest timestamp minus one). Minutes without swaps have no candle.
 */
export async function poolOhlcv(
  cg: Coingecko,
  pool: string,
  o: OhlcvOptions,
  network = SOLANA,
): Promise<Candle[]> {
  const out = new Map<number, Candle>();
  const nowS = Date.now() / 1000;
  // Old ranges never change, so they can be cached for a day; recent ones for a minute.
  const ttl = o.to < nowS - 3600 ? 86_400 : 60;
  let before = o.to;
  for (let page = 0; page < (o.maxPages ?? 30); page++) {
    const res = await cg.get<OhlcvResponse>(
      `/onchain/networks/${network}/pools/${pool}/ohlcv/${o.timeframe}`,
      {
        aggregate: o.aggregate ?? 1,
        before_timestamp: Math.floor(before),
        limit: 1000,
        currency: o.currency,
      },
      ttl,
    );
    const list = res.data?.attributes?.ohlcv_list ?? [];
    for (const [t, op, h, l, c, v] of list)
      if (t >= o.from - candleSeconds(o.timeframe, o.aggregate) && t <= o.to)
        out.set(t, { t, o: op, h, l, c, v });
    const oldest = list.length ? Math.min(...list.map((x) => x[0])) : null;
    if (oldest === null || oldest <= o.from || list.length < 1000) break;
    before = oldest - 1;
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

interface MarketChartResponse {
  prices: [number, number][];
}

/** A well-known Raydium SOL/USDC pool, for the keyless plan's SOL price history. */
const SOL_USDC_POOL = "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2";

/** SOL/USD at a time, as [unix seconds, price], ascending. */
export type PricePoint = [number, number];

/**
 * SOL/USD points over a period. With a key: Coingecko's coin market chart (hourly for ranges over
 * a day). Keyless: hourly closes of a SOL/USDC pool.
 */
export async function solUsdPoints(cg: Coingecko, from: number, to: number): Promise<PricePoint[]> {
  let points: PricePoint[];
  if (cg.plan === "public") {
    const candles = await poolOhlcv(cg, SOL_USDC_POOL, {
      timeframe: "hour",
      from: from - 3600,
      to,
      currency: "usd",
    });
    points = candles.map((c) => [c.t, c.c]);
  } else {
    const res = await cg.get<MarketChartResponse>(
      "/coins/solana/market_chart/range",
      { vs_currency: "usd", from: Math.floor(from - 3600), to: Math.ceil(to) },
      3600,
    );
    points = res.prices.map(([ms, p]) => [ms / 1000, p]);
  }
  if (points.length === 0) throw new Error("No SOL price history for that period.");
  return points.sort((a, b) => a[0] - b[0]);
}

/** A lookup over ascending points: the last price at or before t (the first one before that). */
export function solUsdLookup(points: PricePoint[]) {
  if (points.length === 0) throw new Error("No SOL price history.");
  return (t: number) => {
    let lo = 0;
    let hi = points.length - 1;
    if (t <= (points[0] as PricePoint)[0]) return (points[0] as PricePoint)[1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((points[mid] as PricePoint)[0] <= t) lo = mid;
      else hi = mid - 1;
    }
    return (points[lo] as PricePoint)[1];
  };
}

/** SOL/USD over a period as a lookup. */
export async function solUsdHistory(cg: Coingecko, from: number, to: number) {
  return solUsdLookup(await solUsdPoints(cg, from, to));
}
