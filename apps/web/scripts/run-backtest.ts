#!/usr/bin/env tsx
/**
 * CLI entry point for the backtester.
 *
 * Usage:
 *   pnpm tsx apps/web/scripts/run-backtest.ts [options]
 *
 * Examples:
 *   pnpm tsx apps/web/scripts/run-backtest.ts --profile=DEFAULT \
 *     --balance=100000 --symbols=SHOP.TO,RY.TO --from=2026-09-01 --to=2026-09-08
 *
 *   pnpm tsx apps/web/scripts/run-backtest.ts --profile=./my-profile.json \
 *     --balance=50000 --symbols=SHOP.TO --from=2026-09-01 --to=2026-09-05 --json
 *
 * Notes:
 * - No DB writes. The result is computed in-process and printed to stdout.
 * - `--json` produces a single JSON document on stdout; all log lines go to stderr.
 * - Exit codes: 0 = success, 1 = invalid arguments, 2 = engine/runtime error.
 */

import { parseBacktestCliArgs, runBacktestFromCli, USAGE, type BacktestCliError } from "../lib/trading-engine/backtest-cli";
import { marketDataService } from "../lib/market-data/market-data-service";

// ---------------------------------------------------------------------------
// stdout/stderr split: we deliberately log warnings via console.error so
// `--json | jq` stays clean.
// ---------------------------------------------------------------------------

const stderrConsole = {
  warn: (...args: unknown[]) => console.error(...args),
  error: (...args: unknown[]) => console.error(...args),
  info: (...args: unknown[]) => console.error(...args),
  log: (...args: unknown[]) => console.error(...args),
} as unknown as Console;

async function main(): Promise<number> {
  // process.argv looks like: [node, script.ts, ...flags]. Skip the first two.
  const argv = process.argv.slice(2);
  const parsed = parseBacktestCliArgs(argv);

  if (parsed.kind === "help") {
    process.stdout.write(USAGE + "\n");
    return 0;
  }

  if (parsed.kind === "error") {
    process.stderr.write(`Error: ${parsed.message}\n\n${USAGE}\n`);
    return 1;
  }

  const result = await runBacktestFromCli(parsed.args, {
    marketDataService,
    logger: stderrConsole,
    now: new Date(),
  });

  if ("outcome" in result) {
    process.stderr.write(`Backtest failed: ${result.message}\n`);
    if (process.env["DEBUG"] && result.stack) {
      process.stderr.write(`${result.stack}\n`);
    }
    return 2;
  }

  if (parsed.args.json) {
    // JSON path: single parseable document on stdout.
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    // Pretty path: import the formatter dynamically so `--help` and `--json` errors stay clean.
    const { formatBacktestPretty } = await import("../lib/trading-engine/backtest-cli");
    process.stdout.write(formatBacktestPretty(result) + "\n");
  }

  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof Error && error.stack) {
      process.stderr.write(`${error.stack}\n`);
    }
    process.exit(2);
  });
