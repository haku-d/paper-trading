import { describe, expect, it, vi } from "vitest";
import {
  DayReplayInputSchema,
  DayReplayResultSchema,
  buildDayReplayTimelineFromRules,
  buildPointInTimeBarContext,
  buildPointInTimeBarContexts,
  buildReplayQuoteFromContext,
  classifyRulesEvidenceForReplay,
  emptyDayReplayResult,
  type DayReplayTimelineRow,
  type DayReplayTrade,
} from "@/lib/trading-engine/day-replay";
import { QUALITY_REJECTION_REASONS, type RulesBasedDecisionEvidence } from "@/lib/trading-engine/rules-analysis";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";
import type { Bar } from "@/lib/market-data/types";

function makeBars(startSeconds: number, closes: number[]): Bar[] {
  return closes.map((close, index) => ({
    time: startSeconds + index * 300,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 10_000 + index,
  }));
}

function timelineRow(overrides: Partial<DayReplayTimelineRow> = {}): DayReplayTimelineRow {
  return {
    index: 0,
    barTime: "2026-09-15T13:30:00.000Z",
    decision: "WAIT",
    close: 10,
    visibleBars: 1,
    positionState: "FLAT",
    reasons: ["No setup is fully triggered"],
    scanner: null,
    setup: null,
    quality: null,
    order: null,
    trade: null,
    realizedPnl: "0.0000",
    unrealizedPnl: "0.0000",
    cash: "100000.0000",
    equity: "100000.0000",
    ...overrides,
  };
}

function trade(overrides: Partial<DayReplayTrade> = {}): DayReplayTrade {
  return {
    id: "trade-1",
    symbol: "SHOP.TO",
    entryAt: "2026-09-15T14:00:00.000Z",
    entryPrice: "10.1000",
    quantity: "100.0000",
    exitAt: "2026-09-15T14:30:00.000Z",
    exitPrice: "10.4000",
    exitReason: "target",
    realizedPnl: "30.0000",
    mae: "-0.0500",
    mfe: "0.3500",
    ...overrides,
  };
}

describe("day replay contracts", () => {
  it("accepts the minimum single-day replay input", () => {
    const parsed = DayReplayInputSchema.parse({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: makeBars(1_789_479_000, [10, 10.1]),
    });

    expect(parsed.interval).toBe("5m");
    expect(parsed.fillModel.spreadBps).toBe(10);
    expect(parsed.fillModel.commissionPerShare).toBe("0");
    expect(parsed.fillModel.minimumCommission).toBe("0");
    expect(parsed.dailyBars).toEqual([]);
  });

  it("can represent a no-trade day", () => {
    const result = emptyDayReplayResult({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      startedAt: "2026-09-15T22:00:00.000Z",
      completedAt: "2026-09-15T22:00:01.000Z",
      timeline: [timelineRow({ decision: "WAIT" }), timelineRow({ index: 1, decision: "WATCH", visibleBars: 2 })],
    });

    expect(DayReplayResultSchema.parse(result).summary).toMatchObject({
      barsProcessed: 2,
      trades: 0,
      verdict: "INCONCLUSIVE_SAMPLE",
    });
  });

  it("can represent a rejected-entry day", () => {
    const result = emptyDayReplayResult({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      startedAt: "2026-09-15T22:00:00.000Z",
      completedAt: "2026-09-15T22:00:01.000Z",
      timeline: [timelineRow({ decision: "REJECT", reasons: ["Risk budget exceeded"] })],
    });

    expect(result.summary.rejectedEntries).toBe(1);
    expect(result.trades).toEqual([]);
  });

  it("can represent a one-trade day", () => {
    const result = emptyDayReplayResult({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      startedAt: "2026-09-15T22:00:00.000Z",
      completedAt: "2026-09-15T22:00:01.000Z",
      timeline: [
        timelineRow({ decision: "ENTER", positionState: "PENDING_ENTRY" }),
        timelineRow({ index: 1, decision: "HOLD", positionState: "OPEN", visibleBars: 2, unrealizedPnl: "12.0000" }),
        timelineRow({ index: 2, decision: "EXIT_TARGET", positionState: "CLOSED", visibleBars: 3, realizedPnl: "30.0000" }),
      ],
      trades: [trade()],
    });

    expect(result.summary).toMatchObject({ trades: 1, wins: 1, losses: 0, realizedPnl: "30.0000" });
  });
});

function evidence(overrides: Partial<RulesBasedDecisionEvidence> = {}): RulesBasedDecisionEvidence {
  return {
    mandate: null,
    dataQuality: null,
    scannerHits: [],
    setupSignals: [],
    quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.noScannerPassed], scoreCard: null },
    ...overrides,
  };
}

