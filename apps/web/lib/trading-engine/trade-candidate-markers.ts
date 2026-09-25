import { type Bar } from "@/lib/market-data/types";
import { detectCandlestickPatterns, type CandlePatternSignal } from "./candlestick-patterns";

export type TradeCandidateMarkerId =
  | "breakout_candidate"
  | "momentum_breakout"
  | "range_expansion"
  | "vwap_reclaim"
  | "sma_reclaim"
  | "volume_expansion"
  | "candle_pattern_entry"
  | "candle_pattern_exit";

export type TradeCandidateDirection = "in" | "out";
export type TradeCandidateStrength = "watch" | "confirmed" | "strong";

export interface TradeCandidateSignal {
  id: TradeCandidateMarkerId;
  direction: TradeCandidateDirection;
  time: number;
  barIndex: number;
  strength: TradeCandidateStrength;
  confidence: number;
  reasons: string[];
  evidence: Record<string, number | string | boolean | null>;
  sourcePatternId?: string;
}

export interface DetectTradeCandidateSignalsOptions {
  activeLastBar?: boolean;
  lookback?: number;
  compressionLookback?: number;
  minCloseLocation?: number;
  minRangeExpansionRatio?: number;
  minVolumeExpansionRatio?: number;
  minRvol?: number;
  smaPeriod?: number;
  enabledSignalIds?: readonly TradeCandidateMarkerId[];
  /**
   * Minimum bars that must pass between same-direction signals before a new
   * one is emitted. Direction transitions (in -> out, out -> in) always pass.
   * Set to 0 to disable deduplication.
   */
  signalCooldownBars?: number;
}

export const DEFAULT_TRADE_CANDIDATE_OPTIONS = {
  activeLastBar: false,
  lookback: 8,
  compressionLookback: 6,
  minCloseLocation: 0.65,
  minRangeExpansionRatio: 1.5,
  minVolumeExpansionRatio: 1.5,
  minRvol: 1.5,
  smaPeriod: 20,
  signalCooldownBars: 5,
  enabledSignalIds: [
    "breakout_candidate",
    "momentum_breakout",
    "range_expansion",
    "vwap_reclaim",
    "sma_reclaim",
    "volume_expansion",
    "candle_pattern_entry",
    "candle_pattern_exit",
  ] as readonly TradeCandidateMarkerId[],
} satisfies Required<DetectTradeCandidateSignalsOptions>;

export interface CandidateRangeWindow {
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
}

export interface CompressionEvidence extends CandidateRangeWindow {
  averageRange: number;
  compressionPercent: number;
}

function round(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function isValidBar(bar: Bar): boolean {
  return [bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite) &&
    bar.high >= Math.max(bar.open, bar.close) &&
    bar.low <= Math.min(bar.open, bar.close) &&
    bar.high >= bar.low &&
    bar.volume >= 0;
}

export function normalizeTradeCandidateBars(bars: Bar[]): Bar[] {
  return bars.filter(isValidBar).sort((left, right) => left.time - right.time);
}

export function candleRange(bar: Bar): number {
  return Math.max(0, bar.high - bar.low);
}

export function candleBody(bar: Bar): number {
  return Math.abs(bar.close - bar.open);
}

export function closeLocation(bar: Bar): number {
  const range = candleRange(bar);
  return range > 0 ? (bar.close - bar.low) / range : 0;
}

function closeNearLowLocation(bar: Bar): number {
  return 1 - closeLocation(bar);
}

export function isBullishCandle(bar: Bar): boolean {
  return bar.close > bar.open;
}

export function isBearishCandle(bar: Bar): boolean {
  return bar.close < bar.open;
}

export function getLocalRange(barsInput: Bar[], endExclusiveIndex: number, lookback: number): CandidateRangeWindow | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  const endIndex = Math.min(endExclusiveIndex, bars.length);
  const startIndex = Math.max(0, endIndex - lookback);
  const window = bars.slice(startIndex, endIndex);
  if (window.length === 0 || window.some((bar) => candleRange(bar) <= 0)) return null;

  return {
    startIndex,
    endIndex: endIndex - 1,
    high: Math.max(...window.map((bar) => bar.high)),
    low: Math.min(...window.map((bar) => bar.low)),
  };
}

