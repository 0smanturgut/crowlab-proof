import {
  buyAt,
  DEFAULT_MARKET,
  type Market,
  marketCapSol,
  reservesAt,
  sellAt,
  venueFeeBps,
} from "../engine";
import type { Candle } from "../engine/types";
import type { PumpTradeEvent } from "./solana";

/**
 * The fill check: real Pump curve trades, read from Solana, re-priced by Proof's engine.
 *
 * For each trade the program's own event gives the curve's reserves just before it, what went in
 * and what came out, and every fee. The engine is handed only the price before the trade and the
 * input, as a backtest would be, and its fill is compared with the chain's. Coingecko's record of
 * the same trade and its minute candle are compared too: the candle is all a backtest sees.
 */

export const FILLCHECK_FORMAT = "crowlab-proof-fillcheck@1";

const LAMPORTS = 1e9;
const TOKEN_UNITS = 1e6;
/**
 * Below this size the program's rounding to whole lamports dominates a percentage error, so
 * dust trades are scored in base units only.
 */
export const DUST_SOL = 0.001;

/** The engine with only Pump's costs: no CrowLab fee, no network fee. */
export const PUMP_ONLY: Market = { ...DEFAULT_MARKET, crowlabFeeBps: 0, networkFeeSol: 0 };

/** Coingecko's record of a trade (the pool trades endpoint), in SOL and whole tokens. */
export interface CoingeckoTrade {
  signature: string;
  side: "buy" | "sell";
  sol: number;
  tokens: number;
}

export interface CheckedTrade {
  signature: string;
  pool: string;
  mint: string;
  symbol: string | null;
  /** Unix seconds. */
  at: number;
  side: "buy" | "sell";
  mayhem: boolean | null;
  chain: {
    /** SOL per token on the curve just before the trade. */
    spotBefore: number;
    virtualSolBefore: number;
    virtualTokensBefore: number;
    /** Buy: SOL paid, fees included. Sell: tokens sold. */
    input: number;
    /** Buy: tokens received. Sell: SOL received, after fees. */
    output: number;
    feeSol: number;
    feeBps: number;
  };
  engine: {
    output: number;
    feeSol: number;
    feeBps: number;
    /** The reserves the engine rebuilds from the price alone. */
    virtualSolAt: number;
    virtualTokensAt: number;
  };
  /** SOL moved before fees: dust trades (under DUST_SOL) are scored in base units only. */
  sizeSol: number;
  /** (engine − chain) / chain, percent. */
  outputErrPct: number;
  /** engine − chain in base units: raw token units for a buy, lamports for a sell. */
  outputErrUnits: number;
  /** engine − chain, lamports. */
  feeErrUnits: number;
  feeErrPct: number;
  reservesErrPct: number;
  coingecko: { sol: number; tokens: number; matches: boolean } | null;
  /** The minute candle that holds the trade, against the curve's real price at the trade. */
  candle: {
    t: number;
    close: number;
    nextOpen: number | null;
    /** What a backtest buying on this candle pays: the close, or the next open if higher. */
    proofBuyPrice: number;
    closeVsChainPct: number;
    proofVsChainPct: number;
  } | null;
}

const errPct = (engine: number, chain: number) =>
  chain === 0 ? (engine === 0 ? 0 : 100) : ((engine - chain) / chain) * 100;

/** Re-prices one chain trade with the engine and compares every part of the fill. */
export function checkTrade(
  e: PumpTradeEvent,
  o: { pool: string; symbol?: string | null; coingecko?: CoingeckoTrade; candles?: Candle[] },
  m: Market = PUMP_ONLY,
): CheckedTrade {
  const sol = e.solAmount / LAMPORTS;
  const tokens = e.tokenAmount / TOKEN_UNITS;
  const vsAfter = e.virtualSolAfter / LAMPORTS;
  const vtAfter = e.virtualTokensAfter / TOKEN_UNITS;
  const vs = e.isBuy ? vsAfter - sol : vsAfter + sol;
  const vt = e.isBuy ? vtAfter + tokens : vtAfter - tokens;
  const spot = vs / vt;
  const feeSol = (e.fee + e.creatorFee) / LAMPORTS;
  const chainFeeBps = e.feeBps + e.creatorFeeBps;

  const input = e.isBuy ? sol + feeSol : tokens;
  const output = e.isBuy ? tokens : sol - feeSol;
  const fill = e.isBuy ? buyAt(m, "curve", spot, input) : sellAt(m, "curve", spot, input);
  const engineOutput = e.isBuy ? fill.tokens : fill.sol;
  const r = reservesAt(m, "curve", spot);

  let coingecko: CheckedTrade["coingecko"] = null;
  if (o.coingecko) {
    const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);
    coingecko = {
      sol: o.coingecko.sol,
      tokens: o.coingecko.tokens,
      matches:
        o.coingecko.side === (e.isBuy ? "buy" : "sell") &&
        close(o.coingecko.sol, sol) &&
        close(o.coingecko.tokens, tokens),
    };
  }

  let candle: CheckedTrade["candle"] = null;
  const minute = Math.floor(e.at / 60) * 60;
  const c = o.candles?.find((x) => x.t === minute);
  if (c) {
    const next = o.candles?.find((x) => x.t === minute + 60) ?? null;
    const proofBuyPrice = Math.max(c.c, next?.o ?? c.c);
    candle = {
      t: c.t,
      close: c.c,
      nextOpen: next?.o ?? null,
      proofBuyPrice,
      closeVsChainPct: errPct(c.c, spot),
      proofVsChainPct: errPct(proofBuyPrice, spot),
    };
  }

  return {
    signature: e.signature,
    pool: o.pool,
    mint: e.mint,
    symbol: o.symbol ?? null,
    at: e.at,
    side: e.isBuy ? "buy" : "sell",
    mayhem: e.mayhem,
    chain: {
      spotBefore: spot,
      virtualSolBefore: vs,
      virtualTokensBefore: vt,
      input,
      output,
      feeSol,
      feeBps: chainFeeBps,
    },
    engine: {
      output: engineOutput,
      feeSol: fill.venueFeeSol,
      feeBps: venueFeeBps(m.fees, "curve", marketCapSol(spot, m.curve)),
      virtualSolAt: r.quote,
      virtualTokensAt: r.base,
    },
    sizeSol: sol,
    outputErrPct: errPct(engineOutput, output),
    outputErrUnits: (engineOutput - output) * (e.isBuy ? TOKEN_UNITS : LAMPORTS),
    feeErrUnits: (fill.venueFeeSol - feeSol) * LAMPORTS,
    feeErrPct: errPct(fill.venueFeeSol, feeSol),
    reservesErrPct: errPct(r.quote, vs),
    coingecko,
    candle,
  };
}

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};
const quantile = (xs: number[], q: number) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
};
const maxAbs = (xs: number[]) => (xs.length ? Math.max(...xs.map(Math.abs)) : null);

