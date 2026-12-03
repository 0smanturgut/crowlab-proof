import { describe, expect, it } from "vitest";
import { backtest } from "./backtest";
import { curveStartPrice } from "./curve";
import type { Strategy } from "./strategy";
import type { Candle, CoinHistory } from "./types";

const T0 = 1_796_000_000; // launch time of every test coin
const P0 = curveStartPrice(); // ~2.796e-8 SOL per token, market cap ~28 SOL
const solUsd = () => 100;

/** Minute candles from a list of [open, high, low, close] multiples of the launch price. */
function coin(
  mint: string,
  path: [number, number, number, number][],
  extra: Partial<CoinHistory> = {},
): CoinHistory {
  const candles: Candle[] = path.map(([o, h, l, c], i) => ({
    t: T0 + i * 60,
    o: o * P0,
    h: h * P0,
    l: l * P0,
    c: c * P0,
    v: 1,
  }));
  return {
    mint,
    createdAt: T0,
    series: [
      { venue: "curve", pool: `${mint}-curve`, resolution: 60, candles, source: "coingecko" },
    ],
    dataUntil: T0 + 24 * 3600,
    ...extra,
  };
}

/** Buy 0.1 SOL once the market cap passes $5,000 (~1.8x launch price at $100 SOL). */
const rule: Strategy = {
  name: "test",
  entry: { minMarketCapUsd: 5_000 },
  exit: { stopLossPct: 30, takeProfitPct: 100 },
  size: { mode: "fixed", sol: 0.1 },
};

const flat = (x: number, n: number) =>
  Array.from({ length: n }, () => [x, x, x, x] as [number, number, number, number]);

