import { z } from "zod";

export const TRADING_PROFILE_SCHEMA_VERSION = "trading-profile.v1";
export const DEFAULT_TRADING_PROFILE_ID = "DEFAULT_TSX_INTRADAY";
export const DEFAULT_TRADING_PROFILE_VERSION_ID = "DEFAULT_TSX_INTRADAY.v1";
export const ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID = "ross-cameron-tsx-momentum-v3" as const;
export const ROSS_CAMERON_TSX_MOMENTUM_ACTIVATION_READY = false as const;

const positiveNumber = z.number().finite().positive();
const nonNegativeNumber = z.number().finite().nonnegative();

export const AutonomousEntryIntervalSchema = z.enum(["2m", "5m"]);
export type AutonomousEntryInterval = z.infer<typeof AutonomousEntryIntervalSchema>;
export const DEFAULT_AUTONOMOUS_ENTRY_INTERVAL: AutonomousEntryInterval = "5m";

export const TradingProfileSnapshotSchema = z.object({
  profileId: z.string().min(1),
  profileVersionId: z.string().min(1),
  schemaVersion: z.literal(TRADING_PROFILE_SCHEMA_VERSION),
  name: z.string().min(1),
  strategyId: z.literal(ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID).optional(),
  mandate: z.object({
    minPriceCad: positiveNumber,
    maxPriceCad: positiveNumber,
    minAdv20Shares: nonNegativeNumber,
    minMedianDollarVolumeCad: nonNegativeNumber,
    requiredDailyBars: z.number().int().positive(),
  }),
  dataQuality: z.object({
    maxQuoteAgeMs: positiveNumber,
    barStaleMultiplier: positiveNumber,
    maxQuoteLatestCloseDivergencePct: positiveNumber,
    allowMissingSpreadInSandbox: z.boolean(),
  }),
  scanners: z.object({
    momentum: z.object({
      minRvol: positiveNumber,
      // Minimum intraday (open-to-current) percent move required by the
      // momentum scanner. Despite the legacy `minDailyChangePct` name, this
      // now gates session change rather than the vs-prev-close rollup, so a
      // stock that gaps down overnight but recovers intraday can still pass.
      minDailyChangePct: z.number().finite(),
      minQuoteVolumeShares: nonNegativeNumber,
    }),
    breakoutCandidate: z.object({
      resistanceAtrTolerance: positiveNumber,
      minHeadroomPct: nonNegativeNumber,
      minRvol: positiveNumber,
      maxAtrClosePct: positiveNumber,
    }),
  }),
  setups: z.object({
    breakout: z.object({ minCloseLocation: positiveNumber }),
    breakoutRetest: z.object({ retestAtrTolerance: positiveNumber }),
    pullbackInTrend: z.object({ emaAtrTolerance: positiveNumber }),
    rangeBreakCompression: z.object({ maxCompressionPct: positiveNumber }),
  }),
  quality: z.object({
    minScore: z.number().int().min(0).max(100),
    maxCurrentSpreadBps: positiveNumber,
    minRewardRisk: positiveNumber,
    /** Minimum reward distance as basis points of the entry price. Price-relative so it scales
     *  with the symbol's price level; replaces the cents-based floor which was inconsistent
     *  across price ranges (e.g. 2c = 0.02% on a $100 stock but 0.2% on a $10 stock). */
    minRewardBps: positiveNumber,
    /** Minimum stop distance as basis points of the entry price. See minRewardBps. */
    minStopBps: positiveNumber,
    minStopAtrMultiple: positiveNumber,
    maxStopAtrMultiple: positiveNumber,
    maxEntryChaseAtr: positiveNumber,
    minResistanceRewardRisk: positiveNumber,
    minBarVolumeSma: nonNegativeNumber,
    maxAtrClosePct: positiveNumber,
    earlyEntry: z.object({
      enabled: z.boolean(),
      maxScoreShortfall: z.number().int().min(0).max(20),
      allowedSetups: z.array(z.enum(["breakout", "breakout_retest", "vwap_reclaim", "pullback_in_trend", "range_break_compression"])),
      requireAnyScannerPassed: z.boolean(),
      riskMultiplier: positiveNumber.max(1),
    }).strict().optional(),
  }),
  session: z.object({
    entryStartMinutes: z.number().int().min(0).max(24 * 60 - 1),
    entryEndMinutes: z.number().int().min(0).max(24 * 60 - 1),
    /**
     * Minutes before market close at which new entries stop being accepted.
     * Defaults to 30 when omitted, matching the legacy safe cutoff used by
     * `isXtseEntryWindowOpen`. Larger values pull the cutoff earlier in the
     * session; smaller values push it closer to the bell.
     */
    closeCutoffMinutes: z.number().int().min(0).max(24 * 60 - 1).optional(),
  }),
  autonomous: z.object({
    entryInterval: AutonomousEntryIntervalSchema.default(DEFAULT_AUTONOMOUS_ENTRY_INTERVAL),
    chartExit: z.object({
      requireProfit: z.boolean().default(true),
      minProfitBps: z.number().finite().nonnegative().default(5),
    }).strict().default({ requireProfit: true, minProfitBps: 5 }),
  }).strict().default({ entryInterval: DEFAULT_AUTONOMOUS_ENTRY_INTERVAL, chartExit: { requireProfit: true, minProfitBps: 5 } }),
  observation: z.object({
    windowBars: z.number().int().positive(),
    barIntervalMinutes: z.number().int().positive(),
    maxWindowMinutes: z.number().int().positive().optional(),
    profitProtection: z.object({
      enabled: z.boolean(),
      minMfeBps: z.number().nonnegative(),
      maxRetracementPct: positiveNumber.max(100),
      requireContinuationExtension: z.boolean(),
      minContinuationExtensions: z.number().int().nonnegative().optional(),
    }).strict().optional(),
    continuationGate: z.object({
      enabled: z.boolean(),
      maxExtensions: z.number().int().nonnegative(),
      emaPeriod: z.number().int().positive(),
      priorWindowBars: z.number().int().positive(),
      clauses: z.object({
        priceAboveVwap: z.boolean(),
        priceAboveEma20: z.boolean(),
        noLowerLow: z.boolean(),
        healthyVolume: z.boolean(),
        profitThresholdBps: z.number().nonnegative(),
      }).strict(),
    }).strict(),
  }),
  risk: z.object({
    riskPerTradePct: positiveNumber.max(2),
    maxOpenRiskPct: positiveNumber,
    maxDailyLossPct: positiveNumber,
    maxDrawdownPct: positiveNumber,
    maxPositions: z.number().int().positive(),
    maxSymbolExposurePct: positiveNumber,
    maxGrossExposurePct: positiveNumber,
    maxLiquidityParticipationPct: positiveNumber,
    maxSectorExposurePct: positiveNumber.optional(),
    maxEntryGapBps: positiveNumber.optional(),
    maxSlippageBps: positiveNumber.optional(),
    /**
     * Per-share commission rate. Combined with `commissionMin` via
     * `max(commissionMin, qty * commissionPerShare)` per fill.
     * Default: 0 (free). Set in the active profile's `risk` config.
     */
    commissionPerShare: nonNegativeNumber.optional(),
    /**
     * Minimum commission per fill. The fill engine pays
     * `max(commissionMin, qty * commissionPerShare)` per fill.
     * Default: 0 (free).
     */
    commissionMin: nonNegativeNumber.optional(),
  }),
}).superRefine((profile, ctx) => {
  if (profile.mandate.minPriceCad >= profile.mandate.maxPriceCad) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["mandate", "minPriceCad"],
      message: "Minimum price must be below maximum price",
    });
  }

  if (profile.quality.minStopAtrMultiple >= profile.quality.maxStopAtrMultiple) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["quality", "minStopAtrMultiple"],
      message: "Minimum stop ATR multiple must be below maximum stop ATR multiple",
    });
  }

  if (profile.session.entryStartMinutes >= profile.session.entryEndMinutes) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["session", "entryStartMinutes"],
      message: "Entry start must be before entry end",
    });
  }

  if (profile.risk.riskPerTradePct > profile.risk.maxOpenRiskPct) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["risk", "riskPerTradePct"],
      message: "Per-trade risk cannot exceed the total open-risk cap",
    });
  }

  if (profile.risk.maxSymbolExposurePct > profile.risk.maxGrossExposurePct) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["risk", "maxSymbolExposurePct"],
      message: "Per-symbol exposure cannot exceed the gross exposure cap",
    });
  }

  if (profile.risk.maxSectorExposurePct && profile.risk.maxSectorExposurePct > profile.risk.maxGrossExposurePct) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["risk", "maxSectorExposurePct"],
      message: "Sector exposure cannot exceed the gross exposure cap",
    });
  }

  if (profile.observation.windowBars * profile.observation.barIntervalMinutes > (profile.observation.maxWindowMinutes ?? 240)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["observation", "windowBars"],
      message: "Observation window (bars × minutes) must fit inside an intraday session",
    });
  }
});

