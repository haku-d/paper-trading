import { type AnalysisInterval, type AnalyzeStockResponse, type EntryPlannerInput } from "@/lib/validations/analysis";
import { type Bar, type NewsItem, type Quote } from "@/lib/market-data/types";
import {
  DEFAULT_TRADING_PROFILE,
  resolveRuntimeTradingProfileSnapshot,
  type RuntimeTradingProfileSnapshot,
} from "./trading-profile";
import { detectCandlestickPatterns, type CandlePatternSignal } from "./candlestick-patterns";
import { getXtseSession, isXtseEntryWindowOpen } from "./xtse-calendar";

export type ScannerName = "momentum" | "breakout_candidate";
export type SetupName =
  | "breakout"
  | "breakout_retest"
  | "vwap_reclaim"
  | "pullback_in_trend"
  | "range_break_compression";

export interface ScannerHit {
  scanner: ScannerName;
  passed: boolean;
  reasons: string[];
  evidence: Record<string, number | boolean | string | null>;
}

export interface SetupSignal {
  setup: SetupName;
  state: "triggered" | "watching" | "invalidated";
  reasons: string[];
  evidence: Record<string, number | boolean | string | null>;
}

export interface CandlestickPatternEvidence {
  signals: CandlePatternSignal[];
  latestBullishPattern: string | null;
  latestBearishPattern: string | null;
  latestBullishContinuationPattern: string | null;
  latestBearishContinuationPattern: string | null;
  confirmedBullishCount: number;
  bullishContinuationCount: number;
  bearishWarningCount: number;
  bearishContinuationWarningCount: number;
}

export interface RulesBasedAnalysisInput {
  symbol: string;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  news: NewsItem[];
  interval?: AnalysisInterval;
  mandateInterval?: AnalysisInterval;
  planner?: EntryPlannerInput;
  now?: Date;
  hardGateContext?: HardGateContext;
  tradingProfile?: RuntimeTradingProfileSnapshot;
}

export interface HardGateContext {
  hasDuplicateSignal?: boolean;
  hasOpenPosition?: boolean;
  hasActivePlanOrEntry?: boolean;
  isInCooldown?: boolean;
  isSandboxAccount?: boolean;
}

export const QUALITY_REJECTION_REASONS = {
  mandateUniverseEligibilityFailed: "Symbol no longer passes mandate/universe eligibility checks",
  dataStaleMissingOrContradictory: "Quote/bar/reference data is stale, missing, or contradictory",
  duplicateSignal: "Duplicate signal already exists for this symbol, bar, and strategy version",
  openPositionExists: "Symbol already has an open position",
  activeEntryOrPlanExists: "Symbol already has an active entry order or plan",
  signalCooldownActive: "Symbol is still inside the post-signal cooldown window",
  noTriggeredSetup: "No setup is fully triggered",
  noScannerPassed: "No scanner passed",
  scoreUnavailable: "Score is unavailable until a setup triggers",
  scoreBelowThreshold: "Score is below the configured passing threshold",
  spreadUnavailable: "Current spread is unavailable for hard-gate validation",
  spreadTooWide: "Current spread is above the configured maximum",
  entryWindowClosed: "Entry window is closed",
  plannerContextMissing: "No planner context was provided for reward/risk hard-gate validation",
  atr14UnavailableForStopDistance: "ATR14 is unavailable for stop-distance hard-gate validation",
  plannerRewardRiskInvalid: "Planner reward/risk values are invalid",
  rewardRiskBelow2R: "Planned reward to structural risk is below the configured minimum",
  rewardCentsBelowMinimum: "Planned reward in cents is below the configured minimum",
  stopCentsBelowMinimum: "Planned stop distance in cents is below the configured minimum",
  stopDistanceOutsideAtrRange: "Stop distance is outside the configured ATR range",
  entryChaseExceedsAtrLimit: "Proposed entry chase exceeds the configured ATR limit",
  resistanceHeadroomBelow2R: "Nearest resistance prevents the target from reaching the configured reward/risk minimum",
} as const;

export interface DataQualityDecision {
  passed: boolean;
  reasons: string[];
  evidence: Record<string, number | boolean | string>;
}

export interface MandateDecision {
  passed: boolean;
  reasons: string[];
  evidence: Record<string, number | boolean | string>;
}

export interface ScoreFactor {
  name: string;
  score: number;
  max: number;
  reasons: string[];
}

export interface ScoreCard {
  total: number;
  max: 100;
  factors: ScoreFactor[];
}

export interface QualityDecision {
  passed: boolean;
  rejectedReasons: string[];
  scoreCard: ScoreCard | null;
}

export interface RulesBasedDecisionEvidence {
  mandate: MandateDecision | null;
  dataQuality: DataQualityDecision | null;
  scannerHits: ScannerHit[];
  setupSignals: SetupSignal[];
  candlePatterns?: CandlestickPatternEvidence;
  quality: QualityDecision | null;
}

export interface RulesBasedAnalysisResult {
  analysis: AnalyzeStockResponse;
  decisionEvidence: RulesBasedDecisionEvidence;
}

export interface EarlyEntryOverrideDecision {
  allowed: boolean;
  reason: string | null;
  riskMultiplier: number;
}

export function evaluateEarlyEntryOverride(evidence: RulesBasedDecisionEvidence | null | undefined, profileInput?: RuntimeTradingProfileSnapshot): EarlyEntryOverrideDecision {
  const profile = resolveRuntimeTradingProfileSnapshot(profileInput);
  const config = profile.quality.earlyEntry;
  const triggeredSetups = evidence?.setupSignals.filter((signal) => signal.state === "triggered").map((signal) => signal.setup) ?? [];
  const scannerPassed = evidence?.scannerHits.filter((hit) => hit.passed).map((hit) => hit.scanner) ?? [];
  const rejectedReasons = evidence?.quality?.rejectedReasons ?? [];
  const score = evidence?.quality?.scoreCard?.total;
  const allowedRejectReasons = new Set<string>([
    QUALITY_REJECTION_REASONS.noScannerPassed,
    QUALITY_REJECTION_REASONS.scoreBelowThreshold,
    QUALITY_REJECTION_REASONS.plannerContextMissing,
  ]);
  const allowedSetups = new Set<SetupName>(config?.allowedSetups ?? []);

  const allowed = Boolean(
    config?.enabled &&
    triggeredSetups.some((setup) => allowedSetups.has(setup)) &&
    typeof score === "number" &&
    score >= profile.quality.minScore - config.maxScoreShortfall &&
    (!config.requireAnyScannerPassed || scannerPassed.length > 0) &&
    rejectedReasons.length > 0 &&
    rejectedReasons.every((reason) => allowedRejectReasons.has(reason)),
  );

  return {
    allowed,
    reason: allowed ? `Early-entry override passed within ${config?.maxScoreShortfall ?? 0} score points of threshold` : null,
    riskMultiplier: allowed ? config?.riskMultiplier ?? 1 : 1,
  };
}

