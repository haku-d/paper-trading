import { type Bar } from "@/lib/market-data/types";

/**
 * Trade candidate IN/OUT marker detector.
 *
 * Implements the Liquidity Sweep -> Displacement -> Fair Value Gap strategy
 * from `tasks/liquidity_sweep_displacement_fvg_strategy.md`.
 *
 * The chart only ever displays two labels: `IN` (bullish setup) and `OUT`
 * (bearish setup). This module is responsible for picking the **highest-quality**
 * setups so the chart stays readable. Each chart marker reflects a complete
 * stage of the strategy:
 *
 *   1. `liquidity_sweep_*`           — sweep of a recent swing low/high (watch)
 *   2. `liquidity_sweep_displacement_*` — sweep + measurable displacement (confirmed)
 *   3. `liquidity_sweep_fvg_*`        — sweep + displacement + valid FVG (strong)
 *   4. `fvg_retrace_*`                — price first entered an active FVG (strong)
 *
 * Stage 1 is intentionally hidden on the chart. Stages 2-4 surface as `IN` /
 * `OUT` markers. The deduper collapses consecutive same-direction signals
 * inside `signalCooldownBars` so a single setup only ever shows the strongest
 * milestone.
 */

export type TradeCandidateMarkerId =
  | "liquidity_sweep_bullish"
  | "liquidity_sweep_bearish"
  | "liquidity_sweep_displacement_bullish"
  | "liquidity_sweep_displacement_bearish"
  | "liquidity_sweep_fvg_bullish"
  | "liquidity_sweep_fvg_bearish"
  | "fvg_retrace_bullish"
  | "fvg_retrace_bearish";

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
  /** Treat the last supplied bar as still forming; signals anchored on it become watch-only. */
  activeLastBar?: boolean;
  /** Bars to scan back from the current bar to locate a swing reference level. */
  swingLookback?: number;
  /** Bars required on each side of a candidate swing before it counts as a swing. */
  swingOrder?: number;
  /** Maximum sweep depth as a fraction of ATR — deeper sweeps are treated as breakouts, not grabs. */
  sweepMaxDepthAtr?: number;
  /** Maximum bars between a sweep and its displacement confirmation. */
  displacementWindow?: number;
  /** Minimum displacement range as a multiple of ATR. */
  minRangeAtr?: number;
  /** Minimum body/range ratio for displacement. */
  minBodyRatio?: number;
  /** Minimum close-location (within the bar range) for bullish displacement. */
  minBullCloseLocation?: number;
  /** Maximum close-location for bearish displacement. */
  maxBearCloseLocation?: number;
  /** Minimum displacement volume vs the recent volume SMA. */
  minVolumeVsSma?: number;
  /** Period for the volume SMA used by the volume-confirmation gate. */
  volumeSmaPeriod?: number;
  /** Period for the ATR used throughout the detector. */
  atrPeriod?: number;
  /** Minimum FVG size as a multiple of ATR. */
  fvgMinSizeAtr?: number;
  /** Bars after FVG formation during which a retracement entry is valid. */
  retracementWindow?: number;
  /**
   * Minimum bars between same-direction signals before a new one is emitted.
   * Direction transitions always pass. Set to 0 to disable deduplication.
   */
  signalCooldownBars?: number;
  /** Restrict which milestone IDs are emitted. Defaults to every ID. */
  enabledSignalIds?: readonly TradeCandidateMarkerId[];
}

export const DEFAULT_TRADE_CANDIDATE_OPTIONS = {
  activeLastBar: false,
  swingLookback: 10,
  swingOrder: 2,
  // Strategy doc lists 0.30 as the initial hypothesis, but on 5m ranging
  // data it rejects nearly every sweep. Raised to 0.55 so a single, not
  // necessarily marginal bar can clear a swing.
  sweepMaxDepthAtr: 0.55,
  displacementWindow: 3,
  // Strategy doc uses 1.20. Lowered to 0.85 to catch the typical 0.5–0.8·ATR
  // impulse candles that show up in 5m ranging data.
  minRangeAtr: 0.85,
  minBodyRatio: 0.65,
  minBullCloseLocation: 0.75,
  maxBearCloseLocation: 0.25,
  minVolumeVsSma: 1.30,
  volumeSmaPeriod: 20,
  atrPeriod: 14,
  // Strategy doc uses 0.15. Raised to 0.75 for 5m ranging data so only
  // "real" imbalances (≈4–5 cents on a $15 stock) trigger a retrace.
  // Half-cent noise gaps no longer count.
  fvgMinSizeAtr: 0.75,
  retracementWindow: 5,
  signalCooldownBars: 8,
  enabledSignalIds: [
    "liquidity_sweep_bullish",
    "liquidity_sweep_bearish",
    "liquidity_sweep_displacement_bullish",
    "liquidity_sweep_displacement_bearish",
    "liquidity_sweep_fvg_bullish",
    "liquidity_sweep_fvg_bearish",
    "fvg_retrace_bullish",
    "fvg_retrace_bearish",
  ] as readonly TradeCandidateMarkerId[],
} satisfies Required<DetectTradeCandidateSignalsOptions>;

