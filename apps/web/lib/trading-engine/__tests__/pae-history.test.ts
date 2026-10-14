import { describe, expect, it } from "vitest";
import { adaptPaeHistory } from "../pae-history";
import { detectPaeBase } from "../pae-detector";

const openTime = Date.parse("2026-03-09T13:30:00Z") / 1000;
function fixture(count = 78) {
  return {
    schemaVersion: "pae-history.v1",
    source: { name: "synthetic audit fixture", timestampConvention: "END", auctionPolicy: "EXCLUDED", receiptPolicy: "RECORDED" },
    sessions: [{
      session: { symbol: "TEST", sessionDate: "2026-03-09", openTime, closeTime: openTime + 23400, openingPrice: 100 },
      bars: Array.from({ length: count }, (_, i) => ({
        time: openTime + (i + 1) * 300, receivedTime: openTime + (i + 1) * 300,
        open: 100, high: 101, low: 99, close: 100, volume: 1000,
      })),
    }],
  };
}
function reconstructed(count = 78) {
  const raw = fixture(count);
  return {
    ...raw,
    source: { ...raw.source, receiptPolicy: "RECONSTRUCTED", reconstructionDelaySeconds: 2 },
    sessions: raw.sessions.map((entry) => ({ ...entry, bars: entry.bars.map(({ receivedTime: _receipt, ...bar }) => bar) })),
  };
}
function codes(raw: unknown, asOf?: number) {
  return adaptPaeHistory(raw, asOf).sessions[0].audit.issues.map((issue) => issue.code);
}

const priorSessionDates = [
  "2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12", "2026-02-13",
  "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23", "2026-02-24",
  "2026-02-25", "2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03", "2026-03-04",
  "2026-03-05", "2026-03-06",
];

