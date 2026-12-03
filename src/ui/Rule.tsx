import { useEffect, useId, useState } from "react";
import type { EntryRule, ExitRule, SizeRule, Strategy } from "../engine/strategy";
import {
  CONDITIONS,
  type ConditionKey,
  describeRule,
  EXITS,
  hasCondition,
  target,
  withCondition,
  withExit,
  withoutCondition,
} from "./plain";
import { PRESET_NOTES, PRESETS } from "./source";

/** A number box where empty means "any". Keeps the typed text so "0." or "1e" do not jump. */
function NumberField({
  value,
  onChange,
  label,
  unit,
  prefix,
  placeholder = "any",
  width = 64,
}: {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  label: string;
  unit?: string;
  prefix?: string;
  placeholder?: string;
  width?: number;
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
      <label htmlFor={id} className="pf-sr">
        {label}
      </label>
      {prefix && <em>{prefix}</em>}
      <input
        id={id}
        inputMode="decimal"
        value={text}
        placeholder={placeholder}
        style={{ width }}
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
  );
}

/** One-tap choices for an exit, its own value if it is not one of them, and "none". */
function Choices({
  label,
  value,
  options,
  show,
  onChange,
  unit,
}: {
  label: string;
  value: number | undefined;
  options: number[];
  show: (v: number) => string;
  onChange: (v: number | undefined) => void;
  unit: string;
}) {
  const own = value !== undefined && !options.includes(value);
  return (
    <div className="pf-choice">
      <span className="pf-choice-label">{label}</span>
      <div className="pf-chips">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            className="pf-chip"
            aria-pressed={value === o}
            onClick={() => onChange(o)}
          >
            {show(o)}
          </button>
        ))}
        <span className={`pf-chip pf-chip-own${own ? " on" : ""}`}>
          <NumberField
            value={own ? value : undefined}
            onChange={(v) => onChange(v ?? options[1])}
            label={`${label}, your own value`}
            unit={unit}
            placeholder="other"
            width={46}
          />
        </span>
        <button
          type="button"
          className="pf-chip pf-chip-none"
          aria-pressed={value === undefined}
          onClick={() => onChange(undefined)}
        >
          None
        </button>
      </div>
    </div>
  );
}

function Line({
  children,
  onRemove,
  what,
}: {
  children: React.ReactNode;
  onRemove?: () => void;
  what: string;
}) {
  return (
    <div className="pf-line">
      <div className="pf-line-body">{children}</div>
      {onRemove && (
        <button type="button" className="pf-x" onClick={onRemove} aria-label={`Remove ${what}`}>
          ×
        </button>
      )}
    </div>
  );
}

