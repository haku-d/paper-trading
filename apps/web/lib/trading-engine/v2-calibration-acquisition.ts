import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { Bar, BarMeta } from "../market-data/types";
import type { TradingProfileSnapshotV2 } from "./trading-profile";
import { unwrapTradingProfileImport } from "./trading-profile-identity";
import { areChartBarsValid } from "./chart-market-snapshot";
import { normalizeTsxSymbol, priorDaily, replaySession, sessionBars, validateProfile } from "./v2-replay-data-contracts";
import { getXtseSession, getZonedParts } from "./xtse-calendar";

export const CLASSIFICATION = "EXPLORATORY_SELECTED_SAMPLE_DEVELOPMENT_NOT_VALIDATION";
const RequestSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/),
  role: z.enum(["symbolIntraday", "symbolDaily", "benchmarkIntraday", "benchmarkDaily"]),
  symbol: z.string(), interval: z.enum(["5m", "1d"]),
  period1: z.number().int().positive().safe(), period2: z.number().int().positive().safe(),
}).strict();
const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const BaselineCostsSchema = z.object({ slippageBps: z.literal(5), commissionMinCad: z.literal(1), perShareCad: z.literal(0.005) }).strict();
const StressCostsSchema = z.object({ slippageBps: z.literal(10), commissionMinCad: z.literal(1), perShareCad: z.literal(0.005) }).strict();
const CostFieldsSchema = z.object({
  baseline: BaselineCostsSchema, stress: StressCostsSchema,
  marketFillSlippage: z.literal("COMBINED_SPREAD_IMPACT_PROXY"), targetFill: z.literal("EXACT_LIMIT"),
  bracketPolicy: z.literal("TRIGGER_ANCHORED_FILL_RECHECK"), realizedPnl: z.literal("NET_COSTS_ALREADY_DEDUCTED_ONCE"),
});
const UNIVERSE_FILE = "tmp-v2-market-scan-2026-10-07/universe.json";
const COST_FILE = "tmp-v2-calibration-prerequisites/cost-policy.json";
const ProtocolSchema = z.object({
  schemaVersion: z.literal("v2-calibration-development-protocol.v1"),
  classification: z.literal(CLASSIFICATION), initialBalance: z.literal("100000"),
  dates: z.array(z.string()).min(1), symbols: z.array(z.string()).length(96),
  benchmarkSymbol: z.literal("XIU.TO"), baseProfileFile: z.string().min(1),
  baseProfileSha256: HashSchema, requests: z.array(RequestSchema).length(194),
  universe: z.object({ file: z.literal(UNIVERSE_FILE), sha256: HashSchema }).passthrough(),
  costs: CostFieldsSchema.extend({ file: z.literal(COST_FILE), sha256: HashSchema }).passthrough(),
  temporalScope: z.object({ start: z.literal("2026-08-24"), end: z.literal("2026-10-06"), role: z.literal("ALL_EXPOSED_RETROSPECTIVE_DEVELOPMENT"), independentValidation: z.null(), historicalHoldout: z.null() }).passthrough(),
  coveragePolicy: z.object({ fullSessions: z.literal(true), entirePredeclaredSampleRequiredPerDate: z.literal(true), entireScheduledWindowRequiredForSweep: z.literal(true), noSilentSymbolOrDateDropping: z.literal(true), missingDataIsZeroTrade: z.literal(false), variantRefetch: z.literal(false) }).passthrough(),
  access: z.object({ archiveOnlyThisIncrement: z.literal(true), ranking: z.literal("NOT_STARTED"), activation: z.literal("NONE"), database: z.literal("FORBIDDEN"), paidServicesOrNewKeys: z.literal("NONE") }).passthrough(),
  frozenPolicies: z.object({ targetR: z.literal(2), minRewardRisk: z.literal(2), atrFloorPct: z.literal(0.35), rejectHostile: z.literal(true), elevatedGapPremium: z.literal(5) }).passthrough(),
  grid: z.object({ maxCombinations: z.literal(24), neutralFixed: z.literal(80), baselineId: z.literal("calibration-dev-s75-n80-bars20-stop50"), variants: z.array(z.object({ id: z.string(), minScoreSupportive: z.number(), minScoreNeutral: z.literal(80), minBarsForClassification: z.number(), minStopBps: z.number() }).strict()).length(24), allowedProfilePaths: z.array(z.string()) }).passthrough(),
}).passthrough();
export type CalibrationProtocol = z.infer<typeof ProtocolSchema>;
export type CalibrationRequest = z.infer<typeof RequestSchema>;
export type GetBarsForPeriod = (symbol: string, interval: string, period1: number, period2: number) => Promise<unknown>;
export interface ArchivedResponse {
  request: CalibrationRequest;
  requestedAt: string;
  retrievedAt: string;
  response: unknown;
  error: string | null;
  validationError: string | null;
  responseSha256: string;
  timestampsSha256: string;
  retrievalTimesSha256: string;
}
export interface CoverageRow { symbol: string; date: string; complete: boolean; failures: string[] }
export const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");

