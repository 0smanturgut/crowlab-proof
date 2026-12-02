import type { Coverage, Dataset, DatasetBacktest } from "../dataset/dataset";
import type { Summary } from "../engine/backtest";

/** Plain-text reports for the command line. Pure, so they can be tested. */

const pct = (v: number, signed = true) =>
  `${signed && v > 0 ? "+" : ""}${v.toFixed(1)}%`.replace("-", "−");
const sol = (v: number, signed = true) =>
  `${signed && v > 0 ? "+" : ""}${v.toFixed(3)} SOL`.replace("-", "−");
const int = (v: number) => v.toLocaleString("en-US");
const date = (iso: string) => iso.replace("T", " ").slice(0, 16);

const ORDINAL = (n: number) => {
  const tail =
    n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${int(n)}${tail}`;
};

export function formatCoverage(d: Dataset, c: Coverage): string[] {
  const u = d.universe;
  const which =
    u.sample.every > 1
      ? `every ${ORDINAL(u.sample.every)} of the ${int(c.eligible)}`
      : `all ${int(c.eligible)}`;
  const delay =
    c.firstCandleDelayMedianMin === null
      ? ""
      : `; the first candle comes a median ${c.firstCandleDelayMedianMin.toFixed(1)} min after launch`;
  return [
    `Coins:    ${int(c.sampled)} launches: ${which} standard Pump launches between ${date(u.window.from)} and ${date(u.window.to)} UTC.`,
    ...(c.mayhem
      ? [
          `          ${int(c.mayhem)} more were mayhem-mode launches (a different curve), not tested yet.`,
        ]
      : []),
    `Coverage: ${int(c.withCandles)} with Coingecko candles (${c.withCandlesPct.toFixed(1)}%), ${int(c.noCandles)} with none (tested as no trade), ${int(c.graduated)} reached PumpSwap${delay}.`,
    ...(c.excluded || c.failed
      ? [
          `          ${int(c.excluded)} left out (not quoted in SOL), ${int(c.failed)} failed to load${c.failed ? ": rebuild with --resume to retry them" : ""}.`,
        ]
      : []),
  ];
}

const ROWS: [string, (s: Summary) => string][] = [
  ["Coins counted", (s) => int(s.coins)],
  ["Trades", (s) => int(s.trades)],
  ["Win rate", (s) => (s.trades ? pct(s.winRatePct, false) : "–")],
  ["Average trade", (s) => (s.trades ? pct(s.avgReturnPct) : "–")],
  ["Median trade", (s) => (s.trades ? pct(s.medianReturnPct) : "–")],
  ["Best / worst", (s) => (s.trades ? `${pct(s.bestReturnPct)} / ${pct(s.worstReturnPct)}` : "–")],
  ["Total result", (s) => (s.trades ? sol(s.pnlSol) : "–")],
  ["Return on invested", (s) => (s.trades ? pct(s.returnOnInvestedPct) : "–")],
  [
    "Profit factor",
    (s) => (s.trades ? (s.profitFactor === null ? "no losses" : s.profitFactor.toFixed(2)) : "–"),
  ],
  ["Max drawdown", (s) => (s.trades ? sol(s.maxDrawdownSol, false) : "–")],
  ["Trades in coins that died", (s) => int(s.tradesInDeadCoins)],
];

export function formatSummaries(all: Summary, survivors: Summary): string[] {
  const w0 = Math.max(...ROWS.map(([label]) => label.length));
  const cells = ROWS.map(([label, f]) => [label, f(all), f(survivors)] as const);
  const w1 = Math.max("Every coin".length, ...cells.map((c) => c[1].length));
  const w2 = Math.max("Survivors only".length, ...cells.map((c) => c[2].length));
  const line = (a: string, b: string, c: string) =>
    `  ${a.padEnd(w0)}   ${b.padStart(w1)}   ${c.padStart(w2)}`;
  return [line("", "Every coin", "Survivors only"), ...cells.map((c) => line(c[0], c[1], c[2]))];
}

export function formatBacktest(d: Dataset, r: DatasetBacktest, o: { trades?: number } = {}) {
  const out: string[] = [
    `CrowLab Proof · ${r.strategy.name}`,
    "",
    ...formatCoverage(d, r.coverage),
    "",
  ];
  out.push(...formatSummaries(r.all, r.survivorsOnly), "");
  if (r.all.trades && r.survivorsOnly.trades) {
    const gap = r.survivorshipGapPct;
    out.push(
      gap > 0
        ? `Survivorship gap: testing only the coins that survived overstates the average trade by ${gap.toFixed(1)} points.`
        : `Survivorship gap: ${gap.toFixed(1)} points. This rule does not look better on survivors alone.`,
      "",
    );
  } else if (r.all.trades && !r.survivorsOnly.trades)
    out.push(
      "Survivorship gap: every trade was in a coin that died; a survivors-only test sees none.",
      "",
    );

  const exits = Object.entries(r.all.exits)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k.replace("_", " ")} ${n}`)
    .join(", ");
  if (exits) out.push(`Exits: ${exits}.`);
  const f = r.all.fees;
  if (r.all.trades)
    out.push(
      `Costs: CrowLab fee ${sol(f.crowlabSol, false)}, Pump fees ${sol(f.venueSol, false)}, network ${sol(f.networkSol, false)}, price impact ${sol(r.all.impactSol, false)}.`,
      "",
    );

  if (o.trades && r.trades.length) {
    out.push(`Trades (first ${Math.min(o.trades, r.trades.length)} of ${r.trades.length}):`);
    for (const t of r.trades.slice(0, o.trades))
      out.push(
        `  ${date(new Date(t.entryAt * 1000).toISOString())}  ${(t.symbol ?? "?").slice(0, 10).padEnd(10)} ${t.mint.slice(0, 6)}…  ${t.entry.venue.padEnd(5)} ${pct(t.returnPct).padStart(8)}  ${t.exitReason.replace("_", " ")}${t.coinAlive ? "" : "  (coin died)"}`,
      );
    out.push("");
  }

  out.push("Assumptions:", ...r.assumptions.map((a) => `  - ${a}`), "", d.attribution);
  return out.join("\n");
}
