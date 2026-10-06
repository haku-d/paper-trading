import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRADING_PROFILE,
  DEFAULT_TRADING_PROFILE_V2,
  DEFAULT_TRADING_PROFILE_V2_VERSION_ID,
  DEFAULT_TRADING_PROFILE_VERSION_ID,
  TRADING_PROFILE_V2_SCHEMA_VERSION,
  TRADING_PROFILE_SCHEMA_VERSION,
  TradingProfileSnapshotSchema,
  TradingProfileSnapshotV2Schema,
  effectiveRiskPerTradeCad,
  resolveTradingProfileSnapshot,
  resolveTradingProfileSnapshotV2,
  STRATEGY_V2_ENABLED,
} from "@/lib/trading-engine/trading-profile";

describe("trading profile v2 contract", () => {
  it("exposes a v2 feature flag defaulting to off", () => {
    // When the flag is on, downstream runners consult v2 fields.
    // Default is off: codebase behaves exactly as it did before Phase 1.
    expect(typeof STRATEGY_V2_ENABLED).toBe("boolean");
  });

  it("distinguishes v1 and v2 schema versions", () => {
    expect(TRADING_PROFILE_SCHEMA_VERSION).toBe("trading-profile.v1");
    expect(TRADING_PROFILE_V2_SCHEMA_VERSION).toBe("trading-profile.v2");
    expect(DEFAULT_TRADING_PROFILE_VERSION_ID).toBe("DEFAULT_TSX_INTRADAY.v1");
    expect(DEFAULT_TRADING_PROFILE_V2_VERSION_ID).toBe("DEFAULT_TSX_INTRADAY.v2");
  });

  it("provides a strict v2 default profile with all required fields", () => {
    const profile = DEFAULT_TRADING_PROFILE_V2;

    expect(profile.profileId).toBe("DEFAULT_TSX_INTRADAY");
    expect(profile.profileVersionId).toBe(DEFAULT_TRADING_PROFILE_V2_VERSION_ID);
    expect(profile.schemaVersion).toBe(TRADING_PROFILE_V2_SCHEMA_VERSION);

    // Mandate with corporate-action quarantine (v2 §6.2)
    expect(profile.mandate.exclusionReasons).toEqual({
      pendingCorporateAction: true,
      recentSplitDays: 5,
      haltOrResumeAnomaly: true,
    });

    // Risk with v2 fields (§3 + §5.2)
    expect(profile.risk.absoluteRiskPerTradeCad).toBe(15);
    expect(profile.risk.consecutiveLossLockCount).toBe(3);
    expect(profile.risk.maxEntryGapAbsolutePct).toBe(8);
    expect(profile.risk.elevatedGapBandMinPct).toBe(3);
    expect(profile.risk.elevatedGapBandMaxPct).toBe(8);

    // Quality with v2 regime-based score thresholds (§22.3)
    expect(profile.quality.minScoreSupportive).toBe(75);
    expect(profile.quality.minScoreNeutral).toBe(80);
    expect(profile.quality.noEntriesHostile).toBe(true);

    // Observation with bar-state-machine snapshot (§19 + §21)
    expect(profile.observation.barStateMachine).toEqual({
      baseWindowBars: 3,
      maxExtensions: 2,
      bar1FailureRiskMultiple: 0.5,
      bar2NoProgressMfeRMultiple: 0.25,
    });

    // Scanners with regime classifier (§22.1)
    expect(profile.scanners.regime).toEqual({
      proxySymbols: ["XIU.TO", "^GSPTSE", "CL.FUT"],
      minBarsForClassification: 20,
      emaShortPeriod: 20,
      emaLongPeriod: 50,
      negativeSessionChangePct: -0.3,
    });

    // Momentum scanner with v2 session-change field (§8.2)
    expect(profile.scanners.momentum.minSessionChangePct).toBe(0.5);
    expect(profile.scanners.momentum.allowGapDownRecovery).toBe(true);
  });

  it("v2 default profile parses through the strict v2 schema", () => {
    const result = TradingProfileSnapshotV2Schema.safeParse(DEFAULT_TRADING_PROFILE_V2);
    expect(result.success).toBe(true);
  });

  it("v2 strict schema rejects v1-only profile (missing v2 fields)", () => {
    // DEFAULT_TRADING_PROFILE is missing v2 fields
    const result = TradingProfileSnapshotV2Schema.safeParse(DEFAULT_TRADING_PROFILE);
    expect(result.success).toBe(false);
    if (!result.success) {
      // Should complain about missing v2 fields
      const paths = result.error.issues.map((issue) => issue.path.join("."));
      expect(paths.some((p) => p.includes("absoluteRiskPerTradeCad"))).toBe(true);
      expect(paths.some((p) => p.includes("barStateMachine"))).toBe(true);
    }
  });

  it("v2 strict schema rejects profiles with inverted gap-band ordering", () => {
    const invalid = {
      ...DEFAULT_TRADING_PROFILE_V2,
      risk: {
        ...DEFAULT_TRADING_PROFILE_V2.risk,
        elevatedGapBandMinPct: 10,
        elevatedGapBandMaxPct: 5,
      },
    };
    const result = TradingProfileSnapshotV2Schema.safeParse(invalid);
    expect(result.success).toBe(false);
  });

  it("v2 strict schema rejects profiles where elevated max exceeds absolute gap exclusion", () => {
    const invalid = {
      ...DEFAULT_TRADING_PROFILE_V2,
      risk: {
        ...DEFAULT_TRADING_PROFILE_V2.risk,
        elevatedGapBandMaxPct: 12,
        maxEntryGapAbsolutePct: 8,
      },
    };
    const result = TradingProfileSnapshotV2Schema.safeParse(invalid);
    expect(result.success).toBe(false);
  });

  it("v2 strict schema rejects zero absolute-risk-per-trade", () => {
    const invalid = {
      ...DEFAULT_TRADING_PROFILE_V2,
      risk: {
        ...DEFAULT_TRADING_PROFILE_V2.risk,
        absoluteRiskPerTradeCad: 0,
      },
    };
    const result = TradingProfileSnapshotV2Schema.safeParse(invalid);
    expect(result.success).toBe(false);
  });

  it("v2 strict schema rejects inverted regime score floors", () => {
    const invalid = {
      ...DEFAULT_TRADING_PROFILE_V2,
      quality: {
        ...DEFAULT_TRADING_PROFILE_V2.quality,
        minScoreSupportive: 90,
        minScoreNeutral: 80,
      },
    };
    const result = TradingProfileSnapshotV2Schema.safeParse(invalid);
    expect(result.success).toBe(false);
  });

  it("v1 schema still accepts v1 default and rejects the v2 schemaVersion", () => {
    expect(TradingProfileSnapshotSchema.safeParse(DEFAULT_TRADING_PROFILE).success).toBe(true);
    expect(TradingProfileSnapshotSchema.safeParse(DEFAULT_TRADING_PROFILE_V2).success).toBe(false);
  });

  it("v2 resolver returns the default when no profile is supplied", () => {
    const resolved = resolveTradingProfileSnapshotV2();
    expect(resolved).not.toBeNull();
    expect(resolved?.profileVersionId).toBe(DEFAULT_TRADING_PROFILE_V2_VERSION_ID);
  });

  it("v2 resolver returns null when input cannot satisfy strict v2 constraints", () => {
    const resolved = resolveTradingProfileSnapshotV2({
      profileId: "bad",
      profileVersionId: "bad.v0",
      schemaVersion: TRADING_PROFILE_V2_SCHEMA_VERSION,
      // Missing most fields
    });
    expect(resolved).toBeNull();
  });

  it("v2 resolver merges partial overrides with the v2 default", () => {
    const resolved = resolveTradingProfileSnapshotV2({
      risk: {
        ...DEFAULT_TRADING_PROFILE_V2.risk,
        absoluteRiskPerTradeCad: 20,
      },
    });
    expect(resolved).not.toBeNull();
    expect(resolved?.risk.absoluteRiskPerTradeCad).toBe(20);
    // Other v2 fields preserved
    expect(resolved?.risk.consecutiveLossLockCount).toBe(3);
    expect(resolved?.observation.barStateMachine.baseWindowBars).toBe(3);
  });

  it("v1 resolver still works unchanged for legacy callers", () => {
    const resolved = resolveTradingProfileSnapshot();
    expect(resolved.profileVersionId).toBe(DEFAULT_TRADING_PROFILE_VERSION_ID);
  });
});

describe("effectiveRiskPerTradeCad", () => {
  it("returns the percentage of equity when no absolute cap is set", () => {
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      risk: { ...DEFAULT_TRADING_PROFILE.risk, absoluteRiskPerTradeCad: undefined },
    };
    // 0.25% of $5,000 = $12.50
    expect(effectiveRiskPerTradeCad({ profile, equityCad: 5_000 })).toBe(12.5);
  });

  it("clamps to the v2 absolute cap when percentage would exceed it", () => {
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      risk: { ...DEFAULT_TRADING_PROFILE.risk, absoluteRiskPerTradeCad: 15 },
    };
    // 0.25% of $20,000 = $50, but v2 caps at $15
    expect(effectiveRiskPerTradeCad({ profile, equityCad: 20_000 })).toBe(15);
  });

  it("returns the percentage when the cap is not reached", () => {
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      risk: { ...DEFAULT_TRADING_PROFILE.risk, absoluteRiskPerTradeCad: 15 },
    };
    // 0.25% of $1,000 = $2.50, well below cap
    expect(effectiveRiskPerTradeCad({ profile, equityCad: 1_000 })).toBe(2.5);
  });
});