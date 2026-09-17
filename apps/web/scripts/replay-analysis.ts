#!/usr/bin/env tsx
/**
 * Replay-analysis helper for profile tuning.
 *
 * Runs single-symbol day replays across a symbol list or generated universe and
 * prints compact per-symbol output plus aggregate deltas. Read-only: no DB writes.
 *
 * Examples:
 *   pnpm --filter web exec tsx scripts/replay-analysis.ts \
 *     --profile=apps/web/trading-profile/v28.json \
 *     --compareProfile=apps/web/trading-profile/v29.json \
 *     --date=2026-09-16 --balance=1000 --interval=5m \
 *     --universe=mandate --limit=25
 *
 *   pnpm --filter web exec tsx scripts/replay-analysis.ts \
 *     --profile=apps/web/trading-profile/v29.json \
 *     --symbols=KEEL.TO,BIR.TO --date=2026-09-16 --balance=1000
 */

import { marketDataService } from "../lib/market-data/market-data-service";
import type { DayReplayInterval } from "../lib/trading-engine/day-replay";
import {
  getDayGainersMarketSymbols,
  getMandateEligibleMarketSymbols,
  getMostActiveMarketSymbols,
} from "../lib/trading-engine/market-active-symbols";
import {
  resolveReplayProfile,
  runReplayTradingDayFromCli,
  type ReplayTradingDayCliError,
  type ReplayTradingDayCliResult,
} from "../lib/trading-engine/day-replay-cli";

type Universe = "most-active" | "gainers" | "mandate";

type CliArgs = {
  profile: string;
  compareProfile: string | null;
  date: string;
  balance: number;
  interval: DayReplayInterval;
  symbols: string[] | null;
  universe: Universe;
  limit: number;
  candidateLimit: number | null;
  json: boolean;
};

type ReplayOutcome = ReplayTradingDayCliResult | ReplayTradingDayCliError;

type ReplaySummary = {
  symbol: string;
  baseline: ProfileRunSummary;
  candidate: ProfileRunSummary | null;
  deltaPnl: number | null;
  deltaTrades: number | null;
  deltaLosses: number | null;
};

type ProfileRunSummary = {
  ok: boolean;
  error: string | null;
  realizedPnl: number | null;
  unrealizedPnl: number | null;
  maxDrawdown: number | null;
  trades: number | null;
  wins: number | null;
  losses: number | null;
  verdict: string;
  dominantBlockers: Array<{ reason: string; count: number }>;
  tradesDetail: Array<{
    entryAt: string;
    exitAt: string | null;
    realizedPnl: string;
    mae: string;
    mfe: string;
    exitReason: string | null;
  }>;
  attributions: TradeAttribution[];
};

type TradeAttribution = {
  symbol: string;
  signalAt: string | null;
  entryAt: string;
  exitAt: string | null;
  entryBucket: string;
  exitReason: string;
  pnl: number;
  mae: number;
  mfe: number;
  score: number | null;
  scoreBucket: string;
  scanners: string[];
  setups: string[];
  primaryScanner: string;
  primarySetup: string;
};

type AttributionAggregate = {
  key: string;
  trades: number;
  wins: number;
  losses: number;
  pnl: number;
  mae: number;
  mfe: number;
};

