import type { DatasetBacktest } from "../dataset/dataset";
import type { CoinResult, ExitReason } from "../engine/simulate";
import {
  diffInterval,
  type Interval,
  MIN_TRADES_TO_COMPARE,
  sampleFromMoments,
  sampleOf,
} from "../engine/stats";
import type { EntryRule, ExitRule, SizeRule, Strategy } from "../engine/strategy";
import type { LiveSummary } from "../live/runner";
import { int, pct, shortMint, signed, usd } from "./format";

/**
 * The Proof page in plain words (ADR-0088): a rule as two sentences, each coin as one square,
 * and the few things worth saying about a result. Pure, so every sentence can be tested.
 */

/** 2.5, 30, 0.25: no trailing zeros. */
const num = (v: number) => String(Number(v.toFixed(2)));

/** Dollars in a sentence: "$6k", "$2.5k", "$1M", never "$6.0k". */
export const money = (v: number) => usd(v).replace(/\.0+(?=[kMB])/, "");

/** "5 minutes", "1 hour", "1.5 hours", "2 days" */
export function duration(min: number): string {
  if (min < 60) return `${num(min)} ${min === 1 ? "minute" : "minutes"}`;
  if (min < 2880) {
    const h = min / 60;
    return `${num(h)} ${h === 1 ? "hour" : "hours"}`;
  }
  return `${num(min / 1440)} days`;
}

/** A take-profit as people say it: 100 → "2x", 150 → "2.5x", 50 → "+50%". */
export function target(takePct: number): string {
  return takePct >= 100 && Number.isInteger(takePct / 50)
    ? `${num(takePct / 100 + 1)}x`
    : `+${num(takePct)}%`;
}

/** "a", "a or b", "a, b, or c" */
export function list(xs: string[], word: "and" | "or"): string {
  if (xs.length <= 1) return xs.join("");
  if (xs.length === 2) return `${xs[0]} ${word} ${xs[1]}`;
  return `${xs.slice(0, -1).join(", ")}, ${word} ${xs.at(-1)}`;
}

function ageClause(min: number | undefined, max: number | undefined): string | null {
  if (min !== undefined && max !== undefined)
    return min < 60 && max < 60
      ? `${num(min)} to ${num(max)} minutes old`
      : `${duration(min)} to ${duration(max)} old`;
  if (max !== undefined) return `in its first ${duration(max)}`;
  if (min !== undefined) return `at least ${duration(min)} old`;
  return null;
}

function rangeClause(
  min: number | undefined,
  max: number | undefined,
  f: (v: number) => string,
  words: { both: (a: string, b: string) => string; min: string; max: string; tail?: string },
): string | null {
  const tail = words.tail ? ` ${words.tail}` : "";
  if (min !== undefined && max !== undefined) return `${words.both(f(min), f(max))}${tail}`;
  if (min !== undefined) return `${words.min} ${f(min)}${tail}`;
  if (max !== undefined) return `${words.max} ${f(max)}${tail}`;
  return null;
}

/** The entry rule as clauses: "in its first 30 minutes", "worth $6.0k to $30.0k", … */
export function buyClauses(e: EntryRule): string[] {
  const out: string[] = [];
  const age = ageClause(e.minAgeMin, e.maxAgeMin);
  if (age) out.push(age);
  const cap = rangeClause(e.minMarketCapUsd, e.maxMarketCapUsd, money, {
    both: (a, b) => `worth ${a} to ${b}`,
    min: "worth at least",
    max: "worth under",
  });
  if (cap) out.push(cap);
  const curve = rangeClause(e.minProgressPct, e.maxProgressPct, (v) => `${num(v)}%`, {
    both: (a, b) => `${a} to ${b}`,
    min: "at least",
    max: "under",
    tail: "along the Pump curve",
  });
  if (curve) out.push(curve);
  if (e.minChangePct !== undefined)
    out.push(`up ${num(e.minChangePct)}% in ${duration(e.changeWindowMin ?? 5)}`);
  if (e.minVolumeUsd !== undefined)
    out.push(`with ${money(e.minVolumeUsd)} traded in ${duration(e.volumeWindowMin ?? 5)}`);
  if (e.maxDeployerPriorLaunches !== undefined)
    out.push(
      e.maxDeployerPriorLaunches === 0
        ? "from a first-time deployer"
        : `from a deployer with ${num(e.maxDeployerPriorLaunches)} or fewer earlier coins`,
    );
  // A curve-progress bound already keeps the buy on the curve.
  if (e.venue === "curve" && !curve) out.push("still on the Pump curve");
  if (e.venue === "amm") out.push("after it graduated to PumpSwap");
  return out;
}

