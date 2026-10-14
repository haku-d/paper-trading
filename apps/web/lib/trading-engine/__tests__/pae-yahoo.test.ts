import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildPaeYahooReplay } from "../pae-yahoo";
import { runPaeYahooCli } from "../pae-yahoo-cli";
import type { PaeYahooRequest, PaeYahooSnapshot } from "../pae-yahoo-contracts";
import { adaptPaeHistory } from "../pae-history";
import { getPaeVolumeBaseline } from "../pae-volume-baseline";
import { getXtseSession } from "../xtse-calendar";

const epoch = (iso: string) => Date.parse(iso) / 1000;
const request: PaeYahooRequest = {
  symbols: ["RY.TO"], days: 5, mode: "BOTH", asOf: epoch("2026-03-10T21:00:00Z"), reconstructionDelaySeconds: 1,
};
const open = epoch("2026-03-10T13:30:00Z");
function payload(times: number[] = [open, open + 300]) {
  return { chart: { error: null, result: [{
    meta: { symbol: "RY.TO", currency: "CAD", exchangeName: "TOR", instrumentType: "EQUITY",
      exchangeTimezoneName: "America/Toronto", dataGranularity: "5m",
      tradingPeriods: [[{ start: open, end: open + 23400, timezone: "EDT", gmtoffset: -14400 }]],
    },
    timestamp: times,
    indicators: { quote: [{ open: times.map(() => 100), high: times.map(() => 101),
      low: times.map(() => 99), close: times.map(() => 100), volume: times.map(() => 1000) }],
      adjclose: [{ adjclose: times.map(() => 999) }] },
  }] } };
}
function snapshot(raw: unknown = payload(), req = request): PaeYahooSnapshot {
  const responseText = JSON.stringify(raw);
  return { symbol: "RY.TO", fetchedAt: req.asOf + 10,
    endpoint: `https://query1.finance.yahoo.com/v8/finance/chart/RY.TO?includePrePost=false&interval=5m&period1=${req.asOf - req.days * 86400}&period2=${req.asOf}`,
    responseText, responseSha256: createHash("sha256").update(responseText, "utf8").digest("hex") };
}
const reasons = (report: ReturnType<typeof buildPaeYahooReplay>) => report.exclusions.map((entry) => entry.reason).join(" ");

