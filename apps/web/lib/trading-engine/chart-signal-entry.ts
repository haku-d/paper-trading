import { type Bar, type Quote } from "@/lib/market-data/types";
import {
  type TradeCandidateMarkerId,
  type TradeCandidateSignal,
  type TradeCandidateStrength,
} from "./trade-candidate-markers";
import { evaluateRiskDecision } from "./risk-evaluation";
import { type RiskEvaluationInput } from "./risk-policy";
import { DEFAULT_TRADING_PROFILE, ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID, type TradingProfileSnapshot } from "./trading-profile";
import { getXtseSession, getZonedPartsForTimeZone, isXtseEntryWindowOpen, XTSE_TIMEZONE } from "./xtse-calendar";
import { validateChartMarketSnapshot, type ChartMarketDataReason } from "./chart-market-snapshot";
import { calculateChartAtr14, CHART_ATR_MIN_BARS } from "./chart-entry-volatility";
import { evaluateChartDailyLiquidity, type ChartDailyLiquidityReason } from "./chart-daily-liquidity";
import { evaluateMomentumSetupGates, type MomentumSetupGateReason } from "./momentum-setup-policy";

const ENTRY_MARKER_PRIORITY: readonly TradeCandidateMarkerId[] = [
  "liquidity_sweep_fvg_bullish",
  "liquidity_sweep_displacement_bullish",
  "fvg_retrace_bullish",
  "liquidity_sweep_bullish",
];

const STRENGTH_PRIORITY: Record<TradeCandidateStrength, number> = {
  watch: 0,
  confirmed: 1,
  strong: 2,
};

const LATE_ENTRY_START_MINUTES = 14 * 60;
const LATE_VWAP_RECLAIM_MIN_DISTANCE_BPS = 25;
const LATE_VWAP_RECLAIM_MIN_DISTANCE_ATR_MULTIPLE = 0.75;
// Inclusive policy bounds tolerate floating-point arithmetic, not meaningful price differences.
const BRACKET_COMPARISON_TOLERANCE = 1e-9;

export type ChartEntrySignalSkipReason =
  | "NO_CHART_SIGNAL"
  | "NO_COMPLETED_BAR"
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
  /** Defaults to true. False selects the newest actionable signal on any supplied bar. */
  requireLatestBar?: boolean;
  vetoSameBarOutSignal?: boolean;
  /**
   * Maximum number of bars ahead of the reference in-signal at which a coherent
   * out-signal will still veto entry. Defaults to Infinity (current behavior:
   * any future out-signal vetoes). Set to 0 to disable the future-bar veto
   * entirely (only same-bar out-signals, if enabled, will veto). The window
   * is measured in bar-index distance; out-signals at the same or earlier
   * bar than the reference are not subject to this limit.
   */
  vetoOutSignalBarsAhead?: number;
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

export type ChartSignalQualityReason = ChartMarketDataReason | ChartDailyLiquidityReason
  | "QUOTE_STALE_OR_INVALID"
  | "INSUFFICIENT_BARS"
  | "INVALID_ENTRY_STOP_TARGET"
  | "STOP_DISTANCE_OUTSIDE_ATR_RANGE"
  | "ATR_UNAVAILABLE"
  | "STOP_DISTANCE_BELOW_MINIMUM"
  | "REWARD_DISTANCE_BELOW_MINIMUM"
  | "REWARD_RISK_BELOW_MINIMUM"
  | "STOP_DISTANCE_BELOW_MIN_ATR"
  | "STOP_DISTANCE_ABOVE_MAX_ATR"
  | "SIGNAL_BELOW_THRESHOLD"
  | "PRICE_OUTSIDE_MANDATE"

  | "SPREAD_TOO_WIDE"
  | "SPREAD_UNAVAILABLE"
  | "SPREAD_INVALID"
  | "LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL"
  | "ENTRY_OUTSIDE_SESSION_WINDOW"
  | "ENTRY_AFTER_FORCED_EXIT_CUTOFF"
  | MomentumSetupGateReason;

export type ChartSignalBracketEvidence = {
  atr14: number | null;
  riskDistance: number | null;
  rewardDistance: number | null;
  stopAtrMultiple: number | null;
  rewardRisk: number | null;
  minStopAtrMultiple: number;
  maxStopAtrMultiple: number;
  minStopBps: number;
  minRewardBps: number;
  minRewardRisk: number;
  lateVwapReclaimDistance: number | null;
  comparisonTolerance: number;
};