function validateBaseProfileFile(path: string): void {
  if (!/^apps\/web\/trading-profile\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(path) && path !== "tmp-v2-post-migration-replay-2026-10-07/v39-research-fixed-2r.profile.json") {
    throw new Error("baseProfileFile must use an allowed trading-profile JSON location");
  }
}

export function validateCalibrationProtocol(raw: unknown, profile: TradingProfileSnapshotV2, now = new Date()): CalibrationProtocol {
  const protocol = ProtocolSchema.parse(raw);
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid acquisition time");
  validateBaseProfileFile(protocol.baseProfileFile);
  const symbols = protocol.symbols.map(normalizeTsxSymbol);
  if (symbols.some((s, i) => s !== protocol.symbols[i]) || new Set(symbols).size !== symbols.length) throw new Error("Symbols must be unique and normalized");
  if (profile.scanners.regime.proxySymbols[0] !== protocol.benchmarkSymbol) throw new Error("Profile benchmark mismatch");
  if (profile.scanners.regime.emaLongPeriod !== 50 || profile.scanners.regime.minBarsForClassification !== 20 || profile.quality.minScoreSupportive !== 75 || profile.quality.minScoreNeutral !== 80 || profile.quality.minStopBps !== 50 || profile.quality.minRewardRisk !== 2 || !profile.quality.noEntriesHostile) throw new Error("Base profile does not match frozen baseline");
  const expectedVariants = new Set<string>();
  for (const score of [60, 65, 70, 75]) for (const bars of [6, 12, 20]) for (const stop of [30, 50]) expectedVariants.add(`calibration-dev-s${score}-n80-bars${bars}-stop${stop}`);
  for (const variant of protocol.grid.variants) {
    const id = `calibration-dev-s${variant.minScoreSupportive}-n80-bars${variant.minBarsForClassification}-stop${variant.minStopBps}`;
    if (variant.id !== id || !expectedVariants.delete(id)) throw new Error("Grid must contain exactly the predeclared 24 unique combinations");
  }
  const expectedPaths = ["quality.minScoreSupportive", "quality.minScoreNeutral", "scanners.regime.minBarsForClassification", "quality.minStopBps"];
  if (JSON.stringify([...protocol.grid.allowedProfilePaths].sort()) !== JSON.stringify(expectedPaths.sort())) throw new Error("Unexpected grid profile paths");
  const expectedDates: string[] = [];
  for (let ms = Date.parse("2026-08-24T16:00:00Z"); ms <= Date.parse("2026-10-06T16:00:00Z"); ms += 86400000) {
    const date = new Date(ms).toISOString().slice(0, 10);
    try { replaySession(date, profile); expectedDates.push(date); } catch { /* Calendar non-session. */ }
  }
  if (JSON.stringify(protocol.dates) !== JSON.stringify(expectedDates)) throw new Error("Dates must be sorted actual XTSE sessions 2026-08-24 through 2026-10-06");
  const first = replaySession(protocol.dates[0], profile).openAt!.getTime() / 1000;
  const last = replaySession(protocol.dates.at(-1)!, profile).closeAt!.getTime() / 1000;
  if (last * 1000 > now.getTime()) throw new Error("Dates must be completed sessions");
  const ids = new Set<string>(), streams = new Set<string>();
  for (const request of protocol.requests) {
    const benchmark = request.role.startsWith("benchmark"), daily = request.role.endsWith("Daily");
    const key = `${request.role}:${request.symbol}`;
    if (["protocol", "base-profile", "provenance", "coverage", "manifest", "universe", "cost-policy"].includes(request.id.toLowerCase()) || ids.has(request.id.toLowerCase()) || streams.has(key)) throw new Error("Duplicate request ID or stream");
    ids.add(request.id.toLowerCase()); streams.add(key);
    if ((benchmark ? request.symbol !== protocol.benchmarkSymbol : !symbols.includes(request.symbol)) || request.interval !== (daily ? "1d" : "5m")) throw new Error("Unexpected request symbol/role/interval");
    if (request.period1 !== first - (daily ? 150 * 86400 : 0) || request.period2 !== last) throw new Error("Request bounds must exactly match the frozen window and 150-day history");
  }
  for (const symbol of symbols) for (const role of ["symbolIntraday", "symbolDaily"]) if (!streams.has(`${role}:${symbol}`)) throw new Error("Missing symbol stream");
  for (const role of ["benchmarkIntraday", "benchmarkDaily"]) if (!streams.has(`${role}:${protocol.benchmarkSymbol}`)) throw new Error("Missing benchmark stream");
  return protocol;
}

