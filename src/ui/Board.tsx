import { useEffect, useMemo, useState } from "react";
import { type ForwardResult, forwardTest } from "../board/forward";
import type { Dataset } from "../dataset/dataset";
import type { Strategy } from "../engine/strategy";
import type { LivePosition, LiveReport, LiveRuleReport } from "../live/runner";
import { int, pct, shortMint, utc } from "./format";
import { describeRule, liveVerdict } from "./plain";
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

const REASON: Record<string, string> = {
  stop_loss: "stop-loss",
  trailing_stop: "trailing stop",
  take_profit: "take-profit",
  max_hold: "time limit",
  horizon: "6-hour limit",
  data_end: "end of data",
  feed_lost: "feed lost",
};

const EVENT: Record<string, string> = {
  stop_loss: "Stop hit",
  trailing_stop: "Trailing stop hit",
  take_profit: "Profit taken",
  max_hold: "Sold at the time limit",
  horizon: "Sold at the limit",
  data_end: "Closed",
  feed_lost: "Feed lost, closed",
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

/** "just now", "4 min ago", "3 h ago", "2 d ago" */
export function ago(ms: number, now: number): string {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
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
      <p className="pf-dim pf-small">
        Live since {clock(r.since)}. Each price comes from the Solana trade linked next to it.
        {r.skipped
          ? ` ${int(r.skipped)} ${r.skipped === 1 ? "launch was" : "launches were"} not picked, to stay within the stream budget.`
          : ""}
      </p>
      <div className="pf-trades">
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
                  <div className="pf-dim pf-small">
                    {p.entry.sol.toFixed(3)} SOL · {tx(p.entry.sig, "price")}
                  </div>
                </td>
                <td className="mono">
                  {p.exit ? (
                    <>
                      {clock(p.exit.at)}
                      <div className="pf-dim pf-small">
                        {REASON[p.exitReason ?? ""] ?? p.exitReason} · {tx(p.exit.sig, "price")}
                      </div>
                    </>
                  ) : (
                    <span className="pf-dim">open</span>
                  )}
                </td>
                <td className="mono">
                  {p.returnPct === undefined ? (
                    <span className="pf-dim">–</span>
                  ) : (
                    <span className={p.returnPct >= 0 ? "up" : "down"}>{pct(p.returnPct)}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({
  kicker,
  value,
  note,
  kind,
}: {
  kicker: React.ReactNode;
  value: React.ReactNode;
  note: React.ReactNode;
  kind?: "live" | "wait";
}) {
  return (
    <div className={`pf-stat${kind ? ` ${kind}` : ""}`}>
      <span className="pf-kicker">{kicker}</span>
      <strong>{value}</strong>
      <span>{note}</span>
    </div>
  );
}

const avgText = (trades: number, avg: number) =>
  trades === 0 ? (
    <span className="pf-dim">no trades</span>
  ) : (
    <span className={avg >= 0 ? "up" : "down"}>{pct(avg)}</span>
  );

const SEAL = (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="10" r="6" />
    <path d="M9 15l-2 6 5-2 5 2-2-6" />
  </svg>
);

function RuleCard({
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
  const words = describeRule(c.rule);
  const s = live?.summary;
  const after = result?.after?.all;
  const beforeReturns = useMemo(
    () => result?.before?.trades.map((t) => t.returnPct) ?? null,
    [result],
  );
  const verdict = liveVerdict(beforeReturns, s);
  return (
    <article className="pf-card pf-rule-sealed">
      <header>
        <div>
          <h3>{c.name}</h3>
          <span className="pf-dim">
            by{" "}
            <a
              href={explorer(c.cluster, `account/${c.signer}`)}
              target="_blank"
              rel="noreferrer"
              className="mono"
            >
              {shortMint(c.signer)}
            </a>
          </span>
        </div>
        <a
          className="pf-seal"
          href={explorer(c.cluster, `tx/${c.signature}`)}
          target="_blank"
          rel="noreferrer"
          title={`Memo: crowlab-proof:1:${c.hash}`}
        >
          {SEAL}
          Sealed {shortDay(at)}, {utc(at).slice(11, 16)} UTC
        </a>
      </header>
      <p className="pf-rule-words">
        {words.buy} {words.sell}
      </p>
      <div className="pf-stats">
        <Stat
          kicker="Before the seal"
          value={
            result === null
              ? "…"
              : result.before
                ? avgText(result.before.all.trades, result.before.all.avgReturnPct)
                : "–"
          }
          note={
            result?.before
              ? `a trade · ${int(result.before.all.trades)} trades over ${int(result.beforeDays)} ${result.beforeDays === 1 ? "day" : "days"}: what the author saw`
              : "no tested day before it"
          }
        />
        <Stat
          kind="live"
          kicker={
            <>
              <i className="pf-dot" />
              Live since the seal
            </>
          }
          value={
            !report ? (
              "–"
            ) : !s ? (
              "starting…"
            ) : s.trades === 0 ? (
              <span className="pf-dim">waiting</span>
            ) : (
              avgText(s.trades, s.avgReturnPct)
            )
          }
          note={
            !live
              ? "paper money, new coins"
              : `a trade · ${int(s?.trades ?? 0)} closed, ${int(s?.wins ?? 0)} won${s?.open ? `, ${int(s.open)} open` : ""}${s?.feedLost ? `, ${int(s.feedLost)} when the feed dropped` : ""} · ${int(live.picked)} coins watched`
          }
        />
        <Stat
          kind={result && result.afterDays === 0 ? "wait" : undefined}
          kicker="Daily retest"
          value={
            result === null
              ? "…"
              : result.afterDays === 0
                ? `From ${shortDay(firstDay + DAY_S + SETTLE_S)}`
                : after
                  ? avgText(after.trades, after.avgReturnPct)
                  : "–"
          }
          note={
            result && result.afterDays > 0 && after
              ? `a trade · ${int(after.trades)} trades over ${int(result.afterDays)} ${result.afterDays === 1 ? "day" : "days"} · survivors only: ${result.after?.survivorsOnly.trades ? pct(result.after.survivorsOnly.avgReturnPct) : "no trades"}`
              : `every coin of each day from ${shortDay(firstDay)}, dead ones included`
          }
        />
      </div>
      {verdict && <p className="pf-live-verdict">{verdict}</p>}
      <div className="pf-actions">
        <button type="button" className="pf-btn" onClick={() => onTry(c.rule)}>
          Test it yourself
        </button>
        {live && live.trades.length > 0 && (
          <button
            type="button"
            className="pf-btn pf-ghost"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "Hide its live trades" : `Its live trades (${int(live.trades.length)})`}
          </button>
        )}
      </div>
      {open && live && <LiveTrades r={live} />}
    </article>
  );
}

interface FeedItem {
  key: string;
  at: number;
  rule: string;
  mint: string;
  title: string;
  value: number | undefined;
  open: boolean;
  bad: boolean;
}

/** The latest live events across the sealed rules: buys, and how each closed. */
export function liveFeed(report: LiveReport, names: Map<string, string>, max = 8): FeedItem[] {
  const items: FeedItem[] = [];
  for (const r of report.rules) {
    const rule = names.get(r.hash) ?? "A sealed rule";
    for (const p of r.trades) {
      if (p.status === "closed" && p.exit) {
        const stop = p.exitReason === "stop_loss" || p.exitReason === "trailing_stop";
        items.push({
          key: `${p.id}:x`,
          at: p.exit.at,
          rule,
          mint: p.mint,
          title: EVENT[p.exitReason ?? ""] ?? "Closed",
          value: p.returnPct,
          open: false,
          // A stop that sold far below its own level is worth saying out loud.
          bad: stop && p.returnPct !== undefined && p.returnPct < -60,
        });
      } else {
        const now = p.last?.price;
        items.push({
          key: `${p.id}:o`,
          at: p.entry.at,
          rule,
          mint: p.mint,
          title: "Bought",
          value: now ? (now / p.entry.price - 1) * 100 : undefined,
          open: true,
          bad: false,
        });
      }
    }
  }
  return items.sort((a, b) => b.at - a.at).slice(0, max);
}

function LiveFeed({
  report,
  names,
  coinHref,
}: {
  report: LiveReport;
  names: Map<string, string>;
  coinHref?: (mint: string) => string;
}) {
  const items = liveFeed(report, names);
  return (
    <aside className="pf-card pf-feed" aria-label="Live paper trades">
      <div className="pf-live-head">
        <i className="pf-dot" />
        <span className="pf-kicker">Live now · paper money</span>
      </div>
      <p className="pf-dim pf-small">
        One new coin in {int(report.oneIn)} is picked at random the moment it launches. Orders fill
        at the first real trade a second later, at the worse price.
      </p>
      {items.length === 0 ? (
        <p className="pf-dim">No trade yet. New coins launch every few seconds.</p>
      ) : (
        <ul>
          {items.map((i) => (
            <li key={i.key}>
              <div>
                <b>{i.title}</b>{" "}
                <a
                  className="mono"
                  href={coinHref ? coinHref(i.mint) : `https://solscan.io/token/${i.mint}`}
                  target={coinHref ? undefined : "_blank"}
                  rel="noreferrer"
                >
                  {shortMint(i.mint)}
                </a>
                <div className={`pf-small ${i.bad ? "warn" : "pf-dim"}`}>
                  {i.bad
                    ? "A fast fall went straight through the stop"
                    : `${i.rule} · ${ago(i.at, report.at)}`}
                </div>
              </div>
              <span
                className={`mono ${i.value === undefined ? "pf-dim" : i.value >= 0 ? "up" : "down"}`}
              >
                {i.value === undefined ? "–" : pct(i.value)}
                {i.open && <small className="pf-dim"> so far</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="pf-note-box">
        A stop is not a promise. In a fast fall it sells at the next real trade, and Proof shows
        that loss instead of hiding it.
      </p>
    </aside>
  );
}

/**
 * "Sealed on Solana" (ADR-0083, ADR-0088): each rule's fingerprint was signed on chain before its
 * results existed. A card shows what its author saw before the seal, its live paper run since,
 * and the daily retest on every coin of each later day.
 */
export function BoardView({
  board,
  live,
  infos,
  load,
  onTry,
  commitHere,
  coinHref,
}: {
  board: Board;
  /** The live paper runs, when this page can see them (ADR-0084). */
  live: LiveReport | null;
  infos: DatasetInfo[];
  load: (id: string) => Promise<Dataset>;
  onTry: (rule: Strategy) => void;
  /** True where this page can commit (crowlab.ai with a wallet); else it points there. */
  commitHere: boolean;
  /** Where a coin opens; Solscan when not given. */
  coinHref?: (mint: string) => string;
}) {
  const days = useMemo(() => boardDays(infos), [infos]);
  const [loaded, setLoaded] = useState<Dataset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoaded(null);
    Promise.all(days.map((d) => load(d.id)))
      .then((ds) => alive && setLoaded(ds))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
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
  const names = useMemo(() => new Map(board.rules.map((c) => [c.hash, c.name])), [board]);

  return (
    <section className="pf-section" id="pf-board" aria-labelledby="pf-board-title">
      <div className="pf-section-head">
        <span className="pf-eyebrow pf-violet">Sealed on Solana</span>
        <h2 id="pf-board-title">Rules that can't be tuned after the fact</h2>
        <p>
          Each author signed their rule on Solana before its results were in. Since then it trades
          new coins live, with paper money, and every new day it is tested again on every coin.
          Nobody can change it, not even CrowLab.
        </p>
      </div>
      <div className="pf-board-grid">
        <div className="pf-board-rules">
          {board.rules.length === 0 ? (
            <div className="pf-card pf-empty">
              No rule is sealed yet.{" "}
              {commitHere
                ? "Seal yours in step 3: it starts trading live within a minute."
                : "Seal one on crowlab.ai/proof: it starts trading live within a minute."}
            </div>
          ) : (
            board.rules.map((c) => (
              <RuleCard
                key={c.signature}
                c={c}
                result={results.get(c.signature) ?? null}
                live={live?.rules.find((r) => r.hash === c.hash)}
                report={live}
                onTry={onTry}
              />
            ))
          )}
          {error && <p className="warn">Could not load the days to test on: {error}</p>}
        </div>
        {live && <LiveFeed report={live} names={names} coinHref={coinHref} />}
      </div>
      <details className="pf-fine">
        <summary>How the board counts</summary>
        <p>
          Average trade and number of trades, with every fee.{" "}
          {live
            ? `"Live" picks one new launch in ${int(live.oneIn)} at random as it is created, whoever is watching, and follows it while the rule could enter. Orders fill at the first trade a second after their trigger, at the worse of the two prices. `
            : ""}
          The daily retest counts only whole UTC days that began after the seal's block time; the
          day it fell in counts as neither. Each seal is a memo holding{" "}
          <span className="mono">crowlab-proof:1:</span> and the SHA-256 of the rule's JSON: open
          the transaction to see it, or check it with{" "}
          <span className="mono">pnpm proof verify &lt;signature&gt;</span>. The first seal of a
          rule counts; copies are refused.
        </p>
      </details>
    </section>
  );
}
