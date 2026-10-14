import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PaeBar } from "../pae-contracts";
import type { PaeSignalInput } from "../pae-signal-contracts";
import { detectPaeBase, getPaeBarRejection } from "../pae-detector";
import { getPaeBarReplayObservations } from "../pae-bar-replay";
import { detectPaeSignals } from "../pae-signals";
import { selectPaeRandomOffset } from "../pae-random-offset";
import { selectPaeSupportControl } from "../pae-support-control";
import { selectPaeOrdinaryBreakout } from "../pae-breakout-control";

const session = {
  symbol: "TEST", sessionDate: "2026-03-09", openingPrice: 100,
  openTime: Date.parse("2026-03-09T13:30:00Z") / 1000,
  closeTime: Date.parse("2026-03-09T20:00:00Z") / 1000,
};
function request(mode: PaeSignalInput["mode"], count = 18): PaeSignalInput {
  const bars = Array.from({ length: count }, (_, i): PaeBar => {
    const index = i + 1;
    const endTime = session.openTime + index * 300;
    const common = { endTime, receivedTime: endTime, quality: "CONTINUOUS" as const };
    if (index === 6) return { ...common, open: 99, high: 100, low: 98.5, close: 98.8, volume: 1000 };
    if (index > 6 && index <= 12) return { ...common, open: 98.8, high: 99, low: 98.6, close: 98.8, volume: 500 };
    if (index > 12) return { ...common, open: 98.8, high: 99, low: 98.7, close: 98.76, volume: 100 };
    return { ...common, open: 100, high: 100, low: 99, close: 100, volume: 1000 };
  });
  return { session, mode, bars, asOf: session.closeTime + 1, history: [] };
}

// Pick offset 2 from identity metadata so random selection must validate bars 13 and 14.
const offsetTwoSeed = Array.from({ length: 1000 }, (_, i) => `delay-boundary-${i}`).find((seed) => {
  const digest = createHash("sha256").update(JSON.stringify([
    "pae-random-offset.v1", seed, session.symbol, session.sessionDate, session.openTime + 3600, 0,
  ])).digest();
  const byte = digest.find((value) => value < 252);
  return byte !== undefined && byte % 6 + 1 === 2;
})!;
const paths: Array<[string, (input: PaeSignalInput) => unknown]> = [
  ["detector", detectPaeBase],
  ["signals", detectPaeSignals],
  ["random", (input) => (["PAE-R", "PAE-B"] as const).map((variant) => selectPaeRandomOffset(input, variant, offsetTwoSeed))],
  ["support", selectPaeSupportControl],
  ["breakout", selectPaeOrdinaryBreakout],
];

