/**
 * Live scanner: runs `profile-blocker-stats.ts` against the gainers universe on
 * a recurring interval, then prints a compact watch/PASSED list with diff
 * detection versus the previous tick. Read-only — never creates trades —
 * so it can run alongside the order monitor.
 *
 * Usage:
 *   pnpm exec tsx scripts/live-scan-gainers.ts \
 *     --userId <id> --accountId <id> \
 *     [--interval-seconds 60] [--limit 30] [--max-ticks N] [--universe gainers]
 *
 * Stop with Ctrl-C, or pass --max-ticks N to stop after N cycles.
 */

import { prisma } from "../lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  DECISION_BARS_INTERVAL,
  DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE,
  MAX_BARS_FOR_RULES_ENGINE,
  MAX_NEWS_FOR_RULES_ENGINE,
  getCompletedDailyBarsForMandate,
  getCompletedDecisionBars,
} from "../lib/trading-engine/shadow-analysis";
import {
  deriveDefaultEntryPlanner,
  generateRulesBasedStockAnalysisWithEvidence,
  type RulesBasedDecisionEvidence,
} from "../lib/trading-engine/rules-analysis";
import {
  resolveTradingProfileSnapshot,
  type TradingProfileSnapshot,
} from "../lib/trading-engine/trading-profile";
import {
  getDayGainersMarketSymbols,
  getMostActiveMarketSymbols,
} from "../lib/trading-engine/market-active-symbols";

type Universe = "most-active" | "gainers";

type CliArgs = {
  userId: string;
  accountId: string;
  intervalSeconds: number;
  limit: number;
  maxTicks: number | null;
  universe: Universe;
};

type SymbolState = {
  firstGate: string;
  score: number | null;
  rec: string;
  price: number | null;
  symbol: string;
  reason: string;
};

const FAIL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /currency is not cad/i, label: "MANDATE: currency not CAD" },
  { pattern: /price is outside cad/i, label: "MANDATE: price outside CAD range" },
  { pattern: /adv\d+ is below/i, label: "MANDATE: ADV20 below threshold" },
  { pattern: /median dollar volume is below/i, label: "MANDATE: median $ volume below threshold" },
  { pattern: /rvol .*below/i, label: "SCANNER: RVOL below threshold" },
  { pattern: /not above both vwap and ema20/i, label: "SCANNER: not above VWAP & EMA20" },
  { pattern: /next-level headroom is below/i, label: "SCANNER: headroom below threshold" },
  { pattern: /price is not near recent resistance/i, label: "SCANNER: price not near resistance" },
  { pattern: /recent lows are not rising/i, label: "SCANNER: recent lows not rising" },
  { pattern: /daily change is not above/i, label: "SCANNER: daily change below threshold" },
  { pattern: /latest volume.*is not above previous volume/i, label: "SCANNER: volume not increasing" },
  { pattern: /quote volume is below/i, label: "SCANNER: quote volume below threshold" },
  { pattern: /reward.*below|stoploss.*below|min.*cents/i, label: "PLANNER: cents below minimum" },
  { pattern: /entry chase exceeds/i, label: "PLANNER: entry chase > ATR limit" },
  { pattern: /stop distance is outside/i, label: "PLANNER: stop outside ATR range" },
];

