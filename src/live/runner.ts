import { curveProgress, curveStartPrice, marketCapSol } from "../engine/curve";
import {
  buyAt,
  DEFAULT_MARKET,
  type Fill,
  type Market,
  maxBuyForImpact,
  sellAt,
} from "../engine/fills";
import type { ExitReason } from "../engine/simulate";
import type { Strategy } from "../engine/strategy";
import type { Venue } from "../engine/types";

/**
 * Arm it (ADR-0084): a rule run live, on paper, against Solana's trade stream.
 *
 * The same rule checks, curve math and fills as the backtest, fed one trade at a time instead of
 * one candle at a time. Fills stay pessimistic: an order fills at the first trade at least a
 * second after its trigger, at the worse of the two prices (the trigger price if no trade comes
 * within five seconds, because then the price stood still), and a take-profit sells at its target
 * at most. Every fill names the Solana trade whose price it used (for a capped take-profit, the
 * trade that crossed the target), so each one can be checked on an explorer.
 */

/** A rule running live. Only coins picked from `since` on count for it. */
export interface ArmedRule {
  /** The rule's fingerprint (ADR-0083). */
  hash: string;
  rule: Strategy;
  /** Unix ms. */
  since: number;
}

/** One trade on the stream, as the runner needs it. */
export interface LivePrint {
  /** When CrowLab received it, unix ms. */
  at: number;
  /** The Solana transaction. */
  sig: string;
  /** SOL per token after the trade (the pool's reserves). */
  price: number;
  venue: Venue;
  /** Trade value, USD. */
  usd: number;
  /** USD per SOL at the time. */
  solUsd: number;
}

export type LiveExitReason = ExitReason | "feed_lost";

export interface LiveFill extends Fill {
  /** Unix ms. */
  at: number;
  /** The price this fill used, SOL per token. */
  price: number;
  /** The Solana trade that price came from. */
  sig: string;
}

interface Trigger {
  at: number;
  price: number;
  sig: string;
  venue: Venue;
}

export interface LivePosition {
  /** `${hash}:${mint}`: one trade per rule and coin, as in the backtest. */
  id: string;
  hash: string;
  mint: string;
  /** The trade that met the rule's entry. */
  signal: Trigger;
  entry: LiveFill;
  /** Highest price since entry, SOL per token. */
  high: number;
  /** The latest trade seen since entry: the price a time exit sells at. */
  last?: Trigger;
  /** Unix ms: the maximum hold or the horizon. */
  deadline: number;
  deadlineReason: "max_hold" | "horizon";
  /** An exit waiting for its fill. */
  exiting?: Trigger & { reason: LiveExitReason };
  exit?: LiveFill;
  exitReason?: LiveExitReason;
  /** SOL back minus SOL in, every fee included. */
  pnlSol?: number;
  returnPct?: number;
  status: "open" | "closed";
}

export interface LiveOptions {
  market: Market;
  /** A fill waits at least this long after its trigger for the next trade, ms. */
  settleMs: number;
  /** With no trade by then, it fills at the trigger price, ms. */
  waitMs: number;
  /** A coin is watched for entries this long after launch at most, minutes. */
  watchMin: number;
  /** A position without a maximum hold is closed after this, minutes. */
  horizonMin: number;
}

export const LIVE_DEFAULTS: LiveOptions = {
  market: DEFAULT_MARKET,
  settleMs: 1_000,
  waitMs: 5_000,
  watchMin: 60,
  horizonMin: 360,
};

interface Coin {
  mint: string;
  /** Unix ms, when CrowLab saw the launch. */
  born: number;
  deployerPriorLaunches?: number;
  /** Recent trades, oldest first: one at or before the longest window, then all after it. */
  prints: LivePrint[];
  /** Rules that traded this coin or can no longer enter it. */
  done: Set<string>;
  /** Entries waiting for their fill, by rule. */
  entering: Map<string, Trigger>;
}

const MIN = 60_000;

export class LiveRunner {
  private rules = new Map<string, ArmedRule>();
  private coins = new Map<string, Coin>();
  private open = new Map<string, LivePosition>();
  private o: LiveOptions;

  constructor(rules: ArmedRule[] = [], options: Partial<LiveOptions> = {}) {
    this.o = { ...LIVE_DEFAULTS, ...options };
    this.setRules(rules);
  }

  setRules(rules: ArmedRule[]) {
    this.rules = new Map(rules.map((r) => [r.hash, r]));
  }

  armed(): ArmedRule[] {
    return [...this.rules.values()];
  }

