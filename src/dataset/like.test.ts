import { describe, expect, it } from "vitest";
import { curveStartPrice } from "../engine/curve";
import type { CoinHistory, Venue } from "../engine/types";
import type { Dataset } from "./dataset";
import {
  coinsLike,
  LIKE_FORMAT,
  type LikePoint,
  type LikeTable,
  likeSentence,
  likeTable,
  mergeLikeTables,
  nearestAge,
} from "./like";

const T0 = 1_764_590_400; // 2025-12-01T12:00:00Z
const P0 = curveStartPrice();
const SOL_USD = 100;
/** Market cap in SOL of a price, with 1B tokens. */
const mc = (price: number) => Math.round(price * 1e9 * 100) / 100;

/** A coin from [minute after launch, price, venue] candles. */
function coin(mint: string, points: [number, number, Venue][], hours = 48): CoinHistory {
  const series = (["curve", "amm"] as const)
    .map((venue) => ({
      venue,
      pool: `${mint}-${venue}`,
      resolution: 60,
      source: "coingecko" as const,
      candles: points
        .filter((p) => p[2] === venue)
        .map(([m, p]) => ({ t: T0 + m * 60, o: p, h: p, l: p, c: p, v: 1 })),
    }))
    .filter((s) => s.candles.length > 0);
  return { mint, createdAt: T0, series, dataUntil: T0 + hours * 3600 };
}

function dataset(coins: CoinHistory[], missing = 0): Dataset {
  return {
    format: "crowlab-proof-dataset@1",
    builtAt: "2025-12-03T12:00:00.000Z",
    plan: "pro",
    universe: {
      source: "test",
      window: { from: "2025-12-01T00:00:00.000Z", to: "2025-12-02T00:00:00.000Z" },
      total: coins.length + missing,
      mayhem: 0,
      sample: { size: coins.length + missing, every: 1, offset: 0 },
      trackingSince: null,
    },
    launches: [...coins, ...Array.from({ length: missing }, (_, i) => ({ mint: `m${i}` }))].map(
      (c) => ({ mint: c.mint, symbol: "X", createdAt: T0 }),
    ),
    hoursPerCoin: 48,
    coins,
    missing: Array.from({ length: missing }, (_, i) => ({
      mint: `m${i}`,
      reason: "not_sol_quoted" as const,
    })),
    solUsd: [[T0 - 60, SOL_USD]],
    calls: { total: 0, cached: 0 },
    attribution: "test",
  };
}

describe("likeTable", () => {
  it("records each age's market cap and the price change a day later, by venue", () => {
    const rising = coin("rising", [
      [1, P0 * 2, "curve"], // 5 min old: 2x launch price, on the curve
      [50, P0 * 20, "amm"], // graduated before 1 h
      [5 + 1440 - 1, P0 * 4, "curve"], // a day after 5 min: 4x (a stale curve candle)
      [60 + 1440 - 1, P0 * 10, "amm"], // a day after 1 h: half its 1 h price
    ]);
    const t = likeTable(dataset([rising]), "d1", "random");
    expect(t.format).toBe(LIKE_FORMAT);
    expect(t.curve["5"]).toEqual([[mc(P0 * 2), 100]]);
    expect(t.amm["60"]).toEqual([[mc(P0 * 20), -50]]);
    expect(t.curve["60"]).toEqual([]);
  });

  it("prices a curve coin at its launch price before its first candle", () => {
    const late = coin("late", [[100, P0 * 3, "curve"]]);
    const t = likeTable(dataset([late]), "d1", "random");
    expect(t.curve["5"]).toEqual([[mc(P0), 200]]);
  });

  it("skips ages without a full day after them, and counts coins without candles", () => {
    const short = coin("short", [[1, P0, "curve"]], 25);
    const t = likeTable(dataset([short, coin("quiet", [])], 2), "d1", "random");
    expect(t.curve["5"]).toHaveLength(1);
    expect(t.curve["120"]).toEqual([]); // 2 h + 24 h is past the 25 h of data
    expect(t.sources[0]).toMatchObject({
      dataset: "d1",
      day: "2025-12-01",
      kind: "random",
      launches: 4,
      noCandles: 3,
    });
  });

  it("keeps only PumpSwap points from a graduates dataset", () => {
    const g = coin("g", [
      [1, P0 * 2, "curve"],
      [10, P0 * 50, "amm"],
    ]);
    const t = likeTable(dataset([g]), "g1", "graduates");
    expect(t.curve["5"]).toEqual([]);
    expect(t.amm["15"]).toEqual([[mc(P0 * 50), 0]]);
  });
});

/** A table with given points at one age. */
function table(
  kind: "random" | "graduates",
  day: string,
  side: "curve" | "amm",
  points: LikePoint[],
): LikeTable {
  const ages = (pts: LikePoint[]) => ({ "60": [...pts].sort((a, b) => a[0] - b[0]) });
  return {
    format: LIKE_FORMAT,
    sources: [{ dataset: `${day}-${kind}`, day, kind, launches: points.length, noCandles: 0 }],
    curve: side === "curve" ? ages(points) : ages([]),
    amm: side === "amm" ? ages(points) : ages([]),
    attribution: "test",
  };
}