function usage(): string {
  return [
    "Usage: pnpm exec tsx scripts/live-scan-gainers.ts [options]",
    "",
    "Options:",
    "  --userId <id>              Account owner",
    "  --accountId <id>           Account id",
    "  --interval-seconds <n>     Seconds between scans (default 60)",
    "  --limit <n>                Number of symbols to scan (default 30)",
    "  --universe <id>            most-active | gainers (default gainers)",
    "  --max-ticks <n>            Stop after N cycles (default: run forever)",
    "  --help                     Show this help",
  ].join("\n");
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    userId: "",
    accountId: "",
    intervalSeconds: 60,
    limit: 30,
    maxTicks: null,
    universe: "gainers",
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--userId":
        args.userId = String(argv[++i] ?? "");
        break;
      case "--accountId":
        args.accountId = String(argv[++i] ?? "");
        break;
      case "--interval-seconds":
        args.intervalSeconds = Number(argv[++i] ?? 60);
        break;
      case "--limit":
        args.limit = Number(argv[++i] ?? 30);
        break;
      case "--max-ticks":
        args.maxTicks = Number(argv[++i] ?? 0) || null;
        break;
      case "--universe":
        args.universe = String(argv[++i] ?? "gainers") as Universe;
        break;
      case "--help":
      case "-h":
        throw new Error(usage());
      default:
        throw new Error(`Unknown argument: ${arg}\n\n${usage()}`);
    }
  }
  if (!args.userId || !args.accountId) {
    throw new Error("Missing required --userId / --accountId.\n\n" + usage());
  }
  if (!Number.isFinite(args.intervalSeconds) || args.intervalSeconds < 5) {
    throw new Error("--interval-seconds must be >= 5 (avoids API rate-limits)");
  }
  if (args.universe !== "most-active" && args.universe !== "gainers") {
    throw new Error(`Invalid --universe: ${args.universe}`);
  }
  return args;
}

function isFailReason(reason: string): boolean {
  for (const entry of FAIL_PATTERNS) {
    if (entry.pattern.test(reason)) return true;
  }
  return false;
}

function onlyFailReasons(reasons: string[]): string[] {
  return reasons.filter(isFailReason);
}

function classifyFirstGate(evidence: RulesBasedDecisionEvidence | null, minScore: number) {
  if (!evidence) return { gate: "NO_BARS", reason: "no evidence" };

  const mandateReasons = evidence.mandate?.reasons ?? [];
  if (!evidence.mandate?.passed) {
    const fails = onlyFailReasons(mandateReasons);
    return {
      gate: "MANDATE_FAIL",
      reason: fails[0] ?? mandateReasons[0] ?? "mandate",
    };
  }
  const dataReasons = evidence.dataQuality?.reasons ?? [];
  if (!evidence.dataQuality?.passed) {
    const fails = onlyFailReasons(dataReasons);
    return {
      gate: "DATA_FAIL",
      reason: fails[0] ?? dataReasons[0] ?? "data",
    };
  }
  const scanners = evidence.scannerHits ?? [];
  const passedScanners = scanners.filter((s) => s.passed);
  if (passedScanners.length === 0) {
    const allFails = scanners.flatMap((s) => s.reasons);
    const labeled = allFails.find(isFailReason);
    return { gate: "NO_SCANNER", reason: labeled ?? "no scanner passed" };
  }
  const setups = evidence.setupSignals ?? [];
  const triggered = setups.filter((s) => s.state === "triggered");
  if (triggered.length === 0) {
    return { gate: "NO_TRIGGERED_SETUP", reason: "no setup triggered" };
  }
  const scoreCard = evidence.quality?.scoreCard;
  if (!scoreCard) return { gate: "NO_SCORE_COMPUTED", reason: "no score card" };
  if (scoreCard.total < minScore) {
    return {
      gate: "SCORE_BELOW",
      reason: `score ${scoreCard.total} < ${minScore}`,
    };
  }
  const plannerReasons = evidence.quality?.rejectedReasons ?? [];
  if (plannerReasons.length > 0) {
    const labeled = plannerReasons.find(isFailReason);
    return { gate: "PLANNER_REJECT", reason: labeled ?? plannerReasons[0] };
  }
  return { gate: "PASSED", reason: `score ${scoreCard.total} ≥ ${minScore}` };
}

