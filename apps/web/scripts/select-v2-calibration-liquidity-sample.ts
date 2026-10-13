#!/usr/bin/env tsx
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { runV2CalibrationLiquidityArchive } from "../lib/trading-engine/v2-calibration-liquidity-archive";

const USAGE = "Usage: tsx scripts/select-v2-calibration-liquidity-sample.ts --output=<NEW-directory>\nOffline daily-only top20 selection, then archived coverage check; no fetch or replay.\n";
async function main() {
  const { values } = parseArgs({ options: { output: { type: "string" }, help: { type: "boolean" } }, allowPositionals: false });
  if (values.help) { console.log(USAGE); return 0; }
  if (!values.output?.trim()) throw new Error(USAGE);
  const result = await runV2CalibrationLiquidityArchive({
    root: resolve(__dirname, "../../.."), output: resolve(values.output),
    expectedOriginalManifestSha256: "dd55519f6de93c4b16ef6104d38348a074eb049e6ae33a77d312ea409362be2f",
    expectedOriginalProtocolSha256: "90be0dfb0cb52f4f94c61928ae55b6c5c2f67a91184a19a0f6847bc2284a802a",
  });
  console.log(JSON.stringify(result, null, 2));
  return result.sweepAllowed ? 0 : 2;
}
main().then(code => { process.exitCode = code; }).catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
