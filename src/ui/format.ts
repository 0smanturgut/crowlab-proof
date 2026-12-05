/** Number formats for the Proof page. Pure, so they can be tested. */

const MINUS = "−";

/** A sign in front, unless the shown number rounds to zero ("0%", never "−0%"). */
export const signed = (text: string, v: number) =>
  !/[1-9]/.test(text)
    ? text
    : v > 0
      ? `+${text}`
      : v < 0
        ? `${MINUS}${text.replace("-", "")}`
        : text;

export const pct = (v: number, digits = 1) => signed(`${Math.abs(v).toFixed(digits)}%`, v);
export const plainPct = (v: number, digits = 1) => `${v.toFixed(digits)}%`;
export const sol = (v: number, digits = 3) => signed(`${Math.abs(v).toFixed(digits)} SOL`, v);
export const plainSol = (v: number, digits = 3) => `${v.toFixed(digits)} SOL`;
export const int = (v: number) => v.toLocaleString("en-US");

/**
 * `part` of `whole` as a whole percent, except where rounding would claim all or none: 4,077 of
 * 4,089 is "99.7%", not "100%", and 1 of 400 is "0.3%", not "0%".
 */
export function share(part: number, whole: number): string {
  const p = (part / whole) * 100;
  const shown = Math.round(p);
  if (shown === 100 && part < whole) return `${Math.min(Math.floor(p * 10) / 10, 99.9)}%`;
  if (shown === 0 && part > 0) return `${Math.max(Math.ceil(p * 10) / 10, 0.1)}%`;
  return `${shown}%`;
}

/** 1st, 2nd, 3rd, 11th, 464th */
export function ordinal(n: number): string {
  const tail =
    n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return `${int(n)}${tail}`;
}

/** $6.2k, $1.4M */
/** Dollars, short. `extra` adds decimals, for chart axes whose ticks sit close together. */
export function usd(v: number, extra = 0): string {
  const a = Math.abs(v);
  const s =
    a >= 1e9
      ? `${(a / 1e9).toFixed(2 + extra)}B`
      : a >= 1e6
        ? `${(a / 1e6).toFixed(2 + extra)}M`
        : a >= 1e3
          ? `${(a / 1e3).toFixed(1 + extra)}k`
          : a.toFixed(extra);
  return `${v < 0 ? MINUS : ""}$${s}`;
}

const SUB = "₀₁₂₃₄₅₆₇₈₉";

/** Tiny prices with the zeros counted: 0.00000002812 → 0.0₇2812 */
export function tinyPrice(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 0.001) return v.toPrecision(4);
  const zeros = Math.floor(-Math.log10(v));
  const digits = Math.round(v * 10 ** (zeros + 4))
    .toString()
    .slice(0, 4);
  const sub = String(zeros)
    .split("")
    .map((d) => SUB[Number(d)])
    .join("");
  return `0.0${sub}${digits}`;
}

/** 2026-11-28 14:05 UTC */
export const utc = (unixS: number) =>
  `${new Date(unixS * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC`;

export const minutes = (m: number) =>
  m < 60
    ? `${Math.round(m)} min`
    : m < 2880
      ? `${(m / 60).toFixed(1)} h`
      : `${(m / 1440).toFixed(1)} d`;

export const shortMint = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
