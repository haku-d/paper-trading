import { describe, expect, it } from "vitest";
import { evaluateRiskDecision, RISK_POLICY_VERSION_ID } from "@/lib/trading-engine/risk-evaluation";
import {
  RISK_REJECTION_REASON_CODES,
  RiskEvaluationInput,
} from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE, ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "@/lib/trading-engine/trading-profile";
import { buildRiskSizingAudit } from "@/lib/trading-engine/risk-sizing-audit";

const baseInput: RiskEvaluationInput = {
  candidate: {
    analysisId: "analysis-1",
    userId: "user-1",
    accountId: "acct-1",
    symbol: "SHOP.TO",
    strategyVersion: "rules-mvp-1",
    profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
    barTime: "2026-08-31T14:05:00.000Z",
    qualityPassed: true,
    score: 82,
  },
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
    latestPrice: "12.6000",
    estimatedSlippageBps: 10,
  },
  portfolio: {
    openPositionCount: 1,
    openRiskAmount: "250.0000",
    grossExposureAmount: "10000.0000",
    symbolExposureAmount: "0.0000",
    sectorExposureAmount: "0.0000",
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

function evaluate(overrides: Partial<RiskEvaluationInput> = {}) {
  return evaluateRiskDecision({
    ...baseInput,
    ...overrides,
    account: { ...baseInput.account, ...overrides.account },
    candidate: { ...baseInput.candidate, ...overrides.candidate },
    proposedTrade: { ...baseInput.proposedTrade, ...overrides.proposedTrade },
    portfolio: { ...baseInput.portfolio, ...overrides.portfolio },
    liquidity: { ...baseInput.liquidity, ...overrides.liquidity },
    controls: { ...baseInput.controls, ...overrides.controls },
    profile: { ...baseInput.profile, ...overrides.profile },
  });
}

describe("evaluateRiskDecision", () => {
  it("records effective risk and whether the symbol notional cap bound sizing", () => {
    const input: RiskEvaluationInput = {
      ...baseInput,
      account: { ...baseInput.account, equity: "100000.0000" },
      proposedTrade: { ...baseInput.proposedTrade, entryPrice: "10.0000", stopPrice: "9.7000", targetPrice: "10.6000", latestPrice: "10.0000" },
      portfolio: { ...baseInput.portfolio, openPositionCount: 0, symbolExposureAmount: "49000.0000", openRiskAmount: "0.0000" },
      profile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
    };
    const decision = evaluateRiskDecision(input);

    expect(decision.outcome).toBe("APPROVE");
    if (decision.outcome !== "APPROVE") return;
    expect(buildRiskSizingAudit(input, decision)).toMatchObject({
      riskBudgetPct: 1,
      riskBudgetAmount: "1000.0000",
      symbolCapQty: "100",
      approvedQty: "100",
      capBinding: true,
      capBindingStatus: "SYMBOL_NOTIONAL_CAP",
      maxAllowedRiskPct: 2,
    });
  });
  it("approves a default-profile trade with decimal-safe whole-share sizing", () => {
    const decision = evaluate();

    expect(decision).toEqual({
      outcome: "APPROVE",
      approvedQty: "833",
      riskAmount: "249.9000",
      buyingPowerRequired: "10495.8000",
      reasonCodes: [],
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      policyVersionId: RISK_POLICY_VERSION_ID,
      expiresAt: "2026-08-31T14:10:01.000Z",
    });
  });

  it("sizes a 2% per-trade profile within its risk budget", () => {
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        riskPerTradePct: 2,
        maxOpenRiskPct: 2,
        maxPositions: 1,
        maxSymbolExposurePct: 100,
        maxGrossExposurePct: 100,
        maxSectorExposurePct: 100,
      },
    };
    const decision = evaluate({
      portfolio: {
        ...baseInput.portfolio,
        openPositionCount: 0,
        openRiskAmount: "0.0000",
        grossExposureAmount: "0.0000",
      },
      profile,
    });

    expect(decision.outcome).toBe("APPROVE");
    if (decision.outcome === "APPROVE") {
      expect(Number(decision.riskAmount)).toBeLessThanOrEqual(2_000);
      expect(Number(decision.riskAmount)).toBeGreaterThan(1_999);
    }
  });

  it("rejects runtime profiles that exceed the 2% per-trade ceiling", () => {
    const decision = evaluateRiskDecision({
      ...baseInput,
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        risk: {
          ...DEFAULT_TRADING_PROFILE.risk,
          riskPerTradePct: 2.01,
          maxOpenRiskPct: 3,
        },
      },
    });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toContain(RISK_REJECTION_REASON_CODES.proposedTradeInvalid);
  });

  it("approves at exact default hard-limit boundaries", () => {
    const decision = evaluate({
      proposedTrade: {
        ...baseInput.proposedTrade,
        latestPrice: "12.6945",
        estimatedSlippageBps: 50,
      },
      portfolio: {
        ...baseInput.portfolio,
        openPositionCount: 2,
        openRiskAmount: "750.1000",
        grossExposureAmount: "64504.2000",
        symbolExposureAmount: "14504.2000",
        sectorExposureAmount: "39504.2000",
        dayRealizedPnl: "-999.9900",
        currentDrawdownPct: 4.999,
        consecutiveLosses: 2,
      },
    });

    expect(decision.outcome).toBe("APPROVE");
  });

  it("rejects malformed runtime input instead of throwing", () => {
    const decision = evaluateRiskDecision({ ...baseInput, account: { ...baseInput.account, equity: "unknown" } });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toContain(RISK_REJECTION_REASON_CODES.proposedTradeInvalid);
  });

  it("rejects a symbol stopped out earlier in the same session", () => {
    const decision = evaluate({
      controls: { ...baseInput.controls, stoppedSymbols: ["shop.to"] },
    });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toContain(RISK_REJECTION_REASON_CODES.symbolStoppedForSession);
  });

  it("rejects stale inputs and active kill switches fail-closed", () => {
    const decision = evaluate({ controls: { killSwitchActive: true, inputsStale: true } });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toEqual(expect.arrayContaining([
      RISK_REJECTION_REASON_CODES.killSwitchActive,
      RISK_REJECTION_REASON_CODES.staleInputs,
    ]));
  });

  it("rejects invalid proposed long trades", () => {
    const decision = evaluate({
      proposedTrade: {
        ...baseInput.proposedTrade,
        stopPrice: "12.7000",
        targetPrice: "12.5000",
      },
    });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toEqual(expect.arrayContaining([
      RISK_REJECTION_REASON_CODES.stopPriceInvalid,
      RISK_REJECTION_REASON_CODES.targetPriceInvalid,
      RISK_REJECTION_REASON_CODES.riskPerShareInvalid,
    ]));
  });

  it("rejects when total open risk would exceed the cap", () => {
    const decision = evaluate({ portfolio: { ...baseInput.portfolio, openRiskAmount: "750.1100" } });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toContain(RISK_REJECTION_REASON_CODES.openRiskLimitExceeded);
  });

  it("rejects daily loss, drawdown, consecutive loss, and position-count hard ceilings", () => {
    const decision = evaluate({
      portfolio: {
        ...baseInput.portfolio,
        openPositionCount: 3,
        dayRealizedPnl: "-2000.0000",
        currentDrawdownPct: 5,
        consecutiveLosses: 3,
      },
    });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toEqual(expect.arrayContaining([
      RISK_REJECTION_REASON_CODES.maxPositionsExceeded,
      RISK_REJECTION_REASON_CODES.dailyLossLimitExceeded,
      RISK_REJECTION_REASON_CODES.drawdownLimitExceeded,
      RISK_REJECTION_REASON_CODES.consecutiveLossLimitExceeded,
    ]));
  });

  it("caps quantity at gross, symbol, and sector exposure limits", () => {
    const decision = evaluate({
      portfolio: {
        ...baseInput.portfolio,
        grossExposureAmount: "64504.2100",
        symbolExposureAmount: "14504.2100",
        sectorExposureAmount: "39504.2100",
      },
    });

    expect(decision).toMatchObject({
      outcome: "APPROVE",
      approvedQty: "832",
      riskAmount: "249.6000",
      buyingPowerRequired: "10483.2000",
    });
  });

  it("caps liquidity participation while still rejecting gap and slippage breaches", () => {
    const decision = evaluate({
      proposedTrade: {
        ...baseInput.proposedTrade,
        latestPrice: "12.7000",
        estimatedSlippageBps: 51,
      },
      liquidity: { averageDailyVolumeShares: 100 },
    });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toEqual(expect.arrayContaining([
      RISK_REJECTION_REASON_CODES.gapLimitExceeded,
      RISK_REJECTION_REASON_CODES.slippageLimitExceeded,
    ]));
    expect(decision.reasonCodes).not.toContain(RISK_REJECTION_REASON_CODES.liquidityParticipationExceeded);
  });

  it("rejects when available cash cannot buy one share", () => {
    const decision = evaluate({ account: { ...baseInput.account, cashAvailable: "1.0000" } });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toContain(RISK_REJECTION_REASON_CODES.cashUnavailable);
  });

  it("rejects when the risk budget rounds to zero shares", () => {
    const decision = evaluate({
      proposedTrade: {
        ...baseInput.proposedTrade,
        entryPrice: "500.0000",
        stopPrice: "1.0000",
        targetPrice: "1500.0000",
        latestPrice: "500.0000",
      },
    });

    expect(decision.outcome).toBe("REJECT");
    expect(decision.reasonCodes).toContain(RISK_REJECTION_REASON_CODES.quantityRoundsToZero);
  });
});
