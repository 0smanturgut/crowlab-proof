import { useMemo, useState } from "react";
import type { DatasetBacktest } from "../dataset/dataset";
import type { Summary } from "../engine/backtest";
import type { Trade } from "../engine/simulate";
import { int, pct, plainPct, plainSol, shortMint, sol, utc } from "./format";

const EXIT_LABEL: Record<string, string> = {
  stop_loss: "Stop-loss",
  trailing_stop: "Trailing stop",
  take_profit: "Take-profit",
  max_hold: "Held to the limit",
  horizon: "Sold at 24 h",
  data_end: "Data ended",
};

const tone = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");

function Headline({ r }: { r: DatasetBacktest }) {
  const all = r.all;
  const surv = r.survivorsOnly;
  if (all.trades === 0)
    return (
      <div className="pf-headline pf-empty">
        <p>
          <b>No trades.</b> No coin in this sample met the rule. Loosen a filter or pick a bigger
          dataset.
        </p>
      </div>
    );
  return (
    <div className="pf-headline">
      <div className="pf-claim">
        <span className="pf-kicker">A survivors-only backtest says</span>
        <strong className={tone(surv.avgReturnPct)}>
          {surv.trades ? pct(surv.avgReturnPct) : "no trades"}
        </strong>
        <span>
          {surv.trades
            ? `average trade, ${int(surv.trades)} trade${surv.trades === 1 ? "" : "s"} in coins still alive`
            : "none of the coins it bought was still alive a day later"}
        </span>
      </div>
      <div className="pf-vs" aria-hidden>
        vs
      </div>
      <div className="pf-claim pf-truth">
        <span className="pf-kicker">On every coin, dead ones included</span>
        <strong className={tone(all.avgReturnPct)}>{pct(all.avgReturnPct)}</strong>
        <span>
          average trade, {int(all.trades)} trade{all.trades === 1 ? "" : "s"},{" "}
          {int(all.tradesInDeadCoins)} in coins that died
        </span>
      </div>
      <p className="pf-gap">
        {surv.trades === 0
          ? "Every trade was in a coin that died. A test on today's surviving coins would not see one of them."
          : r.survivorshipGapPct > 0
            ? `${r.survivorshipGapPct.toFixed(1)} points of that "edge" come only from leaving the dead coins out.`
            : "This rule does not look better on survivors alone: the dead coins did not flatter it."}
      </p>
    </div>
  );
}

const ROWS: [string, (s: Summary) => string, ((s: Summary) => number)?][] = [
  ["Trades", (s) => int(s.trades)],
  ["Win rate", (s) => (s.trades ? plainPct(s.winRatePct) : "–")],
  ["Average trade", (s) => (s.trades ? pct(s.avgReturnPct) : "–"), (s) => s.avgReturnPct],
  ["Median trade", (s) => (s.trades ? pct(s.medianReturnPct) : "–"), (s) => s.medianReturnPct],
  ["Total result", (s) => (s.trades ? sol(s.pnlSol) : "–"), (s) => s.pnlSol],
  [
    "Return on SOL put in",
    (s) => (s.trades ? pct(s.returnOnInvestedPct) : "–"),
    (s) => s.returnOnInvestedPct,
  ],
  [
    "Profit factor",
    (s) => (!s.trades ? "–" : s.profitFactor === null ? "no losses" : s.profitFactor.toFixed(2)),
  ],
  ["Largest drawdown", (s) => (s.trades ? plainSol(s.maxDrawdownSol) : "–")],
  [
    "Best / worst trade",
    // Whole percents, except under 10% either way: a best trade of −0.4% must not read "0%".
    (s) =>
      s.trades
        ? `${pct(s.bestReturnPct, Math.abs(s.bestReturnPct) < 10 ? 1 : 0)} / ${pct(s.worstReturnPct, Math.abs(s.worstReturnPct) < 10 ? 1 : 0)}`
        : "–",
  ],
];