export function sellClauses(x: ExitRule): string[] {
  const out: string[] = [];
  if (x.stopLossPct !== undefined) out.push(`if it falls ${num(x.stopLossPct)}%`);
  if (x.trailingStopPct !== undefined)
    out.push(`if it falls ${num(x.trailingStopPct)}% from its high`);
  if (x.takeProfitPct !== undefined) out.push(`at ${target(x.takeProfitPct)}`);
  if (x.maxHoldMin !== undefined) out.push(`after ${duration(x.maxHoldMin)}`);
  return out;
}

export function sizeText(s: SizeRule): string {
  return s.mode === "fixed"
    ? `${num(s.sol)} SOL on each buy`
    : `as much as keeps the price impact under ${num(s.impactPct)}%, up to ${num(s.maxSol)} SOL`;
}

/** The whole rule in two sentences, as the page, the board and a shared link show it. */
export function describeRule(s: Strategy): { buy: string; sell: string; size: string } {
  const b = buyClauses(s.entry);
  const onlyAge =
    b.length === 1 && s.entry.maxAgeMin !== undefined && s.entry.minAgeMin === undefined;
  const buy =
    b.length === 0
      ? "Buy every coin."
      : onlyAge
        ? `Buy every coin ${b[0]}.`
        : `Buy a coin ${list(b, "and")}.`;
  const x = sellClauses(s.exit);
  const sell = x.length ? `Sell ${list(x, "or")}.` : "Never sell.";
  const size = sizeText(s.size);
  return { buy, sell, size: `${size.charAt(0).toUpperCase()}${size.slice(1)}.` };
}

const DAY_MS = 86_400_000;
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** A UTC window of whole days, `to` exclusive: "29 Nov", "28–29 Nov", "30 Nov – 2 Dec". */
export function daysText(from: string, to: string): string {
  const a = Date.parse(from);
  const b = Date.parse(to) - DAY_MS;
  if (!(b > a)) return DAY.format(new Date(a));
  const [da, ma] = DAY.format(new Date(a)).split(" ");
  const db = DAY.format(new Date(b));
  return db.endsWith(` ${ma}`) ? `${da}–${db}` : `${da} ${ma} – ${db}`;
}

// Conditions the rule editor adds and removes, each with a sensible first value.

export type ConditionKey = "age" | "cap" | "curve" | "move" | "volume" | "deployer" | "venue";

export const CONDITIONS: { key: ConditionKey; label: string }[] = [
  { key: "age", label: "Coin age" },
  { key: "cap", label: "Market cap" },
  { key: "curve", label: "Curve progress" },
  { key: "move", label: "Price move" },
  { key: "volume", label: "Volume" },
  { key: "deployer", label: "Deployer history" },
  { key: "venue", label: "Where it trades" },
];

const FIELDS: Record<ConditionKey, (keyof EntryRule)[]> = {
  age: ["minAgeMin", "maxAgeMin"],
  cap: ["minMarketCapUsd", "maxMarketCapUsd"],
  curve: ["minProgressPct", "maxProgressPct"],
  move: ["minChangePct", "changeWindowMin"],
  volume: ["minVolumeUsd", "volumeWindowMin"],
  deployer: ["maxDeployerPriorLaunches"],
  venue: ["venue"],
};