for (const mode of ["IMMEDIATE", "DELAYED"] as const) {
  for (const predecessorIndex of [0, 11, 12]) {
    const applicablePaths = predecessorIndex === 12 ? paths.filter(([name]) => name !== "detector") : paths;
    describe(`processing-delay receipt boundary (${mode}, predecessor bar ${predecessorIndex + 1})`, () => {
      it.each(applicablePaths)("%s accepts a predecessor during the successor processing delay", (_name, run) => {
        const input = request(mode);
        // No early range selection at bar 13: all post-base paths must inspect bar 14.
        const original = input.bars.map((bar, i) => i === 12 ? { ...bar, low: 98.8, close: 98.9 } : bar);
        const successorIndex = predecessorIndex + 1;
        const end = original[successorIndex].endTime;
        for (const delay of [0.5, 1]) {
          const bars = original.map((bar, i) => i === predecessorIndex ? { ...bar, receivedTime: end + delay } : bar);
          // Nondecreasing raw receipts, but exactly the same causal availability as the reproducer.
          const reference = bars.map((bar, i) => i === successorIndex ? { ...bar, receivedTime: end + delay } : bar);
          const snapshot = structuredClone(bars);
          for (const asOf of [end + 1, input.asOf]) {
            expect(run({ ...input, bars, asOf })).toEqual(run({ ...input, bars: reference, asOf }));
          }
          expect(bars).toEqual(snapshot);
        }
      });

      it.each(applicablePaths)("%s keeps a terminal gap if the predecessor arrives after end+1", (_name, run) => {
        const input = request(mode);
        const successorIndex = predecessorIndex + 1;
        const end = input.bars[successorIndex].endTime;
        const bars = input.bars.map((bar, i) => i === predecessorIndex ? { ...bar, receivedTime: end + 1.5 } : bar);
        const early = run({ ...input, bars, asOf: end + 1 });
        // A permanently missing predecessor is the same terminal outcome; never repair it later.
        expect(early).toEqual(run({ ...input, bars: bars.filter((_, i) => i !== predecessorIndex), asOf: end + 1 }));
        expect(run({ ...input, bars, asOf: end + 1.5 })).toEqual(early);
        expect(run({ ...input, bars })).toEqual(early);
      });
    });
  }
  describe(`causal PAE bar replay (${mode})`, () => {
    it("never replaces a missing-base cancellation when bar 12 arrives after bar 13", () => {
      const input = request(mode, 13);
      const bars = [...input.bars];
      bars[11] = { ...bars[11], receivedTime: bars[12].endTime + 20 };
      const earlyInput = { ...input, bars, asOf: bars[12].endTime + 1 };
      const early = detectPaeBase(earlyInput);
      expect(early.status).toBe("CANCELLED");
      expect(early.base).toBeNull();
      expect(early.cancellation).toEqual({ reason: "MISSING_BAR", barEndTime: bars[12].endTime, decisionTime: earlyInput.asOf });
      for (const asOf of [bars[11].receivedTime, input.asOf]) {
        expect(detectPaeBase({ ...input, bars, asOf })).toEqual(early);
        expect(detectPaeSignals({ ...input, bars, asOf }).baseDetection).toEqual(early);
        expect(selectPaeRandomOffset({ ...input, bars, asOf }, "PAE-R", "fixed").draw).toBeNull();
        expect(selectPaeSupportControl({ ...input, bars, asOf }).signal.termination).toEqual(early.cancellation);
        expect(selectPaeOrdinaryBreakout({ ...input, bars, asOf }).signal.termination).toEqual(early.cancellation);
      }
    });

    it("preserves post-base cancellation and evaluations after a delayed predecessor arrives", () => {
      const input = request(mode, 15);
      const bars = [...input.bars];
      bars[13] = { ...bars[13], receivedTime: bars[14].endTime + 20 };
      const earlyInput = { ...input, bars, asOf: bars[14].endTime + 1 };
      const early = detectPaeSignals(earlyInput);
      expect(early.range.status).toBe("SIGNAL_SELECTED");
      expect(early.breakout.termination).toEqual({ reason: "MISSING_BAR", barEndTime: bars[14].endTime, decisionTime: earlyInput.asOf });
      expect(early.breakout.evaluations).toHaveLength(1);
      for (const asOf of [bars[13].receivedTime, input.asOf]) {
        expect(detectPaeSignals({ ...input, bars, asOf })).toEqual(early);
      }
    });

    it.each(["PAE-R", "PAE-B"] as const)("preserves random %s cancellation after a delayed first post-base bar", (variant) => {
      const input = request(mode);
      const bars = [...input.bars];
      bars[12] = { ...bars[12], receivedTime: bars[13].endTime + 20 };
      const earlyInput = { ...input, bars, asOf: bars[13].endTime + 1 };
      const early = selectPaeRandomOffset(earlyInput, variant, "fixed");
      expect(early.signal.status).toBe("CANCELLED");
      expect(early.signal.termination).toEqual({ reason: "MISSING_BAR", barEndTime: bars[13].endTime, decisionTime: earlyInput.asOf });
      expect(early.signal.evaluations).toEqual([]);
      for (const asOf of [bars[12].receivedTime, input.asOf]) {
        expect(selectPaeRandomOffset({ ...input, bars, asOf }, variant, "fixed")).toEqual(early);
      }
    });

    it("uses true availability order for the detector and post-base slice without mutating input", () => {
      const input = request(mode);
      const baseline = detectPaeSignals(input);
      const random = selectPaeRandomOffset(input, "PAE-R", "fixed");
      const support = selectPaeSupportControl(input);
      const breakout = selectPaeOrdinaryBreakout(input);
      // Put signal observations before the base in publication order; their availability is later.
      const reordered = { ...input, bars: [...input.bars].reverse() };
      const snapshot = structuredClone(reordered);
      expect(detectPaeBase(reordered)).toEqual(baseline.baseDetection);
      expect(detectPaeSignals(reordered)).toEqual(baseline);
      expect(selectPaeRandomOffset(reordered, "PAE-R", "fixed")).toEqual(random);
      expect(selectPaeSupportControl(reordered)).toEqual(support);
      expect(selectPaeOrdinaryBreakout(reordered)).toEqual(breakout);
      expect(reordered).toEqual(snapshot);
    });

    it("retains publication order on equal availability instead of repairing candle gaps", () => {
      const input = request(mode, 13);
      const receipt = input.bars[12].endTime + 20;
      const bars = input.bars.map((bar) => ({ ...bar, receivedTime: receipt }));
      expect(detectPaeSignals({ ...input, bars }).range.status).toBe("SIGNAL_SELECTED");
      const swapped = [...bars];
      [swapped[11], swapped[12]] = [swapped[12], swapped[11]];
      const result = detectPaeBase({ ...input, bars: swapped });
      expect(result.base).toBeNull();
      expect(result.cancellation).toEqual({ reason: "MISSING_BAR", barEndTime: bars[12].endTime, decisionTime: receipt });
    });

    it("keeps unknown-time dirty rows as publication barriers", () => {
      const input = request(mode, 13);
      const dirty = { ...input.bars[11], endTime: NaN, receivedTime: NaN };
      // A valid later-published base bar cannot be moved ahead of an unlocatable dirty row.
      const bars = [...input.bars.slice(0, 11), dirty, input.bars[11], input.bars[12]];
      const result = detectPaeBase({ ...input, bars });
      expect(result.base).toBeNull();
      expect(result.cancellation).toEqual({ reason: "INVALID_TIMESTAMP", barEndTime: NaN, decisionTime: input.asOf });
      expect(selectPaeSupportControl({ ...input, bars }).signal.termination).toEqual(result.cancellation);
    });

    it("timestamps malformed but causally locatable post-base data at its evidence time", () => {
      const input = request(mode, 13);
      const bars = [...input.bars];
      bars[12] = { ...bars[12], receivedTime: NaN };
      const evidenceTime = bars[12].endTime + 1;
      const earlyInput = { ...input, bars, asOf: evidenceTime };
      const early = detectPaeSignals(earlyInput);
      expect(early.range.termination).toEqual({ reason: "INVALID_TIMESTAMP", barEndTime: bars[12].endTime, decisionTime: evidenceTime });
      expect(detectPaeSignals({ ...input, bars })).toEqual(early);
      const random = selectPaeRandomOffset(earlyInput, "PAE-R", "fixed");
      expect(selectPaeRandomOffset({ ...input, bars }, "PAE-R", "fixed")).toEqual(random);
      expect(random.signal.termination).toEqual(early.range.termination);
    });

    it("does not repair a delayed predecessor when the successor is the early-close bar", () => {
      const input = request(mode, 14);
      const bars = [...input.bars];
      const closeTime = bars[13].endTime;
      bars[12] = { ...bars[12], receivedTime: closeTime + 20 };
      const atClose = { ...input, session: { ...session, closeTime }, bars, asOf: closeTime + 1 };
      const early = detectPaeSignals(atClose);
      expect(early.range.termination).toEqual({ reason: "MISSING_BAR", barEndTime: closeTime, decisionTime: closeTime + 1 });
      expect(early.breakout.status).toBe("CANCELLED");
      expect(detectPaeSignals({ ...atClose, asOf: closeTime + 20 })).toEqual(early);
      const random = selectPaeRandomOffset(atClose, "PAE-R", "fixed");
      expect(random.signal.termination).toEqual(early.range.termination);
      expect(selectPaeRandomOffset({ ...atClose, asOf: closeTime + 20 }, "PAE-R", "fixed")).toEqual(random);
    });

    it("keeps equal-availability post-base publication ties rather than sorting by end", () => {
      const input = request(mode, 14);
      const bars = [...input.bars];
      const receipt = bars[13].endTime + 20;
      bars[12] = { ...bars[12], receivedTime: receipt };
      bars[13] = { ...bars[13], receivedTime: receipt };
      expect(detectPaeSignals({ ...input, bars }).range.status).toBe("SIGNAL_SELECTED");
      [bars[12], bars[13]] = [bars[13], bars[12]];
      const result = detectPaeSignals({ ...input, bars });
      expect(result.baseDetection.status).toBe("BASE_FROZEN");
      expect(result.range.termination).toEqual({ reason: "MISSING_BAR", barEndTime: bars[12].endTime, decisionTime: receipt });
      expect(result.breakout.termination).toEqual(result.range.termination);
      expect(selectPaeRandomOffset({ ...input, bars }, "PAE-R", "fixed").signal.termination).toEqual(result.range.termination);
    });

    it("rejects duplicate and late older post-base observations without rewriting the base", () => {
      const input = request(mode, 13);
      for (const index of [10, 11]) {
        const late = { ...input.bars[index], receivedTime: input.bars[11].endTime + 20 };
        const bars = [...input.bars, late];
        const result = detectPaeSignals({ ...input, bars });
        expect(result.baseDetection.status).toBe("BASE_FROZEN");
        expect(result.range.termination).toEqual({ reason: "OUT_OF_ORDER_BAR", barEndTime: late.endTime, decisionTime: late.receivedTime });
        expect(result.breakout.termination).toEqual(result.range.termination);
        expect(selectPaeRandomOffset({ ...input, bars }, "PAE-R", "fixed").signal.termination).toEqual(result.range.termination);
      }
    });

    it("keeps a selected random signal unchanged when a later predecessor arrives", () => {
      const input = request(mode, 20);
      const seed = "fixed";
      const selected = selectPaeRandomOffset(input, "PAE-R", seed);
      const chosenIndex = selected.draw!.offset + 11;
      const bars = [...input.bars];
      bars[chosenIndex + 1] = { ...bars[chosenIndex + 1], receivedTime: bars[chosenIndex + 2].endTime + 20 };
      expect(selectPaeRandomOffset({ ...input, bars, asOf: bars[chosenIndex].endTime + 1 }, "PAE-R", seed)).toEqual(selected);
      expect(selectPaeRandomOffset({ ...input, bars }, "PAE-R", seed)).toEqual(selected);
    });
  });
}

