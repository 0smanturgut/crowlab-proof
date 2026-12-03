import { describe, expect, it } from "vitest";
import type { DatasetBacktest } from "../dataset/dataset";
import type { CoinResult, Trade } from "../engine/simulate";
import type { Strategy } from "../engine/strategy";
import {
  coinTile,
  daysText,
  describeRule,
  duration,
  exitAxes,
  exitGrid,
  fates,
  gridVerdict,
  hasCondition,
  insights,
  list,
  money,
  target,
  withCondition,
  withExit,
  withoutCondition,
} from "./plain";
import { PRESETS } from "./source";

const momentum = PRESETS[1] as Strategy;

describe("a rule in plain words", () => {
  it("says durations, targets and lists the way people do", () => {
    expect(duration(5)).toBe("5 minutes");
    expect(duration(1)).toBe("1 minute");
    expect(duration(60)).toBe("1 hour");
    expect(duration(90)).toBe("1.5 hours");
    expect(duration(4320)).toBe("3 days");
    expect(target(100)).toBe("2x");
    expect(target(150)).toBe("2.5x");
    expect(target(300)).toBe("4x");
    expect(target(50)).toBe("+50%");
    expect(target(120)).toBe("+120%");
    expect(daysText("2026-11-29T00:00:00.000Z", "2026-11-30T00:00:00.000Z")).toBe("29 Nov");
    expect(daysText("2026-11-28T00:00:00.000Z", "2026-11-30T00:00:00.000Z")).toBe("28–29 Nov");
    expect(daysText("2026-11-30T00:00:00.000Z", "2026-12-03T00:00:00.000Z")).toBe("30 Nov – 2 Dec");
    expect(list(["a"], "or")).toBe("a");
    expect(money(6000)).toBe("$6k");
    expect(money(2500)).toBe("$2.5k");
    expect(money(1_450_000)).toBe("$1.45M");
    expect(list(["a", "b"], "or")).toBe("a or b");
    expect(list(["a", "b", "c"], "or")).toBe("a, b, or c");
  });

  it("writes the example rules as two sentences", () => {
    expect(describeRule(PRESETS[0] as Strategy)).toEqual({
      buy: "Buy every coin in its first 5 minutes.",
      sell: "Sell if it falls 50%, at 2x, or after 1 hour.",
      size: "0.1 SOL on each buy.",
    });
    const m = describeRule(momentum);
    expect(m.buy).toBe(
      "Buy a coin in its first 30 minutes, worth $6k to $30k, up 20% in 5 minutes, with $3k traded in 5 minutes, from a deployer with 3 or fewer earlier coins, and still on the Pump curve.",
    );
    expect(m.sell).toBe("Sell if it falls 35%, at 2x, or after 4 hours.");
  });

  it("covers every condition and size", () => {
    const s: Strategy = {
      name: "x",
      entry: {
        minAgeMin: 10,
        maxAgeMin: 120,
        minProgressPct: 60,
        venue: "curve",
        maxDeployerPriorLaunches: 0,
      },
      exit: { trailingStopPct: 25 },
      size: { mode: "maxImpact", impactPct: 1, maxSol: 2 },
    };
    expect(describeRule(s)).toEqual({
      buy: "Buy a coin 10 minutes to 2 hours old, at least 60% along the Pump curve, and from a first-time deployer.",
      sell: "Sell if it falls 25% from its high.",
      size: "As much as keeps the price impact under 1%, up to 2 SOL.",
    });
    expect(describeRule({ ...s, entry: {} }).buy).toBe("Buy every coin.");
    expect(describeRule({ ...s, entry: { venue: "amm", maxMarketCapUsd: 1e6 } }).buy).toBe(
      "Buy a coin worth under $1M and after it graduated to PumpSwap.",
    );
  });

  it("adds and removes conditions without leaving fields behind", () => {
    const e = withCondition({}, "move");
    expect(e).toEqual({ minChangePct: 10, changeWindowMin: 5 });
    expect(hasCondition(e, "move")).toBe(true);
    expect(hasCondition({ changeWindowMin: 5 }, "move")).toBe(false);
    expect(hasCondition({ venue: "any" }, "venue")).toBe(false);
    expect(withoutCondition(momentum.entry, "cap")).not.toHaveProperty("minMarketCapUsd");
    expect(JSON.stringify(withoutCondition(e, "move"))).toBe("{}");
    expect(withExit({ stopLossPct: 35 }, "stopLossPct", undefined)).toEqual({});
  });
});

const coin = (over: Partial<CoinResult>): CoinResult => ({
  mint: "Abcd1234567890xyzpump",
  symbol: "PEPE",
  status: "dead",
  trade: null,
  highPrice: null,
  finalPrice: null,
  finalMarketCapUsd: null,
  sources: [],
  ...over,
});
const trade = (returnPct: number, exitReason: Trade["exitReason"] = "stop_loss") =>
  ({ returnPct, exitReason, coinAlive: false }) as Trade;

