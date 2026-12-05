import { describe, expect, it } from "vitest";
import type { Strategy } from "../engine/strategy";
import { pct, share, sol, tinyPrice, usd } from "./format";
import { decodeStrategy, encodeStrategy, ruleLink, strategyFromHash } from "./share";
import { type DatasetSource, mergedSource, PRESETS } from "./source";

const rule: Strategy = {
  name: "Ünïcode rule ✓",
  entry: { maxAgeMin: 30, venue: "curve", minVolumeUsd: 3000 },
  exit: { stopLossPct: 35, takeProfitPct: 100 },
  size: { mode: "fixed", sol: 0.5 },
};

describe("rule links", () => {
  it("round-trips a rule through a link, unicode names included", () => {
    const link = ruleLink("https://crowlab.ai/proof", rule);
    expect(link).toMatch(/^https:\/\/crowlab\.ai\/proof#rule=[A-Za-z0-9_-]+$/);
    expect(strategyFromHash(link.slice(link.indexOf("#")))).toEqual(rule);
  });

  it("refuses links that are not a valid rule", () => {
    const enc = (v: unknown) => encodeStrategy(v as Strategy);
    expect(decodeStrategy("%%%")).toBeNull();
    expect(decodeStrategy(enc({ ...rule, exit: {} }))).toBeNull(); // no exit
    expect(decodeStrategy(enc({ ...rule, entry: { maxAgeMin: "30" } }))).toBeNull();
    expect(decodeStrategy(enc({ ...rule, entry: { venue: "moon" } }))).toBeNull();
    expect(decodeStrategy(enc({ ...rule, size: { mode: "all-in" } }))).toBeNull();
    expect(decodeStrategy(enc({ ...rule, name: "x".repeat(200) }))?.name).toHaveLength(80);
    expect(strategyFromHash("#other=1")).toBeNull();
  });

  it("ships example rules that pass their own checks", () => {
    expect(PRESETS).toHaveLength(3);
    for (const p of PRESETS) expect(decodeStrategy(encodeStrategy(p))).toEqual(p);
  });
});

describe("formats", () => {
  it("writes signs, tiny prices and dollar amounts the way the page shows them", () => {
    expect(pct(12.345)).toBe("+12.3%");
    expect(pct(-5)).toBe("−5.0%");
    expect(sol(-0.1234)).toBe("−0.123 SOL");
    // A number that rounds to zero carries no sign.
    expect(pct(-0.3, 0)).toBe("0%");
    expect(sol(0.0002)).toBe("0.000 SOL");
    expect(pct(0.06)).toBe("+0.1%");
    expect(tinyPrice(0.00000002812)).toBe("0.0₇2812");
    expect(tinyPrice(0.5)).toBe("0.5000");
    expect(usd(6234)).toBe("$6.2k");
    expect(usd(1_450_000)).toBe("$1.45M");
  });

  it("merges dataset sources and skips one that cannot be reached", async () => {
    const info = (id: string) => ({
      id,
      label: id,
      coins: 1,
      window: { from: "a", to: "b" },
      builtAt: "c",
    });
    const loaded: string[] = [];
    const ok: DatasetSource = {
      list: async () => [info("x.json")],
      load: async (id) => {
        loaded.push(id);
        return {} as never;
      },
    };
    const down: DatasetSource = {
      list: async () => {
        throw new Error("offline");
      },
      load: async () => {
        throw new Error("offline");
      },
      status: async () => ({ building: null }),
    };
    const merged = mergedSource([
      { name: "local", suffix: " · data/", source: ok },
      { name: "crowlab", source: down },
    ]);
    expect(await merged.list()).toEqual([{ ...info("local:x.json"), label: "x.json · data/" }]);
    await merged.load("local:x.json");
    expect(loaded).toEqual(["x.json"]);
    await expect(merged.load("other:x.json")).rejects.toThrow("No such dataset");
    expect(await merged.status?.()).toEqual({ building: null });
  });
});

describe("a share of coins", () => {
  it("never rounds to all or none when it is not", () => {
    expect(share(4077, 4089)).toBe("99.7%");
    expect(share(4089, 4089)).toBe("100%");
    expect(share(9999, 10000)).toBe("99.9%");
    expect(share(1, 400)).toBe("0.3%");
    expect(share(1, 100000)).toBe("0.1%");
    expect(share(0, 400)).toBe("0%");
    expect(share(55, 100)).toBe("55%");
  });
});
