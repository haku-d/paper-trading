import { type Bar, type Quote } from "@/lib/market-data/types";
import {
  type TradeCandidateMarkerId,
  type TradeCandidateSignal,
  type TradeCandidateStrength,
} from "./trade-candidate-markers";
import { evaluateRiskDecision } from "./risk-evaluation";
import { type RiskEvaluationInput } from "./risk-policy";
import { DEFAULT_TRADING_PROFILE, type TradingProfileSnapshot } from "./trading-profile";
import { getXtseSession } from "./xtse-calendar";

const ENTRY_MARKER_PRIORITY: readonly TradeCandidateMarkerId[] = [
  "momentum_breakout",
  "breakout_candidate",
  "range_expansion",
  "vwap_reclaim",
  "sma_reclaim",
  "candle_pattern_entry",
  "volume_expansion",
];

const STRENGTH_PRIORITY: Record<TradeCandidateStrength, number> = {
  watch: 0,
  confirmed: 1,
  strong: 2,
};

const LATE_ENTRY_START_MINUTES = 14 * 60;
const LATE_VWAP_RECLAIM_MIN_DISTANCE_BPS = 25;
const LATE_VWAP_RECLAIM_MIN_DISTANCE_ATR_MULTIPLE = 0.75;

export type ChartEntrySignalSkipReason =
  | "NO_CHART_SIGNAL"
  | "OUT_ONLY"
  | "WATCH_ONLY"
  | "STALE_SIGNAL"
  | "OUT_SIGNAL_VETO"
  | "UNMAPPED_SIGNAL";

export type ChartEntrySignalSelection =
  | { action: "SELECTED"; signal: TradeCandidateSignal }
  | { action: "SKIPPED"; reason: ChartEntrySignalSkipReason; signal?: TradeCandidateSignal };

export type SelectChartEntrySignalOptions = {
  minStrength?: Exclude<TradeCandidateStrength, "watch">;
  requireLatestBar?: boolean;
  vetoSameBarOutSignal?: boolean;
  enabledEntrySignalIds?: readonly TradeCandidateMarkerId[];
};

export type ChartEntrySequenceState = {
  hasActiveEntryOrder?: boolean;
  hasActivePlan?: boolean;
  hasOpenPosition?: boolean;
  hasOpenTrade?: boolean;
  inCooldown?: boolean;
  latestExitSignalTime?: number | null;
};

export type ChartEntrySequenceOutcome =
  | "ENTER"
  | "ENTRY_ALREADY_PENDING"
  | "PYRAMIDING_DISABLED"
  | "EXIT_INDICATED"
  | "COOLDOWN"
  | "IGNORE_DUPLICATE";

export type ChartEntrySequenceDecision = {
  outcome: ChartEntrySequenceOutcome;
  signal: TradeCandidateSignal;
  reason: string;
};

export type ChartSignalQualityReason =
  | "QUOTE_STALE_OR_INVALID"
  | "INSUFFICIENT_BARS"
  | "INVALID_ENTRY_STOP_TARGET"
  | "STOP_DISTANCE_OUTSIDE_ATR_RANGE"
  | "SIGNAL_BELOW_THRESHOLD"
  | "PRICE_OUTSIDE_MANDATE"
  | "LIQUIDITY_BELOW_ADV"
  | "SPREAD_TOO_WIDE"
  | "LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL"
  | "ENTRY_OUTSIDE_SESSION_WINDOW"
  | "ENTRY_AFTER_FORCED_EXIT_CUTOFF";

export type ChartSignalQualityFactor = {
  name: string;
  score: number;
  max: number;
  reasons: string[];
};

export type ChartSignalQualityDecision = {
  passed: boolean;
  rejectedReasons: ChartSignalQualityReason[];
  score: number;
  factors: ChartSignalQualityFactor[];
};