function usage(): string {
  return [
    "Usage: pnpm --filter web exec tsx scripts/replay-analysis.ts [options]",
    "",
    "Options:",
    "  --profile=<ref>              Baseline profile: DEFAULT or profile JSON path",
    "  --compareProfile=<ref>       Optional candidate profile to compare",
    "  --date=<YYYY-MM-DD>          Completed XTSE session date",
    "  --balance=<cad>              Initial replay balance",
    "  --interval=<1m|5m|15m|30m|1h> Bar interval (default 5m)",
    "  --symbols=<a,b,c>            Explicit symbols; bypasses --universe",
    "  --universe=<id>              most-active | gainers | mandate (default mandate)",
    "  --limit=<n>                  Max universe symbols when --symbols omitted (default 25)",
    "  --candidateLimit=<n>         Candidate pool for mandate universe filtering",
    "  --json                       Emit JSON instead of tables",
    "  --help, -h                   Show this help",
  ].join("\n");
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    profile: "",
    compareProfile: null,
    date: "",
    balance: 0,
    interval: "5m",
    symbols: null,
    universe: "mandate",
    limit: 25,
    candidateLimit: null,
    json: false,
  };

  for (let i = 2; i < argv.length; i += 1) {
    const rawArg = argv[i];
    if (rawArg === "--help" || rawArg === "-h") throw new Error(usage());
    const eq = rawArg.indexOf("=");
    const key = eq > 2 ? rawArg.slice(0, eq) : rawArg;
    const inlineValue = eq > 2 ? rawArg.slice(eq + 1) : undefined;
    const readValue = (fallback = "") => inlineValue ?? String(argv[++i] ?? fallback);

    switch (key) {
      case "--profile":
        args.profile = readValue();
        break;
      case "--compareProfile":
        args.compareProfile = readValue();
        break;
      case "--date":
        args.date = readValue();
        break;
      case "--balance":
        args.balance = Number(readValue("0"));
        break;
      case "--interval":
        args.interval = readValue("5m") as DayReplayInterval;
        break;
      case "--symbols":
        args.symbols = readValue()
          .split(",")
          .map((symbol) => symbol.trim().toUpperCase())
          .filter(Boolean);
        break;
      case "--universe":
        args.universe = readValue("mandate") as Universe;
        break;
      case "--limit":
        args.limit = Number(readValue("25"));
        break;
      case "--candidateLimit":
        args.candidateLimit = Number(readValue("0")) || null;
        break;
      case "--json":
        args.json = true;
        break;
      default:
        throw new Error(`Unknown argument: ${rawArg}\n\n${usage()}`);
    }
  }

  if (!args.profile) throw new Error(`Missing --profile.\n\n${usage()}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error(`Missing or invalid --date=YYYY-MM-DD.\n\n${usage()}`);
  if (!Number.isFinite(args.balance) || args.balance <= 0) throw new Error(`--balance must be positive.\n\n${usage()}`);
  if (!["1m", "5m", "15m", "30m", "1h"].includes(args.interval)) throw new Error(`Unsupported --interval: ${args.interval}`);
  if (!["most-active", "gainers", "mandate"].includes(args.universe)) throw new Error(`Unsupported --universe: ${args.universe}`);
  if (!Number.isFinite(args.limit) || args.limit <= 0) throw new Error(`--limit must be positive.`);
  if (args.candidateLimit !== null && (!Number.isFinite(args.candidateLimit) || args.candidateLimit <= 0)) {
    throw new Error(`--candidateLimit must be positive when provided.`);
  }

  return args;
}

function isReplayError(result: ReplayOutcome): result is ReplayTradingDayCliError {
  return typeof result === "object" && result !== null && "outcome" in result;
}

function entryTimeBucket(iso: string): string {
  const date = new Date(iso);
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  const buckets = [
    [13 * 60 + 30, 14 * 60 + 30, "13:30-14:30"],
    [14 * 60 + 30, 15 * 60 + 30, "14:30-15:30"],
    [15 * 60 + 30, 16 * 60 + 30, "15:30-16:30"],
    [16 * 60 + 30, 17 * 60 + 30, "16:30-17:30"],
    [17 * 60 + 30, 18 * 60 + 30, "17:30-18:30"],
    [18 * 60 + 30, 19 * 60 + 30, "18:30-19:30"],
    [19 * 60 + 30, 20 * 60, "19:30-20:00"],
  ] as const;
  return buckets.find(([start, end]) => minutes >= start && minutes < end)?.[2] ?? "outside-session";
}

function scoreBucket(score: number | null): string {
  if (score === null) return "no-score";
  if (score < 60) return "<60";
  if (score < 65) return "60-64";
  if (score < 70) return "65-69";
  if (score < 75) return "70-74";
  if (score < 80) return "75-79";
  return ">=80";
}

function arrayFromTimelineField<T extends { state?: string; passed?: boolean; setup?: string; scanner?: string }>(
  value: unknown,
  predicate: (item: T) => boolean,
  name: (item: T) => string | undefined,
): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is T => typeof item === "object" && item !== null && predicate(item as T))
    .map((item) => name(item))
    .filter((item): item is string => Boolean(item));
}

function buildTradeAttributions(result: ReplayTradingDayCliResult): TradeAttribution[] {
  return result.trades.map((trade) => {
    const signalRow = [...result.timeline]
      .reverse()
      .find((row) => row.barTime <= trade.entryAt && row.decision === "ENTER");
    const quality = signalRow?.quality as { scoreCard?: { total?: number } } | null | undefined;
    const score = quality?.scoreCard?.total ?? null;
    const scanners = arrayFromTimelineField(signalRow?.scanner, (item) => item.passed === true, (item) => item.scanner);
    const setups = arrayFromTimelineField(signalRow?.setup, (item) => item.state === "triggered", (item) => item.setup);

    return {
      symbol: trade.symbol,
      signalAt: signalRow?.barTime ?? null,
      entryAt: trade.entryAt,
      exitAt: trade.exitAt,
      entryBucket: entryTimeBucket(trade.entryAt),
      exitReason: trade.exitReason ?? "open",
      pnl: Number(trade.realizedPnl),
      mae: Number(trade.mae),
      mfe: Number(trade.mfe),
      score,
      scoreBucket: scoreBucket(score),
      scanners,
      setups,
      primaryScanner: scanners[0] ?? "none",
      primarySetup: setups[0] ?? "none",
    };
  });
}

function profileSummary(result: ReplayOutcome): ProfileRunSummary {
  if (isReplayError(result)) {
    return {
      ok: false,
      error: result.message,
      realizedPnl: null,
      unrealizedPnl: null,
      maxDrawdown: null,
      trades: null,
      wins: null,
      losses: null,
      verdict: "ERROR",
      dominantBlockers: [],
      tradesDetail: [],
      attributions: [],
    };
  }

  return {
    ok: true,
    error: null,
    realizedPnl: Number(result.summary.realizedPnl),
    unrealizedPnl: Number(result.summary.unrealizedPnl),
    maxDrawdown: Number(result.summary.maxDrawdown),
    trades: result.summary.trades,
    wins: result.summary.wins,
    losses: result.summary.losses,
    verdict: result.summary.verdict,
    dominantBlockers: result.report.dominantBlockers.slice(0, 5),
    tradesDetail: result.trades.map((trade) => ({
      entryAt: trade.entryAt,
      exitAt: trade.exitAt,
      realizedPnl: trade.realizedPnl,
      mae: trade.mae,
      mfe: trade.mfe,
      exitReason: trade.exitReason,
    })),
    attributions: buildTradeAttributions(result),
  };
}

async function resolveSymbols(args: CliArgs): Promise<string[]> {
  if (args.symbols && args.symbols.length > 0) return [...new Set(args.symbols)];

  if (args.universe === "gainers") return getDayGainersMarketSymbols(args.limit);
  if (args.universe === "most-active") return getMostActiveMarketSymbols(args.limit);

  return getMandateEligibleMarketSymbols({
    profile: resolveReplayProfile(args.profile),
    limit: args.limit,
    candidateLimit: args.candidateLimit ?? undefined,
    sortBy: "dayvolume",
    accountId: null,
  });
}

async function runProfileReplay(args: CliArgs, symbol: string, profile: string): Promise<ReplayOutcome> {
  const result = await runReplayTradingDayFromCli({
    profile,
    symbol,
    date: args.date,
    balance: args.balance,
    interval: args.interval,
    json: true,
    help: false,
  }, {
    marketDataService,
    now: new Date(`${args.date}T23:59:59.000Z`),
  });

  if ("mode" in result) return { outcome: "ERROR", message: "Unexpected batch result for single-symbol replay" };
  return result;
}

async function analyzeSymbol(args: CliArgs, symbol: string): Promise<ReplaySummary> {
  const [baselineResult, candidateResult] = await Promise.all([
    runProfileReplay(args, symbol, args.profile),
    args.compareProfile ? runProfileReplay(args, symbol, args.compareProfile) : Promise.resolve(null),
  ]);

  const baseline = profileSummary(baselineResult);
  const candidate = candidateResult ? profileSummary(candidateResult) : null;
  const deltaPnl = baseline.realizedPnl !== null && candidate && candidate.realizedPnl !== null
    ? candidate.realizedPnl - baseline.realizedPnl
    : null;
  const deltaTrades = baseline.trades !== null && candidate && candidate.trades !== null
    ? candidate.trades - baseline.trades
    : null;
  const deltaLosses = baseline.losses !== null && candidate && candidate.losses !== null
    ? candidate.losses - baseline.losses
    : null;

  return { symbol, baseline, candidate, deltaPnl, deltaTrades, deltaLosses };
}

function formatMoney(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "ERR";
  return `${value >= 0 ? "+" : ""}${value.toFixed(4)}`;
}

function pad(value: unknown, width: number): string {
  return String(value).padStart(width);
}

function blockerText(summary: ProfileRunSummary): string {
  if (summary.error) return summary.error;
  return summary.dominantBlockers.slice(0, 3).map((blocker) => `${blocker.count}x ${blocker.reason}`).join("; ");
}

function tradeText(summary: ProfileRunSummary): string {
  if (summary.tradesDetail.length === 0) return "-";
  return summary.tradesDetail
    .map((trade) => `${trade.entryAt.slice(11, 16)}→${trade.exitAt?.slice(11, 16) ?? "OPEN"} ${trade.realizedPnl} ${trade.exitReason ?? "open"}`)
    .join(" | ");
}

function aggregateAttributions(trades: TradeAttribution[], keyFn: (trade: TradeAttribution) => string): AttributionAggregate[] {
  const buckets = new Map<string, AttributionAggregate>();
  for (const trade of trades) {
    const key = keyFn(trade);
    const current = buckets.get(key) ?? { key, trades: 0, wins: 0, losses: 0, pnl: 0, mae: 0, mfe: 0 };
    current.trades += 1;
    if (trade.pnl > 0) current.wins += 1;
    if (trade.pnl < 0) current.losses += 1;
    current.pnl += trade.pnl;
    current.mae += trade.mae;
    current.mfe += trade.mfe;
    buckets.set(key, current);
  }
  return [...buckets.values()].sort((a, b) => a.pnl - b.pnl || b.trades - a.trades || a.key.localeCompare(b.key));
}

function printAttributionSection(title: string, aggregates: AttributionAggregate[]): void {
  if (aggregates.length === 0) return;
  console.log(`\n${title}`);
  console.log("-".repeat(title.length));
  console.log(`${pad("Bucket", 22)} ${pad("Trades", 6)} ${pad("W/L", 7)} ${pad("Win%", 6)} ${pad("P&L", 10)} ${pad("Avg", 10)} ${pad("Avg MAE", 10)} ${pad("Avg MFE", 10)}`);
  for (const item of aggregates) {
    const winRate = item.trades > 0 ? `${((item.wins / item.trades) * 100).toFixed(0)}%` : "-";
    console.log(`${pad(item.key, 22)} ${pad(item.trades, 6)} ${pad(`${item.wins}/${item.losses}`, 7)} ${pad(winRate, 6)} ${pad(formatMoney(item.pnl), 10)} ${pad(formatMoney(item.pnl / item.trades), 10)} ${pad(formatMoney(item.mae / item.trades), 10)} ${pad(formatMoney(item.mfe / item.trades), 10)}`);
  }
}

function printTradeAttribution(rows: ReplaySummary[], useCandidate: boolean): void {
  const trades = rows.flatMap((row) => (useCandidate ? row.candidate : row.baseline)?.attributions ?? []);
  if (trades.length === 0) return;

  console.log("\nTrade attribution");
  console.log("=================");
  printAttributionSection("By primary setup", aggregateAttributions(trades, (trade) => trade.primarySetup));
  printAttributionSection("By primary scanner", aggregateAttributions(trades, (trade) => trade.primaryScanner));
  printAttributionSection("By entry time", aggregateAttributions(trades, (trade) => trade.entryBucket));
  printAttributionSection("By exit reason", aggregateAttributions(trades, (trade) => trade.exitReason));
  printAttributionSection("By score bucket", aggregateAttributions(trades, (trade) => trade.scoreBucket));
}

function printTable(args: CliArgs, symbols: string[], rows: ReplaySummary[]): void {
  console.log(`Replay analysis — ${args.date} (${args.interval})`);
  console.log(`Profile:        ${args.profile}`);
  if (args.compareProfile) console.log(`Compare:        ${args.compareProfile}`);
  console.log(`Balance:        $${args.balance}`);
  console.log(`Symbols:        ${symbols.length} (${symbols.join(", ")})`);
  console.log("");

  const sorted = [...rows].sort((a, b) => (b.deltaPnl ?? b.baseline.realizedPnl ?? -Infinity) - (a.deltaPnl ?? a.baseline.realizedPnl ?? -Infinity));
  if (args.compareProfile) {
    console.log(`${pad("Symbol", 10)} ${pad("Base", 10)} ${pad("Cand", 10)} ${pad("Delta", 10)} ${pad("Trd", 7)} ${pad("Loss", 7)} ${pad("Verdict", 24)}  Trades`);
    for (const row of sorted) {
      console.log(`${pad(row.symbol, 10)} ${pad(formatMoney(row.baseline.realizedPnl), 10)} ${pad(formatMoney(row.candidate?.realizedPnl ?? null), 10)} ${pad(formatMoney(row.deltaPnl), 10)} ${pad(`${row.baseline.trades ?? "E"}->${row.candidate?.trades ?? "E"}`, 7)} ${pad(`${row.baseline.losses ?? "E"}->${row.candidate?.losses ?? "E"}`, 7)} ${pad(`${row.baseline.verdict}->${row.candidate?.verdict ?? "ERROR"}`, 24)}  ${tradeText(row.candidate ?? row.baseline)}`);
    }
  } else {
    console.log(`${pad("Symbol", 10)} ${pad("P&L", 10)} ${pad("Trades", 7)} ${pad("W/L", 7)} ${pad("DD", 10)} ${pad("Verdict", 20)}  Trades`);
    for (const row of sorted) {
      console.log(`${pad(row.symbol, 10)} ${pad(formatMoney(row.baseline.realizedPnl), 10)} ${pad(row.baseline.trades ?? "E", 7)} ${pad(`${row.baseline.wins ?? "E"}/${row.baseline.losses ?? "E"}`, 7)} ${pad(formatMoney(row.baseline.maxDrawdown), 10)} ${pad(row.baseline.verdict, 20)}  ${tradeText(row.baseline)}`);
    }
  }

  const valid = rows.filter((row) => row.baseline.realizedPnl !== null && (!args.compareProfile || row.candidate?.realizedPnl !== null));
  const baselineTotal = valid.reduce((sum, row) => sum + (row.baseline.realizedPnl ?? 0), 0);
  const candidateTotal = valid.reduce((sum, row) => sum + (row.candidate?.realizedPnl ?? 0), 0);
  const improved = valid.filter((row) => (row.deltaPnl ?? 0) > 1e-9).length;
  const worsened = valid.filter((row) => (row.deltaPnl ?? 0) < -1e-9).length;
  const unchanged = valid.length - improved - worsened;

  console.log("\nAggregate");
  console.log("---------");
  console.log(`Valid symbols:  ${valid.length}/${rows.length}`);
  console.log(`Baseline P&L:   ${formatMoney(baselineTotal)}`);
  if (args.compareProfile) {
    console.log(`Candidate P&L:  ${formatMoney(candidateTotal)}`);
    console.log(`Delta:          ${formatMoney(candidateTotal - baselineTotal)}`);
    console.log(`Improved/Worse/Unchanged: ${improved}/${worsened}/${unchanged}`);
  }

  printTradeAttribution(rows, Boolean(args.compareProfile));

  const noTradeRows = rows.filter((row) => row.baseline.trades === 0 && (!row.candidate || row.candidate.trades === 0));
  if (noTradeRows.length > 0) {
    console.log("\nNo-trade dominant blockers");
    console.log("--------------------------");
    for (const row of noTradeRows.slice(0, 12)) console.log(`${row.symbol}: ${blockerText(row.candidate ?? row.baseline)}`);
    if (noTradeRows.length > 12) console.log(`... ${noTradeRows.length - 12} more`);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const symbols = await resolveSymbols(args);
  if (symbols.length === 0) throw new Error("No symbols resolved for replay analysis.");

  const rows: ReplaySummary[] = [];
  for (const symbol of symbols) {
    process.stderr.write(`[replay-analysis] ${symbol}\n`);
    rows.push(await analyzeSymbol(args, symbol));
  }

  if (args.json) {
    process.stdout.write(JSON.stringify({ args, symbols, rows }, null, 2) + "\n");
    return;
  }

  printTable(args, symbols, rows);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