export interface TechnicalFeatures {
  latest: Bar;
  previous: Bar | null;
  vwap: number;
  ema20: number;
  ema50: number;
  atr14: number | null;
  volumeSma20: number | null;
  rvol: number | null;
  dailyChangePercent: number;
  /**
   * Gap between today's open and the prior regular-session close, in percent.
   * Positive = gapped up overnight, negative = gapped down. Null when prior
   * close is missing or non-positive.
   */
  gapPercent: number | null;
  /**
   * In-session (open-to-current) change in percent. Captures intraday
   * momentum independent of any overnight gap. Null when today's open is
   * missing or non-positive.
   */
  sessionChangePercent: number | null;
  increasingVolume: boolean;
  priorHigh: number;
  priorLow: number;
  recentResistance: number;
  recentSupport: number;
  openingRangeHigh: number;
  openingRangeLow: number;
  priorSessionHigh: number | null;
  priorSessionLow: number | null;
  compressionPercent: number | null;
  higherLow: boolean;
}

function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function ema(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const multiplier = 2 / (period + 1);
  const seed = average(values.slice(0, period)) ?? values[0];
  return values.slice(period).reduce((current, value) => value * multiplier + current * (1 - multiplier), seed);
}

function calculateAtr14(bars: Bar[]): number | null {
  if (bars.length < 15) return null;

  const trueRanges = bars.slice(1).map((bar, index) => {
    const previousClose = bars[index].close;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previousClose),
      Math.abs(bar.low - previousClose),
    );
  });

  return average(trueRanges.slice(-14));
}

export function deriveDefaultEntryPlanner(bars: Bar[], quote: Quote, profileInput?: RuntimeTradingProfileSnapshot): EntryPlannerInput | undefined {
  const latest = bars.at(-1);
  const currentPrice = quote.price > 0 ? quote.price : latest?.close;
  if (!currentPrice || currentPrice <= 0 || bars.length < 15) return undefined;

  const profile = resolveRuntimeTradingProfileSnapshot(profileInput);
  const atr14 = calculateAtr14(bars);
  const atr = atr14 ?? currentPrice * 0.02;
  const entryPrice = currentPrice;
  const risk = Math.max(atr, currentPrice * profile.quality.minStopBps / 10_000);
  const stopLossPrice = Math.max(0.01, entryPrice - risk);
  const rewardRiskRatio = Math.max(2, profile.quality.minRewardRisk);
  const targetPrice = entryPrice + risk * rewardRiskRatio;

  return {
    direction: "long",
    entryPrice,
    stopLossPrice,
    targetPrice,
    riskRewardRatio: rewardRiskRatio,
    targetProfitPercent: ((targetPrice - entryPrice) / entryPrice) * 100,
    maxLossPercent: ((entryPrice - stopLossPrice) / entryPrice) * 100,
  };
}

function calculateVwap(bars: Bar[]): number {
  let volumeTotal = 0;
  let weightedTotal = 0;

  for (const bar of bars) {
    const typicalPrice = (bar.high + bar.low + bar.close) / 3;
    weightedTotal += typicalPrice * bar.volume;
    volumeTotal += bar.volume;
  }

  return volumeTotal > 0 ? weightedTotal / volumeTotal : bars[bars.length - 1]?.close ?? 0;
}

function getRecentRange(bars: Bar[], lookback: number, excludeLatest = true): Bar[] {
  const end = excludeLatest ? -1 : undefined;
  return bars.slice(Math.max(0, bars.length - lookback - (excludeLatest ? 1 : 0)), end);
}

export function getTorontoSessionDate(timestampSeconds: number | Date): string {
  const date = timestampSeconds instanceof Date ? timestampSeconds : new Date(timestampSeconds * 1000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function getPriorSessionLevels(bars: Bar[]): { high: number | null; low: number | null } {
  const latest = bars.at(-1);
  if (!latest) return { high: null, low: null };

  const latestSession = getTorontoSessionDate(latest.time);
  const previousSessionBars = bars.filter((bar) => getTorontoSessionDate(bar.time) < latestSession);
  if (previousSessionBars.length === 0) return { high: null, low: null };

  const priorSession = getTorontoSessionDate(previousSessionBars[previousSessionBars.length - 1].time);
  const priorBars = previousSessionBars.filter((bar) => getTorontoSessionDate(bar.time) === priorSession);

  return {
    high: Math.max(...priorBars.map((bar) => bar.high)),
    low: Math.min(...priorBars.map((bar) => bar.low)),
  };
}

export function calculateTechnicalFeatures(bars: Bar[], quote: Quote): TechnicalFeatures | null {
  if (bars.length === 0) return null;

  const latest = bars[bars.length - 1];
  const previous = bars.length > 1 ? bars[bars.length - 2] : null;
  const closes = bars.map((bar) => bar.close);
  const volumes = bars.map((bar) => bar.volume);
  const recentPriorBars = getRecentRange(bars, 20);
  const openingRange = bars.slice(0, Math.min(6, bars.length));
  const compressionRange = getRecentRange(bars, 8, false);
  const recentLows = getRecentRange(bars, 6);
  const olderLows = bars.slice(Math.max(0, bars.length - 12), Math.max(0, bars.length - 6));
  const volumeSma20 = average(volumes.slice(Math.max(0, volumes.length - 21), -1));
  const latestVolumeAverage = volumeSma20 ?? average(volumes.slice(0, -1));
  const recentRangeHigh = Math.max(...compressionRange.map((bar) => bar.high));
  const recentRangeLow = Math.min(...compressionRange.map((bar) => bar.low));
  const priorSessionLevels = getPriorSessionLevels(bars);

  return {
    latest,
    previous,
    vwap: calculateVwap(bars),
    ema20: ema(closes, Math.min(20, closes.length)),
    ema50: ema(closes, Math.min(50, closes.length)),
    atr14: calculateAtr14(bars),
    volumeSma20,
    rvol: latestVolumeAverage && latestVolumeAverage > 0 ? latest.volume / latestVolumeAverage : null,
    dailyChangePercent: quote.previousClose > 0 ? ((quote.price - quote.previousClose) / quote.previousClose) * 100 : quote.changePercent,
    gapPercent: quote.previousClose > 0 ? ((quote.open - quote.previousClose) / quote.previousClose) * 100 : null,
    sessionChangePercent: quote.open > 0 ? ((quote.price - quote.open) / quote.open) * 100 : null,
    increasingVolume: previous ? latest.volume > previous.volume : false,
    priorHigh: Math.max(...recentPriorBars.map((bar) => bar.high), previous?.high ?? latest.high),
    priorLow: Math.min(...recentPriorBars.map((bar) => bar.low), previous?.low ?? latest.low),
    recentResistance: Math.max(...recentPriorBars.map((bar) => bar.high), latest.high),
    recentSupport: Math.min(...recentPriorBars.map((bar) => bar.low), latest.low),
    openingRangeHigh: Math.max(...openingRange.map((bar) => bar.high)),
    openingRangeLow: Math.min(...openingRange.map((bar) => bar.low)),
    priorSessionHigh: priorSessionLevels.high,
    priorSessionLow: priorSessionLevels.low,
    compressionPercent: recentRangeLow > 0 ? ((recentRangeHigh - recentRangeLow) / recentRangeLow) * 100 : null,
    higherLow:
      recentLows.length > 0 && olderLows.length > 0
        ? Math.min(...recentLows.map((bar) => bar.low)) > Math.min(...olderLows.map((bar) => bar.low))
        : false,
  };
}

function passFailReason(passed: boolean, passText: string, failText: string): string {
  return passed ? passText : failText;
}

function thresholdReason(value: number | null, threshold: number, metricName: string): string {
  return value === null
    ? `${metricName} is unavailable`
    : `${metricName} ${round(value, 2)} is below ${threshold}`;
}

function increasingVolumeReason(latestVolume: number, previousVolume: number | null): string {
  return previousVolume === null
    ? "Previous bar volume is unavailable for comparison"
    : `Latest volume ${formatCompactNumber(latestVolume)} is not above previous volume ${formatCompactNumber(previousVolume)}`;
}

function getNearestLevelAbove(levels: Array<number | null | undefined>, price: number): number | null {
  const validLevels = levels
    .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value) && value > price + 0.005)
    .sort((left, right) => left - right);

  return validLevels[0] ?? null;
}

