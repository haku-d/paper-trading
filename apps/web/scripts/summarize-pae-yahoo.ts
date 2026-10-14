#!/usr/bin/env tsx
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { formatPaeYahooSummary, summarizePaeYahooReport } from "../lib/trading-engine/pae-yahoo-summary";

const args = process.argv.slice(2);
const match = args.length === 1 ? /^--input=(.+)$/.exec(args[0]) : null;
if (!match) {
  process.stderr.write("Usage: pnpm exec tsx scripts/summarize-pae-yahoo.ts --input=<local-report.json>\n");
  process.exitCode = 1;
} else {
  try {
    const path = resolve(match[1]);
    if (statSync(path).size > 64 * 1024 * 1024) throw new Error();
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== "pae-yahoo-report.v1") throw new Error();
    process.stdout.write(formatPaeYahooSummary(summarizePaeYahooReport(parsed as Parameters<typeof summarizePaeYahooReport>[0])));
  } catch {
    process.stderr.write("Unable to read a valid local PAE Yahoo report\n");
    process.exitCode = 2;
  }
}