describe("getPaeBarRejection causal ordering", () => {
  it("allows raw receipt inversion within end+1, but rejects backwards availability", () => {
    const input = request("IMMEDIATE", 2);
    const [first, second] = input.bars;
    for (const delay of [0.5, 1]) {
      expect(getPaeBarRejection(second, { ...first, receivedTime: second.endTime + delay }, session.openTime, session.closeTime)).toBeNull();
    }
    expect(getPaeBarRejection(second, { ...first, receivedTime: second.endTime + 1.5 }, session.openTime, session.closeTime)).toBe("OUT_OF_ORDER_BAR");
    expect(getPaeBarRejection(first, first, session.openTime, session.closeTime)).toBe("OUT_OF_ORDER_BAR");
    expect(getPaeBarRejection(first, second, session.openTime, session.closeTime)).toBe("OUT_OF_ORDER_BAR");
  });
});

describe("getPaeBarReplayObservations", () => {
  it("uses max(end+1, receipt), preserves ties and leaves frozen rows untouched", () => {
    const input = request("IMMEDIATE", 3);
    const receipt = input.bars[2].endTime + 20;
    const bars = Object.freeze(input.bars.map((bar, i) => Object.freeze({ ...bar, receivedTime: i < 2 ? receipt : bar.endTime })));
    const snapshot = structuredClone(bars);
    expect(getPaeBarReplayObservations({ bars, asOf: receipt - 1 })).toEqual([
      { bar: bars[2], decisionTime: bars[2].endTime + 1 },
    ]);
    expect(getPaeBarReplayObservations({ bars, asOf: receipt })).toEqual([
      { bar: bars[2], decisionTime: bars[2].endTime + 1 },
      { bar: bars[0], decisionTime: receipt }, { bar: bars[1], decisionTime: receipt },
    ]);
    expect(bars).toEqual(snapshot);
  });

  it("cannot sort evidence across a row with neither usable timestamp", () => {
    const input = request("IMMEDIATE", 2);
    const dirty = { ...input.bars[0], endTime: NaN, receivedTime: NaN };
    const bars = [input.bars[1], dirty, input.bars[0]];
    expect(getPaeBarReplayObservations({ ...input, bars })).toEqual([
      { bar: bars[0], decisionTime: bars[0].endTime + 1 },
      { bar: dirty, decisionTime: input.asOf },
      { bar: bars[2], decisionTime: bars[2].endTime + 1 },
    ]);
  });

  it("uses either valid timestamp to locate malformed data and excludes provably future rows", () => {
    const input = request("IMMEDIATE", 2);
    const asOf = input.bars[0].endTime + 1;
    for (const patch of [{ endTime: NaN }, { receivedTime: NaN }]) {
      const available = { ...input.bars[0], ...patch };
      const future = { ...input.bars[1], ...patch };
      expect(getPaeBarReplayObservations({ bars: [future, available], asOf })).toEqual([
        { bar: available, decisionTime: Number.isNaN(patch.endTime) ? available.receivedTime : available.endTime + 1 },
      ]);
    }
  });
});