export type TradingProfileSnapshot = z.infer<typeof TradingProfileSnapshotSchema>;

export const DEFAULT_TRADING_PROFILE: TradingProfileSnapshot = TradingProfileSnapshotSchema.parse({
  profileId: DEFAULT_TRADING_PROFILE_ID,
  profileVersionId: DEFAULT_TRADING_PROFILE_VERSION_ID,
  schemaVersion: TRADING_PROFILE_SCHEMA_VERSION,
  name: "Default TSX intraday paper profile",
  mandate: {
    minPriceCad: 3,
    maxPriceCad: 30,
    minAdv20Shares: 300_000,
    minMedianDollarVolumeCad: 5_000_000,
    requiredDailyBars: 20,
  },
  dataQuality: {
    maxQuoteAgeMs: 15 * 60 * 1000,
    barStaleMultiplier: 3,
    maxQuoteLatestCloseDivergencePct: 10,
    allowMissingSpreadInSandbox: true,
  },
  scanners: {
    momentum: {
      minRvol: 1.5,
      minDailyChangePct: 1,
      minQuoteVolumeShares: 300_000,
    },
    breakoutCandidate: {
      resistanceAtrTolerance: 0.5,
      minHeadroomPct: 2,
      minRvol: 1.1,
      maxAtrClosePct: 8,
    },
  },
  setups: {
    breakout: { minCloseLocation: 0.65 },
    breakoutRetest: { retestAtrTolerance: 0.25 },
    pullbackInTrend: { emaAtrTolerance: 0.6 },
    rangeBreakCompression: { maxCompressionPct: 3 },
  },
  quality: {
    minScore: 70,
    maxCurrentSpreadBps: 75,
    minRewardRisk: 2,
    minRewardBps: 20,
    minStopBps: 20,
    minStopAtrMultiple: 0.5,
    maxStopAtrMultiple: 2,
    maxEntryChaseAtr: 1,
    minResistanceRewardRisk: 2,
    minBarVolumeSma: 100_000,
    maxAtrClosePct: 8,
    earlyEntry: {
      enabled: false,
      maxScoreShortfall: 0,
      allowedSetups: [],
      requireAnyScannerPassed: true,
      riskMultiplier: 0.5,
    },
  },
  session: {
    entryStartMinutes: 9 * 60 + 40,
    entryEndMinutes: 15 * 60 + 30,
    closeCutoffMinutes: 30,
  },
  autonomous: {
    entryInterval: DEFAULT_AUTONOMOUS_ENTRY_INTERVAL,
  },
  observation: {
    windowBars: 3,
    barIntervalMinutes: 5,
    maxWindowMinutes: 240,
    profitProtection: {
      enabled: false,
      minMfeBps: 50,
      maxRetracementPct: 45,
      requireContinuationExtension: true,
      minContinuationExtensions: 1,
    },
    continuationGate: {
      enabled: false,
      maxExtensions: 1,
      emaPeriod: 20,
      priorWindowBars: 3,
      clauses: {
        priceAboveVwap: true,
        priceAboveEma20: true,
        noLowerLow: true,
        healthyVolume: true,
        profitThresholdBps: 10,
      },
    },
  },
  risk: {
    riskPerTradePct: 0.25,
    maxOpenRiskPct: 1,
    maxDailyLossPct: 2,
    maxDrawdownPct: 5,
    maxPositions: 3,
    maxSymbolExposurePct: 25,
    maxGrossExposurePct: 75,
    maxLiquidityParticipationPct: 2,
    maxSectorExposurePct: 50,
    maxEntryGapBps: 75,
    maxSlippageBps: 50,
    commissionPerShare: 0,
    commissionMin: 0,
  },
});

