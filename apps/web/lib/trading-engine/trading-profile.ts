import { z } from "zod";

export const TRADING_PROFILE_SCHEMA_VERSION = "trading-profile.v1";
export const TRADING_PROFILE_V2_SCHEMA_VERSION = "trading-profile.v2";
export const DEFAULT_TRADING_PROFILE_ID = "DEFAULT_TSX_INTRADAY";
export const DEFAULT_TRADING_PROFILE_VERSION_ID = "DEFAULT_TSX_INTRADAY.v1";
export const DEFAULT_TRADING_PROFILE_V2_VERSION_ID = "DEFAULT_TSX_INTRADAY.v2";

/**
 * Strategy v2 (TSX Short-Duration Momentum v2) feature flag.
 * When true, the runner consults v2 profile fields (regime, gap bands, exit model, etc.)
 * and uses the v2 contract versions in pipeline-contracts.ts.
 * When false, the codebase behaves exactly as it did before Phase 1.
 *
 * Resolved at module load from the `STRATEGY_V2_ENABLED` env var. Accepted truthy
 * values are `"1"` and `"true"` (case-insensitive); anything else is off. Defaults
 * to off so an unset var matches the pre-Phase-1 behavior. The promotion procedure
 * in `tasks/promotion-checklist-v2.md` flips this for paper/live accounts.
 */
