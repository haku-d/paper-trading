import { describe, expect, it } from "vitest";
import type { PaeBar, PaeSession } from "../pae-contracts";
import { PAE_CONTROL_VERSION } from "../pae-control-contracts";
import { detectPaeBase, validatePaeInput } from "../pae-detector";
import type { PaeSignalInput } from "../pae-signal-contracts";
import { selectPaeSupportControl } from "../pae-support-control";

const SESSION: PaeSession = {
  symbol: "TEST", sessionDate: "2026-03-09",
  openTime: Date.parse("2026-03-09T13:30:00Z") / 1000,
  closeTime: Date.parse("2026-03-09T20:00:00Z") / 1000,
  openingPrice: 100,
};
function bar(index: number, overrides: Partial<PaeBar> = {}, session = SESSION): PaeBar {
  const endTime = session.openTime + index * 300;
  return { endTime, receivedTime: endTime, quality: "CONTINUOUS", open: 100,
    high: 100.5, low: 99.5, close: 100, volume: 1000, ...overrides };
}
function setup(baseEnd = 12, count = baseEnd + 1, session = SESSION): PaeBar[] {
  return Array.from({ length: count }, (_, i) => {
    const index = i + 1;
    if (index > baseEnd) return bar(index, { open: 99.7, high: 100, low: 99.5, close: 99.7, volume: 500 }, session);
    if (index > baseEnd - 6) return bar(index, { open: 99.8, high: 100, low: 99.5, close: 99.8, volume: 500 }, session);
    return bar(index, {}, session);
  });
}
function input(bars: readonly PaeBar[], overrides: Partial<PaeSignalInput> = {}): PaeSignalInput {
  return { session: SESSION, mode: "IMMEDIATE", bars, history: [],
    asOf: bars.length ? Math.max(...bars.map((b) => Math.max(b.endTime + 1, b.receivedTime))) : SESSION.openTime,
    ...overrides };
}
function select(bars: readonly PaeBar[], overrides: Partial<PaeSignalInput> = {}) {
  return selectPaeSupportControl(input(bars, overrides));
}