describe("buildPaeYahooReplay", () => {
  it("uses raw START candles and shared replay, retaining reproducibility but not historical receipts", () => {
    const snap = snapshot();
    const report = buildPaeYahooReplay(request, [snap]);
    expect(report.snapshots).toEqual([snap]);
    expect(report).toMatchObject({ researchOnly: true, executionAuthorized: false, promotionEligible: false, manualAuditCompleted: false });
    const data = adaptPaeHistory(report.history, request.asOf);
    expect(data.source).toMatchObject({ timestampConvention: "START", auctionPolicy: "UNKNOWN", receiptPolicy: "RECONSTRUCTED", reconstructionDelaySeconds: 1 });
    expect(data.sessions[0].session.openingPrice).toBe(100);
    expect(data.sessions[0].bars[0]).toMatchObject({ open: 100, endTime: open + 300, receivedTime: open + 301 });
    expect(report.replay?.sessions).toHaveLength(data.sessions.length);
    expect(report.warnings.join(" ")).toMatch(/MODEL_NOT_AUDITED/);
    expect(report.warnings.join(" ")).toMatch(/PROXY/);
    expect(report.warnings.join(" ")).toMatch(/CORRECTIONS/);
    expect(report.warnings.join(" ")).toMatch(/UNOFFICIAL_YAHOO_CHART_API.*no official schema or availability guarantee/);
  });

  it.each(["symbol", "currency", "exchangeName", "instrumentType", "exchangeTimezoneName", "dataGranularity"])("rejects incompatible Yahoo meta %s", (field) => {
    const raw = payload();
    Object.assign(raw.chart.result[0].meta, { [field]: "wrong" });
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    expect(report.history).toBeNull();
    expect(reasons(report)).toMatch(/META/);
  });

  it("rejects unequal lengths, malformed timestamps and nonnumeric fields at the boundary", () => {
    const raw = payload();
    raw.chart.result[0].indicators.quote[0].volume.pop();
    expect(reasons(buildPaeYahooReplay(request, [snapshot(raw)]))).toMatch(/SCHEMA/);
    for (const time of [open + 0.5, null, "123"]) {
      const bad = { ...payload(), chart: { ...payload().chart, result: [{ ...payload().chart.result[0], timestamp: [time, open + 300] }] } };
      expect(buildPaeYahooReplay(request, [snapshot(bad)]).history).toBeNull();
    }
    const badQuote = payload();
    Object.assign(badQuote.chart.result[0].indicators.quote[0], { open: ["100", 100] });
    expect(reasons(buildPaeYahooReplay(request, [snapshot(badQuote)]))).toMatch(/SCHEMA/);
  });

  it("checks exact response hash, symbol, fixed endpoint and query parameters", () => {
    const snap = snapshot();
    for (const changed of [
      { responseSha256: "0".repeat(64) }, { symbol: "TD.TO" },
      { endpoint: snap.endpoint.replace("query1.finance.yahoo.com", "example.com") },
      { endpoint: snap.endpoint.replace("RY.TO", "TD.TO") },
      { endpoint: snap.endpoint.replace("interval=5m", "interval=1d") },
      { endpoint: snap.endpoint.replace("includePrePost=false", "includePrePost=true") },
      { endpoint: `${snap.endpoint}&period2=${request.asOf}` },
      { endpoint: `${snap.endpoint}&range=1mo` },
      { endpoint: snap.endpoint.replace(`period2=${request.asOf}`, `period2=${request.asOf + 1}`) },
    ]) {
      const report = buildPaeYahooReplay(request, [{ ...snap, ...changed }]);
      expect(report.history).toBeNull();
      expect(report.exclusions.length).toBeGreaterThan(0);
    }
    expect(buildPaeYahooReplay(request, [{ ...snap, endpoint: snap.endpoint.replace("query1", "query2") }]).history).not.toBeNull();
  });

  it.each([
    { symbols: [] }, { symbols: ["RY.TO", "RY.TO"] }, { symbols: ["RY"] },
    { symbols: ["ABC^D.TO"] }, { symbols: [`${"A".repeat(62)}.TO`] },
    { asOf: request.asOf + 0.5 }, { asOf: 1 },
    { symbols: Array.from({ length: 21 }, (_, i) => `A${i}.TO`) },
    { days: 0 }, { days: 61 }, { days: 1.5 }, { mode: "LIVE" },
    { asOf: NaN }, { asOf: 1e20 }, { asOf: epoch("2099-01-01T00:00:00Z") },
    { reconstructionDelaySeconds: -1 }, { reconstructionDelaySeconds: 3601 },
  ])("rejects invalid request %j", (change) => {
    expect(() => buildPaeYahooReplay({ ...request, ...change } as PaeYahooRequest, [])).toThrow();
  });

  it("reports missing snapshots, empty results, empty candles and Yahoo errors rather than success with lost data", () => {
    for (const snaps of [[], [snapshot({ chart: { error: null, result: [] } })], [snapshot(payload([]))],
      [snapshot({ chart: { error: { code: "Not Found" }, result: null } })]]) {
      const report = buildPaeYahooReplay(request, snaps);
      expect(report.history).toBeNull();
      expect(report.replay).toBeNull();
      expect(report.exclusions.length).toBeGreaterThan(0);
    }
  });

  it("logs every expected session missing its 9:30 opening without substituting a later bar", () => {
    const report = buildPaeYahooReplay(request, [snapshot(payload([open + 300]))]);
    expect(report.history).toBeNull();
    const missing = report.exclusions.filter((e) => e.reason === "MISSING_OPENING_BAR");
    expect(missing.map((e) => e.sessionDate)).toEqual(["2026-03-06", "2026-03-09", "2026-03-10"]);
  });

  it("replays the current session's completed-bar prefix and excludes the active candle", () => {
    const midday = { ...request, days: 1, asOf: open + 601 };
    const raw = payload([open, open + 300, open + 600]);
    const report = buildPaeYahooReplay(midday, [snapshot(raw, midday)]);

    expect(report.history).not.toBeNull();
    expect(report.warnings.some((warning) => warning.includes("CURRENT_SESSION_PREFIX_ONLY"))).toBe(true);
    expect(report.exclusions).toContainEqual(expect.objectContaining({ rowIndex: 2, reason: "INCOMPLETE_BAR" }));
    const data = adaptPaeHistory(report.history, midday.asOf);
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0].bars.map((bar) => bar.endTime)).toEqual([open + 300, open + 600]);
    expect(data.sessions[0].audit.completeThroughAsOf).toBe(true);
    expect(data.sessions[0].audit.fullSessionObserved).toBe(false);
    expect(report.replay?.sessions[0].results.DELAYED?.status).toBe("WAITING_FOR_PRESSURE");
  });

  it("retains malformed and nonregular candles with row diagnostics", () => {
    const report = buildPaeYahooReplay(request, [snapshot(payload([open - 300, open, open + 23400, epoch("2026-03-08T13:30:00Z")]))]);
    expect(report.exclusions.filter((e) => e.rowIndex !== null)).toHaveLength(3);
    expect(adaptPaeHistory(report.history).sessions[0].bars).toHaveLength(1);
  });

  it("excludes null rows as gaps, but retains zero volume, invalid OHLC, duplicate, unaligned and out-of-order rows for audit", () => {
    const raw = payload([open, open + 600, open + 300, open + 300, open + 901, open + 1200]);
    Object.assign(raw.chart.result[0].indicators.quote[0], { volume: [1000, 0, 1000, 1000, 1000, null], high: [101, 90, 101, 101, 101, 101] });
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    const data = adaptPaeHistory(report.history, request.asOf);
    expect(data.sessions[0].bars.map((bar) => bar.endTime)).toEqual([open + 300, open + 900, open + 600, open + 600, open + 1201]);
    expect(report.exclusions).toContainEqual(expect.objectContaining({ rowIndex: 5, reason: "NULL_OHLCV" }));
    expect(data.sessions[0].audit.issues.map((i) => i.code)).toEqual(expect.arrayContaining(["INVALID_OHLCV", "DUPLICATE_BAR", "OUT_OF_ORDER_BAR", "MISALIGNED_BAR", "MISSING_BAR"]));
  });

  it.each(["array", "regular"])("cross-checks %s nested trading periods and omits conflicting sessions", (shape) => {
    const raw = payload();
    raw.chart.result[0].meta.tradingPeriods[0][0].end -= 300;
    if (shape === "regular") Object.assign(raw.chart.result[0].meta, { tradingPeriods: { regular: raw.chart.result[0].meta.tradingPeriods, pre: [], post: [] } });
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    expect(report.history).toBeNull();
    expect(reasons(report)).toMatch(/TRADING_PERIOD_CONFLICT/);
    const valid = payload();
    if (shape === "regular") Object.assign(valid.chart.result[0].meta, { tradingPeriods: { regular: valid.chart.result[0].meta.tradingPeriods } });
    expect(buildPaeYahooReplay(request, [snapshot(valid)]).history).not.toBeNull();
  });

  it("uses modeled DST and early-close bounds, never the final available bar", () => {
    for (const [date, start, close] of [
      ["2026-03-06", "2026-03-06T14:30:00Z", "2026-03-06T21:00:00Z"],
      ["2026-03-09", "2026-03-09T13:30:00Z", "2026-03-09T20:00:00Z"],
      ["2025-12-24", "2025-12-24T14:30:00Z", "2025-12-24T18:00:00Z"],
    ]) {
      const req = { ...request, days: 1, asOf: epoch(close) + 1 };
      const raw = payload([epoch(start)]);
      Object.assign(raw.chart.result[0].meta, { tradingPeriods: [[{ start: epoch(start), end: epoch(close) }]] });
      const report = buildPaeYahooReplay(req, [snapshot(raw, req)]);
      expect(adaptPaeHistory(report.history).sessions[0].session).toMatchObject({ sessionDate: date, openTime: epoch(start), closeTime: epoch(close) });
      expect(report.replay?.sessions[0].audit.fullSessionObserved).toBe(false);
    }
  });

  it("declares exactly 20 modeled prior dates, including absent history so B remains unavailable", () => {
    const data = adaptPaeHistory(buildPaeYahooReplay(request, [snapshot()]).history, request.asOf);
    const entry = data.sessions[0];
    expect(entry.priorSessionDates).toHaveLength(20);
    expect(entry.priorSessionDates?.at(-1)).toBe("2026-03-09");
    expect(entry.priorSessionDates).not.toContain("2026-02-16");
    for (const date of entry.priorSessionDates!) expect(getXtseSession(new Date(`${date}T17:00:00Z`)).isMarketDay).toBe(true);
    expect(getPaeVolumeBaseline({ session: entry.session, bar: entry.bars[0], decisionTime: open + 301,
      priorSessionDates: entry.priorSessionDates!, history: data.sessions })).toMatchObject({ status: "UNAVAILABLE", reason: "HISTORY_SESSION_MISSING" });
  });

  it("rejects snapshots preceding asOf or in the future and warns on later corrected snapshots", () => {
    for (const fetchedAt of [request.asOf - 1, NaN, epoch("2099-01-01T00:00:00Z")]) {
      const report = buildPaeYahooReplay(request, [{ ...snapshot(), fetchedAt }]);
      expect(report.history).toBeNull();
      expect(reasons(report)).toMatch(/SNAPSHOT_TIME/);
    }
    expect(buildPaeYahooReplay(request, [snapshot()]).warnings.join(" ")).toMatch(/NOT_POINT_IN_TIME/);
  });

  it("does not replace the first null opening row with a duplicate correction", () => {
    const raw = payload([open, open, open + 300]);
    Object.assign(raw.chart.result[0].indicators.quote[0], { low: [null, 99, 99] });
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    expect(report.history).toBeNull();
    expect(reasons(report)).toMatch(/NULL_OHLCV/);
    expect(reasons(report)).toMatch(/MISSING_OPENING_BAR/);
  });

  it("retains finite invalid OHLC and zero volume at the opening for audit when its open is positive", () => {
    const raw = payload();
    raw.chart.result[0].indicators.quote[0].volume[0] = 0;
    raw.chart.result[0].indicators.quote[0].high[0] = 90;
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    expect(report.replay?.sessions[0].audit.issues).toContainEqual(expect.objectContaining({ barIndex: 0, code: "INVALID_OHLCV" }));
  });

  it.each([0, -1])("reports first opening %s as observed corruption at its original row without substitution", (price) => {
    const raw = payload([open - 300, open + 300, open, open]);
    raw.chart.result[0].indicators.quote[0].open[2] = price;
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    expect(report.history).toBeNull();
    expect(report.replay).toBeNull();
    expect(report.exclusions).toContainEqual({ symbol: "RY.TO", sessionDate: "2026-03-10",
      rowIndex: 2, timestamp: open, reason: "INVALID_OPENING_BAR" });
    expect(report.exclusions).not.toContainEqual(expect.objectContaining({ sessionDate: "2026-03-10", reason: "MISSING_OPENING_BAR" }));
  });

  it.each([0, -1])("returns CLI exit 2 with a real adapter report for first opening %s", async (price) => {
    const raw = payload([open - 300, open + 300, open, open]);
    raw.chart.result[0].indicators.quote[0].open[2] = price;
    const result = await runPaeYahooCli(["--symbols=RY.TO", "--days=5"], {
      clock: () => request.asOf * 1000,
      fetchSnapshots: async (req) => [snapshot(raw, req)],
      buildReplay: buildPaeYahooReplay,
    });
    expect(result.code).toBe(2);
    const report = JSON.parse(result.stdout);
    expect(report.history).toBeNull();
    expect(report.replay).toBeNull();
    expect(report.exclusions).toContainEqual({ symbol: "RY.TO", sessionDate: "2026-03-10",
      rowIndex: 2, timestamp: open, reason: "INVALID_OPENING_BAR" });
    expect(result.stderr).toMatch(/data corruption or row malformation/);
  });

  it("keeps genuinely missing openings as missing data with CLI exit 0", async () => {
    const result = await runPaeYahooCli(["--symbols=RY.TO", "--days=5"], {
      clock: () => request.asOf * 1000,
      fetchSnapshots: async (req) => [snapshot(payload([open + 300]), req)],
      buildReplay: buildPaeYahooReplay,
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).exclusions).toContainEqual(expect.objectContaining({ sessionDate: "2026-03-10", reason: "MISSING_OPENING_BAR" }));
  });

  it("warns when trading periods are absent, and fails malformed periods closed", () => {
    const raw = payload();
    const { tradingPeriods: _periods, ...meta } = raw.chart.result[0].meta;
    Object.assign(raw.chart.result[0], { meta });
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    expect(report.history).not.toBeNull();
    expect(report.warnings.join(" ")).toMatch(/TRADING_PERIODS_UNAVAILABLE/);
    Object.assign(raw.chart.result[0].meta, { tradingPeriods: { regular: [[{ start: open, end: "bad" }]] } });
    expect(buildPaeYahooReplay(request, [snapshot(raw)]).history).toBeNull();
  });

  it("includes every accepted session as warmup and does not choose available dates to replace a missing day", () => {
    const priorOpen = epoch("2026-03-06T14:30:00Z");
    const raw = payload([priorOpen, open]);
    Object.assign(raw.chart.result[0].meta, { tradingPeriods: [[{ start: priorOpen, end: priorOpen + 23400 }], [{ start: open, end: open + 23400 }]] });
    const report = buildPaeYahooReplay(request, [snapshot(raw)]);
    const data = adaptPaeHistory(report.history);
    expect(report.replay?.sessions).toHaveLength(2);
    expect(data.sessions[1].priorSessionDates?.at(-1)).toBe("2026-03-09");
    expect(report.exclusions).toContainEqual(expect.objectContaining({ sessionDate: "2026-03-09", reason: "MISSING_OPENING_BAR" }));
  });

  it("filters partial-range sessions and incomplete candles without inferring a close", () => {
    const req = { ...request, days: 1, asOf: open + 23400 };
    const atClose = buildPaeYahooReplay(req, [snapshot(payload(), req)]);
    expect(atClose.history).not.toBeNull();
    expect(adaptPaeHistory(atClose.history, req.asOf).sessions[0].audit.fullSessionObserved).toBe(false);
    const partial = { ...request, days: 1, asOf: epoch("2026-03-11T14:00:00Z") };
    const report = buildPaeYahooReplay(partial, [snapshot(payload(), partial)]);
    expect(report.history).toBeNull();
    expect(reasons(report)).toMatch(/SESSION_OUTSIDE_REQUEST_RANGE/);
    const tooLate = payload([open, open + 23399]);
    const completed = buildPaeYahooReplay(request, [snapshot(tooLate)]);
    expect(completed.exclusions).toContainEqual(expect.objectContaining({ rowIndex: 1, reason: "NONREGULAR_OR_AFTER_CLOSE_ROW" }));
  });

  it("requires the canonical encoded symbol path for a shared-validator-valid symbol", () => {
    const req = { ...request, symbols: ["ABC-D.TO"] };
    const raw = payload();
    raw.chart.result[0].meta.symbol = req.symbols[0];
    const snap = { ...snapshot(raw, req), symbol: req.symbols[0] };
    snap.endpoint = snap.endpoint.replace("RY.TO", encodeURIComponent(snap.symbol));
    expect(buildPaeYahooReplay(req, [snap]).history).not.toBeNull();
    expect(buildPaeYahooReplay(req, [{ ...snap, endpoint: snap.endpoint.replace("ABC-D.TO", "ABC-D%2ETO") }]).history).toBeNull();
  });

  it("fails duplicate snapshots closed rather than choosing a correction or merging rows", () => {
    const report = buildPaeYahooReplay(request, [snapshot(), snapshot()]);
    expect(report.history).toBeNull();
    expect(reasons(report)).toMatch(/DUPLICATE_SNAPSHOT/);
  });
});
