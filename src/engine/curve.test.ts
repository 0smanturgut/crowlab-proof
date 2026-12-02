import { describe, expect, it } from "vitest";
import {
  ammSeedReserves,
  curveEndPrice,
  curveProgress,
  curveStartPrice,
  marketCapSol,
  PUMP_CURVE,
} from "./curve";
import { buyAt, DEFAULT_MARKET, type Market, maxBuyForImpact, reservesAt, sellAt } from "./fills";

/** Pump fees only, so results compare with Pump's SDK. */
const pumpOnly: Market = { ...DEFAULT_MARKET, crowlabFeeBps: 0, networkFeeSol: 0 };

/** Price after a buy that put `solIn` (fees already taken) into a curve at `price`. */
function priceAfterBuy(price: number, intoCurve: number, tokens: number) {
  const r = reservesAt(pumpOnly, "curve", price);
  return (r.quote + intoCurve) / (r.base - tokens);
}

// Reference numbers from @pump-fun/pump-sdk 4.3.1 (getBuyTokenAmountFromSolAmount and
// getSellSolAmountFromTokenAmount) with Pump's mainnet Global and fee config, read 2026-12-02.
describe("Pump curve math matches Pump's SDK", () => {
  const fresh = curveStartPrice();

  it.each([
    [1, 34_199_203.154141, 0.975308639],
    [0.1, 3_520_918.746848, 0.097530862],
    [5, 151_660_777.334045, 4.876543207],
  ])("buys %d SOL on a fresh curve and sells back", (sol, sdkTokens, sdkSellBack) => {
    const buy = buyAt(pumpOnly, "curve", fresh, sol);
    expect(buy.tokens).toBeCloseTo(sdkTokens, -1); // within 5 tokens of 1e6+
    expect(Math.abs(buy.tokens / sdkTokens - 1)).toBeLessThan(1e-7);
    const intoCurve = (sol * 10_000) / 10_125;
    const after = priceAfterBuy(fresh, intoCurve, buy.tokens);
    const sell = sellAt(pumpOnly, "curve", after, buy.tokens);
    expect(Math.abs(sell.sol / sdkSellBack - 1)).toBeLessThan(1e-7);
  });

  it("matches a curve that is partly bought", () => {
    // 60 SOL virtual, 536,500,000 virtual tokens.
    const price = 60 / 536_500_000;
    const buy = buyAt(pumpOnly, "curve", price, 2);
    expect(Math.abs(buy.tokens / 17_099_601.57707 - 1)).toBeLessThan(1e-7);
    const sell = sellAt(pumpOnly, "curve", price, 50_000_000);
    expect(Math.abs(sell.sol / 5.051150894 - 1)).toBeLessThan(1e-7);
  });
});

describe("curve shape", () => {
  it("starts at 0% and completes at 100%", () => {
    expect(curveProgress(curveStartPrice())).toBe(0);
    expect(curveProgress(curveEndPrice())).toBeCloseTo(1, 12);
    expect(marketCapSol(curveStartPrice())).toBeCloseTo(27.96, 2);
  });

  it("seeds PumpSwap at the price the curve ends at", () => {
    const seed = ammSeedReserves();
    expect(seed.base).toBe(206_900_000);
    expect(seed.quote).toBeCloseTo(84.99, 2);
    expect(seed.quote / seed.base / curveEndPrice() - 1).toBeLessThan(0.0002);
    expect(PUMP_CURVE.totalSupply).toBe(1_000_000_000);
  });

  it("sells only what is left on the curve and charges only for that", () => {
    const nearEnd = curveEndPrice() * 0.999;
    const buy = buyAt(pumpOnly, "curve", nearEnd, 50);
    expect(buy.completesCurve).toBe(true);
    expect(buy.sol).toBeLessThan(50);
  });
});

describe("fees and impact", () => {
  it("itemises every fee and shows impact", () => {
    const buy = buyAt(DEFAULT_MARKET, "curve", curveStartPrice(), 1);
    expect(buy.crowlabFeeSol).toBeCloseTo(0.008, 9);
    expect(buy.venueFeeSol).toBeCloseTo(((1 - 0.008) * 125) / 10_125, 9);
    expect(buy.networkFeeSol).toBe(0.0001);
    expect(buy.sol).toBeCloseTo(1.0001, 9);
    expect(buy.impactSol).toBeGreaterThan(0);
  });

  it("finds the largest buy under a price impact", () => {
    const price = 60 / 536_500_000;
    const sol = maxBuyForImpact(DEFAULT_MARKET, "curve", price, 2);
    const buy = buyAt(DEFAULT_MARKET, "curve", price, sol);
    const intoCurve = buy.sol - buy.crowlabFeeSol - buy.venueFeeSol - buy.networkFeeSol;
    const avg = intoCurve / buy.tokens;
    expect((avg / price - 1) * 100).toBeCloseTo(2, 6);
  });
});
