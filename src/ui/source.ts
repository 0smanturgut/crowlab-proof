import buyEveryLaunch from "../../strategies/buy-every-launch.json";
import earlyMomentum from "../../strategies/early-momentum.json";
import nearGraduation from "../../strategies/near-graduation.json";
import { decodeFillCheck, type FillCheckReport } from "../check/fillcheck";
import { type Dataset, decodeDataset } from "../dataset/dataset";
import type { Strategy } from "../engine/strategy";
import type { LiveReport } from "../live/runner";

/** What the dataset picker shows before a dataset is loaded. */
export interface DatasetInfo {
  id: string;
  label: string;
  coins: number;
  window: { from: string; to: string };
  builtAt: string;
}

/** A rule committed on Solana, as the board lists it (ADR-0083). */
export interface CommittedRuleInfo {
  signature: string;
  hash: string;
  name: string;
  rule: Strategy;
  signer: string;
  cluster: string;
  slot: number | null;
  /** Block time of the commitment, unix seconds. */
  committedAt: number | null;
  /** Set on a fresh commitment: "pending" until Solana confirms it. */
  status?: "pending" | "confirmed" | "failed";
}

export interface Board {
  cluster: string;
  rules: CommittedRuleInfo[];
}

/** A dataset the server is still building. */
export interface BuildStatus {
  building: { day: string; coins: number; loaded: number } | null;
}

/** Where the page gets datasets: the local dev server, or crowlab.ai's API. */
export interface DatasetSource {
  list(): Promise<DatasetInfo[]>;
  load(id: string): Promise<Dataset>;
  /** What the server is building now, when it builds datasets itself. */
  status?(): Promise<BuildStatus>;
  /** The latest fill check, or null when there is none. */
  fillCheck?(): Promise<FillCheckReport | null>;
  /** Rules committed on Solana. */
  board?(): Promise<Board>;
  /** The committed rules running live, on paper (ADR-0084). */
  live?(): Promise<LiveReport>;
}

/**
 * GET `${base}` lists datasets; GET `${base}/${id}` returns one; `statusUrl` reports a build;
 * `fillCheckUrl` returns the latest fill check (404 when there is none); `boardUrl` lists the
 * rules committed on Solana; `liveUrl` reports their live paper runs.
 */
export function httpSource(
  base: string,
  o: {
    statusUrl?: string;
    fillCheckUrl?: string;
    boardUrl?: string;
    liveUrl?: string;
    fetch?: typeof fetch;
  } = {},
): DatasetSource {
  const f = o.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const get = async (url: string) => {
    const res = await f(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
    return res.text();
  };
  const statusUrl = o.statusUrl;
  const fillCheckUrl = o.fillCheckUrl;
  const boardUrl = o.boardUrl;
  const liveUrl = o.liveUrl;
  return {
    list: async () => JSON.parse(await get(base)) as DatasetInfo[],
    load: async (id) => decodeDataset(await get(`${base}/${encodeURIComponent(id)}`)),
    ...(statusUrl ? { status: async () => JSON.parse(await get(statusUrl)) as BuildStatus } : {}),
    ...(fillCheckUrl
      ? {
          fillCheck: async () => {
            const res = await f(fillCheckUrl, { headers: { accept: "application/json" } });
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`${fillCheckUrl} answered ${res.status}.`);
            return decodeFillCheck(await res.text());
          },
        }
      : {}),
    ...(boardUrl ? { board: async () => JSON.parse(await get(boardUrl)) as Board } : {}),
    ...(liveUrl ? { live: async () => JSON.parse(await get(liveUrl)) as LiveReport } : {}),
  };
}

/**
 * Several sources in one picker. Each dataset id is prefixed with its source's name, and the
 * label gets the source's suffix. A source that cannot be reached is left out of the list.
 */
export function mergedSource(
  parts: { name: string; suffix?: string; source: DatasetSource }[],
): DatasetSource {
  const byName = new Map(parts.map((p) => [p.name, p.source]));
  const withStatus = parts.find((p) => p.source.status)?.source;
  const withBoard = parts.find((p) => p.source.board)?.source;
  return {
    list: async () => {
      const lists = await Promise.allSettled(parts.map((p) => p.source.list()));
      const ok = lists.filter((l) => l.status === "fulfilled");
      if (ok.length === 0 && lists[0]?.status === "rejected") throw lists[0].reason;
      return lists.flatMap((l, i) =>
        l.status === "fulfilled"
          ? l.value.map((d) => ({
              ...d,
              id: `${parts[i]?.name}:${d.id}`,
              label: `${d.label}${parts[i]?.suffix ?? ""}`,
            }))
          : [],
      );
    },
    load: async (id) => {
      const cut = id.indexOf(":");
      const source = byName.get(id.slice(0, cut));
      if (cut < 0 || !source) throw new Error(`No such dataset: ${id}.`);
      return source.load(id.slice(cut + 1));
    },
    fillCheck: async () => {
      for (const p of parts) {
        const r = await p.source.fillCheck?.().catch(() => null);
        if (r) return r;
      }
      return null;
    },
    ...(withStatus?.status
      ? { status: () => (withStatus.status as () => Promise<BuildStatus>)() }
      : {}),
    ...(withBoard?.board ? { board: () => (withBoard.board as () => Promise<Board>)() } : {}),
    ...(withBoard?.live ? { live: () => (withBoard.live as () => Promise<LiveReport>)() } : {}),
  };
}

/** One line under each example rule's name. */
export const PRESET_NOTES: Record<string, string> = {
  "Buy every launch (baseline)": "Every new coin, the baseline to beat",
  "Early curve momentum": "Young coins that are pumping",
  "Near graduation, trailing exit": "Coins about to graduate",
};

export const PRESETS: Strategy[] = [
  buyEveryLaunch as Strategy,
  earlyMomentum as Strategy,
  nearGraduation as Strategy,
];