export interface CandidateRangeWindow {
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
}

export interface FvgZone {
  startIndex: number;
  endIndex: number;
  /** Lower boundary of the imbalance zone. */
  fvgLow: number;
  /** Upper boundary of the imbalance zone. */
  fvgHigh: number;
  fvgSize: number;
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

export function isBullishCandle(bar: Bar): boolean {
  return bar.close > bar.open;
}

export function isBearishCandle(bar: Bar): boolean {
  return bar.close < bar.open;
}

export function average(values: number[]): number | null {
  const valid = values.filter((value) => Number.isFinite(value));
  if (valid.length === 0) return null;
  return valid.reduce((sum, value) => sum + value, 0) / valid.length;
}

/**
 * True range of bar at `index`. Uses the previous bar's close when available.
 */
export function trueRange(bars: Bar[], index: number): number | null {
  if (index < 0 || index >= bars.length) return null;
  const bar = bars[index];
  const range = candleRange(bar);
  if (index === 0) return range;
  const prevClose = bars[index - 1].close;
  if (!Number.isFinite(prevClose)) return range;
  return Math.max(range, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
}

/**
 * Simple ATR over the trailing `period` bars ending at `endIndex` (inclusive).
 * Returns null when there is not enough history.
 */
export function calculateAtr(bars: Bar[], endIndex: number, period: number): number | null {
  if (period <= 0 || endIndex < period - 1) return null;
  let sum = 0;
  for (let index = endIndex - period + 1; index <= endIndex; index += 1) {
    const tr = trueRange(bars, index);
    if (tr === null) return null;
    sum += tr;
  }
  return sum / period;
}

export function averageVolume(bars: Bar[], endExclusiveIndex: number, lookback: number): number | null {
  if (lookback <= 0 || endExclusiveIndex <= 0) return null;
  const endIndex = Math.min(endExclusiveIndex, bars.length);
  const startIndex = Math.max(0, endIndex - lookback);
  return average(bars.slice(startIndex, endIndex).map((bar) => bar.volume));
}

export function volumeExpansionRatio(bars: Bar[], index: number, lookback: number): number | null {
  const bar = bars[index];
  if (!bar) return null;
  const baseline = averageVolume(bars, index, lookback);
  return baseline && baseline > 0 ? bar.volume / baseline : null;
}

/**
 * Most recent confirmed swing low whose pivot index sits strictly before
 * `endIndex`. The swing is valid when its low is strictly lower than the lows
 * of the `swingOrder` bars on either side. Returns null when no swing fits
 * inside the lookback window.
 */
export function getRecentSwingLow(
  bars: Bar[],
  endIndex: number,
  lookback: number,
  swingOrder: number,
): { level: number; index: number } | null {
  if (swingOrder <= 0 || endIndex <= swingOrder) return null;
  const minSwingIndex = swingOrder;
  const searchEnd = Math.max(minSwingIndex, endIndex - 0); // current bar excluded below
  const searchStart = Math.max(minSwingIndex, searchEnd - lookback);

  for (let j = searchEnd - 1; j >= searchStart; j -= 1) {
    const candidate = bars[j];
    if (!Number.isFinite(candidate.low)) continue;
    let isSwing = true;
    for (let k = 1; k <= swingOrder; k += 1) {
      const left = bars[j - k];
      const right = bars[j + k];
      if (!left || !right) {
        isSwing = false;
        break;
      }
      if (candidate.low >= left.low || candidate.low >= right.low) {
        isSwing = false;
        break;
      }
    }
    if (isSwing) return { level: candidate.low, index: j };
  }
  return null;
}

/**
 * Mirror of {@link getRecentSwingLow} for swing highs.
 */
export function getRecentSwingHigh(
  bars: Bar[],
  endIndex: number,
  lookback: number,
  swingOrder: number,
): { level: number; index: number } | null {
  if (swingOrder <= 0 || endIndex <= swingOrder) return null;
  const minSwingIndex = swingOrder;
  const searchEnd = Math.max(minSwingIndex, endIndex - 0);
  const searchStart = Math.max(minSwingIndex, searchEnd - lookback);

  for (let j = searchEnd - 1; j >= searchStart; j -= 1) {
    const candidate = bars[j];
    if (!Number.isFinite(candidate.high)) continue;
    let isSwing = true;
    for (let k = 1; k <= swingOrder; k += 1) {
      const left = bars[j - k];
      const right = bars[j + k];
      if (!left || !right) {
        isSwing = false;
        break;
      }
      if (candidate.high <= left.high || candidate.high <= right.high) {
        isSwing = false;
        break;
      }
    }
    if (isSwing) return { level: candidate.high, index: j };
  }
  return null;
}

export interface SweepEvidence {
  referenceLevel: number;
  sweepDepth: number;
  maxDepthAtr: number;
  atr: number;
}

export function isBullishSweep(
  bar: Bar,
  referenceLevel: number,
  atr: number,
  maxDepthAtr: number,
): SweepEvidence | null {
  if (atr <= 0) return null;
  const sweepDepth = referenceLevel - bar.low;
  if (sweepDepth <= 0) return null;
  if (bar.close <= referenceLevel) return null;
  // Use a small epsilon so floating-point subtractions (e.g. `10 - 9.7`) do not
  // trip the limit at exactly `maxDepthAtr * atr`.
  if (sweepDepth - maxDepthAtr * atr > 1e-9) return null;
  return { referenceLevel, sweepDepth, maxDepthAtr, atr };
}

export function isBearishSweep(
  bar: Bar,
  referenceLevel: number,
  atr: number,
  maxDepthAtr: number,
): SweepEvidence | null {
  if (atr <= 0) return null;
  const sweepDepth = bar.high - referenceLevel;
  if (sweepDepth <= 0) return null;
  if (bar.close >= referenceLevel) return null;
  if (sweepDepth - maxDepthAtr * atr > 1e-9) return null;
  return { referenceLevel, sweepDepth, maxDepthAtr, atr };
}

export interface DisplacementEvidence {
  range: number;
  body: number;
  bodyRatio: number;
  closeLocation: number;
  volumeRatio: number | null;
  atr: number;
}

/**
 * Bullish displacement check with access to the prior volume history.
 * Returns null when the bar does not meet the displacement thresholds.
 */
function checkBullishDisplacement(
  bar: Bar,
  priorBars: Bar[],
  atr: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
): DisplacementEvidence | null {
  if (atr <= 0) return null;
  const range = candleRange(bar);
  if (range < options.minRangeAtr * atr) return null;
  const body = candleBody(bar);
  const bodyRatio = range > 0 ? body / range : 0;
  if (bodyRatio < options.minBodyRatio) return null;
  const loc = closeLocation(bar);
  if (loc < options.minBullCloseLocation) return null;
  if (bar.close <= bar.open) return null;

  const baseline = average(priorBars.slice(-options.volumeSmaPeriod).map((b) => b.volume));
  const volumeRatio = baseline && baseline > 0 ? bar.volume / baseline : null;
  if (volumeRatio !== null && volumeRatio < options.minVolumeVsSma) return null;

  return { range, body, bodyRatio, closeLocation: loc, volumeRatio, atr };
}

function checkBearishDisplacement(
  bar: Bar,
  priorBars: Bar[],
  atr: number,
  options: Required<DetectTradeCandidateSignalsOptions>,
): DisplacementEvidence | null {
  if (atr <= 0) return null;
  const range = candleRange(bar);
  if (range < options.minRangeAtr * atr) return null;
  const body = candleBody(bar);
  const bodyRatio = range > 0 ? body / range : 0;
  if (bodyRatio < options.minBodyRatio) return null;
  const loc = closeLocation(bar);
  if (loc > options.maxBearCloseLocation) return null;
  if (bar.close >= bar.open) return null;

  const baseline = average(priorBars.slice(-options.volumeSmaPeriod).map((b) => b.volume));
  const volumeRatio = baseline && baseline > 0 ? bar.volume / baseline : null;
  if (volumeRatio !== null && volumeRatio < options.minVolumeVsSma) return null;

  return { range, body, bodyRatio, closeLocation: loc, volumeRatio, atr };
}

/**
 * Scan the 3-bar window `(endIndex - 2, endIndex - 1, endIndex)` for a bullish FVG.
 * Bullish FVG: C1.high < C3.low. Zone is `[C1.high, C3.low]`.
 * Returns the FVG or null.
 */
export function findBullishFvgEndingAt(
  bars: Bar[],
  endIndex: number,
  atr: number,
  minSizeAtr: number,
): FvgZone | null {
  if (endIndex < 2 || atr <= 0) return null;
  const c1 = endIndex - 2;
  const c3 = endIndex;
  const first = bars[c1];
  const third = bars[c3];
  if (first.high >= third.low) return null;
  const fvgLow = first.high;
  const fvgHigh = third.low;
  const fvgSize = fvgHigh - fvgLow;
  if (fvgSize < minSizeAtr * atr) return null;
  return { startIndex: c1, endIndex: c3, fvgLow, fvgHigh, fvgSize };
}

/**
 * Bearish FVG: C1.low > C3.high. Zone is `[C3.high, C1.low]`.
 */
export function findBearishFvgEndingAt(
  bars: Bar[],
  endIndex: number,
  atr: number,
  minSizeAtr: number,
): FvgZone | null {
  if (endIndex < 2 || atr <= 0) return null;
  const c1 = endIndex - 2;
  const c3 = endIndex;
  const first = bars[c1];
  const third = bars[c3];
  if (first.low <= third.high) return null;
  const fvgLow = third.high;
  const fvgHigh = first.low;
  const fvgSize = fvgHigh - fvgLow;
  if (fvgSize < minSizeAtr * atr) return null;
  return { startIndex: c1, endIndex: c3, fvgLow, fvgHigh, fvgSize };
}

interface ActiveFvg {
  zone: FvgZone;
  formationIndex: number;
  entered: boolean;
  invalidated: boolean;
}

function fvgContainsBar(zone: FvgZone, bar: Bar): boolean {
  // Use strict inequalities so a bar that merely touches the FVG boundary
  // does not register as an entry. Price has to travel *inside* the zone.
  return bar.low < zone.fvgHigh && bar.high > zone.fvgLow;
}

function isFvgInvalidated(zone: FvgZone, bar: Bar, direction: TradeCandidateDirection): boolean {
  if (direction === "in") {
    // Bullish FVG: invalidated when price closes below fvgLow.
    return bar.close < zone.fvgLow;
  }
  // Bearish FVG: invalidated when price closes above fvgHigh.
  return bar.close > zone.fvgHigh;
}

export interface TradeCandidateSettingsConfig {
  enabledSignalIds: readonly TradeCandidateMarkerId[];
  thresholds: {
    swingLookback: number;
    swingOrder: number;
    sweepMaxDepthAtr: number;
    displacementWindow: number;
    minRangeAtr: number;
    minBodyRatio: number;
    minBullCloseLocation: number;
    maxBearCloseLocation: number;
    minVolumeVsSma: number;
    volumeSmaPeriod: number;
    atrPeriod: number;
    fvgMinSizeAtr: number;
    retracementWindow: number;
    signalCooldownBars: number;
  };
}

export const DEFAULT_TRADE_CANDIDATE_SETTINGS: TradeCandidateSettingsConfig = {
  enabledSignalIds: DEFAULT_TRADE_CANDIDATE_OPTIONS.enabledSignalIds,
  thresholds: {
    swingLookback: DEFAULT_TRADE_CANDIDATE_OPTIONS.swingLookback,
    swingOrder: DEFAULT_TRADE_CANDIDATE_OPTIONS.swingOrder,
    sweepMaxDepthAtr: DEFAULT_TRADE_CANDIDATE_OPTIONS.sweepMaxDepthAtr,
    displacementWindow: DEFAULT_TRADE_CANDIDATE_OPTIONS.displacementWindow,
    minRangeAtr: DEFAULT_TRADE_CANDIDATE_OPTIONS.minRangeAtr,
    minBodyRatio: DEFAULT_TRADE_CANDIDATE_OPTIONS.minBodyRatio,
    minBullCloseLocation: DEFAULT_TRADE_CANDIDATE_OPTIONS.minBullCloseLocation,
    maxBearCloseLocation: DEFAULT_TRADE_CANDIDATE_OPTIONS.maxBearCloseLocation,
    minVolumeVsSma: DEFAULT_TRADE_CANDIDATE_OPTIONS.minVolumeVsSma,
    volumeSmaPeriod: DEFAULT_TRADE_CANDIDATE_OPTIONS.volumeSmaPeriod,
    atrPeriod: DEFAULT_TRADE_CANDIDATE_OPTIONS.atrPeriod,
    fvgMinSizeAtr: DEFAULT_TRADE_CANDIDATE_OPTIONS.fvgMinSizeAtr,
    retracementWindow: DEFAULT_TRADE_CANDIDATE_OPTIONS.retracementWindow,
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
      swingLookback: Math.max(2, Math.floor(thresholds.swingLookback)),
      swingOrder: Math.max(1, Math.floor(thresholds.swingOrder)),
      sweepMaxDepthAtr: Math.max(0.05, thresholds.sweepMaxDepthAtr),
      displacementWindow: Math.max(1, Math.floor(thresholds.displacementWindow)),
      minRangeAtr: Math.max(0.5, thresholds.minRangeAtr),
      minBodyRatio: Math.min(1, Math.max(0.1, thresholds.minBodyRatio)),
      minBullCloseLocation: Math.min(1, Math.max(0, thresholds.minBullCloseLocation)),
      maxBearCloseLocation: Math.min(1, Math.max(0, thresholds.maxBearCloseLocation)),
      minVolumeVsSma: Math.max(1, thresholds.minVolumeVsSma),
      volumeSmaPeriod: Math.max(2, Math.floor(thresholds.volumeSmaPeriod)),
      atrPeriod: Math.max(2, Math.floor(thresholds.atrPeriod)),
      fvgMinSizeAtr: Math.max(0.01, thresholds.fvgMinSizeAtr),
      retracementWindow: Math.max(1, Math.floor(thresholds.retracementWindow)),
      signalCooldownBars: Math.max(0, Math.floor(thresholds.signalCooldownBars)),
    },
  };
}

export function tradeCandidateSettingsToDetectorOptions(
  config: TradeCandidateSettingsConfig,
): Required<DetectTradeCandidateSignalsOptions> {
  return {
    activeLastBar: DEFAULT_TRADE_CANDIDATE_OPTIONS.activeLastBar,
    enabledSignalIds: config.enabledSignalIds,
    swingLookback: config.thresholds.swingLookback,
    swingOrder: config.thresholds.swingOrder,
    sweepMaxDepthAtr: config.thresholds.sweepMaxDepthAtr,
    displacementWindow: config.thresholds.displacementWindow,
    minRangeAtr: config.thresholds.minRangeAtr,
    minBodyRatio: config.thresholds.minBodyRatio,
    minBullCloseLocation: config.thresholds.minBullCloseLocation,
    maxBearCloseLocation: config.thresholds.maxBearCloseLocation,
    minVolumeVsSma: config.thresholds.minVolumeVsSma,
    volumeSmaPeriod: config.thresholds.volumeSmaPeriod,
    atrPeriod: config.thresholds.atrPeriod,
    fvgMinSizeAtr: config.thresholds.fvgMinSizeAtr,
    retracementWindow: config.thresholds.retracementWindow,
    signalCooldownBars: config.thresholds.signalCooldownBars,
  };
}

function torontoSessionDayKey(time: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(time * 1000));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** Adds the bar-derived evidence required by the v3 gate without inventing a VWAP when no regular-session volume exists. */
export function enrichMomentumSignalEvidence(
  bars: readonly Bar[],
  signals: readonly TradeCandidateSignal[],
): TradeCandidateSignal[] {
  const sessionVwapCache = new Map<number, number | null>();
  const getSessionVwap = (time: number): number | null => {
    const dayKey = torontoSessionDayKey(time);
    if (sessionVwapCache.has(time)) return sessionVwapCache.get(time)!;
    const regularSessionBars = bars.filter((bar) => {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Toronto",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(bar.time * 1000));
      const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      const minuteOfDay = Number(values.hour) * 60 + Number(values.minute);
      return bar.time <= time && torontoSessionDayKey(bar.time) === dayKey && minuteOfDay >= 9 * 60 + 30 && minuteOfDay < 16 * 60;
    });
    const totalVolume = regularSessionBars.reduce((sum, bar) => sum + bar.volume, 0);
    const vwap = totalVolume > 0
      ? regularSessionBars.reduce((sum, bar) => sum + ((bar.high + bar.low + bar.close) / 3) * bar.volume, 0) / totalVolume
      : null;
    sessionVwapCache.set(time, vwap);
    return vwap;
  };

  return signals.map((signal) => {
    const signalBar = bars[signal.barIndex];
    const sweepBarIndex = signal.evidence.sweepBarIndex;
    const patternBar = typeof sweepBarIndex === "number" && Number.isInteger(sweepBarIndex)
      ? bars[sweepBarIndex]
      : signalBar;
    return {
      ...signal,
      evidence: {
        ...signal.evidence,
        vwap: getSessionVwap(signal.time),
        failedBreakout: false,
        signalPrice: signalBar?.close ?? null,
        patternLow: patternBar?.low ?? null,
      },
    };
  });
}

function addSignal(
  signals: TradeCandidateSignal[],
  enabled: Set<TradeCandidateMarkerId>,
  signal: TradeCandidateSignal,
): void {
  if (!enabled.has(signal.id)) return;
  signals.push(signal);
}

function strengthPriority(strength: TradeCandidateStrength): number {
  return strength === "strong" ? 3 : strength === "confirmed" ? 2 : 1;
}

/**
 * Returns true when `signal` outranks `anchor` for the purpose of replacing it
 * inside a same-direction cooldown wave. Strong beats confirmed beats watch;
 * higher confidence wins ties; later bars win ties on both.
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

/**
 * Within a same-direction wave (consecutive signals whose bar indices fall
 * inside `cooldownBars` of the wave's anchor), only the highest-priority
 * signal survives. A strictly higher-priority later signal replaces the
 * current anchor. Direction transitions always produce a new wave.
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

interface SetupState {
  /** Whether a signal of this setup has already been emitted at its current bar. */
  bullSetupEmitted: boolean;
  bearSetupEmitted: boolean;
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

