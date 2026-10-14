import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { resolve } from "node:path";

vi.mock("node:fs", async importOriginal => ({ ...await importOriginal<typeof import("node:fs")>() }));
vi.mock("@/lib/db", () => { throw new Error("Forbidden DB import"); });
vi.mock("@/lib/market-data/market-data-service", () => { throw new Error("Forbidden service import"); });
vi.mock("@/lib/market-data/yahoo-finance", () => { throw new Error("Forbidden provider import"); });

import type { Bar } from "../../market-data/types";
import { DEFAULT_TRADING_PROFILE_V2 } from "../trading-profile";
import { replaySession } from "../v2-replay-data-contracts";
import { getXtseSession } from "../xtse-calendar";
import { auditV2CalibrationDateCoverage, DATE_COVERAGE_CLASSIFICATION, type DateCoverageInput, type DateCoverageStream } from "../v2-calibration-date-coverage";
import { dateCoverageMain, runV2CalibrationDateCoverageAudit } from "../../../scripts/audit-v2-calibration-date-coverage";

const profile = DEFAULT_TRADING_PROFILE_V2;
const dates = ["2026-08-24", "2026-08-25"];
function bar(time: number): Bar { return { time, open: 10, high: 11, low: 9, close: 10, volume: 100 }; }
function grid(date: string): Bar[] {
  const session = replaySession(date, profile), bars: Bar[] = [];
  for (let time = session.openAt!.getTime() / 1000; time < session.closeAt!.getTime() / 1000; time += 300) bars.push(bar(time));
  return bars;
}
function dailyHistory(last: string): Bar[] {
  const result: Bar[] = [];
  for (let ms = Date.parse(`${last}T16:00:00Z`) - 200 * 86400000; ms < Date.parse(`${last}T16:00:00Z`); ms += 86400000) {
    const session = getXtseSession(new Date(ms));
    if (session.isMarketDay) result.push(bar(session.openAt!.getTime() / 1000));
  }
  return result;
}
function fixture(scheduled = dates, symbols = ["ABC.TO", "DEF.TO"]): DateCoverageInput {
  const streams: DateCoverageStream[] = [];
  for (const symbol of [...symbols, "XIU.TO"]) for (const daily of [false, true]) {
    const role = `${symbol === "XIU.TO" ? "benchmark" : "symbol"}${daily ? "Daily" : "Intraday"}` as DateCoverageStream["role"];
    const interval = daily ? "1d" : "5m";
    streams.push({ symbol, role, interval, error: null, response: { bars: daily ? dailyHistory(scheduled.at(-1)!) : scheduled.flatMap(grid), meta: { symbol, interval, currency: "CAD", exchange: "TOR" } } });
  }
  return { dates: [...scheduled], symbols: [...symbols], benchmarkSymbol: "XIU.TO", profileV2: profile, streams };
}
function payload(input: DateCoverageInput, role: DateCoverageStream["role"] = "symbolIntraday", symbol = input.symbols[0]) {
  return input.streams.find(stream => stream.symbol === symbol && stream.role === role)!.response as { bars: Bar[]; meta: Record<string, string> };
}
function firstRow(input: DateCoverageInput) { return auditV2CalibrationDateCoverage(input).symbolCoverage[0]; }
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

