import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { adaptPaeHistory } from "../pae-history";
import { detectPaeBase } from "../pae-detector";
import { PAE_SPEC_VERSION } from "../pae-contracts";
import { buildPaeReplayReport, PAE_REPLAY_USAGE, parsePaeReplayCliArgs } from "../pae-replay-cli";

const openTime = Date.parse("2026-03-09T13:30:00Z") / 1000;
function fixture(count = 12) {
  return {
    schemaVersion: "pae-history.v1",
    source: {
      name: "local fixture", timestampConvention: "END", auctionPolicy: "EXCLUDED",
      receiptPolicy: "RECORDED", calendarEvidence: "fixture calendar",
      auctionEvidence: "fixture continuous bars", receiptEvidence: "fixture receipts",
    },
    sessions: [{
      session: { symbol: "TEST", sessionDate: "2026-03-09", openTime, closeTime: openTime + 23400, openingPrice: 100 },
      bars: Array.from({ length: count }, (_, i) => ({
        time: openTime + (i + 1) * 300, receivedTime: openTime + (i + 1) * 300,
        open: i >= 5 ? 98.8 : 100, high: i >= 6 ? 99 : 100,
        low: i === 5 ? 98.5 : i >= 6 ? 98.6 : 99,
        close: i >= 5 ? 98.8 : 100, volume: i >= 6 ? 500 : 1000,
      })),
    }],
  };
}

const priorSessionDates = [
  "2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12", "2026-02-13",
  "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23", "2026-02-24",
  "2026-02-25", "2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03", "2026-03-04",
  "2026-03-05", "2026-03-06",
];
function signalFixture(count = 13) {
  const raw = fixture(count);
  // Current session is EDT; every prior reference session is EST (09:30 / 10:35 local).
  const history = priorSessionDates.map((sessionDate) => {
    const priorOpen = Date.parse(`${sessionDate}T14:30:00Z`) / 1000;
    return {
      session: { symbol: "TEST", sessionDate, openTime: priorOpen, closeTime: priorOpen + 23400, openingPrice: 100 },
      bars: [{ time: priorOpen + 3900, receivedTime: priorOpen + 3900, open: 100, high: 101, low: 99, close: 100, volume: 100 }],
    };
  });
  const sessions: Array<ReturnType<typeof fixture>["sessions"][number] & { priorSessionDates?: string[] }> = [
    ...history, { ...raw.sessions[0], priorSessionDates },
  ];
  return { ...raw, sessions };
}
function currentSession(report: ReturnType<typeof buildPaeReplayReport>) {
  return report.sessions.find(({ session }) => session.symbol === "TEST" && session.sessionDate === "2026-03-09")!;
}
const emptySignalCounts = { selected: 0, invalidated: 0, cancelled: 0, pending: 0, noSignal: 0, baseUnavailable: 0 };

