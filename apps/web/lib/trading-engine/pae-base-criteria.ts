import { Decimal } from "@prisma/client/runtime/library";
import type { PaeBar, PaeBaseCandidate, PaeBaseRejection, PaeFrozenBase } from "./pae-contracts";

const decimal = (value: number) => new Decimal(value.toString());

/** Canonical criteria for six validated base bars and up to six preceding session bars. */
export function evaluatePaeBaseCriteria(
  baseBars: readonly PaeBar[],
  reference: readonly PaeBar[],
  decisionTime: number,
): { candidate: PaeBaseCandidate; levels: PaeFrozenBase | null } {
  const rejections: PaeBaseRejection[] = [];
  const high = Math.max(...baseBars.map((bar) => bar.high));
  const low = Math.min(...baseBars.map((bar) => bar.low));
  const width = decimal(high).minus(decimal(low));
  if (reference.length < 6) {
    rejections.push("REFERENCE_INCOMPLETE");
  } else {
    if (width.isZero()) rejections.push("ZERO_WIDTH");
    if (width.div(decimal(high)).gt("0.007")) rejections.push("BASE_TOO_WIDE");
    const baseVolume = baseBars.reduce((sum, bar) => sum.plus(decimal(bar.volume)), new Decimal(0));
    const referenceVolume = reference.reduce((sum, bar) => sum.plus(decimal(bar.volume)), new Decimal(0));
    if (baseVolume.gt(referenceVolume.mul("0.75"))) rejections.push("VOLUME_NOT_CONTRACTED");
    const priorLow = Math.min(...reference.map((bar) => bar.low));
    if (decimal(low).lt(decimal(priorLow).mul("0.998"))) rejections.push("LOW_EXTENSION_EXCEEDED");
  }
  const candidate: PaeBaseCandidate = {
    startTime: baseBars[0].endTime,
    endTime: baseBars[baseBars.length - 1].endTime,
    decisionTime,
    precedingBarCount: reference.length,
    rejections,
  };
  const levels = rejections.length === 0
    ? { startTime: candidate.startTime, endTime: candidate.endTime, decisionTime, high, low, width: width.toNumber() }
    : null;
  return { candidate, levels };
}