export type ChartSignalAllocationPreview = {
  symbol: string;
  entryPrice: string;
  stopPrice: string;
  targetPrice: string;
  approvedQty: string | null;
  riskAmount: string | null;
  buyingPowerRequired: string | null;
  buyingPowerPercentOfEquity: number | null;
  outcome: "APPROVED" | "REJECTED";
  reasonCodes: string[];
};

export type SequentialChartSignalAllocationPreviewRequest = {
  riskInput: RiskEvaluationInput;
  /** Lower priority values are evaluated first. Ties are broken deterministically by score, symbol, then bar time. */
  priority?: number;
};

export type SequentialChartSignalAllocationPreview = ChartSignalAllocationPreview & {
  priority: number;
  riskInput: RiskEvaluationInput;
};

export type ChartSignalQualityInput = {
  signal: TradeCandidateSignal;
  quote: Quote;
  bars: readonly Bar[];
  dailyBars?: readonly Bar[];
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  asOf?: Date;
  profile?: TradingProfileSnapshot;
  minConfidence?: number;
  minStrength?: Exclude<TradeCandidateStrength, "watch">;
  minBars?: number;
};

function latestCompletedBarIndex(bars: readonly Bar[]): number | null {
  if (bars.length === 0) return null;
  let latestIndex = 0;
  for (let index = 1; index < bars.length; index += 1) {
    if (bars[index].time >= bars[latestIndex].time) latestIndex = index;
  }
  return latestIndex;
}

function markerPriority(id: TradeCandidateMarkerId): number {
  const index = ENTRY_MARKER_PRIORITY.indexOf(id);
  return index === -1 ? ENTRY_MARKER_PRIORITY.length : index;
}

function isStrengthAtLeast(strength: TradeCandidateStrength, minimum: Exclude<TradeCandidateStrength, "watch">): boolean {
  return STRENGTH_PRIORITY[strength] >= STRENGTH_PRIORITY[minimum];
}

function sortEntryCandidates(left: TradeCandidateSignal, right: TradeCandidateSignal): number {
  return STRENGTH_PRIORITY[right.strength] - STRENGTH_PRIORITY[left.strength] ||
    right.confidence - left.confidence ||
    markerPriority(left.id) - markerPriority(right.id) ||
    left.time - right.time ||
    left.id.localeCompare(right.id);
}

export function selectChartEntrySignal(
  signals: readonly TradeCandidateSignal[],
  bars: readonly Bar[],
  options: SelectChartEntrySignalOptions = {},
): ChartEntrySignalSelection {
  if (signals.length === 0) return { action: "SKIPPED", reason: "NO_CHART_SIGNAL" };

  const minStrength = options.minStrength ?? "confirmed";
  const requireLatestBar = options.requireLatestBar ?? true;
  const vetoSameBarOutSignal = options.vetoSameBarOutSignal ?? true;
  const enabled = new Set(options.enabledEntrySignalIds ?? ENTRY_MARKER_PRIORITY);
  const latestIndex = latestCompletedBarIndex(bars);
  const latestBar = latestIndex === null ? null : bars[latestIndex];
  const outSignals = signals.filter((signal) => signal.direction === "out");
  const inSignals = signals.filter((signal) => signal.direction === "in");

  if (inSignals.length === 0) {
    return { action: "SKIPPED", reason: outSignals.length > 0 ? "OUT_ONLY" : "NO_CHART_SIGNAL", signal: outSignals.at(-1) };
  }

  const latestInSignal = [...inSignals].sort((left, right) => right.time - left.time || right.confidence - left.confidence)[0];
  const newerOutSignal = outSignals
    .filter((signal) => signal.time > latestInSignal.time)
    .sort((left, right) => right.time - left.time)[0];
  if (newerOutSignal) {
    return { action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: newerOutSignal };
  }

  if (vetoSameBarOutSignal && outSignals.some((signal) => signal.time === latestInSignal.time || signal.barIndex === latestInSignal.barIndex)) {
    const sameBarOut = outSignals.find((signal) => signal.time === latestInSignal.time || signal.barIndex === latestInSignal.barIndex);
    return { action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: sameBarOut };
  }

  const latestBarInSignals = requireLatestBar && latestBar
    ? inSignals.filter((signal) => signal.time === latestBar.time || signal.barIndex === latestIndex)
    : inSignals;
  if (latestBarInSignals.length === 0) {
    return { action: "SKIPPED", reason: "STALE_SIGNAL", signal: latestInSignal };
  }

  const enabledSignals = latestBarInSignals.filter((signal) => enabled.has(signal.id));
  if (enabledSignals.length === 0) {
    return { action: "SKIPPED", reason: "UNMAPPED_SIGNAL", signal: latestBarInSignals[0] };
  }

  const actionable = enabledSignals.filter((signal) => isStrengthAtLeast(signal.strength, minStrength));
  if (actionable.length === 0) {
    return { action: "SKIPPED", reason: "WATCH_ONLY", signal: enabledSignals.sort(sortEntryCandidates)[0] };
  }

  return { action: "SELECTED", signal: actionable.sort(sortEntryCandidates)[0] };
}

