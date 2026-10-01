import { describe, expect, it } from "vitest";
import { buildSequentialChartSignalAllocationPreviews, type ChartSignalAllocationBindingCap } from "../chart-signal-entry";
import { DEFAULT_TRADING_PROFILE } from "../trading-profile";
import { type RiskEvaluationInput } from "../risk-policy";

function riskInput(overrides: Partial<RiskEvaluationInput> = {}): RiskEvaluationInput {
  const base: RiskEvaluationInput = {
    candidate: {
      analysisId: "analysis-1",
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      strategyVersion: "rules-mvp-1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      barTime: "2026-09-06T13:55:00.000Z",
      qualityPassed: true,
      score: 80,
    },
    account: {
      id: "acct-1",
      currency: "CAD",
      equity: "100000.0000",
      cashAvailable: "100000.0000",
    },
    proposedTrade: {
      symbol: "SHOP.TO",
      direction: "long",
      entryPrice: "12.6000",
      stopPrice: "12.3100",
      targetPrice: "13.2000",
      latestPrice: "12.6000",
      estimatedSlippageBps: 10,
    },
    portfolio: {
      openPositionCount: 0,
      openRiskAmount: "0.0000",
      grossExposureAmount: "0.0000",
      symbolExposureAmount: "0.0000",
      sectorExposureAmount: "0.0000",
      dayRealizedPnl: "0.0000",
      currentDrawdownPct: 0,
      consecutiveLosses: 0,
    },
    liquidity: { averageDailyVolumeShares: 1_000_000 },
    controls: { killSwitchActive: false, inputsStale: false },
    profile: DEFAULT_TRADING_PROFILE,
    asOf: "2026-09-06T13:55:00.000Z",
  };
  return {
    ...base,
    ...overrides,
    candidate: { ...base.candidate, ...(overrides.candidate ?? {}) },
    account: { ...base.account, ...(overrides.account ?? {}) },
    proposedTrade: { ...base.proposedTrade, ...(overrides.proposedTrade ?? {}) },
    portfolio: { ...base.portfolio, ...(overrides.portfolio ?? {}) },
    liquidity: { ...base.liquidity, ...(overrides.liquidity ?? {}) },
    controls: { ...base.controls, ...(overrides.controls ?? {}) },
  };
}

