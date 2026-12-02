import { describe, expect, it } from "vitest";
import { PUMP_FEES, venueFeeBps } from "./fees";

describe("venue fees by market cap", () => {
  it("charges 1.25% on the curve", () => {
    expect(venueFeeBps(PUMP_FEES, "curve", 30)).toBe(125);
    expect(venueFeeBps(PUMP_FEES, "curve", 400)).toBe(125);
  });

  it("walks PumpSwap's tiers", () => {
    expect(venueFeeBps(PUMP_FEES, "amm", 411)).toBe(125); // just graduated
    expect(venueFeeBps(PUMP_FEES, "amm", 420)).toBe(120);
    expect(venueFeeBps(PUMP_FEES, "amm", 5_000)).toBe(100);
    expect(venueFeeBps(PUMP_FEES, "amm", 1_000_000)).toBe(30);
  });

  it("keeps tiers in ascending order", () => {
    for (const tiers of [PUMP_FEES.curve, PUMP_FEES.amm]) {
      expect(tiers[0]?.fromMarketCapSol).toBe(0);
      for (let i = 1; i < tiers.length; i++)
        expect(tiers[i]?.fromMarketCapSol).toBeGreaterThan(tiers[i - 1]?.fromMarketCapSol ?? 0);
    }
  });
});
