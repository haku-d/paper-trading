import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it } from "vitest";
import type { PaeBar, PaeSession } from "../pae-contracts";
import type { PaeVolumeBaselineInput, PaeVolumeUnavailableReason } from "../pae-signal-contracts";
import { getPaeVolumeBaseline, meetsPaeVolumeThreshold } from "../pae-volume-baseline";

const seconds = (iso: string) => Date.parse(iso) / 1000;
// Calendar declarations deliberately omit weekends and the February holiday.
const DATES = [
  "2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12",
  "2026-02-13", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
  "2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27",
  "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06",
];

function session(date: string): PaeSession {
  const offset = date >= "2026-03-09" ? "-04:00" : "-05:00";
  return {
    symbol: "TEST", sessionDate: date, openingPrice: 100,
    openTime: seconds(`${date}T09:30:00${offset}`),
    closeTime: seconds(`${date}T16:00:00${offset}`),
  };
}

function bar(s: PaeSession, overrides: Partial<PaeBar> = {}): PaeBar {
  const endTime = s.openTime + 1800;
  return {
    endTime, receivedTime: endTime, quality: "CONTINUOUS",
    open: 100, high: 101, low: 99, close: 100, volume: 100,
    ...overrides,
  };
}

function input(): PaeVolumeBaselineInput {
  const current = session("2026-03-09");
  const currentBar = bar(current);
  return {
    session: current, bar: currentBar, decisionTime: currentBar.endTime + 1,
    priorSessionDates: [...DATES],
    history: DATES.map((date, index) => {
      const prior = session(date);
      return { session: prior, bars: [bar(prior, { volume: index + 1 })] };
    }),
  };
}

function unavailable(i: PaeVolumeBaselineInput, reason: PaeVolumeUnavailableReason, count = 0) {
  expect(getPaeVolumeBaseline(i)).toEqual({
    status: "UNAVAILABLE", reason, meanVolume: null, meanVolumeExact: null,
    sampleCount: count, sessionDates: DATES.slice(0, count),
  });
}

function replaceBar(i: PaeVolumeBaselineInput, index: number, overrides: Partial<PaeBar>) {
  i.history = i.history.map((record, n) => n === index
    ? { ...record, bars: [{ ...record.bars[0], ...overrides }] } : record);
}

