import { createHash } from "node:crypto";
import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it, vi } from "vitest";
import type { PaeBar, PaeSession } from "../pae-contracts";
import type { PaeSignalInput } from "../pae-signal-contracts";
import { detectPaeSignals } from "../pae-signals";
import { selectPaeRandomOffset } from "../pae-random-offset";

const session: PaeSession = {
  symbol: "TEST", sessionDate: "2026-03-09", openingPrice: 100,
  openTime: Date.parse("2026-03-09T13:30:00Z") / 1000,
  closeTime: Date.parse("2026-03-09T20:00:00Z") / 1000,
};
const baseEnd = session.openTime + 12 * 300;
function request(count = 18): PaeSignalInput {
  const bars = Array.from({ length: count }, (_, i): PaeBar => {
    const index = i + 1;
    const endTime = session.openTime + index * 300;
    const common = { endTime, receivedTime: endTime, quality: "CONTINUOUS" as const };
    if (index === 6) return { ...common, open: 99, high: 100, low: 98.5, close: 98.8, volume: 1000 };
    if (index > 6 && index <= 12) return { ...common, open: 98.8, high: 99, low: 98.6, close: 98.8, volume: 500 };
    if (index > 12) return { ...common, open: 98.9, high: 99, low: 98.8, close: 98.9, volume: 1 };
    return { ...common, open: 100, high: 100, low: 99, close: 100, volume: 1000 };
  });
  return { mode: "IMMEDIATE", session, bars, asOf: session.closeTime + 1, history: [] };
}
function replace(input: PaeSignalInput, index: number, patch: Partial<PaeBar>) {
  input.bars = input.bars.map((bar, i) => i === index - 1 ? { ...bar, ...patch } : bar);
}
// Seed search uses only preregisterable identity metadata, never selector outputs or candles.
function oracle(seed: string, symbol = session.symbol, sessionDate = session.sessionDate, endTime = baseEnd) {
  for (let block = 0; block < 16; block++) {
    const digest = createHash("sha256").update(JSON.stringify(["pae-random-offset.v1", seed, symbol, sessionDate, endTime, block])).digest();
    for (let byteIndex = 0; byteIndex < 32; byteIndex++) {
      if (digest[byteIndex] < 252) return { offset: digest[byteIndex] % 6 + 1, digestSha256: digest.toString("hex"), block, byteIndex };
    }
  }
  throw new Error("Oracle exhausted");
}
function seedFor(offset: number) {
  for (let i = 0; i < 10000; i++) {
    const seed = `registered-control-${i}`;
    if (oracle(seed).offset === offset) return seed;
  }
  throw new Error("Seed search exhausted");
}
const seeds = Array.from({ length: 6 }, (_, i) => seedFor(i + 1));