  /** Starts watching a coin from its launch. */
  born(mint: string, at: number, deployerPriorLaunches?: number) {
    if (this.coins.has(mint)) return;
    this.coins.set(mint, {
      mint,
      born: at,
      deployerPriorLaunches,
      prints: [],
      done: new Set(),
      entering: new Map(),
    });
  }

  /** The deployer's earlier launches, once the index answers (about a second after launch). */
  setDeployer(mint: string, priorLaunches: number) {
    const c = this.coins.get(mint);
    if (c) c.deployerPriorLaunches = priorLaunches;
  }

  /** Puts back positions saved before a restart. */
  restore(positions: LivePosition[]) {
    for (const p of positions) if (p.status === "open") this.open.set(p.id, p);
  }

  positions(): LivePosition[] {
    return [...this.open.values()];
  }

  /** Whether a trade on this coin matters: it is watched, or a position is open on it. */
  has(mint: string): boolean {
    if (this.coins.has(mint)) return true;
    for (const p of this.open.values()) if (p.mint === mint) return true;
    return false;
  }

  /** Coins worth following: still inside some rule's entry window, or holding a position. */
  wanted(now: number): string[] {
    const out = new Set<string>();
    const window = this.entryWindowMin();
    for (const c of this.coins.values())
      if (now - c.born <= window * MIN || c.entering.size) out.add(c.mint);
    for (const p of this.open.values()) out.add(p.mint);
    return [...out];
  }

  /** One trade on a watched coin. Returns the positions it opened or closed. */
  print(mint: string, p: LivePrint): LivePosition[] {
    const changed: LivePosition[] = [];
    const c = this.coins.get(mint);
    // Positions first: a fill waiting for this trade, then the exit checks.
    for (const pos of this.open.values()) {
      if (pos.mint !== mint) continue;
      if (pos.exiting) {
        if (p.at - pos.exiting.at >= this.o.settleMs) changed.push(this.close(pos, p));
        continue;
      }
      if (p.at <= pos.entry.at) continue;
      const trigger = this.exitTrigger(pos, p);
      if (trigger) {
        pos.exiting = { at: p.at, price: p.price, sig: p.sig, venue: p.venue, reason: trigger };
        changed.push(pos);
      }
      pos.high = Math.max(pos.high, p.price);
      pos.last = { at: p.at, price: p.price, sig: p.sig, venue: p.venue };
    }
    if (!c) return changed;
    for (const [hash, t] of c.entering) {
      if (p.at - t.at < this.o.settleMs) continue;
      c.entering.delete(hash);
      const opened = this.fillEntry(c, hash, t, {
        at: p.at,
        price: Math.max(t.price, p.price),
        sig: p.price > t.price ? p.sig : t.sig,
        venue: p.price > t.price ? p.venue : t.venue,
      });
      if (opened) changed.push(opened);
    }
    c.prints.push(p);
    this.trim(c, p.at);
    for (const r of this.rules.values()) {
      if (c.born < r.since || c.done.has(r.hash) || c.entering.has(r.hash)) continue;
      const verdict = this.entryVerdict(c, r.rule, p);
      if (verdict === "never") c.done.add(r.hash);
      else if (verdict === "now") {
        c.done.add(r.hash);
        c.entering.set(r.hash, { at: p.at, price: p.price, sig: p.sig, venue: p.venue });
      }
    }
    return changed;
  }

  /**
   * The clock: fills that waited long enough without a trade, maximum holds, and coins no longer
   * worth keeping. Returns the positions it opened or closed.
   */
  tick(now: number): LivePosition[] {
    const changed: LivePosition[] = [];
    for (const c of this.coins.values())
      for (const [hash, t] of c.entering) {
        if (now - t.at < this.o.waitMs) continue;
        c.entering.delete(hash);
        const opened = this.fillEntry(c, hash, t, { ...t, at: now });
        if (opened) changed.push(opened);
      }
    for (const pos of this.open.values()) {
      if (pos.exiting) {
        if (now - pos.exiting.at >= this.o.waitMs)
          changed.push(this.close(pos, { ...pos.exiting, at: now, usd: 0, solUsd: 0 }));
        continue;
      }
      if (now >= pos.deadline) {
        const from = pos.last ?? pos.entry;
        pos.exiting = {
          at: pos.deadline,
          price: from.price,
          sig: from.sig,
          venue: from.venue,
          reason: pos.deadlineReason,
        };
        changed.push(pos);
      }
    }
    const window = this.entryWindowMin();
    for (const c of this.coins.values()) {
      if (now - c.born <= window * MIN || c.entering.size) continue;
      if ([...this.open.values()].some((p) => p.mint === c.mint)) continue;
      this.coins.delete(c.mint);
    }
    return changed;
  }

