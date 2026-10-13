import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";

vi.mock("@/lib/db", () => { throw new Error("Forbidden DB import"); });
vi.mock("@/lib/market-data/market-data-service", () => { throw new Error("Forbidden service import"); });
vi.mock("@/lib/market-data/yahoo-finance", () => { throw new Error("Forbidden provider import"); });

import { DEFAULT_TRADING_PROFILE_V2 } from "../trading-profile";
import { getXtseSession } from "../xtse-calendar";
import { runV2CalibrationLiquidityArchive, type LiquidityArchiveIO } from "../v2-calibration-liquidity-archive";

const archive = "tmp-v2-calibration-development-data";
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const roots: string[] = [];
afterEach(() => { roots.forEach(root => rmSync(root, { recursive: true, force: true })); roots.length = 0; vi.clearAllMocks(); });
function fixture() {
  // Canonical roots also work on macOS, where /var is a symlink to /private/var.
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), "liquidity-fixture-")));
  roots.push(root);
  const events: string[] = [];
  const put = (file: string, value: unknown) => {
    mkdirSync(dirname(resolve(root, file)), { recursive: true });
    const bytes = JSON.stringify(value);
    writeFileSync(resolve(root, file), bytes);
    return hash(bytes);
  };
  const sourceNames = ["v2-calibration-liquidity-archive", "v2-calibration-liquidity-sample", "v2-replay-data-contracts", "chart-daily-liquidity", "chart-market-snapshot", "xtse-calendar", "trading-profile", "trading-profile-identity"];
  for (const name of sourceNames) put(`apps/web/lib/trading-engine/${name}.ts`, { syntheticSource: name });
  put("apps/web/scripts/select-v2-calibration-liquidity-sample.ts", { syntheticSource: "cli" });
  const profile = { ...DEFAULT_TRADING_PROFILE_V2, mandate: { ...DEFAULT_TRADING_PROFILE_V2.mandate, minPriceCad: 1, maxPriceCad: 50 } };
  const baseProfileSha256 = put(`${archive}/base-profile.json`, profile);
  const sessions: string[] = [];
  for (let ms = Date.parse("2026-07-01T16:00:00Z"); ms <= Date.parse("2026-10-06T16:00:00Z"); ms += 86400000) {
    const session = getXtseSession(new Date(ms));
    if (session.isMarketDay) sessions.push(session.sessionDate);
  }
  const dates = sessions.filter(date => date >= "2026-08-24");
  const prior = sessions.filter(date => date < "2026-08-24").slice(-20);
  const symbols = Array.from({ length: 96 }, (_, i) => `S${String(i).padStart(2, "0")}.TO`);
  const requests = symbols.flatMap((symbol, i) => [
    { id: `daily-${i}`, symbol, role: "symbolDaily", interval: "1d" },
    { id: `intraday-${i}`, symbol, role: "symbolIntraday", interval: "5m" },
  ]);
  const artifactSha256: Record<string, string> = { "base-profile.json": baseProfileSha256 };
  for (const request of requests) {
    artifactSha256[`${request.id}.json`] = put(`${archive}/${request.id}.json`, {
      request, error: null,
      response: request.role === "symbolDaily" ? {
        bars: prior.map(date => ({ time: Date.parse(`${date}T13:30:00Z`) / 1000, open: 10, high: 11, low: 9, close: 10, volume: 400000 })),
        meta: { symbol: request.symbol, exchange: "TOR", currency: "CAD", interval: "1d", range: "raw" },
      } : { intradayBody: "not selection input" },
    });
  }
  const coverage = {
    symbolCoverage: dates.flatMap(date => symbols.map(symbol => ({ symbol, date, complete: true, failures: [] }))),
    benchmarkCoverage: dates.map(date => ({ symbol: "XIU.TO", date, complete: true, failures: [] })),
  };
  const protocol = { symbols, dates, requests, benchmarkSymbol: "XIU.TO", baseProfileSha256,
    universe: { file: "original-universe.json", sha256: "0".repeat(64) }, classification: "EXPLORATORY_SELECTED_SAMPLE_DEVELOPMENT_NOT_VALIDATION" };
  const options = { root, output: "result", expectedOriginalProtocolSha256: put(`${archive}/protocol.json`, protocol), expectedOriginalManifestSha256: "" };
  const pin = () => {
    artifactSha256["coverage.json"] = put(`${archive}/coverage.json`, coverage);
    options.expectedOriginalManifestSha256 = put(`${archive}/manifest.json`, { artifactSha256 });
  };
  pin();
  const io: LiquidityArchiveIO = {
    read: path => { events.push(`read:${relative(root, path)}`); return readFileSync(path); },
    write: (path, bytes) => { events.push(`write:${relative(root, path)}`); writeFileSync(path, bytes, { flag: "wx" }); },
  };
  const output = (file: string) => JSON.parse(readFileSync(resolve(root, options.output, file), "utf8"));
  const noAuthorization = () => {
    for (const file of ["manifest.json", "coverage.json"]) {
      if (existsSync(resolve(root, options.output, file))) expect(output(file).sweepAllowed).not.toBe(true);
    }
  };
  return { root, options, io, events, coverage, protocol, artifactSha256, put, pin, output, noAuthorization };
}

