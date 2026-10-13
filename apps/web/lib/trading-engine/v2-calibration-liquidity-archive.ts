import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import type { Bar, BarMeta } from "../market-data/types";
import type { CalibrationProtocol, CoverageRow } from "./v2-calibration-acquisition";

const ARCHIVE = "tmp-v2-calibration-development-data";
const SOURCE_PATHS = ["apps/web/scripts/select-v2-calibration-liquidity-sample.ts", "apps/web/lib/trading-engine/v2-calibration-liquidity-archive.ts", "apps/web/lib/trading-engine/v2-calibration-liquidity-sample.ts", "apps/web/lib/trading-engine/v2-replay-data-contracts.ts", "apps/web/lib/trading-engine/chart-daily-liquidity.ts", "apps/web/lib/trading-engine/chart-market-snapshot.ts", "apps/web/lib/trading-engine/xtse-calendar.ts", "apps/web/lib/trading-engine/trading-profile.ts", "apps/web/lib/trading-engine/trading-profile-identity.ts"];
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

export interface LiquidityArchiveOptions {
  root: string;
  output: string;
  // Trusted caller pins, never derived from the archive being checked.
  expectedOriginalManifestSha256: string;
  expectedOriginalProtocolSha256: string;
}
export interface LiquidityArchiveIO {
  read: (path: string) => Buffer;
  write: (path: string, bytes: string) => void;
}
const defaultIO: LiquidityArchiveIO = {
  read: path => readFileSync(path),
  write: (path, bytes) => writeFileSync(path, bytes, { flag: "wx" }),
};

function newOutput(root: string, requested: string): string {
  const output = resolve(root, requested);
  const withinRoot = (path: string) => {
    const rel = relative(root, path);
    assert.ok(rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep), "Output must be within project root");
  };
  withinRoot(output);
  assert.ok(!existsSync(output), "Output must be a new directory");
  const parent = realpathSync(dirname(output));
  withinRoot(parent);
  // Check both spellings: a symlink must not disguise a protected archive ancestor.
  for (const start of [dirname(output), parent]) {
    for (let ancestor = start; ; ancestor = dirname(ancestor)) {
      assert.ok(!lstatSync(ancestor).isSymbolicLink(), "Symlink output ancestor forbidden");
      assert.ok(basename(ancestor) !== ARCHIVE && !basename(ancestor).startsWith("tmp-"), "Protected research/archive ancestor");
      assert.ok(!existsSync(resolve(ancestor, "manifest.json")) && !existsSync(resolve(ancestor, "protocol.json")), "Protected archive/protocol ancestor");
      if (ancestor === root) break;
    }
  }
  const canonical = resolve(parent, basename(output));
  mkdirSync(canonical); // Exclusive; no recursive creation or rewriting old research.
  return canonical;
}

function coverageMatrix(raw: unknown, symbols: string[], dates: string[]) {
  assert.ok(raw && typeof raw === "object", "Malformed coverage");
  const coverage = raw as { symbolCoverage: unknown; benchmarkCoverage: unknown };
  const validate = (value: unknown, universe: string[], filterOriginal: boolean): CoverageRow[] => {
    assert.ok(Array.isArray(value), "Malformed coverage rows");
    const wanted = new Set(universe);
    const keys = new Set<string>();
    const rows: CoverageRow[] = [];
    for (const rawRow of value) {
      assert.ok(rawRow && typeof rawRow === "object", "Malformed coverage row");
      const row = rawRow as CoverageRow;
      assert.ok(typeof row.symbol === "string" && dates.includes(row.date) && typeof row.complete === "boolean", "Malformed coverage row or unknown date");
      if (!wanted.has(row.symbol)) {
        assert.ok(filterOriginal, "Unexpected benchmark symbol");
        continue;
      }
      const key = `${row.symbol}:${row.date}`;
      assert.ok(!keys.has(key), "Duplicate coverage row");
      keys.add(key); rows.push(row);
    }
    assert.equal(rows.length, universe.length * dates.length, "Missing coverage row");
    return rows;
  };
  return {
    symbolCoverage: validate(coverage.symbolCoverage, symbols, true),
    benchmarkCoverage: validate(coverage.benchmarkCoverage, ["XIU.TO"], false),
  };
}

