import { describe, expect, it } from "vitest";
import {
  QualityCandidateSchema,
  RISK_REJECTION_REASON_CODES,
  RiskDecisionSchema,
  RiskEvaluationInputSchema,
} from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";

const candidate = {
  analysisId: "analysis-1",
  userId: "user-1",
  accountId: "acct-1",
  symbol: "SHOP.TO",
  strategyVersion: "rules-mvp-1",
  profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
  barTime: "2026-08-31T14:05:00.000Z",
  qualityPassed: true,
  score: 82,
};

const riskEvaluationInput = {
  candidate,
  account: {
    id: "acct-1",
    currency: "CAD",
    equity: "100000.0000",
    cashAvailable: "90000.0000",
  },
  proposedTrade: {
    symbol: "SHOP.TO",
    direction: "long",
    entryPrice: "12.6000",
    stopPrice: "12.3000",
    targetPrice: "13.2000",
  },
  portfolio: {
    openPositionCount: 1,
    openRiskAmount: "250.0000",
    grossExposureAmount: "10000.0000",
    symbolExposureAmount: "0.0000",
    dayRealizedPnl: "0.0000",
    currentDrawdownPct: 0,
    consecutiveLosses: 0,
  },
  liquidity: {
    averageDailyVolumeShares: 1_000_000,
  },
  controls: {
    killSwitchActive: false,
    inputsStale: false,
  },
  profile: DEFAULT_TRADING_PROFILE,
  asOf: "2026-08-31T14:05:01.000Z",
};

describe("risk policy contracts", () => {
  it("accepts a quality-passed candidate as the only risk input boundary", () => {
    expect(QualityCandidateSchema.safeParse(candidate).success).toBe(true);
    expect(QualityCandidateSchema.safeParse({ ...candidate, qualityPassed: false }).success).toBe(false);
  });

  it("accepts a complete risk evaluation input snapshot without reading infrastructure", () => {
    const result = RiskEvaluationInputSchema.safeParse(riskEvaluationInput);

    expect(result.success).toBe(true);
  });

  it("accepts the full v2 runtime snapshot without retagging or stripping fields", () => {
    const result = RiskEvaluationInputSchema.parse({ ...riskEvaluationInput, profile: DEFAULT_TRADING_PROFILE_V2 });
    expect(result.profile).toEqual(DEFAULT_TRADING_PROFILE_V2);
  });

  it("rejects incomplete v2 rather than filling required fields from defaults", () => {
    const { regime: _regime, ...scanners } = DEFAULT_TRADING_PROFILE_V2.scanners;
    expect(RiskEvaluationInputSchema.safeParse({
      ...riskEvaluationInput,
      profile: { ...DEFAULT_TRADING_PROFILE_V2, scanners },
    }).success).toBe(false);
  });

  it("fails closed for unsupported account currency and invalid decimal inputs", () => {
    const result = RiskEvaluationInputSchema.safeParse({
      ...riskEvaluationInput,
      account: {
        ...riskEvaluationInput.account,
        currency: "USD",
        equity: "NaN",
      },
    });

    expect(result.success).toBe(false);
  });

  it("accepts approved and rejected risk decisions with stable reason codes", () => {
    expect(RiskDecisionSchema.safeParse({
      outcome: "APPROVE",
      approvedQty: "833.00000000",
      riskAmount: "249.9000",
      buyingPowerRequired: "10495.8000",
      reasonCodes: [],
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      policyVersionId: "risk-policy.v1",
      expiresAt: "2026-08-31T14:10:00.000Z",
    }).success).toBe(true);

    expect(RiskDecisionSchema.safeParse({
      outcome: "REJECT",
      reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded],
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      policyVersionId: "risk-policy.v1",
    }).success).toBe(true);
  });

  it("rejects unknown risk reason codes", () => {
    const result = RiskDecisionSchema.safeParse({
      outcome: "REJECT",
      reasonCodes: ["RISK_UNKNOWN"],
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      policyVersionId: "risk-policy.v1",
    });

    expect(result.success).toBe(false);
  });
});
