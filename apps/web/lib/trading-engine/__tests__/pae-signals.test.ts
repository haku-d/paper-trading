import { describe, expect, it } from "vitest";
import type { PaeBar, PaeSession } from "../pae-contracts";
import type { PaeSignalInput } from "../pae-signal-contracts";
import { detectPaeSignals } from "../pae-signals";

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
function request(count = 18): PaeSignalInput {
  const bars = Array.from({ length: count }, (_, i) => {
    const index = i + 1;
    if (index === 6) return bar(index, { open: 99, low: 98.5, close: 98.8 });
    if (index > 6 && index <= 12) return bar(index, { open: 98.8, high: 99, low: 98.6, close: 98.8, volume: 500 });
    if (index > 12) return bar(index, { open: 98.9, high: 99, low: 98.8, close: 98.9, volume: 100 });
    return bar(index);
  });
  const history = dates.map((date) => {
    const openTime = Date.parse(`${date}T14:30:00Z`) / 1000;
    const prior = { ...session, sessionDate: date, openTime, closeTime: openTime + 23400 };
    return { session: prior, bars: Array.from({ length: 6 }, (_, i) => {
      const endTime = openTime + (13 + i) * 300;
      return { ...bar(1), endTime, receivedTime: endTime, high: 101, volume: 200 };
    }) };
  });
  return { mode: "IMMEDIATE", session, bars, asOf: session.closeTime + 1, history, priorSessionDates: [...dates] };
}
function replace(i: PaeSignalInput, index: number, patch: Partial<PaeBar>): void {
  i.bars = i.bars.map((b, n) => n === index - 1 ? { ...b, ...patch } : b);
}
const rejection = { open: 98.8, high: 99, low: 98.7, close: 98.76, volume: 100 };
const expansion = { open: 98.8, high: 99.2, low: 98.8, close: 99.1, volume: 300 };