export type ChartSignalSpreadEvidence = {
  status: "VALID" | "MISSING" | "INVALID";
  bidPrice: number | string | null;
  askPrice: number | string | null;
  midpoint: number | null;
  spreadBps: number | null;
  maxSpreadBps: number;
  executionContext: "SANDBOX" | "PAPER" | "LIVE" | null;
  profileAllowsMissingSpread: boolean;
  missingSpreadAllowed: boolean;
  comparisonTolerance: number;
};

export type ChartSignalQualityFactor = {
  name: string;
  score: number;
  max: number;
  reasons: string[];
  evidence?: ReturnType<typeof validateChartMarketSnapshot>["evidence"] | ReturnType<typeof evaluateChartDailyLiquidity>["evidence"] | ChartSignalBracketEvidence | ChartSignalSpreadEvidence | Record<string, number | string | boolean | null>;
};

export type ChartSignalQualityDecision = {
  passed: boolean;
  rejectedReasons: ChartSignalQualityReason[];
  score: number;
  factors: ChartSignalQualityFactor[];
  marketData?: ReturnType<typeof validateChartMarketSnapshot>;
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
  entryInterval?: "2m" | "5m";
  /** Confirmed by the caller; absence never grants the missing-spread exception. */
  executionContext?: "SANDBOX" | "PAPER" | "LIVE";
};

function latestSuppliedBarIndex(bars: readonly Bar[]): number | null {
  if (bars.length === 0) return null;
  let latestIndex = 0;
  for (let index = 1; index < bars.length; index += 1) {
    if (bars[index].time > bars[latestIndex].time) latestIndex = index;
  }
  return latestIndex;
}

function matchesSuppliedBar(signal: TradeCandidateSignal, bars: readonly Bar[]): boolean {
  return Number.isInteger(signal.barIndex) && signal.barIndex >= 0 &&
    Number.isFinite(signal.time) && bars[signal.barIndex]?.time === signal.time;
}

function markerPriority(id: TradeCandidateMarkerId): number {
  const index = ENTRY_MARKER_PRIORITY.indexOf(id);
  return index === -1 ? ENTRY_MARKER_PRIORITY.length : index;
}

function isStrengthAtLeast(strength: TradeCandidateStrength, minimum: Exclude<TradeCandidateStrength, "watch">): boolean {
  return STRENGTH_PRIORITY[strength] >= STRENGTH_PRIORITY[minimum];
}

function signalTieBreakKey(signal: TradeCandidateSignal): string {
  return JSON.stringify([
    signal.sourcePatternId ?? null,
    signal.reasons,
    Object.entries(signal.evidence).sort(([left], [right]) => left.localeCompare(right)),
  ]);
}

function sortEntryCandidates(left: TradeCandidateSignal, right: TradeCandidateSignal): number {
  return right.time - left.time ||
    STRENGTH_PRIORITY[right.strength] - STRENGTH_PRIORITY[left.strength] ||
    right.confidence - left.confidence ||
    markerPriority(left.id) - markerPriority(right.id) ||
    left.id.localeCompare(right.id) ||
    left.barIndex - right.barIndex ||
    signalTieBreakKey(left).localeCompare(signalTieBreakKey(right));
}