function ConditionLine({
  k,
  e,
  set,
  remove,
}: {
  k: ConditionKey;
  e: EntryRule;
  set: (patch: Partial<EntryRule>) => void;
  remove: () => void;
}) {
  const what = CONDITIONS.find((c) => c.key === k)?.label.toLowerCase() ?? k;
  const body = (() => {
    switch (k) {
      case "age":
        return (
          <>
            Between
            <NumberField
              label="Youngest age, minutes"
              value={e.minAgeMin}
              onChange={(v) => set({ minAgeMin: v })}
            />
            and
            <NumberField
              label="Oldest age, minutes"
              value={e.maxAgeMin}
              onChange={(v) => set({ maxAgeMin: v })}
              unit="min"
            />
            old
          </>
        );
      case "cap":
        return (
          <>
            Worth
            <NumberField
              label="Smallest market cap, dollars"
              value={e.minMarketCapUsd}
              onChange={(v) => set({ minMarketCapUsd: v })}
              prefix="$"
              width={76}
            />
            to
            <NumberField
              label="Largest market cap, dollars"
              value={e.maxMarketCapUsd}
              onChange={(v) => set({ maxMarketCapUsd: v })}
              prefix="$"
              width={76}
            />
          </>
        );
      case "curve":
        return (
          <>
            <NumberField
              label="Least curve progress, percent"
              value={e.minProgressPct}
              onChange={(v) => set({ minProgressPct: v })}
              unit="%"
              width={44}
            />
            to
            <NumberField
              label="Most curve progress, percent"
              value={e.maxProgressPct}
              onChange={(v) => set({ maxProgressPct: v })}
              unit="%"
              width={44}
            />
            along the Pump curve
          </>
        );
      case "move":
        return (
          <>
            Up at least
            <NumberField
              label="Price rise, percent"
              value={e.minChangePct}
              onChange={(v) => set({ minChangePct: v })}
              unit="%"
              width={44}
            />
            in
            <NumberField
              label="Price rise window, minutes"
              value={e.changeWindowMin}
              onChange={(v) => set({ changeWindowMin: v })}
              unit="min"
              placeholder="5"
              width={36}
            />
          </>
        );
      case "volume":
        return (
          <>
            At least
            <NumberField
              label="Volume, dollars"
              value={e.minVolumeUsd}
              onChange={(v) => set({ minVolumeUsd: v })}
              prefix="$"
              width={70}
            />
            traded in
            <NumberField
              label="Volume window, minutes"
              value={e.volumeWindowMin}
              onChange={(v) => set({ volumeWindowMin: v })}
              unit="min"
              placeholder="5"
              width={36}
            />
          </>
        );
      case "deployer":
        return (
          <>
            Its deployer made at most
            <NumberField
              label="Deployer's earlier coins, at most"
              value={e.maxDeployerPriorLaunches}
              onChange={(v) => set({ maxDeployerPriorLaunches: v })}
              width={40}
            />
            coins before
          </>
        );
      case "venue":
        return (
          <>
            Trading
            <span className="pf-seg">
              {(
                [
                  ["curve", "on the Pump curve"],
                  ["amm", "on PumpSwap"],
                ] as const
              ).map(([v, text]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={e.venue === v}
                  onClick={() => set({ venue: v })}
                >
                  {text}
                </button>
              ))}
            </span>
          </>
        );
    }
  })();
  return (
    <Line onRemove={remove} what={what}>
      {body}
    </Line>
  );
}

function SizeLine({ size, set }: { size: SizeRule; set: (s: SizeRule) => void }) {
  return (
    <div className="pf-size">
      <span className="pf-seg">
        <button
          type="button"
          aria-pressed={size.mode === "fixed"}
          onClick={() => size.mode !== "fixed" && set({ mode: "fixed", sol: 0.5 })}
        >
          Fixed amount
        </button>
        <button
          type="button"
          aria-pressed={size.mode === "maxImpact"}
          onClick={() =>
            size.mode !== "maxImpact" && set({ mode: "maxImpact", impactPct: 1, maxSol: 2 })
          }
        >
          Up to a price impact
        </button>
      </span>
      {size.mode === "fixed" ? (
        <Line what="buy size">
          Spend
          <NumberField
            label="SOL on each buy"
            value={size.sol}
            onChange={(v) => set({ mode: "fixed", sol: v ?? 0 })}
            unit="SOL"
            placeholder="0.5"
            width={52}
          />
          on each buy
        </Line>
      ) : (
        <Line what="buy size">
          Keep the impact under
          <NumberField
            label="Largest price impact, percent"
            value={size.impactPct}
            onChange={(v) => set({ ...size, impactPct: v ?? 0 })}
            unit="%"
            width={40}
          />
          , at most
          <NumberField
            label="Largest buy, SOL"
            value={size.maxSol}
            onChange={(v) => set({ ...size, maxSol: v ?? 0 })}
            unit="SOL"
            width={44}
          />
        </Line>
      )}
    </div>
  );
}

/**
 * Step 1 (ADR-0088): pick an example, read the rule as two sentences, change the stop and the
 * target with one tap, and open the rest only when you want it. Conditions not in use are not
 * shown as empty boxes; they wait behind "+ Add".
 */
