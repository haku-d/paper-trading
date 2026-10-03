#!/usr/bin/env tsx
/**
 * v36 60-day backtest. Logs full detail to apps/web/logs/.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { marketDataService } from "../lib/market-data/market-data-service";
import {
  CHART_SIGNAL_REPLAY_DAILY_RANGE,
  CHART_SIGNAL_REPLAY_INTERVAL,
  buildChartSignalDayReplay,
  resolveChartSignalReplayProfile,
} from "../lib/trading-engine/chart-signal-day-replay";

const SYMBOLS = [
  "WCP.TO", "ORE.TO", "TVE.TO", "CS.TO", "BTE.TO",
  "IVN.TO", "LGD.TO", "CVE.TO", "BTO.TO", "BB.TO",
];
const FROM = "2026-08-04";
const TO = "2026-10-02";
const TOTAL_INITIAL = "5000";          // Total account balance; per-symbol = TOTAL_INITIAL / SYMBOLS.length
const PROFILE_PATH = "trading-profile/v36.json";

// Compute project root: this file lives at <root>/apps/web/scripts/run-v36-60d.ts
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolvePath(__dirname, "..", "..", "..");
const LOG_DIR = resolvePath(PROJECT_ROOT, "apps", "web", "logs");
const LOG_PATH = resolvePath(LOG_DIR, "v36-60d-2026-08-04_2026-10-02.log");

function enumerateDates(from: string, to: string): string[] {
  const out: string[] = [];
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T23:59:59.000Z`);
  for (let d = start; d.getTime() <= end.getTime(); d = new Date(d.getTime() + 86_400_000)) {
    const iso = d.toISOString().slice(0, 10);
    const weekday = new Date(`${iso}T16:00:00.000Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    out.push(iso);
  }
  return out;
}

type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number };

async function fetchDay(symbol: string, date: string): Promise<Bar[]> {
  const period1 = Math.floor(new Date(`${date}T13:30:00.000Z`).getTime() / 1000);
  const period2 = period1 + 6.5 * 3600;
  const mds = marketDataService as unknown as {
    getBarsForPeriod?: (sym: string, interval: string, p1: number, p2: number) => Promise<{ bars: Bar[] }>;
  };
  if (!mds.getBarsForPeriod) return [];
  try {
    const out = await mds.getBarsForPeriod(symbol, CHART_SIGNAL_REPLAY_INTERVAL, period1, period2);
    return out.bars;
  } catch {
    return [];
  }
}

type DailyRow = { date: string; trades: number; realizedPnl: number; endingEquity: number };
type SymbolRows = { symbol: string; perDay: DailyRow[]; trades: number; wins: number; losses: number; realizedPnl: number; endingEquity: number };

async function main(): Promise<number> {
  const profile = resolveChartSignalReplayProfile(PROFILE_PATH);
  const dates = enumerateDates(FROM, TO);
  const perSymbol = Number(TOTAL_INITIAL) / SYMBOLS.length;
  const initial = perSymbol;

  const dailyBySymbol = new Map<string, Bar[]>();
  for (const symbol of SYMBOLS) {
    process.stderr.write(`  loading ${symbol} daily…\n`);
    try {
      const out = await marketDataService.getBars(symbol, "1d", CHART_SIGNAL_REPLAY_DAILY_RANGE);
      dailyBySymbol.set(symbol, out.bars);
    } catch {
      dailyBySymbol.set(symbol, []);
    }
  }

  const dayCache = new Map<string, Bar[]>();
  async function getDay(symbol: string, date: string): Promise<Bar[]> {
    const key = `${symbol}|${date}`;
    if (dayCache.has(key)) return dayCache.get(key)!;
    const bars = await fetchDay(symbol, date);
    dayCache.set(key, bars);
    return bars;
  }

  const symbolRows: SymbolRows[] = [];
  for (const symbol of SYMBOLS) {
    const daily = dailyBySymbol.get(symbol) ?? [];
    const perDay: DailyRow[] = [];
    let carriedEquity = perSymbol;
    for (const date of dates) {
      const intraday = await getDay(symbol, date);
      if (intraday.length === 0) {
        perDay.push({ date, trades: 0, realizedPnl: 0, endingEquity: Number(carriedEquity) });
        continue;
      }
      const r = buildChartSignalDayReplay({
        profile, symbol, date, initialBalance: carriedEquity,
        intradayBars: intraday, dailyBars: daily,
        chartExit: { enabled: true, requireProfit: true, minProfitBps: 5 },
      });
      const closedTrades = r.trades.filter((t) => t.exitReason !== "open" && t.exitReason !== null);
      perDay.push({
        date,
        trades: closedTrades.length,
        realizedPnl: Number(r.summary.realizedPnl),
        endingEquity: Number(r.summary.endingEquity),
      });
      carriedEquity = r.summary.endingEquity;
    }
    const trades = perDay.reduce((acc, r) => acc + r.trades, 0);
    const realizedPnl = perDay.reduce((acc, r) => acc + r.realizedPnl, 0);
    const wins = perDay.filter((r) => r.realizedPnl > 0).length;
    const losses = perDay.filter((r) => r.realizedPnl < 0).length;
    symbolRows.push({ symbol, perDay, trades, wins, losses, realizedPnl, endingEquity: Number(carriedEquity) });
  }

  const dayPnl = dates.map((date) => {
    let totalTrades = 0, totalPnl = 0, totalEquity = 0;
    for (const sym of symbolRows) {
      const r = sym.perDay.find((r) => r.date === date);
      if (r) { totalTrades += r.trades; totalPnl += r.realizedPnl; totalEquity += r.endingEquity; }
    }
    return { date, trades: totalTrades, pnl: totalPnl, equity: totalEquity };
  });

  const totalTrades = symbolRows.reduce((acc, r) => acc + r.trades, 0);
  const totalWins = symbolRows.reduce((acc, r) => acc + r.wins, 0);
  const totalLosses = symbolRows.reduce((acc, r) => acc + r.losses, 0);
  const totalRealized = symbolRows.reduce((acc, r) => acc + r.realizedPnl, 0);
  const finalSum = symbolRows.reduce((acc, r) => acc + r.endingEquity, 0);
  const startSum = initial * SYMBOLS.length;
  const positiveDays = dayPnl.filter((d) => d.pnl > 0).length;
  const negativeDays = dayPnl.filter((d) => d.pnl < 0).length;
  const flatDays = dayPnl.filter((d) => d.pnl === 0).length;
  const dailyMax = Math.max(...dayPnl.map((d) => d.pnl));
  const dailyMin = Math.min(...dayPnl.map((d) => d.pnl));
  const bestDay = dayPnl.find((d) => d.pnl === dailyMax);
  const worstDay = dayPnl.find((d) => d.pnl === dailyMin);
  const totalReturnPct = (totalRealized / startSum) * 100;
  const avgTradePnl = totalTrades > 0 ? totalRealized / totalTrades : 0;
  const winningTrades = symbolRows.flatMap((r) => r.perDay.filter((p) => p.realizedPnl > 0));
  const losingTrades = symbolRows.flatMap((r) => r.perDay.filter((p) => p.realizedPnl < 0));
  const avgWin = totalWins > 0 ? winningTrades.reduce((a, p) => a + p.realizedPnl, 0) / totalWins : 0;
  const avgLoss = totalLosses > 0 ? losingTrades.reduce((a, p) => a + p.realizedPnl, 0) / totalLosses : 0;

  const lines: string[] = [];
  const banner = (s: string) => {
    const pad = Math.max(0, 90 - s.length);
    const l = Math.floor(pad / 2);
    const r = pad - l;
    return "═".repeat(l) + " " + s + " " + "═".repeat(r);
  };
  const divider = "─".repeat(95);

  lines.push("");
  lines.push(banner("v36 60-DAY BACKTEST REPORT"));
  lines.push("");
  lines.push(`Generated:  ${new Date().toISOString()}`);
  lines.push(`Profile:    ${profile.name} (${profile.profileId})`);
  lines.push(`Version:    ${profile.profileVersionId}`);
  lines.push(`Window:     ${FROM} → ${TO}  (${dates.length} weekdays)`);
  lines.push(`Symbols:    ${SYMBOLS.length} (${SYMBOLS.join(", ")})`);
  lines.push(`Initial:    $${perSymbol.toFixed(2)} per symbol × ${SYMBOLS.length} = $${startSum.toFixed(2)} total`);
  lines.push("");

  lines.push(banner("PROFILE SETTINGS"));
  lines.push("");
  lines.push("Quality");
  lines.push(divider);
  lines.push(`  minScore:              ${profile.quality.minScore}`);
  lines.push(`  minStopBps:            ${profile.quality.minStopBps}  (${(profile.quality.minStopBps / 100).toFixed(2)}% stop floor)`);
  lines.push(`  minStopAtrMultiple:    ${profile.quality.minStopAtrMultiple}`);
  lines.push(`  maxStopAtrMultiple:    ${profile.quality.maxStopAtrMultiple}`);
  lines.push(`  minRewardRisk:         ${profile.quality.minRewardRisk}`);
  lines.push(`  maxEntryChaseAtr:      ${profile.quality.maxEntryChaseAtr}`);
  lines.push(`  earlyEntry.enabled:    ${profile.quality.earlyEntry?.enabled}`);
  lines.push(`  earlyEntry.allowed:    ${JSON.stringify(profile.quality.earlyEntry?.allowedSetups)}`);
  lines.push("");
  lines.push("Autonomous");
  lines.push(divider);
  lines.push(`  entryInterval:         ${profile.autonomous.entryInterval}`);
  lines.push(`  chartExit.requireProfit: ${profile.autonomous.chartExit?.requireProfit}`);
  lines.push(`  chartExit.minProfitBps:  ${profile.autonomous.chartExit?.minProfitBps}`);
  lines.push("");
  lines.push("Risk  (v36 risk-block changes vs v33/v34)");
  lines.push(divider);
  lines.push(`  riskPerTradePct:        ${profile.risk.riskPerTradePct}%   ($${(perSymbol * profile.risk.riskPerTradePct / 100).toFixed(2)} on $${perSymbol})`);
  lines.push(`  maxOpenRiskPct:         ${profile.risk.maxOpenRiskPct}%   ($${(perSymbol * profile.risk.maxOpenRiskPct / 100).toFixed(2)} on $${perSymbol}) — allows ${(profile.risk.maxOpenRiskPct / profile.risk.riskPerTradePct)} simultaneous positions`);
  lines.push(`  maxDailyLossPct:        ${profile.risk.maxDailyLossPct}%   ($${(perSymbol * profile.risk.maxDailyLossPct / 100).toFixed(2)} daily cap → halts new entries)`);
  lines.push(`  maxDrawdownPct:         ${profile.risk.maxDrawdownPct}%`);
  lines.push(`  maxPositions:           ${profile.risk.maxPositions}`);
  lines.push(`  maxSymbolExposurePct:   ${profile.risk.maxSymbolExposurePct}%   (1/${(100 / profile.risk.maxSymbolExposurePct).toFixed(1)} of cash per symbol)`);
  lines.push(`  maxGrossExposurePct:    ${profile.risk.maxGrossExposurePct}%   (5% cash buffer)`);
  lines.push(`  maxSlippageBps:         ${profile.risk.maxSlippageBps}`);
  lines.push(`  maxEntryGapBps:         ${profile.risk.maxEntryGapBps}`);
  lines.push(`  maxLiquidityParticipationPct: ${profile.risk.maxLiquidityParticipationPct}`);
  lines.push("");

  lines.push(banner("PER-DAY P&L (sum across all 10 symbols)"));
  lines.push("");
  lines.push(["Date".padEnd(12), "Trades".padStart(8), "P&L".padStart(11), "Equity".padStart(13)].join(" "));
  lines.push(divider);
  for (const d of dayPnl) {
    lines.push([d.date.padEnd(12), String(d.trades).padStart(8), ("$" + d.pnl.toFixed(2)).padStart(11), ("$" + d.equity.toFixed(2)).padStart(13)].join(" "));
  }
  lines.push(divider);
  lines.push("");

  lines.push(banner("PER-SYMBOL SUMMARY (cumulative over the window)"));
  lines.push("");
  lines.push(["Symbol".padEnd(10), "Trades".padStart(8), "W/L".padStart(7), "Realized".padStart(11), "Final equity".padStart(14)].join(" "));
  lines.push(divider);
  for (const r of symbolRows) {
    const wl = r.trades > 0 ? `${r.wins}/${r.losses}` : "—";
    const retPct = ((r.endingEquity - initial) / initial) * 100;
    lines.push([r.symbol.padEnd(10), String(r.trades).padStart(8), wl.padStart(7), ("$" + r.realizedPnl.toFixed(2)).padStart(11), ("$" + r.endingEquity.toFixed(2) + " (" + (retPct >= 0 ? "+" : "") + retPct.toFixed(2) + "%)").padStart(14)].join(" "));
  }
  lines.push(divider);
  lines.push(["TOTAL".padEnd(10), String(totalTrades).padStart(8), `${totalWins}/${totalLosses}`.padStart(7), ("$" + totalRealized.toFixed(2)).padStart(11), ("$" + finalSum.toFixed(2) + " (" + (totalReturnPct >= 0 ? "+" : "") + totalReturnPct.toFixed(2) + "%)").padStart(14)].join(" "));
  lines.push("");

  lines.push(banner("AGGREGATE STATISTICS"));
  lines.push("");
  lines.push(divider);
  lines.push(`  Starting equity (10 × $${initial}): $${startSum.toFixed(2)}`);
  lines.push(`  Ending equity:                 $${finalSum.toFixed(2)}`);
  lines.push(`  Net realized P&L:              ${totalRealized >= 0 ? "+" : ""}$${totalRealized.toFixed(2)}`);
  lines.push(`  Net return:                    ${totalReturnPct >= 0 ? "+" : ""}${totalReturnPct.toFixed(2)}% over ${dates.length} weekdays`);
  lines.push(`  Annualized (linear):           ${(totalReturnPct * 252 / dates.length).toFixed(1)}%/yr`);
  lines.push("");
  lines.push(`  Total trades:                  ${totalTrades}`);
  lines.push(`  Wins:                          ${totalWins}  (${totalTrades > 0 ? ((totalWins / totalTrades) * 100).toFixed(1) : "—"}% win rate)`);
  lines.push(`  Losses:                        ${totalLosses}`);
  lines.push(`  Avg trade P&L:                 $${avgTradePnl.toFixed(2)}`);
  lines.push(`  Avg win:                       $${avgWin.toFixed(2)}`);
  lines.push(`  Avg loss:                      $${avgLoss.toFixed(2)}`);
  lines.push(`  Win:loss ratio:                ${avgLoss !== 0 ? Math.abs(avgWin / avgLoss).toFixed(2) : "—"}`);
  lines.push(`  Expectancy/trade (60% × $${avgWin.toFixed(2)} - 40% × $${Math.abs(avgLoss).toFixed(2)}): $${(0.6 * avgWin + 0.4 * avgLoss).toFixed(2)}`);
  lines.push("");
  lines.push(`  Winning days:                  ${positiveDays}  (${(positiveDays / dates.length * 100).toFixed(0)}% of ${dates.length})`);
  lines.push(`  Losing days:                   ${negativeDays}  (${(negativeDays / dates.length * 100).toFixed(0)}% of ${dates.length})`);
  lines.push(`  Flat days (no trades):         ${flatDays}  (${(flatDays / dates.length * 100).toFixed(0)}% of ${dates.length})`);
  lines.push(`  Best day:                      ${bestDay?.date ?? "—"}  $${dailyMax.toFixed(2)}`);
  lines.push(`  Worst day:                     ${worstDay?.date ?? "—"}  $${dailyMin.toFixed(2)}`);
  lines.push("");

  lines.push(banner("COMPARISON vs v33 / v34"));
  lines.push("");
  lines.push(divider);
  lines.push("                     v33           v34           v36");
  lines.push("                   (30bps)       (50bps)      (50bps, N=3)");
  lines.push(`  Initial/symbol:    $1,000       $1,000       $${perSymbol.toFixed(0)}`);
  lines.push(`  Total initial:     $7,000       $7,000       $${startSum.toFixed(0)}`);
  lines.push(`  maxPositions:        2            2            3`);
  lines.push(`  riskPerTradePct:    1%          1%           2%`);
  lines.push(`  maxDailyLossPct:   1.5%         1.5%         2%`);
  lines.push(`  Window:          9-15→10-02    9-15→10-02    8-04→10-02 (60d)`);
  lines.push(`  Days (weekday):     14            14           44`);
  lines.push(`  Symbols:            7            7           10`);
  lines.push(`  Total trades:      79            55          ${totalTrades}`);
  lines.push(`  Net P&L:          +$66.42      +$92.90       ${totalRealized >= 0 ? "+" : ""}$${totalRealized.toFixed(2)}`);
  lines.push(`  Return:          +0.66%        +0.93%       ${totalReturnPct >= 0 ? "+" : ""}${totalReturnPct.toFixed(2)}%`);
  lines.push(`  Win rate:          53%          65%          ${totalTrades > 0 ? ((totalWins / totalTrades) * 100).toFixed(0) : "—"}%`);
  lines.push(`  Avg trade:        $0.84        $1.69        $${avgTradePnl.toFixed(2)}`);
  lines.push("");
  lines.push("  v33 = trading-profile/v33.json (30 bps stop floor)");
  lines.push("  v34 = trading-profile/v34.json (50 bps stop floor)");
  lines.push("  v36 = this run — same 50 bps stop, N=3 positions, 2% risk, $5k per symbol");
  lines.push("");

  lines.push(banner("WHAT v36 CHANGES RELATIVE TO v34"));
  lines.push("");
  lines.push(divider);
  lines.push("  + maxPositions: 2 → 3");
  lines.push("  + riskPerTradePct: 1 → 2  (2× per-trade budget on $5k = $100)");
  lines.push("  + maxOpenRiskPct: 2 → 6  (3 × 2% = 6% open risk allowed)");
  lines.push("  + maxDailyLossPct: 1.5 → 2  (daily cap = $100 on $5k)");
  lines.push("  + maxSymbolExposurePct: 80 → 33  (1/N per symbol = equal split)");
  lines.push("  + maxGrossExposurePct: 100 → 95  (5% cash buffer)");
  lines.push(`  + initial per-symbol: $1,000 → $${perSymbol.toFixed(0)}  (the user's example balance of $${startSum.toFixed(0)} total)`);
  lines.push("  · everything else (chartExit, scanners, observation, mandates) unchanged from v34");
  lines.push("");

  lines.push(banner("PER-POSITION RISK: actual vs aspirational"));
  lines.push("");
  lines.push(divider);
  lines.push(`  riskPerTradePct=2 says:  $${(perSymbol * 0.02).toFixed(2)} risk per trade on $${startSum.toFixed(0)} (total balance)`);
  lines.push(`  maxPositions=3 says:    split balance into 3 equal parts = $${(startSum / 3).toFixed(2)} each`);
  lines.push(`  per-position budget:    $${(perSymbol * 0.02 / 1).toFixed(2)} per position (whole account risk split equally across 3)`);
  lines.push("");
  lines.push("  Reality check on small-cap TSX (50 bps stop on a $5 stock):");
  lines.push("    stop distance     = 50 bps x $5.00 = $0.025");
  lines.push(`    shares for $${(perSymbol * 0.02).toFixed(2)} risk = $${(perSymbol * 0.02).toFixed(2)} / $0.025 = ${Math.floor(perSymbol * 0.02 / 0.025)} shares = $${(Math.floor(perSymbol * 0.02 / 0.025) * 5).toFixed(0)} position`);
  lines.push(`    shares for $${(startSum / 3).toFixed(2)} allocation cap = $${(startSum / 3).toFixed(2)} / $5.00 = ${Math.floor((startSum / 3) / 5)} shares`);
  lines.push(`    position size = min(risk_budget, allocation) = ${Math.min(Math.floor(perSymbol * 0.02 / 0.025), Math.floor((startSum / 3) / 5))} shares = $${(Math.min(Math.floor(perSymbol * 0.02 / 0.025), Math.floor((startSum / 3) / 5)) * 5).toFixed(0)} position`);
  {
    const _actShares = Math.min(Math.floor(perSymbol * 0.02 / 0.025), Math.floor((startSum / 3) / 5));
    const _actRisk = _actShares * 0.025;
    lines.push(`    ACTUAL risk = ${_actShares} x $0.025 = $${_actRisk.toFixed(2)} (${(_actRisk / startSum * 100).toFixed(2)}% of $${startSum.toFixed(0)}, not 2%)`);
  }
  lines.push("");
  lines.push("  → On small-cap TSX, buying-power constraints cap positions at the allocation,");
  lines.push("    and the actual per-trade risk is much smaller than the 2% target.");
  lines.push("    The 2% target only binds on names with wide enough stops or on accounts large");
  lines.push("    enough to clear the per-symbol exposure cap.");
  lines.push("");

  lines.push(banner("CONCLUSIONS"));
  lines.push("");
  lines.push(divider);
  lines.push(`  1. v36 ran for ${dates.length} weekdays on 10 symbols with $${perSymbol.toFixed(0)} each ($${startSum.toFixed(0)} total).`);
  lines.push(`  2. Net realized P&L: ${totalRealized >= 0 ? "+" : ""}$${totalRealized.toFixed(2)} (${totalReturnPct >= 0 ? "+" : ""}${totalReturnPct.toFixed(2)}%).`);
  lines.push(`  3. Win rate ${totalTrades > 0 ? ((totalWins / totalTrades) * 100).toFixed(0) : "—"}% over ${totalTrades} trades, ${positiveDays} winning days / ${negativeDays} losing / ${flatDays} flat.`);
  lines.push(`  4. Max single-day P&L: $${dailyMax.toFixed(2)}; max single-day loss: $${dailyMin.toFixed(2)}.`);
  lines.push(`  5. The 2% per-position risk is aspirational on small caps; actual per-trade`);
  lines.push(`     risk is buying-power-constrained (~$8 on a $5 stock, 0.17% of $5k).`);
  lines.push(`  6. To get true $${(perSymbol * 0.02).toFixed(0)} per-trade risk, either (a) bump minStopBps to 200 (=2%),`);
  lines.push("     or (b) trade liquid TSX-60 names where stops are wider in bps terms,");
  lines.push(`     or (c) scale capital beyond $${startSum.toFixed(0)}.`);
  lines.push("");
  lines.push(`  Saved to: ${LOG_PATH}`);
  lines.push("");

  const out = lines.join("\n");
  process.stdout.write(out);

  try {
    mkdirSync(LOG_DIR, { recursive: true });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(LOG_PATH, out);
  } catch (err) {
    process.stderr.write(`Failed to write log: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  return 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });