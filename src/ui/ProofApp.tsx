import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import type { FillCheckReport } from "../check/fillcheck";
import { ATTRIBUTION } from "../coingecko/attribution";
import { solUsdLookup } from "../coingecko/onchain";
import { backtestDataset, type Dataset, datasetCoverage, decodeDataset } from "../dataset/dataset";
import type { Trade } from "../engine/simulate";
import { type Strategy, strategyProblems } from "../engine/strategy";
import type { LiveReport } from "../live/runner";
import { BoardView } from "./Board";
import { FillCheck } from "./FillCheck";
import { int, minutes, ordinal, utc } from "./format";
import { Results } from "./Results";
import { StrategyForm } from "./StrategyForm";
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

/** Keep a preset's name only while it is unchanged; an edited one says so. */
function named(s: Strategy): Strategy {
  const base = PRESETS.find((p) => s.name === p.name || s.name === `${p.name} (edited)`);
  if (!base) return s;
  const same = JSON.stringify({ ...s, name: base.name }) === JSON.stringify(base);
  return { ...s, name: same ? base.name : `${base.name} (edited)` };
}

function Coverage({ d }: { d: Dataset }) {
  const c = datasetCoverage(d);
  const day = (iso: string) => iso.slice(0, 16).replace("T", " ");
  return (
    <div className="pf-coverage">
      <span>
        <b>{int(c.sampled)}</b> coins:{" "}
        {c.sampled < c.eligible ? `every ${ordinal(d.universe.sample.every)} of` : "all"}{" "}
        {int(c.eligible)} Pump launches, {day(d.universe.window.from)} to{" "}
        {day(d.universe.window.to)} UTC
      </span>
      <span>
        <b>{int(c.withCandles)}</b> with Coingecko candles ({c.withCandlesPct.toFixed(0)}%)
      </span>
      <span>
        <b>{int(c.noCandles)}</b> never traded enough for a candle
      </span>
      <span>
        <b>{int(c.graduated)}</b> reached PumpSwap
      </span>
      {c.firstCandleDelayMedianMin !== null && (
        <span>first candle a median {minutes(c.firstCandleDelayMedianMin)} after launch</span>
      )}
      {c.mayhem > 0 && (
        <span
          className="faint"
          title="On chain, a mayhem-mode curve's reserves move between trades, so a fill cannot be priced from the candle alone."
        >
          {int(c.mayhem)} mayhem-mode launches left out: their curve's reserves move between trades
        </span>
      )}
      {c.excluded + c.failed > 0 && (
        <span className="warn">
          {int(c.excluded)} not quoted in SOL, {int(c.failed)} failed to load
        </span>
      )}
    </div>
  );
}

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
}