export interface FillCheckSummary {
  trades: number;
  buys: number;
  sells: number;
  /** Mayhem-mode trades: a different curve, which the engine does not model yet. */
  mayhem: number;
  /** Standard curve trades of DUST_SOL or more; the unit errors cover every standard trade. */
  scored: number;
  output: {
    medianAbsPct: number | null;
    maxAbsPct: number | null;
    /** Largest miss on a buy, whole tokens, dust included. */
    maxAbsTokens: number | null;
    /** Largest miss on a sell, lamports, dust included. */
    maxAbsLamports: number | null;
  };
  fee: {
    medianAbsPct: number | null;
    maxAbsPct: number | null;
    maxAbsLamports: number | null;
    bpsMatch: number;
  };
  reserves: { maxAbsPct: number | null };
  coingecko: { checked: number; matching: number };
  candle: {
    checked: number;
    medianAbsPct: number | null;
    p90AbsPct: number | null;
    /** Buys where the backtest's price was at or above the real price: it never flatters. */
    proofAtOrAboveShare: number | null;
  };
}

export function summarizeFillCheck(trades: CheckedTrade[]): FillCheckSummary {
  const standard = trades.filter((t) => t.mayhem !== true);
  const scored = standard.filter((t) => t.sizeSol >= DUST_SOL);
  const withCandle = trades.filter((t) => t.candle);
  const buysWithCandle = withCandle.filter((t) => t.side === "buy");
  const cg = trades.filter((t) => t.coingecko);
  const abs = (xs: number[]) => xs.map(Math.abs);
  return {
    trades: trades.length,
    buys: trades.filter((t) => t.side === "buy").length,
    sells: trades.filter((t) => t.side === "sell").length,
    mayhem: trades.length - standard.length,
    scored: scored.length,
    output: {
      medianAbsPct: median(abs(scored.map((t) => t.outputErrPct))),
      maxAbsPct: maxAbs(scored.map((t) => t.outputErrPct)),
      maxAbsTokens: maxAbs(
        standard.filter((t) => t.side === "buy").map((t) => t.outputErrUnits / TOKEN_UNITS),
      ),
      maxAbsLamports: maxAbs(
        standard.filter((t) => t.side === "sell").map((t) => t.outputErrUnits),
      ),
    },
    fee: {
      medianAbsPct: median(abs(scored.map((t) => t.feeErrPct))),
      maxAbsPct: maxAbs(scored.map((t) => t.feeErrPct)),
      maxAbsLamports: maxAbs(standard.map((t) => t.feeErrUnits)),
      bpsMatch: standard.filter((t) => t.engine.feeBps === t.chain.feeBps).length,
    },
    reserves: { maxAbsPct: maxAbs(standard.map((t) => t.reservesErrPct)) },
    coingecko: { checked: cg.length, matching: cg.filter((t) => t.coingecko?.matches).length },
    candle: {
      checked: withCandle.length,
      medianAbsPct: median(abs(withCandle.map((t) => t.candle?.closeVsChainPct ?? 0))),
      p90AbsPct: quantile(abs(withCandle.map((t) => t.candle?.closeVsChainPct ?? 0)), 0.9),
      proofAtOrAboveShare: buysWithCandle.length
        ? buysWithCandle.filter((t) => (t.candle?.proofVsChainPct ?? 0) >= 0).length /
          buysWithCandle.length
        : null,
    },
  };
}

export interface FillCheckReport {
  format: typeof FILLCHECK_FORMAT;
  builtAt: string;
  /** Coingecko plan the trades and candles came from. */
  plan: string;
  /** Solana RPC host the transactions came from. */
  rpcHost: string;
  pools: { address: string; mint: string; name: string }[];
  trades: CheckedTrade[];
  /** Trades picked but not checked, and why: none are dropped quietly. */
  skipped: { signature: string; reason: string }[];
  summary: FillCheckSummary;
  calls: { coingecko: number; rpc: number };
  attribution: string;
}

export const encodeFillCheck = (r: FillCheckReport) => JSON.stringify(r);

export function decodeFillCheck(text: string): FillCheckReport {
  const r = JSON.parse(text) as FillCheckReport;
  if (r?.format !== FILLCHECK_FORMAT) throw new Error("Not a CrowLab Proof fill check.");
  if (!Array.isArray(r.trades) || !r.summary) throw new Error("The fill check is incomplete.");
  return r;
}