export const ROSS_CAMERON_TSX_MOMENTUM_PROFILE: TradingProfileSnapshot = TradingProfileSnapshotSchema.parse({
  ...DEFAULT_TRADING_PROFILE,
  profileId: "ROSS_CAMERON_TSX_MOMENTUM",
  profileVersionId: "ROSS_CAMERON_TSX_MOMENTUM.v3",
  name: "Ross Cameron-Style TSX Momentum v3 (Paper Draft)",
  strategyId: ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID,
  mandate: {
    ...DEFAULT_TRADING_PROFILE.mandate,
    minPriceCad: 2,
    maxPriceCad: 20,
  },
  dataQuality: {
    ...DEFAULT_TRADING_PROFILE.dataQuality,
    maxQuoteAgeMs: 5_000,
  },
  quality: {
    ...DEFAULT_TRADING_PROFILE.quality,
    maxCurrentSpreadBps: 100,
    minStopAtrMultiple: 1,
    maxStopAtrMultiple: 100,
  },
  scanners: {
    ...DEFAULT_TRADING_PROFILE.scanners,
    momentum: {
      ...DEFAULT_TRADING_PROFILE.scanners.momentum,
      minDailyChangePct: 10,
    },
  },
  session: {
    ...DEFAULT_TRADING_PROFILE.session,
    entryStartMinutes: 9 * 60 + 30,
    entryEndMinutes: 14 * 60,
    closeCutoffMinutes: 10,
  },
  risk: {
    ...DEFAULT_TRADING_PROFILE.risk,
    riskPerTradePct: 1,
    maxOpenRiskPct: 2,
    maxDailyLossPct: 3,
    maxPositions: 1,
    maxSymbolExposurePct: 50,
  },
});