export function getRecentSwingLow(barsInput: Bar[], endInclusiveIndex: number, lookback: number): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  if (endInclusiveIndex < 0 || endInclusiveIndex >= bars.length) return null;
  const startIndex = Math.max(0, endInclusiveIndex - lookback);
  const window = bars.slice(startIndex, endInclusiveIndex + 1);
  const lows = window.map((bar) => bar.low).filter((value) => Number.isFinite(value));
  return lows.length > 0 ? Math.min(...lows) : null;
}

export function average(values: number[]): number | null {
  const valid = values.filter((value) => Number.isFinite(value));
  if (valid.length === 0) return null;
  return valid.reduce((sum, value) => sum + value, 0) / valid.length;
}

export function averageRange(barsInput: Bar[], endExclusiveIndex: number, lookback: number): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  const endIndex = Math.min(endExclusiveIndex, bars.length);
  const startIndex = Math.max(0, endIndex - lookback);
  return average(bars.slice(startIndex, endIndex).map(candleRange).filter((range) => range > 0));
}

export function rangeExpansionRatio(barsInput: Bar[], index: number, lookback: number): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  const bar = bars[index];
  if (!bar) return null;
  const baseline = averageRange(bars, index, lookback);
  return baseline && baseline > 0 ? candleRange(bar) / baseline : null;
}

export function averageVolume(barsInput: Bar[], endExclusiveIndex: number, lookback: number): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  const endIndex = Math.min(endExclusiveIndex, bars.length);
  const startIndex = Math.max(0, endIndex - lookback);
  return average(bars.slice(startIndex, endIndex).map((bar) => bar.volume));
}

export function volumeExpansionRatio(barsInput: Bar[], index: number, lookback: number): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  const bar = bars[index];
  if (!bar) return null;
  const baseline = averageVolume(bars, index, lookback);
  return baseline && baseline > 0 ? bar.volume / baseline : null;
}

export function calculateCandidateVwap(barsInput: Bar[]): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  let volumeTotal = 0;
  let weightedTotal = 0;

  for (const bar of bars) {
    if (bar.volume <= 0) continue;
    const typicalPrice = (bar.high + bar.low + bar.close) / 3;
    weightedTotal += typicalPrice * bar.volume;
    volumeTotal += bar.volume;
  }

  return volumeTotal > 0 ? weightedTotal / volumeTotal : null;
}

function calculateVwapAtIndex(bars: Bar[], index: number): number | null {
  if (index < 0 || index >= bars.length) return null;
  return calculateCandidateVwap(bars.slice(0, index + 1));
}

function isAboveVwapBias(bars: Bar[], index: number): boolean {
  const vwap = calculateVwapAtIndex(bars, index);
  return vwap !== null && bars[index].close >= vwap;
}

export function calculateSma(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  const window = values.slice(-period);
  return average(window) ?? null;
}

export function calculateBarSma(barsInput: Bar[], endInclusiveIndex: number, period: number): number | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  if (endInclusiveIndex < 0 || endInclusiveIndex >= bars.length) return null;
  return calculateSma(bars.slice(0, endInclusiveIndex + 1).map((bar) => bar.close), period);
}

export function calculateSmaSlope(barsInput: Bar[], endInclusiveIndex: number, period: number): number | null {
  const current = calculateBarSma(barsInput, endInclusiveIndex, period);
  const previous = calculateBarSma(barsInput, endInclusiveIndex - 1, period);
  if (current === null || previous === null) return null;
  return current - previous;
}

