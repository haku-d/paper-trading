#!/usr/bin/env tsx
// Help is handled before loading any application or provider modules.
const USAGE = `Usage: tsx apps/web/scripts/archive-v2-calibration-data.ts --protocol=<file> --protocol-sha256=<64hex> --output=<NEW-dir>

Archives the frozen exploratory development protocol, raw responses, provenance
and strict full-sample coverage. No replay, scoring, ranking or profile activation.
Research-only query1 transport: one HTTP request per logical fetch, 20s fetch/body
abort timeout, 250ms between requests, no fallback/retry/resume/overwrite.
The protocol SHA256 must be supplied independently, not calculated by this CLI.
--help exits without application imports, fetching or filesystem writes.
`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) { process.stdout.write(USAGE); return 0; }
  if (args.length !== 3 || args.some(arg => !/^--(protocol|protocol-sha256|output)=.+$/.test(arg)) || ["protocol", "protocol-sha256", "output"].some(name => args.filter(arg => arg.startsWith(`--${name}=`)).length !== 1) || !/^--protocol-sha256=[a-fA-F0-9]{64}$/.test(args.find(arg => arg.startsWith("--protocol-sha256=")) ?? "")) {
    process.stderr.write(USAGE); return 1;
  }
  const { dirname, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const { archiveV2CalibrationData } = await import("../lib/trading-engine/v2-calibration-acquisition");
  const { getResearchBarsForPeriod } = await import("../lib/market-data/yahoo-research-archive");
  let nextRequestAt = 0;
  const getBarsForPeriod: typeof getResearchBarsForPeriod = async (...parameters) => {
    const waitMs = nextRequestAt - performance.now();
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    try { return await getResearchBarsForPeriod(...parameters); }
    finally { nextRequestAt = performance.now() + 250; }
  };
  const report = await archiveV2CalibrationData({
    protocolFile: resolve(args.find(arg => arg.startsWith("--protocol="))!.slice(11)),
    outputDir: resolve(args.find(arg => arg.startsWith("--output="))!.slice(9)),
    expectedProtocolSha256: args.find(arg => arg.startsWith("--protocol-sha256="))!.slice(18).toLowerCase(),
    repositoryRoot, getBarsForPeriod, retrievalWaitAllowanceMs: 25000,
  });
  process.stdout.write(`${report.status}: ${report.eligibleDates.length} strict portfolio eligible dates; no ranking performed.\n`);
  return report.fullWindowComplete && !report.sourceDriftDetected ? 0 : 2;
}

// Transport abort covers both fetch and body read; explicit exit preserves CLI status.
main().then(code => { process.exit(code); }).catch(error => {
  process.stderr.write(`Acquisition failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