/** Bars must already be completed and validated; indices refer to this supplied array. */
export function selectChartEntrySignal(
  signals: readonly TradeCandidateSignal[],
  bars: readonly Bar[],
  options: SelectChartEntrySignalOptions = {},
): ChartEntrySignalSelection {
  const requireLatestBar = options.requireLatestBar ?? true;
  const latestIndex = latestSuppliedBarIndex(bars);
  if (requireLatestBar && latestIndex === null) return { action: "SKIPPED", reason: "NO_COMPLETED_BAR" };
  if (signals.length === 0) return { action: "SKIPPED", reason: "NO_CHART_SIGNAL" };

  const minStrength = options.minStrength ?? "confirmed";
  const vetoSameBarOutSignal = options.vetoSameBarOutSignal ?? true;
  const vetoOutSignalBarsAhead = options.vetoOutSignalBarsAhead ?? Number.POSITIVE_INFINITY;
  const enabled = new Set(options.enabledEntrySignalIds ?? ENTRY_MARKER_PRIORITY);
  const outSignals = signals.filter((signal) => signal.direction === "out").sort(sortEntryCandidates);
  const inSignals = signals.filter((signal) => signal.direction === "in").sort(sortEntryCandidates);

  if (inSignals.length === 0) {
    return { action: "SKIPPED", reason: outSignals.length > 0 ? "OUT_ONLY" : "NO_CHART_SIGNAL", signal: outSignals[0] };
  }

  const coherentInSignals = inSignals.filter((signal) => matchesSuppliedBar(signal, bars));
  const eligibleSignals = coherentInSignals.filter((signal) => !requireLatestBar || signal.barIndex === latestIndex);
  const enabledSignals = eligibleSignals.filter((signal) => enabled.has(signal.id));
  // Recency precedes strength, but newer watch/disabled signals do not hide actionable history.
  const actionable = enabledSignals.filter((signal) => isStrengthAtLeast(signal.strength, minStrength));
  const referenceSignal = actionable[0] ?? coherentInSignals[0];
  const vetoSignal = referenceSignal && outSignals.find((signal) => {
    if (!matchesSuppliedBar(signal, bars)) return false;
    if (signal.time === referenceSignal.time && signal.barIndex === referenceSignal.barIndex) {
      return vetoSameBarOutSignal;
    }
    // Future-bar out-signal: veto only if it falls within the configured ahead-window.
    if (signal.time > referenceSignal.time || signal.barIndex > referenceSignal.barIndex) {
      return signal.barIndex - referenceSignal.barIndex <= vetoOutSignalBarsAhead;
    }
    // Past-bar out-signals do not veto (the reference is the newest eligible in-signal).
    return false;
  });
  if (vetoSignal) {
    return { action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: vetoSignal };
  }

  if (eligibleSignals.length === 0) {
    return { action: "SKIPPED", reason: "STALE_SIGNAL", signal: inSignals[0] };
  }
  if (enabledSignals.length === 0) {
    return { action: "SKIPPED", reason: "UNMAPPED_SIGNAL", signal: eligibleSignals[0] };
  }
  if (actionable.length === 0) {
    return { action: "SKIPPED", reason: "WATCH_ONLY", signal: enabledSignals[0] };
  }

  return { action: "SELECTED", signal: actionable[0] };
}

function addQualityReason(reasons: Set<ChartSignalQualityReason>, reason: ChartSignalQualityReason): void {
  reasons.add(reason);
}




type ChartQuoteSpread =
  | { status: "VALID"; midpoint: number; spreadBps: number }
  | { status: "MISSING"; midpoint: null; spreadBps: null }
  | { status: "INVALID"; midpoint: null; spreadBps: null };

function parseChartQuoteSpread(quote: Quote): ChartQuoteSpread {
  const bid = quote.bidPrice;
  const ask = quote.askPrice;
  if (bid == null && ask == null) return { status: "MISSING", midpoint: null, spreadBps: null };
  if (bid == null || ask == null || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || ask < bid) {
    return { status: "INVALID", midpoint: null, spreadBps: null };
  }
  // Avoid overflowing bid + ask for otherwise valid finite prices.
  const midpoint = bid + (ask - bid) / 2;
  return { status: "VALID", midpoint, spreadBps: ((ask - bid) / midpoint) * 10_000 };
}

function spreadPriceEvidence(price: number | null | undefined): number | string | null {
  // JSON cannot retain NaN/Infinity; preserve malformed provider values as strings for audit.
  return price == null ? null : Number.isFinite(price) ? price : String(price);
}

function factor(name: string, passed: boolean, max: number, reason: string): ChartSignalQualityFactor {
  return { name, score: passed ? max : 0, max, reasons: passed ? [] : [reason] };
}

function torontoMinutesAfterMidnight(date: Date): number {
  const parts = getZonedPartsForTimeZone(date, XTSE_TIMEZONE);
  return parts.hour * 60 + parts.minute;
}

