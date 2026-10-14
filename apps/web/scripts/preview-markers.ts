import { getBarsForPeriod } from "@/lib/market-data/yahoo-finance";
import { detectTradeCandidateSignals } from "@/lib/trading-engine/trade-candidate-markers";
import { createTradeCandidateChartMarkers } from "@/components/market/trade-candidate-markers";

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const oneDayAgo = now - 24 * 60 * 60;
  const { bars } = await getBarsForPeriod("HOD.TO", "5m", oneDayAgo, now);
  const signals = detectTradeCandidateSignals(bars);
  const markers = createTradeCandidateChartMarkers(signals);

  console.log(`Detector produced ${signals.length} signals`);
  console.log(`Chart will now show ${markers.length} markers (last 3 per direction):\n`);
  for (const m of markers) {
    const bar = bars.find((b) => b.time === m.time);
    const dt = new Date(m.time * 1000).toISOString().slice(11, 16);
    const dir = m.position === "belowBar" ? "IN" : "OUT";
    const prominent = m.text === dir;
    const tag = prominent ? "★" : "·";
    console.log(
      `  ${tag} ${dt}  ${dir}  ${bar ? `O=${bar.open} H=${bar.high} L=${bar.low} C=${bar.close}` : ""}  size=${m.size}`,
    );
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
