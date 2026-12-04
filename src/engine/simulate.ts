import { curveProgress, curveStartPrice, marketCapSol } from "./curve";
import { buyAt, type Fill, type Market, maxBuyForImpact, sellAt } from "./fills";
import type { Strategy } from "./strategy";
import type { Candle, CoinHistory, DataSource, SolUsd, Venue } from "./types";

/** A candle with the pool it came from. */
/** One candle of a coin's merged price path (`barsOf`), with the pool it came from. */
export interface Bar extends Candle {
  venue: Venue;
  pool: string;
  res: number;
  source: DataSource;
}

export type ExitReason =
  | "stop_loss"
  | "trailing_stop"
  | "take_profit"
  | "max_hold"
  | "horizon"
  | "data_end";

/** Which candle a number came from, so the UI can show the data behind it. */
export interface CandleRef {
  pool: string;
  venue: Venue;
  /** Candle open time, unix seconds. */
  t: number;
  source: DataSource;
}

export interface Trade {
  mint: string;
  symbol?: string;
  entryAt: number;
  exitAt: number;
  entry: Fill;
  exit: Fill;
  exitReason: ExitReason;
  /** SOL back minus SOL in, every fee included. */
  pnlSol: number;
  returnPct: number;
  signalCandle: CandleRef;
  exitCandle: CandleRef | null;
  /** The coin's fate at the end of the observation window. */
  coinAlive: boolean;
}

export type CoinStatus = "no_data" | "alive" | "dead";

export interface CoinResult {
  mint: string;
  symbol?: string;
  status: CoinStatus;
  trade: Trade | null;
  /** Highest and last price inside the observation window, SOL per token. */
  highPrice: number | null;
  finalPrice: number | null;
  finalMarketCapUsd: number | null;
  sources: DataSource[];
}

export interface SimOptions {
  market: Market;
  solUsd: SolUsd;
  /** A position still open this many minutes after entry is sold at the last price. */
  horizonMin: number;
  /** A coin's fate is judged this many minutes after launch. */
  observeMin: number;
  /** Alive means a market cap of at least this at the end of the window... */
  aliveMinMarketCapUsd: number;
  /** ...and not more than this far below its high, percent (the ADR-0079 rule). */
  aliveMaxFallPct: number;
}

const VENUE_ORDER: Record<Venue, number> = { curve: 0, amm: 1 };

/**
 * Every pool's candles as one price path. A coin that graduates inside a minute has a candle in
 * both pools for it, and by that minute's close it trades only on the AMM: the bar keeps the
 * curve's open, both pools' range and volume, and the AMM's close and pool. (Keeping only the
 * curve candle let a buy fill at a curve price nobody could get any more: a coin whose whole
 * curve was bought in its first minute showed its launch price for that minute, and the AMM
 * price after it turned 0.1 SOL into thousands.)
 */
export function barsOf(coin: CoinHistory): Bar[] {
  const bars: Bar[] = [];
  for (const s of coin.series)
    for (const c of s.candles)
      bars.push({ ...c, venue: s.venue, pool: s.pool, res: s.resolution, source: s.source });
  bars.sort((a, b) => a.t - b.t || VENUE_ORDER[a.venue] - VENUE_ORDER[b.venue]);
  const out: Bar[] = [];
  for (const b of bars) {
    const prev = out.at(-1);
    if (prev && prev.t === b.t) {
      out[out.length - 1] =
        prev.venue === b.venue
          ? prev // the same pool twice: the first one stands
          : {
              ...b,
              o: prev.o,
              h: Math.max(prev.h, b.h),
              l: Math.min(prev.l, b.l),
              v: prev.v + b.v,
            };
      continue;
    }
    out.push(b);
  }
  return out;
}

const ref = (b: Bar): CandleRef => ({ pool: b.pool, venue: b.venue, t: b.t, source: b.source });

