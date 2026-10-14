import { describe, expect, it } from "vitest";
import type { PaeBar, PaeSession } from "../pae-contracts";
import { PAE_CONTROL_VERSION } from "../pae-control-contracts";
import { selectPaeOrdinaryBreakout } from "../pae-breakout-control";
import { evaluatePaeSignalCandle } from "../pae-candle-signal";
import type { PaeSignalInput } from "../pae-signal-contracts";

const session: PaeSession = {
  symbol: "TEST", sessionDate: "2026-03-09", openingPrice: 100,
  openTime: Date.parse("2026-03-09T13:30:00Z") / 1000,
  closeTime: Date.parse("2026-03-09T20:00:00Z") / 1000,
};
const dates = [
  "2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12",
  "2026-02-13", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
  "2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27",
  "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06",
];
function bar(index: number, patch: Partial<PaeBar> = {}): PaeBar {
  const endTime = session.openTime + index * 300;
  return { endTime, receivedTime: endTime, quality: "CONTINUOUS", open: 100, high: 100, low: 99, close: 100, volume: 1000, ...patch };
}
function request(count = 8): PaeSignalInput {
  return {
    mode: "IMMEDIATE", session, bars: Array.from({ length: count }, (_, n) => bar(n + 1)),
    asOf: session.closeTime + 1, priorSessionDates: dates,
    history: dates.map((date) => {
      const openTime = Date.parse(`${date}T14:30:00Z`) / 1000;
      return { session: { ...session, sessionDate: date, openTime, closeTime: openTime + 23400 },
        bars: Array.from({ length: 55 }, (_, n) => {
          const endTime = openTime + (n + 1) * 300;
          return { ...bar(1), endTime, receivedTime: endTime, volume: 200 };
        }) };
    }),
  };
}
function replace(input: PaeSignalInput, index: number, patch: Partial<PaeBar>) {
  input.bars = input.bars.map((b, n) => n === index - 1 ? { ...b, ...patch } : b);
}
const expansion = { open: 100, high: 100.4, low: 100, close: 100.3, volume: 300 };