describe("adaptPaeHistory", () => {
  it("preserves an optional declared prior calendar without inventing one", () => {
    const raw = fixture();
    const declared = { ...raw, sessions: [{ ...raw.sessions[0], priorSessionDates }] };
    const copy = structuredClone(declared);
    expect(adaptPaeHistory(declared).sessions[0].priorSessionDates).toEqual(priorSessionDates);
    expect(declared).toEqual(copy);
    expect(adaptPaeHistory(raw).sessions[0]).not.toHaveProperty("priorSessionDates");
    expect(adaptPaeHistory(declared).warnings).toContain("PROVENANCE_DECLARATIONS_NOT_VERIFIED");
  });

  it("rejects malformed, nonascending or nonprior calendar declarations", () => {
    const replace = (value: string) => [value, ...priorSessionDates.slice(1)];
    for (const dates of [
      null, "2026-03-06", Array(20).fill(123),
      [], priorSessionDates.slice(1), [...priorSessionDates, "2026-03-07"],
      replace("2026-02-30"), replace("2026-02-29"), replace("2026-2-06"), replace("not-a-date"),
      [priorSessionDates[1], ...priorSessionDates.slice(1)], [...priorSessionDates].reverse(),
      [...priorSessionDates.slice(0, -1), "2026-03-09"],
      [...priorSessionDates.slice(0, -1), "2026-03-10"],
    ]) {
      const raw = fixture();
      expect(() => adaptPaeHistory({ ...raw, sessions: [{ ...raw.sessions[0], priorSessionDates: dates }] })).toThrow();
    }
    const raw = fixture();
    expect(() => adaptPaeHistory({ ...raw, sessions: [{ ...raw.sessions[0], session: { ...raw.sessions[0].session, priorSessionDates } }] })).toThrow();
  });

  it("accepts a real leap day in a declared calendar", () => {
    const raw = fixture();
    const dates = ["2024-02-29", ...priorSessionDates.slice(1)];
    expect(adaptPaeHistory({ ...raw, sessions: [{ ...raw.sessions[0], priorSessionDates: dates }] }).sessions[0].priorSessionDates).toEqual(dates);
  });

  it("retains all raw historical bars even when receipts exceed the audit as-of", () => {
    const raw = fixture(2);
    raw.sessions[0].bars[1].receivedTime = openTime + 9000;
    const adapted = adaptPaeHistory(raw, openTime + 301).sessions[0];
    expect(adapted.bars).toHaveLength(2);
    expect(adapted.bars[1].receivedTime).toBe(openTime + 9000);
    expect(adapted.audit.observedBarCount).toBe(1);
  });
  it("preserves recorded end labels, receipts and original order without mutation", () => {
    const raw = fixture();
    const copy = structuredClone(raw);
    const data = adaptPaeHistory(raw);
    expect(raw).toEqual(copy);
    expect(data.sessions[0].bars[0]).toEqual({
      endTime: openTime + 300, receivedTime: openTime + 300, quality: "CONTINUOUS",
      open: 100, high: 101, low: 99, close: 100, volume: 1000,
    });
    expect(data.sessions[0].audit).toEqual({
      expectedBarCount: 78, observedBarCount: 78, missingEndTimes: [], issues: [],
      completeThroughAsOf: true, fullSessionObserved: true,
    });
    expect(data.warnings).toContain("PROVENANCE_DECLARATIONS_NOT_VERIFIED");
    expect(data.warnings).toContain("POINT_IN_TIME_UNIVERSE_NOT_AUDITED");
  });

  it("converts start labels to end labels once, without shifting recorded receipts", () => {
    const raw = fixture();
    raw.source.timestampConvention = "START";
    raw.sessions[0].bars.forEach((bar) => { bar.time -= 300; });
    const adapted = adaptPaeHistory(raw).sessions[0];
    expect(adapted.bars[0].endTime).toBe(openTime + 300);
    expect(adapted.bars[0].receivedTime).toBe(openTime + 300);
    expect(adapted.audit.fullSessionObserved).toBe(true);
  });

  it("reconstructs receipts only with an explicit delay and declares that assumption", () => {
    const data = adaptPaeHistory(reconstructed());
    expect(data.sessions[0].bars[0].receivedTime).toBe(openTime + 302);
    expect(data.sessions[0].asOf).toBe(openTime + 23402);
    expect(data.warnings).toContain("RECONSTRUCTED_RECEIPTS");
    expect(data.warnings).toContain("RECEIPT_EVIDENCE_NOT_PROVIDED");
  });

  it("flags unknown auction handling while preserving explicit contaminated bar quality", () => {
    const raw = fixture();
    raw.source.auctionPolicy = "UNKNOWN";
    const withQuality = { ...raw, sessions: [{ ...raw.sessions[0], bars: raw.sessions[0].bars.map((bar, i) => ({ ...bar, quality: i === 0 ? "AUCTION_CONTAMINATED" : "CONTINUOUS" })) }] };
    const data = adaptPaeHistory(withQuality);
    expect(data.warnings).toContain("ASSUMED_CONTINUOUS_BARS");
    expect(data.sessions[0].bars[0].quality).toBe("AUCTION_CONTAMINATED");
    expect(data.sessions[0].audit.issues).toContainEqual({ code: "NON_CONTINUOUS_BAR", barIndex: 0, endTime: openTime + 300 });
  });

  it("honors supplied early-close bounds without generating a normal-session tail", () => {
    const raw = fixture(42);
    raw.sessions[0].session.closeTime = openTime + 12600;
    expect(adaptPaeHistory(raw).sessions[0].audit.expectedBarCount).toBe(42);
    expect(adaptPaeHistory(raw).sessions[0].audit.fullSessionObserved).toBe(true);
  });

  it("requires distinct symbol/session identities", () => {
    const raw = fixture();
    raw.sessions.push(structuredClone(raw.sessions[0]));
    expect(() => adaptPaeHistory(raw)).toThrow(/duplicate/i);
  });

  it("rejects malformed session metadata rather than inventing calendar bounds", () => {
    for (const session of [
      { ...fixture().sessions[0].session, sessionDate: "2026-03-10" },
      { ...fixture().sessions[0].session, openingPrice: 0 },
      { ...fixture().sessions[0].session, closeTime: openTime },
    ]) {
      expect(() => adaptPaeHistory({ ...fixture(), sessions: [{ session, bars: [] }] })).toThrow();
    }
  });

  it("audits all observable rows including corruption after detector termination", () => {
    const raw = fixture();
    raw.sessions[0].bars[77].high = 1;
    const adapted = adaptPaeHistory(raw).sessions[0];
    expect(adapted.audit.issues).toContainEqual({ code: "INVALID_OHLCV", barIndex: 77, endTime: openTime + 23400 });
    expect(adapted.audit.fullSessionObserved).toBe(false);
    expect(detectPaeBase({ ...adapted, mode: "IMMEDIATE" }).status).toBe("NO_PRESSURE");
  });

  it("reports opening-price disagreement without changing the supplied session", () => {
    const raw = fixture();
    raw.sessions[0].bars[0].open = 100.5;
    expect(codes(raw)).toContain("OPENING_PRICE_MISMATCH");
    expect(adaptPaeHistory(raw).sessions[0].session.openingPrice).toBe(100);
  });

  it("reports missing interior and trailing bars without compressing or filling", () => {
    const raw = fixture();
    raw.sessions[0].bars.splice(2, 1);
    raw.sessions[0].bars.pop();
    const { audit, bars } = adaptPaeHistory(raw).sessions[0];
    expect(bars).toHaveLength(76);
    expect(audit.missingEndTimes).toEqual([openTime + 900, openTime + 23400]);
    expect(audit.completeThroughAsOf).toBe(false);
    expect(codes(raw)).toContain("MISSING_BAR");
  });

  it("detects duplicate bars and publication-order violations without sorting", () => {
    const raw = fixture();
    raw.sessions[0].bars.splice(2, 0, { ...raw.sessions[0].bars[1] });
    expect(codes(raw)).toContain("DUPLICATE_BAR");
    expect(codes(raw)).toContain("OUT_OF_ORDER_BAR");
    const reordered = fixture();
    [reordered.sessions[0].bars[1], reordered.sessions[0].bars[2]] = [reordered.sessions[0].bars[2], reordered.sessions[0].bars[1]];
    expect(codes(reordered)).toContain("OUT_OF_ORDER_BAR");
  });

  it("audits receipts preceding completion and receipts regressing in row order", () => {
    const raw = fixture();
    raw.sessions[0].bars[0].receivedTime -= 1;
    expect(codes(raw)).toContain("INVALID_TIMESTAMP");
    const regressed = fixture();
    regressed.sessions[0].bars[0].receivedTime = openTime + 610;
    expect(codes(regressed)).toContain("OUT_OF_ORDER_BAR");
  });

  it("reports out-of-session and misaligned bars", () => {
    const raw = fixture();
    raw.sessions[0].bars[0].time -= 300;
    expect(codes(raw)).toContain("BAR_OUTSIDE_SESSION");
    raw.sessions[0].bars[0].time += 1;
    expect(codes(raw)).toContain("MISALIGNED_BAR");
  });

  it("audits only available rows and distinguishes a complete prefix from a complete session", () => {
    const raw = fixture();
    raw.sessions[0].bars[77].high = 1;
    const { audit } = adaptPaeHistory(raw, openTime + 601).sessions[0];
    expect(audit.expectedBarCount).toBe(2);
    expect(audit.observedBarCount).toBe(2);
    expect(audit.issues).toEqual([]);
    expect(audit.completeThroughAsOf).toBe(true);
    expect(audit.fullSessionObserved).toBe(false);
    expect(adaptPaeHistory(raw, openTime).sessions[0].audit.expectedBarCount).toBe(0);
  });

  it("counts an ended but unpublished row as missing through the audit cutoff", () => {
    const raw = fixture();
    raw.sessions[0].bars[1].receivedTime += 60;
    const adapted = adaptPaeHistory(raw, openTime + 601).sessions[0];
    expect(adapted.audit.missingEndTimes).toEqual([openTime + 600]);
    expect(adapted.audit.observedBarCount).toBe(1);
  });

  it("reports an empty session as incomplete, not as no-pressure evidence", () => {
    const adapted = adaptPaeHistory(fixture(0)).sessions[0];
    expect(adapted.audit.missingEndTimes).toHaveLength(78);
    expect(adapted.audit.fullSessionObserved).toBe(false);
    expect(detectPaeBase({ ...adapted, mode: "DELAYED" }).status).toBe("WAITING_FOR_PRESSURE");
  });

  it("rejects policy contradictions, absent receipts and missing reconstruction delay", () => {
    const raw = fixture();
    const reconstructedRaw = reconstructed();
    const noReceipt = { ...raw, sessions: reconstructedRaw.sessions };
    for (const value of [
      noReceipt,
      { ...raw, source: { ...raw.source, reconstructionDelaySeconds: 1 } },
      { ...raw, source: { ...raw.source, receiptPolicy: "RECONSTRUCTED", reconstructionDelaySeconds: 1 } },
      { ...reconstructedRaw, source: { ...raw.source, receiptPolicy: "RECONSTRUCTED" } },
    ]) expect(() => adaptPaeHistory(value)).toThrow();
  });

  it("rejects timestamps that overflow after START-to-END normalization", () => {
    const raw = fixture();
    raw.source.timestampConvention = "START";
    raw.sessions[0].bars.forEach((bar) => { bar.time -= 300; });
    raw.sessions[0].bars.push({ ...raw.sessions[0].bars[0], time: 8640000000000, receivedTime: 8640000000000 });
    expect(() => adaptPaeHistory(raw)).toThrow(/normalized.*timestamp/i);
  });

  it("rejects receipt timestamps that overflow after reconstruction", () => {
    const raw = reconstructed();
    raw.sessions[0].bars.push({ ...raw.sessions[0].bars[0], time: 8640000000000 });
    expect(() => adaptPaeHistory(raw)).toThrow(/normalized.*timestamp/i);
  });

  it("rejects unknown fields, nonfinite shape values, invalid labels and empty datasets", () => {
    for (const value of [
      null, {}, { ...fixture(), promotionEligible: true }, { ...fixture(), sessions: [] },
      { ...fixture(), schemaVersion: "v2" },
      { ...fixture(), source: { ...fixture().source, timestampConvention: "AUTO" } },
      { ...fixture(), source: { ...fixture().source, name: "" } },
    ]) expect(() => adaptPaeHistory(value)).toThrow();
    const raw = fixture();
    raw.sessions[0].bars[0].high = NaN;
    expect(() => adaptPaeHistory(raw)).toThrow();
    expect(() => adaptPaeHistory(fixture(), Infinity)).toThrow(/asOf/i);
  });
});
