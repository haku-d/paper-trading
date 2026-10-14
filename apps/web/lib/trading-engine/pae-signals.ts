
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS, type PaeBar } from "./pae-contracts";
import { detectPaeBase, getPaeBarRejection } from "./pae-detector";
import { getPaeBarReplayObservations } from "./pae-bar-replay";
import { evaluatePaeSignalCandle } from "./pae-candle-signal";
import type { PaeSignalInput, PaeSignalResult, PaeVariantSignalResult } from "./pae-signal-contracts";
const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());
const availability = (bar: PaeBar) => Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime);

function variantResult(variant: PaeVariantSignalResult["variant"]): PaeVariantSignalResult {
  return { variant, status: "BASE_UNAVAILABLE", signal: null, evaluations: [], termination: null };
}

/** Selects candle signals only. No quote admission, fee/risk approval, order planning or execution. */
export function detectPaeSignals(input: PaeSignalInput): PaeSignalResult {
  const baseDetection = detectPaeBase(input);
  const range = variantResult("PAE-R");
  const breakout = variantResult("PAE-B");
  const result = { baseDetection, range, breakout };
  const base = baseDetection.base;
  if (!base) return result;
  if (base.endTime === input.session.closeTime) {
    range.status = breakout.status = "NO_SIGNAL";
    return result;
  }
  range.status = breakout.status = "WAITING_FOR_SIGNAL";
  const variants = [range, breakout];
  const pending = () => variants.filter((variant) => variant.status === "WAITING_FOR_SIGNAL");
  const observations = getPaeBarReplayObservations(input);
  const baseIndex = observations.findIndex(({ bar }) => bar.endTime === base.endTime);
  let previous = observations[baseIndex].bar;
  const windowEnd = Math.min(base.endTime + 6 * PAE_BAR_SECONDS, input.session.closeTime);


  function terminate(status: "INVALIDATED" | "CANCELLED", reason: NonNullable<PaeVariantSignalResult["termination"]>["reason"], bar: PaeBar, decisionTime: number) {
    for (const variant of pending()) {
      variant.status = status;
      variant.termination = { reason, barEndTime: bar.endTime, decisionTime };
    }
    return result;
  }

  for (const { bar, decisionTime: evidenceTime } of observations.slice(baseIndex + 1)) {
    const decisionTime = Math.max(evidenceTime, availability(previous), base.decisionTime);
    if (!validTime(bar.endTime) || !validTime(bar.receivedTime)) {
      return terminate("CANCELLED", "INVALID_TIMESTAMP", bar, decisionTime);
    }
    const rejection = getPaeBarRejection(bar, previous, input.session.openTime, input.session.closeTime);
    if (rejection) return terminate("CANCELLED", rejection, bar, decisionTime);
    previous = bar;
    if (bar.close < base.low) return terminate("INVALIDATED", "CLOSE_BELOW_BASE", bar, decisionTime);

    for (const variant of pending()) {
      const { evaluation, signal } = evaluatePaeSignalCandle({
        variant: variant.variant, levels: base, bar, decisionTime,
        session: input.session, history: input.history, priorSessionDates: input.priorSessionDates,
      });
      variant.evaluations.push(evaluation);
      if (signal) {
        variant.status = "SIGNAL_SELECTED";
        variant.signal = signal;
      }
    }
    if (bar.endTime >= windowEnd) {
      for (const variant of pending()) variant.status = "NO_SIGNAL";
    }
    if (pending().length === 0) return result;
  }
  return result;
}
