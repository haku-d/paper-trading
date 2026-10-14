#!/usr/bin/env tsx
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import type { CalibrationProtocol, ArchivedResponse } from "../lib/trading-engine/v2-calibration-acquisition";
import type { DateCoverageStream } from "../lib/trading-engine/v2-calibration-date-coverage";

const ARCHIVE = "tmp-v2-calibration-development-data";
const SAMPLE = "tmp-v2-calibration-prior-liquidity-sample";
export const DATE_COVERAGE_PINS = {
  originalManifest: "dd55519f6de93c4b16ef6104d38348a074eb049e6ae33a77d312ea409362be2f",
  sampleManifest: "0cd2b2d5cbf3fa35fefdb0aea1c3999d79a8fce4ad973badf912ccb968045a97",
  originalProtocol: "90be0dfb0cb52f4f94c61928ae55b6c5c2f67a91184a19a0f6847bc2284a802a",
} as const;
const CLASSIFICATION = "DATE_LOCAL_COVERAGE_DIAGNOSTIC_NOT_REPLAY_AUTHORIZATION";
const SOURCES = [
  "apps/web/scripts/audit-v2-calibration-date-coverage.ts",
  ...["v2-calibration-date-coverage", "v2-replay-data-contracts", "chart-market-snapshot", "xtse-calendar", "trading-profile", "trading-profile-identity"].map(name => `apps/web/lib/trading-engine/${name}.ts`),
];
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const USAGE = "Usage: tsx scripts/audit-v2-calibration-date-coverage.ts --output=<NEW-root-directory>\nOffline date-local coverage diagnostic only; no fetch, replay, ranking, or authorization.\n--help performs no archive reads or file writes.\n";
export interface DateCoverageAuditIO {
  read(path: string): Buffer;
  write(path: string, bytes: string): void;
}
const defaultIO: DateCoverageAuditIO = {
  read: path => readFileSync(path),
  write: (path, bytes) => writeFileSync(path, bytes, { flag: "wx" }),
};