export function getCompressionEvidence(
  barsInput: Bar[],
  endExclusiveIndex: number,
  lookback: number,
): CompressionEvidence | null {
  const bars = normalizeTradeCandidateBars(barsInput);
  const range = getLocalRange(bars, endExclusiveIndex, lookback);
  if (!range) return null;

  const window = bars.slice(range.startIndex, range.endIndex + 1);
  const averagePriorRange = average(window.map(candleRange).filter((value) => value > 0));
  if (!averagePriorRange || averagePriorRange <= 0) return null;

  const midpoint = (range.high + range.low) / 2;
  const compressionPercent = midpoint > 0 ? ((range.high - range.low) / midpoint) * 100 : 0;

  return {
    ...range,
    averageRange: round(averagePriorRange),
    compressionPercent: round(compressionPercent, 2),
  };
}

export interface TradeCandidateSettingsConfig {
  enabledSignalIds: readonly TradeCandidateMarkerId[];
  thresholds: {
    lookback: number;
    compressionLookback: number;
    minCloseLocation: number;
    minRangeExpansionRatio: number;
    minVolumeExpansionRatio: number;
    minRvol: number;
    smaPeriod: number;
    signalCooldownBars: number;
  };
}

export const DEFAULT_TRADE_CANDIDATE_SETTINGS: TradeCandidateSettingsConfig = {
  enabledSignalIds: DEFAULT_TRADE_CANDIDATE_OPTIONS.enabledSignalIds,
  thresholds: {
    lookback: DEFAULT_TRADE_CANDIDATE_OPTIONS.lookback,
    compressionLookback: DEFAULT_TRADE_CANDIDATE_OPTIONS.compressionLookback,
    minCloseLocation: DEFAULT_TRADE_CANDIDATE_OPTIONS.minCloseLocation,
    minRangeExpansionRatio: DEFAULT_TRADE_CANDIDATE_OPTIONS.minRangeExpansionRatio,
    minVolumeExpansionRatio: DEFAULT_TRADE_CANDIDATE_OPTIONS.minVolumeExpansionRatio,
    minRvol: DEFAULT_TRADE_CANDIDATE_OPTIONS.minRvol,
    smaPeriod: DEFAULT_TRADE_CANDIDATE_OPTIONS.smaPeriod,
    signalCooldownBars: DEFAULT_TRADE_CANDIDATE_OPTIONS.signalCooldownBars,
  },
};

export function normalizeTradeCandidateSettings(
  config: Partial<TradeCandidateSettingsConfig> = {},
): TradeCandidateSettingsConfig {
  const validIds = new Set<TradeCandidateMarkerId>(DEFAULT_TRADE_CANDIDATE_OPTIONS.enabledSignalIds);
  const providedIds = config.enabledSignalIds ?? DEFAULT_TRADE_CANDIDATE_SETTINGS.enabledSignalIds;
  const filteredIds = Array.from(new Set(providedIds.filter((id) => validIds.has(id)))) as TradeCandidateMarkerId[];
  const enabledSignalIds = filteredIds.length > 0 ? filteredIds : DEFAULT_TRADE_CANDIDATE_SETTINGS.enabledSignalIds;
  const thresholds = { ...DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds, ...config.thresholds };

  return {
    enabledSignalIds,
    thresholds: {
      lookback: Math.max(3, Math.floor(thresholds.lookback)),
      compressionLookback: Math.max(3, Math.floor(thresholds.compressionLookback)),
      minCloseLocation: Math.min(1, Math.max(0, thresholds.minCloseLocation)),
      minRangeExpansionRatio: Math.max(1, thresholds.minRangeExpansionRatio),
      minVolumeExpansionRatio: Math.max(1, thresholds.minVolumeExpansionRatio),
      minRvol: Math.max(0, thresholds.minRvol),
      smaPeriod: Math.max(2, Math.floor(thresholds.smaPeriod)),
      signalCooldownBars: Math.max(0, Math.floor(thresholds.signalCooldownBars)),
    },
  };
}

