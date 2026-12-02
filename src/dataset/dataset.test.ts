import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileCache } from "../cli/file-cache";
import { formatBacktest } from "../cli/report";
import type { CallRecord, Coingecko, Query } from "../coingecko/client";
import { WSOL } from "../coingecko/history";
import { curveStartPrice, PUMP_CURVE } from "../engine/curve";
import type { Strategy } from "../engine/strategy";
import { buildDataset, fetchLaunches, parseLaunchList } from "./build";
import {
  backtestDataset,
  datasetCoverage,
  decodeDataset,
  encodeDataset,
  type Universe,
} from "./dataset";

const T0 = 1_764_590_400; // 2025-12-01T12:00:00Z
const P0 = curveStartPrice(PUMP_CURVE);

/** A fake Coingecko: "up" pumps then holds, "dead" dumps, "quiet" has a pool but no candles. */
function fakeCoingecko(opts: { failMint?: string } = {}): Coingecko & { hits: string[] } {
  const hits: string[] = [];
  const log: CallRecord[] = [];
  const pool = (mint: string, dex: string, quote = WSOL, created = T0) => ({
    attributes: {
      address: `${mint}-${dex}`,
      name: `${mint} / SOL`,
      pool_created_at: new Date(created * 1000).toISOString(),
      reserve_in_usd: "1000",
    },
    relationships: {
      dex: { data: { id: dex } },
      base_token: { data: { id: `solana_${mint}` } },
      quote_token: { data: { id: `solana_${quote}` } },
    },
  });
  const candles = (mint: string) => {
    if (mint === "quiet") return [];
    const out: number[][] = [];
    for (let m = 0; m < 120; m++) {
      const f = mint === "up" ? 1 + Math.min(m, 30) * 0.2 : Math.max(1, 3 - m * 0.1);
      const p = P0 * f;
      out.push([T0 + m * 60, p, p * 1.01, p * 0.99, p, 10]);
    }
    return out.reverse(); // Coingecko returns newest first
  };
  return {
    plan: "pro",
    hits,
    calls: () => log,
    publicUrl: (p) => p,
    async get<T>(path: string, query: Query = {}): Promise<T> {
      hits.push(path);
      log.push({ endpoint: path, plan: "pro", at: 0, status: 200, cached: false });
      const tok = path.match(/tokens\/([^/]+)\/pools/);
      if (tok) {
        const mint = tok[1] as string;
        if (mint === opts.failMint) throw new Error("Coingecko answered 500");
        if (mint === "usdc") return { data: [pool(mint, "pump-fun", "USDC")] } as T;
        return { data: [pool(mint, "pump-fun")] } as T;
      }
      const ohlcv = path.match(/pools\/([^/]+)-pump-fun\/ohlcv/);
      if (ohlcv) {
        const before = Number(query.before_timestamp);
        const list = candles(ohlcv[1] as string).filter((c) => (c[0] as number) <= before);
        return { data: { attributes: { ohlcv_list: list } } } as T;
      }
      if (path === "/coins/solana/market_chart/range")
        return { prices: [[(T0 - 3600) * 1000, 200]] } as T;
      throw new Error(`unexpected ${path}`);
    },
  };
}

const universe: Universe = {
  source: "test",
  window: { from: "2025-12-01T12:00:00.000Z", to: "2025-12-01T13:00:00.000Z" },
  total: 40,
  mayhem: 1,
  sample: { size: 5, every: 8, offset: 0 },
  trackingSince: "2025-11-26T00:00:00.000Z",
};
const launches = ["up", "dead", "quiet", "usdc", "broken"].map((mint) => ({
  mint,
  symbol: mint.toUpperCase(),
  createdAt: T0,
  deployerPriorLaunches: 0,
}));
const NOW = T0 + 48 * 3600 + 10;

const strategy: Strategy = {
  name: "test",
  entry: { maxAgeMin: 3 },
  exit: { takeProfitPct: 100, stopLossPct: 50, maxHoldMin: 60 },
  size: { mode: "fixed", sol: 0.1 },
};

