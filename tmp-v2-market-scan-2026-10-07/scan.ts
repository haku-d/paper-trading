import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getBarsForPeriod } from "../apps/web/lib/market-data/yahoo-finance";
import { resolveV2ReplayProfile, runV2ChartSignalReplayFromCli } from "../apps/web/lib/trading-engine/v2-chart-signal-day-replay";
import { getXtseSession } from "../apps/web/lib/trading-engine/xtse-calendar";

const output = resolve("../../tmp-v2-market-scan-2026-10-07");
const date = "2026-10-07";
const profilePath = resolve("trading-profile/v39-research-fixed-2r.json");
const profile = resolveV2ReplayProfile(profilePath);
const symbols: string[] = JSON.parse(readFileSync(resolve(output, "universe.json"), "utf8")).symbols;
const now = new Date();
const session = getXtseSession(new Date(`${date}T16:00:00Z`), { cutoffMinutes: profile.session.closeCutoffMinutes });
if (!session.openAt || !session.closeAt || session.closeAt > now) throw new Error("Expected completed session");
const start = session.openAt.getTime() / 1000, end = session.closeAt.getTime() / 1000;
const dailyStart = start - Math.max(120, Math.max(profile.mandate.requiredDailyBars, profile.scanners.regime.emaLongPeriod) * 3) * 86400;
const benchmark = profile.scanners.regime.proxySymbols[0];
const expectedBars = (end - start) / 300;
const write = (file: string, value: unknown) => {
  const content = JSON.stringify(value, null, 2) + "\n";
  writeFileSync(resolve(output, file), content, { flag: "wx" });
  return { file, sha256: createHash("sha256").update(content).digest("hex") };
};
const profileArchive = write("profile.json", JSON.parse(readFileSync(profilePath, "utf8")));
const manifest = {
  classification: "HISTORICAL_REPLAY_ON_CURRENT_DISCOVERY_SAMPLE_NOT_POINT_IN_TIME_UNIVERSE",
  status: "IN_PROGRESS", startedAt: now.toISOString(), completedAt: null as string | null,
  date, symbols, balance: "100000", targetR: 2, profile: profileArchive,
  benchmark, expectedBars, runs: [] as Array<Record<string, unknown>>,
  scope: "Research replay, not account-backed runner or exhaustive historical universe. Independent CAD100000 per symbol. No DB/cache/activation/orders. No discovery price filters. Missing historical spreads/corporate actions remain assumptions.",
};
const save = () => writeFileSync(resolve(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
async function request(symbol: string, interval: "5m" | "1d", period1: number, period2: number) {
  const requestedAt = new Date().toISOString();
  try {
    const response = await getBarsForPeriod(symbol, interval, period1, period2);
    return { symbol, interval, period1, period2, requestedAt, status: "SUCCESS" as const, response };
  } catch (error) {
    return { symbol, interval, period1, period2, requestedAt, status: "FAILED" as const, error: String(error) };
  }
}
function complete(stream: Awaited<ReturnType<typeof request>>) {
  if (stream.status !== "SUCCESS") throw new Error(stream.error);
  if (stream.interval === "5m") {
    const bars = stream.response.bars.filter(b => b.time >= start && b.time + 300 <= end);
    if (bars.length !== expectedBars || bars.some((b, i) => b.time !== start + i * 300)) throw new Error(`Incomplete ${stream.symbol} session: ${bars.length}/${expectedBars}`);
  }
}
async function main() {
  save();
  const benchmarkStreams = await Promise.all([request(benchmark, "5m", start, end), request(benchmark, "1d", dailyStart, start)]);
  write("benchmark.dataset.json", { streams: benchmarkStreams });
  benchmarkStreams.forEach(complete);
  for (const symbol of symbols) {
    try {
      const symbolStreams = await Promise.all([request(symbol, "5m", start, end), request(symbol, "1d", dailyStart, start)]);
      const streams = [...symbolStreams, ...benchmarkStreams];
      const dataset = write(`${symbol}.dataset.json`, { date, streams });
      streams.forEach(complete);
      const result = await runV2ChartSignalReplayFromCli({ profile: profilePath, symbol, date, balance: "100000", targetR: 2 }, {
        now, getBarsForPeriod: async (ticker, interval, period1, period2) => {
          const stream = streams.find(s => s.symbol === ticker && s.interval === interval && s.period1 === period1 && s.period2 === period2);
          if (!stream || stream.status !== "SUCCESS") throw new Error("Archived request mismatch; no network fallback");
          return structuredClone(stream.response);
        },
      });
      const archive = write(`${symbol}.result.json`, result);
      const firstReasons: Record<string, number> = {};
      for (const row of result.timeline.filter(r => r.decision === "REJECTED")) firstReasons[row.reasons[0]] = (firstReasons[row.reasons[0]] ?? 0) + 1;
      const accepted = result.timeline.filter(r => ["ENTRY_PENDING", "ENTERED"].includes(r.decision));
      manifest.runs.push({ symbol, status: "SUCCESS", dataset, result: archive, summary: result.summary, accepted, firstReasons });
      console.info(`${symbol}: trades=${result.summary.trades} accepted=${accepted.length} rejected=${result.summary.rejectedEntries}`);
    } catch (error) {
      manifest.runs.push({ symbol, status: "FAILED", error: String(error) });
      console.error(`${symbol}: FAILED ${String(error)}`);
    }
    save();
  }
  manifest.status = manifest.runs.some(r => r.status === "FAILED") ? "COMPLETED_WITH_FAILURES" : "SUCCESS";
  manifest.completedAt = new Date().toISOString();
  save();
  console.info(JSON.stringify({ status: manifest.status, requested: symbols.length, succeeded: manifest.runs.filter(r => r.status === "SUCCESS").length, failed: manifest.runs.filter(r => r.status === "FAILED").length, passing: manifest.runs.filter(r => Array.isArray(r.accepted) && r.accepted.length > 0) }, null, 2));
}
main().catch(error => { manifest.status = "FAILED"; manifest.runs.push({ stage: "BENCHMARK_OR_HARNESS", error: String(error) }); save(); console.error(error); process.exitCode = 1; });
