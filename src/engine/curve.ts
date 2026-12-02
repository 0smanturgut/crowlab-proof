/**
 * Pump bonding-curve and PumpSwap pool math, rebuilt from price alone.
 *
 * A Pump curve is a constant product on virtual reserves: vSol · vTok = k for the whole life of
 * the curve. So a single price p = vSol / vTok fixes both reserves: vSol = √(k·p), vTok = √(k/p).
 * That lets a backtest price its own buy and sell exactly at any candle, with no order-book
 * guesses. Results match Pump's SDK (see curve.test.ts).
 *
 * Amounts are whole units (SOL, tokens) as floating point. That is precise to well under one
 * token base unit for any realistic trade.
 */

export interface CurveParams {
  /** SOL in the curve's virtual reserves at launch. */
  initialVirtualSol: number;
  /** Tokens in the curve's virtual reserves at launch. */
  initialVirtualTokens: number;
  /** Tokens the curve can sell before it completes. */
  initialRealTokens: number;
  totalSupply: number;
  /** SOL Pump keeps when the curve migrates to PumpSwap. */
  migrationFeeSol: number;
}

/**
 * Read from Pump's `Global` account on Solana mainnet on 2026-12-02 (ADR-0082): 30 SOL and
 * 1,073,000,000 virtual tokens, 793,100,000 sellable, 1,000,000,000 supply, 0.015000001 SOL
 * migration fee. A run can pass newer values read from chain.
 */
export const PUMP_CURVE: CurveParams = {
  initialVirtualSol: 30,
  initialVirtualTokens: 1_073_000_000,
  initialRealTokens: 793_100_000,
  totalSupply: 1_000_000_000,
  migrationFeeSol: 0.015000001,
};

export interface Reserves {
  /** Quote side (SOL). */
  quote: number;
  /** Token side. */
  base: number;
}

/** The curve's invariant k = vSol · vTok. */
export const curveK = (p: CurveParams = PUMP_CURVE) => p.initialVirtualSol * p.initialVirtualTokens;

/** Virtual tokens left in the curve at the moment it completes. */
export const curveEndVirtualTokens = (p: CurveParams = PUMP_CURVE) =>
  p.initialVirtualTokens - p.initialRealTokens;

/** Price (SOL per token) at launch. */
export const curveStartPrice = (p: CurveParams = PUMP_CURVE) =>
  p.initialVirtualSol / p.initialVirtualTokens;

/** Price (SOL per token) at which the curve completes and the coin graduates. */
export function curveEndPrice(p: CurveParams = PUMP_CURVE) {
  const end = curveEndVirtualTokens(p);
  return curveK(p) / (end * end);
}

/** Curve reserves at a price, clamped to the curve's range. */
export function curveReservesAt(price: number, p: CurveParams = PUMP_CURVE): Reserves {
  const clamped = Math.min(Math.max(price, curveStartPrice(p)), curveEndPrice(p));
  const k = curveK(p);
  return { quote: Math.sqrt(k * clamped), base: Math.sqrt(k / clamped) };
}

/** Share of the curve's sellable tokens already bought, 0..1. */
export function curveProgress(price: number, p: CurveParams = PUMP_CURVE) {
  const { base } = curveReservesAt(price, p);
  return Math.min(1, Math.max(0, (p.initialVirtualTokens - base) / p.initialRealTokens));
}

/** Market cap in SOL: price times total supply. */
export const marketCapSol = (price: number, p: CurveParams = PUMP_CURVE) => price * p.totalSupply;

/**
 * Reserves the canonical PumpSwap pool starts with when a curve migrates: the tokens the curve
 * never sold, and the SOL it collected minus Pump's migration fee.
 */
export function ammSeedReserves(p: CurveParams = PUMP_CURVE): Reserves {
  const end = curveEndVirtualTokens(p);
  const realSol = curveK(p) / end - p.initialVirtualSol;
  return { quote: realSol - p.migrationFeeSol, base: p.totalSupply - p.initialRealTokens };
}

/**
 * Pool reserves at a price for a constant-product pool with invariant k. For a PumpSwap pool
 * this assumes no liquidity was added or removed since migration (an estimate, labelled as such).
 */
export function ammReservesAt(price: number, k: number): Reserves {
  return { quote: Math.sqrt(k * price), base: Math.sqrt(k / price) };
}

/** Tokens out for `quoteIn` that actually enters the pool (fees already taken). */
export const cpBuy = (r: Reserves, quoteIn: number) => (r.base * quoteIn) / (r.quote + quoteIn);

/** Quote out (before fees) for selling `baseIn` tokens. */
export const cpSell = (r: Reserves, baseIn: number) => (r.quote * baseIn) / (r.base + baseIn);
