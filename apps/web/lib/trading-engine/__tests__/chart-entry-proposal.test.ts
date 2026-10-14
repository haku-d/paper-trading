import { describe, expect, it } from "vitest";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE } from "../trading-profile";
import { buildChartEntryProposal, isProposalQualityBound } from "../chart-entry-proposal";
import { type CompletedCandleVolumeEvidence } from "../chart-volume-confirmation";

const decisionTime = new Date("2026-01-15T15:05:00.000Z");

function bars(count = 35): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: decisionTime.getTime() / 1000 - (count - index) * 300,
    open: 10,
    high: 10.5,
    low: 9.8,
    close: 10.2,
    volume: index >= count - 2 ? 250_000 : 100_000,
  }));
}

function dailyBars(count = 20): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: decisionTime.getTime() / 1000 - (count - index) * 86_400,
    open: 10,
    high: 10.5,
    low: 9.8,
    close: 10.2,
    volume: 1_000_000,
  }));
}

function quote(): Quote {
  return {
    symbol: "SHOP.TO",
    shortName: "SHOP.TO",
    longName: "SHOP.TO",
    price: 10.2,
    previousClose: 10,
    change: 0.2,
    changePercent: 2,
    open: 10,
    high: 10.5,
    low: 9.8,
    volume: 1_000_000,
    bidPrice: 10.19,
    askPrice: 10.21,
    currency: "CAD",
    exchange: "TOR",
    exchangeName: "Toronto",
    marketState: "REGULAR",
    updatedAt: decisionTime.toISOString(),
  };
}

const volumeEvidence: CompletedCandleVolumeEvidence = {
  status: "CONFIRMED",
  reasonCode: null,
  latestCompletedBarVolume: 250_000,
  rollingBaselineSampleCount: 8,
  rollingBaselineAverageVolume: 100_000,
  rawRollingVolumeRatio: 2.5,
  rollingExpansionPassed: true,
  timeOfDayBaselineSampleCount: 3,
  timeOfDayExpectedVolume: 100_000,
  timeOfDayRelativeVolume: 2.5,
  timeOfDayExpansionPassed: true,
  elevatedVolumeCount: 2,
  multiCandleWindow: 4,
  volumeIncreasing: true,
  followsZeroVolumeBar: false,
  interval: "5m",
  rollingLookback: 8,
  minExpansionRatio: 1.5,
  requiredTimeOfDayBaselineSessions: 3,
  minElevatedBars: 2,
  requireIncreasingVolume: false,
};

function proposalInput(profile = DEFAULT_TRADING_PROFILE) {
  const inputBars = bars();
  const signal = {
    id: "liquidity_sweep_displacement_bullish" as const,
    direction: "in" as const,
    time: inputBars.at(-1)!.time,
    barIndex: inputBars.length - 1,
    strength: "strong" as const,
    confidence: 85,
    reasons: ["Momentum breakout"],
    evidence: { low: 9.8 },
  };
  return {
    accountId: "account-1",
    symbol: "SHOP.TO",
    strategyVersionId: "chart-signal-v1",
    profile,
    signal,
    signalKey: `account-1|SHOP.TO|chart-signal-v1|${profile.profileVersionId}|momentum_breakout|${signal.time}`,
    quote: quote(),
    bars: inputBars,
    dailyBars: dailyBars(),
    volumeEvidence,
    entryInterval: "5m" as const,
    executionContext: "SANDBOX" as const,
    decisionTime,
    minBars: 15,
  };
}