describe("detectPaeSignals", () => {
  it("keeps both variants unavailable when pressure/base detection has not qualified", () => {
    for (const count of [0, 5, 11]) {
      const result = detectPaeSignals(request(count));
      expect(result.range.status).toBe("BASE_UNAVAILABLE");
      expect(result.breakout.status).toBe("BASE_UNAVAILABLE");
      expect(result.range.evaluations).toEqual([]);
      expect(result.breakout.signal).toBeNull();
    }
  });

  it("keeps incomplete signal prefixes pending without declaring failure", () => {
    for (const count of [12, 13, 17]) {
      const result = detectPaeSignals(request(count));
      expect(result.range.status).toBe("WAITING_FOR_SIGNAL");
      expect(result.breakout.status).toBe("WAITING_FOR_SIGNAL");
      expect(result.range.evaluations).toHaveLength(count - 12);
    }
  });

  it.each([13, 18])("can choose the first or sixth signal-window bar (%i)", (index) => {
    const i = request();
    replace(i, index, rejection);
    const result = detectPaeSignals(i);
    expect(result.range.status).toBe("SIGNAL_SELECTED");
    expect(result.range.signal).toEqual({ barEndTime: session.openTime + index * 300, decisionTime: session.openTime + index * 300 + 1,
      close: 98.76, volume: 100, entryCeiling: 98.84, volumeBaseline: null });
    expect(result.range.evaluations).toHaveLength(index - 12);
  });

  it("ignores the base bars and the seventh subsequent bar as signal candidates", () => {
    const i = request(19);
    replace(i, 19, rejection);
    const result = detectPaeSignals(i);
    expect(result.range.status).toBe("NO_SIGNAL");
    expect(result.breakout.status).toBe("NO_SIGNAL");
    expect(result.range.evaluations).toHaveLength(6);
    expect(result.range.signal).toBeNull();
  });

  it("uses exact inclusive 25% support and 40% recovery boundaries", () => {
    const i = request(13);
    replace(i, 13, rejection);
    expect(detectPaeSignals(i).range.status).toBe("SIGNAL_SELECTED");
    replace(i, 13, { low: 98.700001 });
    expect(detectPaeSignals(i).range.evaluations[0].rejections).toEqual(["SUPPORT_NOT_TESTED"]);
    replace(i, 13, { low: 98.7, close: 98.759999 });
    expect(detectPaeSignals(i).range.evaluations[0].rejections).toEqual(["RECOVERY_TOO_WEAK"]);
  });

  it("invalidates before candle evaluation on a close below the frozen base", () => {
    const i = request(13);
    replace(i, 13, { low: 98.4, close: 98.59 });
    const result = detectPaeSignals(i);
    for (const variant of [result.range, result.breakout]) {
      expect(variant.status).toBe("INVALIDATED");
      expect(variant.evaluations).toEqual([]);
      expect(variant.termination).toEqual({ reason: "CLOSE_BELOW_BASE", barEndTime: session.openTime + 3900, decisionTime: session.openTime + 3901 });
    }
  });

  it("permits low undercut and close equal to the base low without invalidation", () => {
    const i = request(13);
    replace(i, 13, { low: 98.3, close: 98.6 });
    expect(detectPaeSignals(i).range.status).toBe("WAITING_FOR_SIGNAL");
    replace(i, 13, { close: 98.8 });
    expect(detectPaeSignals(i).range.status).toBe("SIGNAL_SELECTED");
  });

  it("keeps an earlier range signal unchanged while breakout later selects independently", () => {
    const i = request(14);
    replace(i, 13, rejection);
    replace(i, 14, expansion);
    const result = detectPaeSignals(i);
    expect(result.range.signal?.barEndTime).toBe(session.openTime + 3900);
    expect(result.breakout.status).toBe("SIGNAL_SELECTED");
    expect(result.breakout.signal?.barEndTime).toBe(session.openTime + 4200);
    expect(result.breakout.signal?.volumeBaseline?.meanVolume).toBe(200);
    expect(result.range.evaluations).toHaveLength(1);
    expect(result.breakout.evaluations).toHaveLength(2);
  });

  it("does not retroactively invalidate selected variants", () => {
    const i = request(14);
    replace(i, 13, rejection);
    replace(i, 14, { low: 98.4, close: 98.5 });
    const result = detectPaeSignals(i);
    expect(result.range.status).toBe("SIGNAL_SELECTED");
    expect(result.range.termination).toBeNull();
    expect(result.breakout.status).toBe("INVALIDATED");
  });

  it("never chooses a more convenient second signal or rebases", () => {
    const i = request(14);
    replace(i, 13, rejection);
    replace(i, 14, { ...rejection, close: 98.9 });
    expect(detectPaeSignals(i).range.signal?.close).toBe(98.76);
    const before = detectPaeSignals(i).baseDetection;
    replace(i, 14, { low: 90, close: 98.9 });
    expect(detectPaeSignals(i).baseDetection).toEqual(before);
  });

  it("selects breakout at exact 1.5 volume and 75% close-location boundaries", () => {
    const i = request(13);
    replace(i, 13, expansion);
    const result = detectPaeSignals(i);
    expect(result.breakout.status).toBe("SIGNAL_SELECTED");
    expect(result.breakout.signal?.entryCeiling).toBe(99.2982);
    expect(result.breakout.signal?.volumeBaseline).toMatchObject({ status: "AVAILABLE", sampleCount: 20, meanVolume: 200 });
    replace(i, 13, { volume: 299.999999 });
    expect(detectPaeSignals(i).breakout.evaluations[0].rejections).toContain("VOLUME_BELOW_THRESHOLD");
    replace(i, 13, { volume: 300, close: 99.099999 });
    expect(detectPaeSignals(i).breakout.evaluations[0].rejections).toContain("WEAK_CLOSE_LOCATION");
  });

  it("does not round the reference mean down when deciding volume confirmation", () => {
    const i = request(13);
    replace(i, 13, { ...expansion, volume: 0.15 });
    i.history = i.history.map((record, n) => ({ ...record,
      bars: record.bars.map((b) => ({ ...b, volume: n === 0 ? 0.1000000000000001 : 0.1 })),
    }));
    const result = detectPaeSignals(i).breakout;
    expect(result.status).toBe("WAITING_FOR_SIGNAL");
    expect(result.evaluations[0].volumeBaseline?.meanVolumeExact).toBe("0.100000000000000005");
    expect(result.evaluations[0].rejections).toContain("VOLUME_BELOW_THRESHOLD");
  });

  it("requires breakout strictly above the 0.05% buffer", () => {
    const i = request(13);
    replace(i, 13, { open: 99.0495, low: 99.04, high: 99.05, close: 99.0495, volume: 300 });
    expect(detectPaeSignals(i).breakout.evaluations[0].rejections).toEqual(["BREAKOUT_NOT_ABOVE_BUFFER"]);
    replace(i, 13, { close: 99.049501 });
    expect(detectPaeSignals(i).breakout.status).toBe("SIGNAL_SELECTED");
  });

  it("rejects zero-range breakout bars without dividing by zero", () => {
    const i = request(13);
    replace(i, 13, { open: 99.1, high: 99.1, low: 99.1, close: 99.1, volume: 300 });
    expect(detectPaeSignals(i).breakout.evaluations[0].rejections).toEqual(["ZERO_SIGNAL_RANGE"]);
  });

  it("records unavailable calendar/slot history without accepting a breakout", () => {
    const i = request(13);
    replace(i, 13, expansion);
    i.priorSessionDates = undefined;
    let result = detectPaeSignals(i);
    expect(result.breakout.evaluations[0].rejections).toContain("VOLUME_BASELINE_UNAVAILABLE");
    expect(result.breakout.evaluations[0].volumeBaseline?.reason).toBe("CALENDAR_UNAVAILABLE");
    i.priorSessionDates = dates;
    i.history = [];
    result = detectPaeSignals(i);
    expect(result.breakout.evaluations[0].volumeBaseline?.reason).toBe("HISTORY_SESSION_MISSING");
    expect(result.breakout.signal).toBeNull();
  });

  it("uses baseline availability at the signal decision, not a later replay asOf", () => {
    const i = request(13);
    replace(i, 13, expansion);
    i.history = i.history.map((record, n) => n === 0 ? { ...record, bars: record.bars.map((b) => ({ ...b, receivedTime: session.openTime + 3902 })) } : record);
    const result = detectPaeSignals(i);
    expect(result.breakout.signal).toBeNull();
    expect(result.breakout.evaluations[0].volumeBaseline?.reason).toBe("REFERENCE_UNAVAILABLE_AT_DECISION");
  });

  it("does not inspect unavailable signal OHLCV or future historical corrections", () => {
    const i = request(14);
    replace(i, 13, expansion);
    i.asOf = session.openTime + 3901;
    const before = detectPaeSignals(i);
    replace(i, 14, { high: NaN, receivedTime: NaN });
    i.history = i.history.map((record, n) => n === 0 ? { ...record, bars: [...record.bars,
      { ...record.bars[0], receivedTime: session.openTime + 5000, volume: NaN }] } : record);
    expect(detectPaeSignals(i)).toEqual(before);
  });

  it("publishes a selected signal only after the bar and receipt are available", () => {
    const i = request(13);
    replace(i, 13, { ...rejection, receivedTime: session.openTime + 3930 });
    i.asOf = session.openTime + 3929;
    expect(detectPaeSignals(i).range.status).toBe("WAITING_FOR_SIGNAL");
    i.asOf += 1;
    expect(detectPaeSignals(i).range.signal?.decisionTime).toBe(session.openTime + 3930);
  });

  it.each([
    { high: NaN }, { high: 1 }, { volume: 0 }, { quality: "HALTED" as const },
    { receivedTime: session.openTime + 3899 },
  ])("cancels pending variants on invalid post-base data %j", (patch) => {
    const i = request(13);
    replace(i, 13, patch);
    const result = detectPaeSignals(i);
    expect(result.baseDetection.status).toBe("BASE_FROZEN");
    expect(result.range.status).toBe("CANCELLED");
    expect(result.breakout.status).toBe("CANCELLED");
  });

  it("fails closed when post-base timestamp availability cannot be established", () => {
    const i = request(13);
    replace(i, 13, { endTime: NaN, receivedTime: NaN });
    const result = detectPaeSignals(i);
    expect(result.range.termination).toMatchObject({ reason: "INVALID_TIMESTAMP", decisionTime: i.asOf });
    expect(result.breakout.status).toBe("CANCELLED");
  });

  it("cancels at the successor availability rather than a delayed predecessor receipt", () => {
    const i = request(14);
    const lateReceipt = session.openTime + 4210;
    replace(i, 13, { receivedTime: lateReceipt });
    const result = detectPaeSignals(i);
    expect(result.range.termination).toEqual({ reason: "MISSING_BAR", barEndTime: session.openTime + 4200, decisionTime: session.openTime + 4201 });
    expect(result.breakout.termination?.decisionTime).toBe(session.openTime + 4201);
    expect(detectPaeSignals({ ...i, asOf: session.openTime + 4201 })).toEqual(result);
  });

  it("detects post-base gaps and duplicate rows without compressing or sorting", () => {
    const i = request(14);
    i.bars = i.bars.filter((_, n) => n !== 12);
    expect(detectPaeSignals(i).range.termination?.reason).toBe("MISSING_BAR");
    const duplicate = request(14);
    duplicate.bars = [...duplicate.bars.slice(0, 13), duplicate.bars[12], duplicate.bars[13]];
    expect(detectPaeSignals(duplicate).range.termination?.reason).toBe("OUT_OF_ORDER_BAR");
  });

  it("cancels only still-pending variants after a valid first signal", () => {
    const i = request(14);
    replace(i, 13, rejection);
    replace(i, 14, { high: 1 });
    const result = detectPaeSignals(i);
    expect(result.range.status).toBe("SIGNAL_SELECTED");
    expect(result.breakout.status).toBe("CANCELLED");
  });

  it("stops at an observed early close instead of extending signals into another session", () => {
    const i = request(15);
    i.session = { ...session, closeTime: session.openTime + 4500 };
    const result = detectPaeSignals(i);
    expect(result.range.status).toBe("NO_SIGNAL");
    expect(result.breakout.status).toBe("NO_SIGNAL");
    expect(result.range.evaluations).toHaveLength(3);
  });

  it("expires immediately when the base completes on the observed session close", () => {
    const i = request(12);
    i.session = { ...session, closeTime: session.openTime + 3600 };
    const result = detectPaeSignals(i);
    expect(result.baseDetection.status).toBe("BASE_FROZEN");
    expect(result.range.status).toBe("NO_SIGNAL");
    expect(result.breakout.status).toBe("NO_SIGNAL");
    expect(result.range.evaluations).toEqual([]);
  });

  it("uses the selected delayed base rather than the rejected immediate one", () => {
    const i = request(14);
    i.mode = "DELAYED";
    replace(i, 7, { high: 100 });
    // The later base includes bar 13 and freezes high=99, low=98.6.
    replace(i, 14, rejection);
    const result = detectPaeSignals(i);
    expect(result.baseDetection.base?.endTime).toBe(session.openTime + 3900);
    expect(result.range.signal?.barEndTime).toBe(session.openTime + 4200);
  });

  it("leaves all inputs unchanged and exposes no execution approval", () => {
    const i = request(13);
    replace(i, 13, rejection);
    const before = structuredClone(i);
    const result = detectPaeSignals(i);
    expect(i).toEqual(before);
    for (const name of ["stop", "target", "quantity", "order", "entryFillable", "riskApproved"]) {
      expect(result.range.signal).not.toHaveProperty(name);
    }
  });
});
