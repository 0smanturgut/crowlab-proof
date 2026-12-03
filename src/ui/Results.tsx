import { useEffect, useMemo, useState } from "react";
import { backtestDataset, type Dataset, type DatasetBacktest } from "../dataset/dataset";
import type { Summary } from "../engine/backtest";
import type { ExitReason, Trade } from "../engine/simulate";
import { type Interval, meanInterval } from "../engine/stats";
import { type ExitRule, type Strategy, strategyProblems } from "../engine/strategy";
import { int, pct, plainPct, plainSol, shortMint, sol, utc } from "./format";
import {
  axisLabel,
  coinTile,
  EXIT_ORDER,
  exitGrid,
  fates,
  gridVerdict,
  insights,
  money,
} from "./plain";

const tone = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "");
const OBSERVE_MIN = 24 * 60;

/** "You'd have lost 0.73 SOL", in one line, with what it was made of under it. */
function Verdict({ r }: { r: DatasetBacktest }) {
  const a = r.all;
  if (a.trades === 0)
    return (
      <div className="pf-verdict">
        <h3>No coin in these days met your rule.</h3>
        <p>Remove a condition, or pick more days to test on.</p>
      </div>
    );
  const lost = a.pnlSol < 0;
  return (
    <div className="pf-verdict">
      <h3>
        You'd have {lost ? "lost" : "made"}{" "}
        <span className={lost ? "down" : "up"}>{plainSol(Math.abs(a.pnlSol), 2)}</span>
        {Math.abs(a.pnlUsd) >= 1 && <small> about {money(Math.abs(a.pnlUsd))}</small>}
      </h3>
      <p>
        on {plainSol(a.investedSol, 2)} put in, across {int(a.trades)}{" "}
        {a.trades === 1 ? "trade" : "trades"}, every fee paid. {int(a.wins)} of {int(a.trades)} won.
      </p>
    </div>
  );
}

/** What a survivors-only backtest claims next to what happened on every coin. */
function Truth({ r, range }: { r: DatasetBacktest; range: Interval | null }) {
  const a = r.all;
  const s = r.survivorsOnly;
  if (a.trades === 0) return null;
  return (
    <div className="pf-truth-pair">
      <div className="pf-claim pf-claim-lie">
        <span className="pf-kicker">A survivors-only test says</span>
        <strong className={s.trades ? "" : "pf-struck"}>
          {s.trades ? pct(s.avgReturnPct) : "0 trades"}
        </strong>
        <span>
          {s.trades
            ? `a trade, on the ${int(s.trades)} ${s.trades === 1 ? "coin" : "coins"} still alive`
            : "none of these coins is alive, so it never sees them"}
        </span>
      </div>
      <div className={`pf-claim pf-claim-truth ${a.avgReturnPct < 0 ? "neg" : "pos"}`}>
        <span className="pf-kicker">Proof, every coin</span>
        <strong className={tone(a.avgReturnPct)}>{pct(a.avgReturnPct)}</strong>
        <span>
          a trade, {int(a.tradesInDeadCoins)} of {int(a.trades)} in coins that died
        </span>
        {range && (
          <small
            className="pf-range"
            title="Drawn again a thousand times, these trades average inside this range 95 times in 100."
          >
            95% range {pct(range.lo)} to {pct(range.hi)}
          </small>
        )}
      </div>
    </div>
  );
}

const TOMB = (
  <svg viewBox="0 0 12 14" aria-hidden="true">
    <path d="M2 14V5a4 4 0 0 1 8 0v9z" fill="currentColor" />
  </svg>
);
const SPROUT = (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <circle cx="6" cy="6" r="3" fill="currentColor" />
  </svg>
);

