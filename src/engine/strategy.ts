/**
 * A trading rule in CrowLab's own vocabulary: the same filters as Pulse and the same exits as
 * live orders, so a tested rule can be armed as it is. Plain JSON, so it can be shared.
 */

export interface EntryRule {
  /** Coin age at the signal, minutes. */
  minAgeMin?: number;
  maxAgeMin?: number;
  minMarketCapUsd?: number;
  maxMarketCapUsd?: number;
  /** Bonding-curve progress, percent. A rule with either bound only enters on the curve. */
  minProgressPct?: number;
  maxProgressPct?: number;
  /** USD volume over the last `volumeWindowMin` minutes (default 5). */
  minVolumeUsd?: number;
  volumeWindowMin?: number;
  /** Price change over the last `changeWindowMin` minutes (default 5), percent. */
  minChangePct?: number;
  changeWindowMin?: number;
  /** Skip serial launchers: the deployer's earlier launches, at most this many. */
  maxDeployerPriorLaunches?: number;
  /** Where the entry may happen. Default "any". */
  venue?: "curve" | "amm" | "any";
}

export interface ExitRule {
  /** Sell if the price falls this far below the entry price, percent. */
  stopLossPct?: number;
  /** Sell when the price rises this far above the entry price, percent (100 = 2x). */
  takeProfitPct?: number;
  /** Sell if the price falls this far below its highest point since entry, percent. */
  trailingStopPct?: number;
  /** Sell this many minutes after entry at the latest. */
  maxHoldMin?: number;
}

export type SizeRule =
  | { mode: "fixed"; sol: number }
  /** As much as stays under `impactPct` price impact, never more than `maxSol`. */
  | { mode: "maxImpact"; impactPct: number; maxSol: number };

export interface Strategy {
  name: string;
  entry: EntryRule;
  exit: ExitRule;
  size: SizeRule;
}

/** Problems that make a strategy meaningless; empty when it is fine. */
export function strategyProblems(s: Strategy): string[] {
  const out: string[] = [];
  const pos = (v: number | undefined, label: string) => {
    if (v !== undefined && !(Number.isFinite(v) && v > 0)) out.push(`${label} must be above 0.`);
  };
  const { entry: e, exit: x, size } = s;
  pos(x.stopLossPct, "Stop-loss");
  pos(x.takeProfitPct, "Take-profit");
  pos(x.trailingStopPct, "Trailing stop");
  pos(x.maxHoldMin, "Maximum hold");
  if (x.stopLossPct !== undefined && x.stopLossPct >= 100)
    out.push("Stop-loss must be under 100%.");
  if (x.trailingStopPct !== undefined && x.trailingStopPct >= 100)
    out.push("Trailing stop must be under 100%.");
  if (
    x.stopLossPct === undefined &&
    x.takeProfitPct === undefined &&
    x.trailingStopPct === undefined &&
    x.maxHoldMin === undefined
  )
    out.push("Add at least one exit: stop-loss, take-profit, trailing stop or maximum hold.");
  if (size.mode === "fixed") pos(size.sol, "Buy size");
  else {
    pos(size.impactPct, "Price impact");
    pos(size.maxSol, "Largest buy");
  }
  const range = (lo: number | undefined, hi: number | undefined, label: string) => {
    if (lo !== undefined && hi !== undefined && lo > hi)
      out.push(`${label}: minimum is above maximum.`);
  };
  range(e.minAgeMin, e.maxAgeMin, "Age");
  range(e.minMarketCapUsd, e.maxMarketCapUsd, "Market cap");
  range(e.minProgressPct, e.maxProgressPct, "Curve progress");
  return out;
}
