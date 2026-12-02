import { decodeBase58 } from "../check/solana";
import type { EntryRule, ExitRule, SizeRule, Strategy } from "../engine/strategy";
import { strategyProblems } from "../engine/strategy";

/**
 * A rule committed on Solana before its results exist.
 *
 * The rule's canonical JSON is hashed (SHA-256), and the hash goes into a Memo instruction signed
 * by the author's wallet. The transaction's block time fixes when the rule was known. Every day
 * that starts after it is out of sample: the rule could not have been tuned on it. Anyone can
 * recompute the hash from the rule and read the memo from the transaction.
 */

export const COMMIT_PREFIX = "crowlab-proof:1:";
/** SPL Memo v2, and v1, which some wallets still use. */
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const MEMO_PROGRAM_V1 = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
/** A rule's canonical JSON may not be longer than this. */
export const MAX_RULE_BYTES = 2048;
export const MAX_NAME_LENGTH = 60;

const ENTRY_KEYS: (keyof EntryRule)[] = [
  "minAgeMin",
  "maxAgeMin",
  "minMarketCapUsd",
  "maxMarketCapUsd",
  "minProgressPct",
  "maxProgressPct",
  "minVolumeUsd",
  "volumeWindowMin",
  "minChangePct",
  "changeWindowMin",
  "maxDeployerPriorLaunches",
  "venue",
];
const EXIT_KEYS: (keyof ExitRule)[] = [
  "stopLossPct",
  "takeProfitPct",
  "trailingStopPct",
  "maxHoldMin",
];
const VENUES = new Set(["curve", "amm", "any"]);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * Only the fields the engine reads, with finite numbers: a link or a request can carry anything,
 * and what is committed must be exactly what is tested. Throws when the rule is not usable.
 */
export function normalizeRule(input: unknown): Strategy {
  const s = (input ?? {}) as Partial<Strategy>;
  const name = typeof s.name === "string" ? s.name.replace(/\s+/g, " ").trim() : "";
  if (!name) throw new Error("Give the rule a name.");
  if (name.length > MAX_NAME_LENGTH)
    throw new Error(`The name may be ${MAX_NAME_LENGTH} characters at most.`);
  const entry: EntryRule = {};
  const e = (s.entry ?? {}) as Record<string, unknown>;
  for (const k of ENTRY_KEYS) {
    if (k === "venue") {
      if (typeof e.venue === "string" && VENUES.has(e.venue))
        entry.venue = e.venue as EntryRule["venue"];
      continue;
    }
    const v = num(e[k]);
    if (v !== undefined) (entry as Record<string, number>)[k] = v;
  }
  const exit: ExitRule = {};
  const x = (s.exit ?? {}) as Record<string, unknown>;
  for (const k of EXIT_KEYS) {
    const v = num(x[k]);
    if (v !== undefined) exit[k] = v;
  }
  const z = (s.size ?? {}) as Record<string, unknown>;
  let size: SizeRule;
  if (z.mode === "maxImpact")
    size = { mode: "maxImpact", impactPct: num(z.impactPct) ?? 0, maxSol: num(z.maxSol) ?? 0 };
  else size = { mode: "fixed", sol: num(z.sol) ?? 0 };
  const rule: Strategy = { name, entry, exit, size };
  const problems = strategyProblems(rule);
  if (problems.length) throw new Error(problems[0]);
  if (new TextEncoder().encode(canonicalJson(rule)).length > MAX_RULE_BYTES)
    throw new Error("The rule is too long.");
  return rule;
}

/** JSON with keys sorted at every level and no spaces: one text per rule. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** SHA-256 of the rule's canonical JSON, hex. */
export async function ruleHash(rule: Strategy): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(rule));
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export const commitMemo = (hash: string) => `${COMMIT_PREFIX}${hash}`;

/** The hash in a memo, or null when the memo is not a commitment. */
export function parseCommitMemo(text: string): string | null {
  if (!text.startsWith(COMMIT_PREFIX)) return null;
  const h = text.slice(COMMIT_PREFIX.length);
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
}

/** The parts of a getTransaction (encoding "json") result a commitment check reads. */
export interface MemoTransaction {
  slot: number;
  blockTime?: number | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: string[];
      instructions: { programIdIndex: number; accounts?: number[]; data: string }[];
    };
  };
  meta: { err: unknown } | null;
}

export interface Commitment {
  hash: string;
  signature: string;
  /** The fee payer: the wallet that signed the commitment. */
  signer: string;
  slot: number;
  /** Unix seconds; null when the node did not report it. */
  blockTime: number | null;
}

/**
 * The commitment in a confirmed transaction: a top-level memo that is a commitment, in a
 * transaction that did not fail. Null otherwise. A transaction with two commitment memos is
 * ambiguous and counts as none.
 */
export function commitmentFromTransaction(tx: MemoTransaction): Commitment | null {
  if (!tx.meta || tx.meta.err) return null;
  const keys = tx.transaction.message.accountKeys;
  const hashes: string[] = [];
  for (const ix of tx.transaction.message.instructions) {
    const program = keys[ix.programIdIndex];
    if (program !== MEMO_PROGRAM && program !== MEMO_PROGRAM_V1) continue;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
        decodeBase58(ix.data),
      );
    } catch {
      continue;
    }
    const h = parseCommitMemo(text);
    if (h) hashes.push(h);
  }
  if (hashes.length !== 1) return null;
  return {
    hash: hashes[0] as string,
    signature: tx.transaction.signatures[0] as string,
    signer: keys[0] as string,
    slot: tx.slot,
    blockTime: tx.blockTime ?? null,
  };
}

/** Checks a transaction commits exactly this rule. Throws with the reason when it does not. */
export async function verifyCommitment(tx: MemoTransaction, rule: Strategy): Promise<Commitment> {
  const c = commitmentFromTransaction(tx);
  if (!c) throw new Error("The transaction holds no CrowLab Proof commitment, or it failed.");
  const expected = await ruleHash(rule);
  if (c.hash !== expected) throw new Error("The transaction commits a different rule.");
  return c;
}