describe("datasets (ADR-0082)", () => {
  it("loads every sampled coin and records the ones it could not", async () => {
    const d = await buildDataset(fakeCoingecko({ failMint: "broken" }), universe, launches, {
      now: NOW,
    });
    expect(d.coins.map((c) => c.mint)).toEqual(["up", "dead", "quiet"]);
    expect(d.missing).toEqual([
      { mint: "usdc", reason: "not_sol_quoted" },
      { mint: "broken", reason: "error", detail: "Coingecko answered 500" },
    ]);
    expect(d.coins[0]?.dataUntil).toBe(T0 + 48 * 3600);
    expect(d.solUsd).toEqual([[T0 - 3600, 200]]);
    expect(d.attribution).toMatch(/Coingecko API/);

    const c = datasetCoverage(d);
    expect(c).toMatchObject({
      universe: 40,
      mayhem: 1,
      eligible: 39,
      sampled: 5,
      withCandles: 2,
      noCandles: 1,
      excluded: 1,
      failed: 1,
      firstCandleDelayMedianMin: 0,
    });
    expect(c.withCandlesPct).toBe(40);
  });

  it("resumes: keeps loaded coins and retries only the failures", async () => {
    const first = await buildDataset(fakeCoingecko({ failMint: "broken" }), universe, launches, {
      now: NOW,
    });
    const cg = fakeCoingecko();
    const again = await buildDataset(cg, universe, launches, { now: NOW, previous: first });
    expect(again.missing).toEqual([{ mint: "usdc", reason: "not_sol_quoted" }]);
    expect(again.coins.map((c) => c.mint)).toEqual(["up", "dead", "quiet", "broken"]);
    const tokenCalls = cg.hits.filter((h) => h.includes("/tokens/"));
    expect(tokenCalls).toEqual(["/onchain/networks/solana/tokens/broken/pools"]);
  });

  it("round-trips through the compact file format", async () => {
    const d = await buildDataset(fakeCoingecko(), universe, launches.slice(0, 3), { now: NOW });
    const text = encodeDataset(d);
    expect(decodeDataset(text)).toEqual(d);
    expect(text.length).toBeLessThan(JSON.stringify(d).length * 0.9);
    expect(() => decodeDataset("{}")).toThrow(/Not a CrowLab Proof dataset/);
    expect(() => decodeDataset("nope")).toThrow(/not JSON/);
  });

  it("backtests a dataset with its own SOL prices and counts the dead coin", async () => {
    const d = await buildDataset(fakeCoingecko(), universe, launches.slice(0, 3), { now: NOW });
    const r = backtestDataset(d, strategy);
    expect(r.all.coins).toBe(3);
    expect(r.all.coinsNoData).toBe(1);
    expect(r.trades.map((t) => t.mint)).toEqual(["up", "dead"]);
    expect(r.trades.find((t) => t.mint === "up")?.exitReason).toBe("take_profit");
    expect(r.coverage.withCandles).toBe(2);

    const text = formatBacktest(d, r, { trades: 5 });
    expect(text).toContain("Every coin");
    expect(text).toContain("Survivors only");
    expect(text).toContain("3 launches: every 8th of the 39 standard Pump launches");
    expect(text).toContain("1 more were mayhem-mode launches");

    expect(text).toContain("On-chain data powered by Coingecko API");
  });
});

describe("launch lists", () => {
  const body = {
    window: universe.window,
    total: 40,
    mayhem: 1,
    sample: { size: 1, every: 40, offset: 0 },
    trackingSince: null,
    source: "CrowLab's index of Pump create events on Solana mainnet",
    launches: [
      {
        mint: "m",
        symbol: "M",
        createdAt: "2025-12-01T12:00:00.000Z",
        deployer: "d",
        priorLaunches: 2,
      },
    ],
  };

  it("reads CrowLab's launch list into launches with unix times", () => {
    const r = parseLaunchList(body);
    expect(r.launches).toEqual([
      { mint: "m", symbol: "M", createdAt: T0, deployerPriorLaunches: 2 },
    ]);
    expect(r.universe.total).toBe(40);
    expect(() => parseLaunchList({})).toThrow(/Not a CrowLab launch list/);
  });

  it("asks the public API and passes its error message on", async () => {
    let url = "";
    const ok = await fetchLaunches(
      { from: "a", to: "b", sample: 10, offset: 2 },
      {
        baseUrl: "https://example.test/api/v1",
        fetch: (async (u: string) => {
          url = u;
          return new Response(JSON.stringify(body));
        }) as typeof fetch,
      },
    );
    expect(url).toBe("https://example.test/api/v1/proof/launches?from=a&to=b&sample=10&offset=2");
    expect(ok.launches).toHaveLength(1);
    await expect(
      fetchLaunches(
        { from: "a", to: "b" },
        {
          fetch: (async () =>
            new Response(JSON.stringify({ error: "A window can cover at most 7 days." }), {
              status: 400,
            })) as typeof fetch,
        },
      ),
    ).rejects.toThrow("CrowLab's launch list answered 400: A window can cover at most 7 days.");
  });
});

describe("file cache", () => {
  it("keeps a response until it expires, under a hashed name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "proof-cache-"));
    let now = 1_000;
    const cache = fileCache(dir, () => now);
    await cache.put("cg:pro:/x?a=1", "value", 10);
    expect(await cache.get("cg:pro:/x?a=1")).toBe("value");
    expect(await cache.get("cg:pro:/y")).toBeNull();
    now += 11_000;
    expect(await cache.get("cg:pro:/x?a=1")).toBeNull();
  });
});
