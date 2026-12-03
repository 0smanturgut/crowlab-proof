import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { mergeDatasets } from "../board/forward";
import type { FillCheckReport } from "../check/fillcheck";
import { ATTRIBUTION } from "../coingecko/attribution";
import { solUsdLookup } from "../coingecko/onchain";
import { backtestDataset, type Dataset, datasetCoverage, decodeDataset } from "../dataset/dataset";
import type { Trade } from "../engine/simulate";
import { type Strategy, strategyProblems } from "../engine/strategy";
import type { LiveReport } from "../live/runner";
import { BoardView, boardDays } from "./Board";
import { FillCheck } from "./FillCheck";
import { int, minutes, pct, utc } from "./format";
import { daysText, fates } from "./plain";
import { Results } from "./Results";
import { RuleEditor } from "./Rule";
import { encodeStrategy, ruleLink, strategyFromHash } from "./share";
import {
  type Board,
  type BuildStatus,
  type CommittedRuleInfo,
  type DatasetInfo,
  type DatasetSource,
  PRESETS,
} from "./source";
import { TradeDetail } from "./TradeDetail";

const OBSERVE_MIN = 24 * 60;
/** The dataset picker's "every whole day at once" choice. */
const ALL = "all";

/** Keep a preset's name only while it is unchanged; an edited one says so. */
function named(s: Strategy): Strategy {
  const base = PRESETS.find((p) => s.name === p.name || s.name === `${p.name} (edited)`);
  if (!base) return s;
  const same = JSON.stringify({ ...s, name: base.name }) === JSON.stringify(base);
  return { ...s, name: same ? base.name : `${base.name} (edited)` };
}

function Coverage({ d }: { d: Dataset }) {
  const c = datasetCoverage(d);
  return (
    <ul className="pf-facts-list">
      <li>
        <b>{int(c.sampled)}</b> coins:{" "}
        {c.sampled < c.eligible
          ? `a random sample of the ${int(c.eligible)}`
          : `all ${int(c.eligible)}`}{" "}
        Pump launches from {utc(Date.parse(d.universe.window.from) / 1000)} to{" "}
        {utc(Date.parse(d.universe.window.to) / 1000)}
      </li>
      <li>
        <b>{int(c.withCandles)}</b> with Coingecko candles ({c.withCandlesPct.toFixed(0)}%);{" "}
        <b>{int(c.noCandles)}</b> never traded enough for one
      </li>
      <li>
        <b>{int(c.graduated)}</b> reached PumpSwap
        {c.firstCandleDelayMedianMin !== null &&
          `; the first candle came a median ${minutes(c.firstCandleDelayMedianMin)} after launch`}
      </li>
      {c.mayhem > 0 && (
        <li>
          <b>{int(c.mayhem)}</b> mayhem-mode launches left out: their curve's reserves move between
          trades, so a fill cannot be priced from the candle alone
        </li>
      )}
      {c.excluded + c.failed > 0 && (
        <li className="warn">
          {int(c.excluded)} not quoted in SOL, {int(c.failed)} failed to load
        </li>
      )}
    </ul>
  );
}

const DOT = <i className="pf-dot" />;

export interface ProofAppProps {
  /** Where datasets come from. Without one, the page only opens dataset files. */
  source?: DatasetSource;
  /** The test on crowlab.ai, for links. Null on crowlab.ai itself: links point at this page. */
  crowlabUrl?: string | null;
  /**
   * On crowlab.ai: sign the rule's fingerprint on Solana with the visitor's wallet (ADR-0083).
   * Resolves with the committed rule, or rejects with a message for the visitor.
   */
  onCommit?: (s: Strategy) => Promise<CommittedRuleInfo>;
  /**
   * Called with the rule whenever it changes. On crowlab.ai the order panel can then fill in its
   * stop-loss, take-profit and trailing orders from the rule last tested here (ADR-0084).
   */
  onStrategy?: (s: Strategy) => void;
  /** Where a coin opens (crowlab.ai's coin page); Solscan when not given. */
  coinHref?: (mint: string) => string;
  /** Shown under the seal button, e.g. how to use the rule's exits on a coin you hold. */
  sealExtra?: React.ReactNode;
}