export function tradeCandidateSettingsToDetectorOptions(
  config: TradeCandidateSettingsConfig,
): Required<DetectTradeCandidateSignalsOptions> {
  return {
    ...DEFAULT_TRADE_CANDIDATE_OPTIONS,
    enabledSignalIds: config.enabledSignalIds,
    lookback: config.thresholds.lookback,
    compressionLookback: config.thresholds.compressionLookback,
    minCloseLocation: config.thresholds.minCloseLocation,
    minRangeExpansionRatio: config.thresholds.minRangeExpansionRatio,
    minVolumeExpansionRatio: config.thresholds.minVolumeExpansionRatio,
    minRvol: config.thresholds.minRvol,
    smaPeriod: config.thresholds.smaPeriod,
    signalCooldownBars: config.thresholds.signalCooldownBars,
  };
}

export function detectTradeCandidateSignals(
  barsInput: Bar[],
  optionsInput?: DetectTradeCandidateSignalsOptions,
): TradeCandidateSignal[] {
  const bars = normalizeTradeCandidateBars(barsInput);
  const options: Required<DetectTradeCandidateSignalsOptions> = {
    ...DEFAULT_TRADE_CANDIDATE_OPTIONS,
    ...optionsInput,
  };

  const signals: TradeCandidateSignal[] = [];
  const enabled = new Set<TradeCandidateMarkerId>(options.enabledSignalIds);

  for (let index = 0; index < bars.length; index += 1) {
    const isLatestActive = options.activeLastBar && index === bars.length - 1;
    detectBreakoutCandidate(bars, index, options, enabled, signals, isLatestActive);
    detectMomentumBreakout(bars, index, options, enabled, signals, isLatestActive);
    detectRangeExpansion(bars, index, options, enabled, signals, isLatestActive);
    detectVwapReclaim(bars, index, options, enabled, signals, isLatestActive);
    detectSmaReclaim(bars, index, options, enabled, signals, isLatestActive);
    detectVolumeExpansionEvidence(bars, index, options, enabled, signals, isLatestActive);
    detectFailedBreakoutOut(bars, index, options, enabled, signals, isLatestActive);
    detectVwapLossOut(bars, index, options, enabled, signals, isLatestActive);
    detectSmaLossOut(bars, index, options, enabled, signals, isLatestActive);
  }

  if (enabled.has("candle_pattern_entry") || enabled.has("candle_pattern_exit")) {
    bridgeCandlePatternSignals(barsInput, options, enabled, signals);
  }

  const sorted = signals.sort((left, right) =>
    left.time - right.time ||
    strengthPriority(right.strength) - strengthPriority(left.strength) ||
    right.confidence - left.confidence ||
    left.id.localeCompare(right.id)
  );

  return dedupeByDirectionTransition(sorted, options.signalCooldownBars);
}

/**
 * Within a same-direction wave (consecutive signals whose bar indices fall
 * inside `cooldownBars` of the wave's anchor), only the highest-priority
 * signal survives. A strictly higher-priority later signal replaces the
 * current anchor. Direction transitions always produce a new wave. The input
 * must already be sorted by `time` ascending.
 *
 * Exported for unit testing; not part of the stable detector API.
 */
export function dedupeByDirectionTransition(
  signals: TradeCandidateSignal[],
  cooldownBars: number,
): TradeCandidateSignal[] {
  if (cooldownBars <= 0) return signals;

  const result: TradeCandidateSignal[] = [];
  let lastDirection: TradeCandidateDirection | null = null;
  let lastBarIndex = Number.NEGATIVE_INFINITY;
  let anchorIndex = -1;

  for (const signal of signals) {
    const sameBar = signal.barIndex === lastBarIndex;
    const withinCooldown = lastDirection !== null
      && signal.direction === lastDirection
      && signal.barIndex > lastBarIndex
      && signal.barIndex - lastBarIndex < cooldownBars;

    if (sameBar) {
      result.push(signal);
      continue;
    }

    if (withinCooldown && anchorIndex >= 0) {
      const anchor = result[anchorIndex];
      if (isSignalHigherPriority(signal, anchor)) {
        result[anchorIndex] = signal;
        lastBarIndex = signal.barIndex;
      }
      continue;
    }

    result.push(signal);
    anchorIndex = result.length - 1;
    lastDirection = signal.direction;
    lastBarIndex = signal.barIndex;
  }

  return result;
}