const BUILD_DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export function ProofApp({
  source,
  crowlabUrl = "https://crowlab.ai/proof",
  onCommit,
  onStrategy,
}: ProofAppProps) {
  const [infos, setInfos] = useState<DatasetInfo[] | null>(null);
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<Strategy>(
    () =>
      strategyFromHash(globalThis.location?.hash ?? "") ?? structuredClone(PRESETS[1] as Strategy),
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

  const load = useCallback(
    async (id: string) => {
      if (!source) return;
      setDatasetId(id);
      setStatus("Loading the dataset…");
      setError(null);
      try {
        setDataset(await source.load(id));
        setStatus(null);
      } catch (e) {
        setError((e as Error).message);
        setStatus(null);
      }
    },
    [source],
  );

  useEffect(() => {
    if (!source) return;
    source
      .list()
      .then((list) => {
        setInfos(list);
        if (list[0]) void load(list[0].id);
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
  }, [source, load]);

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
      if (rule.status === "failed") throw new Error("Solana did not confirm the commitment.");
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
  const loadForBoard = useCallback(
    (id: string) => (source ? source.load(id) : Promise.reject(new Error("No datasets."))),
    [source],
  );

  useEffect(() => {
    globalThis.history?.replaceState(null, "", `#rule=${encodeStrategy(strategy)}`);
    onStrategy?.(strategy);
  }, [strategy, onStrategy]);

  const openFile = async (file: File) => {
    setError(null);
    try {
      setDataset(decodeDataset(await file.text()));
      setDatasetId(null);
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

  return (
    <div className="pf-app">
      <header className="pf-top">
        <div>
          <h1>
            CrowLab <span>Proof</span>
          </h1>
          <p>
            Memecoin backtests lie: they only test the coins that survived. Proof tests your rule on
            every launch, dead coins included, with Pump's own curve math, checked against real
            trades on Solana.
          </p>
        </div>
        <a className="pf-attr-top" href={ATTRIBUTION.onchain.href} target="_blank" rel="noreferrer">
          {ATTRIBUTION.onchain.text}
        </a>
      </header>

      <div className="pf-databar">
        {infos && infos.length > 0 && (
          <label className="pf-select">
            <span>Dataset</span>
            <select value={datasetId ?? ""} onChange={(e) => void load(e.target.value)}>
              {datasetId === null && <option value="">Opened from a file</option>}
              {infos.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label} · {int(i.coins)} coins
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="pf-file">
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
        {build && (
          <span className="faint">
            Building the launches of {BUILD_DAY.format(new Date(`${build.day}T00:00:00Z`))}:{" "}
            {int(build.loaded)} of {int(build.coins)} coins loaded
          </span>
        )}
        {status && <span className="faint">{status}</span>}
        {error && <span className="warn">{error}</span>}
      </div>
      {dataset && <Coverage d={dataset} />}

      <main className="pf-main">
        <aside className="pf-side">
          <StrategyForm
            strategy={strategy}
            onChange={(s) => setStrategy(named(s))}
            problems={problems}
          />
          <div className="pf-actions">
            <button type="button" className="pf-btn" onClick={() => void copy()}>
              {copied ? "Link copied" : "Copy a link to this test"}
            </button>
            {crowlabUrl ? (
              <a className="pf-btn pf-primary" href={link} target="_blank" rel="noreferrer">
                Open on crowlab.ai
              </a>
            ) : null}
          </div>
          {onCommit && (
            <div className="pf-commit">
              <label>
                Name it, then commit and arm it
                <input
                  value={commitName}
                  maxLength={60}
                  onChange={(e) => setCommitName(e.target.value)}
                  placeholder="A name for the board"
                />
              </label>
              <button
                type="button"
                className="pf-btn pf-primary"
                disabled={problems.length > 0 || !commitName.trim() || commit.phase === "working"}
                onClick={() => void commitRule()}
              >
                {commit.phase === "working" ? "Waiting for your wallet…" : "Commit on Solana"}
              </button>
              {commit.phase === "done" && (
                <p className="pf-note up">
                  {commit.rule.committedAt !== null
                    ? `Committed at ${utc(commit.rule.committedAt)}. It runs live on paper within a minute, and the daily test starts the next UTC day.`
                    : "Sent. It joins the board as soon as Solana confirms it, usually within a minute."}
                </p>
              )}
              {commit.phase === "error" && <p className="pf-note warn">{commit.message}</p>}
              <p className="pf-note">
                Your wallet signs a memo holding this rule's fingerprint, so the rule cannot be
                changed after its results are in. Then the rule is armed on paper: it trades new
                launches live, at Solana's prices, with no money at stake. The network fee is under
                0.00001 SOL; CrowLab holds no key and charges nothing.
              </p>
            </div>
          )}
          <p className="pf-note">
            A backtest is not a promise: it shows what the rule would have done. That is why
            committed rules also run live, on paper, where nobody can tune them.
          </p>
        </aside>

        <div className={`pf-out${stale ? " pf-stale" : ""}`}>
          {result ? (
            <Results r={result} onOpen={setOpen} />
          ) : dataset ? null : build && infos?.length === 0 ? (
            <div className="pf-welcome">
              <h2>The first dataset is being built</h2>
              <p>
                {int(build.loaded)} of {int(build.coins)} coins launched on{" "}
                {BUILD_DAY.format(new Date(`${build.day}T00:00:00Z`))} have their Coingecko candles
                so far. It appears here as soon as every coin is in, dead ones included.
              </p>
            </div>
          ) : source?.status && infos?.length === 0 ? (
            <div className="pf-welcome">
              <h2>The first dataset is on its way</h2>
              <p>
                The server builds one for each finished day: a sample of that day's Pump launches,
                dead coins included, with each coin's Coingecko candles. Check back shortly, or open
                a dataset file you built yourself.
              </p>
            </div>
          ) : (
            <div className="pf-welcome">
              <h2>Load a dataset to start</h2>
              <p>
                A dataset is a sample of Pump launches from CrowLab's onchain index, with each
                coin's Coingecko candles. Build one with your own key (or none) and open it here:
              </p>
              <pre className="mono">
                pnpm proof dataset --from 2026-11-28T00:00Z --to 2026-11-29T00:00Z --sample 300
              </pre>
            </div>
          )}
        </div>
      </main>

      {board && infos && (
        <BoardView
          board={board}
          live={live}
          infos={infos}
          load={loadForBoard}
          onTry={(rule) => {
            setStrategy(structuredClone(rule));
            globalThis.scrollTo?.({ top: 0, behavior: "smooth" });
          }}
          commitHere={Boolean(onCommit)}
        />
      )}

      {check && <FillCheck report={check} />}

      {open && openCoin && solUsd && result && (
        <TradeDetail
          trade={open}
          coin={openCoin}
          result={result.coins.find((c) => c.mint === open.mint)}
          solUsd={solUsd}
          observeMin={OBSERVE_MIN}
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