describe("date-local diagnostic with real validators and forbidden I/O import traps", () => {
  it("reports full coverage but never replay/sweep authorization", () => {
    const report = auditV2CalibrationDateCoverage(fixture());
    expect(report).toMatchObject({ classification: DATE_COVERAGE_CLASSIFICATION, fullWindowComplete: true, sweepAllowed: false, replayAllowed: false, scheduledDates: dates, eligibleDates: dates, excludedDates: [] });
    expect(report.symbolCoverage).toHaveLength(4);
    expect(report.benchmarkCoverage).toHaveLength(2);
    expect(report.symbolCoverage[0].intraday.expectedBarCount).toBe(78);
    expect(report.symbolCoverage[0].daily.expectedBarCount).toBe(20);
    expect(report.benchmarkCoverage[0].daily.expectedBarCount).toBe(50);
  });
  it("localizes a raw null OHLCV row/gap and preserves the good other date", () => {
    const input = fixture(), raw = payload(input).bars;
    (raw[12] as unknown as Record<string, unknown>).close = null;
    raw.splice(30, 1);
    input.streams[0].validationError = "Malformed response: finite candle objects required";
    const before = structuredClone(input), report = auditV2CalibrationDateCoverage(input);
    expect(report.eligibleDates).toEqual([dates[1]]);
    expect(report.symbolCoverage[0].intraday).toMatchObject({ diagnosticValidationErrorReevaluated: true, invalidTimes: [{ time: raw[12].time, fields: ["close"] }], globalFailures: [] });
    expect(report.symbolCoverage[0].intraday.missingTimes).toHaveLength(1);
    expect(report.symbolCoverage[2].complete).toBe(true);
    expect(input).toEqual(before);
  });
  it.each([0, 30, 77])("rejects missing start/middle/end index %s", index => {
    const input = fixture(), removed = payload(input).bars.splice(index, 1)[0];
    expect(firstRow(input).intraday.missingTimes).toEqual([removed.time]);
    expect(auditV2CalibrationDateCoverage(input).eligibleDates).toEqual([dates[1]]);
  });
  it.each(["open", "high", "low", "close", "volume"])("localizes malformed %s", field => {
    const input = fixture();
    (payload(input).bars[0] as unknown as Record<string, unknown>)[field] = null;
    const report = auditV2CalibrationDateCoverage(input);
    expect(report.eligibleDates).toEqual([dates[1]]);
    expect(report.symbolCoverage[0].intraday.invalidTimes[0].fields).toContain(field);
  });
  it.each([{ high: 8 }, { low: 12 }, { volume: -1 }, { open: 0 }])("uses actual OHLCV constraints %j", patch => {
    const input = fixture(); Object.assign(payload(input).bars[0], patch);
    expect(firstRow(input).intraday.failures).toContain("INVALID_OHLCV");
  });
  it.each(["duplicate", "out-of-order", "unclassifiable", "null-row", "infinite", "zero", "overflow"])("fails entire affected intraday stream for %s", kind => {
    const input = fixture(), bars = payload(input).bars;
    if (kind === "duplicate") bars.splice(1, 0, { ...bars[0] });
    if (kind === "out-of-order") [bars[0], bars[1]] = [bars[1], bars[0]];
    if (kind === "unclassifiable") (bars[0] as unknown as Record<string, unknown>).time = "wrong";
    if (kind === "null-row") bars.push(null as unknown as Bar);
    if (kind === "infinite") bars[0].time = Infinity;
    if (kind === "zero") bars[0].time = 0;
    if (kind === "overflow") bars[0].time = 1e20;
    const report = auditV2CalibrationDateCoverage(input);
    expect(report.eligibleDates).toEqual([]);
    expect(report.symbolCoverage.filter(row => row.symbol === "ABC.TO").every(row => row.intraday.globalFailures.length > 0)).toBe(true);
    expect(report.symbolCoverage.filter(row => row.symbol === "DEF.TO").every(row => row.complete)).toBe(true);
  });
  it("records misalignment and extra within-session times without sorting or imputation", () => {
    const input = fixture(), bars = payload(input).bars;
    bars[5].time += 1;
    bars.splice(8, 0, bar(bars[7].time + 60));
    const evidence = firstRow(input).intraday;
    expect(evidence.unexpectedTimes).toEqual([bars[5].time, bars[8].time]);
    expect(evidence.missingTimes).toHaveLength(1);
    expect(evidence.globalFailures).toEqual([]);
  });
  it("retains out-of-session rows without using them to fill the grid", () => {
    const input = fixture(), bars = payload(input).bars;
    const time = bars[0].time;
    bars.shift(); bars.unshift(bar(time - 300));
    expect(firstRow(input).intraday.missingTimes).toEqual([time]);
    expect(firstRow(input).intraday.retainedOutsideWindowCount).toBeGreaterThan(0);
  });
  it.each(["symbol", "currency", "exchange", "interval"])("rejects metadata %s", key => {
    const input = fixture(); payload(input).meta[key] = "wrong";
    expect(firstRow(input).intraday.globalFailures).toContain("INVALID_METADATA");
    expect(auditV2CalibrationDateCoverage(input).eligibleDates).toEqual([]);
  });
  it.each(["TOR", "TSX", "XTSE"])("accepts actual CAD %s metadata", exchange => {
    const input = fixture(); payload(input).meta.exchange = exchange;
    expect(firstRow(input).complete).toBe(true);
  });
  it("never bypasses provider errors or missing raw arrays", () => {
    const input = fixture(); input.streams[0].error = "Provider failed"; input.streams[0].validationError = "bad";
    expect(firstRow(input).intraday).toMatchObject({ diagnosticValidationErrorReevaluated: false, globalFailures: ["PROVIDER_ERROR"] });
    input.streams[0].error = null; input.streams[0].response = { bars: null };
    expect(firstRow(input).intraday.globalFailures).toContain("MISSING_RAW_BARS_ARRAY");
  });
  it.each(["stale", "gap", "weekend", "duplicate", "out-of-order", "null-ohlcv"])("requires exact preceding daily sessions: %s", kind => {
    const input = fixture(), bars = payload(input, "symbolDaily").bars;
    const end = bars.findIndex(b => b.time === grid(dates[0])[0].time), last = end - 1;
    if (kind === "stale") bars.splice(last, 1);
    if (kind === "gap") bars.splice(last - 5, 1);
    if (kind === "weekend") bars.splice(last - 3, 0, bar(Date.parse("2026-08-16T13:30:00Z") / 1000));
    if (kind === "duplicate") bars.splice(last, 0, { ...bars[last] });
    if (kind === "out-of-order") [bars[last], bars[last - 1]] = [bars[last - 1], bars[last]];
    if (kind === "null-ohlcv") (bars[last] as unknown as Record<string, unknown>).volume = null;
    expect(firstRow(input).daily.complete).toBe(false);
  });
  it("daily oldest required OHLCV is date-local; earlier/current/future values and order are irrelevant", () => {
    const input = fixture(), bars = payload(input, "symbolDaily").bars;
    const before = firstRow(input).daily.expectedSessionDates;
    const oldest = bars.find(b => getXtseSession(new Date(b.time * 1000)).sessionDate === before[0])!;
    (oldest as unknown as Record<string, unknown>).close = null;
    expect(auditV2CalibrationDateCoverage(input).eligibleDates).toEqual([dates[1]]);
    const clean = fixture(), history = payload(clean, "symbolDaily").bars;
    const cutoff = firstRow(clean).daily.expectedSessionDates[0];
    const outside = history.filter(b => getXtseSession(new Date(b.time * 1000)).sessionDate < cutoff);
    outside.forEach(b => { b.close = NaN; });
    // Duplicate/order changes to ignored rows must not change date eligibility.
    history.unshift({ ...outside[0] });
    history.push({ ...grid(dates[0])[0], close: NaN }, { ...grid("2026-08-26")[0], close: NaN });
    expect(firstRow(clean).complete).toBe(true);
  });
  it("unclassifiable daily timestamps fail globally even outside the trailing window", () => {
    const input = fixture(); payload(input, "symbolDaily").bars[0].time = NaN;
    expect(auditV2CalibrationDateCoverage(input).eligibleDates).toEqual([]);
    expect(firstRow(input).daily.globalFailures).toContain("UNCLASSIFIABLE_TIME");
  });
  it("benchmark needs max(required, emaLong) prior sessions", () => {
    const input = fixture(); payload(input, "benchmarkDaily", "XIU.TO").bars = payload(input, "benchmarkDaily", "XIU.TO").bars.slice(-21);
    const report = auditV2CalibrationDateCoverage(input);
    expect(report.symbolCoverage.every(row => row.complete)).toBe(true);
    expect(report.benchmarkCoverage.every(row => !row.complete)).toBe(true);
    expect(report.eligibleDates).toEqual([]);
  });
  it("uses early-close actual XTSE grid", () => {
    const input = fixture(["2026-12-24"]), report = auditV2CalibrationDateCoverage(input);
    expect(report.fullWindowComplete).toBe(true);
    expect(report.symbolCoverage[0].intraday.expectedBarCount).toBe(42);
    payload(input).bars.pop();
    expect(firstRow(input).intraday.missingTimes).toHaveLength(1);
  });
  it.each(["2026-08-23", "2026-08-03", "2026-02-30", "invalid"])("rejects non-session/invalid date %s", date => {
    expect(() => auditV2CalibrationDateCoverage({ ...fixture(), dates: [date] })).toThrow();
  });
  it.each(["dates", "symbols", "streams"])("rejects duplicate input %s", key => {
    const input = fixture();
    if (key === "dates") input.dates.push(input.dates[0]);
    if (key === "symbols") input.symbols.push(input.symbols[0]);
    if (key === "streams") input.streams.push(input.streams[0]);
    expect(() => auditV2CalibrationDateCoverage(input)).toThrow(/duplicate/i);
  });
  it("keeps the same fixed symbols for every scheduled date including missing streams", () => {
    const input = fixture(); input.streams.shift();
    const report = auditV2CalibrationDateCoverage(input);
    for (const date of dates) expect(report.symbolCoverage.filter(row => row.date === date).map(row => row.symbol)).toEqual(input.symbols);
    expect(report.excludedDates).toHaveLength(2);
  });
  it("does not mutate frozen inputs and is invariant to declaration/stream order", () => {
    const input = freeze(fixture()), report = auditV2CalibrationDateCoverage(input);
    const reversed = auditV2CalibrationDateCoverage({ ...input, dates: [...input.dates].reverse(), symbols: [...input.symbols].reverse(), streams: [...input.streams].reverse() });
    expect(reversed.fullWindowComplete).toBe(report.fullWindowComplete);
    expect([...reversed.eligibleDates].sort()).toEqual([...report.eligibleDates].sort());
    expect(reversed.symbolCoverage).toEqual([...report.symbolCoverage].reverse());
  });
});

