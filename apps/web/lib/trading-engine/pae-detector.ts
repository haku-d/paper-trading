import { Decimal } from "@prisma/client/runtime/library";
import { getZonedParts } from "./xtse-calendar";
import { evaluatePaeBaseCriteria } from "./pae-base-criteria";
import { getPaeBarReplayObservations } from "./pae-bar-replay";
import {
  PAE_BAR_SECONDS,
  PAE_DECISION_DELAY_SECONDS,
  PAE_SPEC_VERSION,
  type PaeBar,

  type PaeDataRejection,
  type PaeDetectorInput,
  type PaeDetectorResult,
} from "./pae-contracts";

const decimal = (value: number) => new Decimal(value.toString());
const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());

export function validatePaeInput({ session, asOf, mode }: PaeDetectorInput): void {
  if (mode !== "IMMEDIATE" && mode !== "DELAYED") throw new Error("Invalid PAE detector mode");
  if (!validTime(asOf)) throw new Error("Invalid PAE asOf timestamp");
  if (!session.symbol.trim()) throw new Error("PAE session symbol is required");
  if (!validTime(session.openTime)) throw new Error("Invalid PAE session openTime");
  if (!validTime(session.closeTime) || session.closeTime <= session.openTime) {
    throw new Error("Invalid PAE session closeTime");
  }
  if (!Number.isFinite(session.openingPrice) || session.openingPrice <= 0) {
    throw new Error("Invalid PAE session openingPrice");
  }
  const open = getZonedParts(new Date(session.openTime * 1000));
  const close = getZonedParts(new Date(session.closeTime * 1000));
  const dateKey = `${open.year}-${String(open.month).padStart(2, "0")}-${String(open.day).padStart(2, "0")}`;
  if (session.sessionDate !== dateKey || close.year !== open.year || close.month !== open.month || close.day !== open.day) {
    throw new Error("PAE sessionDate must match the Toronto session bounds");
  }
  if (open.hour !== 9 || open.minute !== 30 || open.second !== 0 || !Number.isInteger(session.openTime)) {
    throw new Error("PAE session openTime must be 09:30 Toronto time");
  }
  if ((session.closeTime - session.openTime) % PAE_BAR_SECONDS !== 0) {
    throw new Error("PAE session closeTime must align to five-minute bars");
  }
}

/** Shared contiguous-bar validation; callers first establish finite timestamps and availability. */
export function getPaeBarRejection(bar: PaeBar, previous: PaeBar | undefined, openTime: number, closeTime: number): PaeDataRejection | null {
  if (bar.receivedTime < bar.endTime) return "INVALID_TIMESTAMP";
  if (bar.endTime <= openTime || bar.endTime > closeTime) return "BAR_OUTSIDE_SESSION";
  if ((bar.endTime - openTime) % PAE_BAR_SECONDS !== 0) return "MISALIGNED_BAR";
  // Raw receipt inversion during the successor's processing delay is not causal inversion.
  if (previous && (
    bar.endTime <= previous.endTime ||
    Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime) <
      Math.max(previous.endTime + PAE_DECISION_DELAY_SECONDS, previous.receivedTime)
  )) {
    return "OUT_OF_ORDER_BAR";
  }
  if (bar.endTime !== (previous?.endTime ?? openTime) + PAE_BAR_SECONDS) return "MISSING_BAR";
  if (bar.quality !== "CONTINUOUS") return "NON_CONTINUOUS_BAR";
  if (
    [bar.open, bar.high, bar.low, bar.close, bar.volume].some((value) => !Number.isFinite(value) || value <= 0) ||
    bar.high < Math.max(bar.open, bar.close, bar.low) ||
    bar.low > Math.min(bar.open, bar.close)
  ) return "INVALID_OHLCV";
  return null;
}

/** Read-only pressure/base replay. Upstream adapters own eligibility, calendar and source provenance. */
export function detectPaeBase(input: PaeDetectorInput): PaeDetectorResult {
  validatePaeInput(input);
  const { mode, session } = input;
  const result: PaeDetectorResult = {
    specVersion: PAE_SPEC_VERSION,
    mode,
    symbol: session.symbol,
    sessionDate: session.sessionDate,
    status: "WAITING_FOR_PRESSURE",
    pressure: null,
    base: null,
    candidates: [],
    cancellation: null,
  };
  const observed: PaeBar[] = [];
  let runningHigh = 0;
  let pressureIndex: number | null = null;
  const pressureStart = session.openTime + 15 * 60;
  const pressureEnd = session.openTime + 120 * 60;
  const finalOffset = mode === "IMMEDIATE" ? 6 : 24;

  function cancel(reason: PaeDataRejection, bar: PaeBar, decisionTime: number) {
    result.status = "CANCELLED";
    result.cancellation = { reason, barEndTime: bar.endTime, decisionTime };
    return result;
  }

  for (const { bar, decisionTime } of getPaeBarReplayObservations(input)) {
    if (!validTime(bar.endTime) || !validTime(bar.receivedTime)) {
      return cancel("INVALID_TIMESTAMP", bar, decisionTime);
    }
    const previous = observed[observed.length - 1];
    const rejection = getPaeBarRejection(bar, previous, session.openTime, session.closeTime);
    if (rejection) {
      const evidenceTime = previous
        ? Math.max(decisionTime, previous.endTime + PAE_DECISION_DELAY_SECONDS, previous.receivedTime)
        : decisionTime;
      return cancel(rejection, bar, evidenceTime);
    }
    observed.push(bar);
    const index = observed.length - 1;
    runningHigh = Math.max(runningHigh, bar.high);

    if (pressureIndex === null) {
      const drawdown = decimal(runningHigh).minus(decimal(bar.close)).div(decimal(runningHigh));
      if (bar.endTime >= pressureStart && bar.endTime <= pressureEnd && drawdown.gte("0.012") && bar.close < session.openingPrice) {
        pressureIndex = index;
        result.pressure = {
          barEndTime: bar.endTime,
          decisionTime,
          runningHigh,
          close: bar.close,
          drawdown: drawdown.toNumber(),
        };
        result.status = "SEARCHING_BASE";
      } else if (bar.endTime >= pressureEnd) {
        result.status = "NO_PRESSURE";
        return result;
      }
      continue;
    }

    const offset = index - pressureIndex;
    if (offset < 6) continue;
    const baseStartIndex = index - 5;
    const baseBars = observed.slice(baseStartIndex, index + 1);
    const reference = observed.slice(Math.max(0, baseStartIndex - 6), baseStartIndex);
    const { candidate, levels } = evaluatePaeBaseCriteria(baseBars, reference, decisionTime);
    result.candidates.push(candidate);
    if (levels) {
      result.base = levels;
      result.status = "BASE_FROZEN";
      return result;
    }
    if (offset === finalOffset) {
      result.status = "NO_BASE";
      return result;
    }
  }
  return result;
}
