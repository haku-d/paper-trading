import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

vi.mock("@/lib/db", () => { throw new Error("Forbidden DB import"); });
vi.mock("@/lib/market-data/market-data-service", () => { throw new Error("Forbidden service import"); });
vi.mock("@/lib/market-data/yahoo-finance", () => { throw new Error("Forbidden provider import"); });

import { DEFAULT_TRADING_PROFILE_V2 } from "../trading-profile";
import { replaySession, validateProfile } from "../v2-replay-data-contracts";
import { unwrapTradingProfileImport } from "../trading-profile-identity";
import { archiveV2CalibrationData, CLASSIFICATION, sha256, validateCalibrationCoverage, validateCalibrationProtocol, type ArchivedResponse, type CalibrationProtocol, type CalibrationRequest } from "../v2-calibration-acquisition";
import type { Bar, BarMeta } from "../../market-data/types";

const profile = { ...DEFAULT_TRADING_PROFILE_V2, quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minStopBps: 50 } };
const costArtifact = {
  schemaVersion: "v2-calibration-cost-assumptions.v1", classification: "DECLARED_RESEARCH_ASSUMPTIONS_NOT_VERIFIED_BROKER_FEES",
  baseline: { slippageBps: 5 as const, commissionMinCad: 1 as const, perShareCad: 0.005 as const },
  stress: { slippageBps: 10 as const, commissionMinCad: 1 as const, perShareCad: 0.005 as const },
  marketFillSlippage: "COMBINED_SPREAD_IMPACT_PROXY" as const, targetFill: "EXACT_LIMIT" as const,
  bracketPolicy: "TRIGGER_ANCHORED_FILL_RECHECK" as const, realizedPnl: "NET_COSTS_ALREADY_DEDUCTED_ONCE" as const,
  activation: "NONE", appliesTo: "FUTURE_CALIBRATION_VARIANTS_ONLY",
};
const universeArtifact = (symbols: string[]) => ({ classification: "CURRENT_DISCOVERY_LIST_NOT_POINT_IN_TIME_OCT7_UNIVERSE", symbols });
type FixtureArchive = Omit<ArchivedResponse, "response"> & { response: { bars: Bar[]; meta: BarMeta } | null };
const roots: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const bar = (time: number): Bar => ({ time, open: 10, high: 11, low: 9, close: 10, volume: 0 });
function protocol(): CalibrationProtocol {
  const dates: string[] = [];
  for (let ms = Date.parse("2026-08-24T16:00:00Z"); ms <= Date.parse("2026-10-06T16:00:00Z"); ms += 86400000) {
    const date = new Date(ms).toISOString().slice(0, 10);
    try { replaySession(date, profile); dates.push(date); } catch { /* Non-session. */ }
  }
  const symbols = Array.from({ length: 96 }, (_, i) => `S${i}.TO`);
  const requests: CalibrationRequest[] = [];
  for (const [benchmark, names] of [[false, symbols], [true, ["XIU.TO"]]] as const) for (const symbol of names) for (const daily of [false, true]) {
    const first = replaySession(dates[0], profile).openAt!.getTime() / 1000;
    requests.push({ id: `r${requests.length}`, role: `${benchmark ? "benchmark" : "symbol"}${daily ? "Daily" : "Intraday"}`, symbol, interval: daily ? "1d" : "5m", period1: first - (daily ? 150 * 86400 : 0), period2: replaySession(dates.at(-1)!, profile).closeAt!.getTime() / 1000 });
  }
  const variants: CalibrationProtocol["grid"]["variants"] = [];
  for (const score of [60, 65, 70, 75]) for (const bars of [6, 12, 20]) for (const stop of [30, 50]) variants.push({ id: `calibration-dev-s${score}-n80-bars${bars}-stop${stop}`, minScoreSupportive: score, minScoreNeutral: 80, minBarsForClassification: bars, minStopBps: stop });
  return {
    schemaVersion: "v2-calibration-development-protocol.v1", classification: CLASSIFICATION, initialBalance: "100000", dates, symbols, benchmarkSymbol: "XIU.TO",
    baseProfileFile: "apps/web/trading-profile/fixture.profile.json", baseProfileSha256: sha256(JSON.stringify(profile)), requests,
    universe: { file: "tmp-v2-market-scan-2026-10-07/universe.json", sha256: sha256(JSON.stringify(universeArtifact(symbols))) },
    costs: { ...structuredClone(costArtifact), file: "tmp-v2-calibration-prerequisites/cost-policy.json", sha256: sha256(JSON.stringify(costArtifact)) },
    temporalScope: { start: "2026-08-24", end: "2026-10-06", role: "ALL_EXPOSED_RETROSPECTIVE_DEVELOPMENT", independentValidation: null, historicalHoldout: null },
    coveragePolicy: { fullSessions: true, entirePredeclaredSampleRequiredPerDate: true, entireScheduledWindowRequiredForSweep: true, noSilentSymbolOrDateDropping: true, missingDataIsZeroTrade: false, variantRefetch: false },
    access: { archiveOnlyThisIncrement: true, ranking: "NOT_STARTED", activation: "NONE", database: "FORBIDDEN", paidServicesOrNewKeys: "NONE" },
    frozenPolicies: { targetR: 2, minRewardRisk: 2, atrFloorPct: 0.35, rejectHostile: true, elevatedGapPremium: 5 },
    grid: { maxCombinations: 24, neutralFixed: 80, baselineId: "calibration-dev-s75-n80-bars20-stop50", variants, allowedProfilePaths: ["quality.minScoreSupportive", "quality.minScoreNeutral", "scanners.regime.minBarsForClassification", "quality.minStopBps"] },
  };
}
function response(symbol: string, interval: string, dates = protocol().dates): { bars: Bar[]; meta: BarMeta } {
  const bars: Bar[] = [];
  if (interval === "1d") {
    for (let ms = Date.parse("2025-01-02T15:00:00Z"); ms <= Date.parse("2026-10-06T15:00:00Z"); ms += 86400000) {
      const date = new Date(ms).toISOString().slice(0, 10);
      try { replaySession(date, profile); bars.push(bar(ms / 1000)); } catch { /* Non-session. */ }
    }
  } else for (const date of dates) {
    const session = replaySession(date, profile);
    // Archive pre/post-session candles as well, without trimming them.
    for (let time = session.openAt!.getTime() / 1000 - 300; time <= session.closeAt!.getTime() / 1000; time += 300) bars.push(bar(time));
  }
  return { bars, meta: { symbol, interval, currency: "CAD", exchange: "TOR", range: "raw" } };
}
function archives(p = protocol()): FixtureArchive[] {
  const intraday = response("", "5m").bars, daily = response("", "1d").bars;
  return p.requests.map(request => ({ request, requestedAt: "start", retrievedAt: "end", response: { bars: request.interval === "5m" ? intraday : daily, meta: { symbol: request.symbol, interval: request.interval, currency: "CAD", exchange: "TOR", range: "raw" } }, error: null, validationError: null, responseSha256: "", timestampsSha256: "", retrievalTimesSha256: "" }));
}
async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "v2-acquisition-")); roots.push(root);
  await mkdir(resolve(root, "apps/web/lib"), { recursive: true }); await mkdir(resolve(root, "apps/web/scripts"));
  for (const path of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/web/package.json", "apps/web/tsconfig.json", "apps/web/vitest.config.ts", "apps/web/lib/source.ts", "apps/web/scripts/source.ts"]) await writeFile(resolve(root, path), "{}");
  const p = protocol();
  await mkdir(resolve(root, "apps/web/trading-profile"));
  await writeFile(resolve(root, p.baseProfileFile), JSON.stringify(profile));
  await mkdir(resolve(root, "tmp-v2-market-scan-2026-10-07"));
  await mkdir(resolve(root, "tmp-v2-calibration-prerequisites"));
  await writeFile(resolve(root, p.universe.file), JSON.stringify(universeArtifact(p.symbols)));
  await writeFile(resolve(root, p.costs.file), JSON.stringify(costArtifact));
  await writeFile(resolve(root, "protocol-input.json"), JSON.stringify(p));
  return { root, p, options: { protocolFile: resolve(root, "protocol-input.json"), expectedProtocolSha256: sha256(JSON.stringify(p)), outputDir: resolve(root, "new-archive"), repositoryRoot: root } };
}

