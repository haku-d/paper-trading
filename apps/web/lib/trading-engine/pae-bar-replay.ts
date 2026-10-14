import { PAE_DECISION_DELAY_SECONDS, type PaeBar, type PaeDetectorInput } from "./pae-contracts";

const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());

/** Replay causal availability, retaining publication order for simultaneous evidence. */
export function getPaeBarReplayObservations(input: Pick<PaeDetectorInput, "bars" | "asOf">): Array<{ bar: PaeBar; decisionTime: number }> {
  const ordered: Array<{ bar: PaeBar; decisionTime: number }> = [];
  let pending: typeof ordered = [];
  const flush = () => {
    // Stable sorting preserves publication order on ties; never sort by candle end alone.
    ordered.push(...pending.sort((a, b) => a.decisionTime - b.decisionTime));
    pending = [];
  };
  for (const bar of input.bars) {
    const endTime = validTime(bar.endTime) ? bar.endTime + PAE_DECISION_DELAY_SECONDS : -Infinity;
    const receivedTime = validTime(bar.receivedTime) ? bar.receivedTime : -Infinity;
    const decisionTime = Math.max(endTime, receivedTime);
    if (decisionTime > input.asOf) continue;
    if (decisionTime === -Infinity) {
      // No timestamp can locate this invalid row causally: retain its publication barrier.
      flush();
      ordered.push({ bar, decisionTime: input.asOf });
    } else {
      pending.push({ bar, decisionTime });
    }
  }
  flush();
  return ordered;
}