/** Offline archive workflow. Only the final manifest can authorize a complete sweep. */
export async function runV2CalibrationLiquidityArchive(options: LiquidityArchiveOptions, io: LiquidityArchiveIO = defaultIO) {
  const root = realpathSync(options.root);
  const read = (file: string) => io.read(resolve(root, file));
  const manifestBytes = read(`${ARCHIVE}/manifest.json`);
  const manifestHash = hash(manifestBytes);
  assert.equal(manifestHash, options.expectedOriginalManifestSha256, "Original manifest hash mismatch");
  const manifest = JSON.parse(manifestBytes.toString()) as { artifactSha256: Record<string, string> };
  const protocolBytes = read(`${ARCHIVE}/protocol.json`);
  const protocolHash = hash(protocolBytes);
  assert.equal(protocolHash, options.expectedOriginalProtocolSha256, "Original protocol hash mismatch");
  const protocol = JSON.parse(protocolBytes.toString()) as CalibrationProtocol;
  assert.equal(protocol.symbols.length, 96);
  assert.equal(new Set(protocol.symbols).size, 96);
  assert.equal(protocol.dates[0], "2026-08-24");
  assert.equal(protocol.dates.length, 31);
  assert.equal(new Set(protocol.dates).size, 31);
  assert.equal(protocol.benchmarkSymbol, "XIU.TO");
  const profileBytes = read(`${ARCHIVE}/base-profile.json`);
  assert.equal(hash(profileBytes), protocol.baseProfileSha256);
  // Capture implementation identity before dynamic imports execute any selector code.
  const sources = SOURCE_PATHS.map(file => ({ file, sha256: hash(read(file)) }));
  const { unwrapTradingProfileImport } = await import("./trading-profile-identity");
  const { validateProfile } = await import("./v2-replay-data-contracts");
  const { selectV2CalibrationLiquiditySample } = await import("./v2-calibration-liquidity-sample");
  const profile = validateProfile(unwrapTradingProfileImport(JSON.parse(profileBytes.toString())));
  const output = newOutput(root, options.output);
  const artifacts: Record<string, string> = {};
  const save = (file: string, value: unknown) => {
    const bytes = JSON.stringify(value, null, 2) + "\n";
    io.write(resolve(output, file), bytes); artifacts[file] = hash(bytes);
  };
  try {
    save("declaration.json", {
      schemaVersion: "v2-calibration-prior-liquidity-declaration.v1", declaredAt: new Date().toISOString(),
      classification: "EXPLORATORY_SELECTED_SAMPLE_DEVELOPMENT_NOT_VALIDATION",
      originalArchive: ARCHIVE, originalManifestSha256: manifestHash, originalProtocolSha256: protocolHash,
      policy: { sampleSize: 20, date: "2026-08-24", priorXtseSessions: 20, ranking: ["MEDIAN_DAILY_DOLLAR_VOLUME_DESC", "ADV_DESC", "NORMALIZED_SYMBOL_ASC"], mandate: profile.mandate,
        inputs: "ALL96_SYMBOL_DAILY_STREAMS_ONLY_BEFORE_AUG24", insufficientEligible: "NO_SMALLER_SAMPLE", replacementOnCoverageFailure: "FORBIDDEN", coverage: "ENTIRE_SELECTED_SAMPLE_AND_ALL31_DATES_REQUIRED; ORIGINAL_CONSERVATIVE_FULL_STREAM_POLICY", sampleSizeTuning: "FORBIDDEN_AFTER_VIEWING_COVERAGE" },
      grid: protocol.grid, costs: protocol.costs, frozenPolicies: protocol.frozenPolicies,
      prospectiveHoldout: protocol.prospectiveHoldout, sources,
      limitations: "Current discovery sample; provider historical daily observations retrieved after window, not as-of historical membership or vintage prices; selection follows known original archive coverage failures but uses no intraday/return criterion",
    });
    const dailyInputs: Array<{ file: string; sha256: string }> = [];
    const candidates = protocol.symbols.map(symbol => {
      const requests = protocol.requests.filter(r => r.symbol === symbol && r.role === "symbolDaily");
      assert.equal(requests.length, 1);
      assert.match(requests[0].id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/);
      const file = `${requests[0].id}.json`;
      const bytes = read(`${ARCHIVE}/${file}`);
      assert.equal(hash(bytes), manifest.artifactSha256[file]);
      const stream = JSON.parse(bytes.toString());
      assert.equal(stream.request.symbol, symbol); assert.equal(stream.request.role, "symbolDaily");
      assert.equal(stream.error, null);
      assert.ok(Array.isArray(stream.response?.bars), `Missing daily payload for ${symbol}`);
      dailyInputs.push({ file: `${ARCHIVE}/${file}`, sha256: hash(bytes) });
      return { symbol, dailyBars: stream.response.bars as Bar[], meta: stream.response.meta as BarMeta };
    });
    const selection = selectV2CalibrationLiquiditySample({ date: "2026-08-24", profile, candidates });
    save("selection.json", { ...selection, dailyInputs });
    const { requests: originalAcquisitionRequests, universe: originalUniverse, ...inheritedProtocol } = protocol;
    save("sample-protocol.json", {
      ...inheritedProtocol, schemaVersion: "v2-calibration-prior-liquidity-development.v1", declaredAt: new Date().toISOString(),
      symbols: selection.selectedSymbols, originalUniverse: { ...originalUniverse, symbols: protocol.symbols }, activeUniverse: { symbols: selection.selectedSymbols }, originalAcquisitionRequests,
      sampleSelection: { status: selection.status, declarationSha256: artifacts["declaration.json"], selectionSha256: artifacts["selection.json"], policy: selection.policy },
      acquisition: "REUSE_EXISTING_ARCHIVE_NO_REFETCH", originalManifestSha256: manifestHash,
    });
    // Freeze selection/protocol before any coverage or intraday read. Hash and parse the same coverage buffer exactly once.
    const coverageBytes = read(`${ARCHIVE}/coverage.json`);
    assert.equal(hash(coverageBytes), manifest.artifactSha256["coverage.json"], "Coverage hash mismatch");
    const originalCoverage: unknown = JSON.parse(coverageBytes.toString());
    for (const [file, expected] of Object.entries(manifest.artifactSha256)) {
      assert.ok(file !== ".." && !file.includes("/") && !file.includes("\\"), "Invalid artifact path");
      if (file !== "coverage.json") assert.equal(hash(read(`${ARCHIVE}/${file}`)), expected);
    }
    const { symbolCoverage, benchmarkCoverage } = coverageMatrix(originalCoverage, selection.selectedSymbols, protocol.dates);
    const eligibleDates = protocol.dates.filter(date => selection.selectedSymbols.length === 20 &&
      benchmarkCoverage.find(r => r.date === date)!.complete && symbolCoverage.filter(r => r.date === date).every(r => r.complete));
    const sourcesStable = sources.every(({ file, sha256 }) => hash(read(file)) === sha256);
    const fullWindowComplete = selection.status === "SELECTED" && eligibleDates.length === protocol.dates.length;
    const failedSymbols = selection.selectedSymbols.filter(symbol => symbolCoverage.some(r => r.symbol === symbol && !r.complete));
    const coverage = { classification: protocol.classification, status: fullWindowComplete && sourcesStable ? "COVERAGE_AVAILABLE_NOT_VALIDATION" : "INSUFFICIENT_COVERAGE",
      eligibleDates, fullWindowComplete, sweepAllowed: fullWindowComplete && sourcesStable, sourceDriftDetected: !sourcesStable,
      selectedSymbols: selection.selectedSymbols, failedSymbols, symbolCoverage, benchmarkCoverage, ranking: null,
      interpretation: "Reuses original conservative stream-level coverage; one invalid row can invalidate all dates for that symbol; does not assert each rejected date has a local gap" };
    save("coverage.json", coverage);
    save("manifest.json", { status: "COMPLETE", artifactSha256: { ...artifacts }, originalArchive: ARCHIVE, originalManifestSha256: manifestHash, sources,
      selectionStatus: selection.status, eligibleSymbolCount: selection.eligibleRanking.length, fullWindowComplete, sweepAllowed: coverage.sweepAllowed, ranking: null });
    return { selectionStatus: selection.status, eligibleSymbols: selection.eligibleRanking.length, selectedSymbols: selection.selectedSymbols, failedSymbols,
      eligibleDates: eligibleDates.length, scheduledDates: protocol.dates.length, sweepAllowed: coverage.sweepAllowed };
  } catch (error) {
    // Retain the frozen declaration/selection for diagnosis, but never leave authorization after a failed write.
    for (const file of ["manifest.json", "coverage.json"]) {
      const path = resolve(output, file);
      if (existsSync(path)) unlinkSync(path);
    }
    throw error;
  }
}
