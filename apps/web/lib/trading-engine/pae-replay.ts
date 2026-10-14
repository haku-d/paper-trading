import type { Bar } from "@/lib/market-data/types";
import { detectPaeSetups, type PaeDetectorInput, type PaeSetupResult } from "./pae-strategy";
import type { BacktestFillModel } from "./backtesting";

export interface PaeReplayVariantResult extends PaeSetupResult {
  executionModel: "OHLC_OPEN_PROXY";
  executionOutcome: "NOT_TRIGGERED" | "UNFILLED" | "RISK_REJECTED" | "COMPLETED";
  quantity?: number;
  entryPrice?: number;
  stopPrice?: number;
  targetPrice?: number;
  exitPrice?: number;
  exitReason?: "stop" | "target" | "time";
  realizedPnl?: number;
  plannedRisk?: number;
  rMultiple?: number;
  holdingBars?: number;
}

export interface PaeSessionReplayInput extends PaeDetectorInput {
  symbol: string;
  initialEquity: number;
  fillModel: BacktestFillModel;
  universeEligibility: { passed: boolean; reason: string };
}

function commission(quantity: number, model: BacktestFillModel): number {
  return Math.max(quantity * Number(model.commissionPerShare), Number(model.minimumCommission));
}

function buyProxy(open: number, model: BacktestFillModel): number {
  return open * (1 + (model.spreadBps / 2 + model.slippageBps) / 10_000);
}

function sellProxy(price: number, model: BacktestFillModel): number {
  return price * (1 - (model.spreadBps / 2 + model.slippageBps) / 10_000);
}

function roundDownCent(value: number): number {
  return Math.floor((value + Number.EPSILON) * 100) / 100;
}

function torontoMinute(time: number): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(time * 1000));
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return Number(fields.hour) * 60 + Number(fields.minute);
}

function sizePosition(input: {
  limit: number;
  stop: number;
  target: number;
  equity: number;
  entryVolume: number;
  model: BacktestFillModel;
}): number {
  const stopFill = sellProxy(input.stop, input.model);
  const targetFill = sellProxy(input.target, input.model);
  const lossPerShare = input.limit - stopFill;
  const rewardPerShare = targetFill - input.limit;
  if (!(lossPerShare > 0 && rewardPerShare > 0)) return 0;
  const riskCap = input.equity * 0.005;
  const cashCap = input.equity * 0.9;
  const liquidityCap = Math.floor(input.entryVolume * input.model.maxParticipationPct / 100);
  let low = 0;
  let high = Math.max(0, Math.min(liquidityCap, Math.floor(cashCap / input.limit)));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const entryFees = commission(mid, input.model);
    const stopFees = entryFees + commission(mid, input.model);
    const targetFees = entryFees + commission(mid, input.model);
    const plannedLoss = mid * lossPerShare + stopFees;
    const plannedReward = mid * rewardPerShare - targetFees;
    const cashRequired = mid * input.limit * 1.01 + entryFees;
    if (plannedLoss <= riskCap && cashRequired <= cashCap && plannedReward > 0 && plannedReward / plannedLoss >= 1.5) low = mid;
    else high = mid - 1;
  }
  return low;
}

