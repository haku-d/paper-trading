import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS, type PaeBar } from "./pae-contracts";
import { evaluatePaeBaseCriteria } from "./pae-base-criteria";
import { getPaeBarReplayObservations } from "./pae-bar-replay";
import { evaluatePaeSignalCandle } from "./pae-candle-signal";
import { PAE_CONTROL_VERSION, type PaeResearchControlResult } from "./pae-control-contracts";
import { getPaeBarRejection, validatePaeInput } from "./pae-detector";
import type { PaeSignalInput, PaeVariantSignalResult } from "./pae-signal-contracts";

const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());
const availability = (bar: PaeBar) => Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime);


/** Research-only support selection without a pressure prerequisite; never excludes pressured sessions. */
export function selectPaeSupportControl(input: PaeSignalInput): PaeResearchControlResult {
  validatePaeInput(input);
  const { session } = input;
  const signal: PaeVariantSignalResult = {
    variant: "PAE-R", status: "BASE_UNAVAILABLE", signal: null, evaluations: [], termination: null,
  };
  const result: PaeResearchControlResult = {
    version: PAE_CONTROL_VERSION, origin: "NO_PRESSURE_SUPPORT", session,
    levels: null, candidates: [], signal,
  };
  const observed: PaeBar[] = [];
  const scanStart = session.openTime + 30 * 60;
  const scanEnd = Math.min(session.openTime + 240 * 60, session.closeTime);

  function terminate(status: "CANCELLED" | "INVALIDATED", reason: NonNullable<PaeVariantSignalResult["termination"]>["reason"], bar: PaeBar, decisionTime: number) {
    signal.status = status;
    signal.termination = { reason, barEndTime: bar.endTime, decisionTime };
    return result;
  }

  for (const { bar, decisionTime: evidenceTime } of getPaeBarReplayObservations(input)) {
    if (!validTime(bar.endTime) || !validTime(bar.receivedTime)) {
      return terminate("CANCELLED", "INVALID_TIMESTAMP", bar, evidenceTime);
    }
    const previous = observed[observed.length - 1];
    const decisionTime = Math.max(availability(bar), previous ? availability(previous) : 0, result.levels?.decisionTime ?? 0);
    const rejection = getPaeBarRejection(bar, previous, session.openTime, session.closeTime);
    if (rejection) return terminate("CANCELLED", rejection, bar, decisionTime);
    observed.push(bar);

    const levels = result.levels;
    if (levels) {
      // Invalidation precedes candle selection. Equality at the low remains valid.
      if (bar.close < levels.low) return terminate("INVALIDATED", "CLOSE_BELOW_BASE", bar, decisionTime);
      const evaluated = evaluatePaeSignalCandle({
        variant: "PAE-R", levels, bar, decisionTime, session,
        history: input.history, priorSessionDates: input.priorSessionDates,
      });
      signal.evaluations.push(evaluated.evaluation);
      if (evaluated.signal) {
        signal.status = "SIGNAL_SELECTED";
        signal.signal = evaluated.signal;
        return result;
      }
      if (bar.endTime >= Math.min(levels.endTime + 6 * PAE_BAR_SECONDS, session.closeTime)) {
        signal.status = "NO_SIGNAL";
        return result;
      }
    } else {
      if (bar.endTime >= scanStart && bar.endTime <= scanEnd) {
        const start = observed.length - 6;
        const evaluated = evaluatePaeBaseCriteria(
          observed.slice(start), observed.slice(Math.max(0, start - 6), start), decisionTime,
        );
        result.candidates.push(evaluated.candidate);
        if (evaluated.levels) {
          result.levels = evaluated.levels;
          signal.status = bar.endTime === session.closeTime ? "NO_SIGNAL" : "WAITING_FOR_SIGNAL";
          if (signal.status === "NO_SIGNAL") return result;
        }
      }
      if (!result.levels && bar.endTime >= scanEnd) return result;
    }
  }
  return result;
}