function getResistanceCandidates(features: TechnicalFeatures, quote?: Quote): Array<number | null | undefined> {
  return [features.priorSessionHigh, features.recentResistance, features.openingRangeHigh, quote?.fiftyTwoWeekHigh];
}

function getNearestResistanceHeadroomPercent(features: TechnicalFeatures, quote?: Quote): number | null {
  const resistance = getNearestLevelAbove(getResistanceCandidates(features, quote), features.latest.close);
  return resistance ? ((resistance - features.latest.close) / features.latest.close) * 100 : null;
}

function percentToRatio(percent: number): number {
  return percent / 100;
}

function formatCompactNumber(value: number): string {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1_000 && value % 1_000 === 0) return `${value / 1_000}K`;
  return String(value);
}

export function runMomentumScanner(features: TechnicalFeatures, quote: Quote, profile: RuntimeTradingProfileSnapshot = DEFAULT_TRADING_PROFILE): ScannerHit {
  const threshold = profile.scanners.momentum;
  const rvolPass = features.rvol !== null && features.rvol >= threshold.minRvol;
  const aboveVwapAndEma = features.latest.close > features.vwap && features.latest.close > features.ema20;
  const emaStacked = features.ema20 > features.ema50;
  // Gate on intraday (open-to-current) momentum, not on the vs-prev-close rollup.
  // This lets a stock that gapped down overnight but is reclaiming through the
  // session still pass the scanner when its session move clears the threshold.
  const sessionChangePass = features.sessionChangePercent !== null && features.sessionChangePercent > threshold.minDailyChangePct;
  const volumePass = features.increasingVolume;
  const liquidEnough = quote.volume >= threshold.minQuoteVolumeShares;

  return {
    scanner: "momentum",
    passed: rvolPass && aboveVwapAndEma && emaStacked && sessionChangePass && volumePass && liquidEnough,
    reasons: [
      passFailReason(rvolPass, `RVOL is at least ${threshold.minRvol}`, thresholdReason(features.rvol, threshold.minRvol, "RVOL")),
      passFailReason(aboveVwapAndEma, "Price is above VWAP and EMA20", "Price is not above both VWAP and EMA20"),
      passFailReason(emaStacked, "EMA20 is above EMA50", "EMA20 is not above EMA50"),
      passFailReason(
        sessionChangePass,
        `Session change is above +${threshold.minDailyChangePct}%`,
        sessionChangeReason(features.sessionChangePercent, threshold.minDailyChangePct),
      ),
      passFailReason(volumePass, "Latest volume is increasing", increasingVolumeReason(features.latest.volume, features.previous?.volume ?? null)),
      passFailReason(liquidEnough, "Quote volume passes liquidity recheck", "Quote volume is below liquidity recheck"),
    ],
    evidence: {
      rvol: round(features.rvol ?? 0, 2),
      close: round(features.latest.close),
      open: round(quote.open),
      previousClose: round(quote.previousClose),
      vwap: round(features.vwap),
      ema20: round(features.ema20),
      ema50: round(features.ema50),
      dailyChangePercent: round(features.dailyChangePercent, 2),
      gapPercent: features.gapPercent === null ? null : round(features.gapPercent, 2),
      sessionChangePercent: features.sessionChangePercent === null ? null : round(features.sessionChangePercent, 2),
      latestVolume: features.latest.volume,
      previousVolume: features.previous?.volume ?? 0,
      quoteVolume: quote.volume,
      minRvol: threshold.minRvol,
      minSessionChangePercent: threshold.minDailyChangePct,
      minQuoteVolumeShares: threshold.minQuoteVolumeShares,
    },
  };
}

function sessionChangeReason(value: number | null, threshold: number): string {
  if (value === null) return "Session change is unavailable (today's open is missing)";
  return `Session change ${round(value, 2)}% is not above +${threshold}%`;
}

export function runBreakoutCandidateScanner(features: TechnicalFeatures, quote: Quote, profile: RuntimeTradingProfileSnapshot = DEFAULT_TRADING_PROFILE): ScannerHit {
  const threshold = profile.scanners.breakoutCandidate;
  const atr = features.atr14 ?? features.latest.close * 0.02;
  const resistanceLevel = features.priorSessionHigh ?? features.recentResistance;
  const nearResistance = resistanceLevel > 0 && features.latest.close >= resistanceLevel - atr * threshold.resistanceAtrTolerance;
  const headroom = getNearestResistanceHeadroomPercent(features, quote) ?? threshold.minHeadroomPct + 1;
  const hasHeadroom = headroom >= threshold.minHeadroomPct;
  const aboveVwap = features.latest.close > features.vwap;
  const higherLow = features.higherLow;
  const volumeConstructive = features.rvol !== null && features.rvol >= threshold.minRvol;
  const tradableRange = atr > 0 && atr / features.latest.close <= percentToRatio(threshold.maxAtrClosePct);

  return {
    scanner: "breakout_candidate",
    passed: nearResistance && hasHeadroom && aboveVwap && higherLow && volumeConstructive && tradableRange,
    reasons: [
      passFailReason(nearResistance, "Price is near recent resistance", "Price is not near recent resistance"),
      passFailReason(hasHeadroom, "Next-level headroom is at least 2%", "Next-level headroom is below 2%"),
      passFailReason(aboveVwap, "Price is above VWAP", "Price is below VWAP"),
      passFailReason(higherLow, "Recent lows are rising", "Recent lows are not rising"),
      passFailReason(volumeConstructive, "Volume is constructive", thresholdReason(features.rvol, threshold.minRvol, "RVOL")),
      passFailReason(tradableRange, "ATR is inside tradable range", "ATR is too wide for this MVP scanner"),
    ],
    evidence: {
      close: round(features.latest.close),
      recentResistance: round(resistanceLevel),
      atr14: round(atr),
      headroomPercent: round(headroom, 2),
      minHeadroomPercent: threshold.minHeadroomPct,
      vwap: round(features.vwap),
      rvol: round(features.rvol ?? 0, 2),
      minRvol: threshold.minRvol,
      higherLow,
    },
  };
}