// Synthetic workflow: all JSON reads/writes in memory, mkdir mocked. Never audits real archives.
function workflow() {
  const root = resolve(__dirname, "../../../../.."), output = resolve(root, "date-coverage-synthetic-test-output");
  const files = new Map<string, Buffer>(), writes = new Map<string, string>(), events: string[] = [];
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const put = (file: string, value: unknown) => { const bytes = Buffer.from(JSON.stringify(value)); files.set(resolve(root, file), bytes); return sha(bytes); };
  const scheduled: string[] = [];
  for (let ms = Date.parse("2026-08-24T16:00:00Z"); ms <= Date.parse("2026-10-06T16:00:00Z"); ms += 86400000) {
    const session = getXtseSession(new Date(ms)); if (session.isMarketDay) scheduled.push(session.sessionDate);
  }
  const input = fixture(scheduled, Array.from({ length: 20 }, (_, i) => `S${i}.TO`));
  const archive = "tmp-v2-calibration-development-data", sample = "tmp-v2-calibration-prior-liquidity-sample";
  const originalArtifacts: Record<string, string> = {};
  const requests = input.streams.map((stream, i) => ({ id: `request-${i}`, role: stream.role, symbol: stream.symbol, interval: stream.interval, period1: 1, period2: 2 }));
  input.streams.forEach((stream, i) => {
    // Deliberately incomplete one date; successful workflow must still have exit semantics 0.
    if (i === 0) payload(input, "symbolIntraday", input.symbols[0]).bars.shift();
    originalArtifacts[`request-${i}.json`] = put(`${archive}/request-${i}.json`, { request: requests[i], response: stream.response, error: null, validationError: "Original conservative rejection", responseSha256: "original-response-hash", timestampsSha256: "original-time-hash", retrievalTimesSha256: "original-retrieval-hash" });
  });
  const baseline = { ...profile, profileId: "cmtx2b6tj0003f0v8up0qbea4", profileVersionId: "v39-research-fixed-2r", quality: { ...profile.quality, minScoreSupportive: 75, minScoreNeutral: 80, minStopBps: 50, minRewardRisk: 2, noEntriesHostile: true }, scanners: { ...profile.scanners, regime: { ...profile.scanners.regime, minBarsForClassification: 20 } } };
  originalArtifacts["base-profile.json"] = put(`${archive}/base-profile.json`, { profile: baseline });
  const protocol = { dates: scheduled, symbols: input.symbols, benchmarkSymbol: "XIU.TO", requests, baseProfileSha256: originalArtifacts["base-profile.json"], baseProfileFile: "original-profile" };
  originalArtifacts["protocol.json"] = put(`${archive}/protocol.json`, protocol);
  const originalManifest = put(`${archive}/manifest.json`, { artifactSha256: originalArtifacts });
  const sampleArtifacts: Record<string, string> = {};
  sampleArtifacts["selection.json"] = put(`${sample}/selection.json`, { status: "SELECTED", selectedSymbols: input.symbols });
  sampleArtifacts["declaration.json"] = put(`${sample}/declaration.json`, { originalManifestSha256: originalManifest, originalProtocolSha256: originalArtifacts["protocol.json"] });
  sampleArtifacts["sample-protocol.json"] = put(`${sample}/sample-protocol.json`, { ...protocol, originalManifestSha256: originalManifest, sampleSelection: { status: "SELECTED", selectionSha256: sampleArtifacts["selection.json"], declarationSha256: sampleArtifacts["declaration.json"] } });
  const sampleManifest = put(`${sample}/manifest.json`, { status: "COMPLETE", selectionStatus: "SELECTED", originalManifestSha256: originalManifest, artifactSha256: sampleArtifacts });
  const pins = { originalManifest, sampleManifest, originalProtocol: originalArtifacts["protocol.json"] };
  const io = {
    read(path: string): Buffer { events.push(`read:${path}`); return files.get(path) ?? fs.readFileSync(path); },
    write(path: string, bytes: string) { events.push(`write:${path}`); if (writes.has(path)) throw new Error("exclusive write"); writes.set(path, bytes); },
  };
  return { root, output, files, writes, events, pins, io };
}