/**
 * Returns true when `signal` outranks `anchor` for the purpose of replacing
 * it inside a cooldown wave. Strong beats confirmed beats watch; higher
 * confidence wins ties; later bars win ties on both.
 */
function isSignalHigherPriority(
  signal: TradeCandidateSignal,
  anchor: TradeCandidateSignal,
): boolean {
  const strengthDiff = strengthPriority(signal.strength) - strengthPriority(anchor.strength);
  if (strengthDiff !== 0) return strengthDiff > 0;
  if (signal.confidence !== anchor.confidence) return signal.confidence > anchor.confidence;
  return signal.barIndex > anchor.barIndex;
}

function strengthPriority(strength: TradeCandidateStrength): number {
  return strength === "strong" ? 3 : strength === "confirmed" ? 2 : 1;
}

function addSignal(
  signals: TradeCandidateSignal[],
  enabled: Set<TradeCandidateMarkerId>,
  signal: TradeCandidateSignal,
): void {
  if (!enabled.has(signal.id)) return;
  signals.push(signal);
}

function detectBreakoutCandidate(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  const latest = bars[index];
  const priorWindow = getLocalRange(bars, index, options.lookback);
  if (!priorWindow || priorWindow.endIndex < 0) return;

  const priorHigh = priorWindow.high;
  if (!isBullishCandle(latest)) return;
  if (latest.close <= priorHigh) return;

  const loc = closeLocation(latest);
  const rangeRatio = rangeExpansionRatio(bars, index, options.lookback);
  const volumeRatio = volumeExpansionRatio(bars, index, options.lookback);
  if (loc < options.minCloseLocation) return;
  if (!isAboveVwapBias(bars, index)) return;

  const vwap = calculateVwapAtIndex(bars, index);
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= options.minVolumeExpansionRatio;
  const rangeConfirmed = rangeRatio !== null && rangeRatio >= options.minRangeExpansionRatio;
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : volumeConfirmed && rangeConfirmed
      ? "strong"
      : "confirmed";

  const evidence: Record<string, number | string | boolean | null> = {
    close: round(latest.close),
    priorHigh: round(priorHigh),
    closeLocation: round(loc, 4),
    vwap: vwap === null ? null : round(vwap),
    lookback: options.lookback,
    rangeExpansionRatio: rangeRatio === null ? null : round(rangeRatio, 4),
    volumeExpansionRatio: volumeRatio === null ? null : round(volumeRatio, 4),
  };

  addSignal(signals, enabled, {
    id: "breakout_candidate",
    direction: "in",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "strong" ? 78 : strength === "confirmed" ? 70 : 60,
    reasons: ["Close broke above the prior local range high with bullish candle and strong close"],
    evidence,
  });
}

