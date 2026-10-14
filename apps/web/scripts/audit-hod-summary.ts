/**
 * Offline audit (summary view): fetch HOD.TO 5m bars for the past week, run
 * the new liquidity-sweep -> displacement -> FVG detector, and print:
 *   - a histogram of signal IDs and strengths
 *   - a chronological list of every signal with the FVG size and the
 *     bar's range so we can see which setups are marginal
 */
import { getBars } from "@/lib/market-data/yahoo-finance";
import { detectTradeCandidateSignals, type TradeCandidateMarkerId } from "@/lib/trading-engine/trade-candidate-markers";

const SYMBOL = "HOD.TO";
const INTERVAL = "5m";
const RANGE = "1wk";

function bucketSize(sizeAtr: number): "< 0.1" | "0.1-0.2" | "0.2-0.5" | "> 0.5" {
  if (sizeAtr < 0.1) return "< 0.1";
  if (sizeAtr < 0.2) return "0.1-0.2";
  if (sizeAtr < 0.5) return "0.2-0.5";
  return "> 0.5";
}

async function main() {
  const { bars } = await getBars(SYMBOL, INTERVAL, RANGE);
  console.log(`Fetched ${bars.length} ${INTERVAL} bars for ${SYMBOL} (${RANGE}).\n`);

  const signals = detectTradeCandidateSignals(bars, { activeLastBar: false });
  console.log(`Detector produced ${signals.length} signals.\n`);

  // ID breakdown
  const byId: Record<string, number> = {};
  const byStrength: Record<string, number> = {};
  for (const s of signals) {
    byId[s.id] = (byId[s.id] ?? 0) + 1;
    byStrength[s.strength] = (byStrength[s.strength] ?? 0) + 1;
  }
  console.log("By ID:");
  for (const [k, v] of Object.entries(byId)) console.log(`  ${k.padEnd(36)} ${v}`);
  console.log("By strength:");
  for (const [k, v] of Object.entries(byStrength)) console.log(`  ${k.padEnd(10)} ${v}`);

  // After-dedupe count
  const dedupeSurvivors = new Map<string, { id: string; direction: string; barIndex: number }>();
  for (const s of signals) {
    const key = s.direction;
    const existing = dedupeSurvivors.get(key);
    if (!existing || s.barIndex > existing.barIndex) {
      dedupeSurvivors.set(key, { id: s.id, direction: s.direction, barIndex: s.barIndex });
    }
  }
  console.log(`\nAfter same-direction dedupe (latest wins): ${dedupeSurvivors.size} chart markers.`);
  for (const v of dedupeSurvivors.values()) {
    const bar = bars[v.barIndex];
    console.log(
      `  ${v.direction.toUpperCase().padEnd(4)}  ${v.id.padEnd(36)}  barIndex=${v.barIndex}  ${new Date(bar.time * 1000).toISOString()}`,
    );
  }

  // List every FVG retrace with its FVG size in ATR units so we can
  // see which ones are tiny / marginal.
  console.log("\nFVG size distribution (size in ATR units):");
  const fvgSizes: number[] = [];
  for (const s of signals) {
    if (!s.id.startsWith("fvg_retrace_")) continue;
    const sizeAtr = s.evidence.fvgSizeAtr;
    if (typeof sizeAtr === "number") fvgSizes.push(sizeAtr);
  }
  const buckets: Record<string, number> = { "< 0.1": 0, "0.1-0.2": 0, "0.2-0.5": 0, "> 0.5": 0 };
  for (const s of fvgSizes) buckets[bucketSize(s)] += 1;
  for (const [k, v] of Object.entries(buckets)) console.log(`  ${k.padEnd(10)} ${v}`);

  // Filter to the recent 1 day (Oct 14) so we can compare with the chart screenshot.
  const cutoffSec = Math.floor(new Date("2026-10-14T00:00:00Z").getTime() / 1000);
  const recent = signals.filter((s) => s.time >= cutoffSec);
  console.log(`\nSignals on 2026-10-14 (matches chart): ${recent.length}`);
  for (const s of recent) {
    const bar = bars[s.barIndex];
    console.log(
      `  ${new Date(bar.time * 1000).toISOString().slice(0, 16)}  ${s.direction.toUpperCase()}  ${s.id.padEnd(36)}  strength=${s.strength}`,
    );
  }

  // Identify signals that lack a displacement or have a tiny FVG.
  console.log("\nLikely-marginal signals (FVG sizeAtr < 0.20 OR bodyRatio missing):");
  for (const s of signals) {
    const sizeAtr = s.evidence.fvgSizeAtr;
    const fvgTiny = typeof sizeAtr === "number" && sizeAtr < 0.2;
    if (fvgTiny) {
      const bar = bars[s.barIndex];
      console.log(
        `  ${new Date(bar.time * 1000).toISOString().slice(0, 16)}  ${s.id}  sizeAtr=${sizeAtr}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
