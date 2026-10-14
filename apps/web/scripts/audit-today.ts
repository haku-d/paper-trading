/**
 * Audit the current day for HOD.TO 5m. Run this to see which signals
 * the detector is firing and what their evidence looks like.
 */
import { getBarsForPeriod } from "@/lib/market-data/yahoo-finance";
import { detectTradeCandidateSignals } from "@/lib/trading-engine/trade-candidate-markers";

const SYMBOL = "HOD.TO";
const INTERVAL = "5m";

// Use the last 24h as a "today" view.
const now = Math.floor(Date.now() / 1000);
const oneDayAgo = now - 24 * 60 * 60;

async function main() {
  const { bars } = await getBarsForPeriod(SYMBOL, INTERVAL, oneDayAgo, now);
  console.log(`Fetched ${bars.length} ${INTERVAL} bars for ${SYMBOL} (last 24h).\n`);

  if (bars.length === 0) {
    console.log("No bars in the last 24h (market closed?).");
    return;
  }

  const signals = detectTradeCandidateSignals(bars);

  // Apply same-direction dedupe (matches the chart)
  const dedupeSurvivors = new Map<string, { id: string; direction: string; barIndex: number }>();
  for (const s of signals) {
    const key = s.direction;
    const existing = dedupeSurvivors.get(key);
    if (!existing || s.barIndex > existing.barIndex) {
      dedupeSurvivors.set(key, { id: s.id, direction: s.direction, barIndex: s.barIndex });
    }
  }

  console.log(`Total signals: ${signals.length}`);
  console.log(`After same-direction dedupe: ${dedupeSurvivors.size} chart markers\n`);

  for (const s of signals) {
    const bar = bars[s.barIndex];
    const dt = new Date(bar.time * 1000).toISOString().slice(11, 16);
    const range = (bar.high - bar.low).toFixed(3);
    const body = Math.abs(bar.close - bar.open).toFixed(3);
    console.log(
      `  ${dt}  ${s.direction.toUpperCase().padEnd(4)}  ${s.id.padEnd(36)}  strength=${s.strength.padEnd(10)}  range=${range}  body=${body}`,
    );
    console.log(`    bar O=${bar.open} H=${bar.high} L=${bar.low} C=${bar.close}`);
    console.log(`    evidence: ${JSON.stringify(s.evidence)}`);
    console.log();
  }

  // Find specifically the bars that are circled in the screenshot.
  // The user is looking at 5m bars today. Look at the last 30 bars.
  console.log("\n=== Last 30 bars for context ===");
  const recent = bars.slice(-30);
  for (let i = 0; i < recent.length; i += 1) {
    const bar = recent[i];
    const dt = new Date(bar.time * 1000).toISOString().slice(11, 16);
    const signalsAtBar = signals.filter((s) => s.barIndex === bars.length - 30 + i);
    const marker = signalsAtBar.length > 0 ? ` [${signalsAtBar.map((s) => `${s.direction.toUpperCase()}:${s.id}`).join(", ")}]` : "";
    console.log(
      `  ${dt}  O=${bar.open.toFixed(2)} H=${bar.high.toFixed(2)} L=${bar.low.toFixed(2)} C=${bar.close.toFixed(2)}  V=${bar.volume}${marker}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
