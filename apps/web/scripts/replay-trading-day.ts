#!/usr/bin/env tsx
/**
 * CLI entry point for autonomous trading-day replay.
 *
 * Usage:
 *   pnpm --filter web exec tsx scripts/replay-trading-day.ts \
 *     --profile=apps/web/trading-profile/v18.json --symbol=SHOP.TO \
 *     --date=2026-09-15 --balance=100000 --interval=5m
 *
 *   pnpm --filter web exec tsx scripts/replay-trading-day.ts \
 *     --profile=apps/web/trading-profile/v18.json --symbols=SHOP.TO,RY.TO \
 *     --from=2026-09-14 --to=2026-09-18 --balance=100000 --interval=5m
 *
 * Notes:
 * - No DB writes. The result is computed in-process and printed to stdout.
 * - `--json` produces a single JSON document on stdout.
 * - Exit codes: 0 = success, 1 = invalid arguments, 2 = engine/runtime error.
 */

import {
  REPLAY_TRADING_DAY_USAGE,
  formatReplayTradingDayPretty,
  parseReplayTradingDayCliArgs,
  runReplayTradingDayFromCli,
} from "../lib/trading-engine/day-replay-cli";
import { marketDataService } from "../lib/market-data/market-data-service";

async function main(): Promise<number> {
  const parsed = parseReplayTradingDayCliArgs(process.argv.slice(2));

  if (parsed.kind === "help") {
    process.stdout.write(REPLAY_TRADING_DAY_USAGE + "\n");
    return 0;
  }

  if (parsed.kind === "error") {
    process.stderr.write(`Error: ${parsed.message}\n\n${REPLAY_TRADING_DAY_USAGE}\n`);
    return 1;
  }

  const result = await runReplayTradingDayFromCli(parsed.args, {
    marketDataService,
    now: new Date(),
  });

  if ("outcome" in result) {
    process.stderr.write(`Replay failed: ${result.message}\n`);
    if (process.env["DEBUG"] && result.stack) process.stderr.write(`${result.stack}\n`);
    return 2;
  }

  if (parsed.args.json) {
    const { formatReplayTradingDayJson } = await import("../lib/trading-engine/day-replay-cli");
    process.stdout.write(formatReplayTradingDayJson(result) + "\n");
  } else {
    process.stdout.write(formatReplayTradingDayPretty(result) + "\n");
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
