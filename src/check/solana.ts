/**
 * The Solana side of the fill check: a small JSON-RPC client for getTransaction, and a decoder for
 * the TradeEvent that Pump's program emits on every curve trade. The event carries the exact
 * amounts, every fee, and the curve's virtual reserves after the trade, so it is the ground truth
 * a simulated fill is checked against. No Solana SDK: the layout comes from Pump's IDL.
 */

export const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
/** Anchor's self-CPI event tag, then the TradeEvent discriminator. */
const EVENT_CPI_TAG = "e445a52e51cb9a1d";
const TRADE_EVENT = "bddb7fd34ee661ee";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_INDEX = new Map([...B58].map((c, i) => [c, BigInt(i)]));

export function decodeBase58(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const v = B58_INDEX.get(c);
    if (v === undefined) throw new Error("Not base58.");
    n = n * 58n + v;
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 255n));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export function encodeBase58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** One curve trade as Pump's program recorded it. Amounts in base units (lamports, raw tokens). */
export interface PumpTradeEvent {
  signature: string;
  slot: number;
  /** Unix seconds (the event's own timestamp). */
  at: number;
  mint: string;
  user: string;
  isBuy: boolean;
  /** SOL into the curve (buy) or out of it (sell), before fees, lamports. */
  solAmount: number;
  /** Tokens out (buy) or in (sell), raw units (6 decimals). */
  tokenAmount: number;
  /** The curve's virtual reserves after this trade. */
  virtualSolAfter: number;
  virtualTokensAfter: number;
  feeBps: number;
  fee: number;
  creatorFeeBps: number;
  creatorFee: number;
  /** Set when the event is new enough to carry it. */
  mayhem: boolean | null;
}

/** The parts of a getTransaction (encoding "json") result the decoder reads. */
export interface RpcTransaction {
  slot: number;
  transaction: { signatures: string[]; message: { accountKeys: string[] } };
  meta: {
    err: unknown;
    loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions?: { instructions: { programIdIndex: number; data: string }[] }[];
  } | null;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Every Pump curve TradeEvent in a transaction, in the order the program emitted them. */
export function pumpTradeEvents(tx: RpcTransaction): PumpTradeEvent[] {
  if (!tx.meta || tx.meta.err) return [];
  const keys = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ];
  const out: PumpTradeEvent[] = [];
  for (const group of tx.meta.innerInstructions ?? [])
    for (const ix of group.instructions) {
      if (keys[ix.programIdIndex] !== PUMP_PROGRAM) continue;
      const d = decodeBase58(ix.data);
      if (d.length < 16 + 217 || hex(d.subarray(0, 16)) !== EVENT_CPI_TAG + TRADE_EVENT) continue;
      const body = d.subarray(16);
      const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const u64 = (o: number) => Number(v.getBigUint64(o, true));
      const key = (o: number) => encodeBase58(body.subarray(o, o + 32));
      // After creator_fee: track_volume, three u64s and a timestamp, the ix_name string, then
      // mayhem_mode (Pump's IDL, read 2 Dec 2026).
      let mayhem: boolean | null = null;
      const nameAt = 250;
      if (body.length >= nameAt + 4) {
        const len = v.getUint32(nameAt, true);
        const at = nameAt + 4 + len;
        if (body.length > at) mayhem = body[at] === 1;
      }
      out.push({
        signature: tx.transaction.signatures[0] as string,
        slot: tx.slot,
        mint: key(0),
        solAmount: u64(32),
        tokenAmount: u64(40),
        isBuy: body[48] === 1,
        user: key(49),
        at: Number(v.getBigInt64(81, true)),
        virtualSolAfter: u64(89),
        virtualTokensAfter: u64(97),
        feeBps: u64(153),
        fee: u64(161),
        creatorFeeBps: u64(201),
        creatorFee: u64(209),
        mayhem,
      });
    }
  return out;
}

export interface SolanaRpc {
  /** Host only, never the full URL: a provider's key can sit in the path or query. */
  host: string;
  getTransaction(signature: string): Promise<RpcTransaction | null>;
  calls(): number;
}

export interface SolanaRpcConfig {
  url?: string;
  fetch?: typeof fetch;
  /** Gap between calls; the public endpoint allows about 4 a second for this method. */
  spacingMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

export function createSolanaRpc(config: SolanaRpcConfig = {}): SolanaRpc {
  const url = config.url ?? PUBLIC_RPC;
  const doFetch = config.fetch ?? fetch;
  const sleep = config.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const spacing = config.spacingMs ?? 300;
  let next = 0;
  let count = 0;
  return {
    host: new URL(url).host,
    calls: () => count,
    async getTransaction(signature) {
      for (let attempt = 0; ; attempt++) {
        const wait = next - Date.now();
        if (wait > 0) await sleep(wait);
        next = Date.now() + spacing;
        count++;
        const res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getTransaction",
            params: [
              signature,
              // Version 1 transactions exist on mainnet (seen 2 Dec 2026); older nodes refuse 1.
              { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" },
            ],
          }),
          signal: AbortSignal.timeout(20_000),
        }).catch(() => null);
        let problem = res ? `HTTP ${res.status}` : "no answer";
        if (res?.ok) {
          const body = (await res.json()) as {
            result?: RpcTransaction | null;
            error?: { message?: string };
          };
          if (!body.error) return body.result ?? null;
          problem = body.error.message ?? "an error";
        }
        if (attempt >= 3) throw new Error(`Solana RPC (${new URL(url).host}) answered ${problem}.`);
        await sleep(1000 * 2 ** attempt);
      }
    },
  };
}
