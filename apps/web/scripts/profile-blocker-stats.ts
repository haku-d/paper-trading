/**
 * Diagnostic tool: runs the trading engine against the most-active TSX
 * universe and tallies the first-failing gate per symbol plus the dominant
 * sub-reason. Use this to decide which profile knob is the actual bottleneck.
 *
 * Usage:
 *   pnpm exec tsx scripts/profile-blocker-stats.ts [--limit 50] [--symbol TLO.TO]
 *
 * The script does NOT persist analyses or trigger autonomous paper entries —
 * it only invokes the rules engine directly so we measure profile gates, not
 * hard-gate context or cooldown state.
 */

import {
  getDayGainersMarketSymbols,
  getMostActiveMarketSymbols,
} from "../lib/trading-engine/market-active-symbols";
import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  DECISION_BARS_INTERVAL,
  DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE,
  MAX_BARS_FOR_RULES_ENGINE,
  MAX_NEWS_FOR_RULES_ENGINE,
  getCompletedDailyBarsForMandate,
  getCompletedDecisionBars,
} from "../lib/trading-engine/shadow-analysis";
import { getLatestBarTime } from "../lib/trading-engine/persistence";
import {
  deriveDefaultEntryPlanner,
  generateRulesBasedStockAnalysisWithEvidence,
  type RulesBasedDecisionEvidence,
} from "../lib/trading-engine/rules-analysis";
import { resolveTradingProfileSnapshot } from "../lib/trading-engine/trading-profile";
import { prisma } from "../lib/db";

type CliArgs = {
  limit: number;
  symbolFilter: string | null;
  userId: string;
  accountId: string;
  universe: "most-active" | "gainers";
};

type FirstGate =
  | "PASSED"
  | "MANDATE_FAIL"
  | "DATA_FAIL"
  | "NO_SCANNER_PASSED"
  | "NO_TRIGGERED_SETUP"
  | "NO_SCORE_COMPUTED"
  | "SCORE_BELOW_THRESHOLD"
  | "PLANNER_REJECT"
  | "ENTRY_WINDOW_CLOSED"
  | "NO_BARS"
  | "ERROR";

type SymbolResult = {
  symbol: string;
  firstGate: FirstGate;
  dominantReason: string;
  score: number | null;
  recommendation: string;
  isConstructiveWatch: boolean;
  latestBarAt: string | null;
  subReasons: string[];
  failBuckets: string[];
};

function usage(): string {
  return [
    "Usage: pnpm exec tsx scripts/profile-blocker-stats.ts [options]",
    "",
    "Options:",
    "  --limit <n>          Number of symbols to scan (default 50)",
    "  --universe <id>      most-active | gainers (default most-active)",
    "  --symbol <sym>       Analyze a single symbol instead of the universe",
    "  --userId <id>        Override user id (default: sandbox account owner)",
    "  --accountId <id>     Override account id",
    "  --help               Show this help",
  ].join("\n");
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    limit: 50,
    symbolFilter: null,
    userId: "",
    accountId: "",
    universe: "most-active",
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--limit":
        args.limit = Number(argv[++i] ?? 50);
        break;
      case "--universe":
        args.universe = String(argv[++i] ?? "most-active") as CliArgs["universe"];
        break;
      case "--symbol":
        args.symbolFilter = String(argv[++i] ?? "").toUpperCase();
        break;
      case "--userId":
        args.userId = String(argv[++i] ?? "");
        break;
      case "--accountId":
        args.accountId = String(argv[++i] ?? "");
        break;
      case "--help":
      case "-h":
        throw new Error(usage());
      default:
        throw new Error(`Unknown argument: ${arg}\n\n${usage()}`);
    }
  }
  if (!Number.isFinite(args.limit) || args.limit < 1) {
    throw new Error(`Invalid --limit: ${args.limit}`);
  }
  if (args.universe !== "most-active" && args.universe !== "gainers") {
    throw new Error(`Invalid --universe: ${args.universe}`);
  }
  return args;
}

