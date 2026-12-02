import { useEffect, useMemo, useState } from "react";
import { type ForwardResult, forwardTest } from "../board/forward";
import type { Dataset } from "../dataset/dataset";
import type { Strategy } from "../engine/strategy";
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

function Row({
  c,
  result,
  onTry,
}: {
  c: CommittedRuleInfo;
  result: ForwardResult | null;
  onTry: (rule: Strategy) => void;
}) {
  const at = c.committedAt ?? 0;
  const firstDay = Math.ceil(at / DAY_S) * DAY_S;
  return (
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
  );
}

/**
 * "Committed on Solana": rules whose fingerprint was signed on chain before their results
 * existed, each tested on every launch of the days that began after it, dead coins included.
 */
export function BoardView({
  board,
  infos,
  load,
  onTry,
  commitHere,
}: {
  board: Board;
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
        wallet signed the rule's fingerprint on Solana first, and Proof tests it only on the days
        that began after, on every launch, dead coins included. "Before" is what the author could
        see; "After" is what happened next.
      </p>
      {board.rules.length === 0 ? (
        <p className="pf-gap">
          No rule is committed yet.{" "}
          {commitHere
            ? "Commit yours from the panel on the left: the board starts testing it the next UTC day."
            : "Commit one on crowlab.ai/proof: the board starts testing it the next UTC day."}
        </p>
      ) : (
        <div className="pf-trades pf-board-table">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Committed</th>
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
                  onTry={onTry}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && <p className="warn">Could not load the days to test on: {error}</p>}
      <p className="pf-note">
        Average trade and number of trades, with every fee. "After" counts only whole UTC days that
        began after the commitment's block time; the day it fell in counts as neither. Each
        commitment is a memo holding <span className="mono">crowlab-proof:1:</span> and the SHA-256
        of the rule's JSON: open the transaction to see it, or check it with{" "}
        <span className="mono">pnpm proof verify &lt;signature&gt;</span>. The first commitment of a
        rule counts; copies are refused.
      </p>
    </section>
  );
}
