import { Decimal } from "@prisma/client/runtime/library";
import type { PaeBar, PaeFrozenBase, PaeSession } from "./pae-contracts";
import type { PaeReferenceSession, PaeSelectedSignal, PaeSignalEvaluation, PaeVariantSignalResult } from "./pae-signal-contracts";
import { getPaeVolumeBaseline, meetsPaeVolumeThreshold } from "./pae-volume-baseline";

const decimal = (value: number) => new Decimal(value.toString());

export interface PaeSignalCandleInput {
  variant: PaeVariantSignalResult["variant"];
  levels: Pick<PaeFrozenBase, "high" | "low" | "width">;
  bar: PaeBar;
  decisionTime: number;
  session: PaeSession;
  history: readonly PaeReferenceSession[];
  priorSessionDates?: readonly string[];
}

export interface PaeSignalCandleResult {
  evaluation: PaeSignalEvaluation;
  signal: PaeSelectedSignal | null;
}

/** Candle rules only. Callers own causal bar validation, range selection and close-below-low invalidation. */
export function evaluatePaeSignalCandle(input: PaeSignalCandleInput): PaeSignalCandleResult {
  const { variant, levels, bar, decisionTime } = input;
  const evaluation: PaeSignalEvaluation = { barEndTime: bar.endTime, decisionTime, rejections: [], volumeBaseline: null };
  let ceiling: Decimal;
  if (variant === "PAE-R") {
    const width = decimal(levels.width);
    if (decimal(bar.low).gt(decimal(levels.low).plus(width.mul("0.25")))) evaluation.rejections.push("SUPPORT_NOT_TESTED");
    if (decimal(bar.close).lt(decimal(levels.low).plus(width.mul("0.40")))) evaluation.rejections.push("RECOVERY_TOO_WEAK");
    ceiling = decimal(levels.low).plus(width.mul("0.60"));
  } else {
    if (decimal(bar.close).lte(decimal(levels.high).mul("1.0005"))) evaluation.rejections.push("BREAKOUT_NOT_ABOVE_BUFFER");
    const candleWidth = decimal(bar.high).minus(decimal(bar.low));
    if (candleWidth.lte(0)) evaluation.rejections.push("ZERO_SIGNAL_RANGE");
    else if (decimal(bar.close).minus(decimal(bar.low)).div(candleWidth).lt("0.75")) evaluation.rejections.push("WEAK_CLOSE_LOCATION");
    evaluation.volumeBaseline = getPaeVolumeBaseline({
      session: input.session, bar, decisionTime,
      history: input.history, priorSessionDates: input.priorSessionDates,
    });
    if (evaluation.volumeBaseline.status === "UNAVAILABLE") evaluation.rejections.push("VOLUME_BASELINE_UNAVAILABLE");
    else if (!meetsPaeVolumeThreshold(bar.volume, evaluation.volumeBaseline)) evaluation.rejections.push("VOLUME_BELOW_THRESHOLD");
    ceiling = decimal(bar.close).mul("1.002");
  }
  const signal: PaeSelectedSignal | null = evaluation.rejections.length === 0
    ? { barEndTime: bar.endTime, decisionTime, close: bar.close, volume: bar.volume,
      entryCeiling: ceiling.toNumber(), volumeBaseline: evaluation.volumeBaseline }
    : null;
  return { evaluation, signal };
}