function detectMomentumBreakout(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  const latest = bars[index];
  const lookbackWindow = Math.max(3, Math.min(options.lookback, 4));
  if (index < lookbackWindow - 1) return;

  const window = bars.slice(index - lookbackWindow, index + 1);
  const bullishCount = window.filter(isBullishCandle).length;
  const higherCloses = window.every((bar, position) => position === 0 || bar.close >= window[position - 1].close - 1e-9);
  const priorWindow = getLocalRange(bars, index, options.lookback);
  if (!priorWindow) return;

  const localHighBreak = latest.close > priorWindow.high;
  const loc = closeLocation(latest);
  const rangeRatio = rangeExpansionRatio(bars, index, options.lookback);
  const volumeRatio = volumeExpansionRatio(bars, index, options.lookback);

  const rangeConfirmed = rangeRatio !== null && rangeRatio >= options.minRangeExpansionRatio;
  const closeConfirmed = loc >= options.minCloseLocation;
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= options.minVolumeExpansionRatio;

  if (bullishCount < Math.max(2, Math.ceil(window.length / 2))) return;
  if (!higherCloses) return;
  if (!localHighBreak) return;
  if (!rangeConfirmed && !closeConfirmed) return;
  if (!isAboveVwapBias(bars, index)) return;

  const vwap = calculateVwapAtIndex(bars, index);
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : volumeConfirmed && rangeConfirmed
      ? "strong"
      : "confirmed";

  addSignal(signals, enabled, {
    id: "momentum_breakout",
    direction: "in",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "strong" ? 76 : strength === "confirmed" ? 68 : 58,
    reasons: ["Several higher-close bullish candles pushed above the prior local high"],
    evidence: {
      close: round(latest.close),
      priorHigh: round(priorWindow.high),
      bullishCount,
      higherCloses,
      closeLocation: round(loc, 4),
      vwap: vwap === null ? null : round(vwap),
      rangeExpansionRatio: rangeRatio === null ? null : round(rangeRatio, 4),
      volumeExpansionRatio: volumeRatio === null ? null : round(volumeRatio, 4),
    },
  });
}

function detectRangeExpansion(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  const latest = bars[index];
  if (!isBullishCandle(latest)) return;

  const compression = getCompressionEvidence(bars, index, options.compressionLookback);
  if (!compression) return;

  const rangeRatio = rangeExpansionRatio(bars, index, options.compressionLookback);
  if (rangeRatio === null || rangeRatio < options.minRangeExpansionRatio) return;

  const loc = closeLocation(latest);
  if (loc < options.minCloseLocation) return;
  if (latest.close <= compression.high) return;
  if (!isAboveVwapBias(bars, index)) return;

  const vwap = calculateVwapAtIndex(bars, index);
  const volumeRatio = volumeExpansionRatio(bars, index, options.compressionLookback);
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= options.minVolumeExpansionRatio;
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : volumeConfirmed
      ? "strong"
      : "confirmed";

  addSignal(signals, enabled, {
    id: "range_expansion",
    direction: "in",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "strong" ? 74 : strength === "confirmed" ? 66 : 56,
    reasons: ["Range expansion out of a compressed base closed above the base high"],
    evidence: {
      close: round(latest.close),
      compressedHigh: round(compression.high),
      compressedLow: round(compression.low),
      compressionPercent: compression.compressionPercent,
      averagePriorRange: compression.averageRange,
      currentRange: round(candleRange(latest)),
      vwap: vwap === null ? null : round(vwap),
      rangeExpansionRatio: round(rangeRatio, 4),
      closeLocation: round(loc, 4),
      volumeExpansionRatio: volumeRatio === null ? null : round(volumeRatio, 4),
    },
  });
}

function detectVwapReclaim(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  if (index < 1) return;
  const previous = bars[index - 1];
  const latest = bars[index];
  if (!isBullishCandle(latest)) return;

  const vwap = calculateCandidateVwap(bars.slice(0, index + 1));
  if (vwap === null) return;
  if (previous.close > vwap) return;
  if (latest.close <= vwap) return;

  const reclaimDistancePercent = ((latest.close - vwap) / vwap) * 100;
  const loc = closeLocation(latest);
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : loc >= options.minCloseLocation
      ? "confirmed"
      : "watch";

  addSignal(signals, enabled, {
    id: "vwap_reclaim",
    direction: "in",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "confirmed" ? 66 : 56,
    reasons: ["Previous close was below VWAP and current close reclaimed VWAP on a bullish candle"],
    evidence: {
      previousClose: round(previous.close),
      close: round(latest.close),
      vwap: round(vwap),
      reclaimDistancePercent: round(reclaimDistancePercent, 4),
      closeLocation: round(loc, 4),
    },
  });
}