function replayVariant(
  bars: PaeSessionReplayInput["bars"],
  variant: PaeSetupResult,
  input: PaeSessionReplayInput,
): PaeReplayVariantResult {
  const result: PaeReplayVariantResult = {
    ...variant,
    executionModel: "OHLC_OPEN_PROXY",
    executionOutcome: "NOT_TRIGGERED",
  };
  if (variant.state !== "SIGNAL_SELECTED" || variant.signalIndex === undefined || variant.baseHigh === undefined || variant.baseLow === undefined || variant.entryCeiling === undefined) return result;

  const entryIndex = variant.signalIndex + 1;
  const entryBar = bars[entryIndex];
  if (!entryBar) return { ...result, executionOutcome: "UNFILLED", reason: "NO_NEXT_BAR_FOR_ENTRY_PROXY" };
  const sessionCloseMinute = torontoMinute(bars.at(-1)!.time);
  const entryCutoffMinute = Math.min(15 * 60, sessionCloseMinute - 30);
  if (torontoMinute(entryBar.time) >= entryCutoffMinute) {
    return { ...result, executionOutcome: "UNFILLED", reason: "ENTRY_AFTER_PAE_SESSION_CUTOFF" };
  }
  const askProxy = entryBar.open;
  if (!Number.isFinite(askProxy) || askProxy <= 0 || (variant.variant.startsWith("B/") && askProxy <= variant.baseHigh)) {
    return { ...result, executionOutcome: "UNFILLED", reason: "ENTRY_PROXY_FAILED_ADMISSION" };
  }

  const limit = roundDownCent(Math.min(variant.entryCeiling, askProxy + 0.01));
  if (limit < askProxy) return { ...result, executionOutcome: "UNFILLED", reason: "ENTRY_PROXY_ABOVE_LIMIT" };
  const entryFill = buyProxy(askProxy, input.fillModel);
  if (entryFill > limit) return { ...result, executionOutcome: "UNFILLED", reason: "ADVERSE_ENTRY_COST_EXCEEDS_LIMIT" };

  const width = variant.baseHigh - variant.baseLow;
  const isRejection = variant.variant.startsWith("R/");
  const stop = roundDownCent(isRejection ? variant.baseLow - 0.0005 * limit : variant.baseHigh - 0.25 * width);
  const target = roundDownCent(isRejection ? variant.baseHigh : limit + 2 * (limit - stop));
  if (!isRejection && (limit - stop) / limit > 0.01) {
    return { ...result, executionOutcome: "RISK_REJECTED", reason: "PAE_B_STOP_RISK_EXCEEDS_ONE_PERCENT" };
  }
  const quantity = sizePosition({
    limit,
    stop,
    target,
    equity: input.initialEquity,
    entryVolume: entryBar.volume,
    model: input.fillModel,
  });
  if (quantity < 1) return { ...result, executionOutcome: "RISK_REJECTED", reason: "NO_FEE_AWARE_QUANTITY_MEETS_NET_RR_AND_RISK" };

  const stopFill = sellProxy(stop, input.fillModel);
  const targetFill = sellProxy(target, input.fillModel);
  const allStopLoss = quantity * (entryFill - stopFill) + 2 * commission(quantity, input.fillModel);
  if (allStopLoss <= 0) return { ...result, executionOutcome: "RISK_REJECTED", reason: "INVALID_PLANNED_STOP_LOSS" };

  const lastHoldingIndex = Math.min(entryIndex + 2, bars.length - 1);
  let exitPrice = bars[lastHoldingIndex].close;
  let exitReason: "stop" | "target" | "time" = "time";
  let exitFill = sellProxy(exitPrice, input.fillModel);
  let exitIndex = lastHoldingIndex;
  for (let i = entryIndex; i <= lastHoldingIndex; i += 1) {
    const bar = bars[i];
    if (bar.low <= stop) {
      exitPrice = bar.open < stop ? bar.open : stop;
      exitReason = "stop";
      exitFill = sellProxy(exitPrice, input.fillModel);
      exitIndex = i;
      break;
    }
    if (bar.high >= target) {
      exitPrice = target;
      exitReason = "target";
      exitFill = sellProxy(target, input.fillModel);
      exitIndex = i;
      break;
    }
  }
  const pnl = quantity * (exitFill - entryFill) - 2 * commission(quantity, input.fillModel);
  return {
    ...result,
    executionOutcome: "COMPLETED",
    entryPrice: entryFill,
    stopPrice: stop,
    targetPrice: target,
    exitPrice: exitFill,
    exitReason,
    quantity,
    realizedPnl: pnl,
    plannedRisk: allStopLoss,
    rMultiple: pnl / allStopLoss,
    holdingBars: exitIndex - entryIndex + 1,
    reason: "OHLC_OPEN_PROXY; STOP_FIRST_INTRABAR; COSTS_SYNTHETIC",
  };
}

export function replayPaeSession(input: PaeSessionReplayInput): PaeReplayVariantResult[] {
  if (!input.universeEligibility.passed) {
    return detectPaeSetups(input).map((variant) => ({
      ...variant,
      state: "INELIGIBLE",
      reason: input.universeEligibility.reason,
      executionModel: "OHLC_OPEN_PROXY",
      executionOutcome: "NOT_TRIGGERED",
    }));
  }
  if (!(input.initialEquity > 0)) {
    return detectPaeSetups(input).map((variant) => ({
      ...variant,
      state: "INELIGIBLE",
      reason: "PAE_OHLC_REPLAY_REQUIRES_CONTIGUOUS_FIVE_MINUTE_BARS_AND_POSITIVE_EQUITY",
      executionModel: "OHLC_OPEN_PROXY",
      executionOutcome: "NOT_TRIGGERED",
    }));
  }
  return detectPaeSetups(input).map((variant) => replayVariant(input.bars, variant, input));
}
