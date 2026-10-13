// Offline protocol declaration. Run from apps/web; exclusive writes prohibit changes in place.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { resolveV2ReplayProfile, replaySession } from "../apps/web/lib/trading-engine/v2-chart-signal-day-replay";
import { validateCalibrationProtocol } from "../apps/web/lib/trading-engine/v2-calibration-acquisition";
const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path));
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const universeFile = "tmp-v2-market-scan-2026-10-07/universe.json";
const universe = JSON.parse(read(universeFile).toString());
const baseProfileFile = "tmp-v2-post-migration-replay-2026-10-07/v39-research-fixed-2r.profile.json";
const profile = resolveV2ReplayProfile(resolve(root, baseProfileFile));
const dates: string[] = [];
for (let ms = Date.parse("2026-08-24T16:00:00Z"); ms <= Date.parse("2026-10-06T16:00:00Z"); ms += 86400000) {
  const date = new Date(ms).toISOString().slice(0, 10);
  try { replaySession(date, profile); dates.push(date); } catch { /* Closed exchange day. */ }
}
const first = replaySession(dates[0], profile).openAt!.getTime() / 1000;
const last = replaySession(dates.at(-1)!, profile).closeAt!.getTime() / 1000;
const dailyFirst = first - Math.max(120, profile.mandate.requiredDailyBars * 3, profile.scanners.regime.emaLongPeriod * 3) * 86400;
const symbols: string[] = [...universe.symbols].sort();
const requests = [];
for (const [benchmark, names] of [[false, symbols], [true, ["XIU.TO"]]] as const) {
  for (const symbol of names) for (const daily of [false, true]) {
    requests.push({ id: `request-${String(requests.length + 1).padStart(3, "0")}`, role: `${benchmark ? "benchmark" : "symbol"}${daily ? "Daily" : "Intraday"}`, symbol, interval: daily ? "1d" : "5m", period1: daily ? dailyFirst : first, period2: last });
  }
}
const variants = [];
for (const supportive of [60, 65, 70, 75]) for (const bars of [6, 12, 20]) for (const stop of [30, 50]) {
  variants.push({ id: `calibration-dev-s${supportive}-n80-bars${bars}-stop${stop}`, minScoreSupportive: supportive, minScoreNeutral: 80, minBarsForClassification: bars, minStopBps: stop });
}
const costFile = "tmp-v2-calibration-prerequisites/cost-policy.json";
const costs = JSON.parse(read(costFile).toString());
const protocol = {
  schemaVersion: "v2-calibration-development-protocol.v1",
  classification: "EXPLORATORY_SELECTED_SAMPLE_DEVELOPMENT_NOT_VALIDATION",
  declaredAt: new Date().toISOString(), initialBalance: "100000", dates, symbols,
  benchmarkSymbol: "XIU.TO", baseProfileFile, baseProfileSha256: hash(read(baseProfileFile)), requests,
  universe: { file: universeFile, sha256: hash(read(universeFile)), recordedDiscoveryAt: universe.discoveredAt, classification: universe.classification, selection: "All 96 archived discovery names; no exclusion by past replay coverage, gate results, price or profitability", limitations: "Current activity/gainer sample, not historical exchange membership; selection and survivorship bias" },
  temporalScope: { start: "2026-08-24", end: "2026-10-06", role: "ALL_EXPOSED_RETROSPECTIVE_DEVELOPMENT", independentValidation: null, historicalHoldout: null, diagnosticsExcluded: ["2026-10-07", "2026-10-09"] },
  prospectiveHoldout: { status: "NOT_STARTED_NO_FROZEN_CANDIDATE", rule: "Predeclare exact dates and membership capture after implementation/candidate freeze, before outcomes; first eligible session must be later than freeze; no deployed activation required", retuning: "Consumes holdout; requires a new one" },
  grid: { maxCombinations: 24, variants, baselineId: "calibration-dev-s75-n80-bars20-stop50", deduplication: "Identical economic outcomes are one observation; 6/12 bars can coincide because ATR requires 15 candles", allowedProfilePaths: ["quality.minScoreSupportive", "quality.minScoreNeutral", "scanners.regime.minBarsForClassification", "quality.minStopBps"], neutralFixed: 80 },
  costs: { file: costFile, sha256: hash(read(costFile)), baseline: costs.baseline, stress: costs.stress, feeClaim: "RESEARCH_ASSUMPTIONS_NOT_VERIFIED_BROKER_FEES", marketFillSlippage: costs.marketFillSlippage, targetFill: costs.targetFill, bracketPolicy: costs.bracketPolicy, realizedPnl: costs.realizedPnl },
  frozenPolicies: { targetR: 2, minRewardRisk: 2, atrFloorPct: 0.35, rejectHostile: true, elevatedGapPremium: 5, otherSettings: "All other archived baseline policies unchanged, including entry/session windows, price/liquidity, risk and exposure caps, EMA periods and exit model; only explicit fees added" },
  coveragePolicy: { fullSessions: true, entirePredeclaredSampleRequiredPerDate: true, entireScheduledWindowRequiredForSweep: true, noSilentSymbolOrDateDropping: true, missingDataIsZeroTrade: false, variantRefetch: false, adjustedCalendar: "XTSE calendar, not generic weekdays", missingSpread: "UNKNOWN_NOT_FABRICATED", missingCorporateEvents: "UNKNOWN_REPLAY_ASSUMPTION_NOT_CERTIFIED_NO_EVENTS" },
  selection: { minimumClosedTrades: 30, minimumProfitFactorExclusive: 1.2, minimumNetExpectancyExclusiveCad: 0, maxDrawdownPct: 5, admissionCapViolations: 0, stability: "Prefer nearby stable settings and cost-stress robustness; no one-trade/session domination", insufficientEvidence: "No candidate; do not force acceptance", productionRecommendation: "NONE_FROM_EXPLORATORY_DATA_ALONE" },
  access: { archiveOnlyThisIncrement: true, ranking: "NOT_STARTED", database: "FORBIDDEN", activation: "NONE", paidServicesOrNewKeys: "NONE" },
};
validateCalibrationProtocol(protocol, profile);
const bytes = JSON.stringify(protocol, null, 2) + "\n";
writeFileSync(resolve(__dirname, "protocol.json"), bytes, { flag: "wx" });
writeFileSync(resolve(__dirname, "protocol.sha256.json"), JSON.stringify({ file: "protocol.json", sha256: hash(bytes), builderSha256: hash(read("tmp-v2-calibration-development-protocol/freeze-protocol.ts")) }, null, 2) + "\n", { flag: "wx" });
console.log(`Frozen ${dates.length} XTSE development sessions, ${symbols.length} selected symbols, ${requests.length} logical requests, ${variants.length} profile combinations. No provider access or ranking.`);
