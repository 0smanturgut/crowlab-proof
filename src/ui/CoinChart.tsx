import {
  type CandlestickData,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import { useEffect, useRef } from "react";
import { marketCapSol, PUMP_CURVE } from "../engine/curve";
import type { Trade } from "../engine/simulate";
import type { CoinHistory, SolUsd } from "../engine/types";
import { usd } from "./format";

const css = (el: HTMLElement, name: string, fallback: string) =>
  getComputedStyle(el).getPropertyValue(name).trim() || fallback;

/**
 * A market cap on the axis, one decimal more than the text. The scale pads below the lowest
 * candle, so its ticks can fall under zero; a market cap never does, so those stay blank.
 */
const axisUsd = (v: number) => (v < 0 ? "" : usd(v, 1));

/**
 * The coin's Coingecko candles as USD market cap (price × supply × SOL price), curve and
 * PumpSwap joined, with the simulated buy and sell marked.
 */
export function CoinChart({
  coin,
  trade,
  solUsd,
  until,
}: {
  coin: CoinHistory;
  trade: Trade | null;
  solUsd: SolUsd;
  /** Last candle to show, unix seconds. */
  until: number;
}) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const up = css(el, "--up", "#2fdc95");
    const down = css(el, "--down", "#ff5d6c");
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: css(el, "--muted", "#7a8694"),
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: css(el, "--border", "#171e27") },
        horzLines: { color: css(el, "--border", "#171e27") },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      localization: { priceFormatter: axisUsd },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      wickUpColor: up,
      wickDownColor: down,
      borderVisible: false,
      // One more decimal than the text uses: the axis ticks of a quiet coin sit close together.
      priceFormat: { type: "custom", formatter: axisUsd, minMove: 0.01 },
    });
    const supply = marketCapSol(1, PUMP_CURVE);
    const seen = new Set<number>();
    const data: CandlestickData<Time>[] = coin.series
      .flatMap((s) => s.candles)
      .filter((c) => c.t <= until && !seen.has(c.t) && seen.add(c.t))
      .sort((a, b) => a.t - b.t)
      .map((c) => {
        const k = supply * solUsd(c.t);
        return { time: c.t as Time, open: c.o * k, high: c.h * k, low: c.l * k, close: c.c * k };
      });
    series.setData(data);

    if (trade) {
      const markers: SeriesMarker<Time>[] = [
        {
          time: trade.signalCandle.t as Time,
          position: "belowBar",
          color: css(el, "--accent", "#6ef2c0"),
          shape: "arrowUp",
          text: "Buy",
        },
      ];
      if (trade.exitCandle)
        markers.push({
          time: trade.exitCandle.t as Time,
          position: "aboveBar",
          color: trade.pnlSol >= 0 ? up : down,
          shape: "arrowDown",
          // No trades after this candle: the sell happened later, at this candle's last price.
          text:
            trade.exitAt > trade.exitCandle.t + 60
              ? `Sell at ${new Date(trade.exitAt * 1000).toISOString().slice(11, 16)} (last price)`
              : "Sell",
        });
      createSeriesMarkers(series, markers);
    }
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [coin, trade, solUsd, until]);

  return <div className="pf-chart" ref={box} />;
}