describe("sequential chart signal allocation previews", () => {
  it("reduces a second signal's quantity after the first reserves cash", () => {
    const first = riskInput({ account: { ...riskInput().account, cashAvailable: "100000.0000" } });
    const second = riskInput({
      account: { ...riskInput().account, cashAvailable: "100000.0000" },
      candidate: { ...riskInput().candidate, symbol: "BNS.TO" },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" },
    });

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: first },
      { priority: 2, riskInput: second },
    ]);

    expect(previews[0].outcome).toBe("APPROVED");
    expect(previews[1].outcome).toBe("APPROVED");
    const firstCash = Number(previews[0].buyingPowerRequired);
    const secondCash = Number(previews[1].buyingPowerRequired);
    expect(firstCash).toBeGreaterThan(0);
    expect(secondCash).toBeLessThan(firstCash);
  });

  it("rejects a second signal when the first consumes all available cash", () => {
    const first = riskInput({ account: { ...riskInput().account, cashAvailable: "3000.0000" } });
    const second = riskInput({
      account: { ...riskInput().account, cashAvailable: "3000.0000" },
      candidate: { ...riskInput().candidate, symbol: "BNS.TO" },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" },
    });

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: first },
      { priority: 2, riskInput: second },
    ]);

    expect(previews[0].outcome).toBe("APPROVED");
    expect(previews[1].outcome).toBe("REJECTED");
    expect(previews[1].reasonCodes).toContain("RISK_CASH_UNAVAILABLE");
  });

  it("tracks sector exposure cumulatively across same-sector previews", () => {
    const tech = riskInput({ account: { ...riskInput().account, cashAvailable: "80000.0000" } });
    const techSecond = riskInput({
      account: { ...riskInput().account, cashAvailable: "80000.0000" },
      candidate: { ...riskInput().candidate, symbol: "NVDA.TO" },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "NVDA.TO" },
    });

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: tech },
      { priority: 2, riskInput: techSecond },
    ]);

    expect(previews[0].outcome).toBe("APPROVED");
    expect(previews[1].outcome).toBe("APPROVED");
    const firstSector = Number(previews[0].riskInput.portfolio.sectorExposureAmount);
    const secondSector = Number(previews[1].riskInput.portfolio.sectorExposureAmount);
    expect(secondSector).toBeGreaterThan(firstSector);
  });

  it("counts approved previews toward the maximum position cap", () => {
    const base = riskInput();
    const candidates = Array.from({ length: 4 }, (_, idx) => riskInput({
      candidate: { ...base.candidate, symbol: `SYM${idx}.TO` as never },
      proposedTrade: { ...base.proposedTrade, symbol: `SYM${idx}.TO` as never },
    }));

    const previews = buildSequentialChartSignalAllocationPreviews(
      candidates.map((riskInput, idx) => ({ priority: idx + 1, riskInput })),
    );

    expect(previews[0].outcome).toBe("APPROVED");
    expect(previews[1].outcome).toBe("APPROVED");
    expect(previews[2].outcome).toBe("APPROVED");
    expect(previews[3].outcome).toBe("REJECTED");
    expect(previews[3].reasonCodes).toContain("RISK_MAX_POSITIONS_EXCEEDED");
  });

  it("rejects mixed-account request batches", () => {
    const first = riskInput({ account: { ...riskInput().account, id: "acct-1" } });
    const second = riskInput({
      account: { ...riskInput().account, id: "acct-2" },
      candidate: { ...riskInput().candidate, symbol: "BNS.TO" },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" },
    });

    expect(() => buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: first },
      { priority: 2, riskInput: second },
    ])).toThrow(/account/i);
  });

  it("surfaces the binding cap when an order is approved at reduced quantity", () => {
    const first = riskInput({
      account: { ...riskInput().account, cashAvailable: "1000000.0000" },
      candidate: { ...riskInput().candidate, score: 80 },
    });
    const second = riskInput({
      account: { ...riskInput().account, cashAvailable: "1000000.0000" },
      candidate: { ...riskInput().candidate, symbol: "BNS.TO", score: 80 },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" },
    });

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: first },
      { priority: 2, riskInput: second },
    ]);

    expect(previews[0].outcome).toBe("APPROVED");
    expect(previews[1].outcome).toBe("APPROVED");
    const bindingCap = previews[1].bindingCap as ChartSignalAllocationBindingCap | null;
    expect(bindingCap).toBeTruthy();
    expect(["CASH_AVAILABILITY", "GROSS_EXPOSURE", "SYMBOL_EXPOSURE", "LIQUIDITY_PARTICIPATION"]).toContain(bindingCap);
  });

  it("uses deterministic priority ordering when priorities are not specified", () => {
    const base = riskInput();
    const candidates = [
      riskInput({
        candidate: { ...base.candidate, symbol: "SHOP.TO", score: 70 },
        proposedTrade: { ...base.proposedTrade, symbol: "SHOP.TO" },
      }),
      riskInput({
        candidate: { ...base.candidate, symbol: "BNS.TO", score: 90 },
        proposedTrade: { ...base.proposedTrade, symbol: "BNS.TO" },
      }),
      riskInput({
        candidate: { ...base.candidate, symbol: "RY.TO", score: 80 },
        proposedTrade: { ...base.proposedTrade, symbol: "RY.TO" },
      }),
    ];

    const previews = buildSequentialChartSignalAllocationPreviews(candidates.map((riskInput) => ({ riskInput })));

    expect(previews.map((p) => p.symbol)).toEqual(["BNS.TO", "RY.TO", "SHOP.TO"]);
  });

  it("keeps deterministic priority ordering when explicit priorities are provided", () => {
    const base = riskInput();
    const candidates = [
      riskInput({
        candidate: { ...base.candidate, symbol: "BNS.TO", score: 90 },
        proposedTrade: { ...base.proposedTrade, symbol: "BNS.TO" },
      }),
      riskInput({
        candidate: { ...base.candidate, symbol: "SHOP.TO", score: 70 },
        proposedTrade: { ...base.proposedTrade, symbol: "SHOP.TO" },
      }),
    ];

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 2, riskInput: candidates[0] },
      { priority: 1, riskInput: candidates[1] },
    ]);

    expect(previews.map((p) => p.symbol)).toEqual(["SHOP.TO", "BNS.TO"]);
  });

  it("does not create extra buying power from rounding", () => {
    const first = riskInput({
      account: { ...riskInput().account, cashAvailable: "100000.0000" },
    });
    const second = riskInput({
      account: { ...riskInput().account, cashAvailable: "100000.0000" },
      candidate: { ...riskInput().candidate, symbol: "BNS.TO" },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" },
    });

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: first },
      { priority: 2, riskInput: second },
    ]);

    const firstQty = Number(previews[0].approvedQty ?? 0);
    const firstEntry = Number(previews[0].proposedTrade?.entryPrice ?? 12.6);
    const firstBuyingPower = Number(previews[0].buyingPowerRequired);
    expect(firstBuyingPower).toBe(Number((firstQty * firstEntry).toFixed(4)));

    const secondBuyingPower = Number(previews[1].buyingPowerRequired);
    const secondApprovedQty = Number(previews[1].approvedQty ?? 0);
    const secondEntry = Number(previews[1].proposedTrade?.entryPrice ?? 12.6);
    expect(secondBuyingPower).toBe(Number((secondApprovedQty * secondEntry).toFixed(4)));
  });
});