function deepMerge<T extends Record<string, unknown>>(target: T, source: Record<string, unknown>): T {
  const output = { ...target };
  for (const key of Object.keys(source)) {
    const sourceVal = source[key];
    const targetVal = target[key as keyof T];
    if (sourceVal === undefined || sourceVal === null) continue;
    if (
      typeof sourceVal === "object" &&
      !Array.isArray(sourceVal) &&
      typeof targetVal === "object" &&
      !Array.isArray(targetVal)
    ) {
      (output as Record<string, unknown>)[key] = deepMerge(targetVal as Record<string, unknown>, sourceVal as Record<string, unknown>);
    } else {
      (output as Record<string, unknown>)[key] = sourceVal;
    }
  }
  return output;
}

export function resolveTradingProfileSnapshot(profile?: unknown): TradingProfileSnapshot {
  if (!profile || typeof profile !== "object") {
    return DEFAULT_TRADING_PROFILE;
  }

  const directParse = TradingProfileSnapshotSchema.safeParse(profile);
  if (directParse.success) {
    return directParse.data;
  }

  const merged = deepMerge(DEFAULT_TRADING_PROFILE as unknown as Record<string, unknown>, profile as Record<string, unknown>);
  const mergedParse = TradingProfileSnapshotSchema.safeParse(merged);
  if (mergedParse.success) {
    return mergedParse.data;
  }

  return DEFAULT_TRADING_PROFILE;
}
