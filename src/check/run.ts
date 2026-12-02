import { ATTRIBUTION } from "../coingecko/attribution";
import type { Coingecko } from "../coingecko/client";
import { WSOL } from "../coingecko/history";
import { PUMP_CURVE_DEX, poolOhlcv, SOLANA } from "../coingecko/onchain";
import {
  type CheckedTrade,
  type CoingeckoTrade,
  checkTrade,
  FILLCHECK_FORMAT,
  type FillCheckReport,
  summarizeFillCheck,
} from "./fillcheck";
import { pumpTradeEvents, type SolanaRpc } from "./solana";

interface PoolsResponse {
  data: {
    attributes: { address: string; name: string };
    relationships: {
      base_token: { data: { id: string } };
      quote_token: { data: { id: string } };
    };
  }[];
}

interface TradesResponse {
  data: {
    attributes: {
      tx_hash: string;
      block_timestamp: string;
      kind: "buy" | "sell";
      from_token_address: string;
      to_token_address: string;
      from_token_amount: string;
      to_token_amount: string;
    };
  }[];
}

const stripNetwork = (id: string) => id.slice(id.indexOf("_") + 1);

export interface FillCheckOptions {
  /** Pool addresses to check; by default the busiest SOL-quoted Pump curve pools right now. */
  pools?: string[];
  poolCount?: number;
  /** Trades per pool, spread across the pool's latest trades. */
  tradesPerPool?: number;
  now?: () => number;
  onProgress?: (done: number, total: number) => void;
}

/** A Pump curve pool's latest trades on Coingecko, as SOL and whole-token amounts. */
async function poolTrades(cg: Coingecko, pool: string) {
  const res = await cg.get<TradesResponse>(
    `/onchain/networks/${SOLANA}/pools/${pool}/trades`,
    {},
    60,
  );
  const out: (CoingeckoTrade & { at: number })[] = [];
  for (const { attributes: a } of res.data ?? []) {
    const buy = a.kind === "buy";
    // Only SOL-quoted trades: a buy pays SOL in, a sell takes SOL out.
    if ((buy ? a.from_token_address : a.to_token_address) !== WSOL) continue;
    out.push({
      signature: a.tx_hash,
      side: a.kind,
      sol: Number(buy ? a.from_token_amount : a.to_token_amount),
      tokens: Number(buy ? a.to_token_amount : a.from_token_amount),
      at: Date.parse(a.block_timestamp) / 1000,
    });
  }
  return out;
}

/** Every k-th item, so the picks span the whole list. */
const spread = <T>(xs: T[], n: number) => {
  if (xs.length <= n) return xs;
  const step = xs.length / n;
  return Array.from({ length: n }, (_, i) => xs[Math.floor(i * step)] as T);
};

/**
 * Picks recent Pump curve trades from Coingecko, reads each one's transaction from Solana, and
 * checks the engine's fill against it (see fillcheck.ts).
 */
export async function runFillCheck(
  cg: Coingecko,
  rpc: SolanaRpc,
  o: FillCheckOptions = {},
): Promise<FillCheckReport> {
  const now = o.now ?? Date.now;
  let pools: { address: string; mint: string; name: string }[];
  if (o.pools?.length) {
    pools = o.pools.map((address) => ({ address, mint: "", name: "" }));
  } else {
    const res = await cg.get<PoolsResponse>(
      `/onchain/networks/${SOLANA}/dexes/${PUMP_CURVE_DEX}/pools`,
      { sort: "h24_tx_count_desc", page: 1 },
      60,
    );
    pools = res.data
      .filter((p) => stripNetwork(p.relationships.quote_token.data.id) === WSOL)
      .slice(0, o.poolCount ?? 5)
      .map((p) => ({
        address: p.attributes.address,
        mint: stripNetwork(p.relationships.base_token.data.id),
        name: p.attributes.name,
      }));
  }

  const perPool = o.tradesPerPool ?? 8;
  const total = pools.length * perPool;
  let done = 0;
  const checked: CheckedTrade[] = [];
  const skipped: { signature: string; reason: string }[] = [];
  for (const pool of pools) {
    const trades = await poolTrades(cg, pool.address);
    if (trades.length === 0) continue;
    const ats = trades.map((t) => t.at);
    const candles = await poolOhlcv(cg, pool.address, {
      timeframe: "minute",
      from: Math.min(...ats) - 60,
      to: Math.min(Math.max(...ats) + 120, Math.floor(now() / 1000)),
      currency: "token",
      maxPages: 2,
    });
    for (const t of spread(trades, perPool)) {
      const tx = await rpc.getTransaction(t.signature).catch((err: Error) => {
        skipped.push({ signature: t.signature, reason: err.message });
        return null;
      });
      // A transaction can hold several curve trades (bundles): take the one Coingecko recorded.
      const events = tx ? pumpTradeEvents(tx) : [];
      const e =
        events.find(
          (x) =>
            (x.isBuy ? "buy" : "sell") === t.side &&
            Math.abs(x.tokenAmount / 1e6 - t.tokens) <= Math.max(1e-6, t.tokens * 1e-9),
        ) ?? events.find((x) => (x.isBuy ? "buy" : "sell") === t.side);
      if (tx && !e) skipped.push({ signature: t.signature, reason: "No Pump curve trade in it." });
      if (e) {
        if (!pool.mint) pool.mint = e.mint;
        checked.push(
          checkTrade(e, {
            pool: pool.address,
            symbol: pool.name ? (pool.name.split(" / ")[0] ?? null) : null,
            coingecko: t,
            candles,
          }),
        );
      }
      o.onProgress?.(++done, total);
    }
  }

  checked.sort((a, b) => a.at - b.at);
  return {
    format: FILLCHECK_FORMAT,
    builtAt: new Date(now()).toISOString(),
    plan: cg.plan,
    rpcHost: rpc.host,
    pools,
    trades: checked,
    skipped,
    summary: summarizeFillCheck(checked),
    calls: { coingecko: cg.calls().filter((c) => !c.cached).length, rpc: rpc.calls() },
    attribution: `${ATTRIBUTION.onchain.text} (${ATTRIBUTION.onchain.href})`,
  };
}
