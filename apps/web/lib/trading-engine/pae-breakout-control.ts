import { Decimal } from "@prisma/client/runtime/library";
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS, type PaeBar, type PaeDataRejection } from "./pae-contracts";
import { PAE_CONTROL_VERSION, type PaeResearchControlResult } from "./pae-control-contracts";
import { evaluatePaeSignalCandle } from "./pae-candle-signal";
import { getPaeBarRejection, validatePaeInput } from "./pae-detector";
import { getPaeBarReplayObservations } from "./pae-bar-replay";
import type { PaeSignalInput } from "./pae-signal-contracts";

const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());
const availability = (bar: PaeBar) => Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime);

/** Independent rolling-range B control. No pressure/base qualification or downstream economic approval. */
export function selectPaeOrdinaryBreakout(input: PaeSignalInput): PaeResearchControlResult {
  validatePaeInput(input);
  const { session } = input;
  const result: PaeResearchControlResult = {
    version: PAE_CONTROL_VERSION, origin: "ORDINARY_BREAKOUT", session, levels: null, candidates: [],
    signal: { variant: "PAE-B", status: "WAITING_FOR_SIGNAL", signal: null, evaluations: [], termination: null },
  };
  const observed: PaeBar[] = [];
  const windowStart = session.openTime + 30 * 60;
  const windowEnd = Math.min(session.openTime + 270 * 60, session.closeTime);
  function cancel(reason: PaeDataRejection, bar: PaeBar, decisionTime: number) {
    result.signal.status = "CANCELLED";
    result.signal.termination = { reason, barEndTime: bar.endTime, decisionTime };
    return result;
  }

  for (const { bar, decisionTime: evidenceTime } of getPaeBarReplayObservations(input)) {
    if (!validTime(bar.endTime) || !validTime(bar.receivedTime)) return cancel("INVALID_TIMESTAMP", bar, evidenceTime);
    const previous = observed[observed.length - 1];
    const decisionTime = Math.max(availability(bar), previous ? availability(previous) : availability(bar));
    const rejection = getPaeBarRejection(bar, previous, session.openTime, session.closeTime);
    if (rejection) return cancel(rejection, bar, decisionTime);

    if (bar.endTime >= windowStart && bar.endTime <= windowEnd) {
      const preceding = observed.slice(-6);
      const candidate = { startTime: preceding[0]?.endTime ?? bar.endTime, endTime: bar.endTime,
        decisionTime, precedingBarCount: preceding.length, rejections: [] as string[] };
      result.candidates.push(candidate);
      if (preceding.length !== 6) {
        candidate.rejections.push("REFERENCE_INCOMPLETE");
      } else {
        const high = Math.max(...preceding.map((item) => item.high));
        const low = Math.min(...preceding.map((item) => item.low));
        const width = new Decimal(high.toString()).minus(low.toString());
        if (width.lte(0)) {
          candidate.rejections.push("ZERO_WIDTH");
        } else if (bar.close < low) {
          candidate.rejections.push("CLOSE_BELOW_BASE");
        } else {
          const levels = { startTime: preceding[0].endTime, endTime: previous.endTime,
            decisionTime: availability(previous), high, low, width: width.toNumber() };
          const { evaluation, signal } = evaluatePaeSignalCandle({
            variant: "PAE-B", levels, bar, decisionTime, session,
            history: input.history, priorSessionDates: input.priorSessionDates,
          });
          result.signal.evaluations.push(evaluation);
          candidate.rejections.push(...evaluation.rejections);
          if (signal) {
            result.levels = levels;
            result.signal.status = "SIGNAL_SELECTED";
            result.signal.signal = signal;
            return result;
          }
        }
      }
    }
    observed.push(bar);
    if (bar.endTime >= windowEnd) {
      result.signal.status = "NO_SIGNAL";
      return result;
    }
  }
  return result;
}