describe("one square per coin", () => {
  it("says what happened to each coin", () => {
    expect(coinTile(coin({}))).toMatchObject({
      kind: "skip",
      fate: "dead",
      text: "PEPE: not bought, dead a day later",
    });
    expect(coinTile(coin({ status: "no_data", symbol: "" }))).toMatchObject({
      kind: "nodata",
      text: "Abcd…pump: never traded enough for a price",
    });
    expect(coinTile(coin({ trade: trade(-38.3) }))).toMatchObject({
      kind: "loss",
      level: 2,
      text: "PEPE: −38%, hit the stop, dead a day later",
    });
    expect(coinTile(coin({ status: "alive", trade: trade(91, "take_profit") }))).toMatchObject({
      kind: "win",
      level: 3,
      fate: "alive",
      text: "PEPE: +91%, hit the profit target, alive a day later",
    });
    expect(coinTile(coin({ trade: trade(-4.96, "max_hold") })).text).toBe(
      "PEPE: −5.0%, sold at the time limit, dead a day later",
    );
  });

  it("counts fates over the priced coins only", () => {
    expect(
      fates([coin({}), coin({ status: "alive" }), coin({ status: "no_data" }), coin({})]),
    ).toEqual({ priced: 3, dead: 2, alive: 1 });
  });
});

const result = (over: {
  trades: Trade[];
  survivors?: number;
  gap?: number;
  exit?: Strategy["exit"];
  takeHits?: number;
}): DatasetBacktest =>
  ({
    strategy: { ...momentum, exit: over.exit ?? momentum.exit },
    all: { trades: over.trades.length, exits: { take_profit: over.takeHits ?? 0 } },
    survivorsOnly: { trades: over.survivors ?? 0 },
    survivorshipGapPct: over.gap ?? 0,
    trades: over.trades,
  }) as unknown as DatasetBacktest;

describe("insights", () => {
  it("says when every bought coin died, and when a stop slipped", () => {
    const r = result({ trades: [trade(-81.7), trade(-30), trade(-5, "max_hold")] });
    expect(insights(r)).toEqual([
      "All 3 coins this rule bought were dead a day later. A test on surviving coins would not have seen a single one of these trades.",
      "A stop is not a floor. In a fast fall the worst stop sold at −82%, not −35%: Proof sells at the next real price, as your wallet would.",
    ]);
  });

  it("measures the survivorship gap and a target never reached", () => {
    const five = [1, 2, 3, 4, 5].map(() => trade(-10, "max_hold"));
    expect(insights(result({ trades: five, survivors: 2, gap: 12.34 }))).toEqual([
      "Leave the dead coins out and this rule looks 12.3 points better a trade than it really was.",
      "Not one of the 5 trades reached your 2x target.",
    ]);
    expect(insights(result({ trades: five, survivors: 5, takeHits: 1 }))).toEqual([
      "Dead coins don't flatter this rule: it does as well on every coin as on the survivors.",
    ]);
    expect(insights(result({ trades: [] }))).toEqual([]);
  });
});

describe("neighbouring exits", () => {
  it("puts the rule's own exits in the middle", () => {
    expect(exitAxes({ stopLossPct: 35, takeProfitPct: 100 })).toEqual({
      rows: { field: "stopLossPct", values: [18, 35, 53] },
      cols: { field: "takeProfitPct", values: [50, 100, 200] },
    });
    expect(exitAxes({ trailingStopPct: 80 }).rows).toEqual({
      field: "trailingStopPct",
      values: [40, 80, 95],
    });
    expect(exitAxes({ maxHoldMin: 60 })).toEqual({
      rows: { field: "stopLossPct", values: [undefined, 25, 50] },
      cols: { field: "takeProfitPct", values: [undefined, 100, 300] },
    });
    const g = exitGrid(momentum);
    expect(g.cells.flat().filter((c) => c.current)).toHaveLength(1);
    expect(g.cells[1]?.[1]?.current).toBe(true);
    expect(g.cells[0]?.[2]?.strategy.exit).toEqual({
      stopLossPct: 18,
      takeProfitPct: 200,
      maxHoldMin: 240,
    });
    expect(g.cells[0]?.[0]?.label).toBe("Stop −18%, target +50%");
  });

  it("gives one honest line on the neighbours", () => {
    const c = (label: string, avg: number | null, current = false) => ({ label, avg, current });
    expect(gridVerdict([c("a", -5), c("b", -9, true)])).toBe(
      "None of these 2 settings made money. The least bad, a, made −5.0% a trade.",
    );
    expect(gridVerdict([c("a", -5, true), c("b", -9)])).toBe(
      "None of these 2 settings made money; yours lost the least.",
    );
    expect(gridVerdict([c("stop −20%, target 2x", 4), c("b", -9, true)])).toBe(
      "Stop −20%, target 2x did best: +4.0% a trade, against your −9.0%.",
    );
    expect(gridVerdict([c("a", 4, true), c("b", 1)])).toBe(
      "Your exits did best of all their neighbours here.",
    );
    expect(gridVerdict([c("a", null)])).toBe("No setting here made a trade.");
  });
});
