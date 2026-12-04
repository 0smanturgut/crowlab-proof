import { ATTRIBUTION } from "../coingecko/attribution";
import { curveStartPrice, marketCapSol } from "../engine/curve";
import { type Bar, barsOf } from "../engine/simulate";
import type { Venue } from "../engine/types";
import type { Dataset } from "./dataset";

/**
 * Coins like this one (ADR-0098): what happened a day later to the coins that were as old as a
 * given coin, traded where it trades, and had about its market cap.
 *
 * For every coin in a dataset, at fixed ages from 5 minutes to a day, the table keeps where it
 * traded (bonding curve or PumpSwap), its market cap then, and how its price had changed a day
 * later. Prices are Coingecko's onchain minute candles. A coin seen anywhere on CrowLab is then
 * compared with the coins nearest its market cap at its age, in the same place.
 *
 * Market caps are in SOL, as Pump's curve is: a coin at its launch price is at 28 SOL whatever
 * SOL is worth that week. Sentences show them in dollars at the SOL price of the moment.
 *
 * Two kinds of dataset feed it, so that neither side leans toward winners:
 * - **random:** a systematic sample of every launch of a day, dead coins included (the /proof
 *   page's datasets). It gives the bonding-curve side.
 * - **graduates:** every coin of a day that moved to PumpSwap. Any coin already on PumpSwap at an
 *   age is in it, so for the PumpSwap side it is a full count, about twenty times the random
 *   sample's. Its coins are never used for the curve side: there it would hold only the coins that
 *   went on to graduate.
 *
 * No trades and no fees here: this is where the price went, not what a trade would have made.
 */

export const LIKE_FORMAT = "crowlab-proof-like@1";

export type LikeKind = "random" | "graduates";

/** The ages, in minutes, at which every coin is recorded. */
export const LIKE_AGES_MIN = [5, 15, 30, 60, 120, 240, 480, 960, 1440] as const;
/** What happened is read this long after each age. */
export const LIKE_HORIZON_MIN = 24 * 60;
/**
 * Older coins get no comparison. Datasets follow each coin for 48 hours, so the last age with a
 * day after it is 24 hours; a coin up to 36 hours old is compared at that age.
 */
export const LIKE_MAX_AGE_MIN = 36 * 60;
/** The comparison takes the coins nearest in market cap, at most this many... */
export const LIKE_MAX_COINS = 300;
/** ...and none more than this many times bigger or smaller... */
export const LIKE_MAX_RATIO = 2;
/** ...and says nothing with fewer than this many. */
export const LIKE_MIN_COINS = 30;

/** One coin at one age: its market cap then (SOL), and its price change a day later (%). */
export type LikePoint = [mcSol: number, changePct: number];

export interface LikeSource {
  dataset: string;
  /** The UTC launch day. */
  day: string;
  kind: LikeKind;
  /** Launches in the dataset, and those with no candles (left out, as the backtest leaves them). */
  launches: number;
  noCandles: number;
}

export interface LikeTable {
  format: typeof LIKE_FORMAT;
  sources: LikeSource[];
  /** Per age in minutes: coins on their bonding curve then, sorted by market cap. */
  curve: Record<string, LikePoint[]>;
  /** Per age in minutes: coins already on PumpSwap then, sorted by market cap. */
  amm: Record<string, LikePoint[]>;
  attribution: string;
}

const ATTRIBUTION_TEXT = `${ATTRIBUTION.onchain.text} (${ATTRIBUTION.onchain.href})`;
const emptyAges = () =>
  Object.fromEntries(LIKE_AGES_MIN.map((a) => [String(a), [] as LikePoint[]])) as Record<
    string,
    LikePoint[]
  >;
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
const byMarketCap = (x: LikePoint, y: LikePoint) => x[0] - y[0];

