import { describe, expect, it } from "vitest";
import { encodeBase58 } from "../check/solana";
import { DATASET_FORMAT, type Dataset } from "../dataset/dataset";
import { curveStartPrice } from "../engine/curve";
import type { Strategy } from "../engine/strategy";
import type { Candle, CoinHistory } from "../engine/types";
import {
  COMMIT_PREFIX,
  canonicalJson,
  commitMemo,
  commitmentFromTransaction,
  MEMO_PROGRAM,
  type MemoTransaction,
  normalizeRule,
  parseCommitMemo,
  ruleHash,
  verifyCommitment,
} from "./commit";
import { forwardTest, mergeDatasets, splitByCommitment } from "./forward";

const RULE: Strategy = {
  name: "Early pump",
  entry: { minMarketCapUsd: 5_000, maxAgeMin: 30 },
  exit: { stopLossPct: 30, takeProfitPct: 100 },
  size: { mode: "fixed", sol: 0.1 },
};
const SIGNER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

function memoTx(memos: string[], o: { err?: unknown; program?: string } = {}): MemoTransaction {
  return {
    slot: 391_000_000,
    blockTime: 1_796_200_000,
    transaction: {
      signatures: ["5sig"],
      message: {
        accountKeys: [SIGNER, o.program ?? MEMO_PROGRAM],
        instructions: memos.map((m) => ({
          programIdIndex: 1,
          accounts: [0],
          data: encodeBase58(new TextEncoder().encode(m)),
        })),
      },
    },
    meta: { err: o.err ?? null },
  };
}

describe("commitments", () => {
  it("hashes the same rule to the same text, whatever the key order or extra fields", async () => {
    const shuffled = {
      size: { sol: 0.1, mode: "fixed" },
      exit: { takeProfitPct: 100, stopLossPct: 30, junk: 1 },
      entry: { maxAgeMin: 30, minMarketCapUsd: 5_000, venue: "nowhere" },
      name: "  Early   pump ",
      extra: "ignored",
    };
    const a = normalizeRule(RULE);
    const b = normalizeRule(shuffled);
    expect(canonicalJson(b)).toBe(canonicalJson(a));
    expect(await ruleHash(b)).toBe(await ruleHash(a));
    expect(await ruleHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(await ruleHash({ ...a, exit: { ...a.exit, stopLossPct: 31 } })).not.toBe(
      await ruleHash(a),
    );
  });

  it("refuses rules the engine could not test", () => {
    expect(() => normalizeRule({ ...RULE, name: "" })).toThrow(/name/);
    expect(() => normalizeRule({ ...RULE, exit: {} })).toThrow(/exit/);
    expect(() => normalizeRule({ ...RULE, name: "x".repeat(61) })).toThrow(/60/);
  });

  it("reads a commitment from a transaction and checks it against the rule", async () => {
    const hash = await ruleHash(normalizeRule(RULE));
    const memo = commitMemo(hash);
    expect(parseCommitMemo(memo)).toBe(hash);
    expect(parseCommitMemo(`${COMMIT_PREFIX}xyz`)).toBeNull();
    const c = await verifyCommitment(memoTx(["gm", memo]), normalizeRule(RULE));
    expect(c).toEqual({
      hash,
      signature: "5sig",
      signer: SIGNER,
      slot: 391_000_000,
      blockTime: 1_796_200_000,
    });
    const other = normalizeRule({ ...RULE, name: "Other" });
    await expect(verifyCommitment(memoTx([memo]), other)).rejects.toThrow(/different rule/);
  });

  it("ignores failed transactions, other programs and double commitments", async () => {
    const memo = commitMemo(await ruleHash(normalizeRule(RULE)));
    expect(commitmentFromTransaction(memoTx([memo], { err: { x: 1 } }))).toBeNull();
    expect(commitmentFromTransaction(memoTx([memo], { program: SIGNER }))).toBeNull();
    expect(commitmentFromTransaction(memoTx([memo, memo]))).toBeNull();
    expect(commitmentFromTransaction(memoTx(["hello"]))).toBeNull();
  });
});

const P0 = curveStartPrice();
const DAY = 86_400;

/** One coin that doubles fast, launched at `t0`. */
function winner(mint: string, t0: number): CoinHistory {
  const path: [number, number, number, number][] = [
    [1, 1, 1, 1],
    [1, 2, 1, 2],
    [2, 2, 2, 2],
    [2, 4.5, 2, 4.4],
    ...Array.from({ length: 60 }, () => [40, 40, 40, 40] as [number, number, number, number]),
  ];
  const candles: Candle[] = path.map(([o, h, l, c], i) => ({
    t: t0 + i * 60,
    o: o * P0,
    h: h * P0,
    l: l * P0,
    c: c * P0,
    v: 1,
  }));
  return {
    mint,
    createdAt: t0,
    series: [{ venue: "curve", pool: `${mint}-c`, resolution: 60, candles, source: "coingecko" }],
    dataUntil: t0 + 2 * DAY,
  };
}

function day(from: number, mints: string[]): Dataset {
  const iso = (t: number) => new Date(t * 1000).toISOString();
  return {
    format: DATASET_FORMAT,
    builtAt: iso(from + 3 * DAY),
    plan: "public",
    universe: {
      source: "test",
      window: { from: iso(from), to: iso(from + DAY) },
      total: 100,
      mayhem: 40,
      sample: { size: mints.length, every: 60 / mints.length, offset: 0 },
      trackingSince: null,
    },
    launches: mints.map((mint, i) => ({
      mint,
      createdAt: from + 600 * (i + 1),
    })) as Dataset["launches"],
    hoursPerCoin: 48,
    coins: mints.map((m, i) => winner(m, from + 600 * (i + 1))),
    missing: [],
    solUsd: [[from, 100]],
    calls: { total: 3, cached: 0 },
    attribution: "test",
  };
}

describe("forward test", () => {
  const D1 = 1_796_169_600; // 2026-12-02 00:00 UTC
  const days = [day(D1, ["a", "b"]), day(D1 + DAY, ["c"]), day(D1 + 2 * DAY, ["d", "e", "f"])];

  it("splits days by the commitment, leaving out the day it fell in", () => {
    const s = splitByCommitment(
      days.map((d) => d.universe),
      D1 + DAY + 3600,
    );
    expect(s.before.map((d) => d.window.from)).toEqual([days[0]?.universe.window.from]);
    expect(s.during).toHaveLength(1);
    expect(s.after).toHaveLength(1);
  });

  it("merges days into one dataset", () => {
    const m = mergeDatasets(days);
    expect(m.coins).toHaveLength(6);
    expect(m.universe.total).toBe(300);
    expect(m.universe.window).toEqual({
      from: days[0]?.universe.window.from,
      to: days[2]?.universe.window.to,
    });
  });

  it("tests the rule before and after the commitment separately", () => {
    const r = forwardTest(RULE, D1 + DAY, days);
    expect(r).toMatchObject({ beforeDays: 1, afterDays: 2, duringDays: 0 });
    expect(r.before?.all.trades).toBe(2);
    expect(r.after?.all.trades).toBe(4);
    expect(forwardTest(RULE, D1 + 10 * DAY, days).after).toBeNull();
  });
});