const FIRST: Record<ConditionKey, EntryRule> = {
  age: { maxAgeMin: 30 },
  cap: { minMarketCapUsd: 5000, maxMarketCapUsd: 50000 },
  curve: { minProgressPct: 20, maxProgressPct: 80 },
  move: { minChangePct: 10, changeWindowMin: 5 },
  volume: { minVolumeUsd: 2000, volumeWindowMin: 5 },
  deployer: { maxDeployerPriorLaunches: 3 },
  venue: { venue: "curve" },
};

/** The fields that make the condition: a window alone is not one. */
export function hasCondition(e: EntryRule, key: ConditionKey): boolean {
  if (key === "move") return e.minChangePct !== undefined;
  if (key === "volume") return e.minVolumeUsd !== undefined;
  if (key === "venue") return e.venue !== undefined && e.venue !== "any";
  return FIELDS[key].some((f) => e[f] !== undefined);
}

export const withCondition = (e: EntryRule, key: ConditionKey): EntryRule => ({
  ...e,
  ...FIRST[key],
});

export function withoutCondition(e: EntryRule, key: ConditionKey): EntryRule {
  const out: EntryRule = { ...e };
  for (const f of FIELDS[key]) delete out[f];
  return out;
}

export type ExitKey = "stop" | "take" | "trail" | "hold";

export const EXITS: { key: ExitKey; field: keyof ExitRule; label: string; first: number }[] = [
  { key: "stop", field: "stopLossPct", label: "Stop-loss", first: 35 },
  { key: "take", field: "takeProfitPct", label: "Profit target", first: 100 },
  { key: "trail", field: "trailingStopPct", label: "Trailing stop", first: 25 },
  { key: "hold", field: "maxHoldMin", label: "Time limit", first: 60 },
];

/** An exit rule with one field set, or removed when `v` is undefined. */
export function withExit(x: ExitRule, field: keyof ExitRule, v: number | undefined): ExitRule {
  const out: ExitRule = { ...x };
  if (v === undefined) delete out[field];
  else out[field] = v;
  return out;
}

// One square per coin.

export type TileKind = "win" | "loss" | "skip" | "nodata";

export interface Tile {
  mint: string;
  kind: TileKind;
  /** 1 to 3: how big the win or loss was. */
  level: 1 | 2 | 3;
  fate: "alive" | "dead" | "unknown";
  /** What happened, in one line: the square's label. */
  text: string;
}

export const EXIT_WORDS: Record<ExitReason, string> = {
  stop_loss: "hit the stop",
  trailing_stop: "hit the trailing stop",
  take_profit: "hit the profit target",
  max_hold: "sold at the time limit",
  horizon: "sold after 24 hours",
  data_end: "sold when the data ended",
};

export function coinTile(c: CoinResult): Tile {
  const name = c.symbol?.trim() || shortMint(c.mint);
  const fate = c.status === "alive" ? "alive" : c.status === "dead" ? "dead" : "unknown";
  const after = fate === "alive" ? "alive a day later" : fate === "dead" ? "dead a day later" : "";
  if (c.status === "no_data")
    return {
      mint: c.mint,
      kind: "nodata",
      level: 1,
      fate,
      text: `${name}: never traded enough for a price`,
    };
  const t = c.trade;
  if (!t)
    return { mint: c.mint, kind: "skip", level: 1, fate, text: `${name}: not bought, ${after}` };
  const r = t.returnPct;
  const a = Math.abs(r);
  return {
    mint: c.mint,
    kind: r > 0 ? "win" : "loss",
    level: a >= 50 ? 3 : a >= 15 ? 2 : 1,
    fate,
    text: `${name}: ${pct(r, a < 10 ? 1 : 0)}, ${EXIT_WORDS[t.exitReason]}, ${after}`,
  };
}

/** How many of the coins had a price, and how many of those were dead or alive a day later. */
export function fates(coins: CoinResult[]): { priced: number; dead: number; alive: number } {
  let dead = 0;
  let alive = 0;
  for (const c of coins) {
    if (c.status === "dead") dead++;
    else if (c.status === "alive") alive++;
  }
  return { priced: dead + alive, dead, alive };
}

