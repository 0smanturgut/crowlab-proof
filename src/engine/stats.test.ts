import { describe, expect, it } from "vitest";
import {
  diffInterval,
  MIN_TRADES_FOR_RANGE,
  meanInterval,
  sampleFromMoments,
  sampleOf,
} from "./stats";

describe("meanInterval", () => {
  it("gives no range for too few trades", () => {
    expect(meanInterval([1, 2, 3])).toBeNull();
    expect(meanInterval(Array(MIN_TRADES_FOR_RANGE - 1).fill(5))).toBeNull();
  });

  it("collapses to the value when every trade is the same", () => {
    expect(meanInterval(Array(20).fill(-12.5))).toEqual({ lo: -12.5, hi: -12.5 });
  });

  it("brackets the average, and gives the same range every time", () => {
    const xs = Array.from({ length: 200 }, (_, i) => (i % 10 === 0 ? 400 : -40) + (i % 7));
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const r = meanInterval(xs);
    expect(r).not.toBeNull();
    expect(r?.lo).toBeLessThan(mean);
    expect(r?.hi).toBeGreaterThan(mean);
    expect(meanInterval(xs)).toEqual(r);
    // One big winner in ten: the range leans up, as the shape of the trades says it should.
    expect((r?.hi ?? 0) - mean).toBeGreaterThan(mean - (r?.lo ?? 0));
  });

  it("narrows as the same kind of trades grows", () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? 30 : -30));
    const w = (xs: number[]) => {
      const r = meanInterval(xs);
      return (r?.hi ?? 0) - (r?.lo ?? 0);
    };
    expect(w(make(400))).toBeLessThan(w(make(40)) / 2);
  });
});

describe("samples and the live comparison", () => {
  it("rebuilds the spread from an average square", () => {
    const xs = [-50, -20, 10, 80, -5];
    const a = sampleOf(xs);
    const meanSq = xs.reduce((s, x) => s + x * x, 0) / xs.length;
    const b = sampleFromMoments(xs.length, a.mean, meanSq);
    expect(b.mean).toBeCloseTo(a.mean, 9);
    expect(b.sd).toBeCloseTo(a.sd, 9);
  });

  it("needs enough trades on both sides", () => {
    const big = { n: 100, mean: 0, sd: 10 };
    expect(diffInterval(big, { n: 29, mean: -20, sd: 10 })).toBeNull();
    expect(diffInterval({ n: 29, mean: 0, sd: 10 }, big)).toBeNull();
  });

  it("tells a real gap from noise", () => {
    const before = { n: 400, mean: 13, sd: 60 };
    const clear = diffInterval(before, { n: 100, mean: -20, sd: 40 });
    expect(clear?.hi).toBeLessThan(0);
    const noise = diffInterval(before, { n: 30, mean: 5, sd: 90 });
    expect(noise?.lo).toBeLessThan(0);
    expect(noise?.hi).toBeGreaterThan(0);
  });
});