  /**
   * The stream stopped for a coin (dropped to keep within budget). Its open positions close at
   * the last price seen, marked so, rather than staying open on a price nobody can see.
   */
  lost(mint: string, now: number): LivePosition[] {
    const changed: LivePosition[] = [];
    for (const pos of this.open.values()) {
      if (pos.mint !== mint) continue;
      const from = pos.exiting ?? pos.last ?? pos.entry;
      pos.exiting = {
        at: now,
        price: from.price,
        sig: from.sig,
        venue: from.venue,
        reason: pos.exiting?.reason ?? "feed_lost",
      };
      changed.push(this.close(pos, { ...pos.exiting, usd: 0, solUsd: 0 }));
    }
    this.coins.delete(mint);
    return changed;
  }

  private entryWindowMin() {
    let w = 0;
    for (const r of this.rules.values())
      w = Math.max(w, Math.min(r.rule.entry.maxAgeMin ?? this.o.watchMin, this.o.watchMin));
    return w;
  }

  /** Keeps one trade at or before the longest window, and every trade after it. */
  private trim(c: Coin, now: number) {
    let longest = 0;
    for (const r of this.rules.values())
      longest = Math.max(
        longest,
        r.rule.entry.volumeWindowMin ?? 5,
        r.rule.entry.changeWindowMin ?? 5,
      );
    const cutoff = now - longest * MIN;
    while (c.prints.length > 1 && (c.prints[1] as LivePrint).at <= cutoff) c.prints.shift();
  }

  /** The backtest's entry checks (`findTrade`), on the trade that just came in. */
  private entryVerdict(c: Coin, s: Strategy, p: LivePrint): "now" | "not_yet" | "never" {
    const e = s.entry;
    const m = this.o.market;
    const ageMin = (p.at - c.born) / MIN;
    if (ageMin > Math.min(e.maxAgeMin ?? this.o.watchMin, this.o.watchMin)) return "never";
    if (e.maxDeployerPriorLaunches !== undefined) {
      if (c.deployerPriorLaunches === undefined) return "not_yet";
      if (c.deployerPriorLaunches > e.maxDeployerPriorLaunches) return "never";
    }
    if (e.minAgeMin !== undefined && ageMin < e.minAgeMin) return "not_yet";
    const curveOnly = e.minProgressPct !== undefined || e.maxProgressPct !== undefined;
    const venue = curveOnly ? "curve" : (e.venue ?? "any");
    if (venue !== "any" && p.venue !== venue) return "not_yet";
    const mcUsd = marketCapSol(p.price, m.curve) * p.solUsd;
    if (e.minMarketCapUsd !== undefined && mcUsd < e.minMarketCapUsd) return "not_yet";
    if (e.maxMarketCapUsd !== undefined && mcUsd > e.maxMarketCapUsd) return "not_yet";
    if (curveOnly) {
      const pct = curveProgress(p.price, m.curve) * 100;
      if (e.minProgressPct !== undefined && pct < e.minProgressPct) return "not_yet";
      if (e.maxProgressPct !== undefined && pct > e.maxProgressPct) return "not_yet";
    }
    if (e.minVolumeUsd !== undefined) {
      const from = p.at - (e.volumeWindowMin ?? 5) * MIN;
      let usd = 0;
      for (const x of c.prints) if (x.at > from) usd += x.usd;
      if (usd < e.minVolumeUsd) return "not_yet";
    }
    if (e.minChangePct !== undefined) {
      const ref = p.at - (e.changeWindowMin ?? 5) * MIN;
      let refPrice: number | null = null;
      for (const x of c.prints) if (x.at <= ref) refPrice = x.price;
      // Before the window has a trade, a coin seen from its launch started at the launch price.
      if (refPrice === null && ref <= c.born) refPrice = curveStartPrice(m.curve);
      if (refPrice === null || (p.price / refPrice - 1) * 100 < e.minChangePct) return "not_yet";
    }
    return "now";
  }

  private fillEntry(c: Coin, hash: string, signal: Trigger, at: Trigger): LivePosition | null {
    const r = this.rules.get(hash);
    if (!r) return null;
    const s = r.rule;
    const m = this.o.market;
    const sol =
      s.size.mode === "fixed"
        ? s.size.sol
        : Math.min(s.size.maxSol, maxBuyForImpact(m, at.venue, at.price, s.size.impactPct));
    if (!(sol > 0)) return null;
    const fill = buyAt(m, at.venue, at.price, sol);
    if (!(fill.tokens > 0)) return null;
    const maxHold = s.exit.maxHoldMin;
    const holdMin = Math.min(maxHold ?? Number.POSITIVE_INFINITY, this.o.horizonMin);
    const pos: LivePosition = {
      id: `${hash}:${c.mint}`,
      hash,
      mint: c.mint,
      signal,
      entry: { ...fill, at: at.at, price: at.price, sig: at.sig },
      high: at.price,
      deadline: at.at + holdMin * MIN,
      deadlineReason:
        maxHold !== undefined && maxHold <= this.o.horizonMin ? "max_hold" : "horizon",
      status: "open",
    };
    this.open.set(pos.id, pos);
    return pos;
  }