/** Index of the last bar that opened before `t`, or -1. */
function lastBefore(bars: Bar[], t: number) {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid] as Bar).t < t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** One dataset's points. `id` is the dataset's id on the server. */
export function likeTable(d: Dataset, id: string, kind: LikeKind): LikeTable {
  const start = curveStartPrice();
  const curve = emptyAges();
  const amm = emptyAges();
  let noCandles = 0;
  for (const coin of d.coins) {
    const bars = barsOf(coin);
    if (bars.length === 0) {
      noCandles++;
      continue;
    }
    // Before its first candle a curve coin is at its launch price, which is known.
    const opening = (bars[0] as Bar).venue === "curve" ? start : null;
    const at = (t: number): { price: number; venue: Venue } | null => {
      const i = lastBefore(bars, t);
      if (i >= 0) return { price: (bars[i] as Bar).c, venue: (bars[i] as Bar).venue };
      return opening === null ? null : { price: opening, venue: "curve" };
    };
    for (const age of LIKE_AGES_MIN) {
      const then = coin.createdAt + age * 60;
      const later = then + LIKE_HORIZON_MIN * 60;
      if (later > coin.dataUntil) break;
      const a = at(then);
      const b = at(later);
      if (!a || !b || a.price <= 0) continue;
      // A graduates dataset counts every coin already on PumpSwap, not every coin on the curve.
      if (kind === "graduates" && a.venue !== "amm") continue;
      (a.venue === "amm" ? amm : curve)[String(age)]?.push([
        round2(marketCapSol(a.price)),
        round1((b.price / a.price - 1) * 100),
      ]);
    }
  }
  for (const points of [...Object.values(curve), ...Object.values(amm)]) points.sort(byMarketCap);
  return {
    format: LIKE_FORMAT,
    sources: [
      {
        dataset: id,
        day: d.universe.window.from.slice(0, 10),
        kind,
        launches: d.launches.length,
        noCandles: noCandles + d.missing.length,
      },
    ],
    curve,
    amm,
    attribution: ATTRIBUTION_TEXT,
  };
}

/**
 * Several datasets' tables as one. The curve side comes from the random samples only. The
 * PumpSwap side comes from the graduates datasets when there are any, else from the samples.
 */
export function mergeLikeTables(tables: LikeTable[]): LikeTable {
  const random = tables.filter((t) => t.sources.every((s) => s.kind === "random"));
  const graduates = tables.filter((t) => t.sources.every((s) => s.kind === "graduates"));
  const ammFrom = graduates.length ? graduates : random;
  const join = (from: LikeTable[], side: "curve" | "amm") =>
    Object.fromEntries(
      LIKE_AGES_MIN.map((a) => [
        String(a),
        from.flatMap((t) => t[side][String(a)] ?? []).sort(byMarketCap),
      ]),
    ) as Record<string, LikePoint[]>;
  return {
    format: LIKE_FORMAT,
    sources: [...random, ...graduates]
      .flatMap((t) => t.sources)
      .sort((a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind)),
    curve: join(random, "curve"),
    amm: join(ammFrom, "amm"),
    attribution: ATTRIBUTION_TEXT,
  };
}

/** The recorded age nearest `ageMin` (on a log scale), or null past LIKE_MAX_AGE_MIN. */
export function nearestAge(ageMin: number): number | null {
  if (!Number.isFinite(ageMin) || ageMin < 0 || ageMin > LIKE_MAX_AGE_MIN) return null;
  const x = Math.log(Math.max(ageMin, 1));
  let best: number = LIKE_AGES_MIN[0];
  for (const a of LIKE_AGES_MIN)
    if (Math.abs(Math.log(a) - x) < Math.abs(Math.log(best) - x)) best = a;
  return best;
}

/** What happened to the coins like one coin. */
export interface CoinsLike {
  venue: Venue;
  /** The age they were compared at, minutes. */
  ageMin: number;
  /** How many coins were compared, and their market caps at that age (SOL). */
  coins: number;
  marketCapSol: { lo: number; hi: number };
  /** A day later, percent of those coins: higher, at least doubled, down 90% or more. */
  higherPct: number;
  doubledPct: number;
  down90Pct: number;
  medianChangePct: number;
  /** The launch days the coins come from. */
  days: { from: string; to: string };
}

/**
 * The coins nearest `mcUsd` in market cap when they were as old as `ageMin`, trading where the
 * coin trades, and what happened to them a day later. Null when the coin is too old or too few
 * coins were near it.
 */
