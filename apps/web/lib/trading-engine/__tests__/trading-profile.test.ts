import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRADING_PROFILE,
  DEFAULT_TRADING_PROFILE_VERSION_ID,
  ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
  resolveTradingProfileSnapshot,
  TradingProfileSnapshotSchema,
} from "@/lib/trading-engine/trading-profile";

describe("trading profile contract", () => {
  it("provides a valid conservative default profile", () => {
    const profile = resolveTradingProfileSnapshot();

    expect(profile.profileVersionId).toBe(DEFAULT_TRADING_PROFILE_VERSION_ID);
    expect(profile.mandate.minAdv20Shares).toBe(300_000);
    expect(profile.scanners.momentum.minQuoteVolumeShares).toBe(300_000);
    expect(profile.quality.minScore).toBe(70);
    expect(profile.observation).toMatchObject({ windowBars: 3, barIntervalMinutes: 5, maxWindowMinutes: 240 });
        expect(profile.observation.continuationGate.enabled).toBe(false);
        expect(profile.observation.continuationGate.maxExtensions).toBe(1);
        expect(profile.observation.continuationGate.clauses.profitThresholdBps).toBe(10);
    expect(profile.risk).toMatchObject({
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
    });
  });

  it("rejects an observation window that does not fit inside an intraday session", () => {
    const oversized = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      observation: {
        windowBars: 50,
        barIntervalMinutes: 5,
        maxWindowMinutes: 240,
      },
    });

    expect(oversized.success).toBe(false);
  });

  it("rejects unsafe or contradictory profile values", () => {
    const result = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      mandate: {
        ...DEFAULT_TRADING_PROFILE.mandate,
        minPriceCad: 30,
        maxPriceCad: 3,
      },
    });

    expect(result.success).toBe(false);
  });

  it("defines the revised TSX momentum profile without changing the general default", () => {
    expect(ROSS_CAMERON_TSX_MOMENTUM_PROFILE).toMatchObject({
      profileId: "ROSS_CAMERON_TSX_MOMENTUM",
      profileVersionId: "ROSS_CAMERON_TSX_MOMENTUM.v3",
      mandate: { minPriceCad: 2, maxPriceCad: 20 },
      scanners: { momentum: { minDailyChangePct: 10 } },
      session: { entryStartMinutes: 9 * 60 + 30, entryEndMinutes: 14 * 60, closeCutoffMinutes: 10 },
      risk: {
        riskPerTradePct: 1,
        maxOpenRiskPct: 2,
        maxDailyLossPct: 3,
        maxPositions: 1,
        maxSymbolExposurePct: 50,
      },
    });
    expect(DEFAULT_TRADING_PROFILE.risk.riskPerTradePct).toBe(0.25);
    expect(DEFAULT_TRADING_PROFILE.mandate.minPriceCad).toBe(3);
  });

  it("rejects per-trade risk above the 2% platform ceiling", () => {
    const result = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        riskPerTradePct: 2.01,
        maxOpenRiskPct: 3,
      },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "risk.riskPerTradePct")).toBe(true);
    }
  });

  it("accepts exactly the 2% platform ceiling", () => {
    const result = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        riskPerTradePct: 2,
        maxOpenRiskPct: 2,
      },
    });

    expect(result.success).toBe(true);
  });

  it("rejects contradictory risk caps", () => {
    const result = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        riskPerTradePct: 2,
        maxOpenRiskPct: 1,
      },
    });

    expect(result.success).toBe(false);
  });

  it("rejects per-symbol exposure above the gross exposure cap", () => {
    const result = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        maxSymbolExposurePct: 80,
        maxGrossExposurePct: 75,
      },
    });

    expect(result.success).toBe(false);
  });

  it("safely merges partial or legacy profile configs with default values", () => {
    const partialProfile = {
      profileId: "custom-profile",
      profileVersionId: "custom-version",
      name: "Custom Profile",
      mandate: {
        minPriceCad: 5,
        maxPriceCad: 25,
      },
      quality: {
        minScore: 80,
      },
    };

    const resolved = resolveTradingProfileSnapshot(partialProfile);

    expect(resolved.profileId).toBe("custom-profile");
    expect(resolved.mandate.minPriceCad).toBe(5);
    expect(resolved.mandate.maxPriceCad).toBe(25);
    expect(resolved.mandate.minAdv20Shares).toBe(DEFAULT_TRADING_PROFILE.mandate.minAdv20Shares);
    expect(resolved.quality.minScore).toBe(80);
    expect(resolved.dataQuality).toEqual(DEFAULT_TRADING_PROFILE.dataQuality);
    expect(resolved.scanners).toEqual(DEFAULT_TRADING_PROFILE.scanners);
    expect(resolved.setups).toEqual(DEFAULT_TRADING_PROFILE.setups);
  });

  it("falls back to default profile when given completely invalid structure", () => {
    const invalidProfile = {
      mandate: {
        minPriceCad: 50,
        maxPriceCad: 5, // invalid bounds
      },
    };

    const resolved = resolveTradingProfileSnapshot(invalidProfile);
    expect(resolved).toEqual(DEFAULT_TRADING_PROFILE);
  });
});
