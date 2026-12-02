import { type Strategy, strategyProblems } from "../engine/strategy";

/**
 * A rule in a link: `#rule=<base64url JSON>`. The same link opens the test on crowlab.ai, where
 * the rule can be armed as live orders. Nothing but the rule is in it.
 */

const toBase64Url = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export const encodeStrategy = (s: Strategy) => toBase64Url(JSON.stringify(s));

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The rule in a link, or null when the link holds no valid rule. */
export function decodeStrategy(encoded: string): Strategy | null {
  try {
    const s = JSON.parse(fromBase64Url(encoded)) as unknown;
    if (!isObject(s) || !isObject(s.entry) || !isObject(s.exit) || !isObject(s.size)) return null;
    const numbersOnly = (o: Record<string, unknown>, allow: string[] = []) =>
      Object.entries(o).every(
        ([k, v]) => allow.includes(k) || (typeof v === "number" && Number.isFinite(v)),
      );
    if (!numbersOnly(s.entry, ["venue"]) || !numbersOnly(s.exit) || !numbersOnly(s.size, ["mode"]))
      return null;
    if (s.entry.venue !== undefined && !["curve", "amm", "any"].includes(String(s.entry.venue)))
      return null;
    if (s.size.mode !== "fixed" && s.size.mode !== "maxImpact") return null;
    const strategy = { ...s, name: String(s.name ?? "Shared rule").slice(0, 80) } as Strategy;
    return strategyProblems(strategy).length ? null : strategy;
  } catch {
    return null;
  }
}

export function strategyFromHash(hash: string): Strategy | null {
  const m = /(?:^#|&)rule=([A-Za-z0-9_-]+)/.exec(hash);
  return m ? decodeStrategy(m[1] as string) : null;
}

export const ruleLink = (base: string, s: Strategy) => `${base}#rule=${encodeStrategy(s)}`;