/** Every coin of the days tested, one square each, so the dead ones can't hide. */
function CoinGrid({
  r,
  dataset,
  onOpen,
}: {
  r: DatasetBacktest;
  dataset: Dataset;
  onOpen: (t: Trade) => void;
}) {
  const otherQuote = dataset.missing.filter((m) => m.reason !== "error").length;
  const failed = dataset.missing.length - otherQuote;
  const tiles = useMemo(() => r.coins.map(coinTile), [r]);
  const [picked, setPicked] = useState<string | null>(null);
  const f = fates(r.coins);
  const count = (k: string) => tiles.filter((t) => t.kind === k).length;
  const dense = tiles.length > 240;
  const shown = tiles.find((t) => t.mint === picked);
  return (
    <div className="pf-block">
      <div className="pf-block-head">
        <h4>Every coin, one square each</h4>
        <span className="pf-dim">
          {int(f.dead)} of {int(f.priced)} dead a day later
        </span>
      </div>
      <ul className="pf-legend">
        <li>
          <i className="pf-sw win" />
          Won {int(count("win"))}
        </li>
        <li>
          <i className="pf-sw loss" />
          Lost {int(count("loss"))}
        </li>
        <li>
          <i className="pf-sw skip" />
          Not bought {int(count("skip"))}
        </li>
        {count("nodata") > 0 && (
          <li>
            <i className="pf-sw nodata" />
            Never priced {int(count("nodata"))}
          </li>
        )}
        <li>
          <i className="pf-sw-icon">{TOMB}</i>
          Dead a day later
        </li>
        {f.alive > 0 && (
          <li>
            <i className="pf-sw-icon alive">{SPROUT}</i>
            Alive
          </li>
        )}
      </ul>
      <div className={`pf-coins${dense ? " dense" : ""}`}>
        {tiles.map((t, i) => (
          <button
            key={t.mint}
            type="button"
            className={`pf-coin ${t.kind} l${t.level} ${t.fate}`}
            aria-pressed={picked === t.mint}
            aria-label={t.text}
            title={t.text}
            style={dense ? undefined : { animationDelay: `${Math.min(i * 9, 700)}ms` }}
            onClick={() => {
              setPicked(t.mint);
              const trade = r.coins[i]?.trade;
              if (trade) onOpen(trade);
            }}
          >
            {!dense && t.fate === "dead" && TOMB}
            {!dense && t.fate === "alive" && SPROUT}
          </button>
        ))}
      </div>
      <p className="pf-picked">
        {shown ? shown.text : "Tap a square: a bought coin opens its chart and every fill."}
      </p>
      {(otherQuote > 0 || failed > 0) && (
        <p className="pf-dim pf-small" style={{ margin: "4px 0 0" }}>
          {otherQuote > 0 &&
            `${int(otherQuote)} more ${otherQuote === 1 ? "launch trades" : "launches trade"} against another token, not SOL, so a SOL rule can't buy ${otherQuote === 1 ? "it" : "them"}. `}
          {failed > 0 && `${int(failed)} could not be loaded from Coingecko.`}
        </p>
      )}
    </div>
  );
}

const EXIT_SHORT: Record<ExitReason, string> = {
  take_profit: "hit the target",
  trailing_stop: "trailing stop",
  max_hold: "time limit",
  horizon: "held 24 h",
  data_end: "data ended",
  stop_loss: "hit the stop",
};

/** How the trades ended: one mark per trade, good endings first. */
function Endings({ s }: { s: Summary }) {
  const parts = EXIT_ORDER.map((k) => [k, s.exits[k] ?? 0] as const).filter(([, n]) => n > 0);
  if (s.trades === 0) return null;
  const units = s.trades <= 120;
  return (
    <div className="pf-block">
      <div className="pf-block-head">
        <h4>How each trade ended</h4>
      </div>
      {units ? (
        <div className="pf-units" aria-hidden="true">
          {parts.flatMap(([k, n]) =>
            Array.from({ length: n }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: identical marks in a fixed order
              <i key={`${k}${i}`} className={`pf-unit ${k}`} />
            )),
          )}
        </div>
      ) : (
        <div className="pf-bar" aria-hidden="true">
          {parts.map(([k, n]) => (
            <i key={k} className={`pf-unit ${k}`} style={{ flexGrow: n }} />
          ))}
        </div>
      )}
      <ul className="pf-legend">
        {parts.map(([k, n]) => (
          <li key={k}>
            <i className={`pf-sw pf-unit ${k}`} />
            {int(n)} {EXIT_SHORT[k]}
          </li>
        ))}
      </ul>
    </div>
  );
}