const STRATEGY_V2_ENABLED_RAW = process.env.STRATEGY_V2_ENABLED;
export const STRATEGY_V2_ENABLED = STRATEGY_V2_ENABLED_RAW === "1"
  || STRATEGY_V2_ENABLED_RAW?.toLowerCase() === "true";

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
  mandate: z.object({
    minPriceCad: positiveNumber,
    maxPriceCad: positiveNumber,
    minAdv20Shares: nonNegativeNumber,
    minMedianDollarVolumeCad: nonNegativeNumber,
    requiredDailyBars: z.number().int().positive(),
    /**
     * v2 §6.2 — corporate-action quarantine policy. Optional so v1 profiles
     * remain valid; v2 mandates default values when STRATEGY_V2_ENABLED=true.
     */
    exclusionReasons: z.object({
      pendingCorporateAction: z.boolean(),
      recentSplitDays: z.number().int().nonnegative(),
      haltOrResumeAnomaly: z.boolean(),
    }).strict().optional(),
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
      /**
       * v2 §8.2 — preferred minimum session-change percent for momentum qualification.
       * Optional so v1 profiles remain valid; v2 will read this when STRATEGY_V2_ENABLED.
       */
      minSessionChangePct: z.number().finite().nonnegative().optional(),
      /**
       * v2 §8.2 — when true, gap-down stocks may qualify via VWAP Reclaim setups.
       * Optional so v1 profiles remain valid.
       */
      allowGapDownRecovery: z.boolean().optional(),
    }),
    breakoutCandidate: z.object({
      resistanceAtrTolerance: positiveNumber,
      minHeadroomPct: nonNegativeNumber,
      minRvol: positiveNumber,
      maxAtrClosePct: positiveNumber,
    }),
    /**
     * v2 §22.1 — market regime classification inputs. Optional so v1 profiles
     * remain valid; v2 mandates default values when STRATEGY_V2_ENABLED=true.
     */
    regime: z.object({
      proxySymbols: z.array(z.string()).min(1),
      minBarsForClassification: z.number().int().positive(),
      emaShortPeriod: z.number().int().positive(),
      emaLongPeriod: z.number().int().positive(),
      negativeSessionChangePct: z.number().finite(),
    }).strict().optional(),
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
    /**
     * v2 §22.3 — minimum candidate score required in SUPPORTIVE market regime.
     * Optional so v1 profiles remain valid. v2 defaults to 75.
     */
    minScoreSupportive: z.number().int().min(0).max(100).optional(),
    /**
     * v2 §22.3 — minimum candidate score required in NEUTRAL market regime.
     * Optional so v1 profiles remain valid. v2 defaults to 80.
     */
    minScoreNeutral: z.number().int().min(0).max(100).optional(),
    /**
     * v2 §22.3 — when true, HOSTILE regime blocks all new long entries.
     * Optional so v1 profiles remain valid. v2 defaults to true.
     */
    noEntriesHostile: z.boolean().optional(),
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
    /**
     * v2 §19 + §21 — bar state machine config. Snapshot of post-entry bar logic.
     * Optional in v1 schema; required when STRATEGY_V2_ENABLED=true (enforced by
     * TradingProfileSnapshotV2Schema).
     */
    barStateMachine: z.object({
      baseWindowBars: z.number().int().min(1).max(10),
      maxExtensions: z.number().int().min(0).max(5),
      bar1FailureRiskMultiple: z.number().min(0).max(2),
      bar2NoProgressMfeRMultiple: z.number().min(0).max(2),
    }).strict().optional(),
  }),
  risk: z.object({
    riskPerTradePct: positiveNumber,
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
    /**
     * v2 §3.1 — absolute dollar risk cap per trade. Independent of riskPerTradePct;
     * the effective per-trade risk is `min(riskPerTradePct × equity, absoluteRiskPerTradeCad)`.
     * v1 has no equivalent; this is optional to keep v1 profiles valid.
     */
    absoluteRiskPerTradeCad: nonNegativeNumber.optional(),
    /**
     * v2 §3.3 — number of consecutive closed losing trades that triggers a session lock.
     * Defaults to 3 when absent. Independent of (and additive to) maxDailyLossPct.
     */
    consecutiveLossLockCount: z.number().int().nonnegative().optional(),
    /**
     * v2 §5.2 — maximum absolute gap (%) tolerated by Strategy v2. Symbols with
     * |gap| above this band are excluded from v2 entirely (no setups triggered).
     * Default: 8 (percent). Optional so v1 profiles remain valid.
     */
    maxEntryGapAbsolutePct: positiveNumber.optional(),
    /**
     * v2 §5.2 — gap band lower bound (%). Symbols with |gap| ≥ this and ≤ maxEntryGapAbsolutePct
     * are in the ELEVATED band and require elevated score threshold.
     */
    elevatedGapBandMinPct: positiveNumber.optional(),
    /**
     * v2 §5.2 — gap band upper bound (%). Symbols with |gap| ≥ elevatedGapBandMinPct
     * AND ≤ this are ELEVATED. Above this ⇒ EXCLUDED.
     */
    elevatedGapBandMaxPct: positiveNumber.optional(),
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

/**
 * v2 schema — strictly enforces every v2-required field. Used when
 * STRATEGY_V2_ENABLED=true. The v2 schema is a refinement of the v1
 * schema: all v1 fields remain valid; v2 fields become required and
 * v2 cross-constraints are added.
 */
export const TradingProfileSnapshotV2Schema = z.object({
  profileId: z.string().min(1),
  profileVersionId: z.string().min(1),
  schemaVersion: z.literal(TRADING_PROFILE_V2_SCHEMA_VERSION),
  name: z.string().min(1),
  mandate: z.object({
    minPriceCad: positiveNumber,
    maxPriceCad: positiveNumber,
    minAdv20Shares: nonNegativeNumber,
    minMedianDollarVolumeCad: nonNegativeNumber,
    requiredDailyBars: z.number().int().positive(),
    exclusionReasons: z.object({
      pendingCorporateAction: z.boolean(),
      recentSplitDays: z.number().int().nonnegative(),
      haltOrResumeAnomaly: z.boolean(),
    }).strict(),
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
      minDailyChangePct: z.number().finite(),
      minQuoteVolumeShares: nonNegativeNumber,
      minSessionChangePct: z.number().finite().nonnegative(),
      allowGapDownRecovery: z.boolean(),
    }),
    breakoutCandidate: z.object({
      resistanceAtrTolerance: positiveNumber,
      minHeadroomPct: nonNegativeNumber,
      minRvol: positiveNumber,
      maxAtrClosePct: positiveNumber,
    }),
    regime: z.object({
      proxySymbols: z.array(z.string()).min(1),
      minBarsForClassification: z.number().int().positive(),
      emaShortPeriod: z.number().int().positive(),
      emaLongPeriod: z.number().int().positive(),
      negativeSessionChangePct: z.number().finite(),
    }).strict(),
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
    minRewardBps: positiveNumber,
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
    minScoreSupportive: z.number().int().min(0).max(100),
    minScoreNeutral: z.number().int().min(0).max(100),
    noEntriesHostile: z.boolean(),
  }),
  session: z.object({
    entryStartMinutes: z.number().int().min(0).max(24 * 60 - 1),
    entryEndMinutes: z.number().int().min(0).max(24 * 60 - 1),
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
    barStateMachine: z.object({
      baseWindowBars: z.number().int().min(1).max(10),
      maxExtensions: z.number().int().min(0).max(5),
      bar1FailureRiskMultiple: z.number().min(0).max(2),
      bar2NoProgressMfeRMultiple: z.number().min(0).max(2),
    }).strict(),
  }),
  risk: z.object({
    riskPerTradePct: positiveNumber,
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
    commissionPerShare: nonNegativeNumber.optional(),
    commissionMin: nonNegativeNumber.optional(),
    absoluteRiskPerTradeCad: nonNegativeNumber,
    consecutiveLossLockCount: z.number().int().nonnegative(),
    maxEntryGapAbsolutePct: positiveNumber,
    elevatedGapBandMinPct: positiveNumber,
    elevatedGapBandMaxPct: positiveNumber,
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

  if (profile.risk.elevatedGapBandMinPct >= profile.risk.elevatedGapBandMaxPct) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["risk", "elevatedGapBandMinPct"],
      message: "Elevated gap band minimum must be below the maximum",
    });
  }

  if (profile.risk.elevatedGapBandMaxPct > profile.risk.maxEntryGapAbsolutePct) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["risk", "elevatedGapBandMaxPct"],
      message: "Elevated gap band maximum must be at or below the absolute gap exclusion",
    });
  }

  if (profile.risk.absoluteRiskPerTradeCad <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["risk", "absoluteRiskPerTradeCad"],
      message: "Absolute risk per trade must be positive (v2 strategy uses $15 by default)",
    });
  }

  if (profile.quality.minScoreSupportive >= profile.quality.minScoreNeutral) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["quality", "minScoreSupportive"],
      message: "Supportive regime score threshold must be lower than neutral regime threshold",
    });
  }
});