/** The coin's fate: alive if it kept a real market cap and did not collapse from its high. */
function fate(coin: CoinHistory, bars: Bar[], o: SimOptions) {
  const end = Math.min(coin.createdAt + o.observeMin * 60, coin.dataUntil);
  const inside = bars.filter((b) => b.t < end);
  const last = inside.at(-1);
  if (!last) return { highPrice: null, finalPrice: null, finalMarketCapUsd: null, alive: false };
  const highPrice = inside.reduce((m, b) => Math.max(m, b.h), 0); // no spread: second candles run to 86,400 a day
  const finalPrice = last.c;
  const finalMarketCapUsd = marketCapSol(finalPrice, o.market.curve) * o.solUsd(end);
  const alive =
    finalMarketCapUsd >= o.aliveMinMarketCapUsd &&
    finalPrice >= highPrice * (1 - o.aliveMaxFallPct / 100);
  return { highPrice, finalPrice, finalMarketCapUsd, alive };
}

/** Runs one strategy on one coin. At most one trade per coin. */
export function simulateCoin(coin: CoinHistory, s: Strategy, o: SimOptions): CoinResult {
  const bars = barsOf(coin);
  const sources = [...new Set(coin.series.map((x) => x.source))];
  if (bars.length === 0)
    return {
      mint: coin.mint,
      symbol: coin.symbol,
      status: "no_data",
      trade: null,
      highPrice: null,
      finalPrice: null,
      finalMarketCapUsd: null,
      sources,
    };
  const f = fate(coin, bars, o);
  const base = {
    mint: coin.mint,
    symbol: coin.symbol,
    status: (f.alive ? "alive" : "dead") as CoinStatus,
    highPrice: f.highPrice,
    finalPrice: f.finalPrice,
    finalMarketCapUsd: f.finalMarketCapUsd,
    sources,
  };
  const trade = findTrade(coin, bars, s, o, f.alive);
  return { ...base, trade };
}

function findTrade(
  coin: CoinHistory,
  bars: Bar[],
  s: Strategy,
  o: SimOptions,
  coinAlive: boolean,
): Trade | null {
  const e = s.entry;
  if (
    e.maxDeployerPriorLaunches !== undefined &&
    (coin.deployerPriorLaunches === undefined ||
      coin.deployerPriorLaunches > e.maxDeployerPriorLaunches)
  )
    return null;
  const curveOnly = e.minProgressPct !== undefined || e.maxProgressPct !== undefined;
  const venue = curveOnly ? "curve" : (e.venue ?? "any");
  const volWindow = (e.volumeWindowMin ?? 5) * 60;
  const chgWindow = (e.changeWindowMin ?? 5) * 60;
  const startsOnCurve = coin.series[0]?.venue === "curve";

  let volFrom = 0; // first bar inside the volume window
  let volSum = 0;
  let chgRef = -1; // last bar whose close is at or before the change reference time
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i] as Bar;
    const closeT = b.t + b.res;
    volSum += b.v;
    while (
      volFrom < i &&
      (bars[volFrom] as Bar).t + (bars[volFrom] as Bar).res <= closeT - volWindow
    ) {
      volSum -= (bars[volFrom] as Bar).v;
      volFrom++;
    }
    while (
      chgRef + 1 < i &&
      (bars[chgRef + 1] as Bar).t + (bars[chgRef + 1] as Bar).res <= closeT - chgWindow
    )
      chgRef++;

    const ageMin = (closeT - coin.createdAt) / 60;
    if (e.maxAgeMin !== undefined && ageMin > e.maxAgeMin) return null; // only gets older
    if (closeT > coin.dataUntil) return null;
    if (e.minAgeMin !== undefined && ageMin < e.minAgeMin) continue;
    if (venue !== "any" && b.venue !== venue) continue;
    const mcUsd = marketCapSol(b.c, o.market.curve) * o.solUsd(closeT);
    if (e.minMarketCapUsd !== undefined && mcUsd < e.minMarketCapUsd) continue;
    if (e.maxMarketCapUsd !== undefined && mcUsd > e.maxMarketCapUsd) continue;
    if (curveOnly) {
      const pct = curveProgress(b.c, o.market.curve) * 100;
      if (e.minProgressPct !== undefined && pct < e.minProgressPct) continue;
      if (e.maxProgressPct !== undefined && pct > e.maxProgressPct) continue;
    }
    if (e.minVolumeUsd !== undefined && volSum * o.solUsd(closeT) < e.minVolumeUsd) continue;
    if (e.minChangePct !== undefined) {
      // Before the window has a candle, a curve coin's reference is its launch price (known).
      const refPrice =
        chgRef >= 0
          ? (bars[chgRef] as Bar).c
          : startsOnCurve && closeT - chgWindow <= coin.createdAt
            ? curveStartPrice(o.market.curve)
            : null;
      if (refPrice === null || (b.c / refPrice - 1) * 100 < e.minChangePct) continue;
    }
    return enter(coin, bars, i, s, o, coinAlive);
  }
  return null;
}

