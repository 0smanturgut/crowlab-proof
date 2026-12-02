import type { Venue } from "./types";

/** One fee tier, in basis points of the trade. */
export interface VenueFees {
  lpBps: number;
  protocolBps: number;
  creatorBps: number;
}

export interface FeeTier extends VenueFees {
  /** The tier applies from this market cap (SOL) upwards, until the next tier. */
  fromMarketCapSol: number;
}

export interface FeeSchedule {
  /** Ascending by `fromMarketCapSol`; the first tier starts at 0. */
  curve: FeeTier[];
  amm: FeeTier[];
  /** Where and when the schedule was read. */
  source: string;
}

const tier = (
  fromMarketCapSol: number,
  lpBps: number,
  protocolBps: number,
  creatorBps: number,
) => ({
  fromMarketCapSol,
  lpBps,
  protocolBps,
  creatorBps,
});

/**
 * Pump's fee configs, read on Solana mainnet on 2026-12-02 (ADR-0082). Curve: Pump fee config,
 * one tier (protocol 95, creator 30 bps). PumpSwap: the AMM fee config's market-cap tiers
 * (LP / protocol / creator bps), thresholds rounded to whole SOL.
 */
export const PUMP_FEES: FeeSchedule = {
  curve: [tier(0, 0, 95, 30)],
  amm: [
    tier(0, 2, 93, 30),
    tier(420, 20, 5, 95),
    tier(1_470, 20, 5, 90),
    tier(2_460, 20, 5, 85),
    tier(3_440, 20, 5, 80),
    tier(4_420, 20, 5, 75),
    tier(9_820, 20, 5, 70),
    tier(14_740, 20, 5, 65),
    tier(19_650, 20, 5, 60),
    tier(24_560, 20, 5, 55),
    tier(29_470, 20, 5, 50),
    tier(34_380, 20, 5, 45),
    tier(39_300, 20, 5, 40),
    tier(44_210, 20, 5, 35),
    tier(49_120, 20, 5, 30),
    tier(54_030, 20, 5, 28),
    tier(58_940, 20, 5, 25),
    tier(63_860, 20, 5, 23),
    tier(68_770, 20, 5, 20),
    tier(73_681, 20, 5, 18),
    tier(78_590, 20, 5, 15),
    tier(83_500, 20, 5, 13),
    tier(88_400, 20, 5, 10),
    tier(93_330, 20, 5, 8),
    tier(98_240, 20, 5, 5),
  ],
  source: "Pump fee configs on Solana mainnet, read 2026-12-02",
};

/** CrowLab's terminal fee (ADR-0009): 0.8% of trade value, shown in paper trading too. */
export const CROWLAB_FEE_BPS = 80;

/** Total venue fee (bps) for a trade at a given market cap. */
export function venueFeeBps(schedule: FeeSchedule, venue: Venue, marketCapSol: number): number {
  const tiers = venue === "curve" ? schedule.curve : schedule.amm;
  let chosen = tiers[0];
  for (const t of tiers) if (marketCapSol >= t.fromMarketCapSol) chosen = t;
  return chosen ? chosen.lpBps + chosen.protocolBps + chosen.creatorBps : 0;
}
