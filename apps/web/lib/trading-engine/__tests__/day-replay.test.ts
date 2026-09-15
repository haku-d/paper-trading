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
      intradayBars: makeBars(1_779_000_000, [10, 10.1]),
    });

    expect(parsed.interval).toBe("5m");
    expect(parsed.fillModel.spreadBps).toBe(10);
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

  it("classifies no scanner/setup as WAIT", () => {
    expect(classifyRulesEvidenceForReplay(evidence()).decision).toBe("WAIT");
    expect(classifyRulesEvidenceForReplay(null).decision).toBe("WAIT");
  });
});

describe("buildReplayQuoteFromContext", () => {
  it("reconstructs quote fields from visible bars only", () => {
    const bars = makeBars(1_779_000_000, [10, 10.5, 99]);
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
      intradayBars: makeBars(1_779_000_000, [10, 10.1, 10.2]),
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
      intradayBars: makeBars(1_779_000_000, [10, 10.1, 10.2]),
    }, { analyze: analyze as never });

    expect(analyze.mock.calls.map(([input]) => input.hardGateContext?.hasOpenPosition)).toEqual([false, true, true]);
    expect(timeline.map((row) => row.decision)).toEqual(["ENTER", "HOLD", "HOLD"]);
    expect(timeline.map((row) => row.positionState)).toEqual(["PENDING_ENTRY", "OPEN", "OPEN"]);
    expect(timeline[0].order).toMatchObject({ role: "ENTRY", side: "BUY", orderType: "LIMIT" });
    expect(timeline[0].trade).toMatchObject({ symbol: "SHOP.TO", entryPrice: "10.0000", stopPrice: "9.8000", targetPrice: "10.4000" });
    expect(Number((timeline[0].trade as { quantity: string }).quantity)).toBeGreaterThan(0);
    expect(timeline[0].cash).toBe("100000.0000");
    expect(timeline[1].trade).toMatchObject({ symbol: "SHOP.TO", entrySignalAt: timeline[0].barTime, entryFillAt: timeline[1].barTime });
    expect(Number((timeline[1].trade as { entryFillPrice: string }).entryFillPrice)).toBeGreaterThan(10.1);
    expect(Number(timeline[1].cash)).toBeLessThan(100000);
    expect(timeline[1].reasons[0]).toContain("filled");
    expect(timeline[1].quality).toEqual({ passed: false, rejectedReasons: [QUALITY_REJECTION_REASONS.openPositionExists], scoreCard: null });
  });

  it("fills a pending entry on the next bar using the fill model", () => {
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
    const bars = makeBars(1_779_000_000, [10, 10.5, 10.7]);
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
        commissionPerShare: "0.01",
        minimumCommission: "1.00",
      },
      intradayBars: bars,
    }, { analyze: analyze as never });

    expect(timeline[0]).toMatchObject({ decision: "ENTER", positionState: "PENDING_ENTRY", cash: "100000.0000" });
    expect(timeline[0].trade).not.toHaveProperty("entryFillPrice");
    expect(timeline[1]).toMatchObject({ decision: "HOLD", positionState: "OPEN" });
    expect(timeline[1].trade).toMatchObject({ entryPrice: "10.0000", entryFillPrice: "11.2200", entryFillAt: timeline[1].barTime });
    expect(timeline[1].order).toMatchObject({ role: "ENTRY", side: "BUY", orderType: "MARKETABLE_LIMIT", fillPrice: "11.2200" });
    expect(Number(timeline[1].cash)).toBeLessThan(Number(timeline[0].cash));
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

    const zeroVolumeBars = makeBars(1_779_000_000, [10]).map((bar) => ({ ...bar, volume: 0 }));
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
      intradayBars: makeBars(1_779_000_000, [10, 10.1, 999]),
    }, { analyze: analyze as never });

    expect(analyze.mock.calls[1][0].bars.map((bar: Bar) => bar.close)).toEqual([10, 10.1]);
  });
});

describe("point-in-time bar context", () => {
  it("exposes only bars up to and including the current completed decision bar", () => {
    const bars = makeBars(1_779_000_000, [10, 10.1, 10.2, 99]);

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
    const original = makeBars(1_779_000_000, [10, 10.1, 10.2, 10.3]);
    const mutatedFuture = makeBars(1_779_000_000, [10, 10.1, 10.2, 999]);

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
    const bars = makeBars(1_779_000_000, [10, 10.1, 10.2]);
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
      intradayBars: makeBars(1_779_000_000, [10, 10.1, 10.2]),
      decisionIndex: 1,
    });

    expect(rebuilt.visibleIntradayBars[0].close).toBe(10);
    expect(context.decisionBar.close).toBe(10.1);
  });

  it("excludes daily bars at or after the decision bar time", () => {
    const intraday = makeBars(1_779_000_000, [10, 10.1]);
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
      intradayBars: makeBars(1_779_000_000, [10, 10.1, 10.2]),
    });

    expect(contexts.map((context) => context.visibleIntradayBars.length)).toEqual([1, 2, 3]);
  });

  it("rejects an out-of-range decision index", () => {
    expect(() => buildPointInTimeBarContext({
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      intradayBars: makeBars(1_779_000_000, [10]),
      decisionIndex: 1,
    })).toThrow(RangeError);
  });
});