function enter(
  coin: CoinHistory,
  bars: Bar[],
  i: number,
  s: Strategy,
  o: SimOptions,
  coinAlive: boolean,
): Trade | null {
  const m = o.market;
  const signal = bars[i] as Bar;
  const entryAt = signal.t + signal.res;
  // Pessimistic fill: the signal's close, or the next minute's open if trading went on and it is higher.
  const next = bars[i + 1];
  const entryPrice = next && next.t === entryAt ? Math.max(signal.c, next.o) : signal.c;
  const sol =
    s.size.mode === "fixed"
      ? s.size.sol
      : Math.min(s.size.maxSol, maxBuyForImpact(m, signal.venue, entryPrice, s.size.impactPct));
  if (!(sol > 0)) return null;
  const entry = buyAt(m, signal.venue, entryPrice, sol);
  if (!(entry.tokens > 0)) return null;

  const x = s.exit;
  const holdS = Math.min(x.maxHoldMin ?? Number.POSITIVE_INFINITY, o.horizonMin) * 60;
  const deadline = entryAt + holdS;
  const timeReason: ExitReason =
    x.maxHoldMin !== undefined && x.maxHoldMin <= o.horizonMin ? "max_hold" : "horizon";
  const stop = x.stopLossPct !== undefined ? entryPrice * (1 - x.stopLossPct / 100) : -1;
  const target =
    x.takeProfitPct !== undefined
      ? entryPrice * (1 + x.takeProfitPct / 100)
      : Number.POSITIVE_INFINITY;

  let high = entryPrice;
  let lastPrice = entryPrice;
  let lastVenue = signal.venue;
  let lastBar: Bar | null = null;
  const close = (at: number, price: number, venue: Venue, reason: ExitReason, bar: Bar | null) => {
    const exit = sellAt(m, venue, price, entry.tokens);
    const pnlSol = exit.sol - entry.sol;
    return {
      mint: coin.mint,
      symbol: coin.symbol,
      entryAt,
      exitAt: at,
      entry,
      exit,
      exitReason: reason,
      pnlSol,
      returnPct: (pnlSol / entry.sol) * 100,
      signalCandle: ref(signal),
      exitCandle: bar ? ref(bar) : null,
      coinAlive,
    };
  };

  for (let j = i + 1; j < bars.length; j++) {
    const b = bars[j] as Bar;
    if (b.t > coin.dataUntil) break;
    // No trades between the last candle and the deadline: the price stood still.
    if (b.t >= deadline) return close(deadline, lastPrice, lastVenue, timeReason, lastBar);
    const trail = x.trailingStopPct !== undefined ? high * (1 - x.trailingStopPct / 100) : -1;
    const level = Math.max(stop, trail);
    const stopReason: ExitReason = trail > stop ? "trailing_stop" : "stop_loss";
    // Worst case inside a candle: the stop is checked before the target.
    if (level > 0 && b.o <= level) return close(b.t, b.o, b.venue, stopReason, b);
    if (level > 0 && b.l <= level) return close(b.t, level, b.venue, stopReason, b);
    if (b.h >= target) return close(b.t, Math.max(b.o, target), b.venue, "take_profit", b);
    high = Math.max(high, b.h);
    lastPrice = b.c;
    lastVenue = b.venue;
    lastBar = b;
    if (b.t + b.res >= deadline) return close(deadline, b.c, b.venue, timeReason, b);
  }
  if (deadline <= coin.dataUntil) return close(deadline, lastPrice, lastVenue, timeReason, lastBar);
  return close(coin.dataUntil, lastPrice, lastVenue, "data_end", lastBar);
}