function buildCandlestickPatternEvidence(bars: Bar[]): CandlestickPatternEvidence {
  const signals = detectCandlestickPatterns(bars);
  const latestTime = bars.at(-1)?.time ?? null;
  const actionableBullish = signals.filter((signal) => signal.direction === "bullish" && signal.role === "entry" && signal.strength !== "watch");
  const bullishContinuations = actionableBullish.filter((signal) => signal.family === "continuation");
  const bearishWarnings = signals.filter((signal) => signal.direction === "bearish" && (signal.role === "exit" || signal.role === "warning"));
  const bearishContinuationWarnings = bearishWarnings.filter((signal) => signal.family === "continuation");
  const isLatestPattern = (signal: CandlePatternSignal) => latestTime !== null && (signal.time === latestTime || signal.confirmationTime === latestTime);
  const latestBullish = actionableBullish.findLast(isLatestPattern) ?? null;
  const latestBearish = bearishWarnings.findLast(isLatestPattern) ?? null;
  const latestBullishContinuation = bullishContinuations.findLast(isLatestPattern) ?? null;
  const latestBearishContinuation = bearishContinuationWarnings.findLast(isLatestPattern) ?? null;

  return {
    signals,
    latestBullishPattern: latestBullish?.label ?? null,
    latestBearishPattern: latestBearish?.label ?? null,
    latestBullishContinuationPattern: latestBullishContinuation?.label ?? null,
    latestBearishContinuationPattern: latestBearishContinuation?.label ?? null,
    confirmedBullishCount: actionableBullish.length,
    bullishContinuationCount: bullishContinuations.length,
    bearishWarningCount: bearishWarnings.length,
    bearishContinuationWarningCount: bearishContinuationWarnings.length,
  };
}

function latestBullishPatternSupport(candlePatterns?: CandlestickPatternEvidence): CandlePatternSignal | null {
  if (!candlePatterns?.latestBullishPattern) return null;

  const latestTime = candlePatterns.signals.at(-1)?.time;
  return candlePatterns.signals.findLast(
    (signal) =>
      signal.time === latestTime &&
      signal.direction === "bullish" &&
      signal.role === "entry" &&
      signal.strength !== "watch",
  ) ?? null;
}

function addCandlePatternSupport(signal: SetupSignal, pattern: CandlePatternSignal | null): SetupSignal {
  if (!pattern || !["pullback_in_trend", "vwap_reclaim", "breakout_retest"].includes(signal.setup)) {
    return signal;
  }

  return {
    ...signal,
    reasons: [...signal.reasons, `${pattern.label} adds bullish ${pattern.family} confirmation but does not trigger the setup by itself`],
    evidence: {
      ...signal.evidence,
      candlePattern: pattern.label,
      candlePatternFamily: pattern.family,
      candlePatternStrength: pattern.strength,
      candlePatternConfidence: pattern.confidence,
    },
  };
}

export function detectSetups(features: TechnicalFeatures, profile: RuntimeTradingProfileSnapshot = DEFAULT_TRADING_PROFILE, candlePatterns?: CandlestickPatternEvidence): SetupSignal[] {
  const latest = features.latest;
  const previous = features.previous;
  const atr = features.atr14 ?? latest.close * 0.02;
  const bullishCandle = latest.close > latest.open;
  const strongClose = latest.high > latest.low && (latest.close - latest.low) / (latest.high - latest.low) >= profile.setups.breakout.minCloseLocation;
  const brokePriorHigh = latest.close > features.priorHigh;
  const crossedVwap = Boolean(previous && previous.close <= features.vwap && latest.close > features.vwap);
  const nearEma20 = Math.abs(latest.low - features.ema20) <= atr * profile.setups.pullbackInTrend.emaAtrTolerance;
  const compression = features.compressionPercent !== null && features.compressionPercent <= profile.setups.rangeBreakCompression.maxCompressionPct;

  const bullishPattern = latestBullishPatternSupport(candlePatterns);
  const signals: SetupSignal[] = [
    {
      setup: "breakout",
      state: brokePriorHigh && bullishCandle && strongClose ? "triggered" : latest.close >= features.priorHigh - atr * 0.3 ? "watching" : "invalidated",
      reasons: [
        brokePriorHigh ? "Close broke above prior range high" : "Close has not broken prior range high",
        bullishCandle ? "Candle closed green" : "Candle did not close green",
        strongClose ? "Candle closed in the upper range" : "Candle did not close in the upper range",
      ],
      evidence: { close: round(latest.close), priorHigh: round(features.priorHigh), atr14: round(atr) },
    },
    {
      setup: "breakout_retest",
      state:
        Math.abs(latest.low - features.priorHigh) <= atr * profile.setups.breakoutRetest.retestAtrTolerance &&
        latest.close > features.priorHigh &&
        bullishCandle
          ? "triggered"
          : latest.close > features.priorHigh
            ? "watching"
            : "invalidated",
      reasons: ["Looks for support confirmation at the prior breakout level after price clears resistance"],
      evidence: { low: round(latest.low), close: round(latest.close), retestLevel: round(features.priorHigh) },
    },
    {
      setup: "vwap_reclaim",
      state: crossedVwap && bullishCandle ? "triggered" : latest.close > features.vwap ? "watching" : "invalidated",
      reasons: [crossedVwap ? "Price reclaimed VWAP from below" : "Price has not reclaimed VWAP from below"],
      evidence: { close: round(latest.close), previousClose: round(previous?.close ?? latest.close), vwap: round(features.vwap) },
    },
    {
      setup: "pullback_in_trend",
      state:
        features.ema20 > features.ema50 && nearEma20 && latest.close > features.ema20 && bullishCandle
          ? "triggered"
          : features.ema20 > features.ema50 && latest.close > features.ema50
            ? "watching"
            : "invalidated",
      reasons: ["Looks for a bullish hold near EMA20 while EMA20 remains above EMA50"],
      evidence: { close: round(latest.close), ema20: round(features.ema20), ema50: round(features.ema50), low: round(latest.low) },
    },
    {
      setup: "range_break_compression",
      state: compression && latest.close > features.openingRangeHigh ? "triggered" : compression ? "watching" : "invalidated",
      reasons: [compression ? "Recent range is compressed" : "Recent range is not compressed"],
      evidence: {
        close: round(latest.close),
        openingRangeHigh: round(features.openingRangeHigh),
        compressionPercent: round(features.compressionPercent ?? 0, 2),
      },
    },
  ];

  return signals.map((signal) => addCandlePatternSupport(signal, bullishPattern));
}

function getIntervalMs(interval: AnalysisInterval | undefined): number {
  switch (interval) {
    case "1m": return 60 * 1000;
    case "2m": return 2 * 60 * 1000;
    case "5m": return 5 * 60 * 1000;
    case "15m": return 15 * 60 * 1000;
    case "30m": return 30 * 60 * 1000;
    case "60m":
    case "1h": return 60 * 60 * 1000;
    case "90m": return 90 * 60 * 1000;
    case "1d": return 24 * 60 * 60 * 1000;
    case "5d": return 5 * 24 * 60 * 60 * 1000;
    case "1wk": return 7 * 24 * 60 * 60 * 1000;
    case "1mo": return 30 * 24 * 60 * 60 * 1000;
    case "3mo": return 90 * 24 * 60 * 60 * 1000;
    default: return 5 * 60 * 1000;
  }
}

function isIntradayAnalysisInterval(interval: AnalysisInterval | undefined): boolean {
  return interval === undefined || ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h"].includes(interval);
}

function isValidBar(bar: Bar): boolean {
  return [bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)
    && bar.open > 0
    && bar.high > 0
    && bar.low > 0
    && bar.close > 0
    && bar.volume >= 0
    && bar.high >= Math.max(bar.open, bar.close, bar.low)
    && bar.low <= Math.min(bar.open, bar.close, bar.high);
}

