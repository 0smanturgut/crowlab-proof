import {
  ammReservesAt,
  ammSeedReserves,
  type CurveParams,
  cpBuy,
  cpSell,
  curveEndVirtualTokens,
  curveReservesAt,
  marketCapSol,
  PUMP_CURVE,
  type Reserves,
} from "./curve";
import { CROWLAB_FEE_BPS, type FeeSchedule, PUMP_FEES, venueFeeBps } from "./fees";
import type { Venue } from "./types";

/** Everything that turns a price into a fill: pool math and every fee. */
export interface Market {
  curve: CurveParams;
  fees: FeeSchedule;
  /** CrowLab's terminal fee, bps of trade value. */
  crowlabFeeBps: number;
  /** Base fee plus priority fee per transaction, SOL. */
  networkFeeSol: number;
}

export const DEFAULT_MARKET: Market = {
  curve: PUMP_CURVE,
  fees: PUMP_FEES,
  crowlabFeeBps: CROWLAB_FEE_BPS,
  networkFeeSol: 0.0001,
};

/** One simulated buy or sell, every cost itemised. */
export interface Fill {
  side: "buy" | "sell";
  venue: Venue;
  /** Price before the trade, SOL per token. */
  spotPrice: number;
  tokens: number;
  /** Buy: SOL leaving the wallet. Sell: SOL arriving. Both include every fee. */
  sol: number;
  crowlabFeeSol: number;
  venueFeeSol: number;
  networkFeeSol: number;
  /** SOL lost to price impact against the spot price (always >= 0). */
  impactSol: number;
  /** A buy that took the rest of the curve. */
  completesCurve: boolean;
}

/** Pool reserves at a price on a venue. */
export function reservesAt(m: Market, venue: Venue, price: number): Reserves {
  if (venue === "curve") return curveReservesAt(price, m.curve);
  const seed = ammSeedReserves(m.curve);
  return ammReservesAt(price, seed.quote * seed.base);
}

const feeBps = (m: Market, venue: Venue, price: number) =>
  venueFeeBps(m.fees, venue, marketCapSol(price, m.curve));

/**
 * Buy with `solIn` SOL at a spot price. CrowLab's fee comes off the top; Pump and PumpSwap charge
 * their fee on top of what enters the pool, as their programs do.
 */
export function buyAt(m: Market, venue: Venue, price: number, solIn: number): Fill {
  const crowlabFeeSol = (solIn * m.crowlabFeeBps) / 10_000;
  const bps = feeBps(m, venue, price);
  let intoPool = ((solIn - crowlabFeeSol) * 10_000) / (10_000 + bps);
  const r = reservesAt(m, venue, price);
  let tokens = cpBuy(r, intoPool);
  let completesCurve = false;
  if (venue === "curve") {
    const left = r.base - curveEndVirtualTokens(m.curve);
    if (tokens >= left) {
      // Pump sells only what is left and charges only for that.
      tokens = Math.max(0, left);
      intoPool = (r.quote * tokens) / (r.base - tokens);
      completesCurve = true;
    }
  }
  const venueFeeSol = (intoPool * bps) / 10_000;
  const spot = r.quote / r.base;
  return {
    side: "buy",
    venue,
    spotPrice: spot,
    tokens,
    sol: crowlabFeeSol + intoPool + venueFeeSol + m.networkFeeSol,
    crowlabFeeSol,
    venueFeeSol,
    networkFeeSol: m.networkFeeSol,
    impactSol: Math.max(0, intoPool - tokens * spot),
    completesCurve,
  };
}

/**
 * Sell `tokens` at a spot price. Pool fee off the SOL out, then CrowLab's fee. On the curve the
 * price cannot fall below the launch price, so a lower quote is held at that floor.
 */
export function sellAt(m: Market, venue: Venue, price: number, tokens: number): Fill {
  const r = reservesAt(m, venue, price);
  const spot = r.quote / r.base;
  const gross = cpSell(r, tokens);
  const venueFeeSol = (gross * feeBps(m, venue, spot)) / 10_000;
  const crowlabFeeSol = ((gross - venueFeeSol) * m.crowlabFeeBps) / 10_000;
  return {
    side: "sell",
    venue,
    spotPrice: spot,
    tokens,
    sol: Math.max(0, gross - venueFeeSol - crowlabFeeSol - m.networkFeeSol),
    crowlabFeeSol,
    venueFeeSol,
    networkFeeSol: m.networkFeeSol,
    impactSol: Math.max(0, tokens * spot - gross),
    completesCurve: false,
  };
}

/**
 * The largest buy (SOL, all fees included) whose price impact stays at or under `impactPct`.
 * On a constant product, average price / spot − 1 equals (SOL into the pool) / (quote reserve).
 */
export function maxBuyForImpact(m: Market, venue: Venue, price: number, impactPct: number) {
  const r = reservesAt(m, venue, price);
  const intoPool = (impactPct / 100) * r.quote;
  const bps = feeBps(m, venue, price);
  return (intoPool * (1 + bps / 10_000)) / (1 - m.crowlabFeeBps / 10_000);
}