/** The exits in the order a bar shows them: good endings first, the stop last. */
export const EXIT_ORDER: ExitReason[] = [
  "take_profit",
  "trailing_stop",
  "max_hold",
  "horizon",
  "data_end",
  "stop_loss",
];

/**
 * Is the average trade more than luck? `range` is meanInterval of the trades' returns: null when
 * there are too few trades for one.
 */
export function luck(trades: number, range: Interval | null): string {
  if (!range)
    return `${trades === 1 ? "One trade is" : `${int(trades)} trades are`} too few to tell a rule from luck. Pick more days, or loosen the rule.`;
  const span = `redraw these ${int(trades)} trades a thousand times and 95% of the averages land between ${pct(range.lo)} and ${pct(range.hi)}`;
  if (range.hi < 0) return `Not bad luck: ${span}, below zero.`;
  if (range.lo > 0)
    return `Not just a few lucky coins: ${span}, above zero. These are past days, so seal it to see new ones.`;
  return `This could be luck either way: ${span}, a range that takes in zero.`;
}

/**
 * The two or three things worth saying about a result, most important first. With `range`
 * (meanInterval of the returns, or null for too few trades) it also says whether the average is
 * more than luck.
 */
export function insights(r: DatasetBacktest, range?: Interval | null): string[] {
  const all = r.all;
  const surv = r.survivorsOnly;
  const x = r.strategy.exit;
  const out: string[] = [];
  if (all.trades === 0) return out;
  if (surv.trades === 0)
    out.push(
      all.trades === 1
        ? "The one coin this rule bought was dead a day later. A test on surviving coins would never have seen this trade."
        : `All ${all.trades} coins this rule bought were dead a day later. A test on surviving coins would not have seen a single one of these trades.`,
    );
  else if (r.survivorshipGapPct >= 0.5)
    out.push(
      `Leave the dead coins out and this rule looks ${r.survivorshipGapPct.toFixed(1)} points better a trade than it really was.`,
    );
  else
    out.push(
      "Dead coins don't flatter this rule: it does as well on every coin as on the survivors.",
    );
  if (range !== undefined) out.push(luck(all.trades, range));

  const stops = r.trades.filter((t) => t.exitReason === "stop_loss");
  const worstStop = stops.reduce((w, t) => Math.min(w, t.returnPct), 0);
  if (x.stopLossPct !== undefined && worstStop < -(x.stopLossPct + 10))
    out.push(
      `A stop is not a floor. In a fast fall the worst stop sold at ${pct(worstStop, 0)}, not −${num(x.stopLossPct)}%: Proof sells at the next real price, as your wallet would.`,
    );

  if (x.takeProfitPct !== undefined && all.trades >= 5 && (all.exits.take_profit ?? 0) === 0)
    out.push(`Not one of the ${all.trades} trades reached your ${target(x.takeProfitPct)} target.`);
  return out;
}

// Exits next to the rule's own: is its result a lucky setting?

export type GridField = "stopLossPct" | "trailingStopPct" | "takeProfitPct";

export interface GridAxis {
  field: GridField;
  values: (number | undefined)[];
}

const around = (v: number | undefined, none: number[], cap: number) => {
  if (v === undefined) return [undefined, ...none];
  const r = (n: number) => Math.max(1, Math.min(cap, Math.round(n)));
  return [...new Set([r(v * 0.5), v, r(v * 1.5)])].sort((a, b) => a - b);
};

/** Rows vary the rule's stop (or trailing stop), columns its profit target. */
export function exitAxes(x: ExitRule): { rows: GridAxis; cols: GridAxis } {
  const rowField: GridField =
    x.stopLossPct === undefined && x.trailingStopPct !== undefined
      ? "trailingStopPct"
      : "stopLossPct";
  const take = x.takeProfitPct;
  return {
    rows: { field: rowField, values: around(x[rowField], [25, 50], 95) },
    cols: {
      field: "takeProfitPct",
      values:
        take === undefined
          ? [undefined, 100, 300]
          : [...new Set([Math.max(1, Math.round(take * 0.5)), take, Math.round(take * 2)])].sort(
              (a, b) => a - b,
            ),
    },
  };
}