describe("offline liquidity archive workflow", () => {
  it("commits declaration before daily reads, consumes all 96 before coverage/intraday, and freezes the sample first", async () => {
    const f = fixture();
    const result = await runV2CalibrationLiquidityArchive(f.options, f.io);
    expect(result.sweepAllowed).toBe(true);
    expect(result.selectedSymbols).toHaveLength(20);
    const coverageIndex = f.events.indexOf(`read:${archive}/coverage.json`);
    const beforeCoverage = f.events.slice(0, coverageIndex);
    const dailyReads = beforeCoverage.filter(event => event.startsWith(`read:${archive}/daily-`));
    expect(dailyReads).toHaveLength(96);
    expect(beforeCoverage.some(event => event.includes("intraday-"))).toBe(false);
    expect(f.events.indexOf("write:result/declaration.json")).toBeLessThan(f.events.indexOf(dailyReads[0]));
    expect(beforeCoverage).toContain("write:result/selection.json");
    expect(beforeCoverage).toContain("write:result/sample-protocol.json");
    expect(f.events.filter(event => event === `read:${archive}/coverage.json`)).toHaveLength(1);
    expect(f.events.slice(coverageIndex).some(event => event.includes("intraday-"))).toBe(true);
    const protocol = f.output("sample-protocol.json");
    expect(protocol.requests).toBeUndefined();
    expect(protocol.universe).toBeUndefined();
    expect(protocol.originalAcquisitionRequests).toEqual(f.protocol.requests);
    expect(protocol.originalUniverse.symbols).toHaveLength(96);
    expect(protocol.activeUniverse.symbols).toEqual(result.selectedSymbols);
    expect(f.output("manifest.json").sweepAllowed).toBe(true);
  });

  it.each(["manifest", "protocol", "daily", "coverage"])("rejects %s hash mismatch without authorization", async kind => {
    const f = fixture();
    const file = kind === "daily" ? "daily-0.json" : `${kind}.json`;
    writeFileSync(resolve(f.root, archive, file), "{}");
    await expect(runV2CalibrationLiquidityArchive(f.options, f.io)).rejects.toThrow();
    f.noAuthorization();
  });

  it.each(["missing-bars", "invalid-json", "wrong-request", "error"])("fails closed on malformed daily response: %s", async kind => {
    const f = fixture();
    const path = `${archive}/daily-0.json`;
    const stream = JSON.parse(readFileSync(resolve(f.root, path), "utf8"));
    if (kind === "missing-bars") stream.response.bars = {};
    if (kind === "wrong-request") stream.request.symbol = "OTHER.TO";
    if (kind === "error") stream.error = "failed";
    f.artifactSha256["daily-0.json"] = f.put(path, stream);
    if (kind === "invalid-json") {
      writeFileSync(resolve(f.root, path), "{"); f.artifactSha256["daily-0.json"] = hash("{");
    }
    f.pin();
    await expect(runV2CalibrationLiquidityArchive(f.options, f.io)).rejects.toThrow();
    expect(f.events).not.toContain(`read:${archive}/coverage.json`);
    f.noAuthorization();
  });

  it.each(["duplicate-symbol", "missing-symbol", "duplicate-benchmark", "missing-benchmark", "unknown-date", "truthy-complete", "wrong-benchmark", "null-row"])("rejects invalid coverage matrix: %s", async kind => {
    const f = fixture();
    if (kind === "duplicate-symbol") f.coverage.symbolCoverage.push({ ...f.coverage.symbolCoverage[0] });
    if (kind === "missing-symbol") f.coverage.symbolCoverage.shift();
    if (kind === "duplicate-benchmark") f.coverage.benchmarkCoverage.push({ ...f.coverage.benchmarkCoverage[0] });
    if (kind === "missing-benchmark") f.coverage.benchmarkCoverage.shift();
    if (kind === "unknown-date") f.coverage.symbolCoverage[0].date = "2099-01-01";
    if (kind === "truthy-complete") Object.assign(f.coverage.symbolCoverage[0], { complete: "true" });
    if (kind === "wrong-benchmark") f.coverage.benchmarkCoverage[0].symbol = "OTHER.TO";
    if (kind === "null-row") Object.assign(f.coverage.symbolCoverage, { 0: null });
    f.pin();
    await expect(runV2CalibrationLiquidityArchive(f.options, f.io)).rejects.toThrow();
    f.noAuthorization();
  });

  it.each(["insufficient", "failed-symbol", "failed-benchmark", "source-drift"])("never authorizes %s or replaces a selected name", async kind => {
    const f = fixture();
    if (kind === "insufficient") {
      for (let i = 19; i < 96; i++) {
        const file = `daily-${i}.json`;
        const stream = JSON.parse(readFileSync(resolve(f.root, archive, file), "utf8"));
        stream.response.bars.forEach((bar: { volume: number }) => { bar.volume = 1; });
        f.artifactSha256[file] = f.put(`${archive}/${file}`, stream);
      }
    }
    if (kind === "failed-symbol") f.coverage.symbolCoverage[0].complete = false;
    if (kind === "failed-benchmark") f.coverage.benchmarkCoverage[0].complete = false;
    if (kind === "source-drift") {
      const read = f.io.read;
      f.io.read = path => {
        if (path.endsWith(`${archive}/coverage.json`)) f.put("apps/web/lib/trading-engine/v2-calibration-liquidity-sample.ts", { changed: true });
        return read(path);
      };
    }
    f.pin();
    const result = await runV2CalibrationLiquidityArchive(f.options, f.io);
    expect(result.sweepAllowed).toBe(false);
    expect(result.selectedSymbols).toHaveLength(kind === "insufficient" ? 0 : 20);
    if (kind === "failed-symbol") expect(result.failedSymbols).toEqual(["S00.TO"]);
    if (kind === "source-drift") expect(f.output("coverage.json").sourceDriftDetected).toBe(true);
    f.noAuthorization();
  });

  it.each(["declaration.json", "selection.json", "sample-protocol.json", "coverage.json", "manifest.json"])("fails closed even when %s write throws after writing", async file => {
    const f = fixture();
    const write = f.io.write;
    f.io.write = (path, bytes) => { write(path, bytes); if (path.endsWith(`/result/${file}`)) throw new Error("Synthetic write failure"); };
    await expect(runV2CalibrationLiquidityArchive(f.options, f.io)).rejects.toThrow("Synthetic write failure");
    f.noAuthorization();
  });

  it.each(["existing", "archive-root", "research", "manifest", "protocol", "symlink-protected", "symlink-safe", "outside"])("rejects protected/existing output: %s", async kind => {
    const f = fixture();
    if (kind === "existing") mkdirSync(resolve(f.root, "result"));
    if (kind === "archive-root") f.options.output = `${archive}/new-child`;
    if (kind === "research") { mkdirSync(resolve(f.root, "tmp-research", "nested"), { recursive: true }); f.options.output = "tmp-research/nested/new-child"; }
    if (kind === "manifest" || kind === "protocol") { f.put(`safe/nested/${kind}.json`, {}); f.options.output = "safe/nested/new-child"; }
    if (kind.startsWith("symlink")) {
      mkdirSync(resolve(f.root, "safe"));
      symlinkSync(resolve(f.root, kind === "symlink-protected" ? archive : "safe"), resolve(f.root, "alias"));
      f.options.output = "alias/new-child";
    }
    if (kind === "outside") f.options.output = resolve(f.root, "../outside-new-child");
    await expect(runV2CalibrationLiquidityArchive(f.options, f.io)).rejects.toThrow();
    expect(f.events.some(event => event.startsWith("write:"))).toBe(false);
  });

  it("allows a new tmp-named output under an ordinary in-root parent", async () => {
    const f = fixture();
    mkdirSync(resolve(f.root, "experiments")); f.options.output = "experiments/tmp-new-sample";
    expect((await runV2CalibrationLiquidityArchive(f.options, f.io)).sweepAllowed).toBe(true);
  });
});