function addQualityReason(reasons: Set<ChartSignalQualityReason>, reason: ChartSignalQualityReason): void {
  reasons.add(reason);
}

function averageVolume(bars: readonly Bar[]): number {
  if (bars.length === 0) return 0;
  return bars.reduce((sum, bar) => sum + bar.volume, 0) / bars.length;
}

function calculateAtr14(bars: readonly Bar[]): number | null {
  if (bars.length < 15) return null;
  const trueRanges = bars.slice(1).map((bar, index) => {
    const previousClose = bars[index].close;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previousClose),
      Math.abs(bar.low - previousClose),
    );
  });
  const recent = trueRanges.slice(-14);
  return recent.reduce((sum, value) => sum + value, 0) / recent.length;
}

function quoteAgeMs(quote: Quote, asOf: Date): number | null {
  const updatedAt = Date.parse(quote.updatedAt);
  if (!Number.isFinite(updatedAt)) return null;
  return Math.max(0, asOf.getTime() - updatedAt);
}

function spreadBps(quote: Quote): number | null {
  if (!quote.bidPrice || !quote.askPrice || quote.bidPrice <= 0 || quote.askPrice <= 0 || quote.askPrice < quote.bidPrice) {
    return null;
  }
  const midpoint = (quote.bidPrice + quote.askPrice) / 2;
  if (midpoint <= 0) return null;
  return ((quote.askPrice - quote.bidPrice) / midpoint) * 10_000;
}

function factor(name: string, passed: boolean, max: number, reason: string): ChartSignalQualityFactor {
  return { name, score: passed ? max : 0, max, reasons: passed ? [] : [reason] };
}

