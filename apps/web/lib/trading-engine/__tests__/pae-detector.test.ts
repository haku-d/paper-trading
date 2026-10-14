import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it } from "vitest";
import type {
  PaeBar,
  PaeDataRejection,
  PaeDetectorInput,
  PaeSession,
} from "../pae-contracts";
import { detectPaeBase } from "../pae-detector";

const seconds = (iso: string) => Date.parse(iso) / 1000;
const SESSION: PaeSession = {
  symbol: "TEST",
  sessionDate: "2026-03-09",
  openTime: seconds("2026-03-09T13:30:00Z"),
  closeTime: seconds("2026-03-09T20:00:00Z"),
  openingPrice: 100,
};

function bar(index: number, overrides: Partial<PaeBar> = {}, session = SESSION): PaeBar {
  const endTime = session.openTime + index * 300;
  return {
    endTime,
    receivedTime: endTime,
    quality: "CONTINUOUS",
    open: 100,
    high: 100,
    low: 99,
    close: 100,
    volume: 1000,
    ...overrides,
  };
}

function history(count: number, session = SESSION): PaeBar[] {
  return Array.from({ length: count }, (_, i) => bar(i + 1, {}, session));
}

// Pressure at t=6 has six same-session reference bars. Default base width
// is 0.4/99, volume ratio is 0.5, and low 98.6 exceeds 0.998*98.5.
function setup(pressureIndex = 6, count = pressureIndex + 6, session = SESSION): PaeBar[] {
  return history(count, session).map((item, i) => {
    const index = i + 1;
    if (index === pressureIndex) {
      return { ...item, open: 99, low: 98.5, close: 98.8 };
    }
    if (index > pressureIndex) {
      return { ...item, open: 98.8, high: 99, low: 98.6, close: 98.8, volume: 500 };
    }
    return item;
  });
}

function input(bars: readonly PaeBar[], overrides: Partial<PaeDetectorInput> = {}): PaeDetectorInput {
  return {
    session: SESSION,
    mode: "IMMEDIATE",
    bars,
    asOf: bars.length ? Math.max(...bars.map((b) => Math.max(b.endTime + 1, b.receivedTime))) : SESSION.openTime,
    ...overrides,
  };
}

function cancel(bars: PaeBar[], reason: PaeDataRejection, overrides: Partial<PaeDetectorInput> = {}) {
  const result = detectPaeBase(input(bars, overrides));
  expect(result.status).toBe("CANCELLED");
  expect(result.base).toBeNull();
  expect(result.cancellation).toEqual(expect.objectContaining({ reason }));
  return result;
}

function replaceBase(bars: PaeBar[], overrides: Partial<PaeBar>): PaeBar[] {
  return bars.map((b, i) => i >= 6 ? { ...b, ...overrides } : b);
}

function finalWindow(): PaeBar[] {
  return setup(6, 30).map((b, i) => i >= 6 && i < 24
    ? { ...b, high: 101, volume: 1000 }
    : b);
}

