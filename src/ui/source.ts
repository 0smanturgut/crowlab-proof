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

/** Where the page gets datasets: the local dev server, or crowlab.ai's API. */
export interface DatasetSource {
  list(): Promise<DatasetInfo[]>;
  load(id: string): Promise<Dataset>;
}

/** GET `${base}` lists datasets; GET `${base}/${id}` returns one. */
export function httpSource(base: string, f: typeof fetch = fetch): DatasetSource {
  const get = async (url: string) => {
    const res = await f(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
    return res.text();
  };
  return {
    list: async () => JSON.parse(await get(base)) as DatasetInfo[],
    load: async (id) => decodeDataset(await get(`${base}/${encodeURIComponent(id)}`)),
  };
}

export const PRESETS: Strategy[] = [
  buyEveryLaunch as Strategy,
  earlyMomentum as Strategy,
  nearGraduation as Strategy,
];