describe("frozen v2 calibration acquisition", () => {
  it("validates the actual frozen protocol and its declared artifact hashes offline", async () => {
    const root = resolve(process.cwd(), "../..");
    const bytes = await readFile(resolve(root, "tmp-v2-calibration-development-protocol/protocol.json"));
    const raw = JSON.parse(bytes.toString("utf8"));
    const profileBytes = await readFile(resolve(root, raw.baseProfileFile));
    expect(sha256(profileBytes)).toBe(raw.baseProfileSha256);
    const frozenProfile = validateProfile(unwrapTradingProfileImport(JSON.parse(profileBytes.toString("utf8"))));
    const validated = validateCalibrationProtocol(raw, frozenProfile, new Date("2026-10-13T12:00:00Z"));
    expect(validated.dates).toHaveLength(31);
    expect(validated.requests).toHaveLength(194);
    const universeBytes = await readFile(resolve(root, validated.universe.file));
    expect(sha256(universeBytes)).toBe(validated.universe.sha256);
    expect(JSON.parse(universeBytes.toString("utf8")).symbols.sort()).toEqual([...validated.symbols].sort());
    const costBytes = await readFile(resolve(root, validated.costs.file));
    expect(sha256(costBytes)).toBe(validated.costs.sha256);
    const costs = JSON.parse(costBytes.toString("utf8"));
    expect(costs.baseline).toEqual(validated.costs.baseline);
    expect(costs.stress).toEqual(validated.costs.stress);
  });
  it("accepts only the declared completed calendar, normalized sample and exact streams", () => {
    expect(validateCalibrationProtocol(protocol(), profile).symbols).toHaveLength(96);
    const mutations: Array<(p: CalibrationProtocol) => void> = [
      p => { p.symbols[1] = p.symbols[0]; }, p => { p.symbols[0] = "s0.to"; },
      p => { p.dates.reverse(); }, p => { p.dates.splice(1, 1); },
      p => { p.requests[1].id = p.requests[0].id.toUpperCase(); }, p => { p.requests[0].id = "../escape"; },
      p => { p.requests[0].interval = "1d"; },
      p => { p.requests[0].symbol = "UNKNOWN.TO"; }, p => { p.requests[1].period1 = p.requests[0].period1; },
      p => { p.requests[0].period2 = p.requests[0].period1; }, p => { p.baseProfileFile = "../secret.json"; },
      p => { p.classification = "VALIDATION" as typeof CLASSIFICATION; },
    ];
    for (const mutate of mutations) { const p = protocol(); mutate(p); expect(() => validateCalibrationProtocol(p, profile)).toThrow(); }
    expect(() => validateCalibrationProtocol(protocol(), profile, new Date("2026-09-01"))).toThrow();
  });
  it.each(["protocol", "base-profile", "provenance", "coverage", "manifest", "MANIFEST", "universe", "cost-policy"])("rejects reserved request ID %s", id => {
    const p = protocol(); p.requests[0].id = id;
    expect(() => validateCalibrationProtocol(p, profile)).toThrow(/request ID/);
  });
  it("allows only the declared safe profile locations", () => {
    for (const path of ["apps/web/trading-profile/v39-research-fixed-2r.json", "tmp-v2-post-migration-replay-2026-10-07/v39-research-fixed-2r.profile.json"]) {
      const p = protocol(); p.baseProfileFile = path;
      expect(validateCalibrationProtocol(p, profile).baseProfileFile).toBe(path);
    }
    for (const path of ["credentials.json", "apps/web/credentials.json", "apps/web/trading-profile/../credentials.json", "apps/web/trading-profile/nested/profile.json", "apps/web/trading-profile/.secret.json", "apps/web/trading-profile/profile.json/", "apps/web/trading-profile\\profile.json", "tmp-v2-post-migration-replay-2026-10-07/other.json"]) {
      const p = protocol(); p.baseProfileFile = path;
      expect(() => validateCalibrationProtocol(p, profile)).toThrow(/allowed trading-profile/);
    }
  });
  it("rejects changes to critical temporal, coverage, access, grid and cost policy", () => {
    const mutations: Array<(p: CalibrationProtocol) => void> = [
      p => { Reflect.set(p.temporalScope, "role", "VALIDATION"); },
      p => { Reflect.set(p.temporalScope, "independentValidation", []); },
      p => { Reflect.set(p.temporalScope, "historicalHoldout", []); },
      ...["fullSessions", "entirePredeclaredSampleRequiredPerDate", "entireScheduledWindowRequiredForSweep", "noSilentSymbolOrDateDropping"].map(key => (p: CalibrationProtocol) => { Reflect.set(p.coveragePolicy, key, false); }),
      ...["missingDataIsZeroTrade", "variantRefetch"].map(key => (p: CalibrationProtocol) => { Reflect.set(p.coveragePolicy, key, true); }),
      p => { Reflect.set(p.access, "ranking", "STARTED"); }, p => { Reflect.set(p.access, "activation", "ACTIVE"); }, p => { Reflect.set(p.access, "database", "ALLOWED"); },
      p => { Reflect.set(p.frozenPolicies, "targetR", 2.25); }, p => { Reflect.set(p.frozenPolicies, "atrFloorPct", 0.2); }, p => { Reflect.set(p.frozenPolicies, "rejectHostile", false); }, p => { Reflect.set(p.frozenPolicies, "elevatedGapPremium", 0); },
      p => { Reflect.set(p.costs.baseline, "slippageBps", 0); }, p => { Reflect.set(p.costs.stress, "slippageBps", 5); }, p => { Reflect.set(p.costs.baseline, "commissionMinCad", 0); }, p => { Reflect.set(p.costs.baseline, "perShareCad", 0); },
      p => { p.grid.variants[1] = p.grid.variants[0]; }, p => { p.grid.variants[0].minScoreSupportive = 55; }, p => { p.grid.variants[0].minBarsForClassification = 10; }, p => { p.grid.variants[0].minStopBps = 40; },
      p => { Reflect.set(p.grid.variants[0], "minScoreNeutral", 70); }, p => { Reflect.set(p.grid, "baselineId", "another-baseline"); }, p => { p.grid.allowedProfilePaths.push("risk.riskPerTradePct"); },
      p => { p.requests[0].period1 -= 300; }, p => { p.requests[0].period2 += 300; }, p => { p.requests[1].period1 -= 86400; },
      p => { Reflect.set(p.universe, "file", "credentials.json"); }, p => { Reflect.set(p.costs, "file", "credentials.json"); },
    ];
    for (const mutate of mutations) { const p = protocol(); mutate(p); expect(() => validateCalibrationProtocol(p, profile)).toThrow(); }
    expect(() => validateCalibrationProtocol(protocol(), { ...profile, scanners: { ...profile.scanners, regime: { ...profile.scanners.regime, emaLongPeriod: 100 } } })).toThrow(/baseline/);
  });
  it("uses real coverage independent of gates, preserves extra candles and accepts Toronto venues", () => {
    const p = protocol(), a = archives(p), before = JSON.stringify(a);
    for (const venue of ["TOR", "TSX", "XTSE"]) {
      a[0].response!.meta.exchange = venue;
      expect(validateCalibrationCoverage(p, profile, a)).toMatchObject({ eligibleDates: p.dates, fullWindowComplete: true, sweepAllowed: true, status: "COVERAGE_AVAILABLE_NOT_VALIDATION" });
    }
    a[0].response!.meta.exchange = "TOR";
    expect(JSON.stringify(a)).toBe(before);
    expect(a[0].response!.bars[0].time).toBe(replaySession(p.dates[0], profile).openAt!.getTime() / 1000 - 300);
  });
  it.each(["gap", "end", "misaligned", "invalid"])("fails the entire portfolio date on %s candles", kind => {
    const p = protocol(), a = archives(p), bars = [...a[0].response!.bars];
    const session = replaySession(p.dates[0], profile), open = session.openAt!.getTime() / 1000, end = session.closeAt!.getTime() / 1000;
    const index = bars.findIndex(b => b.time === (kind === "end" ? end - 300 : open + 300));
    if (kind === "gap" || kind === "end") bars.splice(index, 1);
    else bars[index] = { ...bars[index], ...(kind === "misaligned" ? { time: bars[index].time + 1 } : { close: -1 }) };
    a[0].response = { ...a[0].response!, bars };
    const report = validateCalibrationCoverage(p, profile, a);
    expect(report.eligibleDates).not.toContain(p.dates[0]);
    expect(report).toMatchObject({ fullWindowComplete: false, sweepAllowed: false, status: "INSUFFICIENT_COVERAGE" });
    expect(report.symbolCoverage.find(r => r.symbol === p.symbols[0] && r.date === p.dates[0])!.complete).toBe(false);
  });
  it.each([{ currency: "USD" }, { exchange: "NMS" }, { symbol: "OTHER.TO" }, { interval: "15m" }])("rejects metadata mismatch %j", override => {
    const p = protocol(), a = archives(p); a[0].response!.meta = { ...a[0].response!.meta, ...override };
    expect(validateCalibrationCoverage(p, profile, a).status).toBe("INSUFFICIENT_COVERAGE");
  });
  it("does not use current/future daily history to satisfy prior-history requirements", () => {
    const p = protocol(), a = archives(p);
    a[1].response!.bars = response(p.symbols[0], "1d").bars.filter(b => b.time >= Date.parse(`${p.dates[0]}T00:00:00Z`) / 1000);
    expect(validateCalibrationCoverage(p, profile, a).eligibleDates).not.toContain(p.dates[0]);
    const b = archives(p); b.at(-1)!.response!.bars = [];
    expect(validateCalibrationCoverage(p, profile, b).benchmarkCoverage.every(r => !r.complete)).toBe(true);
  });
  it.each(["stale", "missing-session", "weekend"])("rejects count-only %s daily history", kind => {
    const p = protocol(), a = archives(p);
    const daily = [...a[1].response!.bars];
    const recentIndex = daily.findIndex(b => b.time === Date.parse("2026-08-21T15:00:00Z") / 1000);
    if (kind === "stale") a[1].response!.bars = daily.slice(0, recentIndex);
    else if (kind === "missing-session") { daily.splice(recentIndex, 1); a[1].response!.bars = daily; }
    else { daily.splice(recentIndex + 1, 0, bar(Date.parse("2026-08-22T15:00:00Z") / 1000)); a[1].response!.bars = daily; }
    const report = validateCalibrationCoverage(p, profile, a);
    expect(report.symbolCoverage[0].failures.join(" ")).toContain("immediately preceding actual XTSE sessions");
    expect(report.sweepAllowed).toBe(false);
  });
  it("requires benchmark EMA history beyond the symbol mandate and rejects missing metadata", () => {
    const p = protocol(), a = archives(p);
    const required = profile.mandate.requiredDailyBars;
    const stricter = { ...profile, scanners: { ...profile.scanners, regime: { ...profile.scanners.regime, emaLongPeriod: required + 10 } } };
    const firstOpen = replaySession(p.dates[0], profile).openAt!.getTime() / 1000;
    const limited = response("", "1d").bars.filter(b => b.time < firstOpen).slice(-required);
    a[1].response!.bars = limited;
    a.at(-1)!.response!.bars = limited;
    const report = validateCalibrationCoverage(p, stricter, a);
    expect(report.symbolCoverage.find(r => r.symbol === p.symbols[0] && r.date === p.dates[0])!.complete).toBe(true);
    expect(report.benchmarkCoverage[0].complete).toBe(false);
    Reflect.deleteProperty(a[0].response!, "meta");
    expect(validateCalibrationCoverage(p, profile, a).symbolCoverage[0].failures.join(" ")).toContain("metadata");
  });
  it("rejects malformed outside-session candles rather than hiding them by trimming", () => {
    const p = protocol(), a = archives(p);
    const bars = [...a[0].response!.bars]; bars[0] = { ...bars[0], high: -1 };
    a[0].response!.bars = bars;
    expect(validateCalibrationCoverage(p, profile, a).eligibleDates).toEqual([]);
  });
  it("never silently drops failed or missing sample/benchmark responses", () => {
    const p = protocol(), a = archives(p); a[0].error = "provider failure"; a[0].response = null;
    const report = validateCalibrationCoverage(p, profile, a);
    expect(report.eligibleDates).toEqual([]); expect(report.ranking).toBeNull();
    expect(validateCalibrationCoverage(p, profile, a.slice(1)).eligibleDates).toEqual([]);
    expect(validateCalibrationCoverage(p, profile, archives(p).slice(0, -1)).eligibleDates).toEqual([]);
  });
  it("freezes inputs before retrieval, archives success/failure once and refuses reuse", async () => {
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Forbidden network"); }));
    const { root, p, options } = await fixture();
    const raw = response(p.symbols[0], "5m");
    const retrieval = vi.fn(async (symbol: string, interval: string) => {
      expect(await readdir(options.outputDir)).not.toContain("manifest.json");
      expect(await readFile(resolve(options.outputDir, "protocol.json"), "utf8")).toBe(JSON.stringify(p));
      const provenance = JSON.parse(await readFile(resolve(options.outputDir, "provenance.json"), "utf8"));
      expect(provenance.protocolSha256).toBe(sha256(JSON.stringify(p)));
      expect(provenance.sources["apps/web/lib/source.ts"]).toBe(sha256("{}"));
      expect(provenance.sourceProvenancePolicy).toContain("not a source snapshot");
      expect(await readFile(resolve(options.outputDir, "universe.json"))).toEqual(await readFile(resolve(root, p.universe.file)));
      expect(await readFile(resolve(options.outputDir, "cost-policy.json"))).toEqual(await readFile(resolve(root, p.costs.file)));
      if (symbol === p.symbols[0] && interval === "5m") return raw;
      throw new Error("fixture failure");
    });
    const report = await archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval });
    expect(report.status).toBe("INSUFFICIENT_COVERAGE"); expect(retrieval).toHaveBeenCalledTimes(194);
    const success = JSON.parse(await readFile(resolve(options.outputDir, "r0.json"), "utf8"));
    expect(success.response).toEqual(raw);
    expect(success.responseSha256).toBe(sha256(JSON.stringify({ response: raw, error: null })));
    expect(success.timestampsSha256).toBe(sha256(JSON.stringify(raw.bars.map(b => b.time))));
    expect(success.retrievalTimesSha256).toBe(sha256(JSON.stringify({ requestedAt: success.requestedAt, retrievedAt: success.retrievedAt })));
    const failure = JSON.parse(await readFile(resolve(options.outputDir, "r1.json"), "utf8"));
    expect(failure.error).toBe("fixture failure");
    expect(failure.timestampsSha256).toBe(sha256("null"));
    expect(await readdir(options.outputDir)).toHaveLength(201);
    const manifestBytes = await readFile(resolve(options.outputDir, "manifest.json"));
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    expect(manifest.status).toBe("COMPLETE");
    expect(manifest.requestSuccessCount).toBe(1);
    expect(manifest.requestFailureCount).toBe(193);
    expect(manifest.coverageStatus).toBe("INSUFFICIENT_COVERAGE");
    const expectedArtifacts = ["protocol.json", "base-profile.json", "universe.json", "cost-policy.json", "provenance.json", ...p.requests.map(request => `${request.id}.json`), "coverage.json"];
    expect(Object.keys(manifest.artifactSha256).sort()).toEqual(expectedArtifacts.sort());
    for (const name of expectedArtifacts) expect(manifest.artifactSha256[name]).toBe(sha256(await readFile(resolve(options.outputDir, name))));
    const before = await readFile(resolve(options.outputDir, "r0.json"));
    await expect(archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval })).rejects.toThrow();
    expect(await readFile(resolve(options.outputDir, "r0.json"))).toEqual(before);
    expect(await readFile(resolve(options.outputDir, "manifest.json"))).toEqual(manifestBytes);
    expect(retrieval).toHaveBeenCalledTimes(194); expect(fetch).not.toHaveBeenCalled();
    expect(await readFile(resolve(root, "protocol-input.json"), "utf8")).toBe(JSON.stringify(p));
  });
  it("rejects changed profile bytes before creating output or retrieving", async () => {
    const { root, p, options } = await fixture(); await writeFile(resolve(root, p.baseProfileFile), "{}");
    const retrieval = vi.fn();
    await expect(archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval })).rejects.toThrow(/SHA256 mismatch/);
    expect(retrieval).not.toHaveBeenCalled(); expect(await readdir(root)).not.toContain("new-archive");
  });
  it("rejects arbitrary repository JSON before reading it or retrieving", async () => {
    const { root, p, options } = await fixture();
    p.baseProfileFile = "credentials.json";
    // The forbidden path does not exist: a path-policy error must precede realpath/readFile.
    await writeFile(options.protocolFile, JSON.stringify(p));
    const retrieval = vi.fn();
    await expect(archiveV2CalibrationData({ ...options, expectedProtocolSha256: sha256(JSON.stringify(p)), getBarsForPeriod: retrieval })).rejects.toThrow(/allowed trading-profile/);
    expect(retrieval).not.toHaveBeenCalled();
    expect(await readdir(root)).not.toContain("new-archive");
  });
  it("checks the separately supplied protocol hash before parsing or reading profile", async () => {
    const { root, options } = await fixture();
    await writeFile(options.protocolFile, "not even JSON");
    const retrieval = vi.fn();
    await expect(archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval })).rejects.toThrow(/Protocol SHA256 mismatch/);
    expect(retrieval).not.toHaveBeenCalled();
    expect(await readdir(root)).not.toContain("new-archive");
    await expect(archiveV2CalibrationData({ ...options, expectedProtocolSha256: "", getBarsForPeriod: retrieval })).rejects.toThrow();
  });
  it.each(["universe-hash", "cost-hash", "membership", "cost-values"])("validates immutable artifacts before retrieval: %s", async kind => {
    const { root, p, options } = await fixture();
    const retrieval = vi.fn();
    if (kind === "universe-hash") await writeFile(resolve(root, p.universe.file), "{}");
    else if (kind === "cost-hash") await writeFile(resolve(root, p.costs.file), "{}");
    else if (kind === "membership") {
      const bytes = JSON.stringify(universeArtifact([...p.symbols.slice(1), "OTHER.TO"]));
      await writeFile(resolve(root, p.universe.file), bytes); p.universe.sha256 = sha256(bytes);
    } else {
      const bytes = JSON.stringify({ ...costArtifact, baseline: { ...costArtifact.baseline, slippageBps: 0 } });
      await writeFile(resolve(root, p.costs.file), bytes); p.costs.sha256 = sha256(bytes);
    }
    await writeFile(options.protocolFile, JSON.stringify(p));
    await expect(archiveV2CalibrationData({ ...options, expectedProtocolSha256: sha256(JSON.stringify(p)), getBarsForPeriod: retrieval })).rejects.toThrow();
    expect(retrieval).not.toHaveBeenCalled(); expect(await readdir(root)).not.toContain("new-archive");
  });
  it.each([null, {}, { bars: null }, { bars: "bad" }, { bars: [null] }])("archives malformed response %j locally and continues every subsequent request", async malformed => {
    const { options } = await fixture();
    let index = 0;
    const retrieval = vi.fn(async (symbol: string, interval: string) => index++ === 0 ? malformed : { bars: [], meta: { symbol, interval, currency: "CAD", exchange: "TOR", range: "raw" } });
    const report = await archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval });
    expect(retrieval).toHaveBeenCalledTimes(194);
    const first = JSON.parse(await readFile(resolve(options.outputDir, "r0.json"), "utf8"));
    expect(first.response).toEqual(malformed); expect(first.error).toBeNull(); expect(first.validationError).toMatch(/Malformed response/);
    expect(first.timestampsSha256).toBe(sha256("null"));
    expect(JSON.parse(await readFile(resolve(options.outputDir, "r193.json"), "utf8")).error).toBeNull();
    expect(report).toMatchObject({ fullWindowComplete: false, sweepAllowed: false, sourceDriftDetected: false });
    const manifest = JSON.parse(await readFile(resolve(options.outputDir, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ status: "COMPLETE", requestSuccessCount: 194, requestFailureCount: 0, requestValidationFailureCount: 1 });
  });
  it.each(["circular", "bigint", "undefined"])("archives nonserializable %s payload failures and continues", async kind => {
    const { options } = await fixture();
    const circular: { self?: unknown } = {}; circular.self = circular;
    const malformed = kind === "circular" ? circular : kind === "bigint" ? { bars: [BigInt(1)] } : undefined;
    let index = 0;
    const retrieval = vi.fn(async (symbol: string, interval: string) => index++ === 0 ? malformed : { bars: [], meta: { symbol, interval, currency: "CAD", exchange: "TOR", range: "raw" } });
    await archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval });
    expect(retrieval).toHaveBeenCalledTimes(194);
    const first = JSON.parse(await readFile(resolve(options.outputDir, "r0.json"), "utf8"));
    expect(first.response).toBeNull(); expect(first.error).toMatch(/Nonserializable provider response/);
    expect(first.timestampsSha256).toBe(sha256("null"));
    expect(JSON.parse(await readFile(resolve(options.outputDir, "manifest.json"), "utf8"))).toMatchObject({ status: "COMPLETE", requestSuccessCount: 193, requestFailureCount: 1 });
  });
  it("flags source drift between initial hashing and the final coverage report", async () => {
    const { root, options } = await fixture();
    let index = 0;
    const retrieval = vi.fn(async (symbol: string, interval: string) => {
      if (index++ === 0) await writeFile(resolve(root, "apps/web/lib/source.ts"), "changed source");
      return { bars: [], meta: { symbol, interval, currency: "CAD", exchange: "TOR", range: "raw" } };
    });
    const report = await archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval });
    expect(report).toMatchObject({ sourceDriftDetected: true, changedSourcePaths: ["apps/web/lib/source.ts"], sweepAllowed: false });
    expect(JSON.parse(await readFile(resolve(options.outputDir, "manifest.json"), "utf8")).sourceDriftDetected).toBe(true);
  });
  it("counts retrieved invalid coverage as success, not a provider failure", async () => {
    const { options } = await fixture();
    const retrieval = vi.fn(async (symbol: string, interval: string) => ({ bars: [], meta: { symbol, interval, currency: "USD", exchange: "NMS", range: "raw" } }));
    await archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval });
    const manifest = JSON.parse(await readFile(resolve(options.outputDir, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ status: "COMPLETE", requestSuccessCount: 194, requestFailureCount: 0, coverageStatus: "INSUFFICIENT_COVERAGE" });
    const stream = JSON.parse(await readFile(resolve(options.outputDir, "r0.json"), "utf8"));
    expect(stream.error).toBeNull();
    expect(stream.timestampsSha256).toBe(sha256("[]"));
  });
  it("preserves returned transport failures and distinguishes HTTP success from decode failure", async () => {
    const { options } = await fixture();
    const decodedFailure = { bars: null, meta: null, error: "Malformed Yahoo candle arrays", transport: { url: "https://query1.finance.yahoo.com/fixture", status: 200, headers: { "content-type": "application/json" }, body: "raw malformed chart body" } };
    const httpFailure = { bars: null, meta: null, error: "Error: Yahoo HTTP 429", transport: { ...decodedFailure.transport, status: 429, body: "rate limit body" } };
    const success = { bars: [], meta: { symbol: "S0.TO", interval: "5m", currency: "CAD", exchange: "TOR", range: "raw" }, transport: { ...decodedFailure.transport, body: "raw success body" } };
    let index = 0;
    const retrieval = vi.fn(async () => [decodedFailure, httpFailure, success][Math.min(index++, 2)]);
    const report = await archiveV2CalibrationData({ ...options, getBarsForPeriod: retrieval });
    expect(retrieval).toHaveBeenCalledTimes(194);
    const first = JSON.parse(await readFile(resolve(options.outputDir, "r0.json"), "utf8"));
    expect(first.response).toEqual(decodedFailure);
    expect(first.error).toBe(decodedFailure.error);
    expect(first.responseSha256).toBe(sha256(JSON.stringify({ response: decodedFailure, error: decodedFailure.error })));
    expect(JSON.parse(await readFile(resolve(options.outputDir, "r2.json"), "utf8")).response.transport.body).toBe("raw success body");
    const manifest = JSON.parse(await readFile(resolve(options.outputDir, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ status: "COMPLETE", requestSuccessCount: 192, requestFailureCount: 2, httpSuccessCount: 193, httpFailureCount: 1, httpStatusUnknownCount: 0 });
    expect(report.sweepAllowed).toBe(false);
    const provenance = JSON.parse(await readFile(resolve(options.outputDir, "provenance.json"), "utf8"));
    expect(provenance.providerPolicy).toContain("cancellable research-only query1");
    expect(provenance.providerPolicy).not.toContain("adapter fallback");
  });
  it("allows paced transport errors to return inside the outer wait allowance", async () => {
    const { options } = await fixture();
    let index = 0;
    const transportFailure = { bars: null, meta: null, error: "TimeoutError: fetch/body abort", transport: { url: "fixture", status: null, headers: {}, body: null } };
    const retrieval = vi.fn(async () => {
      if (index++ === 0) await new Promise(resolve => setTimeout(resolve, 10));
      return transportFailure;
    });
    await archiveV2CalibrationData({ ...options, timeoutMs: 5, retrievalWaitAllowanceMs: 100, getBarsForPeriod: retrieval });
    const first = JSON.parse(await readFile(resolve(options.outputDir, "r0.json"), "utf8"));
    expect(first.response).toEqual(transportFailure);
    expect(first.error).toBe(transportFailure.error);
    expect(retrieval).toHaveBeenCalledTimes(194);
    await expect(archiveV2CalibrationData({ ...options, retrievalWaitAllowanceMs: 25001, getBarsForPeriod: retrieval })).rejects.toThrow(/1\.\.25000/);
  });
  it("bounds hung provider calls and archives timeout failures without retry", async () => {
    const { options } = await fixture();
    const retrieval = vi.fn(() => new Promise<never>(() => {}));
    const report = await archiveV2CalibrationData({ ...options, timeoutMs: 5, getBarsForPeriod: retrieval });
    expect(retrieval).toHaveBeenCalledTimes(194); expect(report.eligibleDates).toEqual([]);
    expect(JSON.parse(await readFile(resolve(options.outputDir, "r193.json"), "utf8")).error).toMatch(/timeout/);
  });
  it("CLI help works from an unrelated cwd without application imports or output writes", () => {
    const stdout = execFileSync(resolve(process.cwd(), "node_modules/.bin/tsx"), [resolve(process.cwd(), "scripts/archive-v2-calibration-data.ts"), "--help", "--protocol=/nonexistent", "--output=/nonexistent"], { cwd: tmpdir(), encoding: "utf8", timeout: 10000 });
    expect(stdout).toContain("no fallback/retry/resume/overwrite");
  });
});
