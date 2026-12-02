import buyEveryLaunch from "../../strategies/buy-every-launch.json";
import earlyMomentum from "../../strategies/early-momentum.json";
import nearGraduation from "../../strategies/near-graduation.json";
import { type Dataset, decodeDataset } from "../dataset/dataset";
import type { Strategy } from "../engine/strategy";

/** What the dataset picker shows before a dataset is loaded. */
export interface DatasetInfo {
  id: string;
  label: string;
  coins: number;
  window: { from: string; to: string };
  builtAt: string;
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
}

/** GET `${base}` lists datasets; GET `${base}/${id}` returns one; `statusUrl` reports a build. */
export function httpSource(
  base: string,
  o: { statusUrl?: string; fetch?: typeof fetch } = {},
): DatasetSource {
  const f = o.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const get = async (url: string) => {
    const res = await f(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
    return res.text();
  };
  const statusUrl = o.statusUrl;
  return {
    list: async () => JSON.parse(await get(base)) as DatasetInfo[],
    load: async (id) => decodeDataset(await get(`${base}/${encodeURIComponent(id)}`)),
    ...(statusUrl ? { status: async () => JSON.parse(await get(statusUrl)) as BuildStatus } : {}),
  };
}

export const PRESETS: Strategy[] = [
  buyEveryLaunch as Strategy,
  earlyMomentum as Strategy,
  nearGraduation as Strategy,
];
