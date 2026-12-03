import { useState } from "react";
import { type CheckedTrade, DUST_SOL, type FillCheckReport } from "../check/fillcheck";
import { ATTRIBUTION } from "../coingecko/attribution";
import { int, plainPct, utc } from "./format";

/** A share that is tiny but not zero reads as "under 0.0001%", never as "0.0000%". */
function errorPct(v: number | null): string {
  if (v === null) return "–";
  const a = Math.abs(v);
  if (a === 0) return "0%";
  if (a < 0.0001) return "under 0.0001%";
  return `${a < 0.01 ? a.toFixed(4) : a.toFixed(2)}%`;
}

const amount = (t: CheckedTrade, v: number) =>
  t.side === "buy"
    ? `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} tokens`
    : `${v.toFixed(6)} SOL`;

function Tile(p: { kicker: string; value: string; note: string; tone?: "good" | "warn" }) {
  return (
    <div className={`pf-claim pf-check-tile${p.tone ? ` pf-${p.tone}` : ""}`}>
      <span className="pf-kicker">{p.kicker}</span>
      <strong>{p.value}</strong>
      <span>{p.note}</span>
    </div>
  );
}

/**
 * "Are the numbers right?": real Pump trades, read from their Solana transactions, re-priced by
 * the same engine the backtest uses. Every trade links to its transaction.
 */
export function FillCheck({ report }: { report: FillCheckReport }) {
  const [open, setOpen] = useState(false);
  const s = report.summary;
  const standard = s.trades - s.mayhem;
  const above = s.candle.proofAtOrAboveShare;
  return (
    <section className="pf-section" id="pf-check" aria-labelledby="pf-check-title">
      <div className="pf-section-head">
        <span className="pf-eyebrow">Checked against Solana</span>
        <h2 id="pf-check-title">Are the numbers right?</h2>
        <p>
          Proof took {int(s.trades)} real Pump trades, read each one from its Solana transaction,
          and priced it again with the same engine the test uses, from only the price before it and
          the amount in.
        </p>
      </div>
      <div className="pf-check-grid">
        <Tile
          kicker="Engine vs chain"
          value={errorPct(s.output.medianAbsPct)}
          note={`median error on the tokens or SOL out, ${int(s.scored)} trades of ${DUST_SOL} SOL or more; worst ${errorPct(s.output.maxAbsPct)}`}
          tone="good"
        />
        <Tile
          kicker="Pump's fee rate"
          value={`${int(s.fee.bpsMatch)} of ${int(standard)}`}
          note="trades where the engine charged the rate the program charged"
          tone="good"
        />
        <Tile
          kicker="Coingecko vs chain"
          value={`${int(s.coingecko.matching)} of ${int(s.coingecko.checked)}`}
          note="trades where Coingecko's amounts equal the transaction's, to the unit"
          tone="good"
        />
        <Tile
          kicker="Minute candle vs real price"
          value={s.candle.medianAbsPct === null ? "–" : plainPct(s.candle.medianAbsPct)}
          note={`median gap at the moment of a trade; 90% within ${s.candle.p90AbsPct === null ? "–" : plainPct(s.candle.p90AbsPct)}`}
          tone="warn"
        />
      </div>
      <details className="pf-fine">
        <summary>Why a minute candle leaves a gap, and what Proof does about it</summary>
        <p>
          The engine is exact; the data has a resolution. A minute candle cannot show where in the
          minute the price was, so any minute backtest carries a gap like the one above.
          {above !== null &&
            ` Proof buys at the candle's close or the next minute's open, whichever is higher: that price was at or above the real one on ${(above * 100).toFixed(0)}% of buys. Read results as an estimate with this margin, not a promise.`}
          {s.trades - s.mayhem > s.scored &&
            ` Trades under ${DUST_SOL} SOL are marked dust and scored in whole lamports and token units, because the program rounds to the lamport.`}
          {s.mayhem > 0 &&
            ` ${int(s.mayhem)} mayhem-mode trades are shown but not scored: their curve's reserves move between trades.`}
        </p>
      </details>

      <button type="button" className="pf-more" onClick={() => setOpen((v) => !v)}>
        {open ? "Hide the trades" : `Show the ${int(s.trades)} trades`}
      </button>
      {open && (
        <div className="pf-trades pf-check-trades">
          <table>
            <thead>
              <tr>
                <th>Time (UTC)</th>
                <th>Coin</th>
                <th>Side</th>
                <th>On chain</th>
                <th>Proof's engine</th>
                <th>Error</th>
                <th>Candle gap</th>
                <th>Transaction</th>
              </tr>
            </thead>
            <tbody>
              {report.trades.map((t) => (
                <tr key={`${t.signature}-${t.side}`}>
                  <td className="mono">{utc(t.at)}</td>
                  <td>
                    <a
                      href={`https://www.geckoterminal.com/solana/pools/${t.pool}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t.symbol ?? `${t.mint.slice(0, 4)}…`}
                    </a>
                    {t.mayhem ? <small className="faint"> mayhem</small> : null}
                  </td>
                  <td>
                    {t.side}
                    {t.sizeSol < DUST_SOL ? <small className="faint"> dust</small> : null}
                  </td>
                  <td className="mono">{amount(t, t.chain.output)}</td>
                  <td className="mono">{amount(t, t.engine.output)}</td>
                  <td className="mono">{errorPct(t.outputErrPct)}</td>
                  <td className="mono">
                    {t.candle ? plainPct(Math.abs(t.candle.closeVsChainPct)) : "–"}
                  </td>
                  <td>
                    <a
                      href={`https://solscan.io/tx/${t.signature}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mono"
                    >
                      {t.signature.slice(0, 8)}…
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="pf-dim pf-small">
        Checked {new Date(report.builtAt).toUTCString().replace(" GMT", " UTC")}: trades and minute
        candles from Coingecko ({report.plan} plan, {int(report.calls.coingecko)} calls),
        transactions from Solana ({report.rpcHost}, {int(report.calls.rpc)} calls).
        {report.skipped.length > 0 &&
          ` ${int(report.skipped.length)} picked trades could not be read and are left out.`}{" "}
        <a href={ATTRIBUTION.onchain.href} target="_blank" rel="noreferrer">
          {ATTRIBUTION.onchain.text}
        </a>
      </p>
    </section>
  );
}
