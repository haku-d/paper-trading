/**
 * Apply a trading-profile recalibration on top of the currently ACTIVE profile,
 * create a fresh DRAFT version, and activate it.
 *
 * Usage:
 *   pnpm exec tsx scripts/apply-profile-recalibration.ts --userId <id> --accountId <id>
 *   pnpm exec tsx scripts/apply-profile-recalibration.ts --userId <id> --accountId <id> --profile apps/web/trading-profile/v31.json
 *
 * Side effects:
 *   - Archives the previous ACTIVE version.
 *   - Creates a new DRAFT version from either the supplied profile snapshot or
 *     the legacy cumulative v18 overrides.
 *   - Activates the new version so subsequent shadow/diagnostic runs use it.
 */

import { prisma } from "../lib/db";
import {
  resolveTradingProfileSnapshot,
  type TradingProfileSnapshot,
} from "../lib/trading-engine/trading-profile";
import { resolveReplayProfile } from "../lib/trading-engine/day-replay-cli";
import {
  activateTradingProfileVersion,
  createDraftTradingProfileVersion,
} from "../lib/trading-engine/trading-profile-repository";

type CliArgs = {
  userId: string;
  accountId: string;
  profile?: string;
};

function usage(): string {
  return [
    "Usage: pnpm exec tsx scripts/apply-profile-recalibration.ts --userId <id> --accountId <id> [--profile <path>]",
    "",
    "Applies a supplied profile JSON snapshot when --profile is provided. Without",
    "--profile, applies the legacy v18 TSX recalibration on top of the current",
    "active snapshot. Creates a fresh DRAFT version and activates it.",
  ].join("\n");
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { userId: "", accountId: "" };
  for (let i = 2; i < argv.length; i += 1) {
    const rawArg = argv[i];
    if (rawArg === "--help" || rawArg === "-h") {
      throw new Error(usage());
    }
    if (!rawArg.startsWith("--")) {
      throw new Error(`Unexpected positional argument: ${rawArg}\n\n${usage()}`);
    }

    const eq = rawArg.indexOf("=");
    const key = eq === -1 ? rawArg.slice(2) : rawArg.slice(2, eq);
    const value = eq === -1 ? String(argv[++i] ?? "") : rawArg.slice(eq + 1);

    switch (key) {
      case "userId":
        args.userId = value;
        break;
      case "accountId":
        args.accountId = value;
        break;
      case "profile":
        args.profile = value;
        break;
      default:
        throw new Error(`Unknown argument: --${key}\n\n${usage()}`);
    }
  }
  if (!args.userId || !args.accountId) {
    throw new Error(`Missing required arguments.\n\n${usage()}`);
  }
  if (args.profile !== undefined && args.profile.trim().length === 0) {
    throw new Error(`--profile requires a path.\n\n${usage()}`);
  }
  return args;
}

// Layered overrides. Each version stacks on top of the prior one so the script
// remains idempotent: running it from any prior active state produces the same
// v18 result.

const V6_OVERRIDES = {
  mandate: {
    maxPriceCad: 100,
    minMedianDollarVolumeCad: 2_000_000,
  },
  scanners: {
    momentum: {
      minRvol: 1.0,
      // Despite the legacy name, this gates intraday (open-to-current) change
      // rather than the vs-prev-close rollup. Gap is surfaced separately.
      minDailyChangePct: 0.5,
    },
    breakoutCandidate: {
      minRvol: 0.9,
      minHeadroomPct: 1.0,
    },
  },
} as const;

// v7 relaxes the data-freshness floor (Yahoo response-time realism) and the
// cent-based planner gates (allow 1-tick brackets on sub-$0.05-ATR names).
const V7_OVERRIDES = {
  dataQuality: {
    maxQuoteAgeMs: 60_000,
  },
  quality: {
    minStopCents: 2,
    minRewardCents: 2,
  },
} as const;

// v8 retunes the profile for a $1,000 small-account TSX scalper:
//   - mandate.maxPriceCad brought back to 30 (sub-$30 universe)
//   - scanners loosened further so most-active small caps trend through them
//   - risk knobs raised to support $10–15 take-profit at 50–70% position sizing
//   - quality gates relaxed: 1.5:1 min R:R, minScore 50
const V8_OVERRIDES = {
  mandate: {
    maxPriceCad: 30,
  },
  scanners: {
    momentum: {
      minRvol: 0.7,
      minDailyChangePct: 0.3,
    },
    breakoutCandidate: {
      minRvol: 0.6,
      minHeadroomPct: 0.5,
    },
  },
  quality: {
    minRewardRisk: 1.5,
    minScore: 50,
  },
  risk: {
    riskPerTradePct: 1.0,
    maxOpenRiskPct: 3.0,
    maxSymbolExposurePct: 70,
    maxGrossExposurePct: 90,
  },
} as const;

