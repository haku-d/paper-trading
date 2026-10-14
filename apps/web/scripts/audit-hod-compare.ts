/**
 * Compare the OLD strategy-doc defaults against the new tuned defaults
 * for HOD.TO 5m over 1 week. Shows signal counts, dedupe survivors,
 * and Oct 14 specifics.
 */
import { getBars } from "@/lib/market-data/yahoo-finance";
import { detectTradeCandidateSignals, type DetectTradeCandidateSignalsOptions } from "@/lib/trading-engine/trade-candidate-markers";

const SYMBOL = "HOD.TO";
const INTERVAL = "5m";
const RANGE = "1wk";

function summarize(opts: DetectTradeCandidateSignalsOptions, label: string) {
  return async () => {
    const { bars } = await getBars(SYMBOL, INTERVAL, RANGE);
    const signals = detectTradeCandidateSignals(bars, opts);
    const cutoffSec = Math.floor(new Date("2026-10-14T00:00:00Z").getTime() / 1000);
    const startIdx = bars.findIndex((b) => b.time >= cutoffSec);

    const byId: Record<string, number> = {};
    for (const s of signals) byId[s.id] = (byId[s.id] ?? 0) + 1;

    const dedupeSurvivors = new Map<string, { id: string; direction: string; barIndex: number }>();
    for (const s of signals) {
      const key = s.direction;
      const existing = dedupeSurvivors.get(key);
      if (!existing || s.barIndex > existing.barIndex) {
        dedupeSurvivors.set(key, { id: s.id, direction: s.direction, barIndex: s.barIndex });
      }
    }
    const oct14 = signals.filter((s) => s.time >= cutoffSec);

    console.log(`\n=== ${label} ===`);
    console.log(`  total signals (1wk):        ${signals.length}`);
    for (const [k, v] of Object.entries(byId)) console.log(`    ${k.padEnd(36)} ${v}`);
    console.log(`  After same-direction dedupe: ${dedupeSurvivors.size} chart markers`);
    for (const v of dedupeSurvivors.values()) {
      const bar = bars[v.barIndex];
      console.log(`    ${v.direction.toUpperCase().padEnd(4)}  ${v.id.padEnd(36)}  ${new Date(bar.time * 1000).toISOString().slice(0, 16)}`);
    }
    console.log(`  Oct 14 (matches chart):     ${oct14.length} markers`);
  };
}

async function main() {
  const oldDefaults: DetectTradeCandidateSignalsOptions = {
    // Strategy doc initial hypotheses
    sweepMaxDepthAtr: 0.30,
    minRangeAtr: 1.20,
    fvgMinSizeAtr: 0.15,
  };
  const newDefaults: DetectTradeCandidateSignalsOptions = {
    // Current production defaults (post audit)
    sweepMaxDepthAtr: 0.55,
    minRangeAtr: 0.85,
    fvgMinSizeAtr: 0.75,
  };
  const onlyAB: DetectTradeCandidateSignalsOptions = {
    sweepMaxDepthAtr: 0.55,
    minRangeAtr: 0.85,
    fvgMinSizeAtr: 0.30,
  };
  const evenTighter: DetectTradeCandidateSignalsOptions = {
    sweepMaxDepthAtr: 0.55,
    minRangeAtr: 0.85,
    fvgMinSizeAtr: 1.00,
  };

  await summarize(oldDefaults, "OLD (strategy doc: 0.30 / 1.20 / 0.15)")();
  await summarize(onlyAB, "INTERMEDIATE (A+B only: 0.55 / 0.85 / 0.30)")();
  await summarize(newDefaults, "PRODUCTION (A+B+C: 0.55 / 0.85 / 0.75)")();
  await summarize(evenTighter, "EXTREME (A+B+C tight: 0.55 / 0.85 / 1.00)")();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
