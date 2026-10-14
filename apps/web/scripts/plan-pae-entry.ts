#!/usr/bin/env tsx
import { readLocalPaeHistoryFile } from "../lib/trading-engine/pae-history-file";
import { planPaeEntry } from "../lib/trading-engine/pae-entry-planning";

const usage = "Usage: pnpm exec tsx scripts/plan-pae-entry.ts --input=<prepared-entry.json>\nRead-only research sizing; configurable fees must be explicit, including zero. No orders or fills.";

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    process.stdout.write(`${usage}\n`);
    return 0;
  }
  if (args.length !== 1 || !args[0].startsWith("--input=") || !args[0].slice(8).trim()) {
    process.stderr.write(`${usage}\n`);
    return 1;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await readLocalPaeHistoryFile(args[0].slice(8)));
  } catch {
    process.stderr.write("Unable to read a supported local UTF-8 entry JSON file\n");
    return 2;
  }
  const result = planPaeEntry(raw);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.reason === "INVALID_INPUT" ? 2 : 0;
}

main().then((code) => { process.exitCode = code; }).catch(() => {
  process.stderr.write("Entry planning failed\n");
  process.exitCode = 2;
});