describe("offline CLI/workflow safety (synthetic only)", () => {
  it("help does not read files, write, fetch or import providers", async () => {
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => { throw new Error("Forbidden help read"); });
    const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => { throw new Error("Forbidden help write"); });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try { expect(await dateCoverageMain(["--help"])).toBe(0); expect(read).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled(); expect(log).toHaveBeenCalledWith(expect.stringContaining("Offline")); }
    finally { vi.restoreAllMocks(); }
  });
  it("requires output and rejects unknown flags", async () => {
    await expect(dateCoverageMain([])).rejects.toThrow(/Usage/);
    await expect(dateCoverageMain(["--replay"])).rejects.toThrow();
  });
  it("freezes declaration before exactly 42 stream reads, retains 620+31 rows, hashes outputs", async () => {
    const w = workflow(), mkdir = vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined);
    try {
      const result = await runV2CalibrationDateCoverageAudit(w, w.io);
      expect(mkdir).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ fullWindowComplete: false, replayAllowed: false, sweepAllowed: false, scheduledDateCount: 31, excludedDateCount: 1, eligibleDateCount: 30 });
      const declarationIndex = w.events.indexOf(`write:${w.output}/declaration.json`);
      const streamReads = w.events.filter(event => /read:.*\/request-\d+\.json$/.test(event));
      expect(streamReads).toHaveLength(42);
      expect(streamReads.every(event => w.events.indexOf(event) > declarationIndex)).toBe(true);
      const report = JSON.parse(w.writes.get(`${w.output}/report.json`)!);
      expect(report.symbolCoverage).toHaveLength(620); expect(report.benchmarkCoverage).toHaveLength(31);
      expect(report.streamReferences[0].responseSha256).toBe("original-response-hash");
      const manifest = JSON.parse(w.writes.get(`${w.output}/manifest.json`)!);
      expect(Object.keys(manifest.artifactSha256)).toEqual(["declaration.json", "report.json"]);
      for (const [file, expected] of Object.entries(manifest.artifactSha256)) expect(createHash("sha256").update(w.writes.get(`${w.output}/${file}`)!).digest("hex")).toBe(expected);
      expect(w.events.some(event => event.includes("coverage.json"))).toBe(false);
    } finally { vi.restoreAllMocks(); }
  });
  it("source drift excludes every date without authorization", async () => {
    const w = workflow(); vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined);
    const read = w.io.read;
    w.io.read = path => {
      const bytes = read(path);
      return w.writes.size > 0 && path.endsWith("v2-calibration-date-coverage.ts") ? Buffer.concat([bytes, Buffer.from("drift")]) : bytes;
    };
    try {
      const result = await runV2CalibrationDateCoverageAudit(w, w.io);
      expect(result).toMatchObject({ sourceDriftDetected: true, eligibleDateCount: 0, excludedDateCount: 31, fullWindowComplete: false, sweepAllowed: false, replayAllowed: false });
      const report = JSON.parse(w.writes.get(`${w.output}/report.json`)!);
      expect(report.symbolCoverage.every((row: { complete: boolean }) => !row.complete)).toBe(true);
    } finally { vi.restoreAllMocks(); }
  });
  it("rejects changed input bytes before any diagnostic write", async () => {
    const w = workflow(); w.files.set(resolve(w.root, "tmp-v2-calibration-prior-liquidity-sample/selection.json"), Buffer.from("{}"));
    await expect(runV2CalibrationDateCoverageAudit(w, w.io)).rejects.toThrow(/Hash mismatch/);
    expect(w.writes.size).toBe(0);
  });
  it("rejects symlink root ancestors before any input read", async () => {
    const w = workflow(), lstat = fs.lstatSync;
    vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike) => path === w.root ? { isSymbolicLink: () => true } : lstat(path)) as typeof fs.lstatSync);
    try {
      await expect(runV2CalibrationDateCoverageAudit(w, w.io)).rejects.toThrow(/Symlink root ancestor/);
      expect(w.events).toEqual([]);
    } finally { vi.restoreAllMocks(); }
  });
  it("rejects dangling symlink output without mkdir or writes", async () => {
    const w = workflow(), lstat = fs.lstatSync;
    vi.spyOn(fs, "lstatSync").mockImplementation(((path: fs.PathLike) => path === w.output ? { isSymbolicLink: () => true } : lstat(path)) as typeof fs.lstatSync);
    const mkdir = vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined);
    try {
      await expect(runV2CalibrationDateCoverageAudit(w, w.io)).rejects.toThrow(/Output already exists/);
      expect(mkdir).not.toHaveBeenCalled(); expect(w.writes.size).toBe(0);
    } finally { vi.restoreAllMocks(); }
  });
  it("a changed stream retains declaration but never writes report/manifest", async () => {
    const w = workflow(); vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined);
    w.files.set(resolve(w.root, "tmp-v2-calibration-development-data/request-0.json"), Buffer.from("{}"));
    try {
      await expect(runV2CalibrationDateCoverageAudit(w, w.io)).rejects.toThrow(/Hash mismatch/);
      expect([...w.writes.keys()]).toEqual([`${w.output}/declaration.json`]);
      expect(JSON.parse(w.writes.get(`${w.output}/declaration.json`)!)).toMatchObject({ replayAllowed: false, sweepAllowed: false });
    } finally { vi.restoreAllMocks(); }
  });
  it("failed exclusive report write cannot leave a successful manifest", async () => {
    const w = workflow(); vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined);
    const write = w.io.write;
    w.io.write = (path, bytes) => { if (path.endsWith("report.json")) throw new Error("EEXIST exclusive report write"); write(path, bytes); };
    try {
      await expect(runV2CalibrationDateCoverageAudit(w, w.io)).rejects.toThrow(/EEXIST/);
      expect([...w.writes.keys()]).toEqual([`${w.output}/declaration.json`]);
    } finally { vi.restoreAllMocks(); }
  });
  it("rejects output archive children and existing roots without writes", async () => {
    const w = workflow();
    await expect(runV2CalibrationDateCoverageAudit({ ...w, output: resolve(w.root, "tmp-v2-calibration-development-data/child") }, w.io)).rejects.toThrow(/direct project-root/);
    await expect(runV2CalibrationDateCoverageAudit({ ...w, output: w.root }, w.io)).rejects.toThrow(/direct project-root/);
    expect(w.writes.size).toBe(0);
  });
});