function newOutput(root: string, requested: string): string {
  const output = resolve(root, requested);
  assert.equal(dirname(output), root, "Output must be a new direct project-root directory");
  assert.ok(!existsSync(output), "Output must be a new directory");
  // lstat also detects a dangling symlink that existsSync would miss.
  try { lstatSync(output); throw new Error("Output already exists"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  for (let ancestor = dirname(output); ; ancestor = dirname(ancestor)) {
    assert.ok(!lstatSync(ancestor).isSymbolicLink(), "Symlink output ancestor forbidden");
    assert.ok(!basename(ancestor).startsWith("tmp"), "Protected research/archive ancestor");
    assert.ok(!existsSync(resolve(ancestor, "manifest.json")) && !existsSync(resolve(ancestor, "protocol.json")), "Protected archive/protocol ancestor");
    if (dirname(ancestor) === ancestor) break;
  }
  assert.equal(realpathSync(dirname(output)), root, "Noncanonical output parent");
  mkdirSync(output); // Exclusive creation, never recursive and never inside an old archive.
  return output;
}

/** Offline workflow; caller-supplied pins exist only to support synthetic tests. CLI pins are fixed. */
export async function runV2CalibrationDateCoverageAudit(options: {
  root: string; output: string; pins?: { originalManifest: string; sampleManifest: string; originalProtocol: string };
}, io: DateCoverageAuditIO = defaultIO) {
  const requestedRoot = resolve(options.root);
  // Check lexical ancestors before realpath can conceal a symlink.
  for (let ancestor = requestedRoot; ; ancestor = dirname(ancestor)) {
    assert.ok(!lstatSync(ancestor).isSymbolicLink(), "Symlink root ancestor forbidden");
    if (dirname(ancestor) === ancestor) break;
  }
  const root = realpathSync(requestedRoot), pins = options.pins ?? DATE_COVERAGE_PINS;
  const inputs: Array<{ file: string; sha256: string }> = [];
  const readPinned = (file: string, expected: string) => {
    const rel = relative(root, resolve(root, file));
    assert.ok(rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep), "Input outside root");
    assert.match(expected, /^[a-f0-9]{64}$/, "Missing input hash");
    const bytes = io.read(resolve(root, file));
    const sha256 = hash(bytes);
    assert.equal(sha256, expected, `Hash mismatch: ${file}`);
    inputs.push({ file, sha256 });
    return JSON.parse(bytes.toString()); // Hash and parse the exact same bytes, never reread to parse.
  };
  const originalManifest = readPinned(`${ARCHIVE}/manifest.json`, pins.originalManifest);
  const sampleManifest = readPinned(`${SAMPLE}/manifest.json`, pins.sampleManifest);
  assert.equal(sampleManifest.status, "COMPLETE");
  assert.equal(sampleManifest.originalManifestSha256, pins.originalManifest);
  const protocol = readPinned(`${ARCHIVE}/protocol.json`, pins.originalProtocol) as CalibrationProtocol;
  assert.equal(originalManifest.artifactSha256["protocol.json"], pins.originalProtocol);
  const sampleProtocol = readPinned(`${SAMPLE}/sample-protocol.json`, sampleManifest.artifactSha256["sample-protocol.json"]);
  const selection = readPinned(`${SAMPLE}/selection.json`, sampleManifest.artifactSha256["selection.json"]);
  const selectionDeclaration = readPinned(`${SAMPLE}/declaration.json`, sampleManifest.artifactSha256["declaration.json"]);
  assert.equal(selection.status, "SELECTED");
  assert.equal(sampleManifest.selectionStatus, "SELECTED");
  assert.equal(selection.selectedSymbols.length, 20);
  assert.equal(new Set(selection.selectedSymbols).size, 20);
  assert.deepEqual(sampleProtocol.symbols, selection.selectedSymbols);
  assert.deepEqual(sampleProtocol.dates, protocol.dates);
  assert.equal(protocol.dates.length, 31);
  assert.equal(protocol.dates[0], "2026-08-24");
  assert.equal(protocol.dates.at(-1), "2026-10-06");
  assert.equal(sampleProtocol.originalManifestSha256, pins.originalManifest);
  assert.equal(sampleProtocol.sampleSelection.status, "SELECTED");
  assert.equal(sampleProtocol.sampleSelection.selectionSha256, sampleManifest.artifactSha256["selection.json"]);
  assert.equal(sampleProtocol.sampleSelection.declarationSha256, sampleManifest.artifactSha256["declaration.json"]);
  assert.equal(selectionDeclaration.originalManifestSha256, pins.originalManifest);
  assert.equal(selectionDeclaration.originalProtocolSha256, pins.originalProtocol);
  assert.equal(protocol.benchmarkSymbol, "XIU.TO");
  assert.equal(sampleProtocol.benchmarkSymbol, protocol.benchmarkSymbol);
  assert.equal(sampleProtocol.baseProfileSha256, protocol.baseProfileSha256);
  assert.equal(sampleProtocol.baseProfileFile, protocol.baseProfileFile);
  const rawProfile = readPinned(`${ARCHIVE}/base-profile.json`, protocol.baseProfileSha256);
  assert.equal(originalManifest.artifactSha256["base-profile.json"], protocol.baseProfileSha256);
  // Capture all runtime implementation sources before executing their imports.
  const sources = SOURCES.map(file => ({ file, sha256: hash(io.read(resolve(root, file))) }));
  const { unwrapTradingProfileImport } = await import("../lib/trading-engine/trading-profile-identity");
  const { validateProfile } = await import("../lib/trading-engine/v2-replay-data-contracts");
  const { auditV2CalibrationDateCoverage } = await import("../lib/trading-engine/v2-calibration-date-coverage");
  const profileV2 = validateProfile(unwrapTradingProfileImport(rawProfile));
  assert.equal(profileV2.profileId, "cmtx2b6tj0003f0v8up0qbea4");
  assert.equal(profileV2.profileVersionId, "v39-research-fixed-2r");
  assert.equal(profileV2.mandate.requiredDailyBars, 20);
  assert.equal(profileV2.scanners.regime.emaLongPeriod, 50);
  assert.equal(profileV2.scanners.regime.proxySymbols[0], "XIU.TO");
  assert.equal(profileV2.scanners.regime.minBarsForClassification, 20);
  assert.equal(profileV2.quality.minScoreSupportive, 75);
  assert.equal(profileV2.quality.minScoreNeutral, 80);
  assert.equal(profileV2.quality.minStopBps, 50);
  assert.equal(profileV2.quality.minRewardRisk, 2);
  assert.equal(profileV2.quality.noEntriesHostile, true);
  const output = newOutput(root, options.output);
  const artifacts: Record<string, string> = {};
  const save = (file: string, value: unknown) => {
    const bytes = JSON.stringify(value, null, 2) + "\n";
    io.write(resolve(output, file), bytes); artifacts[file] = hash(bytes);
  };
  const permissions = { classification: CLASSIFICATION, sweepAllowed: false, replayAllowed: false };
  save("declaration.json", {
    ...permissions, declaredAt: new Date().toISOString(), inputs: [...inputs], sources,
    selectedSymbols: selection.selectedSymbols, scheduledDates: protocol.dates, benchmarkSymbol: protocol.benchmarkSymbol,
    profileIdentity: { profileId: profileV2.profileId, profileVersionId: profileV2.profileVersionId, sha256: protocol.baseProfileSha256 },
    policy: "Fixed selected20 and original31 XTSE dates; full actual 5m grid and immediately preceding 20/50 daily sessions. No repair, imputation, smaller universe, ranking, replay, original coverage override or future permission. Archive validationError may be diagnostically reevaluated only with error:null and a raw bars array; provider errors never bypassed.",
  });
  const streams: DateCoverageStream[] = [];
  const streamReferences: Array<{ file: string; sha256: string; responseSha256: string; timestampsSha256: string; retrievalTimesSha256: string }> = [];
  const ids = new Set<string>();
  for (const symbol of [...selection.selectedSymbols, protocol.benchmarkSymbol]) {
    const prefix = symbol === protocol.benchmarkSymbol ? "benchmark" : "symbol";
    for (const suffix of ["Intraday", "Daily"]) {
      const role = `${prefix}${suffix}` as DateCoverageStream["role"];
      const requests = protocol.requests.filter(request => request.symbol === symbol && request.role === role);
      assert.equal(requests.length, 1, `Missing/duplicate request ${symbol}:${role}`);
      const request = requests[0];
      assert.match(request.id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/);
      assert.ok(!ids.has(request.id), "Duplicate request ID"); ids.add(request.id);
      assert.equal(request.interval, suffix === "Daily" ? "1d" : "5m");
      const file = `${request.id}.json`;
      const archived = readPinned(`${ARCHIVE}/${file}`, originalManifest.artifactSha256[file]) as ArchivedResponse;
      assert.deepEqual(archived.request, request);
      streams.push({ symbol, role, interval: request.interval, response: archived.response, error: archived.error, validationError: archived.validationError });
      streamReferences.push({ file: `${ARCHIVE}/${file}`, sha256: originalManifest.artifactSha256[file], responseSha256: archived.responseSha256, timestampsSha256: archived.timestampsSha256, retrievalTimesSha256: archived.retrievalTimesSha256 });
    }
  }
  assert.equal(streams.length, 42);
  const report = auditV2CalibrationDateCoverage({ dates: protocol.dates, symbols: selection.selectedSymbols, benchmarkSymbol: "XIU.TO", profileV2, streams });
  const sourceDriftDetected = sources.some(source => hash(io.read(resolve(root, source.file))) !== source.sha256);
  if (sourceDriftDetected) {
    report.eligibleDates = [];
    report.fullWindowComplete = false;
    report.excludedDates = report.scheduledDates.map(date => ({ date, reasons: [{ symbol: "ALL_DECLARED_STREAMS", failures: ["SOURCE_DRIFT_DETECTED"] }] }));
    for (const row of [...report.symbolCoverage, ...report.benchmarkCoverage]) { row.complete = false; row.failures.push("SOURCE_DRIFT_DETECTED"); }
  }
  save("report.json", { ...report, sourceDriftDetected, streamReferences });
  save("manifest.json", { ...permissions, status: "COMPLETE", artifactSha256: { ...artifacts }, inputs, sources, streamReferences,
    sourceDriftDetected, fullWindowComplete: report.fullWindowComplete, scheduledDateCount: report.scheduledDates.length,
    eligibleDateCount: report.eligibleDates.length, excludedDateCount: report.excludedDates.length });
  return { ...permissions, completedAt: new Date().toISOString(), fullWindowComplete: report.fullWindowComplete, sourceDriftDetected,
    scheduledDateCount: report.scheduledDates.length, eligibleDateCount: report.eligibleDates.length, excludedDateCount: report.excludedDates.length,
    eligibleDates: report.eligibleDates, excludedDates: report.excludedDates };
}

export async function dateCoverageMain(args = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({ args, options: { output: { type: "string" }, help: { type: "boolean" } }, allowPositionals: false });
  if (values.help) { console.log(USAGE); return 0; }
  if (!values.output?.trim()) throw new Error(USAGE);
  const result = await runV2CalibrationDateCoverageAudit({ root: resolve(__dirname, "../../.."), output: resolve(values.output) });
  console.log(JSON.stringify(result, null, 2));
  return 0; // Successful diagnostic, even when the window is incomplete. Authorization is always false.
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(__dirname, "audit-v2-calibration-date-coverage.ts")) {
  dateCoverageMain().then(code => { process.exitCode = code; }).catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
