#!/usr/bin/env tsx
/**
 * CLI entry point for autonomous chart-signal trading-day replay.
 *
 * Usage:
 *   pnpm --filter web exec tsx scripts/replay-chart-signal-day.ts \
 *     --profile=ROSS_CAMERON_TSX_MOMENTUM --symbol=SHOP.TO --dateFrom=2026-09-15 --dateTo=2026-09-17 --balance=100000 --json
 *
 * Notes:
 * - Uses autonomous entry-interval chart candidate signals directly.
 * - The v3 mode enforces TSX (.TO) symbols and compares each completed bar's volume with the median of the prior 12 completed bars in the same session.
 * - v3 replay is currently price-action/intraday-volume-surge-only, not full strategy validation: historical news/float, execution costs, and portfolio-level max-position ranking are not modeled.
 * - No DB writes. The result is computed in-process and printed to stdout.
 * - Exit codes: 0 = success, 1 = invalid arguments, 2 = engine/runtime error.
 */

import { marketDataService } from "../lib/market-data/market-data-service";
import {
  CHART_SIGNAL_REPLAY_USAGE,
  formatChartSignalReplayJson,
  formatChartSignalReplayPretty,
  parseChartSignalReplayCliArgs,
  runChartSignalReplayFromCli,
} from "../lib/trading-engine/chart-signal-day-replay";

async function main(): Promise<number> {
  const parsed = parseChartSignalReplayCliArgs(process.argv.slice(2));

  if (parsed.kind === "help") {
    process.stdout.write(CHART_SIGNAL_REPLAY_USAGE + "\n");
    return 0;
  }

  if (parsed.kind === "error") {
    process.stderr.write(`Error: ${parsed.message}\n\n${CHART_SIGNAL_REPLAY_USAGE}\n`);
    return 1;
  }

  const result = await runChartSignalReplayFromCli(parsed.args, {
    marketDataService,
    now: new Date(),
  });

  if ("outcome" in result) {
    process.stderr.write(`Chart-signal replay failed: ${result.message}\n`);
    if (process.env["DEBUG"] && result.stack) process.stderr.write(`${result.stack}\n`);
    return 2;
  }

  process.stdout.write((parsed.args.json ? formatChartSignalReplayJson(result) : formatChartSignalReplayPretty(result)) + "\n");
  if ("errors" in result && result.errors.length > 0) {
    process.stderr.write(`Chart-signal replay failed for ${result.errors.length} symbol(s).\n`);
    return 2;
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof Error && error.stack) process.stderr.write(`${error.stack}\n`);
    process.exit(2);
  });