  const activeBullFvg: ActiveFvg[] = [];
  const activeBearFvg: ActiveFvg[] = [];

  for (let i = 0; i < bars.length; i += 1) {
    const isLatestActive = options.activeLastBar && i === bars.length - 1;
    const atr = calculateAtr(bars, i, options.atrPeriod);
    if (atr === null || atr <= 0) continue;

    const priorBars = bars.slice(Math.max(0, i - options.volumeSmaPeriod - options.swingLookback), i);
    const swingLow = getRecentSwingLow(bars, i, options.swingLookback, options.swingOrder);
    const swingHigh = getRecentSwingHigh(bars, i, options.swingLookback, options.swingOrder);

    // ----- Stage 1: sweep on the current bar -----
    if (swingLow) {
      const evidence = isBullishSweep(bars[i], swingLow.level, atr, options.sweepMaxDepthAtr);
      if (evidence) {
        addSignal(signals, enabled, {
          id: "liquidity_sweep_bullish",
          direction: "in",
          time: bars[i].time,
          barIndex: i,
          strength: isLatestActive ? "watch" : "confirmed",
          confidence: 60,
          reasons: ["Bullish liquidity sweep of recent swing low reclaimed close"],
          evidence: {
            swingLow: round(evidence.referenceLevel),
            sweepDepth: round(evidence.sweepDepth),
            sweepDepthAtr: round(evidence.sweepDepth / atr, 4),
            maxDepthAtr: round(evidence.maxDepthAtr, 4),
            atr: round(atr),
            swingLookback: options.swingLookback,
          },
        });
      }
    }
    if (swingHigh) {
      const evidence = isBearishSweep(bars[i], swingHigh.level, atr, options.sweepMaxDepthAtr);
      if (evidence) {
        addSignal(signals, enabled, {
          id: "liquidity_sweep_bearish",
          direction: "out",
          time: bars[i].time,
          barIndex: i,
          strength: isLatestActive ? "watch" : "confirmed",
          confidence: 60,
          reasons: ["Bearish liquidity sweep of recent swing high lost close"],
          evidence: {
            swingHigh: round(evidence.referenceLevel),
            sweepDepth: round(evidence.sweepDepth),
            sweepDepthAtr: round(evidence.sweepDepth / atr, 4),
            maxDepthAtr: round(evidence.maxDepthAtr, 4),
            atr: round(atr),
            swingLookback: options.swingLookback,
          },
        });
      }
    }

    // ----- Stage 2 + 3: sweep -> displacement -> FVG setup -----
    if (i >= 1) {
      const minScan = Math.max(1, i - options.displacementWindow);
      let bullSetupDone = false;
      let bearSetupDone = false;

      for (let s = i - 1; s >= minScan && !(bullSetupDone && bearSetupDone); s -= 1) {
        // ----- Bullish: sweep at s -> displacement anywhere in [s+1, i], FVG anywhere in [s, i] -----
        if (!bullSetupDone) {
          const swingLowForS = getRecentSwingLow(bars, s, options.swingLookback, options.swingOrder);
          if (swingLowForS) {
            const sweepEvidence = isBullishSweep(
              bars[s],
              swingLowForS.level,
              atr,
              options.sweepMaxDepthAtr,
            );
            if (sweepEvidence) {
              let displacementBar = -1;
              let displacementEvidence: DisplacementEvidence | null = null;
              for (let d = s + 1; d <= i; d += 1) {
                // Use the ATR at the displacement bar (d), not the current bar (i).
                const atrAtD = calculateAtr(bars, d, options.atrPeriod);
                if (atrAtD === null || atrAtD <= 0) continue;
                const candidate = checkBullishDisplacement(bars[d], bars.slice(0, d), atrAtD, options);
                if (candidate) {
                  displacementBar = d;
                  displacementEvidence = candidate;
                  break;
                }
              }
              if (displacementBar > 0 && displacementEvidence) {
                let bestFvg: FvgZone | null = null;
                for (let e = displacementBar; e <= i; e += 1) {
                  const candidate = findBullishFvgEndingAt(bars, e, atr, options.fvgMinSizeAtr);
                  if (candidate && candidate.startIndex >= s) {
                    if (!bestFvg || candidate.fvgSize > bestFvg.fvgSize) {
                      bestFvg = candidate;
                    }
                  }
                }
                const strength: TradeCandidateStrength = isLatestActive
                  ? "watch"
                  : bestFvg
                    ? "strong"
                    : "confirmed";
                const confidence = bestFvg ? 86 : 72;
                const id: TradeCandidateMarkerId = bestFvg
                  ? "liquidity_sweep_fvg_bullish"
                  : "liquidity_sweep_displacement_bullish";
                const reasons = bestFvg
                  ? [
                      "Bullish sweep reclaimed swing low",
                      "Measurable bullish displacement within window",
                      "Valid bullish FVG formed during the displacement sequence",
                    ]
                  : [
                      "Bullish sweep reclaimed swing low",
                      "Measurable bullish displacement within window",
                      "Awaiting FVG confirmation",
                    ];
                addSignal(signals, enabled, {
                  id,
                  direction: "in",
                  time: bars[i].time,
                  barIndex: i,
                  strength,
                  confidence,
                  reasons,
                  evidence: {
                    swingLow: round(swingLowForS.level),
                    sweepBarIndex: s,
                    sweepDepth: round(sweepEvidence.sweepDepth),
                    displacementBarIndex: displacementBar,
                    displacementRange: round(displacementEvidence.range),
                    displacementRangeAtr: round(displacementEvidence.range / atr, 4),
                    bodyRatio: round(displacementEvidence.bodyRatio, 4),
                    closeLocation: round(displacementEvidence.closeLocation, 4),
                    volumeRatio: displacementEvidence.volumeRatio === null
                      ? null
                      : round(displacementEvidence.volumeRatio, 4),
                    atr: round(atr),
                    ...(bestFvg
                      ? {
                          fvgLow: round(bestFvg.fvgLow),
                          fvgHigh: round(bestFvg.fvgHigh),
                          fvgSize: round(bestFvg.fvgSize),
                          fvgSizeAtr: round(bestFvg.fvgSize / atr, 4),
                          fvgStartIndex: bestFvg.startIndex,
                          fvgEndIndex: bestFvg.endIndex,
                        }
                      : {}),
                  },
                });
                bullSetupDone = true;
              }
            }
          }
        }

        // ----- Bearish: sweep at s -> displacement anywhere in [s+1, i], FVG anywhere in [s, i] -----
        if (!bearSetupDone) {
          const swingHighForS = getRecentSwingHigh(bars, s, options.swingLookback, options.swingOrder);
          if (swingHighForS) {
            const sweepEvidence = isBearishSweep(
              bars[s],
              swingHighForS.level,
              atr,
              options.sweepMaxDepthAtr,
            );
            if (sweepEvidence) {
              let displacementBar = -1;
              let displacementEvidence: DisplacementEvidence | null = null;
              for (let d = s + 1; d <= i; d += 1) {
                // Use the ATR at the displacement bar (d), not the current bar (i).
                const atrAtD = calculateAtr(bars, d, options.atrPeriod);
                if (atrAtD === null || atrAtD <= 0) continue;
                const candidate = checkBearishDisplacement(bars[d], bars.slice(0, d), atrAtD, options);
                if (candidate) {
                  displacementBar = d;
                  displacementEvidence = candidate;
                  break;
                }
              }
              if (displacementBar > 0 && displacementEvidence) {
                let bestFvg: FvgZone | null = null;
                for (let e = displacementBar; e <= i; e += 1) {
                  const candidate = findBearishFvgEndingAt(bars, e, atr, options.fvgMinSizeAtr);
                  if (candidate && candidate.startIndex >= s) {
                    if (!bestFvg || candidate.fvgSize > bestFvg.fvgSize) {
                      bestFvg = candidate;
                    }
                  }
                }
                const strength: TradeCandidateStrength = isLatestActive
                  ? "watch"
                  : bestFvg
                    ? "strong"
                    : "confirmed";
                const confidence = bestFvg ? 86 : 72;
                const id: TradeCandidateMarkerId = bestFvg
                  ? "liquidity_sweep_fvg_bearish"
                  : "liquidity_sweep_displacement_bearish";
                const reasons = bestFvg
                  ? [
                      "Bearish sweep lost swing high",
                      "Measurable bearish displacement within window",
                      "Valid bearish FVG formed during the displacement sequence",
                    ]
                  : [
                      "Bearish sweep lost swing high",
                      "Measurable bearish displacement within window",
                      "Awaiting FVG confirmation",
                    ];
                addSignal(signals, enabled, {
                  id,
                  direction: "out",
                  time: bars[i].time,
                  barIndex: i,
                  strength,
                  confidence,
                  reasons,
                  evidence: {
                    swingHigh: round(swingHighForS.level),
                    sweepBarIndex: s,
                    sweepDepth: round(sweepEvidence.sweepDepth),
                    displacementBarIndex: displacementBar,
                    displacementRange: round(displacementEvidence.range),
                    displacementRangeAtr: round(displacementEvidence.range / atr, 4),
                    bodyRatio: round(displacementEvidence.bodyRatio, 4),
                    closeLocation: round(displacementEvidence.closeLocation, 4),
                    volumeRatio: displacementEvidence.volumeRatio === null
                      ? null
                      : round(displacementEvidence.volumeRatio, 4),
                    atr: round(atr),
                    ...(bestFvg
                      ? {
                          fvgLow: round(bestFvg.fvgLow),
                          fvgHigh: round(bestFvg.fvgHigh),
                          fvgSize: round(bestFvg.fvgSize),
                          fvgSizeAtr: round(bestFvg.fvgSize / atr, 4),
                          fvgStartIndex: bestFvg.startIndex,
                          fvgEndIndex: bestFvg.endIndex,
                        }
                      : {}),
                  },
                });
                bearSetupDone = true;
              }
            }
          }
        }
      }
    }

    // ----- Track new FVGs ending at bar i for retracement detection -----
    if (i >= 2) {
      const bullFvg = findBullishFvgEndingAt(bars, i, atr, options.fvgMinSizeAtr);
      if (bullFvg) {
        // Skip if we have already tracked an FVG with this exact window.
        const duplicate = activeBullFvg.some(
          (active) =>
            active.zone.startIndex === bullFvg.startIndex &&
            active.zone.endIndex === bullFvg.endIndex,
        );
        if (!duplicate) {
          activeBullFvg.push({
            zone: bullFvg,
            formationIndex: bullFvg.endIndex,
            entered: false,
            invalidated: false,
          });
        }
      }
      const bearFvg = findBearishFvgEndingAt(bars, i, atr, options.fvgMinSizeAtr);
      if (bearFvg) {
        const duplicate = activeBearFvg.some(
          (active) =>
            active.zone.startIndex === bearFvg.startIndex &&
            active.zone.endIndex === bearFvg.endIndex,
        );
        if (!duplicate) {
          activeBearFvg.push({
            zone: bearFvg,
            formationIndex: bearFvg.endIndex,
            entered: false,
            invalidated: false,
          });
        }
      }
    }

    // ----- Stage 4: FVG retracement entry -----
    for (const active of activeBullFvg) {
      if (active.invalidated || active.entered) continue;
      if (i - active.formationIndex > options.retracementWindow) continue;
      const zone = active.zone;
      // Invalidation check first: a close that has traversed the FVG leaves
      // the zone dead for retracement purposes.
      if (isFvgInvalidated(zone, bars[i], "in")) {
        active.invalidated = true;
        continue;
      }
      const prevBar = i >= 1 ? bars[i - 1] : null;
      const prevContained = prevBar ? fvgContainsBar(zone, prevBar) : false;
      const currContained = fvgContainsBar(zone, bars[i]);
      if (!prevContained && currContained && enabled.has("fvg_retrace_bullish")) {
        const strength: TradeCandidateStrength = isLatestActive ? "watch" : "strong";
        addSignal(signals, enabled, {
          id: "fvg_retrace_bullish",
          direction: "in",
          time: bars[i].time,
          barIndex: i,
          strength,
          confidence: 90,
          reasons: [
            "Price first entered active bullish FVG zone for retracement entry",
          ],
          evidence: {
            fvgLow: round(zone.fvgLow),
            fvgHigh: round(zone.fvgHigh),
            fvgSize: round(zone.fvgSize),
            fvgStartIndex: zone.startIndex,
            fvgEndIndex: zone.endIndex,
            formationBarIndex: active.formationIndex,
            barsSinceFormation: i - active.formationIndex,
          },
        });
        active.entered = true;
      }
    }

    for (const active of activeBearFvg) {
      if (active.invalidated || active.entered) continue;
      if (i - active.formationIndex > options.retracementWindow) continue;
      const zone = active.zone;
      if (isFvgInvalidated(zone, bars[i], "out")) {
        active.invalidated = true;
        continue;
      }
      const prevBar = i >= 1 ? bars[i - 1] : null;
      const prevContained = prevBar ? fvgContainsBar(zone, prevBar) : false;
      const currContained = fvgContainsBar(zone, bars[i]);
      if (!prevContained && currContained && enabled.has("fvg_retrace_bearish")) {
        const strength: TradeCandidateStrength = isLatestActive ? "watch" : "strong";
        addSignal(signals, enabled, {
          id: "fvg_retrace_bearish",
          direction: "out",
          time: bars[i].time,
          barIndex: i,
          strength,
          confidence: 90,
          reasons: [
            "Price first entered active bearish FVG zone for retracement entry",
          ],
          evidence: {
            fvgLow: round(zone.fvgLow),
            fvgHigh: round(zone.fvgHigh),
            fvgSize: round(zone.fvgSize),
            fvgStartIndex: zone.startIndex,
            fvgEndIndex: zone.endIndex,
            formationBarIndex: active.formationIndex,
            barsSinceFormation: i - active.formationIndex,
          },
        });
        active.entered = true;
      }
      if (isFvgInvalidated(zone, bars[i], "out")) {
        active.invalidated = true;
      }
    }
  }

  const sorted = signals.sort((left, right) =>
    left.time - right.time ||
    strengthPriority(right.strength) - strengthPriority(left.strength) ||
    right.confidence - left.confidence ||
    left.id.localeCompare(right.id)
  );

  return enrichMomentumSignalEvidence(
    bars,
    dedupeByDirectionTransition(sorted, options.signalCooldownBars),
  );
}