export function axisLabel(field: GridField, v: number | undefined): string {
  if (field === "takeProfitPct") return v === undefined ? "No target" : target(v);
  if (v === undefined) return field === "stopLossPct" ? "No stop" : "No trail";
  return field === "stopLossPct" ? `Stop −${num(v)}%` : `Trail ${num(v)}%`;
}

export interface GridCell {
  row: number | undefined;
  col: number | undefined;
  strategy: Strategy;
  current: boolean;
  label: string;
}

/** The rule with each pair of neighbouring exits: rows × columns, the rule's own among them. */
export function exitGrid(s: Strategy): { axes: ReturnType<typeof exitAxes>; cells: GridCell[][] } {
  const axes = exitAxes(s.exit);
  const cells = axes.rows.values.map((row) =>
    axes.cols.values.map((col) => {
      const exit = withExit(withExit(s.exit, axes.rows.field, row), "takeProfitPct", col);
      return {
        row,
        col,
        strategy: { ...s, exit },
        current: row === s.exit[axes.rows.field] && col === s.exit.takeProfitPct,
        label: `${axisLabel(axes.rows.field, row)}, ${col === undefined ? "no target" : `target ${target(col)}`}`,
      };
    }),
  );
  return { axes, cells };
}

/** One line on what the neighbours say, given each cell's average trade (null: no trades). */
export function gridVerdict(cells: { label: string; avg: number | null; current: boolean }[]) {
  const tested = cells.filter((c): c is typeof c & { avg: number } => c.avg !== null);
  if (tested.length === 0) return "No setting here made a trade.";
  const best = tested.reduce((b, c) => (c.avg > b.avg ? c : b));
  const mine = tested.find((c) => c.current);
  if (tested.every((c) => c.avg < 0))
    return mine && best === mine
      ? `None of these ${tested.length} settings made money; yours lost the least.`
      : `None of these ${tested.length} settings made money. The least bad, ${best.label}, made ${pct(best.avg)} a trade.`;
  if (mine && best === mine) return "Your exits did best of all their neighbours here.";
  return `${best.label.charAt(0).toUpperCase()}${best.label.slice(1)} did best: ${pct(best.avg)} a trade${mine ? `, against your ${pct(mine.avg)}` : ""}.`;
}

const points = (v: number) => signed(Math.abs(v).toFixed(1), v);

/**
 * A sealed rule's live run next to its backtest before the seal: is the gap more than luck?
 * Null until there is a live trade to talk about, or when the hub does not report the spread.
 */
export function liveVerdict(before: number[] | null, live: LiveSummary | undefined): string | null {
  if (!before || !live || live.trades === 0 || typeof live.meanSqReturnPct !== "number")
    return null;
  if (before.length < MIN_TRADES_TO_COMPARE)
    return `Its backtest before the seal has ${int(before.length)} ${before.length === 1 ? "trade" : "trades"}, too few to compare with live.`;
  if (live.trades < MIN_TRADES_TO_COMPARE)
    return `Too early to compare live with the backtest: ${live.trades} of the ${MIN_TRADES_TO_COMPARE} closed trades needed.`;
  const a = sampleOf(before);
  const b = sampleFromMoments(live.trades, live.avgReturnPct, live.meanSqReturnPct);
  const d = diffInterval(a, b);
  if (!d) return null;
  const gap = Math.abs(b.mean - a.mean).toFixed(1);
  const range = `95% range of the gap: ${points(d.lo)} to ${points(d.hi)} points`;
  if (d.hi < 0)
    return `Live trails its backtest by ${gap} points a trade, more than luck explains (${range}).`;
  if (d.lo > 0)
    return `Live beats its backtest by ${gap} points a trade, more than luck explains (${range}).`;
  return `Live and its backtest are within luck of each other so far (${range}).`;
}