export function evaluateDataQuality(input: RulesBasedAnalysisInput, features: TechnicalFeatures | null): DataQualityDecision {
  const profile = resolveRuntimeTradingProfileSnapshot(input.tradingProfile);
  const now = input.now ?? new Date();
  const backtest = (input as { backtest?: boolean }).backtest === true;
  const quoteTime = Date.parse(input.quote.updatedAt);
  const latestBarTime = features ? features.latest.time * 1000 : NaN;
  const quoteAgeMs = Number.isFinite(quoteTime) ? now.getTime() - quoteTime : Number.POSITIVE_INFINITY;
  const barAgeMs = Number.isFinite(latestBarTime) ? now.getTime() - latestBarTime : Number.POSITIVE_INFINITY;
  const maxBarAgeMs = getIntervalMs(input.interval) * profile.dataQuality.barStaleMultiplier;
  const orderedBars = input.bars.every((bar, index, bars) => index === 0 || bar.time > bars[index - 1].time);
  const validBars = input.bars.length > 0 && input.bars.every(isValidBar);
  const quoteValid = [input.quote.price, input.quote.previousClose, input.quote.volume].every(Number.isFinite)
    && input.quote.price > 0
    && input.quote.previousClose > 0
    && input.quote.volume >= 0;
  const quoteFresh = quoteAgeMs >= 0 && quoteAgeMs <= profile.dataQuality.maxQuoteAgeMs;
  const barFresh = barAgeMs >= 0 && barAgeMs <= maxBarAgeMs;
  // For backtests we skip the open-market check entirely: the historical bars
  // cover a real trading session, but the wall-clock now may be after hours.
  const marketOpen = backtest ? true : getXtseSession(now).isOpen;
  const quoteNearLatestClose = features
    ? Math.abs(input.quote.price - features.latest.close) / features.latest.close <= percentToRatio(profile.dataQuality.maxQuoteLatestCloseDivergencePct)
    : false;

  return {
    passed: quoteValid && validBars && orderedBars && quoteFresh && barFresh && marketOpen && quoteNearLatestClose,
    reasons: [
      passFailReason(quoteValid, "Quote fields are valid", "Quote fields are missing or invalid"),
      passFailReason(validBars, "Bar OHLCV fields are valid", "Bar history is missing or contains invalid OHLCV data"),
      passFailReason(orderedBars, "Bars are strictly time-ordered", "Bars are not strictly time-ordered"),
      passFailReason(quoteFresh, "Quote timestamp is fresh", "Quote timestamp is stale or invalid"),
      passFailReason(barFresh, "Latest bar timestamp is fresh for the interval", "Latest bar timestamp is stale or invalid for the interval"),
      passFailReason(marketOpen, "XTSE session is open", "XTSE session is closed"),
      passFailReason(quoteNearLatestClose, "Quote price is consistent with latest close", "Quote price is contradictory to latest close"),
    ],
    evidence: {
      quoteAgeSeconds: Number.isFinite(quoteAgeMs) ? round(quoteAgeMs / 1000, 0) : "invalid",
      barAgeSeconds: Number.isFinite(barAgeMs) ? round(barAgeMs / 1000, 0) : "invalid",
      maxBarAgeSeconds: round(maxBarAgeMs / 1000, 0),
      marketState: input.quote.marketState,
      quotePrice: round(input.quote.price),
      latestClose: features ? round(features.latest.close) : 0,
      bars: input.bars.length,
      profileVersionId: profile.profileVersionId,
    },
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const midpoint = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[midpoint - 1] + sorted[midpoint]) / 2 : sorted[midpoint];
}

function isTsxSymbol(symbol: string): boolean {
  return symbol.toUpperCase().endsWith(".TO");
}

function isVentureExchange(quote: Quote): boolean {
  const exchangeText = `${quote.exchange} ${quote.exchangeName}`.toUpperCase();
  return exchangeText.includes("TSXV") || exchangeText.includes("VENTURE") || exchangeText.includes("TSX-V");
}

function isCommonShareInstrument(quote: Quote): boolean {
  const type = quote.instrumentType?.trim().toUpperCase();
  if (!type) return true;
  return ["EQUITY", "COMMON_STOCK", "COMMON SHARE", "COMMON_SHARES"].includes(type);
}

export function evaluateMandateEligibility(input: RulesBasedAnalysisInput): MandateDecision {
  const profile = resolveRuntimeTradingProfileSnapshot(input.tradingProfile);
  const dailyBars = input.dailyBars ?? [];
  const last20DailyBars = dailyBars.slice(-profile.mandate.requiredDailyBars);
  const adv20 = average(last20DailyBars.map((bar) => bar.volume));
  const medianDollarVolume = median(last20DailyBars.map((bar) => bar.close * bar.volume));
  const xtseOnly = isTsxSymbol(input.symbol) && !isVentureExchange(input.quote);
  const commonShare = isCommonShareInstrument(input.quote);
  const cadOnly = input.quote.currency === "CAD";
  const longOnly = !input.planner || input.planner.direction === "long";
  const mandateInterval = input.mandateInterval ?? input.interval;
  const intradayOnly = isIntradayAnalysisInterval(mandateInterval);
  const priceInRange = input.quote.price >= profile.mandate.minPriceCad && input.quote.price <= profile.mandate.maxPriceCad;
  const hasDailyHistory = last20DailyBars.length >= profile.mandate.requiredDailyBars;
  const advPass = adv20 !== null && adv20 >= profile.mandate.minAdv20Shares;
  const dollarVolumePass = medianDollarVolume !== null && medianDollarVolume >= profile.mandate.minMedianDollarVolumeCad;

  return {
    passed: xtseOnly && commonShare && cadOnly && longOnly && intradayOnly && priceInRange && hasDailyHistory && advPass && dollarVolumePass,
    reasons: [
      passFailReason(xtseOnly, "Symbol is XTSE/TSX eligible and not TSXV", "Symbol is not confirmed XTSE/TSX-only or appears to be TSXV"),
      passFailReason(commonShare, "Instrument is a common share/equity", "Instrument is not a common share/equity"),
      passFailReason(cadOnly, "Currency is CAD", "Currency is not CAD"),
      passFailReason(longOnly, "Planner direction is long-only", "Short planner direction is not allowed by mandate"),
      passFailReason(intradayOnly, "Analysis interval is intraday", "Daily interval is not allowed for intraday mandate decisions"),
      passFailReason(priceInRange, `Price is within CAD ${profile.mandate.minPriceCad}–${profile.mandate.maxPriceCad} mandate range`, `Price is outside CAD ${profile.mandate.minPriceCad}–${profile.mandate.maxPriceCad} mandate range`),
      passFailReason(hasDailyHistory, `At least ${profile.mandate.requiredDailyBars} daily bars are available`, `Fewer than ${profile.mandate.requiredDailyBars} daily bars are available for liquidity checks`),
      passFailReason(advPass, `ADV${profile.mandate.requiredDailyBars} is at least ${formatCompactNumber(profile.mandate.minAdv20Shares)} shares`, `ADV${profile.mandate.requiredDailyBars} is below ${formatCompactNumber(profile.mandate.minAdv20Shares)} shares or unavailable`),
      passFailReason(dollarVolumePass, `Median dollar volume is at least CAD ${formatCompactNumber(profile.mandate.minMedianDollarVolumeCad)}`, `Median dollar volume is below CAD ${formatCompactNumber(profile.mandate.minMedianDollarVolumeCad)} or unavailable`),
    ],
    evidence: {
      symbol: input.symbol,
      currency: input.quote.currency,
      exchange: input.quote.exchange || input.quote.exchangeName || "unknown",
      instrumentType: input.quote.instrumentType ?? "unknown",
      price: round(input.quote.price),
      dailyBars: dailyBars.length,
      adv20: round(adv20 ?? 0, 0),
      medianDollarVolume: round(medianDollarVolume ?? 0, 0),
      interval: mandateInterval ?? "5m",
      profileVersionId: profile.profileVersionId,
      minPriceCad: profile.mandate.minPriceCad,
      maxPriceCad: profile.mandate.maxPriceCad,
      minAdvShares: profile.mandate.minAdv20Shares,
      minMedianDollarVolumeCad: profile.mandate.minMedianDollarVolumeCad,
    },
  };
}