// v9 single-knob fix: the data-quality check uses bar START time as the
// freshness reference, so the threshold must cover a full interval + buffer.
// 5min × 1.5 = 7.5min fails whenever we're 2.5min+ into a bar cycle.
// 5min × 3.0 = 15min covers a full 5min cycle with healthy slack.
const V9_OVERRIDES = {
  dataQuality: {
    barStaleMultiplier: 3.0,
  },
} as const;

// v10: two-knob adjustment targeting the user's $1k small-account profile.
//   - maxSymbolExposurePct 70 → 100: lift the single-position cap so the
//     "$1000 into a stock" sizing reaches the user's stated capacity.
//   - maxEntryChaseAtr 0.5 → 0.75: accept 50% wider entry chase so setup
//     candidates (e.g. EQX.TO) that have just run a few cents above the
//     trigger still get a planner pass instead of being parked as watch.
// IMPORTANT: maxGrossExposurePct must move in lockstep with
// maxSymbolExposurePct — the schema rejects snapshots where
// maxSymbolExposurePct > maxGrossExposurePct. Setting maxSymbol=100 while
// leaving maxGross=90 silently fails safeParse and the snapshot reverts to
// defaults.
const V10_OVERRIDES = {
  quality: {
    maxEntryChaseAtr: 0.75,
  },
  risk: {
    maxSymbolExposurePct: 100,
    maxGrossExposurePct: 100,
  },
} as const;

// v13: shrink the observation window so the continuation gate can actually
// fire within a scalping hold time. With windowBars=3 (15min), every scalp
// gets stopped on its protective stop before the deadline; the gate never
// gets a chance. windowBars=1 × barIntervalMinutes=5 gives a 5-minute window
// — short enough to be relevant for "$10–$15 then find next one" scalps.
const V13_OVERRIDES = {
  observation: {
    windowBars: 1,
  },
} as const;

// v14: relax the planning-stage gap filter so fast-moving small caps survive
// planning. PLAN_GAP_THROUGH_LIMIT_ENTRY rejects plans where the latest quote
// is more than N bps away from the planner's intended entry. The 75 bps default
// fires on every KEL.TO-style 8–10¢ move between signal and planning. Raising
// to 150 bps (1.5%) gives scalp candidates a wider lane at the cost of
// slightly worse entry fills.
const V14_OVERRIDES = {
  risk: {
    maxEntryGapBps: 150,
  },
} as const;

// v15: raise the per-trade risk budget from 1.0% to 2.0%. Combined with v10/v14
// (maxSymbolExposurePct: 100, maxEntryGapBps: 150), this lets the position-sizing
// math push through the commission hurdle on small-cap scalps. With stop_distance
// = ATR on a $10 stock, riskPerTradePct: 2 means up to 1R = $20 moves — at 1.5R
// reward = $30, well past the ~$2 commission drag per round-trip.
const V15_OVERRIDES = {
  risk: {
    riskPerTradePct: 2.0,
  },
} as const;

// v16: tighten scanner signal quality so we don't trade weak breakouts. Most of
// the marginal signals that became today's losers came from
// scanners.breakoutCandidate.maxAtrClosePct: 8 with minHeadroomPct: 0.5.
const V16_OVERRIDES = {
  scanners: {
    momentum: {
      minRvol: 1.0,
    },
    breakoutCandidate: {
      minRvol: 0.8,
      minHeadroomPct: 1.0,
      maxAtrClosePct: 6,
    },
  },
} as const;

// v17: tighten risk knobs while slightly loosening scanners. Drops per-trade
// risk to 0.75% and daily-loss cap to 1.5% (so a single bad day can't bleed
// the account), caps per-symbol exposure at 35%, lowers max-slippage and entry-gap.
const V17_OVERRIDES = {
  risk: {
    maxEntryGapBps: 100,
    maxOpenRiskPct: 2.5,
    maxSlippageBps: 35,
    maxDailyLossPct: 1.5,
    riskPerTradePct: 0.75,
    maxSymbolExposurePct: 35,
  },
  scanners: {
    momentum: {
      minRvol: 0.8,
    },
    breakoutCandidate: {
      minHeadroomPct: 0.8,
    },
  },
} as const;

