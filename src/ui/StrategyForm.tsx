import { useEffect, useId, useState } from "react";
import type { EntryRule, ExitRule, SizeRule, Strategy } from "../engine/strategy";
import { PRESETS } from "./source";

/** A number box where empty means "off". Keeps the typed text so "0." or "1e" do not jump. */
function NumberField({
  label,
  value,
  onChange,
  unit,
  prefix,
  placeholder = "off",
}: {
  label?: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  unit?: string;
  prefix?: string;
  placeholder?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value === undefined ? "" : String(value));
  useEffect(() => {
    setText((t) => {
      const shown = t.trim() === "" ? undefined : Number(t);
      return shown === value ? t : value === undefined ? "" : String(value);
    });
  }, [value]);
  return (
    <span className="pf-num">
      {label && (
        <label htmlFor={id} className="pf-num-label">
          {label}
        </label>
      )}
      <span className="pf-num-box">
        {prefix && <em>{prefix}</em>}
        <input
          id={id}
          inputMode="decimal"
          value={text}
          placeholder={placeholder}
          aria-label={label}
          onChange={(e) => {
            const t = e.target.value;
            setText(t);
            if (t.trim() === "") onChange(undefined);
            else {
              const n = Number(t);
              if (Number.isFinite(n) && n >= 0) onChange(n);
            }
          }}
        />
        {unit && <em>{unit}</em>}
      </span>
    </span>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="pf-seg" title={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          className={value === v ? "on" : ""}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="pf-row">
      <div className="pf-row-title">
        {title}
        {hint && <small>{hint}</small>}
      </div>
      <div className="pf-row-body">{children}</div>
    </div>
  );
}

export function StrategyForm({
  strategy,
  onChange,
  problems,
}: {
  strategy: Strategy;
  onChange: (s: Strategy) => void;
  problems: string[];
}) {
  const e = strategy.entry;
  const x = strategy.exit;
  const setEntry = (patch: Partial<EntryRule>) =>
    onChange({ ...strategy, entry: { ...e, ...patch } });
  const setExit = (patch: Partial<ExitRule>) => onChange({ ...strategy, exit: { ...x, ...patch } });
  const setSize = (size: SizeRule) => onChange({ ...strategy, size });
  const preset = PRESETS.find((p) => JSON.stringify(p) === JSON.stringify(strategy));

  return (
    <form className="pf-form" onSubmit={(ev) => ev.preventDefault()}>
      <div className="pf-presets" title="Example rules">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            className={preset === p ? "on" : ""}
            onClick={() => onChange(structuredClone(p))}
          >
            {p.name}
          </button>
        ))}
      </div>

      <fieldset>
        <legend>Buy when</legend>
        <Row title="Coin age" hint="minutes since launch">
          <NumberField value={e.minAgeMin} onChange={(v) => setEntry({ minAgeMin: v })} />
          <span className="pf-dash">to</span>
          <NumberField
            value={e.maxAgeMin}
            onChange={(v) => setEntry({ maxAgeMin: v })}
            unit="min"
          />
        </Row>
        <Row title="Market cap">
          <NumberField
            value={e.minMarketCapUsd}
            onChange={(v) => setEntry({ minMarketCapUsd: v })}
            prefix="$"
          />
          <span className="pf-dash">to</span>
          <NumberField
            value={e.maxMarketCapUsd}
            onChange={(v) => setEntry({ maxMarketCapUsd: v })}
            prefix="$"
          />
        </Row>
        <Row title="Curve progress" hint="on the Pump curve only">
          <NumberField value={e.minProgressPct} onChange={(v) => setEntry({ minProgressPct: v })} />
          <span className="pf-dash">to</span>
          <NumberField
            value={e.maxProgressPct}
            onChange={(v) => setEntry({ maxProgressPct: v })}
            unit="%"
          />
        </Row>
        <Row title="Volume at least">
          <NumberField
            value={e.minVolumeUsd}
            onChange={(v) => setEntry({ minVolumeUsd: v })}
            prefix="$"
          />
          <span className="pf-dash">in</span>
          <NumberField
            value={e.volumeWindowMin}
            onChange={(v) => setEntry({ volumeWindowMin: v })}
            unit="min"
            placeholder="5"
          />
        </Row>
        <Row title="Price up at least">
          <NumberField
            value={e.minChangePct}
            onChange={(v) => setEntry({ minChangePct: v })}
            unit="%"
          />
          <span className="pf-dash">in</span>
          <NumberField
            value={e.changeWindowMin}
            onChange={(v) => setEntry({ changeWindowMin: v })}
            unit="min"
            placeholder="5"
          />
        </Row>
        <Row title="Deployer's earlier launches" hint="skip serial launchers">
          <NumberField
            value={e.maxDeployerPriorLaunches}
            onChange={(v) => setEntry({ maxDeployerPriorLaunches: v })}
            prefix="≤"
          />
        </Row>
        <Row title="Where">
          <Segmented
            label="Where the buy may happen"
            value={e.venue ?? "any"}
            options={[
              ["any", "Anywhere"],
              ["curve", "Pump curve"],
              ["amm", "PumpSwap"],
            ]}
            onChange={(v) => setEntry({ venue: v === "any" ? undefined : v })}
          />
        </Row>
      </fieldset>

      <fieldset>
        <legend>Sell when</legend>
        <Row title="Stop-loss" hint="below the buy price">
          <NumberField
            value={x.stopLossPct}
            onChange={(v) => setExit({ stopLossPct: v })}
            unit="%"
          />
        </Row>
        <Row title="Take-profit" hint="100% = 2x">
          <NumberField
            value={x.takeProfitPct}
            onChange={(v) => setExit({ takeProfitPct: v })}
            unit="%"
          />
        </Row>
        <Row title="Trailing stop" hint="below the high since the buy">
          <NumberField
            value={x.trailingStopPct}
            onChange={(v) => setExit({ trailingStopPct: v })}
            unit="%"
          />
        </Row>
        <Row title="Hold at most">
          <NumberField
            value={x.maxHoldMin}
            onChange={(v) => setExit({ maxHoldMin: v })}
            unit="min"
          />
        </Row>
      </fieldset>

      <fieldset>
        <legend>Buy size</legend>
        <Segmented
          label="How much to buy"
          value={strategy.size.mode}
          options={[
            ["fixed", "Fixed amount"],
            ["maxImpact", "Up to a price impact"],
          ]}
          onChange={(mode) =>
            setSize(mode === "fixed" ? { mode, sol: 0.5 } : { mode, impactPct: 1, maxSol: 2 })
          }
        />
        {strategy.size.mode === "fixed" ? (
          <Row title="Each buy">
            <NumberField
              value={strategy.size.sol}
              onChange={(v) => setSize({ mode: "fixed", sol: v ?? 0 })}
              unit="SOL"
              placeholder="0.5"
            />
          </Row>
        ) : (
          <Row title="Impact at most" hint="as much as stays under it">
            <NumberField
              value={strategy.size.impactPct}
              onChange={(v) =>
                strategy.size.mode === "maxImpact" &&
                setSize({ ...strategy.size, impactPct: v ?? 0 })
              }
              unit="%"
            />
            <span className="pf-dash">max</span>
            <NumberField
              value={strategy.size.maxSol}
              onChange={(v) =>
                strategy.size.mode === "maxImpact" && setSize({ ...strategy.size, maxSol: v ?? 0 })
              }
              unit="SOL"
            />
          </Row>
        )}
      </fieldset>

      {problems.length > 0 && (
        <ul className="pf-problems" role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </form>
  );
}