function normalizeReasons(reasons: string[]): string[] {
  return reasons.filter((reason) => typeof reason === "string" && reason.trim().length > 0);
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

function classifyFirstGate(
  evidence: RulesBasedDecisionEvidence | null,
  minScore: number,
  recommendation: string,
): { gate: FirstGate; reason: string; subReasons: string[]; isConstructiveWatch: boolean } {
  const isConstructiveWatch = recommendation === "watch";

  if (!evidence) {
    return {
      gate: "NO_BARS",
      reason: "engine produced no evidence (insufficient bars?)",
      subReasons: [],
      isConstructiveWatch,
    };
  }

  const mandateReasonsAll = normalizeReasons(evidence.mandate?.reasons ?? []);
  const mandateFailReasons = onlyFailReasons(mandateReasonsAll);
  if (!evidence.mandate?.passed) {
    return {
      gate: "MANDATE_FAIL",
      reason: mandateFailReasons[0] ?? mandateReasonsAll[0] ?? "mandate failed",
      subReasons: mandateFailReasons,
      isConstructiveWatch,
    };
  }

  const dataReasonsAll = normalizeReasons(evidence.dataQuality?.reasons ?? []);
  const dataFailReasons = onlyFailReasons(dataReasonsAll);
  if (!evidence.dataQuality?.passed) {
    return {
      gate: "DATA_FAIL",
      reason: dataFailReasons[0] ?? dataReasonsAll[0] ?? "data quality failed",
      subReasons: dataFailReasons,
      isConstructiveWatch,
    };
  }

  const scannerHits = evidence.scannerHits ?? [];
  const passedScanners = scannerHits.filter((hit) => hit.passed);
  if (passedScanners.length === 0) {
    const scannerReasons = scannerHits.flatMap((hit) => normalizeReasons(hit.reasons));
    return {
      gate: "NO_SCANNER_PASSED",
      reason: scannerReasons[0] ?? "no scanner passed",
      subReasons: scannerReasons,
      isConstructiveWatch,
    };
  }

  const setupSignals = evidence.setupSignals ?? [];
  const triggeredSetups = setupSignals.filter((signal) => signal.state === "triggered");
  if (triggeredSetups.length === 0) {
    const states = setupSignals.map((signal) => `${signal.setup}=${signal.state}`).join(", ");
    return {
      gate: "NO_TRIGGERED_SETUP",
      reason: states.length === 0 ? "no setup signals evaluated" : states,
      subReasons: setupSignals.flatMap((signal) => normalizeReasons(signal.reasons)),
      isConstructiveWatch,
    };
  }

  const quality = evidence.quality;
  if (!quality?.scoreCard) {
    return {
      gate: "NO_SCORE_COMPUTED",
      reason: "score card missing",
      subReasons: [],
      isConstructiveWatch,
    };
  }

  if (quality.scoreCard.total < minScore) {
    const factorReasons = quality.scoreCard.factors.map(
      (factor) => `${factor.name}=${factor.score}/${factor.max}`,
    );
    return {
      gate: "SCORE_BELOW_THRESHOLD",
      reason: `score ${quality.scoreCard.total} < ${minScore}`,
      subReasons: factorReasons,
      isConstructiveWatch,
    };
  }

  const plannerReasons = normalizeReasons(quality.rejectedReasons ?? []);
  if (plannerReasons.length > 0) {
    return {
      gate: "PLANNER_REJECT",
      reason: plannerReasons[0],
      subReasons: plannerReasons,
      isConstructiveWatch,
    };
  }

  return {
    gate: "PASSED",
    reason: `score ${quality.scoreCard.total} >= ${minScore}`,
    subReasons: [],
    isConstructiveWatch,
  };
}

const FAIL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /currency is not cad/i, label: "MANDATE: currency not CAD" },
  { pattern: /instrument is not a common share/i, label: "MANDATE: not a common share" },
  { pattern: /not confirmed.*xtse|appears to be tsxv/i, label: "MANDATE: not XTSE-only / TSXV" },
  { pattern: /price is outside cad/i, label: "MANDATE: price outside CAD range" },
  { pattern: /daily interval is not allowed/i, label: "MANDATE: daily interval used" },
  { pattern: /short planner direction/i, label: "MANDATE: short planner direction" },
  { pattern: /fewer than.*daily bars/i, label: "MANDATE: <20 daily bars" },
  { pattern: /adv\d+ is below/i, label: "MANDATE: ADV20 below threshold" },
  { pattern: /median dollar volume is below/i, label: "MANDATE: median $ volume below threshold" },
  { pattern: /quote fields are missing/i, label: "DATA: quote fields missing/invalid" },
  { pattern: /bar history is missing|invalid ohlcv/i, label: "DATA: bar OHLCV missing/invalid" },
  { pattern: /bars are not strictly time-ordered/i, label: "DATA: bars not time-ordered" },
  { pattern: /quote timestamp is stale/i, label: "DATA: quote stale" },
  { pattern: /latest bar timestamp is stale/i, label: "DATA: latest bar stale" },
  { pattern: /xtse session is closed/i, label: "DATA: XTSE session closed" },
  { pattern: /quote price is contradictory/i, label: "DATA: quote contradictory to latest close" },
  { pattern: /rvol .*below/i, label: "SCANNER: RVOL below threshold" },
  { pattern: /daily change is not above/i, label: "SCANNER: daily change below threshold" },
  { pattern: /latest volume.*is not above previous volume/i, label: "SCANNER: volume not increasing" },
  { pattern: /quote volume is below/i, label: "SCANNER: quote volume below threshold" },
  { pattern: /price is not above both vwap and ema20/i, label: "SCANNER: not above VWAP & EMA20" },
  { pattern: /next-level headroom is below/i, label: "SCANNER: headroom below threshold" },
  { pattern: /recent lows are not rising/i, label: "SCANNER: recent lows not rising" },
  { pattern: /price is not near recent resistance/i, label: "SCANNER: price not near resistance" },
  { pattern: /atr is too wide/i, label: "SCANNER: ATR too wide" },
  { pattern: /reward.*below|stoploss.*below|min.*cents/i, label: "PLANNER: cents below minimum" },
  { pattern: /stop distance is outside/i, label: "PLANNER: stop outside ATR range" },
  { pattern: /entry chase exceeds/i, label: "PLANNER: entry chase > ATR limit" },
  { pattern: /nearest resistance prevents/i, label: "PLANNER: resistance headroom < 2R" },
  { pattern: /spread is above the configured maximum/i, label: "PLANNER: spread too wide" },
  { pattern: /entry window is closed/i, label: "PLANNER: entry window closed" },
];

