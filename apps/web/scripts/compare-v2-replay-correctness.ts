#!/usr/bin/env tsx
/** Fresh historical research only. Never activates profiles or accesses account/quote/cache APIs. */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Bar, BarMeta } from "../lib/market-data/types";
import type { V2ChartSignalDayReplayResult } from "../lib/trading-engine/v2-chart-signal-day-replay";

const USAGE = `Usage: pnpm --filter web exec tsx scripts/compare-v2-replay-correctness.ts \
  --symbols=BTO.TO --date=2026-10-07 --balance=100000 --output=<new-directory>

All four options are required. --symbols accepts a comma-separated .TO TSX list.
--help, -h: show help without fetching or writing.
Compares unactivated v39 fixed 2R and 2.25R drafts on identical archived inputs.
Fetches four bounded Yahoo historical bar responses per symbol once; no live quotes,
DB, account lookup, cache, keys, activation or order writes. Yahoo retention/rate limits apply.
Output must not already exist. Relative output paths resolve from the current directory.
Fresh archived dataset, NOT original-incident reproduction or production execution parity.
`;
const VARIANTS = [
  { id: "v39-research-fixed-2r", targetR: 2 as const },
  { id: "v39-research-fixed-2_25r", targetR: 2.25 as const },
];
const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
function failure(stage: string, error: unknown) {
  return { stage, name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) };
}
function writeJson(output: string, file: string, value: unknown) {
  const content = json(value);
  writeFileSync(resolve(output, file), content, { flag: "wx" });
  return { file, sha256: sha256(content) };
}