// v18: fix the 5-minute scalping trap. Today (2026-09-14) the profile produced
// 25 trades with 40% win rate and -$12.35 P&L because:
//   - observation.windowBars=1 × barIntervalMinutes=5 → 5-min observation window
//     too short for the planned R:R=2 targets to fill; force-close at market
//     captured only 20.5% of planned reward on winners but 93.7% of planned risk
//     on losers.
//   - quality.minScore=50 let in signals that scored 60-70; loss cluster sat
//     there while wins averaged 72.
//   - mandate.minMedianDollarVolumeCad: 2M allowed illiquid names (ARG.TO 4 of 6
//     trades were losers).
//   - 3 concurrent positions at 16:50 (WCP, T, ATH, KEL) all moved together,
//     amplifying the loss asymmetry.
// Fixes: longer observation window with stricter continuation gate, higher
// quality bar, liquid-name mandate, lower concurrency.
const V18_OVERRIDES = {
  observation: {
    windowBars: 6, // 6 × 5min = 30-min initial window; matches planned 0.5-1% targets
    continuationGate: {
      clauses: {
        profitThresholdBps: 25, // gate must see 0.25% profit to extend (was 0.10%)
      },
    },
  },
  quality: {
    minScore: 75, // was 50 — filter out the 60-70 cluster where losses cluster
    minRewardRisk: 2.5, // was 1.5 — compensate for 1.85x loss/winner asymmetry
    minResistanceRewardRisk: 2.5, // was 2.0
    maxEntryChaseAtr: 0.5, // was 0.75 — fewer chase entries
    minBarVolumeSma: 200_000, // was 100_000 — avoid illiquid names
  },
  mandate: {
    minAdv20Shares: 500_000, // was 300_000
    minMedianDollarVolumeCad: 5_000_000, // was 2_000_000 — ARG.TO/BTE.TO lose rate
  },
  risk: {
    maxPositions: 2, // was 3 — reduce same-direction correlation
  },
} as const;

function applyOverrides(snapshot: TradingProfileSnapshot): TradingProfileSnapshot {
  // resolveTradingProfileSnapshot is strict — we must always pass a complete snapshot.
  // Mutate the small set of fields we care about.
  const next: TradingProfileSnapshot = {
    ...snapshot,
    mandate: {
      ...snapshot.mandate,
      ...V6_OVERRIDES.mandate,
      ...V8_OVERRIDES.mandate,
      ...V18_OVERRIDES.mandate,
    },
    scanners: {
      momentum: {
        ...snapshot.scanners.momentum,
        ...V6_OVERRIDES.scanners.momentum,
        ...V8_OVERRIDES.scanners.momentum,
        ...V16_OVERRIDES.scanners.momentum,
        ...V17_OVERRIDES.scanners.momentum,
      },
      breakoutCandidate: {
        ...snapshot.scanners.breakoutCandidate,
        ...V6_OVERRIDES.scanners.breakoutCandidate,
        ...V8_OVERRIDES.scanners.breakoutCandidate,
        ...V16_OVERRIDES.scanners.breakoutCandidate,
        ...V17_OVERRIDES.scanners.breakoutCandidate,
      },
    },
    dataQuality: { ...snapshot.dataQuality, ...V7_OVERRIDES.dataQuality, ...V9_OVERRIDES.dataQuality },
    quality: {
      ...snapshot.quality,
      ...V7_OVERRIDES.quality,
      ...V8_OVERRIDES.quality,
      ...V10_OVERRIDES.quality,
      ...V18_OVERRIDES.quality,
    },
    session: { ...snapshot.session },
    observation: {
      ...snapshot.observation,
      ...V13_OVERRIDES.observation,
      ...V18_OVERRIDES.observation,
      continuationGate: {
        ...snapshot.observation.continuationGate,
        ...V18_OVERRIDES.observation.continuationGate,
        clauses: {
          ...snapshot.observation.continuationGate.clauses,
          ...V18_OVERRIDES.observation.continuationGate.clauses,
        },
      },
    },
    risk: {
      ...snapshot.risk,
      ...V8_OVERRIDES.risk,
      ...V10_OVERRIDES.risk,
      ...V14_OVERRIDES.risk,
      ...V15_OVERRIDES.risk,
      ...V17_OVERRIDES.risk,
      ...V18_OVERRIDES.risk,
    },
  };
  return resolveTradingProfileSnapshot(next);
}