function detectSmaReclaim(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  if (index < options.smaPeriod) return;
  const previous = bars[index - 1];
  const latest = bars[index];
  if (!isBullishCandle(latest)) return;

  const smaCurrent = calculateBarSma(bars, index, options.smaPeriod);
  const smaPrevious = calculateBarSma(bars, index - 1, options.smaPeriod);
  if (smaCurrent === null || smaPrevious === null) return;

  if (previous.close > smaPrevious) return;
  if (latest.close <= smaCurrent) return;

  if (!isAboveVwapBias(bars, index)) return;

  const vwap = calculateVwapAtIndex(bars, index);
  const slope = calculateSmaSlope(bars, index, options.smaPeriod);
  const loc = closeLocation(latest);
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : slope !== null && slope >= 0 && loc >= options.minCloseLocation
      ? "confirmed"
      : "watch";

  addSignal(signals, enabled, {
    id: "sma_reclaim",
    direction: "in",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "confirmed" ? 64 : 54,
    reasons: ["Previous close was below SMA and current close reclaimed SMA on a bullish candle"],
    evidence: {
      smaPeriod: options.smaPeriod,
      previousClose: round(previous.close),
      close: round(latest.close),
      sma: round(smaCurrent),
      vwap: vwap === null ? null : round(vwap),
      smaSlope: slope === null ? null : round(slope, 4),
      closeLocation: round(loc, 4),
    },
  });
}

function detectVolumeExpansionEvidence(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  if (!isBullishCandle(bars[index])) return;
  const ratio = volumeExpansionRatio(bars, index, options.lookback);
  if (ratio === null || ratio < options.minVolumeExpansionRatio) return;
  if (!isAboveVwapBias(bars, index)) return;

  const vwap = calculateVwapAtIndex(bars, index);
  const strength: TradeCandidateStrength = isLatestActive ? "watch" : "confirmed";

  addSignal(signals, enabled, {
    id: "volume_expansion",
    direction: "in",
    time: bars[index].time,
    barIndex: index,
    strength,
    confidence: 50,
    reasons: ["Latest bullish candle printed on expanded volume"],
    evidence: {
      latestVolume: bars[index].volume,
      vwap: vwap === null ? null : round(vwap),
      volumeExpansionRatio: round(ratio, 4),
      minVolumeExpansionRatio: options.minVolumeExpansionRatio,
    },
  });
}

function detectFailedBreakoutOut(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  if (index < 1) return;
  const latest = bars[index];
  const previous = bars[index - 1];
  if (!isBearishCandle(latest)) return;

  const priorWindow = getLocalRange(bars, index, options.lookback);
  if (!priorWindow) return;

  const priorSupport = priorWindow.low;
  const prevAbove = previous.close > priorSupport;
  const failed = latest.close < priorSupport;
  if (!prevAbove || !failed) return;

  const loc = closeLocation(latest);
  const closeNearLow = closeNearLowLocation(latest);
  const volumeRatio = volumeExpansionRatio(bars, index, options.lookback);
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= options.minVolumeExpansionRatio;

  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : volumeConfirmed || closeNearLow >= options.minCloseLocation
      ? "confirmed"
      : "watch";

  addSignal(signals, enabled, {
    id: "candle_pattern_exit",
    direction: "out",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "confirmed" ? 60 : 50,
    reasons: ["Price closed back below the prior support after being above it"],
    evidence: {
      previousClose: round(previous.close),
      close: round(latest.close),
      support: round(priorSupport),
      closeLocation: round(loc, 4),
      closeNearLow: round(closeNearLow, 4),
      volumeExpansionRatio: volumeRatio === null ? null : round(volumeRatio, 4),
    },
    sourcePatternId: "failed_breakout",
  });
}