function bucketFailReason(reason: string): string {
  for (const entry of FAIL_PATTERNS) {
    if (entry.pattern.test(reason)) return entry.label;
  }
  // Classify as non-fail (e.g. pass-text) so it shows up distinctly in the output.
  return `(pass) ${reason}`;
}

function collectFailPatternsForGate(gate: FirstGate, subReasons: string[]): string[] {
  if (gate === "NO_SCANNER_PASSED" || gate === "PLANNER_REJECT" || gate === "MANDATE_FAIL" || gate === "DATA_FAIL") {
    return subReasons.map(bucketFailReason);
  }
  return subReasons;
}

function chooseDominantSubReason(gate: FirstGate, subReasons: string[]): string {
  if (subReasons.length === 0) return "";
  switch (gate) {
    case "SCORE_BELOW_THRESHOLD": {
      const factors = subReasons
        .map((entry) => {
          const match = entry.match(/^(.*)=(\d+)\/(\d+)/);
          if (!match) return null;
          const [, name, score, max] = match;
          return { name, score: Number(score), max: Number(max), ratio: Number(score) / Number(max) };
        })
        .filter((value): value is { name: string; score: number; max: number; ratio: number } => value !== null);
      factors.sort((a, b) => a.ratio - b.ratio);
      return factors[0]
        ? `Weakest factor: ${factors[0].name} (${factors[0].score}/${factors[0].max})`
        : subReasons[0];
    }
    default:
      return subReasons[0];
  }
}