async function analyzeSymbol(
  symbol: string,
  profileSnapshot: TradingProfileSnapshot,
): Promise<SymbolState> {
  const now = new Date();
  const [quote, barsResult, dailyResult, news] = await Promise.all([
    marketDataService.getQuote(symbol),
    marketDataService.getBars(symbol, DECISION_BARS_INTERVAL, "1mo"),
    marketDataService.getBars(symbol, "1d", DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE),
    marketDataService.getNews(symbol, MAX_NEWS_FOR_RULES_ENGINE),
  ]);
  const bars = getCompletedDecisionBars(barsResult.bars, quote.marketState, now).slice(-MAX_BARS_FOR_RULES_ENGINE);
  const dailyBars = getCompletedDailyBarsForMandate(dailyResult.bars, quote.marketState, now);

  const { decisionEvidence } = generateRulesBasedStockAnalysisWithEvidence({
    symbol,
    quote,
    bars,
    dailyBars,
    news: news.slice(0, MAX_NEWS_FOR_RULES_ENGINE),
    interval: DECISION_BARS_INTERVAL,
    mandateInterval: DECISION_BARS_INTERVAL,
    planner: deriveDefaultEntryPlanner(bars, quote, profileSnapshot),
    hardGateContext: { isSandboxAccount: true },
    tradingProfile: profileSnapshot,
    now,
  });

  const { gate, reason } = classifyFirstGate(decisionEvidence, profileSnapshot.quality.minScore);

  return {
    symbol,
    firstGate: gate,
    score: decisionEvidence.quality?.scoreCard?.total ?? null,
    rec: gate === "PASSED" ? "bullish" : "neutral",
    price: quote.price > 0 ? Number(quote.price.toFixed(4)) : null,
    reason: reason.length > 80 ? reason.slice(0, 77) + "..." : reason,
  };
}

async function loadProfile(userId: string, accountId: string): Promise<TradingProfileSnapshot | null> {
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId, accountId },
    include: { activeVersion: true },
  });
  if (!profile?.activeVersion) return null;
  return resolveTradingProfileSnapshot(profile.activeVersion.config as never);
}

async function fetchUniverse(limit: number, universe: Universe): Promise<string[]> {
  return universe === "gainers"
    ? getDayGainersMarketSymbols(limit)
    : getMostActiveMarketSymbols(limit);
}

function printTickHeader(args: CliArgs, tick: number, universeSize: number) {
  console.log(`\n────── tick ${tick}  ${new Date().toISOString()}  universe=${args.universe} (${universeSize}) ──────`);
}

function printTickTable(states: SymbolState[], prevStates: Map<string, SymbolState> | null) {
  // Sort: PASSED first, then watch (constructive scores), then rest
  const rank = (s: SymbolState) => {
    if (s.firstGate === "PASSED") return 0;
    if (s.firstGate === "PLANNER_REJECT" && s.score !== null && s.score >= 50) return 1;
    if (s.firstGate === "NO_TRIGGERED_SETUP") return 2;
    if (s.firstGate === "PLANNER_REJECT") return 3;
    return 4;
  };
  const sorted = [...states].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return (b.score ?? -1) - (a.score ?? -1);
  });

  const W = (s: string, n = 9) => s.padEnd(n).slice(0, n);
  console.log(
    `${W("symbol", 9)}${W("gate", 22)}${W("score", 6)}${W("price", 9)}${W("Δ", 18)}reason`,
  );
  for (const s of sorted) {
    const score = s.score !== null ? String(s.score).padStart(5) : " -  ";
    const price = s.price !== null ? String(s.price).padStart(8) : "    -  ";
    const prev = prevStates?.get(s.symbol);
    let delta = "          ";
    if (prev) {
      if (prev.firstGate !== s.firstGate) {
        delta = `${prev.firstGate.slice(0, 5)}→${s.firstGate.slice(0, 9)}`;
      } else if (prev.score !== s.score) {
        delta = `score ${prev.score ?? "?"}→${s.score ?? "?"}`;
      } else {
        delta = "same";
      }
    } else {
      delta = "new";
    }
    console.log(
      `${W(s.symbol, 9)}${W(s.firstGate, 22)}${score} ${price} ${W(delta, 18)}${s.reason}`,
    );
  }
}

