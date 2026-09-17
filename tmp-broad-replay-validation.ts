import { marketDataService } from "./apps/web/lib/market-data/market-data-service";
import { getMandateEligibleMarketSymbols } from "./apps/web/lib/trading-engine/market-active-symbols";
import { resolveReplayProfile, runReplayTradingDayFromCli } from "./apps/web/lib/trading-engine/day-replay-cli";

const dates = [
  "2026-09-01",
  "2026-09-02",
  "2026-09-03",
  "2026-09-04",
  "2026-09-08",
  "2026-09-09",
  "2026-09-10",
  "2026-09-11",
  "2026-09-14",
  "2026-09-15",
  "2026-09-16",
];
const baseline = "apps/web/trading-profile/v29.json";
const candidate = "apps/web/trading-profile/v30.json";

type Run = { pnl: number; trades: number; wins: number; losses: number; error: string | null };
type Pair = { b: Run; c: Run; delta: number };

async function run(profile: string, symbol: string, date: string): Promise<Run> {
  const result = await runReplayTradingDayFromCli({ profile, symbol, date, balance: 1000, interval: "5m", json: true, help: false }, { marketDataService, now: new Date(`${date}T23:59:59.000Z`) });
  if ("outcome" in result) return { pnl: 0, trades: 0, wins: 0, losses: 0, error: result.message };
  if ("mode" in result) return { pnl: 0, trades: 0, wins: 0, losses: 0, error: "Unexpected batch result" };
  return { pnl: Number(result.summary.realizedPnl), trades: result.summary.trades, wins: result.summary.wins, losses: result.summary.losses, error: null };
}

function addRun(target: Run, run: Run) {
  target.pnl += run.pnl;
  target.trades += run.trades;
  target.wins += run.wins;
  target.losses += run.losses;
}

function empty(): Run { return { pnl: 0, trades: 0, wins: 0, losses: 0, error: null }; }

async function main() {
  const symbols = await getMandateEligibleMarketSymbols({ profile: resolveReplayProfile(candidate), limit: 25, sortBy: "dayvolume", accountId: null });
  console.log(`symbols=${symbols.join(",")}`);
  console.log(`dates=${dates.join(",")}`);
  console.log("");

  const totalB = empty();
  const totalC = empty();
  const bySymbol = new Map<string, { b: Run; c: Run; improved: number; worsened: number; unchanged: number; errors: number }>();
  const byDate: Array<{ date: string; b: Run; c: Run; improved: number; worsened: number; unchanged: number; errors: number }> = [];

  for (const date of dates) {
    const dateB = empty();
    const dateC = empty();
    let improved = 0;
    let worsened = 0;
    let unchanged = 0;
    let errors = 0;
    process.stderr.write(`[broad-replay] ${date}\n`);
    for (const symbol of symbols) {
      const [b, c] = await Promise.all([run(baseline, symbol, date), run(candidate, symbol, date