export function RuleEditor({
  strategy,
  onChange,
  problems,
}: {
  strategy: Strategy;
  onChange: (s: Strategy) => void;
  problems: string[];
}) {
  const [open, setOpen] = useState(false);
  const e = strategy.entry;
  const x = strategy.exit;
  const setEntry = (entry: EntryRule) => onChange({ ...strategy, entry });
  const setExit = (exit: ExitRule) => onChange({ ...strategy, exit });
  const preset = PRESETS.find((p) => JSON.stringify(p) === JSON.stringify(strategy));
  const words = describeRule(strategy);
  const active = CONDITIONS.filter((c) => hasCondition(e, c.key));
  const idle = CONDITIONS.filter((c) => !hasCondition(e, c.key));
  const otherExits = EXITS.filter((v) => v.key === "trail" || v.key === "hold");

  return (
    <form className="pf-rule" onSubmit={(ev) => ev.preventDefault()}>
      <fieldset className="pf-presets" aria-label="Example rules">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            className="pf-preset"
            aria-pressed={preset === p}
            onClick={() => onChange(structuredClone(p))}
          >
            <b>{p.name.replace(/ \(baseline\)$/, "")}</b>
            <span>{PRESET_NOTES[p.name] ?? ""}</span>
          </button>
        ))}
      </fieldset>

      <div className="pf-card pf-rule-card">
        <div className="pf-words" aria-live="polite">
          <p>
            <span className="pf-tag">Buy</span>
            {words.buy.replace(/^Buy /, "")}
          </p>
          <p>
            <span className="pf-tag pf-tag-sell">Sell</span>
            {words.sell.replace(/^Sell /, "")}
          </p>
          <p className="pf-words-size">{words.size}</p>
        </div>

        <Choices
          label="Sell if it falls"
          value={x.stopLossPct}
          options={[20, 35, 50]}
          show={(v) => `−${v}%`}
          onChange={(v) => setExit(withExit(x, "stopLossPct", v))}
          unit="%"
        />
        <Choices
          label="Take the profit at"
          value={x.takeProfitPct}
          options={[50, 100, 300]}
          show={target}
          onChange={(v) => setExit(withExit(x, "takeProfitPct", v))}
          unit="%"
        />

        <button
          type="button"
          className="pf-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open
            ? "Hide the other settings"
            : `Change when it buys, ${active.length} ${active.length === 1 ? "condition" : "conditions"}`}
          <span aria-hidden>{open ? "−" : "+"}</span>
        </button>

        {open && (
          <div className="pf-more-settings">
            <fieldset>
              <legend>Buy a coin when it is</legend>
              {active.length === 0 && (
                <p className="pf-hint">Every coin, whatever it looks like.</p>
              )}
              {active.map((c) => (
                <ConditionLine
                  key={c.key}
                  k={c.key}
                  e={e}
                  set={(patch) => setEntry({ ...e, ...patch })}
                  remove={() => setEntry(withoutCondition(e, c.key))}
                />
              ))}
              {idle.length > 0 && (
                <div className="pf-add">
                  {idle.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => setEntry(withCondition(e, c.key))}
                    >
                      + {c.label}
                    </button>
                  ))}
                </div>
              )}
            </fieldset>

            <fieldset>
              <legend>Also sell</legend>
              {x.trailingStopPct !== undefined && (
                <Line
                  what="trailing stop"
                  onRemove={() => setExit(withExit(x, "trailingStopPct", undefined))}
                >
                  If it falls
                  <NumberField
                    label="Trailing stop, percent"
                    value={x.trailingStopPct}
                    onChange={(v) => setExit(withExit(x, "trailingStopPct", v))}
                    unit="%"
                    width={40}
                  />
                  from its high since the buy
                </Line>
              )}
              {x.maxHoldMin !== undefined && (
                <Line
                  what="time limit"
                  onRemove={() => setExit(withExit(x, "maxHoldMin", undefined))}
                >
                  Anyway after
                  <NumberField
                    label="Time limit, minutes"
                    value={x.maxHoldMin}
                    onChange={(v) => setExit(withExit(x, "maxHoldMin", v))}
                    unit="min"
                    width={48}
                  />
                </Line>
              )}
              <div className="pf-add">
                {otherExits
                  .filter((v) => x[v.field] === undefined)
                  .map((v) => (
                    <button
                      key={v.key}
                      type="button"
                      onClick={() => setExit(withExit(x, v.field, v.first))}
                    >
                      + {v.label}
                    </button>
                  ))}
              </div>
            </fieldset>

            <fieldset>
              <legend>Each buy</legend>
              <SizeLine size={strategy.size} set={(size) => onChange({ ...strategy, size })} />
            </fieldset>
          </div>
        )}
      </div>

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
