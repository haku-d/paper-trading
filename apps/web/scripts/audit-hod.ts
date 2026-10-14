/**
 * Offline audit: fetch HOD.TO 5m bars for the past week, run the new
 * liquidity-sweep -> displacement -> FVG detector, and print the signals
 * together with the bars that produced them. Used to validate the chart
 * markers shown in the UI.
 */
import { getBars } from "@/lib/market-data/yahoo-finance";
import { detectTradeCandidateSignals } from "@/lib/trading-engine/trade-candidate-markers";

const SYMBOL = "HOD.TO";
const INTERVAL = "5m";
const RANGE = "1wk";

async function main() {
  const { bars } = await getBars(SYMBOL, INTERVAL, RANGE);
  console.log(`Fetched ${bars.length} ${INTERVAL} bars for ${SYMBOL} (${RANGE}).`);

  const signals = detectTradeCandidateSignals(bars, { activeLastBar: false });

  console.log(`\nDetector produced ${signals.length} signals:\n`);

  if (signals.length === 0) {
    console.log("No signals.");
    return;
  }

  // Print every signal with the bar that produced it plus a small window
  // around it so the user can see the sweep/displacement/FVG structure.
  for (const signal of signals) {
    const i = signal.barIndex;
    const bar = bars[i];
    const start = Math.max(0, i - 5);
    const end = Math.min(bars.length - 1, i + 2);

    console.log(
      [
        `  ${new Date(bar.time * 1000).toISOString()}`,
        `id=${signal.id}`,
        `dir=${signal.direction}`,
        `strength=${signal.strength}`,
        `confidence=${signal.confidence}`,
        `range=${(bar.high - bar.low).toFixed(3)}`,
        `body=${Math.abs(bar.close - bar.open).toFixed(3)}`,
      ].join("  "),
    );
    console.log(`    reasons: ${signal.reasons.join("; ")}`);
    console.log(`    evidence: ${JSON.stringify(signal.evidence)}`);

    console.log("    window:");
    for (let j = start; j <= end; j += 1) {
      const b = bars[j];
      const marker = j === i ? " >>> " : "     ";
      const dt = new Date(b.time * 1000).toISOString().slice(11, 16);
      console.log(
        `    ${marker}${dt}  O=${b.open.toFixed(3)} H=${b.high.toFixed(3)} L=${b.low.toFixed(3)} C=${b.close.toFixed(3)} V=${b.volume}`,
      );
    }
    console.log("");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