async function analyzeSymbol(
  symbol: string,
  profileSnapshot: ReturnType<typeof resolveTradingProfileSnapshot>,
  sharedNow: Date | null,
): Promise<SymbolResult> {
  const [quote, barsResult, dailyResult, news] = await Promise.all([
    marketDataService.getQuote(symbol),
    marketDataService.getBars(symbol, DECISION_BARS_INTERVAL, "1mo"),
    marketDataService.getBars(symbol, "1d", DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE),
    marketDataService.getNews(symbol, MAX_NEWS_FOR_RULES_ENGINE),
  ]);
  // `now` must be captured AFTER data fetching so quote/bar freshness checks
  // compare against the same instant the cache writes happened. Otherwise,
  // for later-loop symbols, `cached.updatedAt > now` makes `quoteAgeMs < 0`
  // and the >= 0 guard wrongly marks fresh quotes as stale.
  const now = sharedNow ?? new Date();

  const bars = getCompletedDecisionBars(barsResult.bars, quote.marketState, now).slice(-MAX_BARS_FOR_RULES_ENGINE);
  const dailyBars = getCompletedDailyBarsForMandate(dailyResult.bars, quote.marketState, now);
  const cappedNews = news.slice(0, MAX_NEWS_FOR_RULES_ENGINE);

  const derivedPlanner = deriveDefaultEntryPlanner(bars, quote, profileSnapshot);
  const { analysis, decisionEvidence } = generateRulesBasedStockAnalysisWithEvidence({
    symbol,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    interval: DECISION_BARS_INTERVAL,
    mandateInterval: DECISION_BARS_INTERVAL,
    planner: derivedPlanner,
    hardGateContext: { isSandboxAccount: true },
    tradingProfile: profileSnapshot,
    now,
  });

  const { gate, reason, subReasons, isConstructiveWatch } = classifyFirstGate(
    decisionEvidence,
    profileSnapshot.quality.minScore,
    analysis.recommendation,
  );

  return {
    symbol,
    firstGate: gate,
    dominantReason: chooseDominantSubReason(gate, subReasons.length > 0 ? subReasons : [reason]),
    score: decisionEvidence.quality?.scoreCard?.total ?? null,
    recommendation: analysis.recommendation,
    isConstructiveWatch,
    latestBarAt: getLatestBarTime(bars)?.toISOString() ?? null,
    subReasons,
    failBuckets: collectFailPatternsForGate(gate, subReasons.length > 0 ? subReasons : [reason]),
  };
}

async function resolveProfileSnapshot(userId: string, accountId: string) {
  const profile = await prisma.tradingProfile.findFirst({
    where: { userId, accountId },
    include: { activeVersion: true },
    orderBy: { createdAt: "asc" },
  });

  if (!profile?.activeVersion) {
    throw new Error(
      `No active trading profile found for userId=${userId} accountId=${accountId}. ` +
        "Activate a version first or pass --userId/--accountId that have one.",
    );
  }

  console.log(
    `Active profile: ${profile.name} (version ${profile.activeVersion.version}, status=${profile.activeVersion.status})`,
  );
  console.log(`Profile version id: ${profile.activeVersion.id}`);
  console.log(`quality.minScore = ${(profile.activeVersion.config as { quality: { minScore: number } }).quality.minScore}`);
  console.log("");

  return resolveTradingProfileSnapshot(
    profile.activeVersion.config as unknown as Parameters<typeof resolveTradingProfileSnapshot>[0],
  );
}

function printHistogram(results: SymbolResult[]) {
  const counts = new Map<FirstGate, number>();
  for (const result of results) {
    counts.set(result.firstGate, (counts.get(result.firstGate) ?? 0) + 1);
  }

  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const total = results.length;

  console.log("\n=== First-failing gate histogram ===");
  console.log("gate".padEnd(26) + " count  share");
  for (const [gate, count] of sorted) {
    console.log(
      gate.padEnd(26) + String(count).padStart(5) + "  " + ((count / total) * 100).toFixed(1) + "%",
    );
  }
  console.log("-".repeat(48));
  console.log("TOTAL".padEnd(26) + String(total).padStart(5));
}

function printFailPatternHistogram(results: SymbolResult[]) {
  const counts = new Map<string, number>();
  for (const result of results) {
    for (const bucket of result.failBuckets) {
      if (!bucket.startsWith("(pass)")) {
        counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
      }
    }
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);

  console.log("\n=== Distinct failure patterns (across all sub-reasons) ===");
  console.log("count  pattern");
  for (const [pattern, count] of sorted) {
    console.log(`${String(count).padStart(5)}×  ${pattern}`);
  }
}

