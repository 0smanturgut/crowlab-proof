import { DEFAULT_MARKET, type Market } from "./fills";
import {
  type CoinResult,
  type ExitReason,
  type SimOptions,
  simulateCoin,
  type Trade,
} from "./simulate";
import { type Strategy, strategyProblems } from "./strategy";
import type { CoinHistory, SolUsd } from "./types";

export interface BacktestOptions {
  solUsd: SolUsd;
  market?: Partial<Market>;
  /** Default 24 hours. */
  horizonMin?: number;
  /** Default 24 hours. */
  observeMin?: number;
  /** Default $10,000. */
  aliveMinMarketCapUsd?: number;
  /** Default 90%. */
  aliveMaxFallPct?: number;
}

export interface Summary {
  coins: number;
  coinsWithData: number;
  coinsNoData: number;
  coinsAlive: number;
  coinsDead: number;
  trades: number;
  wins: number;
  winRatePct: number;
  /** SOL spent on entries, fees included. */
  investedSol: number;
  pnlSol: number;
  /** Each trade's PnL at the SOL price when it closed. */
  pnlUsd: number;
  returnOnInvestedPct: number;
  avgReturnPct: number;
  medianReturnPct: number;
  bestReturnPct: number;
  worstReturnPct: number;
  /** Gross wins over gross losses; null when nothing lost. */
  profitFactor: number | null;
  /** Largest fall of cumulative PnL from a peak, trades in exit order. */
  maxDrawdownSol: number;
  fees: { crowlabSol: number; venueSol: number; networkSol: number };
  /** SOL lost to price impact on both sides. */
  impactSol: number;
  exits: Record<ExitReason, number>;
  tradesInDeadCoins: number;
}

export interface BacktestResult {
  strategy: Strategy;
  /** Every coin in the list, dead ones included. */
  all: Summary;
  /** The same trades, counting only coins still alive at the end: what a survivors-only test sees. */
  survivorsOnly: Summary;
  /** Survivors-only average return minus the real one, percentage points. */
  survivorshipGapPct: number;
  trades: Trade[];
  coins: CoinResult[];
  /** Plain-language assumptions, shown next to the result. */
  assumptions: string[];
}

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function summarize(coins: CoinResult[], solUsd: SolUsd): Summary {
  const trades = coins.flatMap((c) => (c.trade ? [c.trade] : []));
  const returns = trades.map((t) => t.returnPct);
  const invested = sum(trades.map((t) => t.entry.sol));
  const pnl = sum(trades.map((t) => t.pnlSol));
  const wins = trades.filter((t) => t.pnlSol > 0);
  const grossWin = sum(wins.map((t) => t.pnlSol));
  const grossLoss = -sum(trades.filter((t) => t.pnlSol < 0).map((t) => t.pnlSol));
  let peak = 0;
  let equity = 0;
  let maxDrawdownSol = 0;
  for (const t of [...trades].sort((a, b) => a.exitAt - b.exitAt)) {
    equity += t.pnlSol;
    peak = Math.max(peak, equity);
    maxDrawdownSol = Math.max(maxDrawdownSol, peak - equity);
  }
  const exits: Record<ExitReason, number> = {
    stop_loss: 0,
    trailing_stop: 0,
    take_profit: 0,
    max_hold: 0,
    horizon: 0,
    data_end: 0,
  };
  for (const t of trades) exits[t.exitReason]++;
  return {
    coins: coins.length,
    coinsWithData: coins.filter((c) => c.status !== "no_data").length,
    coinsNoData: coins.filter((c) => c.status === "no_data").length,
    coinsAlive: coins.filter((c) => c.status === "alive").length,
    coinsDead: coins.filter((c) => c.status === "dead").length,
    trades: trades.length,
    wins: wins.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : 0,
    investedSol: invested,
    pnlSol: pnl,
    pnlUsd: sum(trades.map((t) => t.pnlSol * solUsd(t.exitAt))),
    returnOnInvestedPct: invested > 0 ? (pnl / invested) * 100 : 0,
    avgReturnPct: returns.length ? sum(returns) / returns.length : 0,
    medianReturnPct: median(returns),
    bestReturnPct: returns.length ? Math.max(...returns) : 0,
    worstReturnPct: returns.length ? Math.min(...returns) : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    maxDrawdownSol,
    fees: {
      crowlabSol: sum(trades.map((t) => t.entry.crowlabFeeSol + t.exit.crowlabFeeSol)),
      venueSol: sum(trades.map((t) => t.entry.venueFeeSol + t.exit.venueFeeSol)),
      networkSol: sum(trades.map((t) => t.entry.networkFeeSol + t.exit.networkFeeSol)),
    },
    impactSol: sum(trades.map((t) => t.entry.impactSol + t.exit.impactSol)),
    exits,
    tradesInDeadCoins: trades.filter((t) => !t.coinAlive).length,
  };
}

/** Tests a strategy on every coin given, then on the survivors alone, with the same trades. */
export function backtest(
  coins: CoinHistory[],
  strategy: Strategy,
  options: BacktestOptions,
): BacktestResult {
  const problems = strategyProblems(strategy);
  if (problems.length) throw new Error(problems.join(" "));
  const market: Market = { ...DEFAULT_MARKET, ...options.market };
  const sim: SimOptions = {
    market,
    solUsd: options.solUsd,
    horizonMin: options.horizonMin ?? 24 * 60,
    observeMin: options.observeMin ?? 24 * 60,
    aliveMinMarketCapUsd: options.aliveMinMarketCapUsd ?? 10_000,
    aliveMaxFallPct: options.aliveMaxFallPct ?? 90,
  };
  const results = coins.map((c) => simulateCoin(c, strategy, sim));
  const all = summarize(results, options.solUsd);
  const survivorsOnly = summarize(
    results.filter((c) => c.status === "alive"),
    options.solUsd,
  );
  return {
    strategy,
    all,
    survivorsOnly,
    survivorshipGapPct: survivorsOnly.avgReturnPct - all.avgReturnPct,
    trades: results.flatMap((c) => (c.trade ? [c.trade] : [])),
    coins: results,
    assumptions: [
      "The coin list is every launch in the period, including coins that died.",
      "Entry at the signal candle's close, or the next minute's open if trading went on and it was higher.",
      "A coin that moved to PumpSwap inside a minute is priced from PumpSwap's close for that minute: by then its curve could no longer be bought.",
      "Inside a candle, the stop is checked before the target. A gap through the stop sells at the open.",
      "A trailing stop follows the highs of earlier candles only.",
      "An open position at the end is sold into the pool at the last price, so a dead coin is worth what selling it returns.",
      `Fees: CrowLab ${market.crowlabFeeBps / 100}%, Pump and PumpSwap fees by market cap (${market.fees.source}), ${market.networkFeeSol} SOL network fee per transaction.`,
      "Pump curve fills are exact (reserves rebuilt from price). PumpSwap fills assume no liquidity was added or removed after migration.",
      "Simulated trades do not move the prices that follow.",
      `A coin counts as alive if, ${Math.round(sim.observeMin / 60)} h after launch, its market cap was at least $${sim.aliveMinMarketCapUsd.toLocaleString("en-US")} and it was less than ${sim.aliveMaxFallPct}% below its high.`,
    ],
  };
}