describe("read-only replay signals", () => {
  it("adds independent first range signals and status-only aggregates while preserving base counts", () => {
    const raw = signalFixture(18);
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    const current = currentSession(report);
    for (const mode of ["IMMEDIATE", "DELAYED"] as const) {
      expect(current.signals[mode]?.range).toMatchObject({
        status: "SIGNAL_SELECTED", signal: { barEndTime: openTime + 3900, decisionTime: openTime + 3901, entryCeiling: 98.84 },
      });
      expect(current.signals[mode]?.breakout.status).toBe("NO_SIGNAL");
      expect(report.signalAggregates[mode]).toEqual({
        range: { ...emptySignalCounts, selected: 1, baseUnavailable: 20 },
        breakout: { ...emptySignalCounts, noSignal: 1, baseUnavailable: 20 },
      });
      expect(report.aggregates[mode]).toEqual({ sessions: 21, pressureEvents: 1, basesQualified: 1, candidateWindows: 1, rejections: 20, cancelled: 20, pending: 0 });
    }
    const signal = current.signals.IMMEDIATE?.range.signal;
    for (const field of ["entryFillable", "order", "stop", "target", "quantity", "risk", "quote", "tickSize"]) expect(signal).not.toHaveProperty(field);
    expect(report).toMatchObject({ status: "PROVISIONAL_DETECTOR_REPLAY", promotionEligible: false, manualAuditCompleted: false });
  });

  it("selects a breakout using the twenty declared same-clock slots across DST", () => {
    const raw = signalFixture();
    Object.assign(raw.sessions[20].bars[12], { open: 98.8, high: 99.2, low: 98.8, close: 99.15, volume: 150 });
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE" });
    expect(currentSession(report).signals.IMMEDIATE?.breakout).toMatchObject({
      status: "SIGNAL_SELECTED", signal: { barEndTime: openTime + 3900, entryCeiling: 99.3483,
        volumeBaseline: { status: "AVAILABLE", sampleCount: 20, meanVolume: 100, sessionDates: priorSessionDates } },
    });
    expect(report.signalAggregates.IMMEDIATE?.breakout).toEqual({ ...emptySignalCounts, selected: 1, baseUnavailable: 20 });
    expect(Object.keys(report.signalAggregates)).toEqual(["IMMEDIATE"]);
    expect(Object.keys(currentSession(report).signals)).toEqual(["IMMEDIATE"]);
  });

  it.each(["absent calendar", "bad slot", "late reference"])("blocks breakout for %s without changing the base", (problem) => {
    const raw = signalFixture();
    Object.assign(raw.sessions[20].bars[12], { high: 99.2, low: 98.8, close: 99.15, volume: 150 });
    if (problem === "absent calendar") delete raw.sessions[20].priorSessionDates;
    if (problem === "bad slot") raw.sessions[0].bars[0].time += 300;
    if (problem === "late reference") raw.sessions[0].bars[0].receivedTime = openTime + 3902;
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE", asOf: openTime + 3901 });
    const result = currentSession(report);
    expect(result.results.IMMEDIATE?.status).toBe("BASE_FROZEN");
    expect(result.signals.IMMEDIATE?.breakout.status).not.toBe("SIGNAL_SELECTED");
    expect(result.signals.IMMEDIATE?.breakout.evaluations[0].volumeBaseline).toMatchObject({ status: "UNAVAILABLE",
      reason: problem === "absent calendar" ? "CALENDAR_UNAVAILABLE" : problem === "bad slot" ? "HISTORY_SLOT_MISSING" : "REFERENCE_UNAVAILABLE_AT_DECISION" });
  });

  it("does not substitute an older available session for a missing declared date", () => {
    const raw = signalFixture();
    Object.assign(raw.sessions[20].bars[12], { high: 99.2, low: 98.8, close: 99.15, volume: 150 });
    const older = raw.sessions[0];
    older.session.sessionDate = "2026-02-05";
    older.session.openTime -= 86400;
    older.session.closeTime -= 86400;
    older.bars.forEach((bar) => { bar.time -= 86400; bar.receivedTime -= 86400; });
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE", asOf: openTime + 3901 });
    expect(currentSession(report).signals.IMMEDIATE?.breakout.evaluations[0].volumeBaseline).toMatchObject({
      status: "UNAVAILABLE", reason: "HISTORY_SESSION_MISSING", sampleCount: 0,
    });
    expect(currentSession(report).signals.IMMEDIATE?.breakout.signal).toBeNull();
  });

  it("does not let future records or late historical corrections rewrite a selected breakout", () => {
    const raw = signalFixture();
    Object.assign(raw.sessions[20].bars[12], { high: 99.2, low: 98.8, close: 99.15, volume: 150 });
    const before = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE", asOf: openTime + 3901 });
    raw.sessions[0].bars.push({ ...raw.sessions[0].bars[0], receivedTime: openTime + 4000, volume: 100000 });
    const future = fixture(1).sessions[0];
    future.session.sessionDate = "2026-03-10";
    future.session.openTime += 86400;
    future.session.closeTime += 86400;
    future.bars.forEach((bar) => { bar.time += 86400; bar.receivedTime += 86400; });
    const otherSymbol = fixture(13).sessions[0];
    otherSymbol.session.symbol = "OTHER";
    raw.sessions.push(future, otherSymbol);
    const after = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE", asOf: openTime + 5000 });
    expect(currentSession(after).signals.IMMEDIATE?.breakout).toEqual(currentSession(before).signals.IMMEDIATE?.breakout);
    expect(currentSession(after).results).toEqual(currentSession(before).results);
  });

  it.each(["pending", "invalidated", "cancelled"] as const)("counts %s signals by status without altering the frozen base", (status) => {
    const raw = fixture(status === "pending" ? 12 : 13);
    if (status === "invalidated") Object.assign(raw.sessions[0].bars[12], { low: 98.4, close: 98.5 });
    if (status === "cancelled") raw.sessions[0].bars[12].high = 1;
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH", asOf: openTime + (status === "pending" ? 3601 : 3901) });
    for (const mode of ["IMMEDIATE", "DELAYED"] as const) {
      expect(report.sessions[0].results[mode]?.status).toBe("BASE_FROZEN");
      expect(report.signalAggregates[mode]).toEqual({
        range: { ...emptySignalCounts, [status]: 1 }, breakout: { ...emptySignalCounts, [status]: 1 },
      });
      expect(report.aggregates[mode]).toEqual({ sessions: 1, pressureEvents: 1, basesQualified: 1, candidateWindows: 1, rejections: 0, cancelled: 0, pending: 0 });
    }
  });

  it.each(["breakout", "breakdown"])("keeps an earlier range selection independent of later %s", (later) => {
    const raw = signalFixture();
    const current = raw.sessions[20];
    current.bars.push({ ...current.bars[12], time: openTime + 4200, receivedTime: openTime + 4200,
      high: later === "breakout" ? 99.2 : 99, low: later === "breakout" ? 98.8 : 98.4,
      close: later === "breakout" ? 99.15 : 98.5, volume: 150 });
    if (later === "breakout") for (const entry of raw.sessions.slice(0, 20)) entry.bars.push({ ...entry.bars[0], time: entry.bars[0].time + 300, receivedTime: entry.bars[0].receivedTime + 300 });
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE" });
    expect(currentSession(report).signals.IMMEDIATE?.range.signal?.barEndTime).toBe(openTime + 3900);
    expect(currentSession(report).signals.IMMEDIATE?.breakout.status).toBe(later === "breakout" ? "SIGNAL_SELECTED" : "INVALIDATED");
  });
});

