import type { Coingecko } from "../coingecko/client";
import { type Launch, loadCoinHistory } from "../coingecko/history";
import { solUsdPoints } from "../coingecko/onchain";
import type { CoinHistory } from "../engine/types";
import {
  DATASET_ATTRIBUTION,
  DATASET_FORMAT,
  type Dataset,
  type Missing,
  type Universe,
} from "./dataset";

/** CrowLab's public API. The launch list needs no key. */
export const CROWLAB_API = "https://crowlab.ai/api/v1";

export interface LaunchQuery {
  /** ISO date and time; at most 7 days apart. */
  from: string;
  to: string;
  /** Largest number of launches to return; a bigger window is thinned to every k-th launch. */
  sample?: number;
  /** Which k-th launches: 0 to k−1. */
  offset?: number;
}

interface LaunchListResponse {
  window: { from: string; to: string };
  total: number;
  mayhem: number;
  sample: { size: number; every: number; offset: number };
  trackingSince: string | null;
  source: string;
  launches: { mint: string; symbol: string; createdAt: string; priorLaunches: number }[];
}

/** The launch list as CrowLab's API returns it (also what `proof launches --out` saves). */
export function parseLaunchList(json: unknown): { universe: Universe; launches: Launch[] } {
  const r = json as Partial<LaunchListResponse> | null;
  if (!r || !Array.isArray(r.launches) || !r.window || !r.sample)
    throw new Error("Not a CrowLab launch list.");
  return {
    universe: {
      source: r.source ?? "CrowLab",
      window: r.window,
      total: Number(r.total ?? r.launches.length),
      mayhem: Number(r.mayhem ?? 0),
      sample: r.sample,
      trackingSince: r.trackingSince ?? null,
    },
    launches: r.launches.map((l) => ({
      mint: l.mint,
      symbol: l.symbol,
      createdAt: Math.floor(Date.parse(l.createdAt) / 1000),
      deployerPriorLaunches: l.priorLaunches,
    })),
  };
}

/** Every launch in a window (sampled), dead coins included, from CrowLab's onchain index. */
export async function fetchLaunches(
  q: LaunchQuery,
  o: { baseUrl?: string; fetch?: typeof fetch } = {},
): Promise<{ universe: Universe; launches: Launch[]; raw: unknown }> {
  const params = new URLSearchParams({ from: q.from, to: q.to });
  if (q.sample !== undefined) params.set("sample", String(q.sample));
  if (q.offset !== undefined) params.set("offset", String(q.offset));
  const url = `${o.baseUrl ?? CROWLAB_API}/proof/launches?${params}`;
  const res = await (o.fetch ?? fetch)(url, { headers: { accept: "application/json" } });
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok)
    throw new Error(`CrowLab's launch list answered ${res.status}: ${body?.error ?? "no details"}`);
  return { ...parseLaunchList(body), raw: body };
}

export interface BuildProgress {
  done: number;
  total: number;
  mint: string;
  ok: boolean;
  reused: boolean;
}

export interface BuildOptions {
  /** Candles from launch to launch + this many hours. Default 48: a 24 h hold after a late entry. */
  hoursPerCoin?: number;
  /** Coins loaded at once. Default by plan: pro 6, demo and keyless 1. */
  concurrency?: number;
  /** Unix seconds; no candles after this. Default now. */
  now?: number;
  /** An earlier build of the same sample: its coins are kept, its failures retried. */
  previous?: Dataset;
  onProgress?: (p: BuildProgress) => void;
}

const DEFAULT_CONCURRENCY = { pro: 6, demo: 1, public: 1 } as const;

/**
 * Load every sampled coin's history from Coingecko. A coin that fails is recorded as missing with
 * the reason, never dropped quietly; a rebuild with `previous` retries only those.
 */
export async function buildDataset(
  cg: Coingecko,
  universe: Universe,
  launches: Launch[],
  o: BuildOptions = {},
): Promise<Dataset> {
  if (launches.length === 0) throw new Error("The launch list is empty: nothing to load.");
  const hours = o.hoursPerCoin ?? 48;
  const now = Math.floor(o.now ?? Date.now() / 1000);
  const untilOf = (l: Launch) => Math.min(l.createdAt + hours * 3600, now);

  const reuse = new Map<string, CoinHistory | Missing>();
  if (o.previous && o.previous.hoursPerCoin === hours) {
    for (const c of o.previous.coins) if (c.dataUntil >= untilOf(c)) reuse.set(c.mint, c);
    for (const m of o.previous.missing) if (m.reason !== "error") reuse.set(m.mint, m);
  }

  const slots: (CoinHistory | Missing | undefined)[] = new Array(launches.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < launches.length) {
      const i = next++;
      const launch = launches[i] as Launch;
      const kept = reuse.get(launch.mint);
      let item: CoinHistory | Missing;
      if (kept) item = kept;
      else {
        try {
          const r = await loadCoinHistory(cg, launch, untilOf(launch));
          item = r.ok ? r.coin : { mint: r.mint, reason: r.reason };
        } catch (e) {
          item = { mint: launch.mint, reason: "error", detail: (e as Error).message };
        }
      }
      slots[i] = item;
      done++;
      o.onProgress?.({
        done,
        total: launches.length,
        mint: launch.mint,
        ok: !("reason" in item && item.reason === "error"),
        reused: Boolean(kept),
      });
    }
  };
  const n = Math.max(1, Math.min(o.concurrency ?? DEFAULT_CONCURRENCY[cg.plan], launches.length));
  await Promise.all(Array.from({ length: n }, worker));

  const coins: CoinHistory[] = [];
  const missing: Missing[] = [];
  for (const item of slots)
    if (item && "series" in item) coins.push(item);
    else if (item) missing.push(item);

  const from = launches.reduce((a, l) => Math.min(a, l.createdAt), Number.POSITIVE_INFINITY);
  const to = launches.reduce((a, l) => Math.max(a, untilOf(l)), 0);
  const solUsd = await solUsdPoints(cg, from, to);

  const calls = cg.calls();
  return {
    format: DATASET_FORMAT,
    builtAt: new Date(now * 1000).toISOString(),
    plan: cg.plan,
    universe,
    launches,
    hoursPerCoin: hours,
    coins,
    missing,
    solUsd,
    calls: { total: calls.length, cached: calls.filter((c) => c.cached).length },
    attribution: DATASET_ATTRIBUTION,
  };
}