export function coinsLike(
  table: LikeTable,
  coin: { ageMin: number; mcSol: number; venue: Venue },
): CoinsLike | null {
  const age = nearestAge(coin.ageMin);
  if (age === null || !(coin.mcSol > 0)) return null;
  const points = (coin.venue === "amm" ? table.amm : table.curve)[String(age)] ?? [];
  // The first point at or above the coin's market cap, then outward to the nearer side.
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((points[mid] as LikePoint)[0] < coin.mcSol) lo = mid + 1;
    else hi = mid;
  }
  const x = Math.log(coin.mcSol);
  const limit = Math.log(LIKE_MAX_RATIO);
  const dist = (i: number) =>
    i < 0 || i >= points.length
      ? Number.POSITIVE_INFINITY
      : Math.abs(Math.log(Math.max((points[i] as LikePoint)[0], 0.01)) - x);
  let left = lo - 1;
  let right = lo;
  while (right - left - 1 < LIKE_MAX_COINS) {
    const dl = dist(left);
    const dr = dist(right);
    if (Math.min(dl, dr) > limit) break;
    if (dl <= dr) left--;
    else right++;
  }
  const near = points.slice(left + 1, right);
  if (near.length < LIKE_MIN_COINS) return null;
  const changes = near.map((p) => p[1]).sort((a, b) => a - b);
  const mid = changes.length >> 1;
  const median =
    changes.length % 2
      ? (changes[mid] as number)
      : ((changes[mid - 1] as number) + (changes[mid] as number)) / 2;
  const share = (f: (change: number) => boolean) =>
    (changes.filter(f).length / changes.length) * 100;
  const kind: LikeKind =
    coin.venue === "amm" && table.sources.some((s) => s.kind === "graduates")
      ? "graduates"
      : "random";
  const days = table.sources.filter((s) => s.kind === kind).map((s) => s.day);
  return {
    venue: coin.venue,
    ageMin: age,
    coins: near.length,
    marketCapSol: { lo: (near[0] as LikePoint)[0], hi: (near.at(-1) as LikePoint)[0] },
    higherPct: share((c) => c > 0),
    doubledPct: share((c) => c >= 100),
    down90Pct: share((c) => c <= -90),
    medianChangePct: round1(median),
    days: { from: days[0] ?? "", to: days.at(-1) ?? "" },
  };
}

const usdShort = (n: number) =>
  n >= 1e9
    ? `$${(n / 1e9).toFixed(1)}B`
    : n >= 1e6
      ? `$${(n / 1e6).toFixed(1)}M`
      : n >= 1e4
        ? `$${Math.round(n / 1e3)}K`
        : n >= 1e3
          ? `$${(n / 1e3).toFixed(1)}K`
          : `$${Math.round(n)}`;

/** "5 min", "1 h", "1 day". */
export function likeAge(ageMin: number) {
  if (ageMin >= 1440) return "1 day";
  if (ageMin >= 60) return `${Math.round(ageMin / 60)} h`;
  return `${ageMin} min`;
}

/** A share in whole percent: "none", "under 1%" for a few coins out of hundreds, "64%". */
export function likePct(p: number) {
  if (p <= 0) return "none";
  if (p < 1) return "under 1%";
  return `${Math.round(p)}%`;
}

/** A price change in whole percent with its sign: "+14%", "−93%", "0%". */
export function likeChange(p: number) {
  const r = Math.round(p);
  return r > 0 ? `+${r}%` : r < 0 ? `−${-r}%` : "0%";
}

/**
 * The market-cap range in dollars at today's SOL price: "$60K–$140K", or one value when the
 * range rounds to it.
 */
export function likeRange(r: CoinsLike, solUsd: number) {
  const lo = usdShort(r.marketCapSol.lo * solUsd);
  const hi = usdShort(r.marketCapSol.hi * solUsd);
  return lo === hi ? lo : `${lo}–${hi}`;
}

/**
 * The comparison as one plain sentence, the same on every surface: "Of 300 coins at $1.7K on
 * their bonding curve when 1 h old, 4% were higher a day later and none had lost 90% or more
 * (median change 0%)." Market caps are shown at `solUsd`, today's SOL price.
 */
export function likeSentence(r: CoinsLike, solUsd: number) {
  const where = r.venue === "amm" ? "on PumpSwap" : "on their bonding curve";
  return `Of ${r.coins.toLocaleString("en-US")} coins at ${likeRange(r, solUsd)} ${where} when ${likeAge(r.ageMin)} old, ${likePct(r.higherPct)} were higher a day later and ${likePct(r.down90Pct)} had lost 90% or more (median change ${likeChange(r.medianChangePct)}).`;
}