describe("buildChartEntryProposal", () => {
  it("builds one immutable quality-bound proposal from explicit planner overrides", () => {
    const proposal = buildChartEntryProposal({
      ...proposalInput(),
      planner: { entryPrice: 10.25, stopLossPrice: 9.85, targetPrice: 11.05 },
    });

    expect(proposal).toMatchObject({
      accountId: "account-1",
      symbol: "SHOP.TO",
      strategyVersionId: "chart-signal-v1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      entryInterval: "5m",
      prices: { entryPrice: 10.25, stopPrice: 9.85, targetPrice: 11.05, plannerOverrideApplied: true },
      volatility: {
        atr14: expect.closeTo(0.7),
        riskDistance: expect.closeTo(0.4),
        rewardDistance: expect.closeTo(0.8),
        stopAtrMultiple: expect.closeTo(0.4 / 0.7),
        rewardRisk: expect.closeTo(2),
      },
      volume: expect.objectContaining({ rawRollingVolumeRatio: 2.5, elevatedVolumeCount: 2 }),
      spread: expect.objectContaining({ status: "VALID" }),
      liquidity: expect.objectContaining({ advShares: 1_000_000 }),
      session: expect.objectContaining({ sessionDate: "2026-01-15", beforeForcedExit: true, withinEntryWindow: true }),
      quality: { passed: true, proposalId: expect.any(String) },
    });
    expect(proposal.proposalId).toHaveLength(64);
    expect(isProposalQualityBound(proposal)).toBe(true);
    expect(Object.isFrozen(proposal)).toBe(true);
    expect(Object.isFrozen(proposal.prices)).toBe(true);
  });

  it("evaluates planner overrides instead of the unmodified derived prices", () => {
    const proposal = buildChartEntryProposal({
      ...proposalInput(),
      planner: { entryPrice: 10.25, stopLossPrice: 10.24, targetPrice: 10.27 },
    });

    expect(proposal.quality.passed).toBe(false);
    expect(proposal.quality.rejectedReasons).toEqual(expect.arrayContaining([
      "STOP_DISTANCE_BELOW_MINIMUM",
      "STOP_DISTANCE_BELOW_MIN_ATR",
    ]));
    expect(proposal.prices).toMatchObject({ entryPrice: 10.25, stopPrice: 10.24, targetPrice: 10.27 });
  });

  it("rejects planner overrides that fail reward/risk or stop ATR bounds", () => {
    const tooTightStop = buildChartEntryProposal({
      ...proposalInput(),
      planner: { entryPrice: 10.2, stopLossPrice: 9.85, targetPrice: 10.7 },
    });
    expect(tooTightStop.quality.rejectedReasons).toEqual(expect.arrayContaining([
      "REWARD_RISK_BELOW_MINIMUM",
    ]));

    const tooSmallReward = buildChartEntryProposal({
      ...proposalInput(),
      planner: { entryPrice: 10.2, stopLossPrice: 9.7, targetPrice: 10.4 },
    });
    expect(tooSmallReward.quality.rejectedReasons).toEqual(expect.arrayContaining([
      "REWARD_RISK_BELOW_MINIMUM",
    ]));
  });

  it("matches planner-approved prices across proposal, ATR, evidence, and rejection set", () => {
    const proposal = buildChartEntryProposal(proposalInput());
    expect(proposal.quality).toMatchObject({ passed: true, proposalId: proposal.proposalId });
    expect(proposal.prices.entryPrice).toBeCloseTo(10.2, 6);
    expect(proposal.volatility.atr14).toBeCloseTo(0.7, 6);
    expect(proposal.volume.rawRollingVolumeRatio).toBeCloseTo(2.5, 6);
  });

  it("creates a new proposal identity when the profile version changes", () => {
    const first = buildChartEntryProposal(proposalInput());
    const second = buildChartEntryProposal(proposalInput({
      ...DEFAULT_TRADING_PROFILE,
      profileVersionId: "DEFAULT_TSX_INTRADAY.v2",
    }));

    expect(first.proposalId).not.toBe(second.proposalId);
    expect(first.quality.proposalId).toBe(first.proposalId);
    expect(second.quality.proposalId).toBe(second.proposalId);
  });

  it("rejects builder input when the selected signal does not match the latest completed bar", () => {
    expect(() => buildChartEntryProposal({
      ...proposalInput(),
      signal: {
        ...proposalInput().signal,
        time: proposalInput().signal.time - 300,
        barIndex: proposalInput().signal.barIndex - 1,
      },
    })).toThrow(/latest completed bar/);
  });
});
