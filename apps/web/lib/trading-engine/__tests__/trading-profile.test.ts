import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRADING_PROFILE,
  DEFAULT_TRADING_PROFILE_VERSION_ID,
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
    expect(profile.risk).toMatchObject({
      riskPerTradePct: 0.25,
      maxOpenRiskPct: 1,
      maxDailyLossPct: 1,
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

  it("rejects sector exposure above the gross exposure cap", () => {
    const result = TradingProfileSnapshotSchema.safeParse({
      ...DEFAULT_TRADING_PROFILE,
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        maxSectorExposurePct: 80,
        maxGrossExposurePct: 75,
      },
    });

    expect(result.success).toBe(false);
  });
});
