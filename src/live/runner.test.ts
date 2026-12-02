import { describe, expect, it } from "vitest";
import { curveStartPrice } from "../engine/curve";
import { buyAt, DEFAULT_MARKET, sellAt } from "../engine/fills";
import type { Strategy } from "../engine/strategy";
import { type ArmedRule, type LivePrint, LiveRunner, liveSummary } from "./runner";

const T0 = 1_796_300_000_000;
const START = curveStartPrice();
const M = "Mint1111111111111111111111111111111111111";

const rule = (r: Partial<Strategy> & Pick<Strategy, "entry" | "exit">): ArmedRule => ({
  hash: "h1",
  since: T0 - 1,
  rule: { name: "r", size: { mode: "fixed", sol: 0.1 }, ...r },
});

let n = 0;
const at = (ms: number, price: number, usd = 100, venue: "curve" | "amm" = "curve"): LivePrint => ({
  at: T0 + ms,
  sig: `sig${++n}`,
  price,
  venue,
  usd,
  solUsd: 200,
});

describe("LiveRunner (ADR-0084)", () => {
  it("enters on the first trade a second after the signal, at the worse price, and exits the same way", () => {
    const r = new LiveRunner([
      rule({
        entry: { maxAgeMin: 5 },
        exit: { takeProfitPct: 100, stopLossPct: 50, maxHoldMin: 60 },
      }),
    ]);
    r.born(M, T0);
    expect(r.print(M, at(10_000, 3e-8))).toEqual([]); // the signal
    expect(r.print(M, at(10_500, 3.1e-8))).toEqual([]); // too soon to be the fill
    const fillPrint = at(11_500, 3.2e-8);
    const [opened] = r.print(M, fillPrint);
    expect(opened?.status).toBe("open");
    expect(opened?.entry.price).toBe(3.2e-8);
    expect(opened?.entry.sig).toBe(fillPrint.sig);
    expect(opened?.entry.sol).toBeCloseTo(buyAt(DEFAULT_MARKET, "curve", 3.2e-8, 0.1).sol, 12);

    const trigger = at(20_000, 6.5e-8); // 2x of 3.2e-8 is 6.4e-8
    r.print(M, trigger);
    expect(r.positions()[0]?.exiting?.reason).toBe("take_profit");
    expect(r.print(M, at(20_400, 6.6e-8))).toEqual([]);
    const after = at(21_500, 6e-8);
    const [closed] = r.print(M, after);
    expect(closed).toMatchObject({ status: "closed", exitReason: "take_profit" });
    expect(closed?.exit?.price).toBe(6e-8); // worse than the trigger
    expect(closed?.exit?.sig).toBe(after.sig);
    const tokens = opened?.entry.tokens ?? 0;
    const back = sellAt(DEFAULT_MARKET, "curve", 6e-8, tokens).sol;
    expect(closed?.pnlSol).toBeCloseTo(back - (opened?.entry.sol ?? 0), 12);
    expect(r.positions()).toEqual([]);
  });

  it("fills at the trigger price when no trade comes, and checks the stop before the target", () => {
    const r = new LiveRunner([rule({ entry: {}, exit: { stopLossPct: 30, takeProfitPct: 50 } })]);
    r.born(M, T0);
    r.print(M, at(5_000, 4e-8));
    const [opened] = r.tick(T0 + 10_000); // nobody traded: the signal's price
    expect(opened?.entry.price).toBe(4e-8);
    const gap = at(20_000, 2e-8); // through the 2.8e-8 stop
    r.print(M, gap);
    const [closed] = r.tick(T0 + 25_000);
    expect(closed).toMatchObject({ exitReason: "stop_loss" });
    expect(closed?.exit?.price).toBe(2e-8);
    expect(closed?.exit?.sig).toBe(gap.sig);
  });

  it("sells a take-profit at its target at most, so a gap in the feed cannot inflate it", () => {
    const r = new LiveRunner([rule({ entry: {}, exit: { takeProfitPct: 100 } })]);
    r.born(M, T0);
    r.print(M, at(1_000, 4e-8));
    const [opened] = r.print(M, at(2_500, 4e-8));
    const gap = at(60_000, 2.3e-7); // 5.75x: the trades in between were missed
    r.print(M, gap);
    const [closed] = r.print(M, at(61_500, 2.2e-7));
    expect(closed).toMatchObject({ status: "closed", exitReason: "take_profit" });
    expect(closed?.exit?.price).toBeCloseTo(8e-8, 20); // the 2x target, not 5.5x
    expect(closed?.exit?.sig).toBe(gap.sig);
    const back = sellAt(DEFAULT_MARKET, "curve", 8e-8, opened?.entry.tokens ?? 0).sol;
    expect(closed?.pnlSol).toBeCloseTo(back - (opened?.entry.sol ?? 0), 12);
  });

  it("trails from the high before each trade", () => {
    const r = new LiveRunner([rule({ entry: {}, exit: { trailingStopPct: 25 } })]);
    r.born(M, T0);
    r.print(M, at(1_000, 4e-8));
    r.print(M, at(2_500, 4e-8)); // entry
    r.print(M, at(10_000, 8e-8)); // high
    r.print(M, at(20_000, 6.2e-8)); // 6e-8 is the level
    expect(r.positions()[0]?.exiting).toBeUndefined();
    r.print(M, at(30_000, 5.9e-8));
    expect(r.positions()[0]?.exiting?.reason).toBe("trailing_stop");
  });

  it("sells at the maximum hold at the last price seen", () => {
    const r = new LiveRunner([rule({ entry: {}, exit: { maxHoldMin: 1 } })]);
    r.born(M, T0);
    r.print(M, at(1_000, 4e-8));
    const [opened] = r.print(M, at(2_500, 4e-8));
    const last = at(30_000, 4.4e-8);
    r.print(M, last);
    expect(r.tick(T0 + 2_500 + 59_000)).toEqual([]);
    const [exiting] = r.tick(T0 + 2_500 + 60_000);
    expect(exiting?.exiting).toMatchObject({ reason: "max_hold", price: 4.4e-8, sig: last.sig });
    const [closed] = r.tick(T0 + 2_500 + 66_000);
    expect(closed).toMatchObject({ status: "closed", exitReason: "max_hold" });
    expect(opened?.deadlineReason).toBe("max_hold");
  });

  it("applies the entry rule: deployer record, volume window, change from the launch price, age", () => {
    const r = new LiveRunner([
      rule({
        entry: {
          maxAgeMin: 2,
          minVolumeUsd: 3_000,
          volumeWindowMin: 5,
          minChangePct: 20,
          changeWindowMin: 5,
          maxDeployerPriorLaunches: 3,
        },
        exit: { stopLossPct: 35 },
      }),
    ]);
    r.born(M, T0);
    r.print(M, at(30_000, START * 1.3, 1_000)); // the deployer's record is not in yet
    r.setDeployer(M, 1);
    r.print(M, at(40_000, START * 1.3, 1_500)); // $2,500 in the window: not enough
    r.print(M, at(50_000, START * 1.1, 1_000)); // $3,500, but only 10% up
    expect(r.tick(T0 + 60_000)).toEqual([]);
    r.print(M, at(60_000, START * 1.25, 100)); // $3,600 and 25% up: the signal
    const [opened] = r.tick(T0 + 66_000);
    expect(opened?.entry.price).toBeCloseTo(START * 1.25, 18);

    const serial = "Serial11111111111111111111111111111111111";
    r.born(serial, T0, 9);
    r.print(serial, at(30_000, START * 2, 10_000));
    expect(r.tick(T0 + 40_000)).toEqual([]);

    const late = "Late111111111111111111111111111111111111111";
    r.born(late, T0);
    r.setDeployer(late, 0);
    r.print(late, at(3 * 60_000, START * 2, 10_000)); // older than 2 minutes
    expect(r.tick(T0 + 4 * 60_000)).toEqual([]);
  });

  it("counts only coins launched after the rule was armed", () => {
    const r = new LiveRunner([{ ...rule({ entry: {}, exit: { maxHoldMin: 5 } }), since: T0 + 1 }]);
    r.born(M, T0);
    r.print(M, at(1_000, 4e-8));
    expect(r.tick(T0 + 10_000)).toEqual([]);
  });

  it("closes positions at the last price when the feed is lost, and follows only what it needs", () => {
    const r = new LiveRunner([rule({ entry: { maxAgeMin: 1 }, exit: { maxHoldMin: 30 } })], {
      watchMin: 60,
    });
    const quiet = "Quiet11111111111111111111111111111111111111";
    r.born(M, T0);
    r.born(quiet, T0);
    r.print(M, at(1_000, 4e-8));
    r.print(M, at(2_500, 4e-8));
    const last = at(20_000, 3.5e-8);
    r.print(M, last);
    expect(r.wanted(T0 + 30_000).sort()).toEqual([M, quiet].sort());
    r.tick(T0 + 2 * 60_000);
    expect(r.wanted(T0 + 2 * 60_000)).toEqual([M]); // the quiet coin is past every entry window
    const [closed] = r.lost(M, T0 + 3 * 60_000);
    expect(closed).toMatchObject({ exitReason: "feed_lost", status: "closed" });
    expect(closed?.exit?.price).toBe(3.5e-8);
    expect(closed?.exit?.sig).toBe(last.sig);
    expect(r.wanted(T0 + 3 * 60_000)).toEqual([]);
  });

  it("resumes saved positions after a restart", () => {
    const armed = [rule({ entry: {}, exit: { takeProfitPct: 10 } })];
    const a = new LiveRunner(armed);
    a.born(M, T0);
    a.print(M, at(1_000, 4e-8));
    a.print(M, at(2_500, 4e-8));
    const saved = JSON.parse(JSON.stringify(a.positions()));
    const b = new LiveRunner(armed);
    b.restore(saved);
    expect(b.wanted(T0 + 10 * 60_000)).toEqual([M]);
    b.print(M, at(5_000, 4.5e-8));
    const [closed] = b.print(M, at(7_000, 4.5e-8));
    expect(closed).toMatchObject({ exitReason: "take_profit" });
    expect(liveSummary([closed as never])).toMatchObject({ trades: 1, wins: 1, open: 0 });
  });
});
