// Run from apps/web: pnpm exec tsx ../../tmp-v2-calibration-shared-account/run-frozen-diagnostics.ts
// Diagnostic-only, immutable inputs; no market-data service, DB, activation or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildV2SharedAccountReplay } from "../apps/web/lib/trading-engine/v2-shared-account-replay";
import { resolveV2ReplayProfile } from "../apps/web/lib/trading-engine/v2-chart-signal-day-replay";
import type { Bar, BarMeta } from "../apps/web/lib/market-data/types";

const root = resolve(__dirname, "..");
const output = __dirname;
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const hash = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
const read = (file: string) => readFileSync(resolve(root, file));
const artifact = (file: string, value: unknown) => {
  const content = json(value);
  writeFileSync(resolve(output, file), content, { flag: "wx" });
  return { file, sha256: hash(content) };
};
type Stream = { role: string; symbol: string; interval: string; status: string;
  response: { bars: Bar[]; meta: BarMeta }; responseSha256: string; timestampsSha256: string };
const inputs: Array<{ file: string; sha256: string }> = [];
const specs = [
  { date: "2026-10-07", directory: "tmp-v2-post-migration-replay-2026-10-07", symbols: ["ATH.TO", "BB.TO", "BTE.TO", "BTO.TO", "MU.TO", "WCP.TO"] },
  { date: "2026-10-09", directory: "tmp-v2-ivn-replay-2026-10-09", symbols: ["IVN.TO"] },
];
const sessions = specs.map(spec => {
  let benchmarkBars: Bar[] | undefined, benchmarkDailyBars: Bar[] | undefined;
  const symbols = spec.symbols.map(symbol => {
    const file = `${spec.directory}/${symbol}.dataset.json`;
    const content = read(file);
    inputs.push({ file, sha256: hash(content) });
    const dataset = JSON.parse(content.toString());
    assert.equal(dataset.date, spec.date);
    const stream = (role: string, expectedSymbol: string, interval: string) => {
      const matches = (dataset.streams as Stream[]).filter(s => s.role === role);
      assert.equal(matches.length, 1, `${file}: ${role}`);
      const s = matches[0];
      assert.equal(s.status, "SUCCESS");
      assert.equal(s.symbol, expectedSymbol);
      assert.equal(s.interval, interval);
      assert.equal(hash(json(s.response)), s.responseSha256);
      assert.equal(hash(json(s.response.bars.map(b => b.time))), s.timestampsSha256);
      assert.equal(s.response.meta.symbol, expectedSymbol);
      assert.equal(s.response.meta.currency, "CAD");
      assert.ok(["TOR", "TSX", "XTSE"].includes(s.response.meta.exchange));
      assert.equal(s.response.meta.interval, interval);
      return s.response.bars;
    };
    const intradayBars = stream("symbolIntraday", symbol, "5m");
    const dailyBars = stream("symbolDaily", symbol, "1d");
    const proxy = stream("benchmarkIntraday", "XIU.TO", "5m");
    const proxyDaily = stream("benchmarkDaily", "XIU.TO", "1d");
    if (benchmarkBars) assert.deepEqual(proxy, benchmarkBars, "Benchmark copies differ; do not silently choose one");
    if (benchmarkDailyBars) assert.deepEqual(proxyDaily, benchmarkDailyBars);
    benchmarkBars = proxy; benchmarkDailyBars = proxyDaily;
    return { symbol, intradayBars, dailyBars };
  });
  return { date: spec.date, symbols, benchmarkBars: benchmarkBars!, benchmarkDailyBars: benchmarkDailyBars! };
});
const costFile = "tmp-v2-calibration-prerequisites/cost-policy.json";
const costs = JSON.parse(read(costFile).toString());
const profileFile = "tmp-v2-post-migration-replay-2026-10-07/v39-research-fixed-2r.profile.json";
const baseline = resolveV2ReplayProfile(resolve(root, profileFile));
const priorManifest = JSON.parse(read("tmp-v2-post-migration-replay-2026-10-07/manifest.json").toString());
const sourceFiles: string[] = [...new Set<string>([
  ...priorManifest.source.sourceHashes.map((s: { file: string }) => s.file),
  "apps/web/lib/trading-engine/v2-shared-account-replay.ts",
  "tmp-v2-calibration-shared-account/run-frozen-diagnostics.ts",
])].sort();
const sourceHashes = sourceFiles.map(file => ({ file, sha256: hash(read(file)) }));
const runs = [];
for (const minBars of [20, 6]) {
  for (const scenario of ["baseline", "stress"] as const) {
    const cost = costs[scenario];
    const profile = structuredClone(baseline);
    profile.profileVersionId = `slice2-diagnostic-bars${minBars}-${scenario}`;
    profile.name = `Unactivated shared-account diagnostic, ${minBars} bars, ${scenario} costs`;
    profile.scanners.regime.minBarsForClassification = minBars;
    profile.risk.commissionMin = cost.commissionMinCad;
    profile.risk.commissionPerShare = cost.perShareCad;
    const profileArtifact = artifact(`${profile.profileVersionId}.profile.json`, profile);
    const result = buildV2SharedAccountReplay({ profile, initialBalance: "100000", slippageBps: cost.slippageBps, targetR: 2, sessions });
    assert.equal(result.timeline.length, 312); // 2 phases × 78 candles × 2 sessions.
    const reasons: Record<string, number> = {};
    for (const row of result.timeline) for (const event of row.events) {
      for (const reason of new Set(event.reasons)) reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
    const resultArtifact = artifact(`${profile.profileVersionId}.result.json`, result);
    runs.push({ profileArtifact, resultArtifact, summary: result.summary, reasons,
      performanceEstimate: result.summary.closedTrades === 0 ? null : "Requires calibration metric analysis" });
    console.log(profile.profileVersionId, json(result.summary));
  }
}
artifact("manifest.json", {
  schemaVersion: "v2-shared-account-frozen-diagnostics.v1",
  classification: "PREVIOUSLY_INSPECTED_DIAGNOSTICS_NOT_CALIBRATION_OR_HOLDOUT",
  initialBalance: "100000", targetR: 2, dates: specs.map(s => s.date),
  sessions: specs, inputs, benchmarkCopies: "Identical archived bars asserted within each date",
  coverage: "Coordinator requires full aligned XTSE sessions; outside-session provider candles retained in archive but excluded from simulation",
  costPolicy: { file: costFile, sha256: hash(read(costFile)), assumptions: costs },
  baseProfile: { file: profileFile, sha256: hash(read(profileFile)) },
  sourceHashes, sourceTreeSha256: hash(json(sourceHashes)), runs,
  limitations: ["Only two nonconsecutive diagnostic sessions, with different symbol coverage; not continuous portfolio performance", "No DB/network, real detector, single shared CAD100000 account per scenario", "Research fee drafts only; no archived or active profile mutated", "Zero closed trades means undefined expectancy/profit factor, not a winner"],
});