describe("detectPaeBase", () => {
  it("uses the running session high, not only the pressure bar high", () => {
    const bars = history(6);
    bars[4] = { ...bars[4], high: 102, close: 102 };
    bars[5] = { ...bars[5], low: 99.8, close: 99.9 };
    const result = detectPaeBase(input(bars));
    expect(result.status).toBe("SEARCHING_BASE");
    expect(result.pressure).toEqual({
      barEndTime: bars[5].endTime,
      decisionTime: bars[5].endTime + 1,
      runningHigh: 102,
      close: 99.9,
      drawdown: new Decimal("102").minus("99.9").div("102").toNumber(),
    });
  });

  it("accepts exact 1.2% drawdown but requires close strictly below opening price", () => {
    const bars = setup().slice(0, 6);
    expect(detectPaeBase(input(bars)).pressure?.close).toBe(98.8);
    bars[5] = { ...bars[5], close: 98.800001 };
    expect(detectPaeBase(input(bars)).pressure).toBeNull();
    bars[5] = { ...bars[5], high: 102, close: 100 };
    expect(detectPaeBase(input(bars)).pressure).toBeNull();
  });

  it("never restarts from a second pressure event after the first candidate fails", () => {
    const bars = setup(6, 20);
    bars[6] = { ...bars[6], high: 101 };
    const result = detectPaeBase(input(bars));
    expect(result.status).toBe("NO_BASE");
    expect(result.pressure?.barEndTime).toBe(bars[5].endTime);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].rejections).toContain("BASE_TOO_WIDE");
  });

  it("includes both 09:45 and 11:30 pressure endpoints", () => {
    for (const index of [3, 24]) {
      const bars = setup(index).slice(0, index);
      const result = detectPaeBase(input(bars));
      expect(result.status).toBe("SEARCHING_BASE");
      expect(result.pressure?.barEndTime).toBe(SESSION.openTime + index * 300);
    }
  });

  it("ignores pressure before 09:45 without losing its high from session history", () => {
    const bars = history(3);
    bars[0] = { ...bars[0], high: 102, low: 98, close: 98 };
    bars[1] = { ...bars[1], high: 102, close: 102 };
    bars[2] = { ...bars[2], low: 99.8, close: 99.9 };
    expect(detectPaeBase(input(bars)).pressure?.barEndTime).toBe(bars[2].endTime);
  });

  it("returns NO_PRESSURE at the observed cutoff and ignores pressure or corrupt data afterward", () => {
    const bars = history(24);
    const terminal = detectPaeBase(input(bars));
    expect(terminal.status).toBe("NO_PRESSURE");
    expect(terminal.pressure).toBeNull();
    expect(terminal.candidates).toEqual([]);
    const future = bar(25, { low: 90, close: 90, quality: "HALTED" });
    expect(detectPaeBase(input([...bars, future]))).toEqual(terminal);
  });

  it("rejects an early immediate candidate with only three preceding same-session bars", () => {
    const bars = setup(3);
    const result = detectPaeBase(input(bars));
    expect(result.status).toBe("NO_BASE");
    expect(result.candidates).toEqual([{
      startTime: bars[3].endTime,
      endTime: bars[8].endTime,
      decisionTime: bars[8].endTime + 1,
      precedingBarCount: 3,
      rejections: ["REFERENCE_INCOMPLETE"],
    }]);
  });

  it("allows delayed search to acquire six reference bars without borrowing yesterday", () => {
    const bars = setup(3, 12);
    const result = detectPaeBase(input(bars, { mode: "DELAYED" }));
    expect(result.status).toBe("BASE_FROZEN");
    expect(result.candidates.map((c) => c.precedingBarCount)).toEqual([3, 4, 5, 6]);
    expect(result.candidates.slice(0, 3).map((c) => c.rejections)).toEqual([
      ["REFERENCE_INCOMPLETE"], ["REFERENCE_INCOMPLETE"], ["REFERENCE_INCOMPLETE"],
    ]);
    expect(result.base?.startTime).toBe(bars[6].endTime);
  });

  it("fails immediate but freezes the earliest passing delayed window", () => {
    const bars = setup(6, 14);
    bars[6] = { ...bars[6], high: 100 };
    expect(detectPaeBase(input(bars)).status).toBe("NO_BASE");
    const result = detectPaeBase(input(bars, { mode: "DELAYED" }));
    expect(result.status).toBe("BASE_FROZEN");
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0].rejections).toEqual(["BASE_TOO_WIDE"]);
    expect(result.candidates[1].rejections).toEqual([]);
    expect(result.base?.startTime).toBe(bars[7].endTime);
    expect(result.base?.endTime).toBe(bars[12].endTime);
  });

  it("evaluates all 19 delayed windows and can qualify only at t+24", () => {
    const bars = finalWindow();
    const result = detectPaeBase(input(bars, { mode: "DELAYED" }));
    expect(result.status).toBe("BASE_FROZEN");
    expect(result.candidates).toHaveLength(19);
    for (let i = 0; i < 19; i++) {
      expect(result.candidates[i]).toEqual(expect.objectContaining({
        startTime: bars[6 + i].endTime,
        endTime: bars[11 + i].endTime,
        decisionTime: bars[11 + i].endTime + 1,
        precedingBarCount: 6,
      }));
      const expected = i === 18 ? [] : i < 15
              ? ["BASE_TOO_WIDE", "VOLUME_NOT_CONTRACTED"]
              : ["BASE_TOO_WIDE"];
            expect(result.candidates[i].rejections).toEqual(expected);
    }
    expect(result.base?.endTime).toBe(bars[29].endTime);
  });

  it("declares delayed NO_BASE only after the final permitted window completes", () => {
    const bars = finalWindow().map((b, i) => i === 29 ? { ...b, high: 101 } : b);
    const before = detectPaeBase(input(bars, { mode: "DELAYED", asOf: bars[29].endTime }));
    expect(before.status).toBe("SEARCHING_BASE");
    expect(before.candidates).toHaveLength(18);
    const after = detectPaeBase(input(bars, { mode: "DELAYED" }));
    expect(after.status).toBe("NO_BASE");
    expect(after.candidates).toHaveLength(19);
    expect(after.base).toBeNull();
    expect(detectPaeBase(input([...bars, bar(31, { volume: NaN })], { mode: "DELAYED" }))).toEqual(after);
  });

  it("freezes an audited base and never rebases or validates later corrupt bars", () => {
    const bars = setup();
    const result = detectPaeBase(input(bars, { mode: "DELAYED" }));
    expect(result).toEqual({
      specVersion: "pae-v1.2", mode: "DELAYED", symbol: "TEST", sessionDate: SESSION.sessionDate,
      status: "BASE_FROZEN",
      pressure: { barEndTime: bars[5].endTime, decisionTime: bars[5].endTime + 1, runningHigh: 100, close: 98.8, drawdown: 0.012 },
      base: { startTime: bars[6].endTime, endTime: bars[11].endTime, decisionTime: bars[11].endTime + 1, high: 99, low: 98.6, width: 0.4 },
      candidates: [{ startTime: bars[6].endTime, endTime: bars[11].endTime, decisionTime: bars[11].endTime + 1, precedingBarCount: 6, rejections: [] }],
      cancellation: null,
    });
    const later = [...setup(6, 20), bar(21, { high: NaN, receivedTime: NaN })];
    expect(detectPaeBase(input(later, { mode: "DELAYED", asOf: SESSION.closeTime }))).toEqual(result);
  });

  it("rejects a zero-width base", () => {
    const bars = replaceBase(setup(), { open: 98.8, high: 98.8, low: 98.8, close: 98.8 });
    const result = detectPaeBase(input(bars));
    expect(result.status).toBe("NO_BASE");
    expect(result.candidates[0].rejections).toEqual(["ZERO_WIDTH"]);
  });

  it("accepts exact Decimal width 0.007 and rejects a minimally wider base", () => {
    const bars = replaceBase(setup(), { open: 99.5, high: 100, low: 99.3, close: 99.5 });
    expect(new Decimal("100").minus("99.3").div("100").equals("0.007")).toBe(true);
    const exact = detectPaeBase(input(bars));
    expect(exact.status).toBe("BASE_FROZEN");
    expect(exact.base?.width).toBe(0.7);
    const wider = detectPaeBase(input(replaceBase(bars, { low: 99.299999 })));
    expect(wider.status).toBe("NO_BASE");
    expect(wider.candidates[0].rejections).toEqual(["BASE_TOO_WIDE"]);
  });

  it("compares mean volumes, accepting equality at 0.75 and rejecting just above", () => {
    const bars = replaceBase(setup(), { volume: 750 });
    bars[6].volume = 500;
    bars[7].volume = 1000;
    expect(detectPaeBase(input(bars)).status).toBe("BASE_FROZEN");
    bars[11].volume = 750.000006;
    const result = detectPaeBase(input(bars));
    expect(result.status).toBe("NO_BASE");
    expect(result.candidates[0].rejections).toEqual(["VOLUME_NOT_CONTRACTED"]);
  });

  it("accepts low equal to 0.998 times prior low and rejects just below", () => {
    expect(new Decimal("98.5").mul("0.998").equals("98.303")).toBe(true);
    const bars = replaceBase(setup(), { open: 98.6, high: 98.8, low: 98.303, close: 98.6 });
    expect(detectPaeBase(input(bars)).status).toBe("BASE_FROZEN");
    const result = detectPaeBase(input(replaceBase(bars, { low: 98.302999 })));
    expect(result.status).toBe("NO_BASE");
    expect(result.candidates[0].rejections).toEqual(["LOW_EXTENSION_EXCEEDED"]);
  });

  it("leaves empty and valid no-pressure prefixes pending even at a later asOf", () => {
    for (const bars of [[], history(23)]) {
      const result = detectPaeBase(input(bars, { asOf: SESSION.closeTime }));
      expect(result.status).toBe("WAITING_FOR_PRESSURE");
      expect(result.pressure).toBeNull();
      expect(result.base).toBeNull();
      expect(result.candidates).toEqual([]);
      expect(result.cancellation).toBeNull();
    }
  });

  it("keeps pressure-only and incomplete base prefixes searching without failed candidates", () => {
    for (const count of [6, 7, 11]) {
      const result = detectPaeBase(input(setup().slice(0, count), { asOf: SESSION.closeTime }));
      expect(result.status).toBe("SEARCHING_BASE");
      expect(result.candidates).toEqual([]);
      expect(result.base).toBeNull();
    }
  });

  it("excludes uncompleted future bars and is invariant to future OHLCV/quality perturbations", () => {
    const bars = setup();
    const asOf = bars[9].endTime + 1;
    const prefix = detectPaeBase(input(bars.slice(0, 10), { asOf }));
    const changed = bars.map((b, i) => i >= 10 ? { ...b, high: NaN, volume: 0, quality: "HALTED" as const } : b);
    expect(detectPaeBase(input(bars, { asOf }))).toEqual(prefix);
    expect(detectPaeBase(input(changed, { asOf }))).toEqual(prefix);
  });

  it("excludes ended but unpublished bars, including invalid OHLCV", () => {
    const bars = setup();
    bars[11] = { ...bars[11], receivedTime: bars[11].endTime + 60, high: NaN };
    const asOf = bars[11].endTime + 59;
    expect(detectPaeBase(input(bars, { asOf }))).toEqual(detectPaeBase(input(bars.slice(0, 11), { asOf })));
    cancel(bars, "INVALID_OHLCV");
  });

  it("publishes pressure only at max(end+1, receipt)", () => {
    for (const delay of [0, 30]) {
      const bars = setup().slice(0, 6);
      bars[5].receivedTime += delay;
      const available = Math.max(bars[5].endTime + 1, bars[5].receivedTime);
      expect(detectPaeBase(input(bars, { asOf: available - 1 })).status).toBe("WAITING_FOR_PRESSURE");
      const result = detectPaeBase(input(bars, { asOf: available }));
      expect(result.status).toBe("SEARCHING_BASE");
      expect(result.pressure?.decisionTime).toBe(available);
    }
  });

  it("publishes a candidate and frozen base only at max(end+1, receipt)", () => {
    for (const delay of [0, 30]) {
      const bars = setup();
      bars[11].receivedTime += delay;
      const available = Math.max(bars[11].endTime + 1, bars[11].receivedTime);
      const before = detectPaeBase(input(bars, { asOf: available - 1 }));
      expect(before.status).toBe("SEARCHING_BASE");
      expect(before.candidates).toEqual([]);
      const result = detectPaeBase(input(bars, { asOf: available }));
      expect(result.status).toBe("BASE_FROZEN");
      expect(result.base?.decisionTime).toBe(available);
      expect(result.candidates[0].decisionTime).toBe(available);
    }
  });

  it("cancels nonfinite, nonpositive, inconsistent OHLC and nonpositive volume data", () => {
    const invalid: Partial<PaeBar>[] = [
      { open: NaN }, { high: Infinity }, { low: 0 }, { close: -1 },
      { high: 99.9 }, { low: 100.1 }, { open: 101 }, { close: 101 },
      { volume: NaN }, { volume: -1 }, { volume: 0 },
    ];
    for (const patch of invalid) {
      const bars = setup();
      bars[0] = { ...bars[0], ...patch };
      const result = cancel(bars, "INVALID_OHLCV");
      expect(result.cancellation).toEqual({ reason: "INVALID_OHLCV", barEndTime: bars[0].endTime, decisionTime: bars[0].endTime + 1 });
    }
  });

  it("cancels auction-contaminated, synthetic and halted observable bars", () => {
    for (const quality of ["AUCTION_CONTAMINATED", "SYNTHETIC", "HALTED"] as const) {
      const bars = setup();
      bars[7] = { ...bars[7], quality };
      cancel(bars, "NON_CONTINUOUS_BAR");
    }
  });

  it("requires an opening bar and cancels interior gaps rather than compressing history", () => {
    const bars = setup();
    cancel(bars.slice(1), "MISSING_BAR");
    cancel(bars.filter((_, i) => i !== 3), "MISSING_BAR");
  });

  it("cancels duplicate and out-of-order observable bars rather than sorting", () => {
    const bars = setup();
    cancel([bars[0], bars[0], ...bars.slice(1)], "OUT_OF_ORDER_BAR");
    cancel([bars[0], bars[1], bars[0], ...bars.slice(2)], "OUT_OF_ORDER_BAR");
  });

  it("allows equal batched receipts but cancels when bar 2 becomes available before bar 1", () => {
    const bars = setup();
    const receipt = bars[11].endTime + 10;
    const batch = bars.map((b) => ({ ...b, receivedTime: receipt }));
    const result = detectPaeBase(input(batch));
    expect(result.status).toBe("BASE_FROZEN");
    expect(result.pressure?.decisionTime).toBe(receipt);
    expect(result.base?.decisionTime).toBe(receipt);
    batch[1].receivedTime = receipt - 1;
    const cancelled = cancel(batch, "MISSING_BAR");
    expect(cancelled.cancellation).toEqual({ reason: "MISSING_BAR", barEndTime: batch[1].endTime, decisionTime: receipt - 1 });
  });

  it("cancels a receipt preceding its bar end once observable", () => {
    const bars = history(1);
    bars[0].receivedTime = bars[0].endTime - 1;
    cancel(bars, "INVALID_TIMESTAMP");
  });

  it("cancels invalid observable timestamps and conservatively rejects unknown receipt availability", () => {
    for (const patch of [{ endTime: NaN }, { receivedTime: NaN }, { endTime: Infinity }, { receivedTime: Infinity }]) {
      const bars = history(1);
      bars[0] = { ...bars[0], ...patch };
      cancel(bars, "INVALID_TIMESTAMP", { asOf: SESSION.closeTime });
    }
    cancel([bar(1, { endTime: NaN, receivedTime: NaN })], "INVALID_TIMESTAMP", { asOf: SESSION.openTime });
  });

  it("excludes future bars when either valid timestamp establishes that they are unavailable", () => {
    const bars = history(1);
    const asOf = bars[0].endTime + 1;
    const prefix = detectPaeBase(input(bars, { asOf }));
    for (const future of [
      bar(2, { receivedTime: NaN }),
      bar(2, { endTime: NaN }),
      bar(2, { high: NaN, receivedTime: NaN }),
    ]) {
      expect(detectPaeBase(input([...bars, future], { asOf }))).toEqual(prefix);
    }
  });

  it("retains missing-bar evidence when the opening bar receipt arrives later", () => {
    const bars = history(2);
    bars[0].receivedTime = bars[1].endTime + 10;
    const result = cancel(bars, "MISSING_BAR");
    expect(result.cancellation?.decisionTime).toBe(bars[1].endTime + 1);
    const earlier = detectPaeBase(input(bars, { asOf: bars[1].endTime + 1 }));
    expect(earlier.cancellation?.reason).toBe("MISSING_BAR");
    expect(result).toEqual(earlier);
  });

  it("cancels misaligned and outside-session observable bars", () => {
    cancel([bar(1, { endTime: SESSION.openTime + 301, receivedTime: SESSION.openTime + 301 })], "MISALIGNED_BAR");
    cancel([bar(0)], "BAR_OUTSIDE_SESSION");
    cancel([bar(79)], "BAR_OUTSIDE_SESSION");
  });

  it("uses explicit openTime on both sides of DST rather than a fixed UTC hour", () => {
    for (const session of [
      { ...SESSION, sessionDate: "2026-03-06", openTime: seconds("2026-03-06T14:30:00Z"), closeTime: seconds("2026-03-06T21:00:00Z") },
      SESSION,
    ]) {
      const bars = setup(3, 3, session);
      const result = detectPaeBase(input(bars, { session }));
      expect(result.pressure?.barEndTime).toBe(session.openTime + 15 * 60);
      expect(result.sessionDate).toBe(session.sessionDate);
    }
  });

  it("honors an authoritative early close, including the last continuous bar end", () => {
    const session = { ...SESSION, sessionDate: "2026-11-27", openTime: seconds("2026-11-27T14:30:00Z"), closeTime: seconds("2026-11-27T18:00:00Z") };
    // Pressure at 11:30, then final delayed candidate at 13:30 is unavailable;
    // the valid 13:00 close bar leaves the search pending, not a fabricated failure.
    const bars = setup(24, 42, session).map((b, i) => i >= 24 ? { ...b, high: 101 } : b);
    const result = detectPaeBase(input(bars, { session, mode: "DELAYED" }));
    expect(result.status).toBe("SEARCHING_BASE");
    expect(result.candidates).toHaveLength(13);
    expect(result.cancellation).toBeNull();
    cancel([...bars, bar(43, {}, session)], "BAR_OUTSIDE_SESSION", { session, mode: "DELAYED" });
  });

  it("throws descriptive errors for malformed session, asOf and mode instead of data cancellation", () => {
    const valid = input([]);
    const cases: [PaeDetectorInput, RegExp][] = [
      [{ ...valid, session: { ...SESSION, symbol: "" } }, /symbol/i],
      [{ ...valid, session: { ...SESSION, sessionDate: "not-a-date" } }, /sessionDate|session date/i],
      [{ ...valid, session: { ...SESSION, openTime: NaN } }, /openTime|open time/i],
      [{ ...valid, session: { ...SESSION, openTime: SESSION.openTime + 1 } }, /openTime|open time/i],
      [{ ...valid, session: { ...SESSION, closeTime: SESSION.closeTime + 1 } }, /closeTime|close time/i],
      [{ ...valid, session: { ...SESSION, closeTime: SESSION.closeTime + 86400 } }, /sessionDate|session date/i],
      [{ ...valid, session: { ...SESSION, closeTime: SESSION.openTime } }, /closeTime|close time|session.*bound/i],
      [{ ...valid, session: { ...SESSION, closeTime: NaN } }, /closeTime|close time/i],
      [{ ...valid, session: { ...SESSION, openingPrice: 0 } }, /openingPrice|opening price/i],
      [{ ...valid, session: { ...SESSION, openingPrice: NaN } }, /openingPrice|opening price/i],
      [{ ...valid, asOf: NaN }, /asOf|as.of/i],
      [{ ...valid, asOf: Infinity }, /asOf|as.of/i],
      [{ ...valid, mode: "OTHER" as PaeDetectorInput["mode"] }, /mode/i],
    ];
    for (const [malformed, message] of cases) {
      expect(() => detectPaeBase(malformed)).toThrow(message);
    }
  });

  it("does not mutate input bars or session, including rejection paths", () => {
    const bars = setup();
    const snapshot = structuredClone(bars);
    const frozenBars = Object.freeze(bars.map((b) => Object.freeze(b)));
    const session = Object.freeze({ ...SESSION });
    const request = Object.freeze(input(frozenBars, { session }));
    expect(detectPaeBase(request).status).toBe("BASE_FROZEN");
    expect(frozenBars).toEqual(snapshot);
    expect(session).toEqual(SESSION);
    const invalid = Object.freeze([Object.freeze(bar(1, { volume: 0 }))]);
    expect(detectPaeBase(input(invalid)).status).toBe("CANCELLED");
    expect(invalid[0].volume).toBe(0);
  });
});