function Comparison({ r }: { r: DatasetBacktest }) {
  return (
    <table className="pf-compare">
      <thead>
        <tr>
          <th />
          <th>Every coin</th>
          <th>Survivors only</th>
        </tr>
      </thead>
      <tbody>
        {ROWS.map(([label, f, v]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className={v && r.all.trades ? tone(v(r.all)) : ""}>{f(r.all)}</td>
            <td className={v && r.survivorsOnly.trades ? tone(v(r.survivorsOnly)) : ""}>
              {f(r.survivorsOnly)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Cumulative result in exit order: every trade, and the survivors' trades only. */
function Equity({ trades }: { trades: Trade[] }) {
  const { all, surv, min, max } = useMemo(() => {
    const sorted = [...trades].sort((a, b) => a.exitAt - b.exitAt);
    let a = 0;
    let s = 0;
    const all: number[] = [0];
    const surv: number[] = [0];
    for (const t of sorted) {
      a += t.pnlSol;
      if (t.coinAlive) s += t.pnlSol;
      all.push(a);
      surv.push(s);
    }
    const values = [...all, ...surv];
    return {
      all,
      surv,
      min: values.reduce((m, v) => Math.min(m, v), 0),
      max: values.reduce((m, v) => Math.max(m, v), 0),
    };
  }, [trades]);
  if (trades.length < 2) return null;
  const W = 600;
  const H = 150;
  const span = max - min || 1;
  const x = (i: number) => (i / (all.length - 1)) * W;
  const y = (v: number) => H - ((v - min) / span) * H;
  const path = (vs: number[]) =>
    vs.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return (
    <figure className="pf-equity">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Cumulative result per trade"
      >
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="pf-zero" />
        <path d={path(surv)} className="pf-line-surv" />
        <path d={path(all)} className="pf-line-all" />
      </svg>
      <figcaption>
        <span className="pf-key pf-key-all">Every coin {sol(all.at(-1) ?? 0)}</span>
        <span className="pf-key pf-key-surv">Survivors only {sol(surv.at(-1) ?? 0)}</span>
        <span>Cumulative result, trades in the order they closed</span>
      </figcaption>
    </figure>
  );
}

const PAGE = 50;

function Trades({ trades, onOpen }: { trades: Trade[]; onOpen: (t: Trade) => void }) {
  const [shown, setShown] = useState(PAGE);
  const sorted = useMemo(() => [...trades].sort((a, b) => a.entryAt - b.entryAt), [trades]);
  return (
    <div className="pf-trades">
      <table>
        <thead>
          <tr>
            <th>Bought</th>
            <th>Coin</th>
            <th>Where</th>
            <th className="num">Result</th>
            <th>Sold by</th>
            <th>Coin's fate</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {sorted.slice(0, shown).map((t) => (
            <tr key={t.mint}>
              <td className="mono">{utc(t.entryAt).slice(5, 16)}</td>
              <td>
                <b>{t.symbol || "?"}</b> <span className="mono faint">{shortMint(t.mint)}</span>
              </td>
              <td>{t.entry.venue === "curve" ? "Pump curve" : "PumpSwap"}</td>
              <td className={`num mono ${tone(t.returnPct)}`}>{pct(t.returnPct)}</td>
              <td>{EXIT_LABEL[t.exitReason] ?? t.exitReason}</td>
              <td>
                <span className={`pf-fate ${t.coinAlive ? "alive" : "dead"}`}>
                  {t.coinAlive ? "Alive" : "Died"}
                </span>
              </td>
              <td>
                <button type="button" className="pf-link" onClick={() => onOpen(t)}>
                  Show the data
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {sorted.length > shown && (
        <button type="button" className="pf-more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, sorted.length - shown)} more of {sorted.length - shown}
        </button>
      )}
    </div>
  );
}

export function Results({ r, onOpen }: { r: DatasetBacktest; onOpen: (t: Trade) => void }) {
  const exits = Object.entries(r.all.exits).filter(([, n]) => n > 0);
  const f = r.all.fees;
  return (
    <section className="pf-results" aria-live="polite">
      <Headline r={r} />
      {r.all.trades > 0 && (
        <>
          <div className="pf-grid2">
            <Comparison r={r} />
            <div>
              <Equity trades={r.trades} />
              <dl className="pf-facts">
                <dt>Exits</dt>
                <dd>{exits.map(([k, n]) => `${EXIT_LABEL[k] ?? k} ${n}`).join(" · ")}</dd>
                <dt>Costs</dt>
                <dd>
                  CrowLab fee {plainSol(f.crowlabSol)} · Pump fees {plainSol(f.venueSol)} · network{" "}
                  {plainSol(f.networkSol, 4)} · price impact {plainSol(r.all.impactSol)}
                </dd>
              </dl>
            </div>
          </div>
          <h3 className="pf-h3">
            Trades <small>every one is traceable to the Coingecko candles behind it</small>
          </h3>
          <Trades trades={r.trades} onOpen={onOpen} />
        </>
      )}
      <details className="pf-assume">
        <summary>How the test fills trades ({r.assumptions.length} assumptions)</summary>
        <ul>
          {r.assumptions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}