function torontoMinutesAfterMidnight(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

function isWithinConfiguredEntrySession(date: Date, profile: TradingProfileSnapshot): boolean {
  const minutes = torontoMinutesAfterMidnight(date);
  return minutes >= profile.session.entryStartMinutes && minutes <= profile.session.entryEndMinutes;
}

function isLateEntrySession(date: Date): boolean {
  return torontoMinutesAfterMidnight(date) >= LATE_ENTRY_START_MINUTES;
}

function minimumLateVwapReclaimDistance(input: {
  entryPrice: number;
  atr14: number | null;
  profile: TradingProfileSnapshot;
}): number {
  return Math.max(
    input.profile.quality.minStopCents / 100,
    input.entryPrice * (LATE_VWAP_RECLAIM_MIN_DISTANCE_BPS / 10_000),
    input.atr14 && input.atr14 > 0 ? input.atr14 * input.profile.quality.minStopAtrMultiple : 0,
    input.atr14 && input.atr14 > 0 ? input.atr14 * LATE_VWAP_RECLAIM_MIN_DISTANCE_ATR_MULTIPLE : 0,
  );
}

function percentOfEquity(amount: string, equity: string): number | null {
  const amountNumber = Number(amount);
  const equityNumber = Number(equity);
  if (!Number.isFinite(amountNumber) || !Number.isFinite(equityNumber) || equityNumber <= 0) return null;
  return (amountNumber / equityNumber) * 100;
}

export function buildChartSignalAllocationPreview(input: RiskEvaluationInput): ChartSignalAllocationPreview {
  const decision = evaluateRiskDecision(input);
  if (decision.outcome === "REJECT") {
    return {
      symbol: input.proposedTrade.symbol,
      entryPrice: input.proposedTrade.entryPrice,
      stopPrice: input.proposedTrade.stopPrice,
      targetPrice: input.proposedTrade.targetPrice,
      approvedQty: null,
      riskAmount: null,
      buyingPowerRequired: null,
      buyingPowerPercentOfEquity: null,
      outcome: "REJECTED",
      reasonCodes: decision.reasonCodes,
    };
  }

  return {
    symbol: input.proposedTrade.symbol,
    entryPrice: input.proposedTrade.entryPrice,
    stopPrice: input.proposedTrade.stopPrice,
    targetPrice: input.proposedTrade.targetPrice,
    approvedQty: decision.approvedQty,
    riskAmount: decision.riskAmount,
    buyingPowerRequired: decision.buyingPowerRequired,
    buyingPowerPercentOfEquity: percentOfEquity(decision.buyingPowerRequired, input.account.equity),
    outcome: "APPROVED",
    reasonCodes: [],
  };
}

function decimalFixed(value: number): string {
  return Math.max(0, value).toFixed(4);
}

function numericDecimal(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sortSequentialPreviewRequests(
  left: SequentialChartSignalAllocationPreviewRequest & { index: number },
  right: SequentialChartSignalAllocationPreviewRequest & { index: number },
): number {
  return (left.priority ?? left.index) - (right.priority ?? right.index) ||
    right.riskInput.candidate.score - left.riskInput.candidate.score ||
    left.riskInput.candidate.symbol.localeCompare(right.riskInput.candidate.symbol) ||
    left.riskInput.candidate.barTime.localeCompare(right.riskInput.candidate.barTime) ||
    left.index - right.index;
}

function applyApprovedPreviewReservation(
  input: RiskEvaluationInput,
  preview: ChartSignalAllocationPreview,
  cumulative: { cashReserved: number; grossExposureReserved: number; openRiskReserved: number; symbolExposureReserved: Map<string, number> },
): void {
  if (preview.outcome !== "APPROVED" || !preview.buyingPowerRequired || !preview.riskAmount) return;
  const buyingPowerRequired = numericDecimal(preview.buyingPowerRequired);
  const riskAmount = numericDecimal(preview.riskAmount);
  cumulative.cashReserved += buyingPowerRequired;
  cumulative.grossExposureReserved += buyingPowerRequired;
  cumulative.openRiskReserved += riskAmount;
  const symbol = input.proposedTrade.symbol;
  cumulative.symbolExposureReserved.set(symbol, (cumulative.symbolExposureReserved.get(symbol) ?? 0) + buyingPowerRequired);
}

function riskInputWithCumulativeReservations(
  input: RiskEvaluationInput,
  cumulative: { cashReserved: number; grossExposureReserved: number; openRiskReserved: number; symbolExposureReserved: Map<string, number> },
): RiskEvaluationInput {
  const symbolReserved = cumulative.symbolExposureReserved.get(input.proposedTrade.symbol) ?? 0;
  return {
    ...input,
    account: {
      ...input.account,
      cashAvailable: decimalFixed(numericDecimal(input.account.cashAvailable) - cumulative.cashReserved),
    },
    portfolio: {
      ...input.portfolio,
      openRiskAmount: decimalFixed(numericDecimal(input.portfolio.openRiskAmount) + cumulative.openRiskReserved),
      grossExposureAmount: decimalFixed(numericDecimal(input.portfolio.grossExposureAmount) + cumulative.grossExposureReserved),
      symbolExposureAmount: decimalFixed(numericDecimal(input.portfolio.symbolExposureAmount) + symbolReserved),
    },
  };
}

export function buildSequentialChartSignalAllocationPreviews(
  requests: readonly SequentialChartSignalAllocationPreviewRequest[],
): SequentialChartSignalAllocationPreview[] {
  const cumulative = {
    cashReserved: 0,
    grossExposureReserved: 0,
    openRiskReserved: 0,
    symbolExposureReserved: new Map<string, number>(),
  };

  return requests
    .map((request, index) => ({ ...request, index }))
    .sort(sortSequentialPreviewRequests)
    .map((request) => {
      const adjustedRiskInput = riskInputWithCumulativeReservations(request.riskInput, cumulative);
      const preview = buildChartSignalAllocationPreview(adjustedRiskInput);
      applyApprovedPreviewReservation(adjustedRiskInput, preview, cumulative);
      return {
        ...preview,
        priority: request.priority ?? request.index,
        riskInput: adjustedRiskInput,
      };
    });
}

export function evaluateChartSignalQuality(input: ChartSignalQualityInput): ChartSignalQualityDecision {
  const profile = input.profile ?? DEFAULT_TRADING_PROFILE;
  const asOf = input.asOf ?? new Date();
  const minBars = input.minBars ?? 30;
  const minConfidence = input.minConfidence ?? 60;
  const minStrength = input.minStrength ?? "confirmed";
  const reasons = new Set<ChartSignalQualityReason>();
  const factors: ChartSignalQualityFactor[] = [];

  const signalThresholdPassed = input.signal.direction === "in" &&
    isStrengthAtLeast(input.signal.strength, minStrength) &&
    input.signal.confidence >= minConfidence;
  if (!signalThresholdPassed) addQualityReason(reasons, "SIGNAL_BELOW_THRESHOLD");
  factors.push(factor("signal", signalThresholdPassed, 25, "Signal is below autonomous threshold"));

  const age = quoteAgeMs(input.quote, asOf);
  const quoteValid = Number.isFinite(input.quote.price) && input.quote.price > 0 &&
    age !== null && age <= profile.dataQuality.maxQuoteAgeMs;
  if (!quoteValid) addQualityReason(reasons, "QUOTE_STALE_OR_INVALID");
  factors.push(factor("quote", quoteValid, 15, "Quote is stale or invalid"));

  const barsValid = input.bars.length >= minBars;
  if (!barsValid) addQualityReason(reasons, "INSUFFICIENT_BARS");
  factors.push(factor("bars", barsValid, 10, "Insufficient completed entry-interval bars"));

  const atr14 = calculateAtr14(input.bars);
  const riskDistance = input.entryPrice - input.stopPrice;
  const stopAtrMultiple = atr14 && atr14 > 0 ? riskDistance / atr14 : null;
  const stopDistanceMeetsAtrMinimum = stopAtrMultiple === null ||
    stopAtrMultiple + 1e-9 >= profile.quality.minStopAtrMultiple;
  const entryStopTargetValid = Number.isFinite(input.entryPrice) &&
    Number.isFinite(input.stopPrice) &&
    Number.isFinite(input.targetPrice) &&
    input.entryPrice > 0 &&
    input.stopPrice > 0 &&
    input.targetPrice > 0 &&
    input.stopPrice < input.entryPrice &&
    input.targetPrice > input.entryPrice &&
    riskDistance * 100 + 1e-9 >= profile.quality.minStopCents &&
    (input.targetPrice - input.entryPrice) * 100 + 1e-9 >= profile.quality.minRewardCents &&
    ((input.targetPrice - input.entryPrice) / riskDistance) + 1e-9 >= profile.quality.minRewardRisk &&
    stopDistanceMeetsAtrMinimum;
  const rewardDistance = input.targetPrice - input.entryPrice;
  const lateVwapReclaimDistance = minimumLateVwapReclaimDistance({ entryPrice: input.entryPrice, atr14, profile });
  const lateVwapReclaimDistancePassed = input.signal.id !== "vwap_reclaim" ||
    !isLateEntrySession(asOf) ||
    (
      riskDistance + 1e-9 >= lateVwapReclaimDistance &&
      rewardDistance + 1e-9 >= lateVwapReclaimDistance * profile.quality.minRewardRisk
    );
  if (!entryStopTargetValid) addQualityReason(reasons, "INVALID_ENTRY_STOP_TARGET");
  if (!stopDistanceMeetsAtrMinimum) addQualityReason(reasons, "STOP_DISTANCE_OUTSIDE_ATR_RANGE");
  if (!lateVwapReclaimDistancePassed) addQualityReason(reasons, "LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL");
  factors.push(factor("planPrices", entryStopTargetValid && lateVwapReclaimDistancePassed, 20, "Entry/stop/target are invalid, below minimum reward-risk, below minimum stop ATR distance, or too small for a late VWAP reclaim"));

  const priceWithinMandate = input.entryPrice >= profile.mandate.minPriceCad && input.entryPrice <= profile.mandate.maxPriceCad;
  if (!priceWithinMandate) addQualityReason(reasons, "PRICE_OUTSIDE_MANDATE");
  factors.push(factor("mandatePrice", priceWithinMandate, 10, "Entry price is outside mandate"));

  const adv = averageVolume((input.dailyBars ?? []).slice(-20));
  const liquidityPassed = input.dailyBars === undefined || adv >= profile.mandate.minAdv20Shares;
  if (!liquidityPassed) addQualityReason(reasons, "LIQUIDITY_BELOW_ADV");
  factors.push(factor("liquidity", liquidityPassed, 10, "Average daily volume is below mandate"));

  const currentSpreadBps = spreadBps(input.quote);
  const spreadPassed = currentSpreadBps === null
    ? profile.dataQuality.allowMissingSpreadInSandbox
    : currentSpreadBps <= profile.quality.maxCurrentSpreadBps;
  if (!spreadPassed) addQualityReason(reasons, "SPREAD_TOO_WIDE");
  factors.push(factor("spread", spreadPassed, 5, "Current spread is too wide"));

  const session = getXtseSession(asOf);
  const beforeForcedExit = Boolean(session.forcedExitAt && asOf.getTime() < session.forcedExitAt.getTime());
  const withinEntrySession = isWithinConfiguredEntrySession(asOf, profile);
  if (!withinEntrySession) addQualityReason(reasons, "ENTRY_OUTSIDE_SESSION_WINDOW");
  if (!beforeForcedExit) addQualityReason(reasons, "ENTRY_AFTER_FORCED_EXIT_CUTOFF");
  factors.push(factor("session", beforeForcedExit && withinEntrySession, 5, "Entry is outside the configured entry session or at/after forced-exit cutoff"));

  return {
    passed: reasons.size === 0,
    rejectedReasons: [...reasons].sort(),
    score: factors.reduce((sum, item) => sum + item.score, 0),
    factors,
  };
}

export function classifyChartEntrySequence(
  signal: TradeCandidateSignal,
  state: ChartEntrySequenceState = {},
): ChartEntrySequenceDecision {
  if (state.latestExitSignalTime !== null && state.latestExitSignalTime !== undefined && state.latestExitSignalTime >= signal.time) {
    return { outcome: "EXIT_INDICATED", signal, reason: "A newer or same-time exit signal suppresses entry" };
  }

  if (state.inCooldown) {
    return { outcome: "COOLDOWN", signal, reason: "Entry cooldown is active" };
  }

  if (state.hasActiveEntryOrder || state.hasActivePlan) {
    return { outcome: "ENTRY_ALREADY_PENDING", signal, reason: "An entry order or plan is already active" };
  }

  if (state.hasOpenPosition || state.hasOpenTrade) {
    return { outcome: "PYRAMIDING_DISABLED", signal, reason: "A position or trade is already open; pyramiding is disabled" };
  }

  return { outcome: "ENTER", signal, reason: "Fresh chart entry signal while flat" };
}