/** Hash only source/config paths, never env files, credentials, archives or arbitrary repo files. */
function sourceProvenance(root: string) {
  const git = (...args: string[]) => execFileSync("git", ["--no-pager", ...args], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const paths = (args: string[]) => git(...args).split("\0").filter(Boolean);
  const allowed = (path: string) => (
    /^apps\/web\/(?:lib|scripts)\/.*\.(?:ts|tsx)$/.test(path)
    || /^apps\/web\/trading-profile\/[^/]+\.json$/.test(path)
    || ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/web/package.json", "apps/web/tsconfig.json"].includes(path)
  ) && !/(?:secret|credential|private[-_]?key|\.env)/i.test(path);
  const hashPaths = (files: string[]) => [...new Set(files)].filter(allowed).sort().map(file => {
    try {
      const path = resolve(root, file);
      if (!statSync(path).isFile()) return { file, status: "not-file" };
      return { file, sha256: sha256(readFileSync(path)) };
    } catch (error) {
      return { file, failure: failure("SOURCE_HASH", error) };
    }
  });
  const dirty = [...paths(["diff", "--name-only", "-z", "HEAD", "--"]), ...paths(["diff", "--name-only", "-z", "--"])];
  const untracked = paths(["ls-files", "--others", "--exclude-standard", "-z"]);
  const sourceHashes = hashPaths([...paths(["ls-files", "-z"]), ...untracked]);
  return {
    commit: git("rev-parse", "HEAD").trim(),
    scope: "apps/web lib/scripts TypeScript, trading-profile JSON, explicit dependency/TS configs; excludes secrets, env and datasets",
    dirtySourceHashes: hashPaths(dirty), untrackedSourceHashes: hashPaths(untracked),
    sourceTreeSha256: sha256(json(sourceHashes)), sourceHashes,
  };
}

type Request = { role: string; symbol: string; interval: "5m" | "1d"; period1: number; period2: number };
type Response = { bars: Bar[]; meta: BarMeta };
type ArchivedStream = Request & { requestedAt: string; completedAt: string } & (
  { status: "SUCCESS"; response: Response; responseSha256: string; timestampsSha256: string }
  | { status: "FAILED"; failure: ReturnType<typeof failure> }
);
type RunRecord = {
  symbol: string; variant: string; targetR: 2 | 2.25;
  status: "PENDING" | "SUCCESS" | "FAILED";
  dataset?: { file: string; sha256: string };
  result?: { file: string; sha256: string };
  failureArtifact?: { file: string; sha256: string };
  exitPolicyId?: string;
  counts?: Record<string, number>;
  reasons?: Record<string, number>;
  summary?: V2ChartSignalDayReplayResult["summary"];
  failure?: ReturnType<typeof failure>;
};

function counts(result: V2ChartSignalDayReplayResult) {
  const decisions: Record<string, number> = {}, reasons: Record<string, number> = {};
  for (const row of result.timeline) {
    decisions[row.decision] = (decisions[row.decision] ?? 0) + 1;
    for (const reason of new Set(row.reasons)) reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return { decisions, reasons };
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: {
    symbols: { type: "string" }, date: { type: "string" }, balance: { type: "string" }, output: { type: "string" },
    help: { type: "boolean", short: "h" },
  }, strict: true, allowPositionals: false });
  if (values.help) { process.stdout.write(USAGE); return 0; }
  if (!values.symbols || !values.date || !values.balance || !values.output?.trim()) throw new Error(`All four options are required.\n${USAGE}`);
  const symbols = values.symbols.split(",").map(s => s.trim().toUpperCase());
  if (symbols.some(s => !/^[A-Z0-9][A-Z0-9.-]*\.TO$/.test(s)) || new Set(symbols).size !== symbols.length) throw new Error("Expected unique comma-separated TSX symbols ending in .TO");
  const date = values.date, balance = values.balance;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T16:00:00Z`)) || new Date(`${date}T16:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error("Invalid session date");
  if (!/^\d+(?:\.\d+)?$/.test(balance) || !Number.isFinite(Number(balance)) || Number(balance) <= 0) throw new Error("Balance must be a positive decimal CAD string");
  const frozenNow = new Date();
  const appRoot = resolve(__dirname, "..");
  const root = execFileSync("git", ["--no-pager", "rev-parse", "--show-toplevel"], { cwd: appRoot, encoding: "utf8" }).trim();
  const { getXtseSession } = await import("../lib/trading-engine/xtse-calendar");
  const { resolveV2ReplayProfile, runV2ChartSignalReplayFromCli } = await import("../lib/trading-engine/v2-chart-signal-day-replay");
  const profiles = VARIANTS.map(variant => {
    const file = resolve(appRoot, "trading-profile", `${variant.id}.json`);
    const content = readFileSync(file, "utf8");
    const envelope = JSON.parse(content);
    const profile = resolveV2ReplayProfile(file);
    if (envelope.version.status !== "DRAFT" || envelope.version.activatedAt !== null || envelope.version.id !== variant.id || profile.profileVersionId !== variant.id || profile.quality.minRewardRisk !== variant.targetR) throw new Error(`Invalid research draft identity/policy: ${variant.id}`);
    return { ...variant, file, content, profile, sha256: sha256(content) };
  });
  const session = getXtseSession(new Date(`${date}T16:00:00Z`), { cutoffMinutes: profiles[0].profile.session.closeCutoffMinutes });
  if (!session.isMarketDay || !session.openAt || !session.closeAt || session.closeAt > frozenNow) throw new Error("Expected a completed historical XTSE session");
  const start = session.openAt.getTime() / 1000, end = session.closeAt.getTime() / 1000;
  const expectedBars = (end - start) / 300;
  const benchmark = profiles[0].profile.scanners.regime.proxySymbols[0].trim().toUpperCase();
  if (profiles.some(p => p.profile.scanners.regime.proxySymbols[0].trim().toUpperCase() !== benchmark)) throw new Error("Variants must use the same benchmark");
  const historyDays = Math.max(120, Math.max(profiles[0].profile.mandate.requiredDailyBars, profiles[0].profile.scanners.regime.emaLongPeriod) * 3);
  const dailyStart = start - historyDays * 86400;
  const output = resolve(values.output);
  // Exclusive directory creation refuses reuse/overwriting of a previous experiment.
  mkdirSync(dirname(output), { recursive: true });
  mkdirSync(output);
  const runs: RunRecord[] = symbols.flatMap(symbol => VARIANTS.map(p => ({ symbol, variant: p.id, targetR: p.targetR, status: "PENDING" as const })));
  const manifest = {
    schemaVersion: "v2-replay-correctness-comparison.v1", classification: "FRESH_ARCHIVED_HISTORICAL_DATASET_NOT_ORIGINAL_INCIDENT",
    status: "IN_PROGRESS", startedAt: frozenNow.toISOString(), completedAt: null as string | null,
    arguments: { symbols, date, balance }, session: { ...session, expectedBars, frozenNow: frozenNow.toISOString() },
    semantics: "Provider 5m timestamps are bar opens; observations use completed bar closes. Require every 5m bar from XTSE open through close for both symbol and benchmark. Prior daily periods end at session open. No hindsight spreads/corporate-action fixtures.",
    priorAnalysis: { file: "tmp-v38-replay-2026-10-07/ANALYSIS.md", sha256: sha256(readFileSync(resolve(root, "tmp-v38-replay-2026-10-07/ANALYSIS.md"))) },
    source: sourceProvenance(root),
    sourceAfter: null as ReturnType<typeof sourceProvenance> | null,
    profiles: profiles.map(p => ({ id: p.id, targetR: p.targetR, sha256: p.sha256, archived: writeJson(output, `${p.id}.profile.json`, JSON.parse(p.content)) })),
    runs, failures: [] as ReturnType<typeof failure>[],
  };
  const saveManifest = () => writeFileSync(resolve(output, "manifest.json"), json(manifest));
  saveManifest();
  const candidateReport: unknown[] = [];
  try {
    const { getBarsForPeriod } = await import("../lib/market-data/yahoo-finance");
    const datasets = new Map<string, ArchivedStream[]>();
    // Archive ALL requested responses and failures before the first replay invocation.
    for (const symbol of symbols) {
      const requests: Request[] = [
        { role: "symbolIntraday", symbol, interval: "5m", period1: start, period2: end },
        { role: "symbolDaily", symbol, interval: "1d", period1: dailyStart, period2: start },
        { role: "benchmarkIntraday", symbol: benchmark, interval: "5m", period1: start, period2: end },
        { role: "benchmarkDaily", symbol: benchmark, interval: "1d", period1: dailyStart, period2: start },
      ];
      const streams: ArchivedStream[] = await Promise.all(requests.map(async request => {
        const requestedAt = new Date().toISOString();
        try {
          const response = await getBarsForPeriod(request.symbol, request.interval, request.period1, request.period2);
          return { ...request, requestedAt, completedAt: new Date().toISOString(), status: "SUCCESS" as const, response,
            responseSha256: sha256(json(response)), timestampsSha256: sha256(json(response.bars.map(b => b.time))) };
        } catch (error) {
          return { ...request, requestedAt, completedAt: new Date().toISOString(), status: "FAILED" as const, failure: failure("FETCH", error) };
        }
      }));
      const archive = writeJson(output, `${symbol}.dataset.json`, { classification: manifest.classification, date, archivedAt: new Date().toISOString(), session: manifest.session, provider: "Yahoo getBarsForPeriod (unmodified returned bars + BarMeta, not wire HTTP payload)", streams });
      // Cached data is deserialized from the archive, not a second provider request.
      datasets.set(symbol, JSON.parse(readFileSync(resolve(output, archive.file), "utf8")).streams);
      for (const run of runs.filter(r => r.symbol === symbol)) run.dataset = archive;
      saveManifest();
    }
    for (const run of runs) {
      let stage = "DATASET_VALIDATION";
      try {
        const streams = datasets.get(run.symbol)!;
        const bad = streams.filter(s => s.status === "FAILED");
        if (bad.length) throw new Error(`Archived fetch failures: ${json(bad)}`);
        for (const stream of streams) {
          if (stream.status !== "SUCCESS" || stream.interval !== "5m") continue;
          const bars = stream.response.bars.filter(b => b.time >= start && b.time + 300 <= end);
          if (bars.length !== expectedBars || bars.some((b, i) => b.time !== start + i * 300)) throw new Error(`Incomplete full session: ${stream.role}, expected ${expectedBars} contiguous bars`);
        }
        stage = "METADATA_VALIDATION_AND_REPLAY";
        let index = 0;
        const result = await runV2ChartSignalReplayFromCli({ profile: profiles.find(p => p.id === run.variant)!.file, symbol: run.symbol, date, balance, targetR: run.targetR }, {
          now: frozenNow,
          getBarsForPeriod: async (symbol, interval, period1, period2) => {
            const stream = streams[index++];
            if (!stream || stream.status !== "SUCCESS" || stream.symbol !== symbol || stream.interval !== interval || stream.period1 !== period1 || stream.period2 !== period2) throw new Error("Replay request drifted from archived request periods/order; refusing network fallback");
            return JSON.parse(json(stream.response)) as Response;
          },
        });
        stage = "RESULT_ARCHIVE";
        run.result = writeJson(output, `${run.symbol}.${run.variant}.result.json`, result);
        // CLI validates actual CAD/Toronto/symbol/interval metadata and invokes the pure builder.
        stage = "POLICY_CONTRACT";
        const policy = result.run as typeof result.run & { targetR?: number; exitPolicyId?: string };
        if (index !== 4 || policy.targetR !== run.targetR || !policy.exitPolicyId) throw new Error("Replay targetR/exitPolicyId contract missing or mismatched; parent replay API edits are required");
        run.exitPolicyId = policy.exitPolicyId;
        const tally = counts(result);
        Object.assign(run, { status: "SUCCESS", counts: tally.decisions, reasons: tally.reasons, summary: result.summary });
        process.stdout.write(`${run.symbol} ${run.variant}: bars=${result.summary.barsProcessed} trades=${result.summary.trades} rejected=${result.summary.rejectedEntries} decisions=${JSON.stringify(tally.decisions)} reasons=${JSON.stringify(tally.reasons)}\n`);
        for (const trade of result.trades) process.stdout.write(`  ${trade.id}: ${trade.quantity}@${trade.entryPrice} ${trade.entryAt} -> ${trade.exitPrice ?? "OPEN"} ${trade.exitReason ?? ""} net=${trade.realizedPnl ?? "unrealized"}\n`);
        if (run.symbol === "BTO.TO") {
          const rows = result.timeline.filter(row => {
            const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(row.asOf));
            return parts === "13:10";
          });
          candidateReport.push({ symbol: run.symbol, variant: run.variant, date, classification: manifest.classification, status: rows.length ? "OBSERVED" : "ROW_MISSING", observationToronto: `${date} 13:10 America/Toronto`, originalIncidentObservationUtc: "2026-10-07T17:10:00.000Z", dataset: run.dataset, rows });
        }
      } catch (error) {
        run.status = "FAILED"; run.failure = failure(stage, error);
        run.failureArtifact = writeJson(output, `${run.symbol}.${run.variant}.failure.json`, { ...run });
        if (run.symbol === "BTO.TO") candidateReport.push({ symbol: run.symbol, variant: run.variant, date, status: "FAILED", failure: run.failure, dataset: run.dataset });
        process.stdout.write(`${run.symbol} ${run.variant}: FAILED ${run.failure.stage}: ${run.failure.message}\n`);
      }
      saveManifest();
    }
  } catch (error) {
    manifest.failures.push(failure("COMPARISON", error));
  } finally {
    for (const run of runs.filter(r => r.status === "PENDING")) {
      run.status = "FAILED";
      run.failure = failure("COMPARISON_ABORTED", "Comparison aborted before this planned run; see manifest failures");
      run.failureArtifact = writeJson(output, `${run.symbol}.${run.variant}.failure.json`, run);
      if (run.symbol === "BTO.TO") candidateReport.push({ ...run });
    }
    writeJson(output, "candidate-report.json", { classification: manifest.classification, originalIncident: "BTO.TO 2026-10-07 13:10 Toronto / 17:10 UTC; a diagnostic candidate, not a proven missed trade", evidencePolicy: "Complete matching timeline rows retained, including any newly added evidence fields. Fresh data cannot establish exact original incident attribution.", status: symbols.includes("BTO.TO") ? "REQUESTED" : "BTO_NOT_REQUESTED", candidates: candidateReport });
    try {
      manifest.sourceAfter = sourceProvenance(root);
      if (manifest.source.sourceTreeSha256 !== manifest.sourceAfter.sourceTreeSha256 || manifest.source.commit !== manifest.sourceAfter.commit) manifest.failures.push(failure("SOURCE_DRIFT", "Source changed during the experiment; do not treat this as a controlled comparison"));
    } catch (error) { manifest.failures.push(failure("SOURCE_PROVENANCE", error)); }
    manifest.completedAt = new Date().toISOString();
    manifest.status = runs.some(r => r.status !== "SUCCESS") || manifest.failures.length ? "FAILED" : "SUCCESS";
    saveManifest();
  }
  process.stdout.write(`${manifest.status}: ${runs.filter(r => r.status === "SUCCESS").length}/${runs.length} runs succeeded; output=${output}\n`);
  return manifest.status === "SUCCESS" ? 0 : 2;
}

main().then(code => { process.exitCode = code; }).catch(error => {
  process.stderr.write(`Comparison failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