describe("getPaeVolumeBaseline", () => {
  it("requires all 20 declared nonconsecutive calendar dates and reports their exact mean", () => {
    expect(getPaeVolumeBaseline(input())).toEqual({
      status: "AVAILABLE", reason: null, sampleCount: 20,
      sessionDates: DATES, meanVolume: 10.5, meanVolumeExact: "10.5",
    });
  });

  it("uses Decimal accumulation rather than binary floating-point summation", () => {
    const i = input();
    i.history = i.history.map((r) => ({ ...r, bars: [{ ...r.bars[0], volume: 0.1 }] }));
    const baseline = getPaeVolumeBaseline(i);
    expect(baseline.meanVolume).toBe(0.1);
    expect(baseline.meanVolumeExact).toBe("0.1");
  });

  it("does not round a just-above-0.1 mean down when checking the 1.5 threshold", () => {
    const i = input();
    i.history = i.history.map((r, n) => ({
      ...r, bars: [{ ...r.bars[0], volume: n === 19 ? 0.1000000000000001 : 0.1 }],
    }));
    const baseline = getPaeVolumeBaseline(i);
    expect(baseline).toEqual({
      status: "AVAILABLE", reason: null, sampleCount: 20, sessionDates: DATES,
      meanVolume: 0.1, meanVolumeExact: "0.100000000000000005",
    });
    // Exact threshold is 0.1500000000000000075, above the supplied 0.15.
    expect(meetsPaeVolumeThreshold(0.15, baseline)).toBe(false);
    expect(meetsPaeVolumeThreshold(0.15000000000000002, baseline)).toBe(true);
  });

  it("retains the smallest subnormal contribution beside nineteen 1e308 volumes", () => {
    const i = input();
    i.history = i.history.map((r, n) => ({
      ...r, bars: [{ ...r.bars[0], volume: n === 19 ? 5e-324 : 1e308 }],
    }));
    const baseline = getPaeVolumeBaseline(i);
    expect(baseline).toEqual({
      status: "AVAILABLE", reason: null, sampleCount: 20, sessionDates: DATES,
      meanVolume: 9.5e307, meanVolumeExact: `9.5${"0".repeat(630)}25e+307`,
    });
    expect(baseline.meanVolumeExact).not.toBe("9.5e+307");
    expect(meetsPaeVolumeThreshold(1.425e308, baseline)).toBe(false);
    expect(meetsPaeVolumeThreshold(1.4250000000000002e308, baseline)).toBe(true);
  });

  it("includes exact equality at 1.5 times an ordinary mean of 100", () => {
    const i = input();
    i.history = i.history.map((r) => ({ ...r, bars: [{ ...r.bars[0], volume: 100 }] }));
    const baseline = getPaeVolumeBaseline(i);
    expect(baseline.meanVolumeExact).toBe("100");
    expect(meetsPaeVolumeThreshold(149.99999999999997, baseline)).toBe(false);
    expect(meetsPaeVolumeThreshold(150, baseline)).toBe(true);
    expect(meetsPaeVolumeThreshold(150.00000000000003, baseline)).toBe(true);
  });

  it("uses only the exact mean without mutating a baseline or global Decimal settings", () => {
    const settings = { precision: Decimal.precision, rounding: Decimal.rounding };
    const baseline = getPaeVolumeBaseline(input());
    const before = structuredClone(baseline);
    Object.freeze(baseline.sessionDates);
    Object.freeze(baseline);
    expect(meetsPaeVolumeThreshold(15.75, baseline)).toBe(true);
    expect(meetsPaeVolumeThreshold(15.75, {
      ...baseline, get meanVolume(): number { throw new Error("numeric report mean inspected"); },
    })).toBe(true);
    expect(baseline).toEqual(before);
    expect({ precision: Decimal.precision, rounding: Decimal.rounding }).toEqual(settings);
  });

  it("rejects an unavailable baseline or a null exact mean", () => {
    const baseline = getPaeVolumeBaseline(input());
    expect(meetsPaeVolumeThreshold(100, { ...baseline, status: "UNAVAILABLE" })).toBe(false);
    expect(meetsPaeVolumeThreshold(100, { ...baseline, meanVolumeExact: null })).toBe(false);
    expect(meetsPaeVolumeThreshold(100, getPaeVolumeBaseline({ ...input(), priorSessionDates: undefined }))).toBe(false);
  });

  it.each([NaN, Infinity, -Infinity, 0, -1])("rejects an invalid candidate volume (%s)", (volume) => {
    expect(meetsPaeVolumeThreshold(volume, getPaeVolumeBaseline(input()))).toBe(false);
  });

  it.each([
    undefined, Array<string>(20), DATES.slice(0, 19), [...DATES, "2026-03-07"],
    [DATES[0], ...DATES.slice(0, 19)], [...DATES].reverse(),
    ["2026-02-30", ...DATES.slice(1)], ["2026-2-06", ...DATES.slice(1)],
    [...DATES.slice(0, 19), "2026-03-09"], [...DATES.slice(0, 19), "2026-03-10"],
    ["not-a-date", ...DATES.slice(1)],
  ])("fails closed on an absent or malformed calendar declaration (%j)", (dates) => {
    const i = input();
    i.priorSessionDates = dates;
    unavailable(i, "CALENDAR_UNAVAILABLE");
  });

  it("never replaces a missing required session with an older session", () => {
    const i = input();
    const older = session("2026-02-05");
    i.history = [{ session: older, bars: [bar(older)] }, ...i.history.filter((_, n) => n !== 3)];
    unavailable(i, "HISTORY_SESSION_MISSING", 3);
  });

  it("selects exactly the supplied 20, not an arbitrary older 20 or history array order", () => {
    const i = input();
    const older = session("2026-02-05");
    i.history = [{ session: older, bars: [bar(older, { volume: 999999 })] }, ...[...i.history].reverse()];
    expect(getPaeVolumeBaseline(i).meanVolume).toBe(10.5);
    expect(getPaeVolumeBaseline(i).sessionDates).toEqual(DATES);
  });

  it("ignores other-symbol, current, future, and older records without reading their bars", () => {
    const i = input();
    const ignored = [
      { ...session(DATES[0]), symbol: "OTHER" }, i.session,
      session("2026-03-10"), session("2026-02-05"),
    ].map((s) => ({ session: s, get bars(): PaeBar[] { throw new Error("unrelated bars inspected"); } }));
    i.history = [...ignored, ...i.history];
    expect(getPaeVolumeBaseline(i).status).toBe("AVAILABLE");
  });

  it("does not use another symbol's record for a missing date", () => {
    const i = input();
    i.history = i.history.map((r, n) => n === 2 ? { ...r, session: { ...r.session, symbol: "OTHER" } } : r);
    unavailable(i, "HISTORY_SESSION_MISSING", 2);
  });

  it("rejects duplicate reference-session records", () => {
    const i = input();
    i.history = [...i.history, i.history[2]];
    unavailable(i, "DUPLICATE_REFERENCE_SESSION", 2);
  });

  it("rejects duplicate available slot rows without deduplicating", () => {
    const i = input();
    i.history = i.history.map((r, n) => n === 2 ? { ...r, bars: [r.bars[0], r.bars[0]] } : r);
    unavailable(i, "DUPLICATE_REFERENCE_SLOT", 2);
  });

  it.each(["receipt", "end"])("excludes a provably future correction by its %s before duplicate/value validation", (proof) => {
    const i = input();
    const r = i.history[2];
    const correction = {
      ...r.bars[0], volume: NaN,
      endTime: proof === "end" ? i.bar.endTime + 86400 : NaN,
      receivedTime: proof === "receipt" ? i.decisionTime + 1 : NaN,
      get high(): number { throw new Error("future values inspected"); },
    };
    i.history = i.history.map((record, n) => n === 2 ? { ...record, bars: [...record.bars, correction] } : record);
    expect(getPaeVolumeBaseline(i).status).toBe("AVAILABLE");
  });

  it("does not treat an unrelated future slot as a delayed required slot", () => {
    const i = input();
    const r = i.history[2];
    i.history = i.history.map((record, n) => n === 2 ? {
      ...record, bars: [bar(r.session, { endTime: r.bars[0].endTime + 300, receivedTime: i.decisionTime + 1 })],
    } : record);
    unavailable(i, "HISTORY_SLOT_MISSING", 2);
  });

  it("fails closed on an unknown-timestamp correction that could be the required slot", () => {
    const i = input();
    i.history = i.history.map((r, n) => n === 2 ? {
      ...r, bars: [...r.bars, { ...r.bars[0], endTime: NaN, receivedTime: NaN }],
    } : r);
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it("ignores a same-slot late correction until its receipt, then rejects duplication", () => {
    const i = input();
    i.history = i.history.map((r, n) => n === 2
      ? { ...r, bars: [...r.bars, { ...r.bars[0], receivedTime: i.decisionTime + 1, volume: 999 }] } : r);
    expect(getPaeVolumeBaseline(i).meanVolume).toBe(10.5);
    unavailable({ ...i, decisionTime: i.decisionTime + 1 }, "DUPLICATE_REFERENCE_SLOT", 2);
  });

  it("reports a required late slot unavailable at the signal decision, not a later replay asOf", () => {
    const i = input();
    replaceBar(i, 3, { receivedTime: i.decisionTime + 1 });
    unavailable(i, "REFERENCE_UNAVAILABLE_AT_DECISION", 3);
    expect(getPaeVolumeBaseline({ ...i, decisionTime: i.decisionTime + 1 }).status).toBe("AVAILABLE");
  });

  it("requires end plus one second as well as receipt availability", () => {
    const i = input();
    i.decisionTime = i.history[0].bars[0].endTime;
    unavailable(i, "REFERENCE_UNAVAILABLE_AT_DECISION");
  });

  it("accepts receipt exactly at decision time", () => {
    const i = input();
    replaceBar(i, 3, { receivedTime: i.decisionTime });
    expect(getPaeVolumeBaseline(i).status).toBe("AVAILABLE");
  });

  it("reports a missing required slot without shortening the baseline", () => {
    const i = input();
    i.history = i.history.map((r, n) => n === 4 ? { ...r, bars: [] } : r);
    unavailable(i, "HISTORY_SLOT_MISSING", 4);
  });

  it("does not inspect unrelated slots or require their contiguity/order", () => {
    const i = input();
    i.history = i.history.map((r) => ({ ...r, bars: [
      bar(r.session, { endTime: r.session.openTime + 3600, volume: NaN, receivedTime: NaN }),
      r.bars[0], bar(r.session, { endTime: r.session.openTime + 300, quality: "HALTED" }),
    ] }));
    expect(getPaeVolumeBaseline(i).status).toBe("AVAILABLE");
  });

  it.each<Partial<PaeBar>>([
    { volume: 0 }, { volume: -1 }, { volume: NaN }, { volume: Infinity },
    { open: 0 }, { high: 99 }, { low: 101 }, { close: Infinity },
    { quality: "AUCTION_CONTAMINATED" }, { quality: "SYNTHETIC" }, { quality: "HALTED" },
    { endTime: NaN }, { receivedTime: NaN }, { receivedTime: Infinity },
  ])("rejects invalid required reference bars (%j)", (overrides) => {
    const i = input();
    replaceBar(i, 2, overrides);
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it("rejects receipt preceding bar end", () => {
    const i = input();
    replaceBar(i, 2, { receivedTime: i.history[2].bars[0].endTime - 1 });
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it("rejects a same-minute off-grid end label", () => {
    const i = input();
    const endTime = i.history[2].bars[0].endTime + 1;
    replaceBar(i, 2, { endTime, receivedTime: endTime });
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it("rejects a slot bar labeled on the wrong session date", () => {
    const i = input();
    const endTime = i.history[2].bars[0].endTime - 86400;
    replaceBar(i, 2, { endTime, receivedTime: endTime });
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it.each<Partial<PaeSession>>([
    { openTime: NaN }, { openingPrice: 0 }, { closeTime: Infinity },
    { openTime: seconds("2026-02-10T14:35:00Z") },
    { closeTime: seconds("2026-02-11T21:00:00Z") },
  ])("validates required session metadata without throwing (%j)", (overrides) => {
    const i = input();
    i.history = i.history.map((r, n) => n === 2 ? { ...r, session: { ...r.session, ...overrides } } : r);
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it("matches identical Toronto slots across DST despite different UTC hours", () => {
    const i = input();
    expect(new Date(i.bar.endTime * 1000).getUTCHours()).toBe(14);
    expect(new Date(i.history[19].bars[0].endTime * 1000).getUTCHours()).toBe(15);
    expect(getPaeVolumeBaseline(i).status).toBe("AVAILABLE");
  });

  it("does not manufacture a late slot on an early-close session", () => {
    const i = input();
    i.bar = bar(i.session, { endTime: i.session.openTime + 6 * 3600, receivedTime: i.session.openTime + 6 * 3600 });
    i.decisionTime = i.bar.endTime + 1;
    i.history = i.history.map((r, n) => ({
      session: n === 3 ? { ...r.session, closeTime: r.session.openTime + 3.5 * 3600 } : r.session,
      bars: n === 3 ? [] : [bar(r.session, { endTime: r.session.openTime + 6 * 3600, receivedTime: r.session.openTime + 6 * 3600 })],
    }));
    unavailable(i, "HISTORY_SLOT_MISSING", 3);
  });

  it("rejects a provided reference slot outside its early-close bounds", () => {
    const i = input();
    i.history = i.history.map((r, n) => n === 2 ? { ...r, session: { ...r.session, closeTime: r.session.openTime + 300 } } : r);
    unavailable(i, "INVALID_REFERENCE_BAR", 2);
  });

  it.each([NaN, 0, 1, 23401, 86400])("rejects invalid evaluated end/bounds/grid (%s)", (offset) => {
    const i = input();
    i.bar = { ...i.bar, endTime: i.session.openTime + offset };
    unavailable(i, "INVALID_REFERENCE_BAR");
  });

  it("does not mutate input records, rows, or calendar declarations", () => {
    const i = input();
    const before = structuredClone(i);
    Object.freeze(i.priorSessionDates);
    i.history.forEach((r) => { Object.freeze(r.session); r.bars.forEach(Object.freeze); Object.freeze(r.bars); Object.freeze(r); });
    Object.freeze(i.history); Object.freeze(i.session); Object.freeze(i.bar); Object.freeze(i);
    const result = getPaeVolumeBaseline(i);
    result.sessionDates.pop();
    expect(i).toEqual(before);
  });
});
