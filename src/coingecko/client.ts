/**
 * A small Coingecko API client for Workers and Node (plain fetch, no SDK).
 *
 * The API key travels only in a request header. It never appears in a URL, a log line, an error
 * or the call record the UI shows, so the "Show the data" view can list every call safely.
 */

export type CoingeckoPlan = "pro" | "demo" | "public";

export interface CacheStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlS: number): Promise<void>;
}

export interface CoingeckoConfig {
  apiKey?: string;
  /** Default: "pro" with a key, "public" without one. */
  plan?: CoingeckoPlan;
  fetch?: typeof fetch;
  /** Default by plan: pro 500 (Analyst), demo 30, public 30. */
  callsPerMinute?: number;
  cache?: CacheStore;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** One call, as the UI may show it: no key, no host-specific secrets. */
export interface CallRecord {
  /** Path and query, e.g. /onchain/networks/solana/pools/X/ohlcv/minute?limit=1000 */
  endpoint: string;
  plan: CoingeckoPlan;
  /** Unix ms. */
  at: number;
  status: number;
  cached: boolean;
}

export class CoingeckoError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly endpoint: string,
  ) {
    super(message);
    this.name = "CoingeckoError";
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

const HOSTS: Record<CoingeckoPlan, string> = {
  pro: "https://pro-api.coingecko.com/api/v3",
  demo: "https://api.coingecko.com/api/v3",
  // Keyless: GeckoTerminal's public API serves the same onchain data under /api/v2.
  public: "https://api.geckoterminal.com/api/v2",
};

const KEY_HEADER: Record<CoingeckoPlan, string | null> = {
  pro: "x-cg-pro-api-key",
  demo: "x-cg-demo-api-key",
  public: null,
};

const DEFAULT_RPM: Record<CoingeckoPlan, number> = { pro: 500, demo: 30, public: 30 };

/** Path plus a sorted query string; the same key for the cache and the call record. */
export function endpointOf(path: string, query: Query = {}): string {
  const params = Object.entries(query)
    .filter((e): e is [string, string | number | boolean] => e[1] !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  return params ? `${path}?${params}` : path;
}

export interface Coingecko {
  plan: CoingeckoPlan;
  get<T>(path: string, query?: Query, ttlS?: number): Promise<T>;
  /** Calls made so far (newest last). */
  calls(): CallRecord[];
  /** Where a path is served for this plan, without any key: for "Show the data" links. */
  publicUrl(path: string, query?: Query): string;
}

export function createCoingecko(config: CoingeckoConfig = {}): Coingecko {
  const plan: CoingeckoPlan = config.plan ?? (config.apiKey ? "pro" : "public");
  const keyHeader = KEY_HEADER[plan];
  if (keyHeader && !config.apiKey) throw new Error(`The ${plan} plan needs COINGECKO_API_KEY.`);
  const doFetch = config.fetch ?? fetch;
  const sleep = config.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = config.now ?? Date.now;
  // Calls are spaced evenly. A 429 widens the spacing and each success narrows it back, so a
  // plan whose real limit is lower than its documented one settles at the rate it allows.
  const baseSpacingMs = 60_000 / (config.callsPerMinute ?? DEFAULT_RPM[plan]);
  let spacingMs = baseSpacingMs;
  const maxRetries = config.maxRetries ?? (plan === "public" ? 5 : 4);
  const timeoutMs = config.timeoutMs ?? 20_000;
  const log: CallRecord[] = [];
  let nextSlot = 0;

  const route = (path: string) => {
    if (plan !== "public") return path;
    if (!path.startsWith("/onchain/"))
      throw new CoingeckoError(
        "This data needs a Coingecko API key (set COINGECKO_API_KEY).",
        401,
        path,
      );
    return path.slice("/onchain".length);
  };

  /** Spaces calls evenly so a burst never trips the plan's rate limit. */
  const takeSlot = async () => {
    const t = now();
    const slot = Math.max(t, nextSlot);
    nextSlot = slot + spacingMs;
    if (slot > t) await sleep(slot - t);
  };

  async function get<T>(path: string, query: Query = {}, ttlS = 60): Promise<T> {
    const endpoint = endpointOf(path, query);
    const cacheKey = `cg:${plan}:${endpoint}`;
    const hit = config.cache ? await config.cache.get(cacheKey) : null;
    if (hit !== null) {
      log.push({ endpoint, plan, at: now(), status: 200, cached: true });
      return JSON.parse(hit) as T;
    }
    const url = `${HOSTS[plan]}${endpointOf(route(path), query)}`;
    const headers: Record<string, string> = { accept: "application/json" };
    if (keyHeader && config.apiKey) headers[keyHeader] = config.apiKey;

    for (let attempt = 0; ; attempt++) {
      await takeSlot();
      let status = 0;
      let retryAfterS: number | null = null;
      try {
        const res = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        status = res.status;
        if (res.ok) {
          const text = await res.text();
          log.push({ endpoint, plan, at: now(), status, cached: false });
          spacingMs = Math.max(baseSpacingMs, spacingMs * 0.95);
          if (config.cache && ttlS > 0) await config.cache.put(cacheKey, text, ttlS);
          return JSON.parse(text) as T;
        }
        const ra = Number(res.headers.get("retry-after"));
        retryAfterS = Number.isFinite(ra) && ra > 0 ? ra : null;
        if (status !== 429 && status < 500) {
          log.push({ endpoint, plan, at: now(), status, cached: false });
          throw new CoingeckoError(`Coingecko answered ${status}.`, status, endpoint);
        }
      } catch (e) {
        if (e instanceof CoingeckoError) throw e;
        // Network error or timeout: retried below like a 5xx.
      }
      if (attempt >= maxRetries) {
        log.push({ endpoint, plan, at: now(), status, cached: false });
        throw new CoingeckoError(
          status === 429 ? "Coingecko rate limit reached." : "Coingecko did not answer.",
          status || 503,
          endpoint,
        );
      }
      // The keyless API counts per minute and sends no Retry-After, so it gets longer waits.
      if (status === 429) spacingMs = Math.min(60_000, spacingMs * 1.5);
      const backoffMs = (plan === "public" ? 10_000 : 1000) * 2 ** attempt;
      const waitMs = retryAfterS ? retryAfterS * 1000 : Math.min(60_000, backoffMs);
      nextSlot = Math.max(nextSlot, now() + waitMs); // other calls in flight wait too
      await sleep(waitMs);
    }
  }

  return {
    plan,
    get,
    calls: () => [...log],
    publicUrl: (path, query) => `${HOSTS[plan]}${endpointOf(route(path), query)}`,
  };
}
