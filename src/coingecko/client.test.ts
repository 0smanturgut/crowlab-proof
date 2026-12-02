import { describe, expect, it } from "vitest";
import { type CacheStore, createCoingecko, endpointOf } from "./client";
import { poolOhlcv } from "./onchain";

const KEY = "CG-test-secret-key";

/** A fake fetch that records requests and answers from a queue. */
function fakeFetch(answers: (() => Response)[]) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    return next();
  }) as typeof fetch;
  return { fn, requests };
}

const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), { status, headers });

const noSleep = async () => {};

describe("Coingecko client", () => {
  it("sends the key only in the header, never in a URL or the call record", async () => {
    const f = fakeFetch([json({ ok: 1 })]);
    const cg = createCoingecko({ apiKey: KEY, fetch: f.fn, sleep: noSleep });
    await cg.get("/onchain/networks/solana/pools/X", { b: 2, a: 1 });
    expect(f.requests[0]?.url).toBe(
      "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/X?a=1&b=2",
    );
    expect(f.requests[0]?.headers["x-cg-pro-api-key"]).toBe(KEY);
    expect(JSON.stringify(cg.calls())).not.toContain(KEY);
    expect(cg.publicUrl("/onchain/networks/solana/pools/X")).not.toContain(KEY);
  });

  it("uses the demo host and header for a demo key", async () => {
    const f = fakeFetch([json({})]);
    const cg = createCoingecko({ apiKey: KEY, plan: "demo", fetch: f.fn, sleep: noSleep });
    await cg.get("/coins/solana/market_chart/range", { vs_currency: "usd" });
    expect(f.requests[0]?.url.startsWith("https://api.coingecko.com/api/v3/coins/")).toBe(true);
    expect(f.requests[0]?.headers["x-cg-demo-api-key"]).toBe(KEY);
  });

  it("serves onchain paths keyless from GeckoTerminal and refuses the rest", async () => {
    const f = fakeFetch([json({})]);
    const cg = createCoingecko({ fetch: f.fn, sleep: noSleep });
    expect(cg.plan).toBe("public");
    await cg.get("/onchain/networks/solana/pools/X");
    expect(f.requests[0]?.url).toBe("https://api.geckoterminal.com/api/v2/networks/solana/pools/X");
    await expect(cg.get("/coins/solana")).rejects.toThrow(/needs a Coingecko API key/);
  });

  it("waits and retries on a rate limit, honouring Retry-After", async () => {
    const f = fakeFetch([json({}, 429, { "retry-after": "3" }), json({ fine: true })]);
    const waits: number[] = [];
    const cg = createCoingecko({
      apiKey: KEY,
      fetch: f.fn,
      sleep: async (ms) => void waits.push(ms),
    });
    await expect(cg.get("/onchain/x")).resolves.toEqual({ fine: true });
    expect(waits).toContain(3000);
    expect(f.requests).toHaveLength(2);
  });

  it("slows down after a 429 and speeds back up after successes", async () => {
    const f = fakeFetch([json({}, 429), json({ a: 1 }), json({ b: 1 }), json({ c: 1 })]);
    let clock = 0;
    const waits: number[] = [];
    const cg = createCoingecko({
      plan: "public",
      fetch: f.fn,
      callsPerMinute: 60,
      now: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    await cg.get("/onchain/x");
    await cg.get("/onchain/y");
    await cg.get("/onchain/z");
    // 10 s backoff, then spacing of 1.5 s, narrowing by 5% per success, never below 1 s.
    expect(waits[0]).toBe(10_000);
    expect(waits.slice(1)).toEqual([1500, 1425]);
  });

  it("does not retry a 4xx other than 429", async () => {
    const f = fakeFetch([json({}, 404)]);
    const cg = createCoingecko({ apiKey: KEY, fetch: f.fn, sleep: noSleep });
    await expect(cg.get("/onchain/x")).rejects.toMatchObject({ status: 404 });
    expect(f.requests).toHaveLength(1);
  });

  it("answers from the cache and records it", async () => {
    const store = new Map<string, string>();
    const cache: CacheStore = {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v) => void store.set(k, v),
    };
    const f = fakeFetch([json({ n: 1 })]);
    const cg = createCoingecko({ apiKey: KEY, fetch: f.fn, sleep: noSleep, cache });
    await cg.get("/onchain/x");
    await expect(cg.get("/onchain/x")).resolves.toEqual({ n: 1 });
    expect(f.requests).toHaveLength(1);
    expect(cg.calls().map((c) => c.cached)).toEqual([false, true]);
    expect([...store.keys()].join()).not.toContain(KEY);
  });

  it("sorts query parameters into one canonical endpoint", () => {
    expect(endpointOf("/p", { z: 1, a: "x y", skip: undefined })).toBe("/p?a=x%20y&z=1");
  });
});

describe("pool candles", () => {
  it("pages back with before_timestamp = oldest - 1 and returns ascending candles", async () => {
    const page = (newest: number, n: number) =>
      Array.from({ length: n }, (_, i) => [newest - i * 60, 1, 2, 0.5, 1.5, 10]);
    const f = fakeFetch([
      json({ data: { attributes: { ohlcv_list: page(200_000, 1000) } } }),
      json({ data: { attributes: { ohlcv_list: page(140_000, 300) } } }),
    ]);
    const cg = createCoingecko({ apiKey: KEY, fetch: f.fn, sleep: noSleep });
    const candles = await poolOhlcv(cg, "POOL", {
      timeframe: "minute",
      from: 0,
      to: 200_000,
      currency: "token",
    });
    expect(f.requests).toHaveLength(2);
    const oldestFirstPage = 200_000 - 999 * 60;
    expect(f.requests[1]?.url).toContain(`before_timestamp=${oldestFirstPage - 1}`);
    expect(f.requests[0]?.url).toContain("currency=token");
    expect(candles[0]?.t).toBeLessThan(candles.at(-1)?.t ?? 0);
    expect(new Set(candles.map((c) => c.t)).size).toBe(candles.length);
  });
});
