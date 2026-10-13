import type { Bar, Quote } from "@/lib/market-data/types";
import type { MomentumScoreInput } from "./momentum-score";
import type { TradeCandidateSignal } from "./trade-candidate-markers";
import { calculateChartAtr14 } from "./chart-entry-volatility";
import { ema as emaForRegime } from "./continuation-gate";

/**
 * Callers supply completed, chronological bars; this contract has no clock or
 * interval metadata with which to independently establish candle completion.
 * Features use only bars at/before the signal. A matching trigger bar's close
 * anchors ATR% and trend for every strength, so quote drift is not momentum.
 * Without that bar, quote.price is the fallback reference. The executable
 * quote remains separate for spread; price-chase validation belongs upstream.
 */
export function buildV2ScoreInput(
  signal: TradeCandidateSignal,
  bars: Bar[],
  quote: Quote,
): MomentumScoreInput {
  bars = bars.filter((bar) => bar.time <= signal.time);
  const triggerBar = bars.find((bar) => bar.time === signal.time);
  const referencePrice = triggerBar ? triggerBar.close : quote.price;
  const atrPrice = calculateChartAtr14(bars);
  // Convert price amount to percentage points exactly once at this boundary.
  const percentagePoints = atrPrice !== null && Number.isFinite(atrPrice) && atrPrice > 0 &&
    Number.isFinite(referencePrice) && referencePrice > 0
    ? (atrPrice / referencePrice) * 100
    : null;
  const atrPct = percentagePoints !== null && Number.isFinite(percentagePoints) && percentagePoints > 0
    ? percentagePoints
    : null;

  // Compute EMAs (using continuation-gate's ema function for consistency).
  const closes = bars.map((b) => b.close);
  const ema20 = emaForRegime(closes, 20);
  const ema50 = emaForRegime(closes, 50);

  // RVOL: trigger-prefix latest volume / last <=20-bar average, including
  // the trigger bar in the denominator (unchanged ATR-only experiment policy).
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
  const priceAboveVwap = vwapProxy !== null ? referencePrice > vwapProxy : false;
  const priceAboveEma20 = referencePrice > ema20;
  const ema20AboveEma50 = ema20 > ema50;

  // Trigger candle: bullish if close > open.
  const isBullish = lastBar ? lastBar.close > lastBar.open : false;
  const prevBar = bars.length >= 2 ? bars[bars.length - 2] : null;
  const volumeGreaterThanPrior = lastBar && prevBar ? lastBar.volume > prevBar.volume : null;

  // Structure: all four conditions default to true for now; runner
  // should refine based on actual market structure.
  return {
    atrPct,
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