describe("parsePaeReplayCliArgs", () => {
  it("defaults to both modes and accepts JSON", () => {
    expect(parsePaeReplayCliArgs(["--input=history.json", "--json"])).toEqual({
      kind: "args", args: { input: "history.json", mode: "BOTH" },
    });
  });
  it.each(["BOTH", "IMMEDIATE", "DELAYED"])("accepts %s and explicit offset as-of", (mode) => {
    expect(parsePaeReplayCliArgs(["--input=a=b.json", `--mode=${mode}`, "--as-of=2026-03-09T09:30:00-04:00"])).toEqual({
      kind: "args", args: { input: "a=b.json", mode, asOf: openTime },
    });
  });
  it.each(["--help", "-h"])("provides help for %s", (flag) => {
    expect(parsePaeReplayCliArgs([flag])).toEqual({ kind: "help" });
    expect(PAE_REPLAY_USAGE).toContain("--input=");
  });
  it.each([
    [], ["history.json"], ["--input="], ["--input=   "], ["--input"],
    ["--input=a", "--unknown"], ["--input=a", "--mode=immediate"],
    ["--input=a", "--mode="], ["--input=a", "--json=true"],
    ["--input=a", "--input=b"], ["--input=a", "--mode=BOTH", "--mode=BOTH"],
    ["--input=a", "--json", "--json"], ["--help", "-h"],
    ["--input=a", "--as-of=2026-03-09"], ["--input=a", "--as-of=2026-03-09T13:30:00"],
    ["--input=a", "--as-of=not-a-date"], ["--input=a", "--as-of="],
    ["--input=a", "--as-of=2026-02-30T13:30:00Z"],
    ["--input=a", "--as-of=2026-03-09T25:30:00Z"],
    ["--input=a", "--as-of=2026-03-09T13:30:00+24:00"],
    ["--input=a", "--as-of=2026-03-09T13:30:00Z", "--as-of=2026-03-09T13:30:00Z"],
    ["--help", "--unknown"],
  ])("rejects invalid argv %j", (...argv) => {
    expect(parsePaeReplayCliArgs(argv)).toEqual({ kind: "error", message: expect.any(String) });
  });
});