describe("backtest", () => {
  it("takes profit at the target, net of every fee", () => {
    const winner = coin("win", [
      [1, 1, 1, 1],
      [1, 2, 1, 2],
      [2, 2, 2, 2],
      [2, 4.5, 2, 4.4],
      ...flat(40, 1440),
    ]);
    const r = backtest([winner], rule, { solUsd });
    const t = r.trades[0];
    expect(t?.exitReason).toBe("take_profit");
    expect(t?.entry.spotPrice).toBeCloseTo(2 * P0, 20);
    expect(t?.exit.spotPrice).toBeCloseTo(4 * P0, 20); // 2x of entry, not the candle high
    expect(t?.returnPct).toBeGreaterThan(80);
    expect(t?.returnPct).toBeLessThan(100); // fees and impact take their share
  });

  it("sells a gap through the stop at the open, not at the stop", () => {
    const rug = coin("rug", [
      [1, 4, 1, 4],
      [4, 4, 4, 4],
      [1.2, 1.2, 1.1, 1.1],
    ]);
    const t = backtest([rug], rule, { solUsd }).trades[0];
    expect(t?.exitReason).toBe("stop_loss");
    expect(t?.exit.spotPrice).toBeCloseTo(1.2 * P0, 20); // not the 2.8 stop level
    expect(t?.returnPct).toBeLessThan(-70);
  });

  it("never prices a curve coin below its launch price", () => {
    const bad = coin("bad", [
      [1, 4, 1, 4],
      [4, 4, 4, 4],
      [0.2, 0.2, 0.1, 0.1],
    ]);
    const t = backtest([bad], rule, { solUsd }).trades[0];
    expect(t?.exit.spotPrice).toBeCloseTo(P0, 20);
  });

  it("assumes the stop came first when one candle touches both", () => {
    const both = coin("both", [
      [1, 2, 1, 2],
      [2, 5, 1, 3],
    ]);
    const t = backtest([both], rule, { solUsd }).trades[0];
    expect(t?.exitReason).toBe("stop_loss");
    expect(t?.exit.spotPrice).toBeCloseTo(2 * 0.7 * P0, 20);
  });

  it("trails from earlier highs only", () => {
    const trail = coin("trail", [
      [1, 2, 1, 2],
      [2, 3, 2, 3],
      [3, 3.2, 2.5, 2.6],
    ]);
    const t = backtest([trail], { ...rule, exit: { trailingStopPct: 20 } }, { solUsd }).trades[0];
    // Earlier high is 3 (not 3.2 from the same candle): trail at 2.4, low 2.5 does not touch it.
    expect(t?.exitReason).not.toBe("trailing_stop");
  });

  it("values a dead coin at what selling it returns", () => {
    const dead = coin("dead", [
      [1, 2, 1, 2],
      [2, 2, 1.1, 1.1],
    ]);
    const r = backtest([dead], { ...rule, exit: { maxHoldMin: 600 } }, { solUsd });
    const t = r.trades[0];
    expect(t?.exitReason).toBe("max_hold");
    expect(t?.exitAt).toBe(T0 + 60 + 600 * 60); // entry at the signal candle's close
    expect(t?.exit.spotPrice).toBeCloseTo(1.1 * P0, 20);
    expect(r.coins[0]?.status).toBe("dead");
  });

  it("counts coins without candles instead of dropping them", () => {
    const empty: CoinHistory = { mint: "empty", createdAt: T0, series: [], dataUntil: T0 + 86_400 };
    const r = backtest([empty], rule, { solUsd });
    expect(r.all.coins).toBe(1);
    expect(r.all.coinsNoData).toBe(1);
    expect(r.all.trades).toBe(0);
  });

  it("shows how much a survivors-only test overstates the result", () => {
    const survivor = coin("alive", [[1, 2, 1, 2], [2, 4.5, 2, 4.4], ...flat(50, 1440)]);
    const losers = ["a", "b", "c"].map((m) =>
      coin(m, [
        [1, 4, 1, 4],
        [4, 4, 4, 4],
        [1.2, 1.2, 1.1, 1.1],
      ]),
    );
    const r = backtest([survivor, ...losers], rule, { solUsd });
    expect(r.all.trades).toBe(4);
    expect(r.survivorsOnly.trades).toBe(1);
    expect(r.all.tradesInDeadCoins).toBe(3);
    expect(r.survivorsOnly.avgReturnPct).toBeGreaterThan(0);
    expect(r.all.avgReturnPct).toBeLessThan(0);
    expect(r.survivorshipGapPct).toBeGreaterThan(50);
    expect(r.all.maxDrawdownSol).toBeGreaterThan(0);
  });

  it("enters at the next minute's open when it is higher than the signal close", () => {
    const jump = coin("jump", [
      [1, 2, 1, 2],
      [2.5, 2.6, 2.5, 2.6],
    ]);
    const t = backtest([jump], rule, { solUsd }).trades[0];
    expect(t?.entry.spotPrice).toBeCloseTo(2.5 * P0, 20);
  });

  it("checks age, volume and serial launchers", () => {
    const late = coin("late", [[1, 2, 1, 2]]);
    expect(
      backtest([late], { ...rule, entry: { ...rule.entry, minAgeMin: 30 } }, { solUsd }).all.trades,
    ).toBe(0);
    expect(
      backtest([late], { ...rule, entry: { ...rule.entry, minVolumeUsd: 1_000 } }, { solUsd }).all
        .trades,
    ).toBe(0); // 1 SOL of volume = $100
    const serial = coin("serial", [[1, 2, 1, 2]], { deployerPriorLaunches: 40 });
    const strict = { ...rule, entry: { ...rule.entry, maxDeployerPriorLaunches: 3 } };
    expect(backtest([serial], strict, { solUsd }).all.trades).toBe(0);
  });

  it("measures price change from the launch price while the coin is young", () => {
    const young = coin("young", [[1, 1.6, 1, 1.6]]);
    const r = backtest([young], { ...rule, entry: { minChangePct: 50 } }, { solUsd });
    expect(r.all.trades).toBe(1);
  });

  it("refuses a rule with no exit", () => {
    expect(() => backtest([], { ...rule, exit: {} }, { solUsd })).toThrow(/at least one exit/);
  });

  it("buys a coin that graduated in its signal minute at the AMM's close, not the curve's", () => {
    // The whole curve bought in the first minute: Coingecko's curve candle shows the launch price,
    // while the AMM candle of the same minute closes 270 times higher.
    const amm = (i: number, x: number) => ({
      t: T0 + i * 60,
      o: x * P0,
      h: x * P0,
      l: x * P0,
      c: x * P0,
      v: 1,
    });
    const graduate: CoinHistory = {
      mint: "grad",
      createdAt: T0,
      series: [
        {
          venue: "curve",
          pool: "grad-curve",
          resolution: 60,
          candles: [{ t: T0, o: P0, h: P0, l: P0, c: P0, v: 85 }],
          source: "coingecko",
        },
        {
          venue: "amm",
          pool: "grad-amm",
          resolution: 60,
          candles: [
            { t: T0, o: 4 * P0, h: 1_000 * P0, l: 4 * P0, c: 1_000 * P0, v: 1_300 },
            amm(2, 1_010),
            amm(3, 1_005),
            ...Array.from({ length: 100 }, (_, i) => amm(4 + i, 1_000)),
          ],
          source: "coingecko",
        },
      ],
      dataUntil: T0 + 24 * 3600,
    };
    const every: Strategy = {
      name: "every",
      entry: { maxAgeMin: 5 },
      exit: { stopLossPct: 50, takeProfitPct: 100, maxHoldMin: 60 },
      size: { mode: "fixed", sol: 0.1 },
    };
    const t = backtest([graduate], every, { solUsd }).trades[0];
    expect(t?.entry.venue).toBe("amm");
    expect(t?.entry.spotPrice).toBeCloseTo(1_000 * P0, 15);
    expect(t?.exitReason).toBe("max_hold");
    expect(Math.abs(t?.returnPct ?? 999)).toBeLessThan(10);
    expect(t?.signalCandle).toMatchObject({ venue: "amm", pool: "grad-amm", t: T0 });
  });
});
