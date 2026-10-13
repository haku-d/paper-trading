#!/usr/bin/env tsx
/** Historical v2 research simulator. No account lookup, DB cache, journal or order writes. */
import { parseArgs } from "node:util";
import { z } from "zod";
import { getBarsForPeriod } from "../lib/market-data/yahoo-finance";
import { runV2ChartSignalReplayFromCli, type V2ChartSignalDayReplayResult } from "../lib/trading-engine/v2-chart-signal-day-replay";

const USAGE = `Usage: pnpm --filter web exec tsx scripts/replay-v2-chart-signal-day.ts [options]

  --profile=DEFAULT|<path>  Strict trading-profile.v2 JSON (raw or { profile }). Default: DEFAULT.
  --symbol=<ticker>        Exactly one CAD symbol, e.g. SHOP.TO.
  --date=YYYY-MM-DD        Completed XTSE session date.
  --balance=<cad>         Positive initial CAD cash balance.
  --target-r=2|2.25       Explicit research fixed target. Default: 2 (baseline policy).
  --json                  Emit full timeline/trades/assumptions as JSON.
  --help, -h              Show this help.

No DB writes or live quotes. Fetches historical 5m symbol/benchmark bars and prior daily
history directly from Yahoo Finance (subject to provider retention and rate limits).
Does not test dispatcher routing or production order persistence.
`;

const ArgsSchema = z.object({
  profile: z.string().min(1),
  targetR: z.enum(["2", "2.25"]).transform(value => value === "2" ? 2 as const : 2.25 as const),
  symbol: z.string().trim().min(1).regex(/^[^,\s]+$/, "Exactly one symbol is required"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  balance: z.string().regex(/^\d+(?:\.\d+)?$/, "Balance must be a positive decimal string").refine(value => Number(value) > 0 && Number.isFinite(Number(value))),
});

function pretty(result: V2ChartSignalDayReplayResult): string {
  const counts = new Map<string, number>();
  for (const row of result.timeline) for (const reason of row.reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [
    `V2 historical chart replay: ${result.run.symbol} | ${result.run.date} | 5m`,
    `Profile: ${result.run.profileVersionId} | Benchmark: ${result.run.benchmarkSymbol} | Exit: ${result.run.exitPolicyId}`,
    `Initial CAD ${result.run.initialBalance} | Ending equity CAD ${result.summary.endingEquity}`,
    `Bars: ${result.summary.barsProcessed} | Trades: ${result.summary.trades} (${result.summary.closedTrades} closed) | Wins/losses: ${result.summary.wins}/${result.summary.losses}`,
    `Realized P&L: ${result.summary.realizedPnl} | Unrealized: ${result.summary.unrealizedPnl} | Commissions: ${result.summary.commissions}`,
    `Rejected entries: ${result.summary.rejectedEntries} | Pending entry: ${result.summary.pendingEntry}`,
    "", "Decisions (UTC observation times):",
    ...result.timeline.filter(row => row.decision !== "NO_SIGNAL" && row.decision !== "HOLD").map(row => `${row.asOf} ${row.decision} ${row.signal ?? ""} score=${row.score ?? "—"} regime=${row.regime?.regime ?? "—"} gap=${row.gapBand} ${row.reasons.join(",")}`),
    "", "Reason counts:", ...[...counts].map(([reason, count]) => `  ${reason}: ${count}`),
    "", "Trades:", ...result.trades.map(trade => `  ${trade.id} ${trade.quantity} @ ${trade.entryPrice} (${trade.entryAt}) → ${trade.exitPrice ?? "OPEN"} ${trade.exitReason ?? ""} net=${trade.realizedPnl ?? "unrealized"}`),
    "", "Assumptions / limitations:", ...result.assumptions.map(value => `  - ${value}`),
    "", "Use --json for the full candle-by-candle timeline.",
  ].join("\n");
}

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      profile: { type: "string", default: "DEFAULT" }, symbol: { type: "string" },
      date: { type: "string" }, balance: { type: "string" }, "target-r": { type: "string", default: "2" }, json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    }, strict: true, allowPositionals: false }));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 1;
  }
  if (values.help) { process.stdout.write(USAGE); return 0; }
  const parsed = ArgsSchema.safeParse({ ...values, targetR: values["target-r"] });
  if (!parsed.success) { process.stderr.write(`Invalid arguments: ${parsed.error.message}\n\n${USAGE}`); return 1; }
  try {
    const result = await runV2ChartSignalReplayFromCli(parsed.data, { getBarsForPeriod });
    process.stdout.write((values.json ? JSON.stringify(result, null, 2) : pretty(result)) + "\n");
    return 0;
  } catch (error) {
    process.stderr.write(`V2 replay failed: ${error instanceof Error ? error.message : String(error)}\n`);
    if (process.env.DEBUG && error instanceof Error) process.stderr.write(`${error.stack}\n`);
    return 2;
  }
}

main().then(code => { process.exitCode = code; }).catch(error => {
  process.stderr.write(`Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
