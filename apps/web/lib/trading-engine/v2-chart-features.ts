import type { Bar, Quote } from "@/lib/market-data/types";
import type { MomentumScoreInput } from "./momentum-score";
import type { TradeCandidateSignal } from "./trade-candidate-markers";
import { calculateChartAtr14 } from "./chart-entry-volatility";
import { ema as emaForRegime } from "./continuation-gate";

export function buildV2ScoreInput(
  signal: TradeCandidateSignal,
  bars: Bar[],
  quote: Quote,
): MomentumScoreInput {
  const atrPct = calculateChartAtr14(bars) ?? 0;
  // Preserve the original runner's fractional ATR input, including its
  // inherited mismatch with computeMomentumScore's percentage-point thresholds.
  const atrPctFrac = atrPct > 0 ? atrPct / quote.price : 0;

  // Compute EMAs (using continuation-gate's ema function for consistency).
  const closes = bars.map((b) => b.close);
  const ema20 = emaForRegime(closes, 20);
  const ema50 = emaForRegime(closes, 50);

  // RVOL: a simple approximation — current 5-min bar volume vs average.
  const recentVolumes = bars.slice(-20).map((b) => b.volume);
  const avgVol = recentVolumes.length > 0
    ? recentVolumes.reduce((s, v) => s + v, 0) / recentVolumes.length
    : 0;
  const lastBar = bars[bars.length - 1];
  const rvol = avgVol > 0 && lastBar ? lastBar.volume / avgVol : 0;

  // Close location in bar.
  const closeLocation = lastBar && lastBar.high > lastBar.low
    ? (lastBar.close - lastBar.low) / (lastBar.high - lastBar.low)
    : 0;

  // Determine trend components.
  // VWAP is approximated as a session running average (proxy).
  const vwapProxy = computeSessionVwap(bars);
  const priceAboveVwap = vwapProxy !== null ? quote.price > vwapProxy : false;
  const priceAboveEma20 = quote.price > ema20;
  const ema20AboveEma50 = ema20 > ema50;

  // Trigger candle: bullish if close > open.
  const isBullish = lastBar ? lastBar.close > lastBar.open : false;
  const prevBar = bars.length >= 2 ? bars[bars.length - 2] : null;
  const volumeGreaterThanPrior = lastBar && prevBar ? lastBar.volume > prevBar.volume : null;

  // Structure: all four conditions default to true for now; runner
  // should refine based on actual market structure.
  return {
    atrPct: atrPctFrac,
    rvol,
    trend: {
      priceAboveVwap,
      priceAboveEma20,
      ema20AboveEma50,
      vwapReclaimTrigger: signal.id === "vwap_reclaim",
    },
    structure: {
      clearReferenceLevel: true,
      levelRespectedByPriorBars: true,
      structuralStopFitsAtrLimits: true,
      sufficientHeadroom: true,
    },
    triggerCandle: {
      closeLocationValue: closeLocation,
      isBullish,
      closesBeyondRequiredLevel: true,
      volumeGreaterThanPrior,
    },
    execution: {
      spreadBps: quote.askPrice && quote.bidPrice && quote.askPrice > 0
        ? ((quote.askPrice - quote.bidPrice) / quote.askPrice) * 10_000
        : 8,
      orderNotionalPctOfFiveMinBarVolume: 0.4,  // 0.4% default
    },
  };
}

function computeSessionVwap(bars: Bar[]): number | null {
  if (bars.length === 0) return null;
  let sumPv = 0;
  let sumV = 0;
  for (const bar of bars) {
    const typical = (bar.high + bar.low + bar.close) / 3;
    sumPv += typical * bar.volume;
    sumV += bar.volume;
  }
  return sumV > 0 ? sumPv / sumV : null;
}