function boundedScore(score: number, max: number): number {
  return Math.max(0, Math.min(max, round(score, 0)));
}

export function scoreTriggeredSetup(features: TechnicalFeatures, scannerHits: ScannerHit[], setupSignals: SetupSignal[], profile: RuntimeTradingProfileSnapshot = DEFAULT_TRADING_PROFILE, candlePatterns?: CandlestickPatternEvidence): ScoreCard | null {
  const triggered = setupSignals.filter((signal) => signal.state === "triggered");
  if (triggered.length === 0) return null;

  const atrPercent = features.atr14 ? features.atr14 / features.latest.close : 0.02;
  const closeLocation = features.latest.high > features.latest.low
    ? (features.latest.close - features.latest.low) / (features.latest.high - features.latest.low)
    : 0;
  const resistanceHeadroomPercent = getNearestResistanceHeadroomPercent(features) ?? 2;
  const bullishPattern = latestBullishPatternSupport(candlePatterns);
  const candlePatternScore = bullishPattern
    ? bullishPattern.strength === "strong" ? 5 : 3
    : 0;

  const factors: ScoreFactor[] = [
    {
      name: "Trend alignment",
      max: 15,
      score: boundedScore(
        (features.latest.close > features.vwap ? 5 : 0)
        + (features.latest.close > features.ema20 ? 5 : 0)
        + (features.ema20 > features.ema50 ? 5 : 0),
        15,
      ),
      reasons: ["Scores close versus VWAP/EMA20 and EMA20 versus EMA50."],
    },
    {
      name: "Volume confirmation",
      max: 20,
      score: boundedScore((features.rvol ? Math.min(features.rvol / profile.scanners.momentum.minRvol, 1) * 14 : 0) + (features.increasingVolume ? 6 : 0), 20),
      reasons: ["Scores latest RVOL and whether volume increased on the trigger bar."],
    },
    {
      name: "Level quality",
      max: 20,
      score: boundedScore(triggered.length * 5 + (features.higherLow ? 5 : 0) + (features.latest.close > features.openingRangeHigh ? 5 : 0) + (features.priorSessionHigh && features.latest.close > features.priorSessionHigh ? 5 : 0), 20),
      reasons: ["Scores triggered setup count, higher-low structure, opening-range clearance, and prior-session high clearance."],
    },
    {
      name: "Trigger quality",
      max: 15,
      score: boundedScore(closeLocation * 8 + (features.latest.close > features.priorHigh ? 4 : 0) + candlePatternScore, 15),
      reasons: [
        bullishPattern
          ? `Scores close location, prior-high breakout confirmation, and ${bullishPattern.label} ${bullishPattern.family} candle confirmation.`
          : "Scores close location and prior-high breakout confirmation.",
      ],
    },
    {
      name: "Liquidity/executability",
      max: 10,
      score: boundedScore((features.volumeSma20 && features.volumeSma20 >= profile.quality.minBarVolumeSma ? 5 : 0) + (atrPercent <= percentToRatio(profile.quality.maxAtrClosePct) ? 5 : 0), 10),
      reasons: ["Scores bar liquidity proxy and whether ATR is not excessively wide."],
    },
    {
      name: "Reward structure",
      max: 15,
      score: boundedScore(Math.min(resistanceHeadroomPercent / 4, 1) * 15, 15),
      reasons: [`Scores available headroom before nearby resistance (${round(resistanceHeadroomPercent, 2)}%).`],
    },
    {
      name: "Market regime",
      max: 5,
      score: 3,
      reasons: ["Uses a neutral placeholder until the approved TSX market proxy is available."],
    },
  ];

  return {
    total: factors.reduce((sum, factor) => sum + factor.score, 0),
    max: 100,
    factors,
  };
}

function getSpreadBps(quote: Quote): number | null {
  if (quote.bidPrice == null || quote.askPrice == null) return null;
  if (!Number.isFinite(quote.bidPrice) || !Number.isFinite(quote.askPrice)) return null;
  if (quote.bidPrice <= 0 || quote.askPrice <= 0 || quote.askPrice < quote.bidPrice) return null;

  const midpoint = (quote.bidPrice + quote.askPrice) / 2;
  return midpoint > 0 ? ((quote.askPrice - quote.bidPrice) / midpoint) * 10_000 : null;
}

function isEntryWindowOpen(now: Date, profile: RuntimeTradingProfileSnapshot = DEFAULT_TRADING_PROFILE, backtest = false): boolean {
  if (backtest) return true;
  return isXtseEntryWindowOpen(
    { now: () => now },
    {
      entryStartMinutes: profile.session.entryStartMinutes,
      entryEndMinutes: profile.session.entryEndMinutes,
      closeCutoffMinutes: profile.session.closeCutoffMinutes,
    },
  );
}

function inputAllowsMissingSandboxSpread(profile: RuntimeTradingProfileSnapshot, quote: Quote, hardGateContext?: HardGateContext): boolean {
  return Boolean(hardGateContext?.isSandboxAccount)
    && profile.dataQuality.allowMissingSpreadInSandbox
    && quote.bidPrice == null
    && quote.askPrice == null;
}

function evaluatePlannerQuality(planner: EntryPlannerInput | undefined, features: TechnicalFeatures, quote: Quote, now: Date, profile: RuntimeTradingProfileSnapshot = DEFAULT_TRADING_PROFILE, hardGateContext?: HardGateContext, backtest = false): string[] {
  const reasons: string[] = [];
  const spreadBps = getSpreadBps(quote);

  const maySkipMissingSpread = inputAllowsMissingSandboxSpread(profile, quote, hardGateContext);
  if (spreadBps === null && !maySkipMissingSpread) reasons.push(QUALITY_REJECTION_REASONS.spreadUnavailable);
  else if (spreadBps !== null && spreadBps > profile.quality.maxCurrentSpreadBps) reasons.push(QUALITY_REJECTION_REASONS.spreadTooWide);

  if (!isEntryWindowOpen(now, profile, backtest)) reasons.push(QUALITY_REJECTION_REASONS.entryWindowClosed);
  if (!planner) return [...reasons, QUALITY_REJECTION_REASONS.plannerContextMissing];
  if (!features.atr14 || features.atr14 <= 0) return [...reasons, QUALITY_REJECTION_REASONS.atr14UnavailableForStopDistance];

  const reward = planner.direction === "long"
    ? planner.targetPrice - planner.entryPrice
    : planner.entryPrice - planner.targetPrice;
  const risk = planner.direction === "long"
    ? planner.entryPrice - planner.stopLossPrice
    : planner.stopLossPrice - planner.entryPrice;
  const stopAtrMultiple = risk / features.atr14;
  const chaseAtrMultiple = Math.abs(planner.entryPrice - features.latest.close) / features.atr14;
  const resistanceHeadroom = quote.fiftyTwoWeekHigh && quote.fiftyTwoWeekHigh > planner.entryPrice
    ? quote.fiftyTwoWeekHigh - planner.entryPrice
    : Number.POSITIVE_INFINITY;

  if (risk <= 0 || reward <= 0) reasons.push(QUALITY_REJECTION_REASONS.plannerRewardRiskInvalid);
  if (risk > 0 && reward / risk < profile.quality.minRewardRisk) reasons.push(QUALITY_REJECTION_REASONS.rewardRiskBelow2R);
  // Absolute bps minimums (relative to entry) reject minimum-tick brackets that satisfy the
  // ratio gate but are too tight to be tradeable (e.g. 1-tick risk on a $7 stock at tickSize=0.01).
  if (risk > 0 && reward + 1e-9 < planner.entryPrice * profile.quality.minRewardBps / 10_000) reasons.push(QUALITY_REJECTION_REASONS.rewardCentsBelowMinimum);
  if (risk > 0 && risk + 1e-9 < planner.entryPrice * profile.quality.minStopBps / 10_000) reasons.push(QUALITY_REJECTION_REASONS.stopCentsBelowMinimum);
  if (stopAtrMultiple < profile.quality.minStopAtrMultiple || stopAtrMultiple > profile.quality.maxStopAtrMultiple) reasons.push(QUALITY_REJECTION_REASONS.stopDistanceOutsideAtrRange);
  if (chaseAtrMultiple > profile.quality.maxEntryChaseAtr) reasons.push(QUALITY_REJECTION_REASONS.entryChaseExceedsAtrLimit);
  if (Number.isFinite(resistanceHeadroom) && resistanceHeadroom < risk * profile.quality.minResistanceRewardRisk) reasons.push(QUALITY_REJECTION_REASONS.resistanceHeadroomBelow2R);

  return reasons;
}

