import { useEffect, useRef } from "react";
import { ATTRIBUTION } from "../coingecko/attribution";
import { marketCapSol, PUMP_CURVE } from "../engine/curve";
import type { Fill } from "../engine/fills";
import type { CandleRef, CoinResult, Trade } from "../engine/simulate";
import type { Candle, CoinHistory, SolUsd } from "../engine/types";
import { CoinChart } from "./CoinChart";
import { int, pct, plainSol, shortMint, sol, tinyPrice, usd, utc } from "./format";

/** Anyone can re-check a candle without a key: the same onchain data on GeckoTerminal's API. */
export const keylessCandleUrl = (ref: CandleRef) =>
  `https://api.geckoterminal.com/api/v2/networks/solana/pools/${ref.pool}/ohlcv/minute?aggregate=1&before_timestamp=${ref.t + 60}&limit=3&currency=token`;

const candleAt = (coin: CoinHistory, ref: CandleRef | null): Candle | undefined =>
  ref
    ? coin.series.find((s) => s.pool === ref.pool)?.candles.find((c) => c.t === ref.t)
    : undefined;

function FillRows({
  buy,
  sell,
  solUsd,
  buyAt,
  sellAt,
}: {
  buy: Fill;
  sell: Fill;
  solUsd: SolUsd;
  buyAt: number;
  sellAt: number;
}) {
  const mc = (f: Fill, t: number) => usd(marketCapSol(f.spotPrice, PUMP_CURVE) * solUsd(t));
  const rows: [string, string, string][] = [
    ["Time", utc(buyAt), utc(sellAt)],
    [
      "Where",
      buy.venue === "curve" ? "Pump curve" : "PumpSwap",
      sell.venue === "curve" ? "Pump curve" : "PumpSwap",
    ],
    [
      "Price before the trade",
      `${tinyPrice(buy.spotPrice)} SOL`,
      `${tinyPrice(sell.spotPrice)} SOL`,
    ],
    ["Market cap", mc(buy, buyAt), mc(sell, sellAt)],
    ["Tokens", int(Math.round(buy.tokens)), int(Math.round(sell.tokens))],
    ["SOL", `${plainSol(buy.sol, 4)} out`, `${plainSol(sell.sol, 4)} in`],
    ["CrowLab fee (0.8%)", plainSol(buy.crowlabFeeSol, 5), plainSol(sell.crowlabFeeSol, 5)],
    ["Pump fee", plainSol(buy.venueFeeSol, 5), plainSol(sell.venueFeeSol, 5)],
    ["Network fee", plainSol(buy.networkFeeSol, 5), plainSol(sell.networkFeeSol, 5)],
    ["Price impact", plainSol(buy.impactSol, 5), plainSol(sell.impactSol, 5)],
  ];
  return (
    <table className="pf-fills">
      <thead>
        <tr>
          <th />
          <th>Buy</th>
          <th>Sell</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, a, b]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className="mono">{a}</td>
            <td className="mono">{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CandleSource({
  label,
  coin,
  at,
}: {
  label: string;
  coin: CoinHistory;
  at: CandleRef | null;
}) {
  const c = candleAt(coin, at);
  if (!at) return null;
  return (
    <div className="pf-source">
      <div className="pf-source-head">
        <b>{label}</b>{" "}
        <span className="faint">
          {utc(at.t)} · {at.venue === "curve" ? "Pump curve" : "PumpSwap"} pool {shortMint(at.pool)}
        </span>
      </div>
      {c && (
        <code className="mono">
          open {tinyPrice(c.o)} · high {tinyPrice(c.h)} · low {tinyPrice(c.l)} · close{" "}
          {tinyPrice(c.c)} SOL · volume {c.v.toFixed(3)} SOL
        </code>
      )}
      <div className="pf-source-links">
        <span className="mono faint">
          /onchain/networks/solana/pools/{shortMint(at.pool)}/ohlcv/minute?currency=token
        </span>
        <a href={keylessCandleUrl(at)} target="_blank" rel="noreferrer">
          Check this candle yourself (no key)
        </a>
      </div>
    </div>
  );
}

export function TradeDetail({
  trade,
  coin,
  result,
  solUsd,
  observeMin,
  coinHref,
  onClose,
}: {
  trade: Trade;
  coin: CoinHistory;
  result: CoinResult | undefined;
  solUsd: SolUsd;
  observeMin: number;
  /** Where the coin opens on the host site (crowlab.ai's coin page); Solscan otherwise. */
  coinHref?: (mint: string) => string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);
  const end = coin.createdAt + observeMin * 60;
  const fall =
    result?.highPrice && result.finalPrice
      ? (1 - result.finalPrice / result.highPrice) * 100
      : null;
  return (
    <dialog ref={dialog} className="pf-dialog" onClose={onClose}>
      <div className="pf-dialog-body">
        <header>
          <div>
            <h2>
              {trade.symbol || "?"} <span className="mono faint">{shortMint(trade.mint)}</span>
            </h2>
            <p className="faint">
              Launched {utc(coin.createdAt)} ·{" "}
              <span className={`pf-fate ${trade.coinAlive ? "alive" : "dead"}`}>
                {trade.coinAlive ? "Alive" : "Died"}
              </span>{" "}
              · result{" "}
              <b className={trade.pnlSol >= 0 ? "up" : "down"}>
                {sol(trade.pnlSol, 4)} ({pct(trade.returnPct)})
              </b>
            </p>
          </div>
          <button
            type="button"
            className="pf-close"
            onClick={() => dialog.current?.close()}
            aria-label="Close"
          >
            ×
          </button>
        </header>

        <CoinChart
          coin={coin}
          trade={trade}
          solUsd={solUsd}
          until={Math.max(end, trade.exitAt + 3600)}
        />
        <p className="pf-attr">
          Market cap from Coingecko minute candles (price × 1B supply × SOL price).{" "}
          <a href={ATTRIBUTION.onchain.href} target="_blank" rel="noreferrer">
            {ATTRIBUTION.onchain.text}
          </a>
        </p>

        <div className="pf-grid2">
          <div>
            <h3 className="pf-h3">The fills</h3>
            <FillRows
              buy={trade.entry}
              sell={trade.exit}
              solUsd={solUsd}
              buyAt={trade.entryAt}
              sellAt={trade.exitAt}
            />
          </div>
          <div>
            <h3 className="pf-h3">The data behind it</h3>
            <CandleSource label="Signal candle" coin={coin} at={trade.signalCandle} />
            <CandleSource label="Exit candle" coin={coin} at={trade.exitCandle} />
            <h3 className="pf-h3">Why it counts as {trade.coinAlive ? "alive" : "dead"}</h3>
            <p className="pf-why">
              {result?.finalMarketCapUsd != null
                ? `${Math.round(observeMin / 60)} h after launch its market cap was ${usd(result.finalMarketCapUsd)}${fall !== null ? `, ${fall.toFixed(0)}% below its high` : ""}. Alive needs at least $10k and less than a 90% fall.`
                : "No candles in the first 24 hours."}
            </p>
            <p className="pf-links">
              {coinHref && <a href={coinHref(trade.mint)}>Open the coin on CrowLab</a>}
              <a
                href={`https://www.geckoterminal.com/solana/pools/${trade.signalCandle.pool}`}
                target="_blank"
                rel="noreferrer"
              >
                Pool on GeckoTerminal
              </a>
              <a href={`https://solscan.io/token/${trade.mint}`} target="_blank" rel="noreferrer">
                Token on Solscan
              </a>
            </p>
          </div>
        </div>
      </div>
    </dialog>
  );
}