function barResponse(value: unknown): { bars: Bar[]; meta: BarMeta } {
  if (!value || typeof value !== "object") throw new Error("Malformed response: expected object");
  const response = value as { bars?: unknown; meta?: unknown };
  if (!Array.isArray(response.bars) || response.bars.some(bar => !bar || typeof bar !== "object" || !["time", "open", "high", "low", "close", "volume"].every(key => typeof bar[key] === "number" && Number.isFinite(bar[key])))) throw new Error("Malformed response: bars must be an array of finite candle objects");
  const meta = response.meta as Record<string, unknown> | null;
  if (!meta || typeof meta !== "object" || !["symbol", "currency", "exchange", "interval", "range"].every(key => typeof meta[key] === "string")) throw new Error("Malformed response: missing or invalid metadata");
  return value as { bars: Bar[]; meta: BarMeta };
}

function torontoDate(time: number): string {
  const parts = getZonedParts(new Date(time * 1000));
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function precedingSessionDates(date: string, required: number): string[] {
  const dates: string[] = [];
  for (let ms = Date.parse(`${date}T16:00:00Z`) - 86400000; dates.length < required; ms -= 86400000) {
    const candidate = new Date(ms).toISOString().slice(0, 10);
    // 16:00Z is local noon during this EDT window; calendar handles weekends/holidays.
    if (getXtseSession(new Date(`${candidate}T16:00:00Z`)).isMarketDay) dates.unshift(candidate);
  }
  return dates;
}

export function validateCalibrationCoverage(protocol: CalibrationProtocol, profile: TradingProfileSnapshotV2, archives: readonly ArchivedResponse[]) {
  const checked = new WeakMap<Bar[], Map<string, string | null>>();
  const checkBars = (bars: Bar[], key: string, check: () => void) => {
    let results = checked.get(bars);
    if (!results) { results = new Map(); checked.set(bars, results); }
    if (!results.has(key)) {
      try { check(); results.set(key, null); }
      catch (error) { results.set(key, error instanceof Error ? error.message : String(error)); }
    }
    const failure = results.get(key);
    if (failure) throw new Error(failure);
  };
  const coverage = (symbol: string, date: string, benchmark: boolean): CoverageRow => {
    const failures: string[] = [];
    const session = replaySession(date, profile);
    for (const daily of [false, true]) {
      const role = `${benchmark ? "benchmark" : "symbol"}${daily ? "Daily" : "Intraday"}`;
      const matches = archives.filter(a => a.request.symbol === symbol && a.request.role === role);
      try {
        if (matches.length !== 1 || matches[0].error !== null) throw new Error(`Missing or failed ${role} response`);
        if (matches[0].validationError) throw new Error(matches[0].validationError);
        const { bars, meta } = barResponse(matches[0].response);
        const interval = daily ? "1d" : "5m";
        if (!meta || typeof meta.symbol !== "string" || meta.symbol.trim().toUpperCase() !== symbol || typeof meta.currency !== "string" || meta.currency.trim().toUpperCase() !== "CAD" || typeof meta.exchange !== "string" || !["TOR", "TSX", "XTSE"].includes(meta.exchange.trim().toUpperCase()) || meta.interval !== interval) throw new Error(`Invalid ${role} metadata: expected ${symbol} CAD TOR/TSX/XTSE ${interval}`);
        if (!Array.isArray(bars)) throw new Error(`Invalid raw ${role} bars`);
        checkBars(bars, "raw", () => { if (!areChartBarsValid(bars)) throw new Error("Invalid raw bars"); });
        const required = benchmark ? Math.max(profile.mandate.requiredDailyBars, profile.scanners.regime.emaLongPeriod) : profile.mandate.requiredDailyBars;
        checkBars(bars, `${date}:${daily ? required : "5m"}`, () => {
          if (daily) {
            const prior: Bar[] = priorDaily(bars, date, required, "stream");
            const actualDates = prior.slice(-required).map(bar => torontoDate(bar.time));
            if (JSON.stringify(actualDates) !== JSON.stringify(precedingSessionDates(date, required))) throw new Error("Daily history must contain immediately preceding actual XTSE sessions");
          }
          else {
            const full = sessionBars(bars, session, "stream");
            if ((full.at(-1)!.time + 300) * 1000 !== session.closeAt!.getTime()) throw new Error("Missing end-of-session candle");
          }
        });
      } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
    }
    return { symbol, date, complete: failures.length === 0, failures };
  };
  const symbolCoverage = protocol.dates.flatMap(date => protocol.symbols.map(symbol => coverage(symbol, date, false)));
  const benchmarkCoverage = protocol.dates.map(date => coverage(protocol.benchmarkSymbol, date, true));
  const eligibleDates = protocol.dates.filter(date => benchmarkCoverage.some(r => r.date === date && r.complete) && symbolCoverage.filter(r => r.date === date).length === protocol.symbols.length && symbolCoverage.filter(r => r.date === date).every(r => r.complete));
  const fullWindowComplete = protocol.dates.length === 31 && eligibleDates.length === protocol.dates.length;
  return { classification: CLASSIFICATION, status: fullWindowComplete ? "COVERAGE_AVAILABLE_NOT_VALIDATION" : "INSUFFICIENT_COVERAGE", fullWindowComplete, sweepAllowed: fullWindowComplete, eligibleDates, symbolCoverage, benchmarkCoverage, ranking: null };
}

// Only these explicit configs and non-symlink TS lib/scripts files enter provenance.
const CONFIGS = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/web/package.json", "apps/web/tsconfig.json", "apps/web/vitest.config.ts"];
async function sourceHashes(root: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  const hashFile = async (path: string) => {
    const absolute = resolve(root, path);
    if (await realpath(absolute) !== absolute) throw new Error(`Symlink provenance path rejected: ${path}`);
    hashes[path] = sha256(await readFile(absolute));
  };
  const walk = async (path: string): Promise<void> => {
    for (const entry of (await readdir(resolve(root, path), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile() && entry.name.endsWith(".ts")) await hashFile(child);
    }
  };
  for (const config of CONFIGS) await hashFile(config);
  await walk("apps/web/lib"); await walk("apps/web/scripts");
  return hashes;
}

export async function archiveV2CalibrationData(options: { protocolFile: string; expectedProtocolSha256: string; outputDir: string; repositoryRoot: string; getBarsForPeriod: GetBarsForPeriod; timeoutMs?: number; retrievalWaitAllowanceMs?: number }) {
  // Give the CLI's 20s fetch/body abort plus pacing time to return its raw error archive.
  const timeoutMs = options.retrievalWaitAllowanceMs ?? options.timeoutMs ?? 25000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 25000) throw new Error("Retrieval wait allowance must be 1..25000 ms");
  HashSchema.parse(options.expectedProtocolSha256);
  const protocolBytes = await readFile(options.protocolFile);
  if (sha256(protocolBytes) !== options.expectedProtocolSha256) throw new Error("Protocol SHA256 mismatch");
  const raw = ProtocolSchema.parse(JSON.parse(protocolBytes.toString("utf8")));
  const root = await realpath(options.repositoryRoot);
  // Check the path before reading the explicitly declared profile, never provenance fields.
  validateBaseProfileFile(raw.baseProfileFile);
  const profilePath = resolve(root, raw.baseProfileFile);
  const actual = await realpath(profilePath);
  if (actual !== profilePath || relative(root, actual).startsWith(`..${sep}`)) throw new Error("Profile must be inside repository without symlinks");
  const profileBytes = await readFile(profilePath);
  if (sha256(profileBytes) !== raw.baseProfileSha256) throw new Error("Base profile SHA256 mismatch");
  const profile = validateProfile(unwrapTradingProfileImport(JSON.parse(profileBytes.toString("utf8"))));
  const protocol = validateCalibrationProtocol(raw, profile);
  const readArtifact = async (path: string, expectedSha256: string): Promise<Buffer> => {
    const absolute = resolve(root, path);
    if (await realpath(absolute) !== absolute) throw new Error(`Symlink artifact path rejected: ${path}`);
    const bytes = await readFile(absolute);
    if (sha256(bytes) !== expectedSha256) throw new Error(`Artifact SHA256 mismatch: ${path}`);
    return bytes;
  };
  const universeBytes = await readArtifact(UNIVERSE_FILE, protocol.universe.sha256);
  const universe = z.object({ symbols: z.array(z.string()).length(96) }).parse(JSON.parse(universeBytes.toString("utf8")));
  if (new Set(universe.symbols).size !== 96 || universe.symbols.some(symbol => normalizeTsxSymbol(symbol) !== symbol) || JSON.stringify([...universe.symbols].sort()) !== JSON.stringify([...protocol.symbols].sort())) throw new Error("Universe exact symbol membership mismatch");
  const costBytes = await readArtifact(COST_FILE, protocol.costs.sha256);
  const costs = CostFieldsSchema.extend({ activation: z.literal("NONE") }).parse(JSON.parse(costBytes.toString("utf8")));
  for (const key of Object.keys(costs) as Array<keyof typeof costs>) {
    if (key !== "activation" && JSON.stringify(costs[key]) !== JSON.stringify(protocol.costs[key])) throw new Error(`Cost artifact policy mismatch: ${key}`);
  }
  const sources = await sourceHashes(root);
  await mkdir(options.outputDir); // Exclusive directory creation: no resume or overwrite.
  const artifactSha256: Record<string, string> = {};
  const save = async (name: string, value: string | Buffer) => {
    await writeFile(resolve(options.outputDir, name), value, { flag: "wx" });
    artifactSha256[name] = sha256(value);
  };
  await save("protocol.json", protocolBytes);
  await save("base-profile.json", profileBytes);
  await save("universe.json", universeBytes);
  await save("cost-policy.json", costBytes);
  await save("provenance.json", JSON.stringify({ protocolSha256: sha256(protocolBytes), baseProfileSha256: sha256(profileBytes), frozenAt: new Date().toISOString(), sources, sourceProvenancePolicy: "Hashes of current source/config bytes, not a source snapshot. Checked for drift again before the final report.", providerPolicy: `CLI uses cancellable research-only query1 transport: one HTTP request per logical call, 20s fetch/body abort and 250ms pacing; raw body/status/headers are preserved. No fallback, retries or refetch. Outer retrieval wait allowance is ${timeoutMs}ms and does not itself cancel injected provider calls.` }, null, 2));
  const archives: ArchivedResponse[] = [];
  for (const request of protocol.requests) {
    const requestedAt = new Date().toISOString();
    let response: unknown = null, error: string | null = null, validationError: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      response = await Promise.race([
        Promise.resolve().then(() => options.getBarsForPeriod(request.symbol, request.interval, request.period1, request.period2)),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Provider timeout after ${timeoutMs}ms`)), timeoutMs); }),
      ]);
    } catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
    finally { if (timer) clearTimeout(timer); }
    const retrievedAt = new Date().toISOString();
    let timestamps: number[] | null = null;
    if (error === null) {
      try {
        const serialized = JSON.stringify(response, (_key, value: unknown) => {
          if (value === undefined || typeof value === "bigint" || typeof value === "function" || typeof value === "symbol" || (typeof value === "number" && !Number.isFinite(value))) throw new Error("Non-JSON value in provider response");
          return value;
        });
        // Capture serializable malformed payloads too; clone prevents later provider mutation.
        response = JSON.parse(serialized);
      } catch (failure) {
        response = null;
        error = `Nonserializable provider response: ${failure instanceof Error ? failure.message : String(failure)}`;
      }
      if (error === null) {
        const rawBars = response && typeof response === "object" ? (response as { bars?: unknown }).bars : null;
        if (Array.isArray(rawBars) && rawBars.every(bar => bar && typeof bar === "object" && typeof bar.time === "number" && Number.isFinite(bar.time))) timestamps = rawBars.map(bar => bar.time);
        const returnedError = response && typeof response === "object" ? (response as { error?: unknown }).error : null;
        if (typeof returnedError === "string") error = returnedError;
        try { barResponse(response); }
        catch (failure) { validationError = failure instanceof Error ? failure.message : String(failure); }
      }
    }
    const archive: ArchivedResponse = { request, requestedAt, retrievedAt, response, error, validationError, responseSha256: sha256(JSON.stringify({ response, error })), timestampsSha256: sha256(JSON.stringify(timestamps)), retrievalTimesSha256: sha256(JSON.stringify({ requestedAt, retrievedAt })) };
    await save(`${request.id}.json`, JSON.stringify(archive, null, 2));
    // The exclusive file retains the full transport payload. Coverage only needs
    // candles/metadata and status; release bodies before acquiring the next symbol.
    if (response && typeof response === "object" && !Array.isArray(response)) {
      const { transport, normalizationIssues: _issues, ...coverageResponse } = response as Record<string, unknown>;
      archives.push({ ...archive, response: {
        ...coverageResponse,
        ...(transport && typeof transport === "object" ? { transport: { ...(transport as Record<string, unknown>), body: null } } : {}),
      } });
    } else archives.push(archive);
  }
  let sourceDriftError: string | null = null;
  let changedSourcePaths: string[] = [];
  try {
    const currentSources = await sourceHashes(root);
    changedSourcePaths = [...new Set([...Object.keys(sources), ...Object.keys(currentSources)])].filter(path => sources[path] !== currentSources[path]);
  } catch (failure) { sourceDriftError = failure instanceof Error ? failure.message : String(failure); }
  const sourceDriftDetected = sourceDriftError !== null || changedSourcePaths.length > 0;
  const coverage = validateCalibrationCoverage(protocol, profile, archives);
  const report = { ...coverage, sourceDriftDetected, changedSourcePaths, sourceDriftError,
    sweepAllowed: coverage.fullWindowComplete && !sourceDriftDetected,
    status: coverage.fullWindowComplete && !sourceDriftDetected ? "COVERAGE_AVAILABLE_NOT_VALIDATION" : "INSUFFICIENT_COVERAGE",
  };
  await save("coverage.json", JSON.stringify(report, null, 2));
  // COMPLETE means every request outcome and coverage report were archived, not valid coverage.
  const requestSuccessCount = archives.filter(archive => archive.error === null).length;
  const httpStatuses = archives.flatMap(archive => {
    const transport = archive.response && typeof archive.response === "object" ? (archive.response as { transport?: unknown }).transport : null;
    const status = transport && typeof transport === "object" ? (transport as { status?: unknown }).status : null;
    return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? [status] : [];
  });
  await writeFile(resolve(options.outputDir, "manifest.json"), JSON.stringify({
    status: "COMPLETE", classification: CLASSIFICATION, artifactSha256,
    requestSuccessCount, requestFailureCount: archives.length - requestSuccessCount,
    requestOutcomePolicy: "Request failures include provider-reported HTTP/chart/decode errors, thrown errors, outer timeouts and nonserializable payloads. HTTP status counts are separate; HTTP success does not certify valid bars or coverage.",
    httpSuccessCount: httpStatuses.filter(status => status >= 200 && status < 300).length,
    httpFailureCount: httpStatuses.filter(status => status < 200 || status >= 300).length,
    httpStatusUnknownCount: archives.length - httpStatuses.length,
    coverageStatus: report.status, fullWindowComplete: report.fullWindowComplete,
    sweepAllowed: report.sweepAllowed, sourceDriftDetected,
    requestValidationFailureCount: archives.filter(archive => archive.validationError !== null).length,
  }, null, 2), { flag: "wx" });
  return report;
}