export function evaluateQualityGate(input: RulesBasedAnalysisInput, features: TechnicalFeatures, dataQuality: DataQualityDecision, mandate: MandateDecision, scannerHits: ScannerHit[], setupSignals: SetupSignal[], candlePatterns?: CandlestickPatternEvidence): QualityDecision {
  const profile = resolveRuntimeTradingProfileSnapshot(input.tradingProfile);
  const scoreCard = scoreTriggeredSetup(features, scannerHits, setupSignals, profile, candlePatterns);
  const rejectedReasons: string[] = [];

  if (!mandate.passed) rejectedReasons.push(QUALITY_REJECTION_REASONS.mandateUniverseEligibilityFailed);
  if (!dataQuality.passed) rejectedReasons.push(QUALITY_REJECTION_REASONS.dataStaleMissingOrContradictory);
  if (input.hardGateContext?.hasDuplicateSignal) rejectedReasons.push(QUALITY_REJECTION_REASONS.duplicateSignal);
  if (input.hardGateContext?.hasOpenPosition) rejectedReasons.push(QUALITY_REJECTION_REASONS.openPositionExists);
  if (input.hardGateContext?.hasActivePlanOrEntry) rejectedReasons.push(QUALITY_REJECTION_REASONS.activeEntryOrPlanExists);
  if (input.hardGateContext?.isInCooldown) rejectedReasons.push(QUALITY_REJECTION_REASONS.signalCooldownActive);
  if (setupSignals.every((signal) => signal.state !== "triggered")) rejectedReasons.push(QUALITY_REJECTION_REASONS.noTriggeredSetup);
  if (!scannerHits.some((hit) => hit.passed)) rejectedReasons.push(QUALITY_REJECTION_REASONS.noScannerPassed);
  if (!scoreCard) rejectedReasons.push(QUALITY_REJECTION_REASONS.scoreUnavailable);
  if (scoreCard && scoreCard.total < profile.quality.minScore) rejectedReasons.push(QUALITY_REJECTION_REASONS.scoreBelowThreshold);
  rejectedReasons.push(...evaluatePlannerQuality(input.planner, features, input.quote, input.now ?? new Date(), profile, input.hardGateContext, Boolean((input as { backtest?: boolean }).backtest)));

  return {
    passed: rejectedReasons.length === 0,
    rejectedReasons,
    scoreCard,
  };
}

function hasConstructiveWatchState(scannerHits: ScannerHit[], setupSignals: SetupSignal[]): boolean {
  const passedScanners = scannerHits.filter((hit) => hit.passed).length;
  const triggeredSetups = setupSignals.filter((signal) => signal.state === "triggered").length;
  const watchingSetups = setupSignals.filter((signal) => signal.state === "watching").length;

  return passedScanners > 0 || triggeredSetups > 0 || watchingSetups >= 2;
}

function hasUsableQuote(dataQuality: DataQualityDecision): boolean {
  return !dataQuality.reasons.includes("Quote timestamp is stale or invalid")
    && !dataQuality.reasons.includes("Quote fields are missing or invalid")
    && !dataQuality.reasons.includes("Quote price is contradictory to latest close");
}

function chooseRecommendation(scannerHits: ScannerHit[], setupSignals: SetupSignal[], dataQuality: DataQualityDecision, mandate: MandateDecision, quality: QualityDecision): AnalyzeStockResponse["recommendation"] {
  if (!mandate.passed) return "neutral";
  if (quality.passed) return "bullish";
  if (hasConstructiveWatchState(scannerHits, setupSignals) && hasUsableQuote(dataQuality)) return "watch";
  return "neutral";
}

function chooseConfidence(scannerHits: ScannerHit[], setupSignals: SetupSignal[], features: TechnicalFeatures, dataQuality: DataQualityDecision, mandate: MandateDecision, quality: QualityDecision): AnalyzeStockResponse["confidence"] {
  if (!mandate.passed || !dataQuality.passed) return "low";
  if (quality.passed && quality.scoreCard && quality.scoreCard.total >= 80) return "high";

  const score = scannerHits.filter((hit) => hit.passed).length * 2 + setupSignals.filter((signal) => signal.state === "triggered").length;
  if (score >= 2 && features.atr14 !== null && features.rvol !== null) return "medium";
  return "low";
}

function formatSetupName(setup: SetupName): string {
  return setup.replaceAll("_", " ");
}

function getSetupPhaseSummary(setupSignals: SetupSignal[], quality: QualityDecision): string | null {
  const rangeCompression = setupSignals.find((signal) => signal.setup === "range_break_compression");
  const breakout = setupSignals.find((signal) => signal.setup === "breakout");

  if (!quality.passed && rangeCompression?.state === "triggered" && breakout?.state !== "triggered") {
    return "WATCH — bullish compression, awaiting breakout confirmation.";
  }

  return null;
}

function buildNewsSummary(news: NewsItem[]): string[] {
  if (news.length === 0) return ["No recent news headlines were included in this rules-based analysis."];
  return news.slice(0, 3).map((item) => `${item.publisher}: ${item.title}`);
}

function normalizeKeyLevels(levels: Array<number | null | undefined>): number[] {
  const validLevels = levels.filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value) && value > 0);
  return validLevels
    .filter((value, index, values) => values.findIndex((candidate) => Math.abs(candidate - value) < 0.01) === index)
    .map((value) => round(value))
    .sort((left, right) => left - right);
}

function normalizeSupportLevels(levels: Array<number | null | undefined>, close: number): number[] {
  return normalizeKeyLevels(levels.filter((level) => level !== null && level !== undefined && level < close - 0.005));
}

function normalizeResistanceLevels(levels: Array<number | null | undefined>, close: number): number[] {
  return normalizeKeyLevels(levels.filter((level) => level !== null && level !== undefined && level > close + 0.005));
}