function alwaysTriggeringAnalyze() {
  return vi.fn((input) => ({
    analysis: {
      symbol: input.symbol,
      generatedAt: input.now.toISOString(),
      recommendation: "bullish" as const,
      confidence: "medium" as const,
      summary: "fixture",
      technicalSetup: [],
      newsSummary: "No recent catalyst news found.",
      keyLevels: { support: [], resistance: [] },
      entryConsiderations: [],
      riskManagement: [],
      warnings: [],
      disclaimer: "fixture",
    },
    decisionEvidence: input.hardGateContext?.hasOpenPosition
      ? evidence({ quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null } })
      : evidence({
        scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
        setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
        quality: { passed: true, rejectedReasons: [], scoreCard: null },
      }),
  }));
}

describe("classifyRulesEvidenceForReplay", () => {
  it("classifies passed quality plus triggered setup as ENTER", () => {
    const classified = classifyRulesEvidenceForReplay(evidence({
      scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
      setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: {} }],
      quality: { passed: true, rejectedReasons: [], scoreCard: null },
    }));

    expect(classified).toMatchObject({
      decision: "ENTER",
      triggeredSetups: ["breakout"],
      scannerPassed: ["momentum"],
      qualityPassed: true,
    });
  });

  it("classifies developing scanner/setup evidence as WATCH", () => {
    const classified = classifyRulesEvidenceForReplay(evidence({
      scannerHits: [{ scanner: "breakout_candidate", passed: true, reasons: [], evidence: {} }],
      setupSignals: [{ setup: "breakout", state: "watching", reasons: [], evidence: {} }],
      quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.noTriggeredSetup], scoreCard: null },
    }));

    expect(classified).toMatchObject({
      decision: "WATCH",
      watchingSetups: ["breakout"],
      scannerPassed: ["breakout_candidate"],
    });
  });

  it("classifies active quality-gate failure as REJECT", () => {
    const classified = classifyRulesEvidenceForReplay(evidence({
      scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
      setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: {} }],
      quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.scoreBelowThreshold], scoreCard: null },
    }));

    expect(classified).toMatchObject({
      decision: "REJECT",
      reasons: [QUALITY_REJECTION_REASONS.scoreBelowThreshold],
      triggeredSetups: ["breakout"],
    });
  });

  it("allows configured early-entry setups near the quality threshold", () => {
    const classified = classifyRulesEvidenceForReplay(evidence({
      scannerHits: [{ scanner: "momentum", passed: false, reasons: [], evidence: {} }],
      setupSignals: [{ setup: "vwap_reclaim", state: "triggered", reasons: [], evidence: {} }],
      quality: {
        passed: false,
        rejectedReasons: [
          QUALITY_REJECTION_REASONS.noScannerPassed,
          QUALITY_REJECTION_REASONS.scoreBelowThreshold,
          QUALITY_REJECTION_REASONS.plannerContextMissing,
        ],
        scoreCard: { total: 63, max: 100, factors: [] },
      },
    }), {
      ...DEFAULT_TRADING_PROFILE,
      quality: {
        ...DEFAULT_TRADING_PROFILE.quality,
        minScore: 65,
        earlyEntry: {
          enabled: true,
          maxScoreShortfall: 3,
          allowedSetups: ["vwap_reclaim"],
          requireAnyScannerPassed: false,
          riskMultiplier: 0.5,
        },
      },
    });

    expect(classified).toMatchObject({
      decision: "ENTER",
      triggeredSetups: ["vwap_reclaim"],
      entryRiskMultiplier: 0.5,
    });
  });

  it("classifies no scanner/setup as WAIT", () => {
    expect(classifyRulesEvidenceForReplay(evidence()).decision).toBe("WAIT");
    expect(classifyRulesEvidenceForReplay(null).decision).toBe("WAIT");
  });
});

describe("buildReplayQuoteFromContext", () => {
  it("reconstructs quote fields from visible bars only", () => {
    const bars = makeBars(1_789_479_000, [10, 10.5, 99]);
    const context = buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: bars,
      decisionIndex: 1,
      dailyBars: [{ time: 1_778_000_000, open: 9, high: 10, low: 8, close: 9.5, volume: 100_000 }],
    });

    const quote = buildReplayQuoteFromContext(context);

    expect(quote.price).toBe(10.5);
    expect(quote.previousClose).toBe(9.5);
    expect(quote.high).toBe(10.6);
    expect(quote.low).toBe(9.9);
    expect(quote.volume).toBe(20_001);
    expect(quote.updatedAt).toBe(context.decisionBarTime);
  });
});

