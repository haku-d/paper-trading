import { type Bar } from "@/lib/market-data/types";

export type CandlePatternId =
  | "hammer"
  | "inverted_hammer"
  | "shooting_star"
  | "hanging_man"
  | "bullish_engulfing"
  | "bearish_engulfing"
  | "piercing_line"
  | "dark_cloud_cover"
  | "morning_star"
  | "evening_star"
  | "three_white_soldiers"
  | "three_black_crows"
  | "three_inside_up"
  | "three_inside_down"
  | "three_outside_up"
  | "three_outside_down"
  | "doji_star"
  | "rising_three_methods"
  | "falling_three_methods"
  | "mat_hold"
  | "upside_tasuki_gap"
  | "downside_tasuki_gap"
  | "upside_gap_three_methods"
  | "downside_gap_three_methods"
  | "on_neck_line"
  | "in_neck_line"
  | "thrusting_line";

export type CandlePatternFamily = "reversal" | "continuation";
export type CandlePatternDirection = "bullish" | "bearish" | "neutral";
export type CandlePatternStrength = "watch" | "confirmed" | "strong";
export type CandlePatternRole = "entry" | "exit" | "warning";
export type ContinuationTrendDirection = "up" | "down";
export type ContinuationConfirmationMode = "intrabar_break" | "close_break" | "unconfirmed";

export interface CandlePatternWindow {
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
}

export interface ContinuationConfirmation {
  confirmed: boolean;
  strength: CandlePatternStrength;
  confirmationLevel: number;
  confirmationMode: ContinuationConfirmationMode;
  confirmationTime?: number;
}

export interface CandlePatternSignal {
  id: CandlePatternId;
  label: string;
  family: CandlePatternFamily;
  direction: CandlePatternDirection;
  strength: CandlePatternStrength;
  role: CandlePatternRole;
  time: number;
  barIndex: number;
  confirmationTime?: number;
  confidence: number;
  reasons: string[];
  evidence: Record<string, number | string | boolean | null>;
}

export interface DetectCandlestickPatternsOptions {
  /** Treat the last supplied bar as still forming. Single-candle patterns on it emit watch-only signals. */
  activeLastBar?: boolean;
  trendLookback?: number;
  dojiBodyToRangeMax?: number;
  longWickToBodyMin?: number;
  smallOppositeWickToRangeMax?: number;
  smallBodyToRangeMax?: number;
  longBodyToRangeMin?: number;
  minConfidenceToDisplay?: number;
}

export const DEFAULT_CANDLESTICK_PATTERN_OPTIONS = {
  activeLastBar: false,
  trendLookback: 5,
  dojiBodyToRangeMax: 0.1,
  longWickToBodyMin: 2,
  smallOppositeWickToRangeMax: 0.25,
  smallBodyToRangeMax: 0.35,
  longBodyToRangeMin: 0.55,
  minConfidenceToDisplay: 55,
} satisfies Required<DetectCandlestickPatternsOptions>;

type CandleMetrics = {
  range: number;
  body: number;
  upperWick: number;
  lowerWick: number;
  bodyHigh: number;
  bodyLow: number;
  midpoint: number;
};

type PatternContext = {
  bars: Bar[];
  options: Required<DetectCandlestickPatternsOptions>;
  signals: CandlePatternSignal[];
};