function isWithinConfiguredEntrySession(date: Date, profile: TradingProfileSnapshot): boolean {
  return isXtseEntryWindowOpen({ now: () => date }, profile.session);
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
    input.entryPrice * input.profile.quality.minStopBps / 10_000,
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
  const minBars = Math.max(input.minBars ?? 30, CHART_ATR_MIN_BARS);
  const minConfidence = input.minConfidence ?? 60;
  const minStrength = input.minStrength ?? "confirmed";
  const reasons = new Set<ChartSignalQualityReason>();
  const factors: ChartSignalQualityFactor[] = [];

  const signalThresholdPassed = input.signal.direction === "in" &&
    isStrengthAtLeast(input.signal.strength, minStrength) &&
    input.signal.confidence >= minConfidence;
  if (!signalThresholdPassed) addQualityReason(reasons, "SIGNAL_BELOW_THRESHOLD");
  factors.push(factor("signal", signalThresholdPassed, 25, "Signal is below autonomous threshold"));

  const marketData = validateChartMarketSnapshot({
    quote: input.quote, bars: input.bars, dailyBars: input.dailyBars, asOf, profile,
    intervalMs: (input.entryInterval ?? profile.autonomous.entryInterval) === "2m" ? 120_000 : 300_000,
  });
  for (const reason of marketData.reasons) addQualityReason(reasons, reason);
  const quoteValid = !marketData.reasons.some((reason) => reason.startsWith("QUOTE_") && reason !== "QUOTE_BAR_DIVERGENCE");
  if (!quoteValid) addQualityReason(reasons, "QUOTE_STALE_OR_INVALID");
  factors.push({ ...factor("quote", quoteValid, 15, "Quote is stale or invalid"), evidence: marketData.evidence });

  const barsValid = input.bars.length >= minBars && !marketData.reasons.some((reason) => reason.startsWith("BARS_"));
  if (input.bars.length < minBars) addQualityReason(reasons, "INSUFFICIENT_BARS");
  factors.push({ ...factor("bars", barsValid, 10, "Entry-interval bars are insufficient, invalid, incomplete, or stale"), evidence: marketData.evidence });

  const atr14 = calculateChartAtr14(input.bars);
  const riskDistance = input.entryPrice - input.stopPrice;
  const rewardDistance = input.targetPrice - input.entryPrice;
  const geometryValid = [input.entryPrice, input.stopPrice, input.targetPrice].every((price) => Number.isFinite(price) && price > 0) &&
    Number.isFinite(riskDistance) && riskDistance > 0 && Number.isFinite(rewardDistance) && rewardDistance > 0;
  const rewardRisk = geometryValid && Number.isFinite(rewardDistance / riskDistance) ? rewardDistance / riskDistance : null;
  const stopAtrMultiple = geometryValid && atr14 !== null && Number.isFinite(riskDistance / atr14) ? riskDistance / atr14 : null;
  const tolerance = BRACKET_COMPARISON_TOLERANCE;
  const bracketReasons: ChartSignalQualityReason[] = [];
  if (!geometryValid) bracketReasons.push("INVALID_ENTRY_STOP_TARGET");
  if (atr14 === null) bracketReasons.push("ATR_UNAVAILABLE");
  if (geometryValid) {
    if (riskDistance + tolerance < input.entryPrice * profile.quality.minStopBps / 10_000) bracketReasons.push("STOP_DISTANCE_BELOW_MINIMUM");
    if (rewardDistance + tolerance < input.entryPrice * profile.quality.minRewardBps / 10_000) bracketReasons.push("REWARD_DISTANCE_BELOW_MINIMUM");
    if (rewardRisk === null || rewardRisk + tolerance < profile.quality.minRewardRisk) bracketReasons.push("REWARD_RISK_BELOW_MINIMUM");
    if (atr14 !== null) {
      if (stopAtrMultiple === null || stopAtrMultiple - tolerance > profile.quality.maxStopAtrMultiple) bracketReasons.push("STOP_DISTANCE_ABOVE_MAX_ATR");
      else if (stopAtrMultiple + tolerance < profile.quality.minStopAtrMultiple) bracketReasons.push("STOP_DISTANCE_BELOW_MIN_ATR");
      if (bracketReasons.includes("STOP_DISTANCE_BELOW_MIN_ATR") || bracketReasons.includes("STOP_DISTANCE_ABOVE_MAX_ATR")) {
        bracketReasons.push("STOP_DISTANCE_OUTSIDE_ATR_RANGE");
      }
    }
  }
  const lateVwapReclaimDistance = geometryValid ? minimumLateVwapReclaimDistance({ entryPrice: input.entryPrice, atr14, profile }) : null;
  if (lateVwapReclaimDistance !== null && input.signal.id === "fvg_retrace_bullish" && isLateEntrySession(asOf) &&
    (riskDistance + tolerance < lateVwapReclaimDistance || rewardDistance + tolerance < lateVwapReclaimDistance * profile.quality.minRewardRisk)) {
    bracketReasons.push("LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL");
  }
  for (const reason of bracketReasons) addQualityReason(reasons, reason);
  if (profile.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID) {
    const momentumGates = evaluateMomentumSetupGates({
      signal: input.signal,
      bars: input.bars,
      bidPrice: input.quote.bidPrice,
      askPrice: input.quote.askPrice,
      entryPrice: input.entryPrice,
      stopPrice: input.stopPrice,
      atr14,
      interval: input.entryInterval ?? profile.autonomous.entryInterval,
      asOf,
    });
    for (const reason of momentumGates.reasons) addQualityReason(reasons, reason);
    factors.push({ name: "momentumSetupGates", score: 0, max: 0, reasons: momentumGates.reasons, evidence: momentumGates.evidence });
  }
  factors.push({
    name: "planPrices", score: bracketReasons.length === 0 ? 20 : 0, max: 20, reasons: bracketReasons,
    evidence: {
      atr14, riskDistance: Number.isFinite(riskDistance) ? riskDistance : null,
      rewardDistance: Number.isFinite(rewardDistance) ? rewardDistance : null, stopAtrMultiple, rewardRisk,
      minStopAtrMultiple: profile.quality.minStopAtrMultiple, maxStopAtrMultiple: profile.quality.maxStopAtrMultiple,
      minStopBps: profile.quality.minStopBps, minRewardBps: profile.quality.minRewardBps,
      minRewardRisk: profile.quality.minRewardRisk, lateVwapReclaimDistance, comparisonTolerance: tolerance,
    },
  });

  const priceWithinMandate = input.entryPrice >= profile.mandate.minPriceCad && input.entryPrice <= profile.mandate.maxPriceCad;
  if (!priceWithinMandate) addQualityReason(reasons, "PRICE_OUTSIDE_MANDATE");
  factors.push(factor("mandatePrice", priceWithinMandate, 10, "Entry price is outside mandate"));

  const liquidity = evaluateChartDailyLiquidity({ dailyBars: input.dailyBars, asOf, profile });
  for (const reason of liquidity.reasons) addQualityReason(reasons, reason);
  factors.push({
    name: "liquidity", score: liquidity.passed ? 10 : 0, max: 10,
    reasons: liquidity.reasons, evidence: liquidity.evidence,
  });

  const spread = parseChartQuoteSpread(input.quote);
  const missingSpreadAllowed = (input.executionContext === "SANDBOX" || input.executionContext === "PAPER") &&
    profile.dataQuality.allowMissingSpreadInSandbox;
  const spreadReason: ChartSignalQualityReason | null = spread.status === "INVALID" ? "SPREAD_INVALID" :
    spread.status === "MISSING" ? (missingSpreadAllowed ? null : "SPREAD_UNAVAILABLE") :
    spread.spreadBps > profile.quality.maxCurrentSpreadBps + 1e-9 ? "SPREAD_TOO_WIDE" : null;
  if (spreadReason) addQualityReason(reasons, spreadReason);
  factors.push({
    name: "spread", score: spreadReason === null ? 5 : 0, max: 5, reasons: spreadReason ? [spreadReason] : [],
    evidence: {
      ...spread, bidPrice: spreadPriceEvidence(input.quote.bidPrice), askPrice: spreadPriceEvidence(input.quote.askPrice),
      maxSpreadBps: profile.quality.maxCurrentSpreadBps, executionContext: input.executionContext ?? null,
      profileAllowsMissingSpread: profile.dataQuality.allowMissingSpreadInSandbox, missingSpreadAllowed, comparisonTolerance: 1e-9,
    },
  });

  const session = getXtseSession(asOf, { cutoffMinutes: profile.session.closeCutoffMinutes });
  const beforeForcedExit = Boolean(session.forcedExitAt && asOf.getTime() < session.forcedExitAt.getTime());
  const withinEntrySession = session.isOpen && isWithinConfiguredEntrySession(asOf, profile);
  if (!withinEntrySession) addQualityReason(reasons, "ENTRY_OUTSIDE_SESSION_WINDOW");
  if (!beforeForcedExit) addQualityReason(reasons, "ENTRY_AFTER_FORCED_EXIT_CUTOFF");
  factors.push(factor("session", beforeForcedExit && withinEntrySession, 5, "Entry is outside the configured entry session or at/after forced-exit cutoff"));

  return {
    passed: reasons.size === 0,
    rejectedReasons: [...reasons].sort(),
    score: factors.reduce((sum, item) => sum + item.score, 0),
    factors,
    marketData,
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