const BUILD_DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/**
 * CrowLab Proof, v2 (ADR-0088): one page in three steps. Pick a rule, see what it did to every
 * coin, dead ones included, then seal it on Solana and watch it trade live on paper. Everything
 * technical (coverage, assumptions, files, the 120-trade check) stays one tap away.
 */
export function ProofApp({
  source,
  crowlabUrl = "https://crowlab.ai/proof",
  onCommit,
  onStrategy,
  coinHref,
  sealExtra,
}: ProofAppProps) {
  const [infos, setInfos] = useState<DatasetInfo[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<Strategy>(
    () =>
      strategyFromHash(globalThis.location?.hash ?? "") ?? structuredClone(PRESETS[0] as Strategy),
  );
  const [open, setOpen] = useState<Trade | null>(null);
  const [copied, setCopied] = useState(false);
  const [build, setBuild] = useState<BuildStatus["building"]>(null);
  const [check, setCheck] = useState<FillCheckReport | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [live, setLive] = useState<LiveReport | null>(null);
  const [commitName, setCommitName] = useState("");
  const [commit, setCommit] = useState<
    | { phase: "idle" }
    | { phase: "working" }
    | { phase: "done"; rule: CommittedRuleInfo }
    | { phase: "error"; message: string }
  >({ phase: "idle" });

  // One fetch per dataset, shared by the picker and the board.
  const cache = useRef(new Map<string, Promise<Dataset>>());
  const loadOne = useCallback(
    (id: string) => {
      if (!source) return Promise.reject(new Error("No datasets."));
      let p = cache.current.get(id);
      if (!p) {
        p = source.load(id);
        cache.current.set(id, p);
        p.catch(() => cache.current.delete(id));
      }
      return p;
    },
    [source],
  );

  const latest = useRef(0);
  const choose = useCallback(
    async (id: string, list: DatasetInfo[]) => {
      const ticket = ++latest.current;
      setPick(id);
      setStatus("Loading the coins…");
      setError(null);
      try {
        const d =
          id === ALL
            ? mergeDatasets(await Promise.all(boardDays(list).map((x) => loadOne(x.id))))
            : await loadOne(id);
        if (ticket !== latest.current) return;
        setDataset(d);
        setStatus(null);
      } catch (e) {
        if (ticket !== latest.current) return;
        setError((e as Error).message);
        setStatus(null);
      }
    },
    [loadOne],
  );

  useEffect(() => {
    if (!source) return;
    source
      .list()
      .then((list) => {
        setInfos(list);
        const first = boardDays(list).length > 1 ? ALL : list[0]?.id;
        if (first) void choose(first, list);
      })
      .catch((e: Error) => setError(`Could not list datasets: ${e.message}`));
    source
      .status?.()
      .then((s) => setBuild(s.building))
      .catch(() => setBuild(null));
    source
      .fillCheck?.()
      .then(setCheck)
      .catch(() => setCheck(null));
    source
      .board?.()
      .then(setBoard)
      .catch(() => setBoard(null));
  }, [source, choose]);

  // The live paper runs move every few seconds; the board polls them while the page is open.
  useEffect(() => {
    if (!source?.live) return;
    const read = () =>
      source
        .live?.()
        .then(setLive)
        .catch(() => undefined);
    void read();
    const timer = setInterval(read, 30_000);
    return () => clearInterval(timer);
  }, [source]);

  // A new rule starts with its own name; an edit keeps whatever the visitor typed.
  useEffect(() => {
    setCommitName(strategy.name.replace(/ \(edited\)$/, ""));
    setCommit({ phase: "idle" });
  }, [strategy.name]);

  const commitRule = async () => {
    if (!onCommit) return;
    setCommit({ phase: "working" });
    try {
      const rule = await onCommit({ ...strategy, name: commitName.trim() });
      if (rule.status === "failed") throw new Error("Solana did not confirm the seal.");
      setCommit({ phase: "done", rule });
      if (rule.committedAt !== null)
        setBoard((b) =>
          b && !b.rules.some((r) => r.signature === rule.signature)
            ? { ...b, rules: [...b.rules, rule] }
            : b,
        );
    } catch (e) {
      setCommit({ phase: "error", message: (e as Error).message });
    }
  };

  useEffect(() => {
    globalThis.history?.replaceState(null, "", `#rule=${encodeStrategy(strategy)}`);
    onStrategy?.(strategy);
  }, [strategy, onStrategy]);

  const openFile = async (file: File) => {
    setError(null);
    try {
      setDataset(decodeDataset(await file.text()));
      setPick(null);
      latest.current++;
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const deferred = useDeferredValue(strategy);
  const problems = strategyProblems(strategy);
  const result = useMemo(() => {
    if (!dataset || strategyProblems(deferred).length) return null;
    return backtestDataset(dataset, deferred, { observeMin: OBSERVE_MIN });
  }, [dataset, deferred]);
  const solUsd = useMemo(() => (dataset ? solUsdLookup(dataset.solUsd) : null), [dataset]);
  const stale = deferred !== strategy;
  const days = useMemo(() => (infos ? boardDays(infos) : []), [infos]);

  const here = globalThis.location ? `${location.origin}${location.pathname}` : "";
  const link = ruleLink(crowlabUrl ?? here, strategy);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const openCoin = open && dataset?.coins.find((c) => c.mint === open.mint);
  const when = dataset ? daysText(dataset.universe.window.from, dataset.universe.window.to) : null;
  const fate = result ? fates(result.coins) : null;
  const deadShare = fate?.priced ? Math.round((fate.dead / fate.priced) * 100) : null;
  const go = (id: string) => () =>
    globalThis.document?.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <div className="pf-app">
      <header className="pf-hero">
        <div className="pf-hero-text">
          <span className="pf-eyebrow">CrowLab Proof</span>
          <h1>Test a memecoin rule before you risk a single SOL.</h1>
          <p>
            Most backtests only count the coins that survived. Proof counts every launch, the dead
            ones too, so you see what your rule would really have done.
          </p>
          <div className="pf-pills">
            {check && (
              <button type="button" className="pf-pill" onClick={go("pf-check")}>
                <svg
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                >
                  <path d="M5 12l5 5L20 7" />
                </svg>
                Priced like Solana on {int(check.summary.coingecko.matching)} of{" "}
                {int(check.summary.coingecko.checked)} real trades
              </button>
            )}
            {board && board.rules.length > 0 && (
              <button type="button" className="pf-pill" onClick={go("pf-board")}>
                {DOT}
                {int(board.rules.length)} sealed {board.rules.length === 1 ? "rule" : "rules"}{" "}
                trading live
              </button>
            )}
            <a className="pf-pill" href={ATTRIBUTION.onchain.href} target="_blank" rel="noreferrer">
              {ATTRIBUTION.onchain.text}
            </a>
          </div>
        </div>
        <div className="pf-hero-stat" aria-live="polite">
          {deadShare !== null && fate && when ? (
            <>
              <strong>{deadShare}%</strong>
              <span>
                of the {int(fate.priced)} coins with a price, launched {when}, were dead a day
                later.
              </span>
              <small>
                {fate.alive === 0
                  ? "Not one survived. A test on survivors only would see none of them."
                  : `${int(fate.alive)} survived. A survivors-only test sees only those.`}
              </small>
            </>
          ) : (
            <span className="pf-dim">{status ?? "Loading the coins…"}</span>
          )}
        </div>
      </header>

      <nav className="pf-steps" aria-label="Steps">
        <button type="button" onClick={go("pf-rule")}>
          <b>1</b>
          <span>
            Pick a rule
            <small>{strategy.name}</small>
          </span>
        </button>
        <button type="button" onClick={go("pf-result")}>
          <b>2</b>
          <span>
            See every coin it buys
            <small>
              {result
                ? result.all.trades
                  ? `${int(result.all.trades)} trades · ${pct(result.all.avgReturnPct)} a trade`
                  : "no trades yet"
                : "winners, losers and the dead"}
            </small>
          </span>
        </button>
        <button type="button" onClick={go("pf-seal")}>
          <b>3</b>
          <span>
            Seal it, watch it live
            <small>signed on Solana, traded with paper money</small>
          </span>
        </button>
      </nav>

      <main className="pf-work">
        <div className="pf-col-rule" id="pf-rule">
          <h2 className="pf-step-title">
            <b>1</b> Your rule
          </h2>
          <RuleEditor
            strategy={strategy}
            onChange={(s) => setStrategy(named(s))}
            problems={problems}
          />
        </div>

        <div className={`pf-col-out${stale ? " pf-stale" : ""}`} id="pf-result">
          <div className="pf-out-head">
            <h2 className="pf-step-title">
              <b>2</b> What really happened
            </h2>
            {infos && infos.length > 0 && (
              <label className="pf-select">
                <span className="pf-sr">Coins to test on</span>
                <select
                  value={pick ?? ""}
                  onChange={(e) => e.target.value && void choose(e.target.value, infos)}
                >
                  {pick === null && <option value="">Opened from a file</option>}
                  {days.length > 1 && (
                    <option value={ALL}>
                      All {days.length} days · {int(days.reduce((n, d) => n + d.coins, 0))} launches
                    </option>
                  )}
                  {infos.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.label} · {int(i.coins)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {error && <p className="pf-alert">{error}</p>}
          {result && dataset ? (
            <Results
              r={result}
              dataset={dataset}
              onOpen={setOpen}
              onExits={(exit) => setStrategy(named({ ...strategy, exit }))}
            />
          ) : dataset ? (
            <div className="pf-card pf-empty">Fix the rule on the left to see its result.</div>
          ) : status ? (
            <div className="pf-card pf-loading">
              <div className="pf-shimmer" />
              <span className="pf-dim">{status}</span>
            </div>
          ) : build && infos?.length === 0 ? (
            <div className="pf-card pf-empty">
              <h3>The first day of coins is being built</h3>
              <p>
                {int(build.loaded)} of {int(build.coins)} coins launched on{" "}
                {BUILD_DAY.format(new Date(`${build.day}T00:00:00Z`))} have their Coingecko candles
                so far. It appears here as soon as every coin is in, dead ones included.
              </p>
            </div>
          ) : source?.status && infos?.length === 0 ? (
            <div className="pf-card pf-empty">
              <h3>The first day of coins is on its way</h3>
              <p>
                The server builds one for each finished day: a sample of that day's Pump launches,
                dead coins included, with each coin's Coingecko candles. Check back shortly.
              </p>
            </div>
          ) : (
            <div className="pf-card pf-empty">
              <h3>Open a dataset to start</h3>
              <p>
                A dataset is a sample of Pump launches with each coin's Coingecko candles. Build one
                with your own key (or none), then open it under "Where the numbers come from".
              </p>
            </div>
          )}
        </div>
      </main>

      <section className="pf-section" id="pf-seal" aria-labelledby="pf-seal-title">
        <div className="pf-card pf-seal-card">
          <div className="pf-seal-text">
            <h2 className="pf-step-title" id="pf-seal-title">
              <b>3</b> Seal it and watch it live
            </h2>
            <p>
              A backtest can be tuned until it looks good. A sealed rule can't: your wallet signs
              its fingerprint on Solana, and from the next minute it trades new coins live with
              paper money, for everyone to see.
            </p>
            <ul className="pf-ticks">
              <li>One signature: a memo holding the rule's fingerprint</li>
              <li>Network fee under 0.00001 SOL; CrowLab holds no key and charges nothing</li>
              <li>No real money is traded: live runs use paper money</li>
            </ul>
          </div>
          <div className="pf-seal-form">
            {onCommit ? (
              <>
                <label className="pf-field">
                  <span>Name it for the board</span>
                  <input
                    value={commitName}
                    maxLength={60}
                    onChange={(e) => setCommitName(e.target.value)}
                    placeholder="My first rule"
                  />
                </label>
                <button
                  type="button"
                  className="pf-btn pf-primary pf-big"
                  disabled={problems.length > 0 || !commitName.trim() || commit.phase === "working"}
                  onClick={() => void commitRule()}
                >
                  {commit.phase === "working" ? "Waiting for your wallet…" : "Seal on Solana"}
                </button>
                {commit.phase === "done" && (
                  <p className="pf-ok">
                    {commit.rule.committedAt !== null
                      ? `Sealed at ${utc(commit.rule.committedAt)}. It trades live within a minute; the daily retest starts the next UTC day.`
                      : "Sent. It joins the board as soon as Solana confirms it, usually within a minute."}
                  </p>
                )}
                {commit.phase === "error" && <p className="pf-alert">{commit.message}</p>}
              </>
            ) : (
              <a className="pf-btn pf-primary pf-big" href={link} target="_blank" rel="noreferrer">
                Seal it on crowlab.ai
              </a>
            )}
            <button type="button" className="pf-btn pf-ghost" onClick={() => void copy()}>
              {copied ? "Link copied" : "Copy a link to this test"}
            </button>
            {sealExtra}
          </div>
        </div>
      </section>

      {board && infos && (
        <BoardView
          board={board}
          live={live}
          infos={infos}
          load={loadOne}
          onTry={(rule) => {
            setStrategy(structuredClone(rule));
            go("pf-rule")();
          }}
          commitHere={Boolean(onCommit)}
          coinHref={coinHref}
        />
      )}

      {check && <FillCheck report={check} />}

      <section className="pf-section" id="pf-method" aria-labelledby="pf-method-title">
        <div className="pf-section-head">
          <span className="pf-eyebrow">Method</span>
          <h2 id="pf-method-title">Where the numbers come from</h2>
        </div>
        <div className="pf-method">
          <div className="pf-card">
            <h3>The coins{when ? `, ${when}` : ""}</h3>
            {dataset ? <Coverage d={dataset} /> : <p className="pf-dim">No coins loaded yet.</p>}
            <p className="pf-dim pf-small">
              Coin list: CrowLab's index of Pump launches on Solana. Prices: Coingecko onchain
              minute candles. A coin counts as alive if, 24 hours after launch, it is worth at least
              $10k and less than 90% below its high.
            </p>
          </div>
          <div className="pf-card">
            <h3>Test your own data</h3>
            <p className="pf-dim">
              Build a dataset with your own Coingecko key, or none, and open it here. Nothing leaves
              your browser.
            </p>
            <pre className="mono">
              pnpm proof dataset --from 2026-11-28T00:00Z --to 2026-11-29T00:00Z --sample 300
            </pre>
            <label className="pf-btn pf-ghost pf-file">
              Open a dataset file
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void openFile(f);
                }}
              />
            </label>
          </div>
          <div className="pf-card">
            <h3>Open source</h3>
            <p className="pf-dim">
              The engine, the dataset format, the fill check and this page are MIT licensed. Run
              every number yourself.
            </p>
            <p className="pf-links">
              <a
                href="https://github.com/0smanturgut/crowlab-proof"
                target="_blank"
                rel="noreferrer"
              >
                Source on GitHub (MIT)
              </a>
              <a href={ATTRIBUTION.onchain.href} target="_blank" rel="noreferrer">
                {ATTRIBUTION.onchain.text}
              </a>
            </p>
          </div>
        </div>
      </section>

      {open && openCoin && solUsd && result && (
        <TradeDetail
          trade={open}
          coin={openCoin}
          result={result.coins.find((c) => c.mint === open.mint)}
          solUsd={solUsd}
          observeMin={OBSERVE_MIN}
          coinHref={coinHref}
          onClose={() => setOpen(null)}
        />
      )}

      <footer className="pf-foot">
        <a href={ATTRIBUTION.onchain.href} target="_blank" rel="noreferrer">
          {ATTRIBUTION.onchain.text}
        </a>
        <span>
          Coin list: CrowLab's index of Pump launches on Solana. Not affiliated with or endorsed by
          Coingecko or Pump.
        </span>
        <a href="https://github.com/0smanturgut/crowlab-proof" target="_blank" rel="noreferrer">
          Source (MIT)
        </a>
      </footer>
    </div>
  );
}