describe("selectPaeSupportControl", () => {
  it("selects support independently of pressure, mode and historical volume", () => {
    const bars = setup();
    expect(detectPaeBase(input(bars)).pressure).toBeNull();
    const result = select(bars);
    expect(result).toMatchObject({ version: PAE_CONTROL_VERSION, origin: "NO_PRESSURE_SUPPORT", session: SESSION,
      levels: { startTime: bars[6].endTime, endTime: bars[11].endTime, high: 100, low: 99.5, width: 0.5 },
      signal: { variant: "PAE-R", status: "SIGNAL_SELECTED", signal: { barEndTime: bars[12].endTime,
        decisionTime: bars[12].endTime + 1, entryCeiling: 99.8, volumeBaseline: null } } });
    expect(result).not.toHaveProperty("baseDetection");
    expect(select(bars, { mode: "DELAYED" })).toEqual(result);
  });

  it("does not exclude sessions that have pressure", () => {
    const bars = setup();
    bars[5] = { ...bars[5], low: 98.5, close: 98.8 };
    expect(detectPaeBase(input(bars)).pressure).not.toBeNull();
    expect(select(bars).signal.status).toBe("SIGNAL_SELECTED");
  });

  it("starts at 10:00 and requires six preceding same-session bars", () => {
    const result = select(setup(12, 12));
    expect(result.candidates[0]).toMatchObject({ endTime: SESSION.openTime + 30 * 60,
      precedingBarCount: 0, rejections: ["REFERENCE_INCOMPLETE"] });
    expect(result.candidates.slice(0, 6).map((c) => c.precedingBarCount)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(result.levels?.endTime).toBe(SESSION.openTime + 60 * 60);
  });

  it.each([47, 48])("includes bases ending before/at 13:30 (bar %i)", (end) => {
    const result = select(setup(end));
    expect(result.levels?.endTime).toBe(SESSION.openTime + end * 300);
    expect(result.signal.status).toBe("SIGNAL_SELECTED");
  });

  it("does not qualify bases after 13:30 or inspect later dirty data", () => {
    const bars = setup(49, 50);
    bars[49].quality = "HALTED";
    const result = select(bars);
    expect(result.levels).toBeNull();
    expect(result.candidates.at(-1)?.endTime).toBe(SESSION.openTime + 240 * 60);
    expect(result.signal.status).toBe("BASE_UNAVAILABLE");
    expect(result.signal.termination).toBeNull();
  });

  it.each([
    ["ZERO_WIDTH", { open: 100, high: 100, low: 100, close: 100 }],
    ["BASE_TOO_WIDE", { high: 100.3 }],
    ["VOLUME_NOT_CONTRACTED", { volume: 750.001 }],
    ["LOW_EXTENSION_EXCEEDED", { low: 99.3009 }],
  ] as const)("uses canonical base rejection %s", (reason, changes) => {
    const bars = setup(12, 12).map((b, i) => i >= 6 ? { ...b, ...changes } : b);
    expect(select(bars).candidates.at(-1)?.rejections).toContain(reason);
    expect(select(bars).levels).toBeNull();
  });

  it("accepts exact width, volume and low-extension base boundaries", () => {
    const widthBoundary = setup(12, 12).map((b, i) => i >= 6
      ? { ...b, low: 99.3, volume: 750 }
      : { ...b, low: 99.4 });
    expect(select(widthBoundary).levels?.width).toBe(0.7);
    const lowBoundary = setup(12, 12).map((b, i) => i < 6
      ? { ...b, open: 100, high: 101, low: 100, close: 100 }
      : { ...b, open: 100, high: 100.2, low: 99.8, close: 100 });
    expect(select(lowBoundary).levels?.low).toBe(99.8);
  });

  it("freezes the earliest base and never replaces it after a weak candle", () => {
    const bars = setup(12, 15);
    bars[12].low = 99.7;
    const result = select(bars);
    expect(result.levels?.endTime).toBe(bars[11].endTime);
    expect(result.candidates).toHaveLength(7);
    expect(result.signal.evaluations[0].rejections).toEqual(["SUPPORT_NOT_TESTED"]);
    expect(result.signal.signal?.barEndTime).toBe(bars[13].endTime);
  });

  it("invalidates a close below support before selecting and never rebases", () => {
    const bars = setup(12, 24);
    bars[12] = { ...bars[12], low: 99.4, close: 99.499999 };
    const result = select(bars);
    expect(result.levels?.endTime).toBe(bars[11].endTime);
    expect(result.signal).toMatchObject({ status: "INVALIDATED", signal: null, evaluations: [],
      termination: { reason: "CLOSE_BELOW_BASE", decisionTime: bars[12].endTime + 1 } });
  });

  it("allows close equal to support but rejects weak recovery", () => {
    const bars = setup();
    bars[12] = { ...bars[12], close: 99.5 };
    expect(select(bars).signal).toMatchObject({ status: "WAITING_FOR_SIGNAL", termination: null,
      evaluations: [{ rejections: ["RECOVERY_TOO_WEAK"] }] });
  });

  it("uses exact inclusive support and recovery thresholds", () => {
    const bars = setup();
    bars[12] = { ...bars[12], low: 99.625, close: 99.7 };
    expect(select(bars).signal.status).toBe("SIGNAL_SELECTED");
    bars[12].low = 99.625001;
    expect(select(bars).signal.evaluations[0].rejections).toEqual(["SUPPORT_NOT_TESTED"]);
    bars[12] = { ...bars[12], low: 99.625, close: 99.699999 };
    expect(select(bars).signal.evaluations[0].rejections).toEqual(["RECOVERY_TOO_WEAK"]);
  });

  it.each([1, 6])("allows signal at offset %i", (offset) => {
    const bars = setup(12, 12 + offset);
    for (let i = 12; i < bars.length - 1; i++) bars[i].low = 99.7;
    expect(select(bars).signal.signal?.barEndTime).toBe(bars.at(-1)?.endTime);
  });

  it("expires after six bars and ignores a seventh signal or later dirty data", () => {
    const bars = setup(12, 19);
    for (let i = 12; i < 18; i++) bars[i].low = 99.7;
    bars[18].quality = "HALTED";
    const result = select(bars);
    expect(result.signal.status).toBe("NO_SIGNAL");
    expect(result.signal.evaluations).toHaveLength(6);
    expect(result.signal.termination).toBeNull();
  });

  it("does not revise a selected signal after subsequent invalidation or corruption", () => {
    const bars = setup(12, 14);
    bars[13] = { ...bars[13], low: 1, close: 1, quality: "HALTED" };
    expect(select(bars)).toEqual(select(bars.slice(0, 13)));
  });

  it("waits for end+1 and receipt, preserving prefix decisions", () => {
    const bars = setup();
    expect(select(bars, { asOf: bars[11].endTime }).levels).toBeNull();
    const frozen = select(bars, { asOf: bars[11].endTime + 1 });
    expect(frozen.signal.status).toBe("WAITING_FOR_SIGNAL");
    expect(frozen).toEqual(select(bars.slice(0, 12)));
    bars[12].receivedTime += 30;
    expect(select(bars, { asOf: bars[12].receivedTime - 1 }).signal.signal).toBeNull();
    expect(select(bars).signal.signal?.decisionTime).toBe(bars[12].receivedTime);
  });

  it("propagates delayed base evidence into signal decisions", () => {
    const bars = setup();
    bars[11].receivedTime = bars[12].endTime + 20;
    bars[12].receivedTime = bars[11].receivedTime;
    const result = select(bars);
    expect(result.levels?.decisionTime).toBe(bars[11].receivedTime);
    expect(result.signal.signal?.decisionTime).toBe(bars[11].receivedTime);
  });

  it.each([false, true])("cancels gaps before/after a frozen base (after=%s)", (after) => {
    const bars = setup(12, 14);
    bars.splice(after ? 12 : 2, 1);
    const result = select(bars);
    expect(result.signal).toMatchObject({ status: "CANCELLED", termination: { reason: "MISSING_BAR" } });
    expect(result.levels !== null).toBe(after);
  });

  it("preserves the earliest cancellation when a missing base bar arrives later", () => {
    const bars = setup();
    bars[11].receivedTime = bars[12].endTime + 20;
    const early = select(bars, { asOf: bars[12].endTime + 1 });
    expect(early.levels).toBeNull();
    expect(early.signal.termination).toEqual({ reason: "MISSING_BAR",
      barEndTime: bars[12].endTime, decisionTime: bars[12].endTime + 1 });
    for (const asOf of [bars[11].receivedTime, SESSION.closeTime + 1]) {
      expect(select(bars, { asOf })).toEqual(early);
    }
    expect(select([...bars.slice(0, 11), bars[12], bars[11]])).toEqual(early);
  });

  it("does not revive a frozen base after a late missing signal bar", () => {
    const bars = setup(12, 14);
    bars[12].receivedTime = bars[13].endTime + 20;
    const early = select(bars, { asOf: bars[13].endTime + 1 });
    expect(early.levels?.endTime).toBe(bars[11].endTime);
    expect(early.signal.termination?.reason).toBe("MISSING_BAR");
    expect(select(bars)).toEqual(early);
  });

  it("replays genuinely earlier receipts first without mutating the supplied bars", () => {
    const bars = setup(12, 14);
    const canonical = select(bars);
    [bars[12], bars[13]] = [bars[13], bars[12]];
    const before = structuredClone(bars);
    expect(select(bars)).toEqual(canonical);
    expect(bars).toEqual(before);
  });

  it("retains equal-availability publication order and validates late older bars", () => {
    const bars = setup(12, 14);
    bars[12].receivedTime = bars[13].receivedTime = bars[13].endTime + 20;
    const selected = select(bars);
    expect(selected.signal.status).toBe("SIGNAL_SELECTED");
    [bars[12], bars[13]] = [bars[13], bars[12]];
    expect(select(bars).signal.termination).toMatchObject({ reason: "MISSING_BAR",
      barEndTime: bars[12].endTime, decisionTime: bars[12].receivedTime });
    const late = setup(12, 12);
    late.push({ ...late[10], receivedTime: late[11].endTime + 20 });
    expect(select(late).signal.termination).toEqual({ reason: "OUT_OF_ORDER_BAR",
      barEndTime: late[10].endTime, decisionTime: late.at(-1)!.receivedTime });
  });

  it.each([
    ["NON_CONTINUOUS_BAR", { quality: "SYNTHETIC" }],
    ["INVALID_OHLCV", { volume: 0 }],
    ["INVALID_TIMESTAMP", { receivedTime: NaN }],
    ["INVALID_TIMESTAMP", { receivedTime: SESSION.openTime }],
    ["MISALIGNED_BAR", { endTime: SESSION.openTime + 13 * 300 + 1, receivedTime: SESSION.openTime + 13 * 300 + 1 }],
  ] as const)("cancels dirty signals: %s", (reason, changes) => {
    const bars = setup();
    bars[12] = { ...bars[12], ...changes };
    expect(select(bars, { asOf: SESSION.closeTime + 1 }).signal.termination?.reason).toBe(reason);
  });

  it("ignores unavailable malformed future observations", () => {
    const bars = setup(12, 12);
    const future = bar(13, { receivedTime: NaN, quality: "HALTED" });
    expect(select([...bars, future], { asOf: bars[11].endTime + 1 })).toEqual(select(bars));
  });

  it("expires at an early close and permits a base completed at close", () => {
    const session = { ...SESSION, closeTime: SESSION.openTime + 14 * 300 };
    const bars = setup(12, 14, session);
    bars[12].low = bars[13].low = 99.7;
    expect(select(bars, { session }).signal.status).toBe("NO_SIGNAL");
    const atClose = { ...session, closeTime: SESSION.openTime + 12 * 300 };
    expect(select(bars.slice(0, 12), { session: atClose }).signal.status).toBe("NO_SIGNAL");
  });

  it("uses Toronto calendar validation in winter as well as summer", () => {
    const session = { ...SESSION, sessionDate: "2026-01-05",
      openTime: Date.parse("2026-01-05T14:30:00Z") / 1000,
      closeTime: Date.parse("2026-01-05T21:00:00Z") / 1000 };
    expect(select(setup(12, 13, session), { session }).signal.status).toBe("SIGNAL_SELECTED");
    expect(() => validatePaeInput(input([], { session: { ...SESSION, sessionDate: "2026-03-10" } }))).toThrow(/sessionDate/);
    expect(() => select([], { asOf: NaN })).toThrow(/asOf/);
    expect(() => select([], { session: { ...SESSION, openTime: SESSION.openTime + 300 } })).toThrow(/09:30/);
  });
});