export type TradingProfileSnapshotV2 = z.infer<typeof TradingProfileSnapshotV2Schema>;

export const RuntimeTradingProfileSnapshotSchema = z.union([
  TradingProfileSnapshotSchema,
  TradingProfileSnapshotV2Schema,
]);
export type RuntimeTradingProfileSnapshot = z.infer<typeof RuntimeTradingProfileSnapshotSchema>;

export const TradingProfileSchemaVersionSchema = z.enum([
  TRADING_PROFILE_SCHEMA_VERSION,
  TRADING_PROFILE_V2_SCHEMA_VERSION,
]);

/**
 * Default v2 profile — values from the v2 strategy doc §28.
 * Strict (must satisfy TradingProfileSnapshotV2Schema).
 */
export const DEFAULT_TRADING_PROFILE_V2: TradingProfileSnapshotV2 = TradingProfileSnapshotV2Schema.parse({
  profileId: DEFAULT_TRADING_PROFILE_ID,
  profileVersionId: DEFAULT_TRADING_PROFILE_V2_VERSION_ID,
  schemaVersion: TRADING_PROFILE_V2_SCHEMA_VERSION,
  name: "Default TSX intraday paper profile — Strategy v2",
  mandate: {
    minPriceCad: 3,
    maxPriceCad: 30,
    minAdv20Shares: 300_000,
    minMedianDollarVolumeCad: 2_000_000,
    requiredDailyBars: 20,
    exclusionReasons: {
      pendingCorporateAction: true,
      recentSplitDays: 5,
      haltOrResumeAnomaly: true,
    },
  },
  dataQuality: {
    maxQuoteAgeMs: 15 * 60 * 1000,
    barStaleMultiplier: 3,
    maxQuoteLatestCloseDivergencePct: 10,
    allowMissingSpreadInSandbox: true,
  },
  scanners: {
    momentum: {
      minRvol: 1.2,
      minDailyChangePct: 0.5,
      minQuoteVolumeShares: 300_000,
      minSessionChangePct: 0.5,
      allowGapDownRecovery: true,
    },
    breakoutCandidate: {
      resistanceAtrTolerance: 0.5,
      minHeadroomPct: 2,
      minRvol: 1.5,
      maxAtrClosePct: 8,
    },
    regime: {
      proxySymbols: ["XIU.TO", "^GSPTSE", "CL.FUT"],
      minBarsForClassification: 20,
      emaShortPeriod: 20,
      emaLongPeriod: 50,
      negativeSessionChangePct: -0.3,
    },
  },
  setups: {
    breakout: { minCloseLocation: 0.65 },
    breakoutRetest: { retestAtrTolerance: 0.25 },
    pullbackInTrend: { emaAtrTolerance: 0.5 },
    rangeBreakCompression: { maxCompressionPct: 3 },
  },
  quality: {
    minScore: 75,
    maxCurrentSpreadBps: 20,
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
    minScoreSupportive: 75,
    minScoreNeutral: 80,
    noEntriesHostile: true,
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
      maxExtensions: 2,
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
    barStateMachine: {
      baseWindowBars: 3,
      maxExtensions: 2,
      bar1FailureRiskMultiple: 0.5,
      bar2NoProgressMfeRMultiple: 0.25,
    },
  },
  risk: {
    riskPerTradePct: 0.25,
    maxOpenRiskPct: 1,
    maxDailyLossPct: 2,
    maxDrawdownPct: 5,
    maxPositions: 2,
    maxSymbolExposurePct: 25,
    maxGrossExposurePct: 75,
    maxLiquidityParticipationPct: 2,
    maxSectorExposurePct: 50,
    maxEntryGapBps: 75,
    maxSlippageBps: 50,
    commissionPerShare: 0,
    commissionMin: 0,
    absoluteRiskPerTradeCad: 15,
    consecutiveLossLockCount: 3,
    maxEntryGapAbsolutePct: 8,
    elevatedGapBandMinPct: 3,
    elevatedGapBandMaxPct: 8,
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

/** Preserve legacy v1 migrations, but validate tagged v2 input without default merging. */
export function resolveRuntimeTradingProfileSnapshot(profile?: unknown): RuntimeTradingProfileSnapshot {
  if (profile === undefined) return resolveTradingProfileSnapshot(profile);
  const { schemaVersion } = z.object({
    schemaVersion: TradingProfileSchemaVersionSchema.optional(),
  }).parse(profile);
  if (schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION) {
    return TradingProfileSnapshotV2Schema.parse(profile);
  }
  return resolveTradingProfileSnapshot(profile);
}

/**
 * Resolve a v2 trading profile. Used when STRATEGY_V2_ENABLED=true.
 *
 * The contract is stricter than v1:
 * - All v2 fields become required (not optional).
 * - Cross-constraints enforced (gap band ordering, regime min-score floor).
 *
 * Returns the parsed v2 profile or null if the input fails strict validation.
 * Callers should treat null as "v2 not available; fall back to v1".
 */
export function resolveTradingProfileSnapshotV2(profile?: unknown): TradingProfileSnapshotV2 | null {
  if (!profile || typeof profile !== "object") {
    return DEFAULT_TRADING_PROFILE_V2;
  }

  const directParse = TradingProfileSnapshotV2Schema.safeParse(profile);
  if (directParse.success) {
    return directParse.data;
  }

  const merged = deepMerge(DEFAULT_TRADING_PROFILE_V2 as unknown as Record<string, unknown>, profile as Record<string, unknown>);
  const mergedParse = TradingProfileSnapshotV2Schema.safeParse(merged);
  if (mergedParse.success) {
    return mergedParse.data;
  }

  return null;
}

/**
 * Compute the effective per-trade risk in dollars for v2.
 * Effective = min(riskPerTradePct × equity, absoluteRiskPerTradeCad).
 * Returns the v2 absolute cap when v2 fields are absent (back-compat with v1 profiles).
 */
export function effectiveRiskPerTradeCad(input: {
  profile: TradingProfileSnapshot;
  equityCad: number;
}): number {
  const fromPct = (input.profile.risk.riskPerTradePct / 100) * input.equityCad;
  const abs = input.profile.risk.absoluteRiskPerTradeCad;
  if (typeof abs === "number" && abs > 0) {
    return Math.min(fromPct, abs);
  }
  return fromPct;
}