const cellKey = (row: number | undefined, col: number | undefined) => `${row}|${col}`;

interface CellResult {
  avg: number;
  trades: number;
  wins: number;
}

/**
 * "Would other exits have done better?": the rule with its stop and target moved up and down,
 * tested on the same coins. Run one cell at a time so typing in the rule stays smooth.
 */
function WhatIf({
  dataset,
  strategy,
  onPick,
}: {
  dataset: Dataset;
  strategy: Strategy;
  onPick: (x: ExitRule) => void;
}) {
  const grid = useMemo(() => exitGrid(strategy), [strategy]);
  const [done, setDone] = useState<Map<string, CellResult | null>>(new Map());

  useEffect(() => {
    let live = true;
    const out = new Map<string, CellResult | null>();
    setDone(new Map());
    const cells = grid.cells.flat();
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const step = () => {
      if (!live) return;
      const c = cells[i++];
      if (!c) return;
      if (strategyProblems(c.strategy).length) out.set(cellKey(c.row, c.col), null);
      else {
        const r = backtestDataset(dataset, c.strategy, { observeMin: OBSERVE_MIN });
        out.set(cellKey(c.row, c.col), {
          avg: r.all.avgReturnPct,
          trades: r.all.trades,
          wins: r.all.wins,
        });
      }
      setDone(new Map(out));
      timer = setTimeout(step, 0);
    };
    timer = setTimeout(step, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [dataset, grid]);

  const all = grid.cells.flat();
  const finished = all.every((c) => done.has(cellKey(c.row, c.col)));
  const verdict = finished
    ? gridVerdict(
        all.map((c) => {
          const d = done.get(cellKey(c.row, c.col));
          return { label: c.label, avg: d?.trades ? d.avg : null, current: c.current };
        }),
      )
    : "Testing the neighbours…";
  const heat = (v: number) => {
    const a = Math.abs(v);
    return `${v >= 0 ? "pos" : "neg"} h${a >= 25 ? 3 : a >= 10 ? 2 : 1}`;
  };

  return (
    <div className="pf-block">
      <div className="pf-block-head">
        <h4>Would other exits have done better?</h4>
        <span className="pf-dim">average trade, same coins</span>
      </div>
      <div
        className="pf-whatif"
        style={{
          gridTemplateColumns: `auto repeat(${grid.axes.cols.values.length}, minmax(0, 1fr))`,
        }}
      >
        <span />
        {grid.axes.cols.values.map((v) => (
          <span key={String(v)} className="pf-axis">
            {axisLabel("takeProfitPct", v)}
          </span>
        ))}
        {grid.cells.map((row, ri) => (
          <div key={String(grid.axes.rows.values[ri])} className="pf-whatif-row">
            <span className="pf-axis pf-axis-row">
              {axisLabel(grid.axes.rows.field, grid.axes.rows.values[ri])}
            </span>
            {row.map((c) => {
              const d = done.get(cellKey(c.row, c.col));
              const has = d !== undefined;
              return (
                <button
                  key={cellKey(c.row, c.col)}
                  type="button"
                  className={`pf-cell${c.current ? " mine" : ""}${has && d?.trades ? ` ${heat(d.avg)}` : ""}`}
                  disabled={has && d === null}
                  onClick={() => onPick(c.strategy.exit)}
                  aria-label={`${c.label}: ${has ? (d?.trades ? `${pct(d.avg)} a trade` : "no trades") : "testing"}`}
                >
                  <b>{has ? (d?.trades ? pct(d.avg, Math.abs(d.avg) < 10 ? 1 : 0) : "–") : "…"}</b>
                  <small>
                    {c.current ? "your rule" : has && d?.trades ? `${int(d.wins)} won` : ""}
                  </small>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p className="pf-picked">{verdict}</p>
      <p className="pf-dim pf-small">
        Tap a square to use those exits. Picking the best square after the fact is exactly how
        backtests get tuned, so seal the rule to see whether it holds on coins that haven't launched
        yet.
      </p>
    </div>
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
    <div className="pf-block">
      <div className="pf-block-head">
        <h4>Your SOL, trade by trade</h4>
      </div>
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
        </figcaption>
      </figure>
    </div>
  );
}

const EXIT_LABEL: Record<string, string> = {
  stop_loss: "Stop-loss",
  trailing_stop: "Trailing stop",
  take_profit: "Take-profit",
  max_hold: "Time limit",
  horizon: "Sold at 24 h",
  data_end: "Data ended",
};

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

function Numbers({ r }: { r: DatasetBacktest }) {
  const f = r.all.fees;
  return (
    <>
      <table className="pf-compare">
        <thead>
          <tr>
            <th />
            <th>Every coin</th>
            <th>Survivors only</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map(([label, fmt, v]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td className={v && r.all.trades ? tone(v(r.all)) : ""}>{fmt(r.all)}</td>
              <td className={v && r.survivorsOnly.trades ? tone(v(r.survivorsOnly)) : ""}>
                {fmt(r.survivorsOnly)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pf-dim pf-small">
        Costs, every coin: CrowLab fee {plainSol(f.crowlabSol)} · Pump fees {plainSol(f.venueSol)} ·
        network {plainSol(f.networkSol, 4)} · price impact {plainSol(r.all.impactSol)}
      </p>
    </>
  );
}

const PAGE = 50;

function TradeList({ trades, onOpen }: { trades: Trade[]; onOpen: (t: Trade) => void }) {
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
            <th>A day later</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {sorted.slice(0, shown).map((t) => (
            <tr key={t.mint} onClick={() => onOpen(t)}>
              <td className="mono">{utc(t.entryAt).slice(5, 16)}</td>
              <td>
                <b>{t.symbol || "?"}</b> <span className="mono pf-dim">{shortMint(t.mint)}</span>
              </td>
              <td>{t.entry.venue === "curve" ? "Pump curve" : "PumpSwap"}</td>
              <td className={`num mono ${tone(t.returnPct)}`}>{pct(t.returnPct)}</td>
              <td>{EXIT_LABEL[t.exitReason] ?? t.exitReason}</td>
              <td>
                <span className={`pf-fate ${t.coinAlive ? "alive" : "dead"}`}>
                  {t.coinAlive ? "Alive" : "Dead"}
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

/**
 * Step 2 (ADR-0088): the answer first, then the picture of every coin, then the detail for
 * whoever wants it. Every number here is still traceable to its candles through "Show the data".
 */
export function Results({
  r,
  dataset,
  onOpen,
  onExits,
}: {
  r: DatasetBacktest;
  dataset: Dataset;
  onOpen: (t: Trade) => void;
  onExits: (x: ExitRule) => void;
}) {
  const range = useMemo(() => meanInterval(r.trades.map((t) => t.returnPct)), [r]);
  const notes = insights(r, range);
  return (
    <section className="pf-results" aria-live="polite">
      <div className="pf-card pf-answer">
        <Verdict r={r} />
        <Truth r={r} range={range} />
        {notes.length > 0 && (
          <ul className="pf-insights">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="pf-card">
        <CoinGrid r={r} dataset={dataset} onOpen={onOpen} />
        <Endings s={r.all} />
      </div>
      {r.all.trades > 0 && (
        <div className="pf-card">
          <WhatIf dataset={dataset} strategy={r.strategy} onPick={onExits} />
          <Equity trades={r.trades} />
        </div>
      )}
      {r.all.trades > 0 && (
        <div className="pf-card pf-details">
          <details>
            <summary>Every trade ({int(r.all.trades)})</summary>
            <TradeList trades={r.trades} onOpen={onOpen} />
          </details>
          <details>
            <summary>All the numbers, every coin against survivors only</summary>
            <Numbers r={r} />
          </details>
          <details>
            <summary>How the test fills trades ({r.assumptions.length} assumptions)</summary>
            <ul className="pf-assume">
              {r.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </section>
  );
}