function detectVwapLossOut(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  if (index < 1) return;
  const latest = bars[index];
  const previous = bars[index - 1];
  if (!isBearishCandle(latest)) return;

  const vwap = calculateCandidateVwap(bars.slice(0, index + 1));
  if (vwap === null) return;
  if (previous.close < vwap) return;
  if (latest.close >= vwap) return;

  const loc = closeLocation(latest);
  const closeNearLow = closeNearLowLocation(latest);
  const volumeRatio = volumeExpansionRatio(bars, index, options.lookback);
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= options.minVolumeExpansionRatio;
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : closeNearLow >= options.minCloseLocation || volumeConfirmed
      ? "confirmed"
      : "watch";

  addSignal(signals, enabled, {
    id: "candle_pattern_exit",
    direction: "out",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "confirmed" ? 58 : 48,
    reasons: ["Previous close was above VWAP and current close lost VWAP on a bearish candle"],
    evidence: {
      previousClose: round(previous.close),
      close: round(latest.close),
      vwap: round(vwap),
      lossDistancePercent: round(((vwap - latest.close) / vwap) * 100, 4),
      closeLocation: round(loc, 4),
      closeNearLow: round(closeNearLow, 4),
      volumeExpansionRatio: volumeRatio === null ? null : round(volumeRatio, 4),
    },
    sourcePatternId: "vwap_loss",
  });
}

function detectSmaLossOut(
  bars: Bar[],
  index: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
  isLatestActive: boolean,
): void {
  if (index < options.smaPeriod) return;
  const latest = bars[index];
  const previous = bars[index - 1];
  if (!isBearishCandle(latest)) return;

  const smaCurrent = calculateBarSma(bars, index, options.smaPeriod);
  const smaPrevious = calculateBarSma(bars, index - 1, options.smaPeriod);
  if (smaCurrent === null || smaPrevious === null) return;
  if (previous.close < smaPrevious) return;
  if (latest.close >= smaCurrent) return;

  const loc = closeLocation(latest);
  const closeNearLow = closeNearLowLocation(latest);
  const volumeRatio = volumeExpansionRatio(bars, index, options.lookback);
  const volumeConfirmed = volumeRatio !== null && volumeRatio >= options.minVolumeExpansionRatio;
  const strength: TradeCandidateStrength = isLatestActive
    ? "watch"
    : closeNearLow >= options.minCloseLocation || volumeConfirmed
      ? "confirmed"
      : "watch";

  addSignal(signals, enabled, {
    id: "candle_pattern_exit",
    direction: "out",
    time: latest.time,
    barIndex: index,
    strength,
    confidence: strength === "confirmed" ? 56 : 46,
    reasons: ["Previous close was above SMA and current close lost SMA on a bearish candle"],
    evidence: {
      smaPeriod: options.smaPeriod,
      previousClose: round(previous.close),
      close: round(latest.close),
      sma: round(smaCurrent),
      closeLocation: round(loc, 4),
      closeNearLow: round(closeNearLow, 4),
      volumeExpansionRatio: volumeRatio === null ? null : round(volumeRatio, 4),
    },
    sourcePatternId: "sma_loss",
  });
}

function bridgeCandlePatternSignals(
  barsInput: Bar[],
  options: Required<DetectTradeCandidateSignalsOptions>,
  enabled: Set<TradeCandidateMarkerId>,
  signals: TradeCandidateSignal[],
): void {
  const patternSignals = detectCandlestickPatterns(barsInput, { activeLastBar: options.activeLastBar });
  const latestBarTime = barsInput.at(-1)?.time;

  for (const signal of patternSignals) {
    if (!enabled.has("candle_pattern_entry") && !enabled.has("candle_pattern_exit")) return;
    const candidateId = signal.role === "entry" ? "candle_pattern_entry" : "candle_pattern_exit";
    if (!enabled.has(candidateId)) continue;
    if (signal.strength === "watch" && signal.time !== latestBarTime) continue;
    const isLatestActive = options.activeLastBar && signal.time === latestBarTime;
    const strength: TradeCandidateStrength = isLatestActive && signal.strength === "confirmed" ? "watch" : signal.strength;

    signals.push({
      id: candidateId,
      direction: signal.role === "entry" ? "in" : "out",
      time: signal.time,
      barIndex: signal.barIndex,
      strength,
      confidence: signal.confidence,
      reasons: signal.reasons,
      evidence: signal.evidence,
      sourcePatternId: signal.id,
    });
  }
}