function printSubReasonBuckets(results: SymbolResult[]) {
  console.log("\n=== Sub-reason buckets by first-failing gate ===");
  const buckets: Record<FirstGate, Map<string, number>> = {
    PASSED: new Map(),
    MANDATE_FAIL: new Map(),
    DATA_FAIL: new Map(),
    NO_SCANNER_PASSED: new Map(),
    NO_TRIGGERED_SETUP: new Map(),
    NO_SCORE_COMPUTED: new Map(),
    SCORE_BELOW_THRESHOLD: new Map(),
    PLANNER_REJECT: new Map(),
    ENTRY_WINDOW_CLOSED: new Map(),
    NO_BARS: new Map(),
    ERROR: new Map(),
  };

  for (const result of results) {
    const bucket = buckets[result.firstGate];
    if (!bucket) continue;
    const key = result.dominantReason || "(no reason captured)";
    bucket.set(key, (bucket.get(key) ?? 0) + 1);
  }

  let anyBuckets = false;
  for (const [gate, bucket] of Object.entries(buckets) as [FirstGate, Map<string, number>][]) {
    if (bucket.size === 0) continue;
    anyBuckets = true;
    const sorted = [...bucket.entries()].sort((a, b) => b[1] - a[1]);
    console.log(`\n[${gate}]`);
    for (const [reason, count] of sorted) {
      console.log(`  ${count.toString().padStart(3)}×  ${reason}`);
    }
  }

  if (!anyBuckets) console.log("  (no sub-reasons captured)");
}

function printPerSymbolBreakdown(results: SymbolResult[]) {
  console.log("\n=== Per-symbol breakdown ===");
  const sorted = [...results].sort((a, b) => {
    if (a.firstGate === b.firstGate) return a.symbol.localeCompare(b.symbol);
    if (a.firstGate === "PASSED") return -1;
    if (b.firstGate === "PASSED") return 1;
    return a.firstGate.localeCompare(b.firstGate);
  });
  for (const r of sorted) {
    const scoreStr = r.score !== null ? `score=${r.score.toString().padStart(3)}` : "score= - ";
    const bucketSummary = r.failBuckets.length === 0
      ? r.dominantReason
      : r.failBuckets.join(" | ");
    console.log(
      `${r.symbol.padEnd(10)} ${r.firstGate.padEnd(22)} ${scoreStr} rec=${r.recommendation.padEnd(7)} ${bucketSummary}`,
    );
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  if (!args.userId || !args.accountId) {
    const account = await prisma.account.findFirst({
      where: { active: true, mode: "SANDBOX" },
      orderBy: { createdAt: "asc" },
      select: { id: true, userId: true },
    });
    if (!account) throw new Error("No sandbox account found; pass --userId and --accountId explicitly.");
    args.accountId = args.accountId || account.id;
    args.userId = args.userId || account.userId;
    console.log(`Using userId=${args.userId} accountId=${args.accountId}`);
  }

  const profileSnapshot = await resolveProfileSnapshot(args.userId, args.accountId);

  let symbols: string[];
  if (args.symbolFilter) {
    console.log(`Single-symbol mode: ${args.symbolFilter}`);
    symbols = [args.symbolFilter];
  } else {
    const universeLabel = args.universe === "gainers" ? "day-gainers (TSX)" : "most-active (TSX)";
    console.log(`Universe: ${args.universe}, size: ${args.limit}`);
    symbols = args.universe === "gainers"
      ? await getDayGainersMarketSymbols(args.limit)
      : await getMostActiveMarketSymbols(args.limit);
    console.log(`Fetched ${symbols.length} ${universeLabel} symbols: ${symbols.join(", ")}`);
  }

  const now = new Date();
  console.log(`Run timestamp: ${now.toISOString()}`);
  console.log("");

  const results: SymbolResult[] = [];
  for (const symbol of symbols) {
    process.stdout.write(`  ${symbol.padEnd(10)} ... `);
    try {
      // Pass `now = null` so `analyzeSymbol` captures a fresh timestamp AFTER
      // data fetching. The captured-at-main timestamp can race against cache
      // writes done during the symbol's own data fetch.
      const result = await analyzeSymbol(symbol, profileSnapshot, null);
      results.push(result);
      console.log(`${result.firstGate.padEnd(22)} rec=${result.recommendation}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`ERROR: ${message}`);
      results.push({
        symbol,
        firstGate: "ERROR",
        dominantReason: message,
        score: null,
        recommendation: "neutral",
        isConstructiveWatch: false,
        latestBarAt: null,
        subReasons: [],
        failBuckets: [],
      });
    }
  }

  printHistogram(results);
  printFailPatternHistogram(results);
  printSubReasonBuckets(results);
  printPerSymbolBreakdown(results);

  const constructive = results.filter((r) => r.isConstructiveWatch).length;
  console.log(`\nConstructive watch (recommendation=watch): ${constructive}/${results.length}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