describe("buildDayReplayTimelineFromRules", () => {
  it("calls the rules analyzer once per bar with point-in-time visible bars and unchanged profile", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "neutral",
        confidence: "low",
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: evidence({
        scannerHits: input.bars.length >= 2 ? [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }] : [],
        setupSignals: input.bars.length >= 3 ? [{ setup: "breakout", state: "triggered", reasons: [], evidence: {} }] : [],
        quality: input.bars.length >= 3
          ? { passed: true, rejectedReasons: [], scoreCard: null }
          : { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.noTriggeredSetup], scoreCard: null },
      }),
    }));

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: makeBars(1_789_479_000, [10, 10.1, 10.2]),
    }, { analyze: analyze as never });

    expect(analyze).toHaveBeenCalledTimes(3);
    expect(analyze.mock.calls.map(([input]) => input.bars.map((bar: Bar) => bar.close))).toEqual([
      [10],
      [10, 10.1],
      [10, 10.1, 10.2],
    ]);
    expect(analyze.mock.calls[2][0].tradingProfile.profileVersionId).toBe(DEFAULT_TRADING_PROFILE.profileVersionId);
    expect(timeline.map((row) => row.decision)).toEqual(["WAIT", "WATCH", "ENTER"]);
    expect(timeline[2].scanner).toEqual([{ scanner: "momentum", passed: true, reasons: [], evidence: {} }]);
    expect(timeline[2].setup).toEqual([{ setup: "breakout", state: "triggered", reasons: [], evidence: {} }]);
  });

  it("threads simulated open-position state and prevents repeated entries after ENTER", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "bullish" as const,
        confidence: "medium" as const,
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: input.hardGateContext?.hasOpenPosition
        ? evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: {} }],
          quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null },
        })
        : evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: {} }],
          quality: { passed: true, rejectedReasons: [], scoreCard: null },
        }),
    }));

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: makeBars(1_789_479_000, [10, 10.1, 10.2]).map((bar, index) => index === 1 ? { ...bar, open: 9.98 } : bar),
    }, { analyze: analyze as never });

    expect(analyze.mock.calls.map(([input]) => input.hardGateContext?.hasOpenPosition)).toEqual([false, true, true]);
    expect(timeline.map((row) => row.decision)).toEqual(["ENTER", "HOLD", "HOLD"]);
    expect(timeline.map((row) => row.positionState)).toEqual(["PENDING_ENTRY", "OPEN", "OPEN"]);
    expect(timeline[0].order).toMatchObject({ role: "ENTRY", side: "BUY", orderType: "LIMIT" });
    expect(timeline[0].trade).toMatchObject({ symbol: "SHOP.TO", entryPrice: "10.0000", stopPrice: "9.8000", targetPrice: "10.4000" });
    expect(Number((timeline[0].trade as { quantity: string }).quantity)).toBeGreaterThan(0);
    const plannedTrade = timeline[0].trade as {
      plan: {
        contractVersion: string;
        planId: string;
        entry: { idempotencyKey: string; limitPrice: string };
        protectiveStop: { stopPrice: string };
        target: { limitPrice: string };
        riskDecision: { outcome: string };
      };
    };
    expect(plannedTrade.plan).toMatchObject({
      contractVersion: "plan-boundary.v2",
      entry: { limitPrice: "10.0000" },
      protectiveStop: { stopPrice: "9.8000" },
      target: { limitPrice: "10.4000" },
      riskDecision: { outcome: "APPROVE" },
    });
    expect(plannedTrade.plan.entry.idempotencyKey).toBe(`${plannedTrade.plan.planId}:entry`);
    expect(timeline[0].order).toMatchObject(plannedTrade.plan.entry);
    expect(timeline[0].cash).toBe("100000.0000");
    expect(timeline[1].trade).toMatchObject({ symbol: "SHOP.TO", entrySignalAt: timeline[0].barTime, entryFillAt: timeline[1].barTime });
    expect(Number((timeline[1].trade as { entryFillPrice: string }).entryFillPrice)).toBeGreaterThan(9.98);
    expect(Number(timeline[1].cash)).toBeLessThan(100000);
    expect(timeline[1].reasons[0]).toContain("filled");
    expect(timeline[1].quality).toEqual({ passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null });
  });

  it("threads simulated duplicate-signal and cooldown state into hard gates", () => {
    const analyze = vi.fn((input) => {
      const rejectedReasons: string[] = [];
      if (input.hardGateContext?.hasDuplicateSignal) rejectedReasons.push(QUALITY_REJECTION_REASONS.duplicateSignal);
      if (input.hardGateContext?.hasOpenPosition) rejectedReasons.push(QUALITY_REJECTION_REASONS.openPositionExists);
      if (input.hardGateContext?.hasActivePlanOrEntry) rejectedReasons.push(QUALITY_REJECTION_REASONS.activeEntryOrPlanExists);
      if (input.hardGateContext?.isInCooldown) rejectedReasons.push(QUALITY_REJECTION_REASONS.signalCooldownActive);

      return {
        analysis: {
          symbol: input.symbol,
          generatedAt: input.now.toISOString(),
          recommendation: rejectedReasons.length === 0 ? "bullish" as const : "neutral" as const,
          confidence: "medium" as const,
          summary: "fixture",
          technicalSetup: [],
          newsSummary: "No recent catalyst news found.",
          keyLevels: { support: [], resistance: [] },
          entryConsiderations: [],
          riskManagement: [],
          warnings: [],
          disclaimer: "fixture",
        },
        decisionEvidence: evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
          quality: { passed: rejectedReasons.length === 0, rejectedReasons, scoreCard: null },
        }),
      };
    });
    const start = 1_789_479_000;
    const bars: Bar[] = [
      { time: start, open: 10, high: 10.1, low: 9.9, close: 10, volume: 10_000 },
      { time: start, open: 10.1, high: 10.2, low: 10, close: 10.1, volume: 10_000 },
      { time: start + 300, open: 10.2, high: 10.3, low: 10.1, close: 10.2, volume: 10_000 },
      { time: start + 2_100, open: 10.3, high: 10.39, low: 10.2, close: 10.3, volume: 10_000 },
    ];

    const timeline = buildDayReplayTimelineFromRules({
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        observation: { ...DEFAULT_TRADING_PROFILE.observation, windowBars: 10 },
      },
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(analyze.mock.calls.map(([input]) => ({
      hasOpenPosition: input.hardGateContext?.hasOpenPosition,
      hasDuplicateSignal: input.hardGateContext?.hasDuplicateSignal,
      isInCooldown: input.hardGateContext?.isInCooldown,
    }))).toEqual([
      { hasOpenPosition: false, hasDuplicateSignal: false, isInCooldown: false },
      { hasOpenPosition: true, hasDuplicateSignal: true, isInCooldown: false },
      { hasOpenPosition: true, hasDuplicateSignal: false, isInCooldown: true },
      { hasOpenPosition: true, hasDuplicateSignal: false, isInCooldown: false },
    ]);
    expect(timeline.map((row) => row.decision)).toEqual(["ENTER", "HOLD", "HOLD", "HOLD"]);
    expect(timeline[1].quality).toMatchObject({ rejectedReasons: expect.arrayContaining([QUALITY_REJECTION_REASONS.duplicateSignal]) });
    expect(timeline[2].quality).toMatchObject({ rejectedReasons: expect.arrayContaining([QUALITY_REJECTION_REASONS.signalCooldownActive]) });
  });

  it("leaves a marketable limit entry unfilled when costs put it above its limit", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "bullish" as const,
        confidence: "medium" as const,
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: input.hardGateContext?.hasOpenPosition
        ? evidence({
          quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null },
        })
        : evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
          quality: { passed: true, rejectedReasons: [], scoreCard: null },
        }),
    }));
    const bars = makeBars(1_789_479_000, [10, 10.5, 10.7]);
    bars[1] = { ...bars[1], open: 11, close: 10.5 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: {
        spreadBps: 200,
        slippageBps: 100,
        latencyMs: 0,
        maxParticipationPct: 2,
        commissionPerShare: "0.00",
        minimumCommission: "0.00",
      },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[0]).toMatchObject({ decision: "ENTER", positionState: "PENDING_ENTRY", cash: "100000.0000" });
    expect(timeline[0].trade).not.toHaveProperty("entryFillPrice");
    expect(timeline[1]).toMatchObject({ decision: "HOLD", positionState: "PENDING_ENTRY" });
    expect(timeline[1].trade).toMatchObject({ entryPrice: "10.0000" });
    expect(timeline[1].trade).not.toHaveProperty("entryFillPrice");
    expect(timeline[1].order).toMatchObject({ role: "ENTRY", status: "UNFILLED", reason: "REPLAY_LIMIT_PRICE_EXCEEDED", attemptedFillPrice: "11.2200" });
    expect(timeline[1].cash).toBe(timeline[0].cash);
  });

  it("keeps a submitted DAY limit order active after signal expiry until session expiry", () => {
    const fillModel = {
      spreadBps: 200,
      slippageBps: 100,
      latencyMs: 0,
      maxParticipationPct: 2,
      commissionPerShare: "0.00",
      minimumCommission: "0.00",
    };
    const profile = DEFAULT_TRADING_PROFILE;
    const firstBar = makeBars(1_789_479_000, [10]);
    const firstPlan = buildDayReplayTimelineFromRules({
      profile,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel,
      intradayBars: firstBar,
    }, { analyze: alwaysTriggeringAnalyze() as never })[0].trade as { plan: { timeExitAt: string } };
    const bars = makeBars(1_789_479_000, [10, 10, 10]);
    bars[2] = { ...bars[2], time: Math.floor(new Date(firstPlan.plan.timeExitAt).getTime() / 1000) };

    const timeline = buildDayReplayTimelineFromRules({
      profile,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel,
      intradayBars: bars,
    }, { analyze: alwaysTriggeringAnalyze() as never });

    expect(timeline[0]).toMatchObject({ decision: "ENTER", positionState: "PENDING_ENTRY" });
    expect(timeline[1]).toMatchObject({ decision: "HOLD", positionState: "PENDING_ENTRY" });
    expect(timeline[2]).toMatchObject({ decision: "REJECT", positionState: "FLAT" });
    expect(timeline[2].order).toMatchObject({ role: "ENTRY", status: "EXPIRED", reason: "PLAN_ENTRY_ORDER_EXPIRED" });
    expect(timeline[2].cash).toBe("100000.0000");
  });

  it("exits immediately when a favorable entry gap leaves the stop above the fill", () => {
    const bars = makeBars(1_789_479_000, [10, 10, 10]);
    bars[1] = { ...bars[1], open: 9.7, high: 10, low: 9.6, close: 9.8 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: bars,
    }, { analyze: alwaysTriggeringAnalyze() as never });
    const plannedTrade = timeline[0].trade as { stopPrice: string };

    expect(Number(plannedTrade.stopPrice)).toBeGreaterThan(Number((timeline[1].trade as { entryFillPrice: string }).entryFillPrice));
    expect(timeline[1]).toMatchObject({ decision: "EXIT_STOP", positionState: "CLOSED" });
    expect(timeline[1].trade).toMatchObject({ exitReason: "stop" });
    expect(Number((timeline[1].trade as { realizedPnl: string }).realizedPnl)).toBeLessThan(0);
  });

  it("sizes positions to keep modeled stop loss within risk budget after execution costs", () => {
    const analyze = alwaysTriggeringAnalyze();
    const bars = makeBars(1_789_479_000, [10, 10, 10]);
    bars[1] = { ...bars[1], open: 9.9 };
    bars[2] = { ...bars[2], open: 9.9, high: 10, low: 9.7, close: 9.8 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        risk: {
          ...DEFAULT_TRADING_PROFILE.risk,
          maxSlippageBps: 150,
          maxSymbolExposurePct: 100,
          maxGrossExposurePct: 100,
          maxLiquidityParticipationPct: 100,
          maxSectorExposurePct: 100,
        },
      },
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: {
        spreadBps: 100,
        slippageBps: 50,
        latencyMs: 0,
        maxParticipationPct: 100,
        commissionPerShare: "0.01",
        minimumCommission: "0.00",
      },
      intradayBars: bars,
    }, { analyze: analyze as never });

    const entry = timeline[0].trade as {
      quantity: string;
      plan: { riskDecision: { approvedQty: string; riskAmount: string } };
    };
    const exit = timeline[2].trade as { realizedPnl: string; exitReason: string };

    expect(entry.quantity).toBe("786.00000000");
    expect(entry.plan.riskDecision.approvedQty).toBe("786");
    expect(Number(entry.plan.riskDecision.riskAmount)).toBeLessThanOrEqual(250);
    expect(timeline[2].decision).toBe("EXIT_STOP");
    expect(Number(exit.realizedPnl)).toBeGreaterThanOrEqual(-250);
  });

  it("caps entry fills by next-bar volume participation", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "bullish" as const,
        confidence: "medium" as const,
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: input.hardGateContext?.hasOpenPosition
        ? evidence({
          quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null },
        })
        : evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
          quality: { passed: true, rejectedReasons: [], scoreCard: null },
        }),
    }));
    const bars = makeBars(1_789_479_000, [10, 10.5]);
    bars[1] = { ...bars[1], open: 9.9, volume: 10 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: {
        spreadBps: 10,
        slippageBps: 5,
        latencyMs: 0,
        maxParticipationPct: 50,
        commissionPerShare: "0.00",
        minimumCommission: "0.00",
      },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[0]).toMatchObject({ decision: "ENTER", positionState: "PENDING_ENTRY" });
    expect(timeline[1]).toMatchObject({ decision: "HOLD", positionState: "OPEN" });
    expect(timeline[1].order).toMatchObject({
      role: "ENTRY",
      status: "PARTIALLY_FILLED",
      quantity: "200.00000000",
      filledQty: "5.00000000",
      availableVolume: "10",
      maxParticipationPct: "50",
    });
    expect(timeline[1].trade).toMatchObject({ quantity: "5.00000000", filledQty: "5.00000000" });
  });

  it("records unfilled entry attempts when no next-bar volume is available", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "bullish" as const,
        confidence: "medium" as const,
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: input.hardGateContext?.hasOpenPosition
        ? evidence({
          quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null },
        })
        : evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
          quality: { passed: true, rejectedReasons: [], scoreCard: null },
        }),
    }));
    const bars = makeBars(1_789_479_000, [10, 10.5]);
    bars[1] = { ...bars[1], volume: 0 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[1]).toMatchObject({ decision: "HOLD", positionState: "PENDING_ENTRY", cash: "100000.0000" });
    expect(timeline[1].order).toMatchObject({
      role: "ENTRY",
      status: "UNFILLED",
      reason: "REPLAY_NO_VOLUME_AVAILABLE",
      availableVolume: "0",
    });
    expect(timeline[1].trade).toMatchObject({ symbol: "SHOP.TO", entryPrice: "10.0000" });
    expect(timeline[1].trade).not.toHaveProperty("entryFillAt");
    expect(timeline[1].reasons[0]).toContain("not filled");
  });

  it("records hold-state P/L, MAE/MFE, stop/target distance, and equity each open bar", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "bullish" as const,
        confidence: "medium" as const,
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: input.hardGateContext?.hasOpenPosition
        ? evidence({
          quality: { passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null },
        })
        : evidence({
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
          quality: { passed: true, rejectedReasons: [], scoreCard: null },
        }),
    }));
    const bars = makeBars(1_789_479_000, [10, 10.5, 9.9]);
    bars[1] = { ...bars[1], open: 10, high: 10.8, low: 9.8, close: 10.5 };
    bars[2] = { ...bars[2], open: 10.5, high: 10.2, low: 9.81, close: 9.9 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: {
        spreadBps: 0,
        slippageBps: 0,
        latencyMs: 0,
        maxParticipationPct: 100,
        commissionPerShare: "0.00",
        minimumCommission: "0.00",
      },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline.map((row) => row.decision)).toEqual(["ENTER", "HOLD", "HOLD"]);
    expect(timeline.map((row) => row.positionState)).toEqual(["PENDING_ENTRY", "OPEN", "OPEN"]);
    expect(timeline[1]).toMatchObject({ unrealizedPnl: "100.0000", cash: "98000.0000", equity: "100100.0000" });
    expect(timeline[1].trade).toMatchObject({
      entryFillPrice: "10.0000",
      quantity: "200.00000000",
      unrealizedPnl: "100.0000",
      mae: "-40.0000",
      mfe: "160.0000",
      stopDistance: "0.7000",
      targetDistance: "-0.1000",
    });
    expect(timeline[2]).toMatchObject({ unrealizedPnl: "-20.0000", cash: "98000.0000", equity: "99980.0000" });
    expect(timeline[2].trade).toMatchObject({
      unrealizedPnl: "-20.0000",
      mae: "-40.0000",
      mfe: "160.0000",
      stopDistance: "0.1000",
      targetDistance: "0.5000",
    });
  });

  it("exits at the protective stop after the entry fill bar", () => {
    const analyze = alwaysTriggeringAnalyze();
    const bars = makeBars(1_789_479_000, [10, 10.1, 9.9]);
    bars[1] = { ...bars[1], open: 10, high: 10.2, low: 9.9, close: 10.1 };
    bars[2] = { ...bars[2], high: 10.1, low: 9.7, close: 9.9 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[2]).toMatchObject({ decision: "EXIT_STOP", positionState: "CLOSED", realizedPnl: "-40.0000", unrealizedPnl: "0.0000", equity: "99960.0000" });
    expect(timeline[2].order).toMatchObject({ role: "PROTECTIVE_STOP", side: "SELL", orderType: "STOP", status: "FILLED", fillPrice: "9.8000" });
    expect(timeline[2].trade).toMatchObject({ exitAt: timeline[2].barTime, exitPrice: "9.8000", exitReason: "stop", realizedPnl: "-40.0000" });
  });

  it("exits at the target after the entry fill bar", () => {
    const analyze = alwaysTriggeringAnalyze();
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.2]);
    bars[1] = { ...bars[1], open: 10, high: 10.2, low: 9.9, close: 10.1 };
    bars[2] = { ...bars[2], high: 10.5, low: 10.1, close: 10.2 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[2]).toMatchObject({ decision: "EXIT_TARGET", positionState: "CLOSED", realizedPnl: "80.0000", equity: "100080.0000" });
    expect(timeline[2].order).toMatchObject({ role: "TARGET", side: "SELL", orderType: "LIMIT", status: "FILLED", fillPrice: "10.4000" });
    expect(timeline[2].trade).toMatchObject({ exitReason: "target", exitPrice: "10.4000", realizedPnl: "80.0000" });
  });

  it("uses a conservative stop-first rule when stop and target touch in the same bar", () => {
    const analyze = alwaysTriggeringAnalyze();
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.2]);
    bars[1] = { ...bars[1], open: 10, high: 10.2, low: 9.9, close: 10.1 };
    bars[2] = { ...bars[2], high: 10.5, low: 9.7, close: 10.2 };

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[2]).toMatchObject({ decision: "EXIT_STOP", realizedPnl: "-40.0000" });
    expect(timeline[2].reasons[0]).toContain("conservative replay exits at stop");
  });

  it("exits when the profile observation window expires", () => {
    const analyze = alwaysTriggeringAnalyze();
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.1, 10.1, 10.1]);
    bars.forEach((bar, index) => {
      if (index > 0) {
        bar.open = 10;
        bar.high = 10.2;
        bar.low = 9.9;
        bar.close = 10.1;
      }
    });

    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[4]).toMatchObject({ decision: "EXIT_TIME", positionState: "CLOSED", realizedPnl: "20.0000", equity: "100020.0000" });
    expect(timeline[4].order).toMatchObject({ role: "TIME_EXIT", side: "SELL", orderType: "MARKET", fillPrice: "10.1000" });
    expect(timeline[4].trade).toMatchObject({ exitReason: "time", exitDetail: "Observation window expired" });
  });

  it("exits when an enabled continuation gate fails at the observation deadline", () => {
    const analyze = alwaysTriggeringAnalyze();
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      observation: {
        ...DEFAULT_TRADING_PROFILE.observation,
        continuationGate: {
          ...DEFAULT_TRADING_PROFILE.observation.continuationGate,
          enabled: true,
          maxExtensions: 1,
          clauses: {
            priceAboveVwap: false,
            priceAboveEma20: false,
            noLowerLow: false,
            healthyVolume: false,
            profitThresholdBps: 500,
          },
        },
      },
    };
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.1, 10.1, 10.1]);
    bars.forEach((bar, index) => {
      if (index > 0) {
        bar.open = 10;
        bar.high = 10.2;
        bar.low = 9.9;
        bar.close = 10.1;
      }
    });

    const timeline = buildDayReplayTimelineFromRules({
      profile,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[4]).toMatchObject({ decision: "EXIT_TIME", positionState: "CLOSED", realizedPnl: "20.0000" });
    expect(timeline[4].trade).toMatchObject({ exitReason: "time" });
    expect(timeline[4].reasons[0]).toContain("continuation gate: gate_failed_clauses");
    expect(timeline[4].reasons[0]).toContain("profitThresholdBps");
  });

  it("exits a profitable extended trade when MFE retraces past profit protection", () => {
    const analyze = alwaysTriggeringAnalyze();
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      observation: {
        ...DEFAULT_TRADING_PROFILE.observation,
        windowBars: 1,
        profitProtection: {
          enabled: true,
          minMfeBps: 50,
          maxRetracementPct: 45,
          requireContinuationExtension: true,
        },
        continuationGate: {
          ...DEFAULT_TRADING_PROFILE.observation.continuationGate,
          enabled: true,
          maxExtensions: 3,
          clauses: {
            priceAboveVwap: false,
            priceAboveEma20: false,
            noLowerLow: false,
            healthyVolume: false,
            profitThresholdBps: 0,
          },
        },
      },
    };
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.2, 10.3, 10.15]);
    bars[1] = { ...bars[1], open: 10, high: 10.2, low: 10.05, close: 10.1 };
    bars[2] = { ...bars[2], high: 10.25, low: 10.1, close: 10.2 };
    bars[3] = { ...bars[3], high: 10.35, low: 10.2, close: 10.3 };
    bars[4] = { ...bars[4], high: 10.2, low: 10.1, close: 10.15 };

    const timeline = buildDayReplayTimelineFromRules({
      profile,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[2].reasons[0]).toBe("Continuation gate extended observation window");
    expect(timeline[4]).toMatchObject({ decision: "EXIT_TIME", positionState: "CLOSED" });
    expect(timeline[4].reasons[0]).toContain("Profit protection exit");
  });

  it("exits at the profile day-end forced exit before a later observation deadline", () => {
    const analyze = alwaysTriggeringAnalyze();
    const start = Math.floor(new Date("2026-09-15T19:05:00.000Z").getTime() / 1000);
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      observation: { ...DEFAULT_TRADING_PROFILE.observation, windowBars: 10 },
    };
    const bars = makeBars(start, [10, 10.1, 10.1, 10.1, 10.1, 10.1, 10.1]);
    bars.forEach((bar, index) => {
      if (index > 0) {
        bar.open = 10;
        bar.high = 10.2;
        bar.low = 9.9;
        bar.close = 10.1;
      }
    });

    const timeline = buildDayReplayTimelineFromRules({
      profile,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      fillModel: { spreadBps: 0, slippageBps: 0, latencyMs: 0, maxParticipationPct: 100, commissionPerShare: "0.00", minimumCommission: "0.00" },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[5].barTime).toBe("2026-09-15T19:30:00.000Z");
    expect(timeline[5]).toMatchObject({ decision: "EXIT_EOD", positionState: "CLOSED", realizedPnl: "20.0000" });
    expect(timeline[5].trade).toMatchObject({ exitReason: "eod", exitDetail: "End-of-day forced exit time reached" });
  });

  it("turns an ENTER candidate into REJECT when production risk policy rejects sizing", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "bullish" as const,
        confidence: "medium" as const,
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: evidence({
        scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
        setupSignals: [{ setup: "breakout", state: "triggered", reasons: [], evidence: { close: 10, atr14: 0.2 } }],
        quality: { passed: true, rejectedReasons: [], scoreCard: null },
      }),
    }));

    const zeroVolumeBars = makeBars(1_789_479_000, [10]).map((bar) => ({ ...bar, volume: 0 }));
    const timeline = buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: zeroVolumeBars,
    }, { analyze: analyze as never });

    expect(timeline[0].decision).toBe("REJECT");
    expect(timeline[0].positionState).toBe("FLAT");
    expect(timeline[0].trade).toBeNull();
    expect(timeline[0].reasons).toContain("RISK_LIQUIDITY_PARTICIPATION_EXCEEDED");
  });

  it("does not let future bars influence earlier analyzer inputs", () => {
    const analyze = vi.fn((input) => ({
      analysis: {
        symbol: input.symbol,
        generatedAt: input.now.toISOString(),
        recommendation: "neutral",
        confidence: "low",
        summary: "fixture",
        technicalSetup: [],
        newsSummary: "No recent catalyst news found.",
        keyLevels: { support: [], resistance: [] },
        entryConsiderations: [],
        riskManagement: [],
        warnings: [],
        disclaimer: "fixture",
      },
      decisionEvidence: evidence(),
    }));

    buildDayReplayTimelineFromRules({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      intradayBars: makeBars(1_789_479_000, [10, 10.1, 999]),
    }, { analyze: analyze as never });

    expect(analyze.mock.calls[1][0].bars.map((bar: Bar) => bar.close)).toEqual([10, 10.1]);
  });
});