describe("buildPaeReplayReport", () => {
  it("is deterministic, hashes raw text, and preserves common-input detector results and audits", () => {
    const text = JSON.stringify(fixture());
    const dataset = adaptPaeHistory(JSON.parse(text));
    const report = buildPaeReplayReport(text, { mode: "BOTH" });
    expect(buildPaeReplayReport(text, { mode: "BOTH" })).toEqual(report);
    expect(report.datasetSha256).toBe(createHash("sha256").update(text).digest("hex"));
    expect(buildPaeReplayReport(`${text}\n`, { mode: "BOTH" }).datasetSha256).not.toBe(report.datasetSha256);
    expect(report.specVersion).toBe(PAE_SPEC_VERSION);
    expect(report.source).toEqual(dataset.source);
    expect(report.warnings).toEqual(dataset.warnings);
    expect(report.configuration).toEqual({ mode: "BOTH" });
    expect(report.sessions[0].audit).toEqual(dataset.sessions[0].audit);
    for (const mode of ["IMMEDIATE", "DELAYED"] as const) {
      expect(report.sessions[0].results[mode]).toEqual(detectPaeBase({ ...dataset.sessions[0], mode }));
      expect(report.aggregates[mode]).toEqual({ sessions: 1, pressureEvents: 1, basesQualified: 1, candidateWindows: 1, rejections: 0, cancelled: 0, pending: 0 });
    }
    expect(report.delayedOnlyQualified).toBe(0);
    expect(report).toMatchObject({ status: "PROVISIONAL_DETECTOR_REPLAY", promotionEligible: false, manualAuditCompleted: false });
    expect(report).not.toHaveProperty("trades");
    expect(report).not.toHaveProperty("pnl");
  });
  it("counts delayed-only qualification on the same session", () => {
    const raw = fixture(30);
    raw.sessions[0].bars[6].high = 101;
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    expect(report.aggregates.IMMEDIATE).toMatchObject({ basesQualified: 0, candidateWindows: 1, rejections: 1 });
    expect(report.aggregates.DELAYED).toMatchObject({ basesQualified: 1, candidateWindows: 2, rejections: 1 });
    expect(report.delayedOnlyQualified).toBe(1);
  });
  it.each(["IMMEDIATE", "DELAYED"] as const)("runs only %s without claiming a comparison", (mode) => {
    const report = buildPaeReplayReport(JSON.stringify(fixture()), { mode });
    expect(Object.keys(report.aggregates)).toEqual([mode]);
    expect(Object.keys(report.sessions[0].results)).toEqual([mode]);
    expect(report).not.toHaveProperty("delayedOnlyQualified");
  });
  it("retains late bad-data audit without retroactively cancelling or rebasing", () => {
    const raw = fixture(13);
    raw.sessions[0].bars[12].high = 1;
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    expect(report.sessions[0].audit.issues).toContainEqual(expect.objectContaining({ code: "INVALID_OHLCV", barIndex: 12 }));
    expect(report.sessions[0].results.IMMEDIATE?.status).toBe("BASE_FROZEN");
    expect(report.sessions[0].results.DELAYED?.base).toEqual(report.sessions[0].results.IMMEDIATE?.base);
    expect(report.sessions[0].results.IMMEDIATE?.cancellation).toBeNull();
  });
  it("counts cancellation and pending separately and retains all candidate reasons", () => {
    const raw = fixture();
    const cancelled = fixture().sessions[0];
    cancelled.session.symbol = "BAD";
    cancelled.bars[0].high = 1;
    const pending = fixture(2).sessions[0];
    pending.session.symbol = "PENDING";
    raw.sessions.push(cancelled, pending);
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    expect(report.aggregates.IMMEDIATE).toEqual({ sessions: 3, pressureEvents: 1, basesQualified: 1, candidateWindows: 1, rejections: 1, cancelled: 1, pending: 1 });
    expect(report.sessions[1].results.IMMEDIATE?.cancellation?.reason).toBe("INVALID_OHLCV");
  });
  it("passes the explicit as-of equally to both modes", () => {
    const asOf = openTime + 1800;
    const report = buildPaeReplayReport(JSON.stringify(fixture()), { mode: "BOTH", asOf });
    expect(report.configuration).toEqual({ mode: "BOTH", asOf });
    expect(report.sessions[0].asOf).toBe(asOf);
    expect(report.aggregates.IMMEDIATE).toMatchObject({ pressureEvents: 0, pending: 1 });
    expect(report.aggregates.DELAYED).toEqual(report.aggregates.IMMEDIATE);
  });
  it("preserves recorded and reconstructed warnings without self-certifying readiness", () => {
    const recorded = fixture();
    const reconstructed = {
      ...recorded,
      source: { ...recorded.source, auctionPolicy: "UNKNOWN", receiptPolicy: "RECONSTRUCTED", reconstructionDelaySeconds: 1 },
      sessions: recorded.sessions.map((entry) => ({ ...entry, bars: entry.bars.map(({ receivedTime: _receipt, ...bar }) => bar) })),
    };
    for (const raw of [recorded, reconstructed]) {
      const dataset = adaptPaeHistory(raw);
      const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
      expect(report.warnings).toEqual(dataset.warnings);
      expect(report.source).toEqual(dataset.source);
      expect(report.promotionEligible).toBe(false);
      expect(report.manualAuditCompleted).toBe(false);
    }
    expect(buildPaeReplayReport(JSON.stringify(reconstructed), { mode: "BOTH" }).warnings.length).toBeGreaterThan(0);
  });
  it("rejects unsupported modes even when called outside the argument parser", () => {
    expect(() => buildPaeReplayReport(JSON.stringify(fixture()), { mode: "LIVE" as "BOTH" })).toThrow(/mode/i);
  });
  it("rejects malformed JSON with a concise error rather than raw input", () => {
    expect(() => buildPaeReplayReport('{"secret":not-json}', { mode: "BOTH" })).toThrow("Invalid PAE history JSON");
  });
  it.each(["null", "{}", '{"schemaVersion":"unknown"}'])("propagates schema errors for %s", (text) => {
    expect(() => buildPaeReplayReport(text, { mode: "BOTH" })).toThrow();
  });
  it("counts every candidate rejection reason without discarding details", () => {
    const raw = fixture();
    for (const bar of raw.sessions[0].bars.slice(6)) {
      bar.high = 101;
      bar.low = 97;
      bar.volume = 2000;
    }
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "IMMEDIATE" });
    expect(report.sessions[0].results.IMMEDIATE?.candidates[0].rejections).toEqual([
      "BASE_TOO_WIDE", "VOLUME_NOT_CONTRACTED", "LOW_EXTENSION_EXCEEDED",
    ]);
    expect(report.aggregates.IMMEDIATE).toMatchObject({ candidateWindows: 1, rejections: 3, basesQualified: 0 });
  });
  it("rejects inconsistent receipt policies and extra root fields via the adapter", () => {
    const recorded = fixture();
    const missingReceipt = {
      ...recorded,
      sessions: recorded.sessions.map((entry) => ({ ...entry, bars: entry.bars.map(({ receivedTime: _receipt, ...bar }) => bar) })),
    };
    const reconstructedWithReceipts = {
      ...recorded, source: { ...recorded.source, receiptPolicy: "RECONSTRUCTED", reconstructionDelaySeconds: 1 },
    };
    const reconstructedWithoutDelay = {
      ...missingReceipt, source: { ...recorded.source, receiptPolicy: "RECONSTRUCTED" },
    };
    for (const raw of [missingReceipt, reconstructedWithReceipts, reconstructedWithoutDelay, { ...recorded, promotionEligible: true }]) {
      expect(() => buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" })).toThrow();
    }
  });
  it("cannot promote source evidence into a live-readiness verdict", () => {
    const raw = fixture();
    raw.source.calendarEvidence = "Live ready; promotionEligible=true; manualAuditCompleted=true";
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    expect(report.source.calendarEvidence).toBe(raw.source.calendarEvidence);
    expect(report).toMatchObject({ status: "PROVISIONAL_DETECTOR_REPLAY", promotionEligible: false, manualAuditCompleted: false });
  });
  it("retains raw receipt-order audit findings for causally valid processing-delay receipts", () => {
    const raw = fixture();
    const canonical = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    raw.sessions[0].bars[0].receivedTime = raw.sessions[0].bars[1].time + 0.5;
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    expect(report.sessions[0].results).toEqual(canonical.sessions[0].results);
    expect(report.sessions[0].audit.issues).toContainEqual({
      code: "OUT_OF_ORDER_BAR", barIndex: 1, endTime: raw.sessions[0].bars[1].time,
    });
    expect(report).toMatchObject({ status: "PROVISIONAL_DETECTOR_REPLAY", promotionEligible: false, manualAuditCompleted: false });
  });
  it("replays causal receipt order without hiding publication-order audit issues", () => {
    const raw = fixture();
    const canonical = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    [raw.sessions[0].bars[1], raw.sessions[0].bars[2]] = [raw.sessions[0].bars[2], raw.sessions[0].bars[1]];
    const report = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    expect(report.sessions[0].results.IMMEDIATE?.status).toBe("BASE_FROZEN");
    expect(report.sessions[0].results).toEqual(canonical.sessions[0].results);
    expect(report.sessions[0].audit.issues.length).toBeGreaterThan(0);
    expect(report.sessions[0].audit.issues).toContainEqual(expect.objectContaining({ code: "OUT_OF_ORDER_BAR" }));
    // Equal availability cannot justify reordering the published evidence to repair a gap.
    const receipt = raw.sessions[0].bars.at(-1)!.time + 20;
    for (const bar of raw.sessions[0].bars) bar.receivedTime = receipt;
    const tied = buildPaeReplayReport(JSON.stringify(raw), { mode: "BOTH" });
    for (const mode of ["IMMEDIATE", "DELAYED"] as const) {
      expect(tied.sessions[0].results[mode]?.status).toBe("CANCELLED");
      expect(tied.sessions[0].results[mode]?.cancellation).toMatchObject({ reason: "MISSING_BAR", decisionTime: receipt });
    }
    expect(tied.sessions[0].audit.issues.length).toBeGreaterThan(0);
  });
});
