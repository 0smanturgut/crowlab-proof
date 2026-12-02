import { describe, expect, it } from "vitest";
import type { CallRecord, Coingecko } from "../coingecko/client";
import { WSOL } from "../coingecko/history";
import { type CheckedTrade, checkTrade, DUST_SOL, summarizeFillCheck } from "./fillcheck";
import buyTx from "./fixtures/pump-buy.json";
import sellTx from "./fixtures/pump-sell.json";
import { runFillCheck } from "./run";
import {
  decodeBase58,
  encodeBase58,
  PUMP_PROGRAM,
  pumpTradeEvents,
  type RpcTransaction,
  type SolanaRpc,
} from "./solana";

// Two real mainnet transactions (1 Dec 2026), trimmed to the fields the decoder reads.
const BUY = buyTx as RpcTransaction;
const SELL = sellTx as RpcTransaction;

describe("Pump trade events", () => {
  it("round-trips base58", () => {
    expect(encodeBase58(decodeBase58(PUMP_PROGRAM))).toBe(PUMP_PROGRAM);
    expect(encodeBase58(decodeBase58("11"))).toBe("11");
  });

  it("reads a buy and a sell from their transactions", () => {
    const [buy] = pumpTradeEvents(BUY);
    const [sell] = pumpTradeEvents(SELL);
    expect(buy).toMatchObject({ isBuy: true, feeBps: 95, creatorFeeBps: 30, mayhem: false });
    expect(sell).toMatchObject({ isBuy: false, feeBps: 95, creatorFeeBps: 30, mayhem: false });
    expect(buy?.mint.endsWith("pump")).toBe(true);
    expect(buy?.signature).toBe(BUY.transaction.signatures[0]);
    // Pump charges 0.95% + 0.3% of the SOL amount, rounded up to the lamport.
    for (const e of [buy, sell])
      if (e) {
        expect(e.fee).toBe(Math.ceil((e.solAmount * 95) / 10_000));
        expect(Math.abs(e.creatorFee - (e.solAmount * 30) / 10_000)).toBeLessThanOrEqual(1);
      }
  });

  it("ignores failed transactions", () => {
    expect(pumpTradeEvents({ ...BUY, meta: { ...(BUY.meta as object), err: { x: 1 } } })).toEqual(
      [],
    );
  });
});

describe("fill check", () => {
  it("re-prices real trades to within a millionth of a percent", () => {
    for (const tx of [BUY, SELL]) {
      const e = pumpTradeEvents(tx)[0];
      if (!e) throw new Error("no event");
      const t = checkTrade(e, { pool: "p" });
      expect(Math.abs(t.outputErrPct)).toBeLessThan(1e-4);
      expect(Math.abs(t.reservesErrPct)).toBeLessThan(1e-4);
      expect(Math.abs(t.feeErrUnits)).toBeLessThan(2);
      expect(t.engine.feeBps).toBe(t.chain.feeBps);
    }
  });

  it("checks Coingecko's record and the minute candle", () => {
    const e = pumpTradeEvents(BUY)[0];
    if (!e) throw new Error("no event");
    const sol = e.solAmount / 1e9;
    const tokens = e.tokenAmount / 1e6;
    const record = { signature: e.signature, side: "buy" as const, sol, tokens };
    const minute = Math.floor(e.at / 60) * 60;
    const t = checkTrade(e, {
      pool: "p",
      coingecko: record,
      candles: [
        { t: minute, o: 1, h: 1, l: 1, c: 2e-8, v: 1 },
        { t: minute + 60, o: 3e-8, h: 1, l: 1, c: 1, v: 1 },
      ],
    });
    expect(t.coingecko?.matches).toBe(true);
    expect(t.candle).toMatchObject({ close: 2e-8, nextOpen: 3e-8, proofBuyPrice: 3e-8 });
    expect(
      checkTrade(e, { pool: "p", coingecko: { ...record, tokens: tokens + 1 } }).coingecko,
    ).toMatchObject({ matches: false });
    expect(
      checkTrade(e, { pool: "p", coingecko: { ...record, side: "sell" } }).coingecko,
    ).toMatchObject({ matches: false });
  });

  it("scores dust in base units only and counts mayhem trades apart", () => {
    const e = pumpTradeEvents(BUY)[0];
    if (!e) throw new Error("no event");
    const real = checkTrade(e, { pool: "p" });
    const dust: CheckedTrade = { ...real, sizeSol: DUST_SOL / 2, outputErrPct: 50 };
    const mayhem: CheckedTrade = { ...real, mayhem: true, outputErrPct: 90 };
    const s = summarizeFillCheck([real, dust, mayhem]);
    expect(s).toMatchObject({ trades: 3, scored: 1, mayhem: 1 });
    expect(s.output.maxAbsPct).toBeLessThan(1e-4);
  });

  it("runs end to end on Coingecko's trades and the transactions", async () => {
    const e = pumpTradeEvents(BUY)[0];
    if (!e) throw new Error("no event");
    const log: CallRecord[] = [];
    const cg: Coingecko = {
      plan: "public",
      calls: () => log,
      publicUrl: (p) => p,
      async get<T>(path: string): Promise<T> {
        log.push({ endpoint: path, plan: "public", at: 0, status: 200, cached: false });
        if (path.endsWith("/pools"))
          return {
            data: [
              {
                attributes: { address: "pool1", name: "BIBI / SOL" },
                relationships: {
                  base_token: { data: { id: `solana_${e.mint}` } },
                  quote_token: { data: { id: `solana_${WSOL}` } },
                },
              },
            ],
          } as T;
        if (path.endsWith("/trades"))
          return {
            data: [
              {
                attributes: {
                  tx_hash: e.signature,
                  block_timestamp: new Date(e.at * 1000).toISOString(),
                  kind: "buy",
                  from_token_address: WSOL,
                  to_token_address: e.mint,
                  from_token_amount: String(e.solAmount / 1e9),
                  to_token_amount: String(e.tokenAmount / 1e6),
                },
              },
            ],
          } as T;
        return { data: { attributes: { ohlcv_list: [] } } } as T;
      },
    };
    let rpcCalls = 0;
    const rpc: SolanaRpc = {
      host: "rpc.test",
      calls: () => rpcCalls,
      getTransaction: async () => {
        rpcCalls++;
        return BUY;
      },
    };
    const r = await runFillCheck(cg, rpc, {
      poolCount: 1,
      tradesPerPool: 3,
      now: () => e.at * 1000,
    });
    expect(r.trades).toHaveLength(1);
    expect(r.pools).toEqual([{ address: "pool1", mint: e.mint, name: "BIBI / SOL" }]);
    expect(r.trades[0]).toMatchObject({ symbol: "BIBI", coingecko: { matches: true } });
    expect(r.summary.coingecko).toEqual({ checked: 1, matching: 1 });
    expect(r.calls.rpc).toBe(1);
    expect(r.skipped).toEqual([]);
  });
});