describe("point-in-time bar context", () => {
  it("exposes only bars up to and including the current completed decision bar", () => {
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.2, 99]);

    const context = buildPointInTimeBarContext({
      symbol: "shop.to",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: bars,
      decisionIndex: 2,
    });

    expect(context.symbol).toBe("SHOP.TO");
    expect(context.decisionBar.close).toBe(10.2);
    expect(context.visibleIntradayBars.map((bar) => bar.close)).toEqual([10, 10.1, 10.2]);
    expect(context.visibleIntradayBars).toHaveLength(3);
  });

  it("is invariant to future bars for the same decision index", () => {
    const original = makeBars(1_789_479_000, [10, 10.1, 10.2, 10.3]);
    const mutatedFuture = makeBars(1_789_479_000, [10, 10.1, 10.2, 999]);

    const before = buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: original,
      decisionIndex: 2,
    });
    const after = buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: mutatedFuture,
      decisionIndex: 2,
    });

    expect(after.visibleIntradayBars).toEqual(before.visibleIntradayBars);
    expect(after.decisionBar).toEqual(before.decisionBar);
  });

  it("returns cloned bars so later mutation cannot alter an already-built context", () => {
    const bars = makeBars(1_789_479_000, [10, 10.1, 10.2]);
    const context = buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: bars,
      decisionIndex: 1,
    });

    bars[0].close = 999;
    context.visibleIntradayBars[0].close = 555;

    const rebuilt = buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: makeBars(1_789_479_000, [10, 10.1, 10.2]),
      decisionIndex: 1,
    });

    expect(rebuilt.visibleIntradayBars[0].close).toBe(10);
    expect(context.decisionBar.close).toBe(10.1);
  });

  it("excludes daily bars at or after the decision bar time", () => {
    const intraday = makeBars(1_789_479_000, [10, 10.1]);
    const daily: Bar[] = [
      { time: 1_778_000_000, open: 9, high: 10, low: 8, close: 9.5, volume: 100_000 },
      { time: intraday[1].time, open: 10, high: 11, low: 9, close: 10.5, volume: 200_000 },
      { time: intraday[1].time + 86_400, open: 11, high: 12, low: 10, close: 11.5, volume: 300_000 },
    ];

    const context = buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: intraday,
      dailyBars: daily,
      decisionIndex: 1,
    });

    expect(context.visibleDailyBars.map((bar) => bar.close)).toEqual([9.5]);
  });

  it("builds one context per intraday bar", () => {
    const contexts = buildPointInTimeBarContexts({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: makeBars(1_789_479_000, [10, 10.1, 10.2]),
    });

    expect(contexts.map((context) => context.visibleIntradayBars.length)).toEqual([1, 2, 3]);
  });

  it("rejects an out-of-range decision index", () => {
    expect(() => buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: makeBars(1_789_479_000, [10]),
      decisionIndex: 1,
    })).toThrow(RangeError);
  });
});