describe("mergeLikeTables", () => {
  it("takes the curve from random samples and PumpSwap from graduates when there are any", () => {
    const r = table("random", "2025-12-01", "curve", [[3000, -10]]);
    const rAmm = table("random", "2025-12-02", "amm", [[90_000, 5]]);
    const g = table("graduates", "2025-12-01", "amm", [[80_000, -95]]);
    const both = mergeLikeTables([g, rAmm, r]);
    expect(both.curve["60"]).toEqual([[3000, -10]]);
    expect(both.amm["60"]).toEqual([[80_000, -95]]);
    expect(both.sources.map((s) => `${s.day} ${s.kind}`)).toEqual([
      "2025-12-01 graduates",
      "2025-12-01 random",
      "2025-12-02 random",
    ]);
    // Without graduates datasets, the samples' own PumpSwap coins are used.
    expect(mergeLikeTables([r, rAmm]).amm["60"]).toEqual([[90_000, 5]]);
  });
});

describe("nearestAge", () => {
  it("rounds to the nearest recorded age on a log scale, up to 36 hours", () => {
    expect(nearestAge(0)).toBe(5);
    expect(nearestAge(50)).toBe(60);
    expect(nearestAge(80)).toBe(60);
    expect(nearestAge(90)).toBe(120);
    expect(nearestAge(2000)).toBe(1440);
    expect(nearestAge(36 * 60 + 1)).toBeNull();
    expect(nearestAge(Number.NaN)).toBeNull();
  });
});

describe("coinsLike", () => {
  // 400 PumpSwap coins from 10K to 1M SOL (log spaced): the bigger the coin, the better it did.
  const points: LikePoint[] = Array.from({ length: 400 }, (_, i) => {
    const mcSol = Math.round(10_000 * 100 ** (i / 399));
    return [mcSol, i < 100 ? -95 : i < 300 ? -20 : 150];
  });
  const t = mergeLikeTables([table("graduates", "2025-12-01", "amm", points)]);

  it("compares with the nearest coins, at most twice as big or small", () => {
    const r = coinsLike(t, { ageMin: 55, mcSol: 30_000, venue: "amm" });
    expect(r).not.toBeNull();
    expect(r?.ageMin).toBe(60);
    expect(r?.marketCapSol.lo).toBeGreaterThanOrEqual(15_000);
    expect(r?.marketCapSol.hi).toBeLessThanOrEqual(60_000);
    expect(r?.days).toEqual({ from: "2025-12-01", to: "2025-12-01" });
    // A ×4 range out of a ×100 spread over 400 coins: about 120 coins.
    expect(r?.coins).toBeGreaterThan(100);
    expect(r?.coins).toBeLessThan(140);
  });

  it("counts what happened to them a day later", () => {
    const top = coinsLike(t, { ageMin: 60, mcSol: 900_000, venue: "amm" });
    expect(top?.higherPct).toBe(100);
    expect(top?.doubledPct).toBe(100);
    expect(top?.down90Pct).toBe(0);
    expect(top?.medianChangePct).toBe(150);
    const bottom = coinsLike(t, { ageMin: 60, mcSol: 11_000, venue: "amm" });
    expect(bottom?.down90Pct).toBeGreaterThan(50);
    expect(bottom?.higherPct).toBe(0);
  });

  it("stops at 300 coins in a crowded range", () => {
    const crowd: LikePoint[] = Array.from({ length: 1000 }, (_, i) => [2000 + i, 0]);
    const c = mergeLikeTables([table("random", "2025-12-01", "curve", crowd)]);
    const r = coinsLike(c, { ageMin: 60, mcSol: 2500, venue: "curve" });
    expect(r?.coins).toBe(300);
    // The 300 nearest on a log scale: a run of 300 consecutive market caps around $2,500.
    expect((r?.marketCapSol.hi ?? 0) - (r?.marketCapSol.lo ?? 0)).toBe(299);
    expect(r?.marketCapSol.lo).toBeLessThan(2500);
    expect(r?.marketCapSol.hi).toBeGreaterThan(2500);
  });

  it("says nothing with too few coins near it, past 36 hours, or on the other venue", () => {
    expect(coinsLike(t, { ageMin: 60, mcSol: 50_000_000, venue: "amm" })).toBeNull();
    expect(coinsLike(t, { ageMin: 3000, mcSol: 30_000, venue: "amm" })).toBeNull();
    expect(coinsLike(t, { ageMin: 60, mcSol: 30_000, venue: "curve" })).toBeNull();
    expect(coinsLike(t, { ageMin: 60, mcSol: 0, venue: "amm" })).toBeNull();
  });
});

describe("likeSentence", () => {
  it("says it in one sentence, the same everywhere, in dollars at today's SOL price", () => {
    expect(
      likeSentence(
        {
          venue: "amm",
          ageMin: 60,
          coins: 214,
          marketCapSol: { lo: 612, hi: 1398 },
          higherPct: 9.3,
          doubledPct: 2.1,
          down90Pct: 64.2,
          medianChangePct: -93.4,
          days: { from: "2026-11-29", to: "2026-12-02" },
        },
        100,
      ),
    ).toBe(
      "Of 214 coins at $61K–$140K on PumpSwap when 1 h old, 9% were higher a day later and 64% had lost 90% or more (median change −93%).",
    );
    expect(
      likeSentence(
        {
          venue: "curve",
          ageMin: 5,
          coins: 300,
          marketCapSol: { lo: 20.1, hi: 20.4 },
          higherPct: 0.4,
          doubledPct: 0,
          down90Pct: 0,
          medianChangePct: 0,
          days: { from: "2026-11-29", to: "2026-12-02" },
        },
        100,
      ),
    ).toBe(
      "Of 300 coins at $2.0K on their bonding curve when 5 min old, under 1% were higher a day later and none had lost 90% or more (median change 0%).",
    );
  });
});