describe("selectPaeOrdinaryBreakout", () => {
  it("selects without pressure, width or contraction qualification and excludes the candle from levels", () => {
    const input = request();
    replace(input, 7, expansion);
    const before = structuredClone(input);
    const result = selectPaeOrdinaryBreakout(input);
    expect(result).toMatchObject({ version: PAE_CONTROL_VERSION, origin: "ORDINARY_BREAKOUT", session,
      levels: { startTime: session.openTime + 300, endTime: session.openTime + 1800,
        high: 100, low: 99, width: 1, decisionTime: session.openTime + 1801 },
      signal: { variant: "PAE-B", status: "SIGNAL_SELECTED", signal: {
        barEndTime: session.openTime + 2100, decisionTime: session.openTime + 2101, entryCeiling: 100.5006,
      } } });
    expect(result).not.toHaveProperty("baseDetection");
    expect(input).toEqual(before);
    expect(result.candidates[0].rejections).toEqual(["REFERENCE_INCOMPLETE"]);
  });

  it("does not apply low-extension qualification", () => {
    const input = request(14);
    for (let index = 7; index <= 12; index++) replace(input, index, { low: 90 });
    replace(input, 13, expansion);
    expect(selectPaeOrdinaryBreakout(input).levels?.low).toBe(90);
  });

  it("invalidates only the current candidate on a below-range close and continues rolling", () => {
    const input = request();
    replace(input, 7, { open: 99, high: 99, low: 98, close: 98.5 });
    replace(input, 8, { ...expansion, low: 97 });

    const result = selectPaeOrdinaryBreakout(input);
    expect(result.candidates[1].rejections).toEqual(["CLOSE_BELOW_BASE"]);
    expect(result.signal.status).toBe("SIGNAL_SELECTED");
    expect(result.signal.signal?.barEndTime).toBe(session.openTime + 2400);
    expect(result.levels).toMatchObject({ startTime: session.openTime + 600, endTime: session.openTime + 2100, low: 98 });
    expect(result.signal.termination).toBeNull();
  });

  it("freezes the first signal even when its stop geometry would fail downstream economics", () => {
    const input = request(10);
    replace(input, 1, { low: 80 });
    replace(input, 7, expansion);
    replace(input, 8, { open: 100, high: 101, low: 100, close: 100.9, volume: 500 });
    const first = selectPaeOrdinaryBreakout(input);
    expect(first.levels?.width).toBe(20);
    expect(first.signal.signal?.close).toBe(100.3);
    expect(first.signal.evaluations).toHaveLength(1);
    replace(input, 9, { high: NaN, receivedTime: NaN });
    expect(selectPaeOrdinaryBreakout(input)).toEqual(first);
  });

  it.each([7, 54])("accepts signal end slot %i within the inclusive 10:00–14:00 window", (index) => {
    const input = request(55);
    replace(input, index, expansion);
    expect(selectPaeOrdinaryBreakout(input).signal.signal?.barEndTime).toBe(session.openTime + index * 300);
  });

  it("cannot substitute history for the 10:00 candidate and excludes 14:05", () => {
    const input = request(55);
    replace(input, 6, expansion);
    replace(input, 55, { ...expansion, high: 101, close: 100.9 });
    const result = selectPaeOrdinaryBreakout(input);
    expect(result.signal.status).toBe("NO_SIGNAL");
    expect(result.candidates).toHaveLength(49);
    expect(result.signal.signal).toBeNull();
  });

  it("rejects zero-width rolling ranges", () => {
    const input = request(7);
    for (let index = 1; index <= 6; index++) replace(input, index, { low: 100 });
    replace(input, 7, expansion);
    expect(selectPaeOrdinaryBreakout(input).candidates[1].rejections).toEqual(["ZERO_WIDTH"]);
  });

  it.each([
    [{ ...expansion, close: 100.05, low: 100.04, high: 100.05, open: 100.05 }, "BREAKOUT_NOT_ABOVE_BUFFER"],
    [{ ...expansion, volume: 299.999999 }, "VOLUME_BELOW_THRESHOLD"],
    [{ ...expansion, close: 100.299999 }, "WEAK_CLOSE_LOCATION"],
    [{ open: 100.3, high: 100.3, low: 100.3, close: 100.3, volume: 300 }, "ZERO_SIGNAL_RANGE"],
  ] as const)("uses the canonical B rejection for %j", (patch, reason) => {
    const input = request(7);
    replace(input, 7, patch);
    const result = selectPaeOrdinaryBreakout(input);
    expect(result.signal.evaluations[0].rejections).toContain(reason);
    expect(result.signal.signal).toBeNull();
  });

  it("does not round a prior-20 mean down at the volume threshold", () => {
    const input = request(7);
    replace(input, 7, { ...expansion, volume: 0.15 });
    input.history = input.history.map((record, n) => ({ ...record,
      bars: record.bars.map((b) => ({ ...b, volume: n === 0 ? 0.1000000000000001 : 0.1 })) }));
    const result = selectPaeOrdinaryBreakout(input);
    expect(result.signal.evaluations[0].volumeBaseline?.meanVolumeExact).toBe("0.100000000000000005");
    expect(result.signal.signal).toBeNull();
  });

  it("requires declared preceding20 same-Toronto-slot history, including across DST", () => {
    const input = request(7);
    replace(input, 7, expansion);
    expect(selectPaeOrdinaryBreakout(input).signal.signal?.volumeBaseline?.meanVolume).toBe(200);
    input.priorSessionDates = undefined;
    expect(selectPaeOrdinaryBreakout(input).signal.evaluations[0].volumeBaseline?.reason).toBe("CALENDAR_UNAVAILABLE");
    input.priorSessionDates = dates;
    input.history = input.history.map((record, n) => n === 0 ? { ...record, bars: record.bars.filter((_, index) => index !== 6) } : record);
    expect(selectPaeOrdinaryBreakout(input).signal.evaluations[0].volumeBaseline?.reason).toBe("HISTORY_SLOT_MISSING");
  });

  it("does not use historical publication after the signal decision even at a later asOf", () => {
    const input = request(7);
    replace(input, 7, expansion);
    input.history = input.history.map((record, n) => n === 0 ? { ...record,
      bars: record.bars.map((b) => ({ ...b, receivedTime: session.openTime + 2102 })) } : record);
    expect(selectPaeOrdinaryBreakout(input).signal.evaluations[0].volumeBaseline?.reason).toBe("REFERENCE_UNAVAILABLE_AT_DECISION");
  });

  it("waits for completion, processing delay and receipt and ignores unavailable bad rows", () => {
    const input = request(8);
    replace(input, 7, { ...expansion, receivedTime: session.openTime + 2103 });
    input.asOf = session.openTime + 2100;
    expect(selectPaeOrdinaryBreakout(input).signal.status).toBe("WAITING_FOR_SIGNAL");
    input.asOf = session.openTime + 2102;
    replace(input, 8, { high: NaN, receivedTime: NaN });
    expect(selectPaeOrdinaryBreakout(input).signal.signal).toBeNull();
    input.asOf++;
    expect(selectPaeOrdinaryBreakout(input).signal.signal?.decisionTime).toBe(input.asOf);
  });

  it.each([
    [{ high: NaN }, "INVALID_OHLCV"], [{ volume: 0 }, "INVALID_OHLCV"],
    [{ quality: "HALTED" }, "NON_CONTINUOUS_BAR"], [{ quality: "AUCTION_CONTAMINATED" }, "NON_CONTINUOUS_BAR"],
    [{ endTime: NaN, receivedTime: NaN }, "INVALID_TIMESTAMP"],
    [{ receivedTime: session.openTime + 2099 }, "INVALID_TIMESTAMP"],
    [{ endTime: session.openTime + 2101, receivedTime: session.openTime + 2101 }, "MISALIGNED_BAR"],
  ] as const)("cancels on observable bad rows %j", (patch, reason) => {
    const input = request(7);
    replace(input, 7, patch);
    expect(selectPaeOrdinaryBreakout(input).signal).toMatchObject({ status: "CANCELLED", termination: { reason } });
  });

  it("cancels gaps and duplicates instead of compressing or sorting", () => {
    const input = request();
    input.bars = input.bars.filter((_, n) => n !== 3);
    expect(selectPaeOrdinaryBreakout(input).signal.termination?.reason).toBe("MISSING_BAR");
    const duplicate = request();
    duplicate.bars = [...duplicate.bars.slice(0, 4), duplicate.bars[3], ...duplicate.bars.slice(4)];
    expect(selectPaeOrdinaryBreakout(duplicate).signal.termination?.reason).toBe("OUT_OF_ORDER_BAR");
  });

  it("preserves the earliest cancellation when a missing bar arrives later", () => {
    const input = request(13);
    replace(input, 12, { receivedTime: input.bars[12].endTime + 20 });
    replace(input, 13, expansion);
    const early = selectPaeOrdinaryBreakout({ ...input, asOf: input.bars[12].endTime + 1 });
    expect(early.levels).toBeNull();
    expect(early.signal.termination).toEqual({ reason: "MISSING_BAR",
      barEndTime: input.bars[12].endTime, decisionTime: input.bars[12].endTime + 1 });
    for (const asOf of [input.bars[11].receivedTime, session.closeTime + 1]) {
      expect(selectPaeOrdinaryBreakout({ ...input, asOf })).toEqual(early);
    }
    expect(selectPaeOrdinaryBreakout({ ...input,
      bars: [...input.bars.slice(0, 11), input.bars[12], input.bars[11]] })).toEqual(early);
  });

  it("replays genuinely earlier receipts first without mutating input", () => {
    const input = request(14);
    replace(input, 13, expansion);
    const canonical = selectPaeOrdinaryBreakout(input);
    input.bars = [...input.bars.slice(0, 12), input.bars[13], input.bars[12]];
    const before = structuredClone(input);
    expect(selectPaeOrdinaryBreakout(input)).toEqual(canonical);
    expect(input).toEqual(before);
  });

  it("retains equal-availability publication order and validates late older bars", () => {
    const input = request(14);
    replace(input, 13, { ...expansion, receivedTime: input.bars[13].endTime + 20 });
    replace(input, 14, { receivedTime: input.bars[13].endTime + 20 });
    expect(selectPaeOrdinaryBreakout(input).signal.status).toBe("SIGNAL_SELECTED");
    input.bars = [...input.bars.slice(0, 12), input.bars[13], input.bars[12]];
    expect(selectPaeOrdinaryBreakout(input).signal.termination).toEqual({ reason: "MISSING_BAR",
      barEndTime: input.bars[12].endTime, decisionTime: input.bars[12].receivedTime });
    const late = request(12);
    late.bars = [...late.bars, { ...late.bars[10], receivedTime: late.bars[11].endTime + 20 }];
    expect(selectPaeOrdinaryBreakout(late).signal.termination).toEqual({ reason: "OUT_OF_ORDER_BAR",
      barEndTime: late.bars[10].endTime, decisionTime: late.bars[12].receivedTime });
  });

  it("cancels at the earlier gap, not the subsequently received prerequisite", () => {
    const input = request();
    replace(input, 6, { receivedTime: session.openTime + 2405 });
    expect(selectPaeOrdinaryBreakout(input).signal.termination).toMatchObject({ reason: "MISSING_BAR",
      barEndTime: session.openTime + 2100, decisionTime: session.openTime + 2101 });
  });

  it("stops at observed early close while keeping incomplete prefixes pending", () => {
    const input = request(7);
    input.session = { ...session, closeTime: session.openTime + 2100 };
    expect(selectPaeOrdinaryBreakout(input).signal.status).toBe("NO_SIGNAL");
    input.asOf = session.openTime + 1801;
    expect(selectPaeOrdinaryBreakout(input).signal.status).toBe("WAITING_FOR_SIGNAL");
    input.asOf = session.openTime + 2101;
    replace(input, 7, expansion);
    expect(selectPaeOrdinaryBreakout(input).signal.status).toBe("SIGNAL_SELECTED");
  });

  it("validates session metadata without fabricating a pressure detector", () => {
    const input = request();
    input.session = { ...session, sessionDate: "2026-03-08" };
    expect(() => selectPaeOrdinaryBreakout(input)).toThrow("sessionDate");
  });

  it("exposes the shared evaluator with identical selected B output", () => {
    const input = request(7);
    replace(input, 7, expansion);
    const result = selectPaeOrdinaryBreakout(input);
    const candle = evaluatePaeSignalCandle({ ...input, variant: "PAE-B", levels: result.levels!,
      bar: input.bars[6], decisionTime: session.openTime + 2101 });
    expect(candle.signal).toEqual(result.signal.signal);
    expect(candle.evaluation).toEqual(result.signal.evaluations[0]);
  });
});
