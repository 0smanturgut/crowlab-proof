import { Fragment, useEffect, useMemo, useState } from "react";
import { type ForwardResult, forwardTest } from "../board/forward";
import type { Dataset } from "../dataset/dataset";
import type { Strategy } from "../engine/strategy";
import type { LivePosition, LiveReport, LiveRuleReport } from "../live/runner";
import { int, pct, shortMint, utc } from "./format";
import type { Board, CommittedRuleInfo, DatasetInfo } from "./source";

const DAY_S = 86_400;
/** A day's dataset is built once every launch in it has had 48 hours. */
const SETTLE_S = 48 * 3_600;
const OBSERVE_MIN = 24 * 60;

const SHORT_DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const shortDay = (unixS: number) => SHORT_DAY.format(new Date(unixS * 1000));

const explorer = (cluster: string, path: string) =>
  `https://solscan.io/${path}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;

/** One dataset per whole UTC day: the biggest sample when several sources have the same day. */
export function boardDays(infos: DatasetInfo[]): DatasetInfo[] {
  const byDay = new Map<string, DatasetInfo>();
  for (const i of infos) {
    const span = (Date.parse(i.window.to) - Date.parse(i.window.from)) / 1000;
    if (span !== DAY_S) continue;
    const had = byDay.get(i.window.from);
    if (!had || i.coins > had.coins) byDay.set(i.window.from, i);
  }
  return [...byDay.values()].sort((a, b) => a.window.from.localeCompare(b.window.from));
}

function Avg({ r, survivors }: { r: ForwardResult["after"]; survivors?: boolean }) {
  if (!r) return <span className="faint">–</span>;
  const s = survivors ? r.survivorsOnly : r.all;
  if (s.trades === 0) return <span className="faint">no trades</span>;
  return (
    <span className={s.avgReturnPct >= 0 ? "up" : "down"}>
      {pct(s.avgReturnPct)}
      <small className="faint"> · {int(s.trades)}</small>
    </span>
  );
}

const REASON: Record<string, string> = {
  stop_loss: "stop-loss",
  trailing_stop: "trailing stop",
  take_profit: "take-profit",
  max_hold: "maximum hold",
  horizon: "6-hour limit",
  data_end: "end of data",
  feed_lost: "feed lost",
};

const CLOCK = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});
const clock = (ms: number) => `${CLOCK.format(new Date(ms))} UTC`;

/** The live paper run's line on the board. */
function LiveCell({
  report,
  r,
  open,
  onToggle,
}: {
  report: LiveReport | null;
  r: LiveRuleReport | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  if (!report) return <span className="faint">–</span>;
  if (!r) return <span className="faint">starting…</span>;
  const s = r.summary;
  return (
    <>
      {s.trades === 0 ? (
        <span className="faint">no closed trade yet</span>
      ) : (
        <span className={s.avgReturnPct >= 0 ? "up" : "down"}>
          {pct(s.avgReturnPct)}
          <small className="faint"> · {int(s.trades)}</small>
        </span>
      )}
      <div className="faint small">
        {int(r.picked)} {r.picked === 1 ? "coin" : "coins"}
        {s.open ? `, ${int(s.open)} open` : ""}
      </div>
      {r.trades.length > 0 && (
        <button type="button" className="pf-link small" onClick={onToggle} aria-expanded={open}>
          {open ? "Hide trades" : "Trades"}
        </button>
      )}
    </>
  );
}

/** The hub follows mainnet only, so live trades always link to mainnet. */
function LiveTrades({ r }: { r: LiveRuleReport }) {
  const tx = (sig: string, label: string) => (
    <a href={explorer("mainnet-beta", `tx/${sig}`)} target="_blank" rel="noreferrer">
      {label}
    </a>
  );
  return (
    <div className="pf-live-trades">
      <p className="faint small pf-live-note">
        Live since {clock(r.since)}. Each price comes from the Solana trade linked next to it.
        {r.skipped
          ? ` ${int(r.skipped)} ${r.skipped === 1 ? "launch was" : "launches were"} not picked, to stay within the stream budget.`
          : ""}
      </p>
      <table>
        <thead>
          <tr>
            <th>Coin</th>
            <th>Bought</th>
            <th>Sold</th>
            <th>Return</th>
          </tr>
        </thead>
        <tbody>
          {r.trades.map((p: LivePosition) => (
            <tr key={p.id}>
              <td className="mono">
                <a
                  href={`https://solscan.io/token/${p.mint}`}
                  target="_blank"
                  rel="noreferrer"
                  title={p.mint}
                >
                  {shortMint(p.mint)}
                </a>
              </td>
              <td className="mono">
                {clock(p.entry.at)}
                <div className="faint small">
                  {p.entry.sol.toFixed(3)} SOL · {tx(p.entry.sig, "price")}
                </div>
              </td>
              <td className="mono">
                {p.exit ? (
                  <>
                    {clock(p.exit.at)}
                    <div className="faint small">
                      {REASON[p.exitReason ?? ""] ?? p.exitReason} · {tx(p.exit.sig, "price")}
                    </div>
                  </>
                ) : (
                  <span className="faint">open</span>
                )}
              </td>
              <td className="mono">
                {p.returnPct === undefined ? (
                  <span className="faint">–</span>
                ) : (
                  <span className={p.returnPct >= 0 ? "up" : "down"}>{pct(p.returnPct)}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({
  c,
  result,
  live,
  report,
  onTry,
}: {
  c: CommittedRuleInfo;
  result: ForwardResult | null;
  live: LiveRuleReport | undefined;
  report: LiveReport | null;
  onTry: (rule: Strategy) => void;
}) {
  const at = c.committedAt ?? 0;
  const firstDay = Math.ceil(at / DAY_S) * DAY_S;
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <tr>
        <td>
          <b>{c.name}</b>
          <div className="faint small">
            by{" "}
            <a href={explorer(c.cluster, `account/${c.signer}`)} target="_blank" rel="noreferrer">
              {shortMint(c.signer)}
            </a>
          </div>
        </td>
        <td>
          <a
            href={explorer(c.cluster, `tx/${c.signature}`)}
            target="_blank"
            rel="noreferrer"
            title={`Memo: crowlab-proof:1:${c.hash}`}
          >
            {utc(at)}
          </a>
          <div className="faint small mono">#{c.hash.slice(0, 10)}</div>
        </td>
        <td className="mono">
          <LiveCell report={report} r={live} open={open} onToggle={() => setOpen((v) => !v)} />
        </td>
        <td className="mono">
          {result === null ? (
            <span className="faint">loading…</span>
          ) : result.afterDays === 0 ? (
            <span className="faint">
              from {shortDay(firstDay)}, results {shortDay(firstDay + DAY_S + SETTLE_S)}
            </span>
          ) : (
            <>
              <Avg r={result.after} />
              <div className="faint small">
                {int(result.afterDays)} {result.afterDays === 1 ? "day" : "days"},{" "}
                {int(result.after?.coverage.sampled ?? 0)} coins
              </div>
            </>
          )}
        </td>
        <td className="mono">
          {result === null ? null : result.beforeDays === 0 ? (
            <span className="faint">–</span>
          ) : (
            <>
              <Avg r={result.before} />
              <div className="faint small">
                {int(result.beforeDays)} {result.beforeDays === 1 ? "day" : "days"}
              </div>
            </>
          )}
        </td>
        <td className="mono">{result === null ? null : <Avg r={result.after} survivors />}</td>
        <td>
          <button type="button" className="pf-more" onClick={() => onTry(c.rule)}>
            Test it
          </button>
        </td>
      </tr>
      {open && live && (
        <tr className="pf-live-row">
          <td colSpan={7}>
            <LiveTrades r={live} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/**
 * "Committed on Solana": rules whose fingerprint was signed on chain before their results
 * existed, each tested on every launch of the days that began after it, dead coins included.
 */
export function BoardView({
  board,
  live,
  infos,
  load,
  onTry,
  commitHere,
}: {
  board: Board;
  /** The live paper runs, when this page can see them (ADR-0084). */
  live: LiveReport | null;
  infos: DatasetInfo[];
  load: (id: string) => Promise<Dataset>;
  onTry: (rule: Strategy) => void;
  /** True where this page can commit (crowlab.ai with a wallet); else it points there. */
  commitHere: boolean;
}) {
  const days = useMemo(() => boardDays(infos), [infos]);
  const [loaded, setLoaded] = useState<Dataset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    Promise.all(days.map((d) => load(d.id)))
      .then((ds) => live && setLoaded(ds))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [days, load]);

  const results = useMemo(
    () =>
      new Map(
        board.rules.map((c) => [
          c.signature,
          loaded && c.committedAt !== null
            ? forwardTest(c.rule, c.committedAt, loaded, { observeMin: OBSERVE_MIN })
            : null,
        ]),
      ),
    [board, loaded],
  );

  return (
    <section className="pf-board" aria-labelledby="pf-board-title">
      <h2 id="pf-board-title">Committed on Solana</h2>
      <p className="pf-check-lead">
        A backtest can be tuned until it looks good. A rule committed here cannot: its author's
        wallet signed the rule's fingerprint on Solana first. From then on it is armed: it trades
        new launches live, on paper, at Solana's prices, and each day it is tested again on every
        launch, dead coins included. "Before" is what the author could see; "Live" and "After" are
        what happened next.
      </p>
      {board.rules.length === 0 ? (
        <p className="pf-gap">
          No rule is committed yet.{" "}
          {commitHere
            ? "Commit yours under the rule settings: the board starts testing it the next UTC day."
            : "Commit one on crowlab.ai/proof: the board starts testing it the next UTC day."}
        </p>
      ) : (
        <div className="pf-trades pf-board-table">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Committed</th>
                <th>Live (paper)</th>
                <th>After: every coin</th>
                <th>Before (backtest)</th>
                <th>After: survivors only</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {board.rules.map((c) => (
                <Row
                  key={c.signature}
                  c={c}
                  result={results.get(c.signature) ?? null}
                  live={live?.rules.find((r) => r.hash === c.hash)}
                  report={live}
                  onTry={onTry}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && <p className="warn">Could not load the days to test on: {error}</p>}
      <p className="pf-note">
        Average trade and number of trades, with every fee.{" "}
        {live
          ? `"Live" picks one new launch in ${int(live.oneIn)} at random as it is created, whoever is watching, and follows it while the rule could enter. Orders fill at the first trade a second after their trigger, at the worse of the two prices. `
          : ""}
        "After" counts only whole UTC days that began after the commitment's block time; the day it
        fell in counts as neither. Each commitment is a memo holding{" "}
        <span className="mono">crowlab-proof:1:</span> and the SHA-256 of the rule's JSON: open the
        transaction to see it, or check it with{" "}
        <span className="mono">pnpm proof verify &lt;signature&gt;</span>. The first commitment of a
        rule counts; copies are refused.
      </p>
    </section>
  );
}