function printDiff(states: SymbolState[], prevStates: Map<string, SymbolState> | null) {
  if (!prevStates) {
    console.log("(first tick — no diff)");
    return;
  }
  const changes: string[] = [];
  for (const s of states) {
    const prev = prevStates.get(s.symbol);
    if (!prev) {
      changes.push(`+ NEW ${s.symbol} → ${s.firstGate}${s.score !== null ? ` (score=${s.score})` : ""}`);
    } else if (prev.firstGate !== s.firstGate) {
      const arrow = s.firstGate === "PASSED" ? "↑" :
                    prev.firstGate === "PASSED" ? "↓" : " ";
      if (s.firstGate === "PASSED") {
        changes.push(`[ALERT] ↑ PASSED ${s.symbol} score=${s.score ?? "?"} prev=${prev.firstGate}`);
      } else if (prev.firstGate === "PASSED") {
        changes.push(`[REVERT] ↓ ${s.symbol} was PASSED, now ${s.firstGate}`);
      } else {
        changes.push(`${arrow} ${s.symbol}: ${prev.firstGate} → ${s.firstGate}`);
      }
    } else if (prev.score !== s.score) {
      const d = (s.score ?? 0) - (prev.score ?? 0);
      const sign = d > 0 ? "+" : "";
      changes.push(`~ ${s.symbol} score ${prev.score ?? "?"}→${s.score ?? "?"} (${sign}${d})`);
    }
  }
  // Disappeared from universe
  for (const [sym, prev] of prevStates) {
    if (!states.find((s) => s.symbol === sym)) {
      changes.push(`- GONE ${sym} (no longer in top-${prevStates.size} — was ${prev.firstGate})`);
    }
  }
  if (changes.length === 0) console.log("(no gate changes)");
  else for (const c of changes) console.log(c);
}

let stopFlag = false;
function installShutdown() {
  const handler = () => {
    if (stopFlag) return;
    stopFlag = true;
    console.log("\n[scan] shutdown requested — finishing current tick, then exiting");
  };
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  installShutdown();

  const profileSnapshot = await loadProfile(args.userId, args.accountId);
  if (!profileSnapshot) {
    throw new Error(
      `No active trading profile for userId=${args.userId} accountId=${args.accountId}. ` +
        `Activate a version first.`,
    );
  }
  console.log(`[scan] profile v=${profileSnapshot.profileVersionId} minScore=${profileSnapshot.quality.minScore} windowBars=${profileSnapshot.observation.windowBars}`);
  console.log(
    `[scan] interval=${args.intervalSeconds}s universe=${args.universe} limit=${args.limit}${args.maxTicks ? ` max-ticks=${args.maxTicks}` : " (Ctrl-C to stop)"}`,
  );

  let prevStates: Map<string, SymbolState> | null = null;
  let tick = 0;
  while (!stopFlag) {
    if (args.maxTicks !== null && tick >= args.maxTicks) break;
    tick += 1;
    try {
      const symbols = await fetchUniverse(args.limit, args.universe);
      const states: SymbolState[] = [];
      for (const symbol of symbols) {
        try {
          states.push(await analyzeSymbol(symbol, profileSnapshot));
        } catch (err) {
          states.push({
            symbol,
            firstGate: "ERROR",
            score: null,
            rec: "neutral",
            price: null,
            reason: err instanceof Error ? err.message.slice(0, 60) : "error",
          });
        }
      }

      const stateMap = new Map(states.map((s) => [s.symbol, s]));
      printTickHeader(args, tick, states.length);
      printDiff(states, prevStates);
      printTickTable(states, prevStates);

      prevStates = stateMap;
    } catch (err) {
      console.error(`[scan] tick ${tick} error:`, err instanceof Error ? err.message : err);
    }

    if (args.maxTicks !== null && tick >= args.maxTicks) break;
    if (stopFlag) break;
    await sleep(args.intervalSeconds * 1000);
  }

  console.log(`[scan] stopped after ${tick} tick(s).`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