function printSnapshotDelta(currentSnapshot: TradingProfileSnapshot, targetSnapshot: TradingProfileSnapshot): void {
  const rows: Array<[string, unknown, unknown]> = [
    ["profileVersionId", currentSnapshot.profileVersionId, targetSnapshot.profileVersionId],
    ["name", currentSnapshot.name, targetSnapshot.name],
    ["mandate.minAdv20Shares", currentSnapshot.mandate.minAdv20Shares, targetSnapshot.mandate.minAdv20Shares],
    ["mandate.minMedianDollarVolumeCad", currentSnapshot.mandate.minMedianDollarVolumeCad, targetSnapshot.mandate.minMedianDollarVolumeCad],
    ["scanners.momentum.minRvol", currentSnapshot.scanners.momentum.minRvol, targetSnapshot.scanners.momentum.minRvol],
    ["scanners.breakoutCandidate.minRvol", currentSnapshot.scanners.breakoutCandidate.minRvol, targetSnapshot.scanners.breakoutCandidate.minRvol],
    ["quality.minScore", currentSnapshot.quality.minScore, targetSnapshot.quality.minScore],
    ["quality.minRewardRisk", currentSnapshot.quality.minRewardRisk, targetSnapshot.quality.minRewardRisk],
    ["session.entryEndMinutes", currentSnapshot.session.entryEndMinutes, targetSnapshot.session.entryEndMinutes],
    ["risk.riskPerTradePct", currentSnapshot.risk.riskPerTradePct, targetSnapshot.risk.riskPerTradePct],
    ["risk.maxPositions", currentSnapshot.risk.maxPositions, targetSnapshot.risk.maxPositions],
  ];

  for (const [label, before, after] of rows) {
    if (before !== after) {
      console.log(`  ${label}: ${String(before)} -> ${String(after)}`);
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  const { userId, accountId } = args;

  const profile = await prisma.tradingProfile.findFirst({ 
    where: { userId, accountId },
    include: { activeVersion: true },
  });
  if (!profile?.activeVersion) {
    throw new Error(`No active trading profile for userId=${userId} accountId=${accountId}.`);
  }

  console.log(`Current ACTIVE: ${profile.name} v${profile.activeVersion.version} (${profile.activeVersion.id})`);
  const currentSnapshot = resolveTradingProfileSnapshot(profile.activeVersion.config as never);
  const targetSnapshot = args.profile
    ? resolveReplayProfile(args.profile)
    : applyOverrides(currentSnapshot);

  if (args.profile) {
    console.log(`\nApplying profile snapshot: ${args.profile}`);
    console.log(`Target profileVersionId: ${targetSnapshot.profileVersionId}`);
    console.log("Field changes:");
    printSnapshotDelta(currentSnapshot, targetSnapshot);
  } else {
    console.log("\nv18 overrides (cumulative over v6/v7/v8/v9/v10/v13/v14/v15/v16/v17):");
    console.log(`  mandate.maxPriceCad:                          ${currentSnapshot.mandate.maxPriceCad} -> ${targetSnapshot.mandate.maxPriceCad}  (v8)`);
    console.log(`  mandate.minMedianDollarVolumeCad:             ${currentSnapshot.mandate.minMedianDollarVolumeCad} -> ${targetSnapshot.mandate.minMedianDollarVolumeCad}  (v18)`);
    console.log(`  mandate.minAdv20Shares:                       ${currentSnapshot.mandate.minAdv20Shares} -> ${targetSnapshot.mandate.minAdv20Shares}  (v18)`);
    console.log(`  scanners.momentum.minRvol:                    ${currentSnapshot.scanners.momentum.minRvol} -> ${targetSnapshot.scanners.momentum.minRvol}  (v17)`);
    console.log(`  scanners.momentum.minSessionChangePct (legacy minDailyChangePct):  ${currentSnapshot.scanners.momentum.minDailyChangePct} -> ${targetSnapshot.scanners.momentum.minDailyChangePct}  (v8)`);
    console.log(`  scanners.breakoutCandidate.minRvol:           ${currentSnapshot.scanners.breakoutCandidate.minRvol} -> ${targetSnapshot.scanners.breakoutCandidate.minRvol}  (v16)`);
    console.log(`  scanners.breakoutCandidate.minHeadroomPct:    ${currentSnapshot.scanners.breakoutCandidate.minHeadroomPct} -> ${targetSnapshot.scanners.breakoutCandidate.minHeadroomPct}  (v17)`);
    console.log(`  scanners.breakoutCandidate.maxAtrClosePct:    ${currentSnapshot.scanners.breakoutCandidate.maxAtrClosePct} -> ${targetSnapshot.scanners.breakoutCandidate.maxAtrClosePct}  (v16)`);
    console.log(`  dataQuality.maxQuoteAgeMs:                    ${currentSnapshot.dataQuality.maxQuoteAgeMs} -> ${targetSnapshot.dataQuality.maxQuoteAgeMs}  (v7)`);
    console.log(`  dataQuality.barStaleMultiplier:               ${currentSnapshot.dataQuality.barStaleMultiplier} -> ${targetSnapshot.dataQuality.barStaleMultiplier}  (v9)`);
    console.log(`  quality.minStopCents:                         ${currentSnapshot.quality.minStopCents} -> ${targetSnapshot.quality.minStopCents}  (v7)`);
    console.log(`  quality.minRewardCents:                       ${currentSnapshot.quality.minRewardCents} -> ${targetSnapshot.quality.minRewardCents}  (v7)`);
    console.log(`  quality.minRewardRisk:                        ${currentSnapshot.quality.minRewardRisk} -> ${targetSnapshot.quality.minRewardRisk}  (v18)`);
    console.log(`  quality.minResistanceRewardRisk:              ${currentSnapshot.quality.minResistanceRewardRisk} -> ${targetSnapshot.quality.minResistanceRewardRisk}  (v18)`);
    console.log(`  quality.minScore:                             ${currentSnapshot.quality.minScore} -> ${targetSnapshot.quality.minScore}  (v18)`);
    console.log(`  quality.maxEntryChaseAtr:                     ${currentSnapshot.quality.maxEntryChaseAtr} -> ${targetSnapshot.quality.maxEntryChaseAtr}  (v18)`);
    console.log(`  quality.minBarVolumeSma:                      ${currentSnapshot.quality.minBarVolumeSma} -> ${targetSnapshot.quality.minBarVolumeSma}  (v18)`);
    console.log(`  observation.windowBars:                       ${currentSnapshot.observation.windowBars} -> ${targetSnapshot.observation.windowBars}  (v18)`);
    console.log(`  observation.continuationGate.clauses.profitThresholdBps: ${currentSnapshot.observation.continuationGate.clauses.profitThresholdBps} -> ${targetSnapshot.observation.continuationGate.clauses.profitThresholdBps}  (v18)`);
    console.log(`  risk.riskPerTradePct:                         ${currentSnapshot.risk.riskPerTradePct} -> ${targetSnapshot.risk.riskPerTradePct}  (v17)`);
    console.log(`  risk.maxOpenRiskPct:                          ${currentSnapshot.risk.maxOpenRiskPct} -> ${targetSnapshot.risk.maxOpenRiskPct}  (v17)`);
    console.log(`  risk.maxDailyLossPct:                         ${currentSnapshot.risk.maxDailyLossPct} -> ${targetSnapshot.risk.maxDailyLossPct}  (v17)`);
    console.log(`  risk.maxSymbolExposurePct:                    ${currentSnapshot.risk.maxSymbolExposurePct} -> ${targetSnapshot.risk.maxSymbolExposurePct}  (v17)`);
    console.log(`  risk.maxGrossExposurePct:                     ${currentSnapshot.risk.maxGrossExposurePct} -> ${targetSnapshot.risk.maxGrossExposurePct}  (v10)`);
    console.log(`  risk.maxEntryGapBps:                          ${currentSnapshot.risk.maxEntryGapBps} -> ${targetSnapshot.risk.maxEntryGapBps}  (v17)`);
    console.log(`  risk.maxSlippageBps:                          ${currentSnapshot.risk.maxSlippageBps} -> ${targetSnapshot.risk.maxSlippageBps}  (v17)`);
    console.log(`  risk.maxPositions:                            ${currentSnapshot.risk.maxPositions} -> ${targetSnapshot.risk.maxPositions}  (v18)`);
  }

  console.log("\nCreating DRAFT version...");
  const record = await createDraftTradingProfileVersion({
    userId,
    accountId,
    snapshot: targetSnapshot,
    actorId: userId,
  });
  console.log(`Created DRAFT version ${record.version.version} (${record.version.id})`);

  console.log(`\nActivating v${record.version.version}...`);
  const activated = await activateTradingProfileVersion({
    userId,
    accountId,
    versionId: record.version.id,
  });
  if (!activated) {
    throw new Error(`Failed to activate version ${record.version.id}`);
  }
  console.log(`ACTIVE: v${activated.version.version} (${activated.version.id}, status=${activated.version.status})`);
  console.log("\nNext: pnpm exec tsx scripts/profile-blocker-stats.ts --userId <id> --accountId <id> --limit 50");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