function round(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function mergeOptions(options?: DetectCandlestickPatternsOptions): Required<DetectCandlestickPatternsOptions> {
  return {
    ...DEFAULT_CANDLESTICK_PATTERN_OPTIONS,
    ...options,
  };
}

function isValidBar(bar: Bar): boolean {
  return [bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) &&
    bar.high >= Math.max(bar.open, bar.close) &&
    bar.low <= Math.min(bar.open, bar.close) &&
    bar.high >= bar.low;
}

function normalizeBars(bars: Bar[]): Bar[] {
  return bars.filter(isValidBar).sort((left, right) => left.time - right.time);
}

function getMetrics(bar: Bar): CandleMetrics {
  const bodyHigh = Math.max(bar.open, bar.close);
  const bodyLow = Math.min(bar.open, bar.close);
  const range = bar.high - bar.low;

  return {
    range,
    body: Math.abs(bar.close - bar.open),
    upperWick: bar.high - bodyHigh,
    lowerWick: bodyLow - bar.low,
    bodyHigh,
    bodyLow,
    midpoint: (bar.open + bar.close) / 2,
  };
}

function bodyToRange(bar: Bar): number {
  const metrics = getMetrics(bar);
  return metrics.range > 0 ? metrics.body / metrics.range : 0;
}

function isBullish(bar: Bar): boolean {
  return bar.close > bar.open;
}

function isBearish(bar: Bar): boolean {
  return bar.close < bar.open;
}

function isDoji(bar: Bar, options: Required<DetectCandlestickPatternsOptions>): boolean {
  const metrics = getMetrics(bar);
  return metrics.range > 0 && metrics.body / metrics.range <= options.dojiBodyToRangeMax;
}

function isSmallBody(bar: Bar, options: Required<DetectCandlestickPatternsOptions>): boolean {
  const metrics = getMetrics(bar);
  return metrics.range > 0 && metrics.body / metrics.range <= options.smallBodyToRangeMax;
}

function isLongBody(bar: Bar, options: Required<DetectCandlestickPatternsOptions>): boolean {
  const metrics = getMetrics(bar);
  return metrics.range > 0 && metrics.body / metrics.range >= options.longBodyToRangeMin;
}

function closesTrend(bars: Bar[], index: number, lookback: number, direction: "down" | "up"): boolean {
  const start = Math.max(0, index - lookback);
  const window = bars.slice(start, index);
  if (window.length < 2) return false;

  let directionalMoves = 0;
  for (let i = 1; i < window.length; i += 1) {
    if (direction === "down" && window[i].close < window[i - 1].close) directionalMoves += 1;
    if (direction === "up" && window[i].close > window[i - 1].close) directionalMoves += 1;
  }

  const first = window[0].close;
  const last = window[window.length - 1].close;
  const netTrend = direction === "down" ? last < first : last > first;
  return netTrend || directionalMoves >= Math.ceil((window.length - 1) * 0.6);
}

function hasPriorDecline(bars: Bar[], index: number, options: Required<DetectCandlestickPatternsOptions>): boolean {
  return closesTrend(bars, index, options.trendLookback, "down");
}

function hasPriorAdvance(bars: Bar[], index: number, options: Required<DetectCandlestickPatternsOptions>): boolean {
  return closesTrend(bars, index, options.trendLookback, "up");
}

export function hasPrimaryContinuationTrend(
  barsInput: Bar[],
  index: number,
  lookback: number,
  direction: ContinuationTrendDirection,
): boolean {
  const bars = normalizeBars(barsInput);
  const start = Math.max(0, index - lookback);
  const window = bars.slice(start, index);
  if (window.length < Math.min(3, lookback)) return false;

  let directionalMoves = 0;
  for (let i = 1; i < window.length; i += 1) {
    if (direction === "up" && window[i].close > window[i - 1].close) directionalMoves += 1;
    if (direction === "down" && window[i].close < window[i - 1].close) directionalMoves += 1;
  }

  const firstClose = window[0].close;
  const lastClose = window[window.length - 1].close;
  const netTrend = direction === "up" ? lastClose > firstClose : lastClose < firstClose;
  const moveThreshold = Math.ceil((window.length - 1) * 0.6);
  return netTrend && directionalMoves >= moveThreshold;
}

export function getPatternWindow(barsInput: Bar[], startIndex: number, endIndex: number): CandlePatternWindow | null {
  const bars = normalizeBars(barsInput);
  if (startIndex < 0 || endIndex < startIndex || endIndex >= bars.length) return null;

  const window = bars.slice(startIndex, endIndex + 1);
  if (window.length === 0 || !window.every((bar) => getMetrics(bar).range > 0)) return null;

  return {
    startIndex,
    endIndex,
    high: Math.max(...window.map((bar) => bar.high)),
    low: Math.min(...window.map((bar) => bar.low)),
  };
}

export function getContinuationConfirmation(
  barsInput: Bar[],
  patternStartIndex: number,
  patternEndIndex: number,
  direction: Exclude<CandlePatternDirection, "neutral">,
  optionsInput?: Pick<DetectCandlestickPatternsOptions, "activeLastBar">,
): ContinuationConfirmation | null {
  const bars = normalizeBars(barsInput);
  const patternWindow = getPatternWindow(bars, patternStartIndex, patternEndIndex);
  if (!patternWindow) return null;

  const confirmationIndex = patternEndIndex + 1;
  const confirmationBar = bars[confirmationIndex];
  const confirmationLevel = direction === "bullish" ? patternWindow.high : patternWindow.low;
  if (!confirmationBar || (optionsInput?.activeLastBar && confirmationIndex === bars.length - 1)) {
    return { confirmed: false, strength: "watch", confirmationLevel, confirmationMode: "unconfirmed" };
  }

  const closeBreak = direction === "bullish"
    ? confirmationBar.close > confirmationLevel
    : confirmationBar.close < confirmationLevel;
  const intrabarBreak = direction === "bullish"
    ? confirmationBar.high > confirmationLevel
    : confirmationBar.low < confirmationLevel;
  const confirmed = closeBreak || intrabarBreak;

  return {
    confirmed,
    strength: confirmed ? "confirmed" : "watch",
    confirmationLevel,
    confirmationMode: closeBreak ? "close_break" : intrabarBreak ? "intrabar_break" : "unconfirmed",
    confirmationTime: confirmed ? confirmationBar.time : undefined,
  };
}

export function hasGapUp(previous: Bar, current: Bar): boolean {
  return isValidBar(previous) && isValidBar(current) && getMetrics(previous).range > 0 && getMetrics(current).range > 0 && current.low > previous.high;
}

export function hasGapDown(previous: Bar, current: Bar): boolean {
  return isValidBar(previous) && isValidBar(current) && getMetrics(previous).range > 0 && getMetrics(current).range > 0 && current.high < previous.low;
}

export function isGapPreserved(previous: Bar, gapBar: Bar, testBar: Bar, direction: ContinuationTrendDirection): boolean {
  if (direction === "up") return hasGapUp(previous, gapBar) && isValidBar(testBar) && testBar.low > previous.high;
  return hasGapDown(previous, gapBar) && isValidBar(testBar) && testBar.high < previous.low;
}

export function isPiercingLineClose(previous: Bar, current: Bar, buffer = 0): boolean {
  if (!isValidBar(previous) || !isValidBar(current) || !isBearish(previous) || !isBullish(current)) return false;
  return current.close > (previous.open + previous.close) / 2 + buffer;
}

export function isThrustingLineClose(previous: Bar, current: Bar, buffer = 0): boolean {
  if (!isValidBar(previous) || !isValidBar(current) || !isBearish(previous) || !isBullish(current)) return false;
  const midpoint = (previous.open + previous.close) / 2;
  return current.close < midpoint - buffer && current.close > previous.close;
}

export function isOnNeckClose(previous: Bar, current: Bar, toleranceToRange = 0.1): boolean {
  if (!isValidBar(previous) || !isValidBar(current) || !isBearish(previous) || !isBullish(current)) return false;
  const range = previous.high - previous.low;
  return range > 0 && Math.abs(current.close - previous.low) <= range * toleranceToRange;
}

export function isInNeckClose(previous: Bar, current: Bar, maxPenetrationToBody = 0.25): boolean {
  if (!isValidBar(previous) || !isValidBar(current) || !isBearish(previous) || !isBullish(current)) return false;
  const previousBody = previous.open - previous.close;
  const midpoint = (previous.open + previous.close) / 2;
  const penetration = current.close - previous.close;
  return previousBody > 0 && penetration > 0 && penetration <= previousBody * maxPenetrationToBody && current.close < midpoint;
}

function confirmationFor(
  bars: Bar[],
  index: number,
  direction: Exclude<CandlePatternDirection, "neutral">,
  options: Required<DetectCandlestickPatternsOptions>,
): { strength: CandlePatternStrength; confirmationTime?: number; confirmed: boolean } {
  if (options.activeLastBar && index === bars.length - 1) {
    return { strength: "watch", confirmed: false };
  }

  const next = bars[index + 1];
  if (!next) {
    return { strength: "confirmed", confirmed: true };
  }

  const pattern = bars[index];
  const confirmed = direction === "bullish"
    ? next.close > pattern.high || (isBullish(next) && next.close > pattern.close)
    : next.close < pattern.low || (isBearish(next) && next.close < pattern.close);

  return {
    strength: confirmed ? "confirmed" : "watch",
    confirmationTime: confirmed ? next.time : undefined,
    confirmed,
  };
}

function roleFor(direction: CandlePatternDirection, strength: CandlePatternStrength): CandlePatternRole {
  if (direction === "bullish") return strength === "watch" ? "warning" : "entry";
  if (direction === "bearish") return strength === "watch" ? "warning" : "exit";
  return "warning";
}

function addSignal(ctx: PatternContext, signal: CandlePatternSignal): void {
  if (signal.confidence >= ctx.options.minConfidenceToDisplay) {
    ctx.signals.push(signal);
  }
}

function shapeEvidence(bar: Bar): Record<string, number | string | boolean | null> {
  const metrics = getMetrics(bar);
  return {
    open: round(bar.open),
    high: round(bar.high),
    low: round(bar.low),
    close: round(bar.close),
    bodyToRange: round(metrics.range > 0 ? metrics.body / metrics.range : 0),
    upperWickToBody: round(metrics.body > 0 ? metrics.upperWick / metrics.body : metrics.upperWick),
    lowerWickToBody: round(metrics.body > 0 ? metrics.lowerWick / metrics.body : metrics.lowerWick),
  };
}

function detectHammerFamily(ctx: PatternContext, index: number): void {
  const { bars, options } = ctx;
  const bar = bars[index];
  const metrics = getMetrics(bar);
  if (metrics.range <= 0 || metrics.body <= 0) return;

  const hammerShape =
    metrics.lowerWick / metrics.body >= options.longWickToBodyMin &&
    metrics.upperWick / metrics.range <= options.smallOppositeWickToRangeMax &&
    metrics.bodyHigh >= bar.low + metrics.range * 0.55;
  const invertedShape =
    metrics.upperWick / metrics.body >= options.longWickToBodyMin &&
    metrics.lowerWick / metrics.range <= options.smallOppositeWickToRangeMax &&
    metrics.bodyLow <= bar.low + metrics.range * 0.45;

  if (hammerShape && hasPriorDecline(bars, index, options)) {
    const confirmation = confirmationFor(bars, index, "bullish", options);
    addSignal(ctx, {
      id: "hammer",
      label: "Hammer",
      family: "reversal",
      direction: "bullish",
      strength: confirmation.strength,
      role: roleFor("bullish", confirmation.strength),
      time: bar.time,
      barIndex: index,
      confirmationTime: confirmation.confirmationTime,
      confidence: confirmation.confirmed ? 72 : 60,
      reasons: ["Long lower wick rejected lower prices after a prior decline"],
      evidence: { ...shapeEvidence(bar), priorDecline: true },
    });
  }

  if (hammerShape && hasPriorAdvance(bars, index, options)) {
    const confirmation = confirmationFor(bars, index, "bearish", options);
    addSignal(ctx, {
      id: "hanging_man",
      label: "Hanging Man",
      family: "reversal",
      direction: "bearish",
      strength: confirmation.strength,
      role: roleFor("bearish", confirmation.strength),
      time: bar.time,
      barIndex: index,
      confirmationTime: confirmation.confirmationTime,
      confidence: confirmation.confirmed ? 68 : 56,
      reasons: ["Long lower wick appeared after a prior advance, warning of buyer exhaustion"],
      evidence: { ...shapeEvidence(bar), priorAdvance: true },
    });
  }

  if (invertedShape && hasPriorDecline(bars, index, options)) {
    const confirmation = confirmationFor(bars, index, "bullish", options);
    addSignal(ctx, {
      id: "inverted_hammer",
      label: "Inverted Hammer",
      family: "reversal",
      direction: "bullish",
      strength: confirmation.strength,
      role: roleFor("bullish", confirmation.strength),
      time: bar.time,
      barIndex: index,
      confirmationTime: confirmation.confirmationTime,
      confidence: confirmation.confirmed ? 66 : 56,
      reasons: ["Long upper wick after a decline shows a bullish reversal attempt"],
      evidence: { ...shapeEvidence(bar), priorDecline: true },
    });
  }

  if (invertedShape && hasPriorAdvance(bars, index, options)) {
    const confirmation = confirmationFor(bars, index, "bearish", options);
    addSignal(ctx, {
      id: "shooting_star",
      label: "Shooting Star",
      family: "reversal",
      direction: "bearish",
      strength: confirmation.strength,
      role: roleFor("bearish", confirmation.strength),
      time: bar.time,
      barIndex: index,
      confirmationTime: confirmation.confirmationTime,
      confidence: confirmation.confirmed ? 72 : 60,
      reasons: ["Long upper wick rejected higher prices after a prior advance"],
      evidence: { ...shapeEvidence(bar), priorAdvance: true },
    });
  }
}

function detectDojiStar(ctx: PatternContext, index: number): void {
  const { bars, options } = ctx;
  const bar = bars[index];
  if (!isDoji(bar, options)) return;

  const priorDecline = hasPriorDecline(bars, index, options);
  const priorAdvance = hasPriorAdvance(bars, index, options);
  if (!priorDecline && !priorAdvance) return;

  addSignal(ctx, {
    id: "doji_star",
    label: "Doji Star",
    family: "reversal",
    direction: "neutral",
    strength: "watch",
    role: "warning",
    time: bar.time,
    barIndex: index,
    confidence: 55,
    reasons: [priorDecline ? "Doji after a prior decline shows downside indecision" : "Doji after a prior advance shows upside indecision"],
    evidence: { ...shapeEvidence(bar), priorDecline, priorAdvance },
  });
}

function detectTwoCandlePatterns(ctx: PatternContext, index: number): void {
  if (index < 1) return;
  const { bars, options } = ctx;
  const previous = bars[index - 1];
  const current = bars[index];
  const previousMidpoint = (previous.open + previous.close) / 2;

  if (
    hasPriorDecline(bars, index - 1, options) &&
    isBearish(previous) &&
    isBullish(current) &&
    current.open <= previous.close &&
    current.close >= previous.open
  ) {
    addSignal(ctx, {
      id: "bullish_engulfing",
      label: "Bullish Engulfing",
      family: "reversal",
      direction: "bullish",
      strength: "confirmed",
      role: "entry",
      time: current.time,
      barIndex: index,
      confidence: 78,
      reasons: ["Bullish candle fully engulfed the prior bearish body after a decline"],
      evidence: { previousOpen: round(previous.open), previousClose: round(previous.close), currentOpen: round(current.open), currentClose: round(current.close), priorDecline: true },
    });
  }

  if (
    hasPriorAdvance(bars, index - 1, options) &&
    isBullish(previous) &&
    isBearish(current) &&
    current.open >= previous.close &&
    current.close <= previous.open
  ) {
    addSignal(ctx, {
      id: "bearish_engulfing",
      label: "Bearish Engulfing",
      family: "reversal",
      direction: "bearish",
      strength: "confirmed",
      role: "exit",
      time: current.time,
      barIndex: index,
      confidence: 78,
      reasons: ["Bearish candle fully engulfed the prior bullish body after an advance"],
      evidence: { previousOpen: round(previous.open), previousClose: round(previous.close), currentOpen: round(current.open), currentClose: round(current.close), priorAdvance: true },
    });
  }

  if (
    hasPriorDecline(bars, index - 1, options) &&
    isBearish(previous) &&
    isBullish(current) &&
    current.open < previous.close &&
    current.close > previousMidpoint &&
    current.close < previous.open
  ) {
    addSignal(ctx, {
      id: "piercing_line",
      label: "Piercing Line",
      family: "reversal",
      direction: "bullish",
      strength: "confirmed",
      role: "entry",
      time: current.time,
      barIndex: index,
      confidence: 70,
      reasons: ["Bullish candle opened below the prior close and recovered beyond the prior body midpoint"],
      evidence: { previousMidpoint: round(previousMidpoint), currentClose: round(current.close), priorDecline: true },
    });
  }

  if (
    hasPriorAdvance(bars, index - 1, options) &&
    isBullish(previous) &&
    isBearish(current) &&
    current.open > previous.close &&
    current.close < previousMidpoint &&
    current.close > previous.open
  ) {
    addSignal(ctx, {
      id: "dark_cloud_cover",
      label: "Dark Cloud Cover",
      family: "reversal",
      direction: "bearish",
      strength: "confirmed",
      role: "exit",
      time: current.time,
      barIndex: index,
      confidence: 70,
      reasons: ["Bearish candle opened above the prior close and fell below the prior body midpoint"],
      evidence: { previousMidpoint: round(previousMidpoint), currentClose: round(current.close), priorAdvance: true },
    });
  }
}

function detectStarPatterns(ctx: PatternContext, index: number): void {
  if (index < 2) return;
  const { bars, options } = ctx;
  const first = bars[index - 2];
  const middle = bars[index - 1];
  const last = bars[index];
  const firstMidpoint = (first.open + first.close) / 2;
  const middleSmall = isSmallBody(middle, options) || isDoji(middle, options);

  if (
    hasPriorDecline(bars, index - 2, options) &&
    isBearish(first) &&
    isLongBody(first, options) &&
    middleSmall &&
    isBullish(last) &&
    last.close > firstMidpoint
  ) {
    addSignal(ctx, {
      id: "morning_star",
      label: isDoji(middle, options) ? "Morning Doji Star" : "Morning Star",
      family: "reversal",
      direction: "bullish",
      strength: "strong",
      role: "entry",
      time: last.time,
      barIndex: index,
      confirmationTime: last.time,
      confidence: isDoji(middle, options) ? 84 : 80,
      reasons: ["Three-candle bullish reversal recovered above the first candle midpoint after a decline"],
      evidence: { firstMidpoint: round(firstMidpoint), lastClose: round(last.close), middleDoji: isDoji(middle, options), priorDecline: true },
    });
  }

  if (
    hasPriorAdvance(bars, index - 2, options) &&
    isBullish(first) &&
    isLongBody(first, options) &&
    middleSmall &&
    isBearish(last) &&
    last.close < firstMidpoint
  ) {
    addSignal(ctx, {
      id: "evening_star",
      label: isDoji(middle, options) ? "Evening Doji Star" : "Evening Star",
      family: "reversal",
      direction: "bearish",
      strength: "strong",
      role: "exit",
      time: last.time,
      barIndex: index,
      confirmationTime: last.time,
      confidence: isDoji(middle, options) ? 84 : 80,
      reasons: ["Three-candle bearish reversal fell below the first candle midpoint after an advance"],
      evidence: { firstMidpoint: round(firstMidpoint), lastClose: round(last.close), middleDoji: isDoji(middle, options), priorAdvance: true },
    });
  }
}

function detectThreeSoldiersOrCrows(ctx: PatternContext, index: number): void {
  if (index < 2) return;
  const { bars, options } = ctx;
  const trio = [bars[index - 2], bars[index - 1], bars[index]];
  const allLongEnough = trio.every((bar) => bodyToRange(bar) >= 0.45);

  const soldiers = trio.every(isBullish) &&
    allLongEnough &&
    trio[1].close > trio[0].close &&
    trio[2].close > trio[1].close &&
    trio[1].open >= getMetrics(trio[0]).bodyLow && trio[1].open <= getMetrics(trio[0]).bodyHigh &&
    trio[2].open >= getMetrics(trio[1]).bodyLow && trio[2].open <= getMetrics(trio[1]).bodyHigh;

  if (soldiers && hasPriorDecline(bars, index - 2, options)) {
    addSignal(ctx, {
      id: "three_white_soldiers",
      label: "Three White Soldiers",
      family: "reversal",
      direction: "bullish",
      strength: "strong",
      role: "entry",
      time: trio[2].time,
      barIndex: index,
      confirmationTime: trio[2].time,
      confidence: 82,
      reasons: ["Three consecutive bullish candles confirmed upside reversal after a decline"],
      evidence: { firstClose: round(trio[0].close), secondClose: round(trio[1].close), thirdClose: round(trio[2].close), priorDecline: true },
    });
  }

  const crows = trio.every(isBearish) &&
    allLongEnough &&
    trio[1].close < trio[0].close &&
    trio[2].close < trio[1].close &&
    trio[1].open >= getMetrics(trio[0]).bodyLow && trio[1].open <= getMetrics(trio[0]).bodyHigh &&
    trio[2].open >= getMetrics(trio[1]).bodyLow && trio[2].open <= getMetrics(trio[1]).bodyHigh;

  if (crows && hasPriorAdvance(bars, index - 2, options)) {
    addSignal(ctx, {
      id: "three_black_crows",
      label: "Three Black Crows",
      family: "reversal",
      direction: "bearish",
      strength: "strong",
      role: "exit",
      time: trio[2].time,
      barIndex: index,
      confirmationTime: trio[2].time,
      confidence: 82,
      reasons: ["Three consecutive bearish candles confirmed downside reversal after an advance"],
      evidence: { firstClose: round(trio[0].close), secondClose: round(trio[1].close), thirdClose: round(trio[2].close), priorAdvance: true },
    });
  }
}

function detectInsideOutsidePatterns(ctx: PatternContext, index: number): void {
  if (index < 2) return;
  const { bars, options } = ctx;
  const first = bars[index - 2];
  const second = bars[index - 1];
  const third = bars[index];
  const firstMetrics = getMetrics(first);
  const secondMetrics = getMetrics(second);

  const secondInsideFirst = secondMetrics.bodyHigh <= firstMetrics.bodyHigh && secondMetrics.bodyLow >= firstMetrics.bodyLow;
  const secondOutsideFirst = secondMetrics.bodyHigh >= firstMetrics.bodyHigh && secondMetrics.bodyLow <= firstMetrics.bodyLow;

  if (
    hasPriorDecline(bars, index - 2, options) &&
    isBearish(first) &&
    secondInsideFirst &&
    isBullish(third) &&
    third.close > firstMetrics.bodyHigh
  ) {
    addSignal(ctx, {
      id: "three_inside_up",
      label: "Three Inside Up",
      family: "reversal",
      direction: "bullish",
      strength: "confirmed",
      role: "entry",
      time: third.time,
      barIndex: index,
      confirmationTime: third.time,
      confidence: 72,
      reasons: ["Inside candle was followed by a bullish close above the first candle body"],
      evidence: { firstBodyHigh: round(firstMetrics.bodyHigh), thirdClose: round(third.close), priorDecline: true },
    });
  }

  if (
    hasPriorAdvance(bars, index - 2, options) &&
    isBullish(first) &&
    secondInsideFirst &&
    isBearish(third) &&
    third.close < firstMetrics.bodyLow
  ) {
    addSignal(ctx, {
      id: "three_inside_down",
      label: "Three Inside Down",
      family: "reversal",
      direction: "bearish",
      strength: "confirmed",
      role: "exit",
      time: third.time,
      barIndex: index,
      confirmationTime: third.time,
      confidence: 72,
      reasons: ["Inside candle was followed by a bearish close below the first candle body"],
      evidence: { firstBodyLow: round(firstMetrics.bodyLow), thirdClose: round(third.close), priorAdvance: true },
    });
  }

  if (
    hasPriorDecline(bars, index - 2, options) &&
    isBearish(first) &&
    isBullish(second) &&
    secondOutsideFirst &&
    isBullish(third) &&
    third.close > second.close
  ) {
    addSignal(ctx, {
      id: "three_outside_up",
      label: "Three Outside Up",
      family: "reversal",
      direction: "bullish",
      strength: "strong",
      role: "entry",
      time: third.time,
      barIndex: index,
      confirmationTime: third.time,
      confidence: 82,
      reasons: ["Bullish engulfing was confirmed by another higher bullish close"],
      evidence: { engulfingClose: round(second.close), thirdClose: round(third.close), priorDecline: true },
    });
  }

  if (
    hasPriorAdvance(bars, index - 2, options) &&
    isBullish(first) &&
    isBearish(second) &&
    secondOutsideFirst &&
    isBearish(third) &&
    third.close < second.close
  ) {
    addSignal(ctx, {
      id: "three_outside_down",
      label: "Three Outside Down",
      family: "reversal",
      direction: "bearish",
      strength: "strong",
      role: "exit",
      time: third.time,
      barIndex: index,
      confirmationTime: third.time,
      confidence: 82,
      reasons: ["Bearish engulfing was confirmed by another lower bearish close"],
      evidence: { engulfingClose: round(second.close), thirdClose: round(third.close), priorAdvance: true },
    });
  }
}

function continuationEvidence(
  patternWindow: CandlePatternWindow,
  confirmation: ContinuationConfirmation,
  priorTrend: ContinuationTrendDirection,
  extra: Record<string, number | string | boolean | null> = {},
): Record<string, number | string | boolean | null> {
  return {
    patternHigh: round(patternWindow.high),
    patternLow: round(patternWindow.low),
    confirmationLevel: round(confirmation.confirmationLevel),
    confirmationMode: confirmation.confirmationMode,
    priorTrend,
    ...extra,
  };
}

function addContinuationSignal(
  ctx: PatternContext,
  params: {
    id: CandlePatternId;
    label: string;
    direction: Exclude<CandlePatternDirection, "neutral">;
    patternStartIndex: number;
    patternEndIndex: number;
    confidence: number;
    confirmedConfidence?: number;
    strongWhenConfirmed?: boolean;
    reasons: string[];
    priorTrend: ContinuationTrendDirection;
    evidence?: Record<string, number | string | boolean | null>;
  },
): void {
  const patternWindow = getPatternWindow(ctx.bars, params.patternStartIndex, params.patternEndIndex);
  const confirmation = getContinuationConfirmation(ctx.bars, params.patternStartIndex, params.patternEndIndex, params.direction, ctx.options);
  if (!patternWindow || !confirmation) return;

  const strength = confirmation.confirmed && params.strongWhenConfirmed ? "strong" : confirmation.strength;
  addSignal(ctx, {
    id: params.id,
    label: params.label,
    family: "continuation",
    direction: params.direction,
    strength,
    role: roleFor(params.direction, strength),
    time: ctx.bars[params.patternEndIndex].time,
    barIndex: params.patternEndIndex,
    confirmationTime: confirmation.confirmationTime,
    confidence: confirmation.confirmed ? params.confirmedConfidence ?? params.confidence + 10 : params.confidence,
    reasons: params.reasons,
    evidence: continuationEvidence(patternWindow, confirmation, params.priorTrend, params.evidence),
  });
}

function barsStayInsideRange(bars: Bar[], startIndex: number, endIndex: number, high: number, low: number): boolean {
  for (let index = startIndex; index <= endIndex; index += 1) {
    const bar = bars[index];
    if (!bar || bar.high > high || bar.low < low) return false;
  }
  return true;
}

function detectThreeMethodContinuations(ctx: PatternContext, index: number): void {
  if (index < 4) return;
  const { bars, options } = ctx;
  const startIndex = index - 4;
  const [first, second, third, fourth, fifth] = bars.slice(startIndex, index + 1);
  const firstMetrics = getMetrics(first);
  const innerBars = [second, third, fourth];
  const innerSmall = innerBars.every((bar) => isSmallBody(bar, options) && bar.high <= first.high && bar.low >= first.low);

  if (
    hasPrimaryContinuationTrend(bars, startIndex, options.trendLookback, "up") &&
    isBullish(first) &&
    isLongBody(first, options) &&
    innerSmall &&
    barsStayInsideRange(bars, startIndex + 1, index - 1, first.high, first.low) &&
    isBullish(fifth) &&
    fifth.close > first.close
  ) {
    addContinuationSignal(ctx, {
      id: "rising_three_methods",
      label: "Rising Three Methods",
      direction: "bullish",
      patternStartIndex: startIndex,
      patternEndIndex: index,
      confidence: 58,
      confirmedConfidence: 74,
      strongWhenConfirmed: true,
      reasons: ["Small pause candles stayed inside a long bullish candle during a primary uptrend"],
      priorTrend: "up",
      evidence: { firstBodyToRange: round(firstMetrics.body / firstMetrics.range), innerCandlesInsideFirstRange: true },
    });
  }

  if (
    hasPrimaryContinuationTrend(bars, startIndex, options.trendLookback, "down") &&
    isBearish(first) &&
    isLongBody(first, options) &&
    innerSmall &&
    barsStayInsideRange(bars, startIndex + 1, index - 1, first.high, first.low) &&
    isBearish(fifth) &&
    fifth.close < first.close
  ) {
    addContinuationSignal(ctx, {
      id: "falling_three_methods",
      label: "Falling Three Methods",
      direction: "bearish",
      patternStartIndex: startIndex,
      patternEndIndex: index,
      confidence: 58,
      confirmedConfidence: 74,
      strongWhenConfirmed: true,
      reasons: ["Small pause candles stayed inside a long bearish candle during a primary downtrend"],
      priorTrend: "down",
      evidence: { firstBodyToRange: round(firstMetrics.body / firstMetrics.range), innerCandlesInsideFirstRange: true },
    });
  }

  if (
    hasPrimaryContinuationTrend(bars, startIndex, options.trendLookback, "up") &&
    isBullish(first) &&
    isLongBody(first, options) &&
    isBullish(second) &&
    hasGapUp(first, second) &&
    [third, fourth].every((bar) => isSmallBody(bar, options) && bar.low > first.close) &&
    isBullish(fifth) &&
    fifth.close > Math.max(first.close, second.close, third.close, fourth.close)
  ) {
    addContinuationSignal(ctx, {
      id: "mat_hold",
      label: "Mat Hold",
      direction: "bullish",
      patternStartIndex: startIndex,
      patternEndIndex: index,
      confidence: 62,
      confirmedConfidence: 78,
      strongWhenConfirmed: true,
      reasons: ["Bullish gap and shallow pause held above the first candle close during a primary uptrend"],
      priorTrend: "up",
      evidence: { gapPreserved: true, pauseHeldAboveFirstClose: true },
    });
  }
}

function detectGapContinuations(ctx: PatternContext, index: number): void {
  if (index < 2) return;
  const { bars, options } = ctx;
  const startIndex = index - 2;
  const [first, second, third] = bars.slice(startIndex, index + 1);
  const secondMetrics = getMetrics(second);

  if (
    hasPrimaryContinuationTrend(bars, startIndex, options.trendLookback, "up") &&
    isBullish(first) &&
    isBullish(second) &&
    hasGapUp(first, second) &&
    isBearish(third) &&
    third.open <= secondMetrics.bodyHigh &&
    third.open >= secondMetrics.bodyLow &&
    third.close > first.high &&
    third.close < second.close
  ) {
    const id = third.close >= second.open ? "upside_tasuki_gap" : "upside_gap_three_methods";
    addContinuationSignal(ctx, {
      id,
      label: id === "upside_tasuki_gap" ? "Upside Tasuki Gap" : "Upside Gap Three Methods",
      direction: "bullish",
      patternStartIndex: startIndex,
      patternEndIndex: index,
      confidence: 57,
      confirmedConfidence: 70,
      reasons: ["Upside gap stayed open after a bearish reaction candle in a primary uptrend"],
      priorTrend: "up",
      evidence: { gapPreserved: isGapPreserved(first, second, third, "up"), gapHigh: round(first.high), reactionClose: round(third.close) },
    });
  }

  if (
    hasPrimaryContinuationTrend(bars, startIndex, options.trendLookback, "down") &&
    isBearish(first) &&
    isBearish(second) &&
    hasGapDown(first, second) &&
    isBullish(third) &&
    third.open >= secondMetrics.bodyLow &&
    third.open <= secondMetrics.bodyHigh &&
    third.close < first.low &&
    third.close > second.close
  ) {
    const id = third.close <= second.open ? "downside_tasuki_gap" : "downside_gap_three_methods";
    addContinuationSignal(ctx, {
      id,
      label: id === "downside_tasuki_gap" ? "Downside Tasuki Gap" : "Downside Gap Three Methods",
      direction: "bearish",
      patternStartIndex: startIndex,
      patternEndIndex: index,
      confidence: 57,
      confirmedConfidence: 70,
      reasons: ["Downside gap stayed open after a bullish reaction candle in a primary downtrend"],
      priorTrend: "down",
      evidence: { gapPreserved: isGapPreserved(first, second, third, "down"), gapLow: round(first.low), reactionClose: round(third.close) },
    });
  }
}

function detectBearishWeakResponseContinuations(ctx: PatternContext, index: number): void {
  if (index < 1) return;
  const { bars, options } = ctx;
  const previous = bars[index - 1];
  const current = bars[index];
  if (!hasPrimaryContinuationTrend(bars, index - 1, options.trendLookback, "down") || !isLongBody(previous, options)) return;

  const common = {
    direction: "bearish" as const,
    patternStartIndex: index - 1,
    patternEndIndex: index,
    priorTrend: "down" as const,
  };

  if (isOnNeckClose(previous, current)) {
    addContinuationSignal(ctx, {
      ...common,
      id: "on_neck_line",
      label: "On Neck Line",
      confidence: 56,
      confirmedConfidence: 66,
      reasons: ["Bullish response closed near the prior low after a long bearish candle in a primary downtrend"],
      evidence: { priorLow: round(previous.low), responseClose: round(current.close), midpointRespected: current.close < getMetrics(previous).midpoint },
    });
    return;
  }

  if (isInNeckClose(previous, current)) {
    addContinuationSignal(ctx, {
      ...common,
      id: "in_neck_line",
      label: "In Neck Line",
      confidence: 56,
      confirmedConfidence: 66,
      reasons: ["Bullish response only slightly penetrated the prior bearish body in a primary downtrend"],
      evidence: { priorClose: round(previous.close), responseClose: round(current.close), midpointRespected: current.close < getMetrics(previous).midpoint },
    });
    return;
  }

  if (isThrustingLineClose(previous, current)) {
    addContinuationSignal(ctx, {
      ...common,
      id: "thrusting_line",
      label: "Thrusting Line",
      confidence: 58,
      confirmedConfidence: 68,
      reasons: ["Bullish response failed below the prior bearish candle midpoint in a primary downtrend"],
      evidence: { previousMidpoint: round(getMetrics(previous).midpoint), responseClose: round(current.close), midpointRespected: true },
    });
  }
}

function signalPriority(signal: CandlePatternSignal): number {
  const strengthPriority = signal.strength === "strong" ? 3 : signal.strength === "confirmed" ? 2 : 1;
  return strengthPriority * 100 + signal.confidence;
}

export function detectCandlestickPatterns(
  barsInput: Bar[],
  optionsInput?: DetectCandlestickPatternsOptions,
): CandlePatternSignal[] {
  const bars = normalizeBars(barsInput);
  const options = mergeOptions(optionsInput);
  const ctx: PatternContext = { bars, options, signals: [] };

  for (let index = 0; index < bars.length; index += 1) {
    detectHammerFamily(ctx, index);
    detectDojiStar(ctx, index);
    detectTwoCandlePatterns(ctx, index);
    detectStarPatterns(ctx, index);
    detectThreeSoldiersOrCrows(ctx, index);
    detectInsideOutsidePatterns(ctx, index);
    detectThreeMethodContinuations(ctx, index);
    detectGapContinuations(ctx, index);
    detectBearishWeakResponseContinuations(ctx, index);
  }

  return ctx.signals.sort((left, right) =>
    left.time - right.time ||
    signalPriority(right) - signalPriority(left) ||
    left.id.localeCompare(right.id)
  );
}