  /** Stop before target, as in the backtest; the trailing stop uses the high before this trade. */
  private exitTrigger(pos: LivePosition, p: LivePrint): LiveExitReason | null {
    const x = this.rules.get(pos.hash)?.rule.exit;
    if (!x) return null;
    const entry = pos.entry.price;
    const stop = x.stopLossPct !== undefined ? entry * (1 - x.stopLossPct / 100) : -1;
    const trail = x.trailingStopPct !== undefined ? pos.high * (1 - x.trailingStopPct / 100) : -1;
    const level = Math.max(stop, trail);
    if (level > 0 && p.price <= level) return trail > stop ? "trailing_stop" : "stop_loss";
    if (x.takeProfitPct !== undefined && p.price >= entry * (1 + x.takeProfitPct / 100))
      return "take_profit";
    return null;
  }

  /**
   * Sells at the worse of the trigger price and this trade's price. A take-profit sells at its
   * target at most: a trigger far above it usually means trades were missed (a reconnect, a
   * busy stream), and a missed trade must never make a paper result look better. Stops already
   * sell at the worse price, which stays pessimistic across a gap.
   */
  private close(pos: LivePosition, p: LivePrint | (Trigger & { usd: number; solUsd: number })) {
    const t = pos.exiting as NonNullable<LivePosition["exiting"]>;
    const worse = p.price < t.price;
    let price = worse ? p.price : t.price;
    const venue = worse ? p.venue : t.venue;
    let sig = worse ? p.sig : t.sig;
    const tp = this.rules.get(pos.hash)?.rule.exit.takeProfitPct;
    if (t.reason === "take_profit" && tp !== undefined) {
      const target = pos.entry.price * (1 + tp / 100);
      if (price > target) {
        price = target;
        sig = t.sig; // the trade that crossed the target
      }
    }
    const fill = sellAt(this.o.market, venue, price, pos.entry.tokens);
    pos.exit = { ...fill, at: p.at, price, sig };
    pos.exitReason = t.reason;
    pos.exiting = undefined;
    pos.pnlSol = fill.sol - pos.entry.sol;
    pos.returnPct = (pos.pnlSol / pos.entry.sol) * 100;
    pos.status = "closed";
    this.open.delete(pos.id);
    return pos;
  }
}

/** Average trade and totals of a rule's live paper trades. */
export function liveSummary(positions: LivePosition[]) {
  const closed = positions.filter((p) => p.status === "closed");
  const pnl = closed.reduce((a, p) => a + (p.pnlSol ?? 0), 0);
  const avg = closed.length
    ? closed.reduce((a, p) => a + (p.returnPct ?? 0), 0) / closed.length
    : 0;
  const sq = closed.length
    ? closed.reduce((a, p) => a + (p.returnPct ?? 0) ** 2, 0) / closed.length
    : 0;
  return {
    trades: closed.length,
    open: positions.length - closed.length,
    wins: closed.filter((p) => (p.pnlSol ?? 0) > 0).length,
    avgReturnPct: avg,
    /** The average squared return: with the average, the spread a comparison needs (stats.ts). */
    meanSqReturnPct: sq as number | undefined,
    pnlSol: pnl,
    feedLost: closed.filter((p) => p.exitReason === "feed_lost").length,
  };
}

export type LiveSummary = ReturnType<typeof liveSummary>;

/** One rule's live run, as `/api/v1/proof/live` reports it. */
export interface LiveRuleReport {
  hash: string;
  /** Coins launched from this time on count for the rule, unix ms. */
  since: number;
  /** Launches picked since then, and picks skipped to stay within the stream budget. */
  picked: number;
  skipped: number;
  summary: LiveSummary;
  /** The latest trades, newest first. */
  trades: LivePosition[];
}

export interface LiveReport {
  enabled: boolean;
  /** One standard launch in this many is picked. */
  oneIn: number;
  /** The picked coins' share of the stream (MB a minute) and its limit. */
  loadMb: number;
  maxMb: number;
  /** True while new launches are not picked, to stay within the limit. */
  paused: boolean;
  /** Coins followed for the live runs now. */
  following: number;
  /** Unix ms. */
  at: number;
  /** The last error the live runs hit, if any. */
  lastError?: string | null;
  rules: LiveRuleReport[];
}