export function generateRulesBasedStockAnalysisWithEvidence(input: RulesBasedAnalysisInput): RulesBasedAnalysisResult {
  const profile = resolveRuntimeTradingProfileSnapshot(input.tradingProfile);
  const features = calculateTechnicalFeatures(input.bars, input.quote);
  const generatedAt = (input.now ?? new Date()).toISOString();

  if (!features) {
    return {
      analysis: {
        symbol: input.symbol,
        generatedAt,
        recommendation: "neutral",
        confidence: "low",
        summary: `${input.symbol} cannot be evaluated because no bar history was available.`,
        technicalSetup: ["No scanner decision was produced without historical bars."],
        newsSummary: buildNewsSummary(input.news),
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: ["Wait for validated market data before planning an entry."],
        riskManagement: ["Fail closed when required market data is missing."],
        warnings: ["Rules-based analysis is educational and does not place orders."],
        disclaimer: "Educational analysis only, not financial advice.",
      },
      decisionEvidence: {
        mandate: null,
        dataQuality: null,
        scannerHits: [],
        setupSignals: [],
        candlePatterns: undefined,
        quality: null,
      },
    };
  }

  const mandate = evaluateMandateEligibility({ ...input, tradingProfile: profile });
  const dataQuality = evaluateDataQuality({ ...input, tradingProfile: profile }, features);
  const scannerHits = [runMomentumScanner(features, input.quote, profile), runBreakoutCandidateScanner(features, input.quote, profile)];
  const candlePatterns = buildCandlestickPatternEvidence(input.bars);
  const setupSignals = detectSetups(features, profile, candlePatterns);
  const quality = evaluateQualityGate(input, features, dataQuality, mandate, scannerHits, setupSignals, candlePatterns);
  const passedScanners = scannerHits.filter((hit) => hit.passed);
  const triggeredSetups = setupSignals.filter((signal) => signal.state === "triggered");
  const recommendation = chooseRecommendation(scannerHits, setupSignals, dataQuality, mandate, quality);
  const confidence = chooseConfidence(scannerHits, setupSignals, features, dataQuality, mandate, quality);

  const phaseSummary = getSetupPhaseSummary(setupSignals, quality);
  const scannerSummary = phaseSummary ?? (passedScanners.length > 0
    ? `Passed ${passedScanners.map((hit) => hit.scanner.replace("_", " ")).join(" and ")} scanner${passedScanners.length > 1 ? "s" : ""}.`
    : "No scanner fully passed; keep the symbol on watch only if context improves.");
  const setupSummary = phaseSummary
    ? "Awaiting breakout confirmation before any entry is considered."
    : triggeredSetups.length > 0
      ? `Triggered setup(s): ${triggeredSetups.map((signal) => formatSetupName(signal.setup)).join(", ")}.`
      : "No setup has triggered yet.";

  const qualitySummary = quality.passed
    ? `Quality gate PASS with score ${quality.scoreCard?.total ?? 0}/100.`
    : `Quality gate REJECT${quality.scoreCard ? ` with score ${quality.scoreCard.total}/100` : ""}: ${quality.rejectedReasons.join("; ")}.`;

  return {
    analysis: {
      symbol: input.symbol,
      generatedAt,
      recommendation,
      confidence,
      summary: `${scannerSummary} ${setupSummary} ${qualitySummary} Close ${round(features.latest.close)} vs VWAP ${round(features.vwap)}, EMA20 ${round(features.ema20)}, EMA50 ${round(features.ema50)}.`,
      technicalSetup: [
      `MANDATE ${mandate.passed ? "PASS" : "FAIL"}: ${mandate.reasons.join("; ")}.`,
      `DATA ${dataQuality.passed ? "PASS" : "FAIL"}: ${dataQuality.reasons.join("; ")}.`,
      ...scannerHits.map((hit) => `${hit.passed ? "PASS" : "FAIL"} ${hit.scanner}: ${hit.reasons.join("; ")}.`),
      ...setupSignals.map((signal) => `${signal.state.toUpperCase()} ${formatSetupName(signal.setup)}: ${signal.reasons.join("; ")}.`),
      ...(candlePatterns.signals.length > 0
        ? [`CANDLE PATTERNS: ${candlePatterns.signals.map((signal) => `${signal.label} ${signal.strength} ${signal.direction} ${signal.family}`).join("; ")}.`]
        : []),
      ...(quality.scoreCard ? quality.scoreCard.factors.map((factor) => `SCORE ${factor.name}: ${factor.score}/${factor.max} — ${factor.reasons.join("; ")}.`) : []),
    ],
      newsSummary: buildNewsSummary(input.news),
      keyLevels: {
        support: normalizeSupportLevels([features.priorSessionLow, features.recentSupport, features.openingRangeLow, features.ema20, features.vwap], features.latest.close),
        resistance: normalizeResistanceLevels(getResistanceCandidates(features, input.quote), features.latest.close),
      },
      entryConsiderations: [
      recommendation === "bullish"
        ? "If trading manually, wait for bar-close confirmation and avoid chasing more than one ATR beyond the trigger."
        : "Wait for a scanner pass plus a triggered setup before considering a manual long entry.",
      input.planner
        ? `${quality.passed ? "Validated planner context" : "Rejected planner context (not an entry signal)"}: ${input.planner.direction} entry ${round(input.planner.entryPrice)}, stop ${round(input.planner.stopLossPrice)}, target ${round(input.planner.targetPrice)}, R:R ${input.planner.riskRewardRatio === null ? "n/a" : round(input.planner.riskRewardRatio, 2)}.`
        : "No entry planner context was provided.",
    ],
      riskManagement: [
        quality.passed ? "Quality gate passed for structural tradability; account-level risk still has not been evaluated." : `Quality gate rejected: ${quality.rejectedReasons.join("; ")}.`,
        features.atr14 ? `ATR14 is ${round(features.atr14)}; use it to check that stop distance is not too tight or too wide.` : "ATR14 is unavailable until at least 15 bars are present.",
        "This analysis is shadow-only: it does not reserve risk, create trade plans, or place orders.",
        "Require at least 2.0R after costs before promoting any setup to a trade plan.",
      ],
      warnings: [
      ...(!mandate.passed ? ["Mandate eligibility failed; do not use this output as a trade decision."] : []),
      ...(!dataQuality.passed ? ["Data quality failed; do not use this output as a trade decision."] : []),
      ...(!quality.passed ? ["Quality gate did not approve this setup for trading." ] : []),
      ...(candlePatterns.latestBearishContinuationPattern ? [`${candlePatterns.latestBearishContinuationPattern} is a bearish continuation warning; avoid treating long setups as approved without independent gates.`] : []),
      "Rules are evaluated from the supplied bars and quote only; stale or incomplete data can invalidate the result.",
      "The current MVP scanner is long-biased and does not evaluate short setups.",
      "Markets can move against any setup; use predefined invalidation levels.",
    ],
      disclaimer: "Educational rules-based analysis only, not financial advice.",
    },
    decisionEvidence: {
      mandate,
      dataQuality,
      scannerHits,
      setupSignals,
      candlePatterns,
      quality,
    },
  };
}

export function generateRulesBasedStockAnalysis(input: RulesBasedAnalysisInput): AnalyzeStockResponse {
  return generateRulesBasedStockAnalysisWithEvidence(input).analysis;
}
