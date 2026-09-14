#!/usr/bin/env tsx
/**
 * Debug helper: load a single symbol across a small session range and print
 * the decision evidence (mandate, data quality, scanners, setups, quality)
 * for each session. Use this to figure out *why* a backtest produced 0 signals.
 *
 * Usage:
 *   pnpm tsx apps/web/scripts/_debug-signals.ts \
 *     --profile=./trading-profile/v18.json \
 *     --symbol=SHOP.TO \
 *     --from=2026-09-07 --to=2026-09-14
 */

import * as fs from "node:fs";
import { resolve as resolvePath } from "node:path";
import { marketDataService } from "../lib/market-data/market-data-service";
import {
  expandSessionRange,
  loadHistoricalReplay,
  type HistoricalReplaySession,
} from "../lib/trading-engine/historical-replay";
import { resolveTradingProfileSnapshot } from "../lib/trading-engine/trading-profile";
import {
  deriveDefaultEntryPlanner,
  generateRulesBasedStockAnalysisWithEvidence,
} from "../lib/trading-engine/rules-analysis";
import type { Bar, Quote } from "../lib/market-data/types";

function parseArgs(argv: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq === -1) {
      out[arg.slice(2)] = "true";
      continue;
    }
    out[arg.slice(2, eq)] = arg.slice(eq + 1);
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const profilePath = args["profile"] ?? "./trading-profile/v18.json";
  const symbol = (args["symbol"] ?? "SHOP.TO").toUpperCase();
  const from = args["from"] ?? "2026-09-07";
  const to = args["to"] ?? "2026-09-14";

  const profileJson = JSON.parse(
    fs.readFileSync(resolvePath(process.cwd(), profilePath), "utf8"),
  );
  const profile =
    typeof profileJson === "object" && profileJson !== null && "profile" in profileJson
      ? (profileJson as { profile: unknown }).profile
      : profileJson;
  const resolvedProfile = resolveTradingProfileSnapshot(profile);

  const sessions: HistoricalReplaySession[] = expandSessionRange({
    from,
    to,
    symbols: [symbol],
  });
  console.error(`[debug] ${sessions.length} sessions for ${symbol} from ${from} to ${to}`);
  for (const s of sessions) console.error(`  - ${s.sessionDate}`);

  const snapshot = await loadHistoricalReplay(
    {
      profile: resolvedProfile,
      sessions,
      randomSeed: "debug-seed",
      now: new Date(),
    },
    {
      marketDataService,
      logger: {
        warn: (...a: unknown[]) => console.error("warn:", ...a),
        error: (...a: unknown[]) => console.error("err:", ...a),
      } as unknown as Console,
    },
  );

  console.error(`[debug] bars loaded: ${snapshot.barsBySymbol[symbol]?.length ?? 0}`);
  console.error(`[debug] skippedSymbols:`, snapshot.skippedSymbols);
  console.error("");

  const allBars: Bar[] = snapshot.barsBySymbol[symbol] ?? [];
  const quote: Quote = await marketDataService.getQuote(symbol);

  // Fetch the same daily bars the loader uses (1d / 3mo) so mandate checks
  // like `hasDailyHistory` and `dollarVolumePass` can actually pass.
  const dailyBarsResult = await marketDataService.getBars(symbol, "1d", "3mo");
  const dailyBars: Bar[] = [...dailyBarsResult.bars].sort((a, b) => a.time - b.time);
  console.error(`[debug] daily bars loaded: ${dailyBars.length}`);

  for (const session of sessions) {
    const sessionStart = new Date(`${session.sessionDate}T00:00:00.000Z`).getTime() / 1000;
    const sessionEnd = sessionStart + 24 * 60 * 60;
    const sessionBars = allBars.filter(
      (b) => b.time >= sessionStart && b.time < sessionEnd,
    );

    console.log(`=== ${session.sessionDate} (${symbol}) ===`);
    console.log(`  intraday bars for session: ${sessionBars.length}`);

    if (sessionBars.length === 0) {
      console.log(`  (no intraday bars — skipping analysis)`);
      console.log("");
      continue;
    }

    const lastBar = sessionBars.at(-1)!;
    const anchoredNow = new Date(lastBar.time * 1000);
    const planner = deriveDefaultEntryPlanner(sessionBars, quote);

    const result = generateRulesBasedStockAnalysisWithEvidence({
      symbol,
      quote,
      bars: sessionBars,
      dailyBars,
      news: [],
      interval: "5m",
      mandateInterval: "5m",
      planner,
      tradingProfile: resolvedProfile,
      now: anchoredNow,
    });

    const m = result.decisionEvidence.mandate;
    const dq = result.decisionEvidence.dataQuality;
    const q = result.decisionEvidence.quality;

    console.log(`  MANDATE: ${m?.passed ? "PASS" : "FAIL"}`);
    if (m && !m.passed) {
      for (const r of m.reasons) {
        const isFail =
          r.startsWith("Symbol is not") ||
          r.startsWith("Instrument is not") ||
          r.startsWith("Currency is not") ||
          r.startsWith("Short planner") ||
          r.startsWith("Daily interval") ||
          r.startsWith("Price is outside") ||
          r.startsWith("Fewer than") ||
          r.startsWith("ADV") ||
          r.startsWith("Median dollar volume");
        if (isFail) console.log(`    - ${r}`);
      }
    }

    console.log(`  DATA QUALITY: ${dq?.passed ? "PASS" : "FAIL"}`);
    if (dq && !dq.passed) {
      for (const r of dq.reasons) console.log(`    - ${r}`);
    }

    console.log(`  SCANNERS:`);
    for (const hit of result.decisionEvidence.scannerHits) {
      console.log(`    ${hit.passed ? "PASS" : "FAIL"} ${hit.scanner}: ${hit.reasons.join("; ")}`);
    }

    console.log(`  SETUPS:`);
    for (const s of result.decisionEvidence.setupSignals) {
      console.log(`    ${s.state.toUpperCase()} ${s.setup}: ${s.reasons.join("; ")}`);
    }
    if (result.decisionEvidence.setupSignals.length === 0) {
      console.log(`    (no setups detected)`);
    }

    console.log(`  QUALITY: ${q?.passed ? "PASS" : "FAIL"} score=${q?.scoreCard?.total ?? "n/a"}/100`);
    if (q && !q.passed) {
      for (const r of q.rejectedReasons) console.log(`    - ${r}`);
    }
    if (q?.scoreCard) {
      for (const f of q.scoreCard.factors) {
        console.log(`    SCORE ${f.name}: ${f.score}/${f.max}`);
      }
    }

    console.log(`  emitted signals: ${snapshot.signalsBySession[session.sessionId]?.length ?? 0}`);
    console.log("");
  }
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(1);
});