describe("selectPaeRandomOffset", () => {
  it.each([1, 2, 3, 4, 5, 6])("selects only preregistered offset %i and records the exact hash audit", (offset) => {
    const seed = seeds[offset - 1];
    const result = selectPaeRandomOffset(request(), "PAE-R", seed);
    expect(result.draw).toEqual({ algorithm: "SHA256_REJECTION_BYTES_V1", ...oracle(seed), decisionTime: baseEnd + 1, selectedBarEndTime: baseEnd + offset * 300 });
    expect(result.signal.status).toBe("SIGNAL_SELECTED");
    expect(result.signal.signal).toEqual({ barEndTime: baseEnd + offset * 300, decisionTime: baseEnd + offset * 300 + 1,
      close: 98.9, volume: 1, entryCeiling: 98.84, volumeBaseline: null });
    expect(result.signal.evaluations).toEqual([{ barEndTime: baseEnd + offset * 300, decisionTime: baseEnd + offset * 300 + 1, rejections: [], volumeBaseline: null }]);
    expect(result.limitation).toBeNull();
  });

  it("rejects biased bytes with a realistic explicit seed", () => {
    let seed = "";
    for (let i = 0; i < 10000; i++) {
      const candidate = `registered-rejection-${i}`;
      if (oracle(candidate).byteIndex > 0) { seed = candidate; break; }
    }
    expect(seed).not.toBe("");
    const expected = oracle(seed);
    expect(Buffer.from(expected.digestSha256, "hex")[0]).toBeGreaterThanOrEqual(252);
    expect(selectPaeRandomOffset(request(), "PAE-R", seed).draw).toMatchObject(expected);
  });

  it.each([undefined, null, 123, "", "x".repeat(201)])("rejects invalid explicit seed %s", (seed) => {
    expect(() => selectPaeRandomOffset(request(), "PAE-R", seed as string)).toThrow(/seed/i);
  });
  it.each(["PAE-X", undefined, null])("rejects invalid variant %s", (variant) => {
    expect(() => selectPaeRandomOffset(request(), variant as "PAE-R", "seed")).toThrow(/variant/i);
  });
  it.each(["x", " ", " x ", "x".repeat(200)])("accepts explicit seed boundaries", (seed) => {
    expect(selectPaeRandomOffset(request(), "PAE-R", seed).draw).toMatchObject(oracle(seed));
  });

  it.each([0, 5, 11])("returns BASE_UNAVAILABLE without a qualifying base (%i bars)", (count) => {
    const result = selectPaeRandomOffset(request(count), "PAE-R", seeds[0]);
    expect(result.signal).toEqual({ variant: "PAE-R", status: "BASE_UNAVAILABLE", signal: null, evaluations: [], termination: null });
    expect(result.draw).toBeNull();
    expect(result.limitation).toBeNull();
  });
  it("retains base rejection and cancellation rather than inventing a base", () => {
    const input = request();
    replace(input, 7, { quality: "HALTED" });
    const result = selectPaeRandomOffset(input, "PAE-B", seeds[0]);
    expect(result.baseDetection.status).toBe("CANCELLED");
    expect(result.signal.status).toBe("BASE_UNAVAILABLE");
    expect(result.draw).toBeNull();
  });

  it.each([12, 13, 17])("keeps incomplete prefixes pending (%i bars), never substitutes an offset", (count) => {
    const result = selectPaeRandomOffset(request(count), "PAE-R", seeds[5]);
    expect(result.signal.status).toBe("WAITING_FOR_SIGNAL");
    expect(result.draw?.offset).toBe(6);
    expect(result.signal.evaluations).toEqual([]);
  });
  it("waits for actual availability including the one-second decision delay", () => {
    const input = request();
    const chosen = baseEnd + 300;
    for (const asOf of [chosen, chosen + 1, chosen + 9, chosen + 10]) {
      replace(input, 13, { receivedTime: chosen + 10 });
      input.asOf = asOf;
      const result = selectPaeRandomOffset(input, "PAE-R", seeds[0]);
      expect(result.signal.status).toBe(asOf < chosen + 10 ? "WAITING_FOR_SIGNAL" : "SIGNAL_SELECTED");
      if (asOf === chosen + 10) expect(result.signal.signal?.decisionTime).toBe(chosen + 10);
    }
  });
  it("does not skip an unavailable prefix to choose a later available bar", () => {
    const input = request();
    replace(input, 13, { receivedTime: input.asOf + 100 });
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[1]);
    expect(result.signal.status).toBe("CANCELLED");
    expect(result.signal.termination?.reason).toBe("MISSING_BAR");
  });

  it.each([13, 15, 18])("invalidates a below-base close before selection at bar %i", (index) => {
    const input = request();
    replace(input, index, { low: 98.4, close: 98.59 });
    const result = selectPaeRandomOffset(input, "PAE-B", seeds[5]);
    expect(result.signal.status).toBe("INVALIDATED");
    expect(result.signal.termination).toEqual({ reason: "CLOSE_BELOW_BASE", barEndTime: session.openTime + index * 300, decisionTime: session.openTime + index * 300 + 1 });
    expect(result.signal.evaluations).toEqual([]);
    expect(result.draw?.offset).toBe(6);
  });
  it("allows low undercut and an exactly equal base close", () => {
    const input = request();
    replace(input, 13, { low: 90, close: 98.6 });
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("SIGNAL_SELECTED");
    replace(input, 13, { close: 98.59999999999998 });
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("INVALIDATED");
  });

  it.each([
    [{ quality: "HALTED" }, "NON_CONTINUOUS_BAR"],
    [{ quality: "SYNTHETIC" }, "NON_CONTINUOUS_BAR"],
    [{ quality: "AUCTION_CONTAMINATED" }, "NON_CONTINUOUS_BAR"],
    [{ high: 90 }, "INVALID_OHLCV"],
    [{ volume: 0 }, "INVALID_OHLCV"],
    [{ close: NaN }, "INVALID_OHLCV"],
    [{ endTime: NaN, receivedTime: NaN }, "INVALID_TIMESTAMP"],
    [{ receivedTime: baseEnd + 299 }, "INVALID_TIMESTAMP"],
    [{ endTime: baseEnd + 301, receivedTime: baseEnd + 301 }, "MISALIGNED_BAR"],
    [{ endTime: baseEnd, receivedTime: baseEnd }, "OUT_OF_ORDER_BAR"],
  ] as const)("fails closed on postbase corruption %j", (patch, reason) => {
    const input = request();
    replace(input, 13, patch);
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[5]);
    expect(result.signal.status).toBe("CANCELLED");
    expect(result.signal.termination?.reason).toBe(reason);
    expect(result.signal.signal).toBeNull();
  });
  it("cancels missing and reordered bars rather than choosing a replacement", () => {
    const missing = request();
    missing.bars = missing.bars.filter((_, i) => i !== 12);
    expect(selectPaeRandomOffset(missing, "PAE-R", seeds[5]).signal.termination?.reason).toBe("MISSING_BAR");
    const unordered = request();
    replace(unordered, 14, { receivedTime: baseEnd + 300 });
    expect(selectPaeRandomOffset(unordered, "PAE-R", seeds[5]).signal.status).toBe("CANCELLED");
  });
  it("does not inspect later candle outcomes when the selected bar is missing", () => {
    const input = request();
    input.bars = input.bars.filter((_, i) => i !== 12);
    replace(input, 13, { high: NaN, low: 1, close: 1, quality: "HALTED" });
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[0]);
    expect(result.signal.status).toBe("CANCELLED");
    expect(result.signal.termination?.reason).toBe("MISSING_BAR");
    expect(result.draw?.offset).toBe(1);
  });
  it("does not inspect out-of-session candles when the frozen base ends at close", () => {
    const input = request();
    input.session = { ...session, closeTime: baseEnd };
    replace(input, 13, { high: NaN, quality: "HALTED" });
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("NO_SIGNAL");
  });
  it("retains the first missing-bar cancellation despite a later valid predecessor receipt", () => {
    const input = request();
    replace(input, 13, { receivedTime: baseEnd + 610 });
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[5]);
    expect(result.signal.status).toBe("CANCELLED");
    expect(result.signal.termination).toEqual({ reason: "MISSING_BAR", barEndTime: baseEnd + 600, decisionTime: baseEnd + 601 });
    expect(selectPaeRandomOffset({ ...input, asOf: baseEnd + 601 }, "PAE-R", seeds[5])).toEqual(result);
  });
  it("ignores corruption and invalidation after the selected bar", () => {
    const input = request(13);
    const before = selectPaeRandomOffset(input, "PAE-R", seeds[0]);
    input.bars = [...input.bars, { ...request().bars[13], endTime: NaN, receivedTime: NaN, close: 1, quality: "HALTED" }];
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0])).toEqual(before);
  });
  it("ignores provably unavailable corruption", () => {
    const input = request(13);
    replace(input, 13, { receivedTime: NaN, quality: "HALTED" });
    input.asOf = baseEnd + 1;
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("WAITING_FOR_SIGNAL");
  });

  it("logs an infeasible offset only once the early close is observed", () => {
    const input = request(14);
    input.session = { ...session, closeTime: baseEnd + 600 };
    input.asOf = input.session.closeTime;
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[5]).signal.status).toBe("WAITING_FOR_SIGNAL");
    input.asOf++;
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[5]);
    expect(result.signal.status).toBe("NO_SIGNAL");
    expect(result.draw?.selectedBarEndTime).toBe(baseEnd + 1800);
    expect(result.signal.signal).toBeNull();
  });
  it("can select at the early close and cannot select after a base at close", () => {
    const input = request(13);
    input.session = { ...session, closeTime: baseEnd + 300 };
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("SIGNAL_SELECTED");
    input.session = { ...session, closeTime: baseEnd };
    input.bars = input.bars.slice(0, 12);
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("NO_SIGNAL");
  });
  it("retains invalidation before an infeasible offset", () => {
    const input = request(13);
    input.session = { ...session, closeTime: baseEnd + 300 };
    replace(input, 13, { low: 90, close: 90 });
    expect(selectPaeRandomOffset(input, "PAE-R", seeds[5]).signal.status).toBe("INVALIDATED");
  });
  it("fails closed when the chosen bar was already observable at draw time", () => {
    const input = request(13);
    input.bars = input.bars.map((bar) => ({ ...bar, receivedTime: baseEnd + 301 }));
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[0]);
    expect(result.draw?.decisionTime).toBe(baseEnd + 301);
    expect(result.signal.status).toBe("CANCELLED");
    expect(result.limitation).toBe("OFFSET_ALREADY_OBSERVABLE_AT_DRAW");
    expect(result.signal.termination).toBeNull();
  });

  it("bypasses B candle, close-location and normalized-volume requirements with a null baseline", () => {
    const input = request(13);
    replace(input, 13, { open: 98.8, high: 98.8, low: 98.8, close: 98.8, volume: 0.01 });
    expect(detectPaeSignals(input).breakout.status).toBe("WAITING_FOR_SIGNAL");
    const result = selectPaeRandomOffset(input, "PAE-B", seeds[0]);
    expect(result.signal.status).toBe("SIGNAL_SELECTED");
    expect(result.signal.signal).toMatchObject({ entryCeiling: 98.9976, volumeBaseline: null });
    expect(result.signal.evaluations[0].rejections).toEqual([]);
  });
  it("keeps exact ceiling arithmetic independent of global Decimal precision", () => {
    const original = Decimal.precision;
    try {
      Decimal.set({ precision: 2 });
      expect(selectPaeRandomOffset(request(), "PAE-R", seeds[0]).signal.signal?.entryCeiling).toBe(98.84);
      expect(selectPaeRandomOffset(request(), "PAE-B", seeds[0]).signal.signal?.entryCeiling).toBe(99.0978);
    } finally { Decimal.set({ precision: original }); }
  });
  it("does not round the frozen width before constructing the R ceiling", () => {
    const input = request();
    input.bars = input.bars.map((bar, i) => i >= 6 && i < 12 ? { ...bar, high: 99.00000000000003, low: 98.60000000000002 } : bar);
    const result = selectPaeRandomOffset(input, "PAE-R", seeds[0]);
    // Exact ceiling is 98.840000000000026; convert only the final display value.
        expect(result.signal.signal?.entryCeiling).toBe(98.84000000000003);
  });

  it("preserves mode/variant draw parity, future perturbations and session iteration independence", () => {
    const input = request();
    const baseline = selectPaeRandomOffset(input, "PAE-R", seeds[5]);
    expect(selectPaeRandomOffset({ ...input, mode: "DELAYED" }, "PAE-B", seeds[5]).draw).toEqual(baseline.draw);
    replace(input, 18, { open: 101, high: 102, low: 100, close: 101, volume: 999999 });
    input.history = [{ session, bars: [] }];
    expect(selectPaeRandomOffset(input, "PAE-B", seeds[5]).draw).toEqual(baseline.draw);
    const other = { ...request(), session: { ...session, symbol: "OTHER" } };
    const forward = [input, other].map((item) => selectPaeRandomOffset(item, "PAE-R", seeds[5]));
    const backward = [other, input].map((item) => selectPaeRandomOffset(item, "PAE-R", seeds[5])).reverse();
    expect(forward).toEqual(backward);
    expect(forward[1].draw).toMatchObject(oracle(seeds[5], "OTHER"));
  });
  it("does not consult random or global time and does not mutate input", () => {
    const input = request();
    const before = structuredClone(input);
    const random = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("random forbidden"); });
    const now = vi.spyOn(Date, "now").mockImplementation(() => { throw new Error("time forbidden"); });
    try { expect(selectPaeRandomOffset(input, "PAE-R", seeds[0]).signal.status).toBe("SIGNAL_SELECTED"); }
    finally { random.mockRestore(); now.mockRestore(); }
    expect(input).toEqual(before);
  });
});
