import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE, ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "../trading-profile";
import {
  CHART_SIGNAL_REPLAY_DAILY_RANGE,
  CHART_SIGNAL_REPLAY_INTRADAY_RANGE,
  CHART_SIGNAL_REPLAY_INTERVAL,
  CHART_SIGNAL_REPLAY_WARMUP_DAYS,
  buildChartSignalDayReplay,
  formatChartSignalReplayJson,
  getChartSignalReplayDates,
  parseChartSignalReplayCliArgs,
  resolveChartSignalReplayProfile,
  formatChartSignalReplayPretty,
  runChartSignalReplayFromCli,
} from "../chart-signal-day-replay";
import { type TradeCandidateSignal } from "../trade-candidate-markers";
import * as riskEvaluation from "../risk-evaluation";
import * as chartSignalEntry from "../chart-signal-entry";

const sessionOpenSeconds = Date.parse("2026-09-15T13:30:00.000Z") / 1000;

function bar(index: number, overrides: Partial<Bar> = {}): Bar {
  const close = 10 + index * 0.02;
  return {
    time: sessionOpenSeconds + index * 120,
    open: close - 0.03,
    high: close + 0.05,
    low: close - 0.08,
    close,
    volume: 150_000,
    ...overrides,
  };
}

function bars(count: number): Bar[] {
  return Array.from({ length: count }, (_, index) => bar(index));
}

function dailyBars(count = 30): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: sessionOpenSeconds - (count - index) * 86_400,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume: 1_000_000,
  }));
}

function signalForLatest(inputBars: Bar[]): TradeCandidateSignal {
  const latest = inputBars.at(-1);
  if (!latest) throw new Error("missing latest bar");
  return {
    id: "liquidity_sweep_displacement_bullish",
    direction: "in",
    time: latest.time,
    barIndex: inputBars.length - 1,
    strength: "strong",
    confidence: 85,
    reasons: ["Replay momentum breakout"],
    evidence: { close: latest.close, low: latest.close - 0.20 },
  };
}

describe("parseChartSignalReplayCliArgs", () => {
  it("keeps intraday warm-up within Yahoo's 60-day retention window", () => {
    expect(CHART_SIGNAL_REPLAY_WARMUP_DAYS).toBe(28);
  });

  it("resolves the built-in v3 TSX momentum profile by name", () => {
    expect(resolveChartSignalReplayProfile("ROSS_CAMERON_TSX_MOMENTUM")).toEqual(ROSS_CAMERON_TSX_MOMENTUM_PROFILE);
  });
  it("parses canonical chart-signal replay args", () => {
    const parsed = parseChartSignalReplayCliArgs([
      "--profile=DEFAULT",
      "--symbol=SHOP.TO",
      "--date=2026-09-15",
      "--balance=100000",
      "--json",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: {
        profile: "DEFAULT",
        symbol: ["SHOP.TO"],
        date: "2026-09-15",
        balance: 100000,
        json: true,
      },
    });
  });

  it("parses comma-separated and repeated symbols", () => {
    const parsed = parseChartSignalReplayCliArgs([
      "--profile=DEFAULT",
      "--symbol=shop.to, bb.to",
      "--symbol=SHOP.TO",
      "--symbol=RY.TO",
      "--date=2026-09-15",
      "--balance=100000",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: { symbol: ["SHOP.TO", "BB.TO", "RY.TO"] },
    });
  });

  it("parses inclusive date ranges", () => {
    const parsed = parseChartSignalReplayCliArgs([
      "--profile=DEFAULT",
      "--symbol=SHOP.TO",
      "--dateFrom=2026-09-15",
      "--dateTo=2026-09-17",
      "--balance=100000",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: { dateFrom: "2026-09-15", dateTo: "2026-09-17" },
    });
    if (parsed.kind !== "args") return;
    expect(getChartSignalReplayDates(parsed.args)).toEqual(["2026-09-15", "2026-09-16", "2026-09-17"]);
  });

  it("reports help and invalid arguments", () => {
    expect(parseChartSignalReplayCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--date=2026-09-15"]).kind).toBe("error");
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--date=2026-09-15", "--dateFrom=2026-09-15", "--dateTo=2026-09-16", "--balance=100000"]).kind).toBe("error");
    expect(parseChartSignalReplayCliArgs(["--symbol=SHOP.TO", "--dateFrom=2026-09-17", "--dateTo=2026-09-15", "--balance=100000"]).kind).toBe("error");
  });
});

describe("buildChartSignalDayReplay", () => {
  it("fails closed for the v3 profile until 12 prior bars exist in the current session", () => {
    const result = buildChartSignalDayReplay({
      profile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: bars(8),
      dailyBars: dailyBars(),
      detectSignals: (inputBars) => [signalForLatest(inputBars)],
    });

    expect(result.timeline.at(-1)?.volumeSurge).toMatchObject({
      status: "UNAVAILABLE",
      reasonCode: "INTRADAY_VOLUME_SURGE_HISTORY_INCOMPLETE",
      sampleCount: 7,
      requiredBars: 12,
    });
    expect(result.timeline.at(-1)).toMatchObject({ decision: "REJECT", reasons: expect.arrayContaining(["INTRADAY_VOLUME_SURGE_HISTORY_INCOMPLETE"]) });
  });

  it("computes v3 volume surge from the prior 12 completed bars in the current session", () => {
    const intradayBars = bars(36);
    intradayBars[35] = { ...intradayBars[35], volume: 700_000 };
    const result = buildChartSignalDayReplay({
      profile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars,
      dailyBars: dailyBars(),
      detectSignals: (inputBars) => [signalForLatest(inputBars)],
    });

    expect(result.run.validationScope).toBe("MOMENTUM_PRICE_ACTION_AND_VOLUME_SURGE_ONLY");
    expect(result.run.validationLimitations).toEqual(expect.arrayContaining([
      "HISTORICAL_NEWS_AND_FLOAT_EVIDENCE_REQUIRED_REPLAY_FAILS_CLOSED",
      "HISTORICAL_BID_ASK_QUOTES_UNAVAILABLE_REPLAY_FAILS_CLOSED",
      "MOMENTUM_PROFIT_LOCK_AND_SPIKE_EXITS_NOT_MODELED_WITH_BAR_DATA",
      "OBSERVED_HISTORICAL_SPREADS_NOT_AVAILABLE_COSTS_USE_PROFILE_LIMITS",
      "MARKET_REGIME_NOT_CLASSIFIED_WITHOUT_BENCHMARK_HISTORY",
      "CROSS_SYMBOL_POSITION_LIMIT_AND_SIGNAL_RANKING_NOT_MODELED",
    ]));
    expect(result.timeline.at(-1)?.volumeSurge).toMatchObject({ status: "CONFIRMED", sampleCount: 12, medianVolume: 150_000, relativeVolume: expect.closeTo(700_000 / 150_000) });
    expect(result.timeline.at(-1)?.momentumEvidence).toMatchObject({ lane: "BLOCKED", reasonCode: "NEWS_UNAVAILABLE" });
    expect(result.timeline.at(-1)?.reasons).toContain("MOMENTUM_PROVIDER_EVIDENCE_BLOCKED");
  });

  it("uses direct chart signals to create a replay trade without rules analysis", () => {
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: bars(36),
      dailyBars: dailyBars(),
      startedAt: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect(result.run.mode).toBe("chart-signal");
    expect(result.run.interval).toBe(CHART_SIGNAL_REPLAY_INTERVAL);
    expect(result.summary.trades).toBeGreaterThan(0);
    expect(result.timeline.some((row) => row.decision === "ENTER")).toBe(true);
    expect(result.timeline.find((row) => row.decision === "ENTER")?.signal).toMatchObject({
      id: "liquidity_sweep_displacement_bullish",
      direction: "in",
    });
    expect(result.timeline.find((row) => row.decision === "ENTER")?.allocationPreview).toMatchObject({
      outcome: "APPROVED",
      buyingPowerRequired: expect.any(String),
    });
    const openTrade = result.trades[0];
    expect(Number(openTrade.entryPrice)).toBeGreaterThan(Number(openTrade.grossEntryPrice));
    expect(Number(openTrade.costs.spread)).toBeGreaterThan(0);
    expect(openTrade.learning).toMatchObject({
      pattern: "liquidity_sweep_displacement_bullish",
      marketRegime: "UNCLASSIFIED",
      quoteAgeMs: null,
      capBinding: "UNAVAILABLE",
    });
    expect(result.summary.studies.blockedOutcomes).toEqual(expect.objectContaining({
      evaluated: expect.any(Number),
      wouldWin: expect.any(Number),
      wouldLose: expect.any(Number),
      unresolved: expect.any(Number),
      ambiguityResolvedStopFirst: expect.any(Number),
    }));
    expect(result.run.costModel).toMatchObject({ assumption: "PROFILE_SPREAD_CAP_AND_MAX_SLIPPAGE_EACH_SIDE" });
    expect(Number(result.summary.unrealizedPnl)).toBeLessThan(0);
    expect(formatChartSignalReplayJson(result)).toContain('"mode": "chart-signal"');
    expect(formatChartSignalReplayPretty(result)).toContain("2026-09-15 09:30:00 EDT");
    expect(formatChartSignalReplayPretty(result)).not.toContain("2026-09-15T13:30:00");
  });

  it.each([
    ["missing", undefined, "DAILY_HISTORY_UNAVAILABLE"],
    ["insufficient", dailyBars(19), "INSUFFICIENT_DAILY_BARS"],
    ["insufficient with current and future volume", [
      ...dailyBars(19),
      ...[0, 1].map((day) => ({ ...dailyBars(1)[0], time: sessionOpenSeconds + day * 86_400, volume: 100_000_000 })),
    ], "INSUFFICIENT_DAILY_BARS"],
  ])("rejects %s daily history before replay allocation", (_label, history, reason) => {
    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE, symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000.0000",
      intradayBars: bars(30), dailyBars: history, detectSignals: (inputBars) => [signalForLatest(inputBars)],
    });

    expect(result.summary.trades).toBe(0);
    expect(result.timeline.at(-1)).toMatchObject({ decision: "REJECT", reasons: expect.arrayContaining([reason]), allocationPreview: null });
  });

  it("does not let current or future high-volume daily bars rescue low prior-day liquidity", () => {
    const prior = dailyBars(20).map((item) => ({ ...item, volume: 400_000 }));
    const history = [...prior, ...[0, 1].map((day) => ({ ...prior[0], time: sessionOpenSeconds + day * 86_400, close: 11, volume: 100_000_000 }))];
    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE, symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000.0000",
      intradayBars: bars(30), dailyBars: history, detectSignals: (inputBars) => [signalForLatest(inputBars)],
    });

    expect(result.summary.trades).toBe(0);
    expect(result.timeline.at(-1)).toMatchObject({ decision: "REJECT", reasons: expect.arrayContaining(["LIQUIDITY_BELOW_DOLLAR_VOLUME"]), quality: {
      factors: expect.arrayContaining([expect.objectContaining({ name: "liquidity", evidence: expect.objectContaining({
        historyCount: 22, completedHistoryCount: 20, requiredCount: 20, windowCount: 20, advShares: 400_000, medianDollarVolumeCad: 4_000_000,
      }) })]),
    } });
  });

  it.each(["unordered", "invalid future bar"])("preserves %s raw daily input for quality rejection", (kind) => {
    const history = dailyBars();
    if (kind === "unordered") history.reverse();
    else history.push({ ...history[0], time: sessionOpenSeconds + 86_400, high: 1 });
    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE, symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000.0000",
      intradayBars: bars(30), dailyBars: history, detectSignals: (inputBars) => [signalForLatest(inputBars)],
    });

    expect(result.summary.trades).toBe(0);
    expect(result.timeline.at(-1)).toMatchObject({ decision: "REJECT", reasons: expect.arrayContaining(["DAILY_BARS_INVALID"]) });
  });

  it("uses the profile history override and completed-bar ADV for replay quality and sizing", () => {
    const profile = { ...DEFAULT_TRADING_PROFILE, mandate: { ...DEFAULT_TRADING_PROFILE.mandate, requiredDailyBars: 5 } };
    const prior = dailyBars(30).map((item, index) => ({ ...item, volume: index < 25 ? 2_000_000 : 1_000_000 }));
    const history = [...prior, { ...prior[0], time: sessionOpenSeconds, close: 11, volume: 100_000_000 }];
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    const qualitySpy = vi.spyOn(chartSignalEntry, "evaluateChartSignalQuality");
    try {
      const result = buildChartSignalDayReplay({
        profile, symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000.0000",
        intradayBars: bars(30), dailyBars: history, detectSignals: (inputBars) => [signalForLatest(inputBars)],
      });

      expect(result.timeline.at(-1)).toMatchObject({ decision: "ENTER", quality: {
        factors: expect.arrayContaining([expect.objectContaining({ name: "liquidity", evidence: expect.objectContaining({
          historyCount: 31, completedHistoryCount: 30, requiredCount: 5, windowCount: 5, advShares: 1_000_000, medianDollarVolumeCad: 10_000_000,
        }) })]),
      } });
      expect(riskSpy).toHaveBeenCalledWith(expect.objectContaining({ liquidity: { averageDailyVolumeShares: 1_000_000 } }));
      expect(qualitySpy).toHaveBeenCalledWith(expect.objectContaining({ quote: expect.objectContaining({ previousClose: 10 }), dailyBars: history }));
    } finally {
      riskSpy.mockRestore();
      qualitySpy.mockRestore();
    }
  });

  it("rejects synthetic missing spread when the profile disallows it in PAPER", () => {
    const result = buildChartSignalDayReplay({
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        dataQuality: { ...DEFAULT_TRADING_PROFILE.dataQuality, allowMissingSpreadInSandbox: false },
      },
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: bars(36),
      dailyBars: dailyBars(),
      detectSignals: (inputBars) => [signalForLatest(inputBars)],
    });

    expect(result.summary.trades).toBe(0);
    expect(result.timeline.some((row) => row.decision === "ENTER")).toBe(false);
    expect(result.timeline.at(-1)).toMatchObject({
      decision: "REJECT",
      reasons: expect.arrayContaining(["SPREAD_UNAVAILABLE"]),
      quality: { passed: false, rejectedReasons: expect.arrayContaining(["SPREAD_UNAVAILABLE"]) },
    });
  });

  it.each(["2m", "5m"] as const)("uses the %s candle close for quote, approval, and execution timestamps", (entryInterval) => {
    const intervalSeconds = entryInterval === "2m" ? 120 : 300;
    const inputBars = bars(36).map((item, index) => ({ ...item, time: sessionOpenSeconds + index * intervalSeconds }));
    const result = buildChartSignalDayReplay({
      profile: { ...DEFAULT_TRADING_PROFILE, autonomous: { ...DEFAULT_TRADING_PROFILE.autonomous, entryInterval }, dataQuality: { ...DEFAULT_TRADING_PROFILE.dataQuality, maxQuoteAgeMs: 60_000 } },
      symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000", intradayBars: inputBars, dailyBars: dailyBars(),
      detectSignals: (candidateBars) => [signalForLatest(candidateBars)],
    });
    const entry = result.timeline.find((row) => row.decision === "ENTER");
    expect(result.run.interval).toBe(entryInterval);
    expect(entry).toBeDefined();
    expect(entry?.quality).toMatchObject({ passed: true, marketData: { evidence: { quoteAgeMs: 0, barAgeMs: intervalSeconds * 1000 } } });
    expect(entry?.trade?.entryAt).toBe(new Date((inputBars[35].time + intervalSeconds) * 1000).toISOString());
  });

  it("uses pre-session bars as detector warm-up without replaying them as session bars", () => {
    const warmupBars = Array.from({ length: 10 }, (_, index) => bar(index - 10));
    const sessionBars = bars(30);
    const inputBars = [...warmupBars, ...sessionBars];
    const signalBar = sessionBars[2];
    const detectSignals = vi.fn((candidateBars: Bar[]) => {
      expect(candidateBars).toHaveLength(40);
      return signalBar ? [{
        ...signalForLatest(candidateBars),
        time: signalBar.time,
        barIndex: candidateBars.findIndex((candidate) => candidate.time === signalBar.time),
      }] : [];
    });

    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: inputBars,
      dailyBars: dailyBars(),
      detectSignals,
    });

    expect(detectSignals).toHaveBeenCalledTimes(1);
    expect(result.timeline).toHaveLength(sessionBars.length);
    expect(result.timeline[0]?.barTime).toBe(new Date(sessionOpenSeconds * 1000).toISOString());
    expect(result.timeline[2]?.signal).toMatchObject({
      time: signalBar?.time,
      direction: "in",
    });
  });

  it("uses the full-session chart signal stream instead of prefix-only signals", () => {
    const inputBars = bars(36);
    const detectSignals = vi.fn((candidateBars: Bar[]) => {
      const latest = candidateBars.at(-1);
      if (!latest) return [];
      if (candidateBars.length === inputBars.length) return [signalForLatest(candidateBars)];
      return [{ ...signalForLatest(candidateBars), time: latest.time, barIndex: candidateBars.length - 1 }];
    });

    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: inputBars,
      dailyBars: dailyBars(),
      startedAt: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect(detectSignals).toHaveBeenCalledTimes(1);
    expect(result.timeline.find((row) => row.decision === "ENTER")?.index).toBe(35);
  });


  it("rejects excessive stop ATR distance rather than shrinking the proposed stop", () => {
    const inputBars = bars(36);
    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE, symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000",
      intradayBars: inputBars, dailyBars: dailyBars(),
      detectSignals: (candidateBars) => [{ ...signalForLatest(candidateBars), evidence: { low: candidateBars.at(-1)!.close - 0.35 } }],
    });
    expect(result.timeline.some((row) => row.decision === "ENTER")).toBe(false);
    expect(result.timeline.at(-1)?.reasons).toContain("STOP_DISTANCE_ABOVE_MAX_ATR");
    expect(result.timeline.at(-1)?.quality).toMatchObject({ factors: expect.arrayContaining([expect.objectContaining({ name: "planPrices", evidence: expect.objectContaining({ riskDistance: expect.closeTo(0.35) }) })]) });
  });

  it("rejects a signal with only fourteen completed bars", () => {
    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE, symbol: "SHOP.TO", date: "2026-09-15", initialBalance: "100000",
      intradayBars: bars(14), dailyBars: dailyBars(), detectSignals: (candidateBars) => [signalForLatest(candidateBars)],
    });
    expect(result.timeline.at(-1)?.reasons).toEqual(expect.arrayContaining(["ATR_UNAVAILABLE", "INSUFFICIENT_BARS"]));
    expect(result.timeline.some((row) => row.decision === "ENTER")).toBe(false);
  });

  it("widens evidence stops to the profile minimum ATR distance", () => {
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [{
      ...signalForLatest(inputBars),
      evidence: { low: inputBars.at(-1)!.close - 0.01 },
    }] : []);

    const result = buildChartSignalDayReplay({
      profile: DEFAULT_TRADING_PROFILE,
      symbol: "SHOP.TO",
      date: "2026-09-15",
      initialBalance: "100000.0000",
      intradayBars: bars(36),
      dailyBars: dailyBars(),
      startedAt: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    const entry = result.timeline.find((row) => row.decision === "ENTER")?.trade;
    expect(entry).toBeTruthy();
    if (!entry) return;
    expect(Number(entry.entryPrice) - Number(entry.stopPrice)).toBeGreaterThan(0.05);
  });
});

describe("runChartSignalReplayFromCli", () => {
  it("rejects multiple symbols when replaying v3 until portfolio-level position selection exists", async () => {
    const getBars = vi.fn(async () => ({ bars: [], meta: null }));
    const result = await runChartSignalReplayFromCli({
      profile: "ROSS_CAMERON_TSX_MOMENTUM",
      symbol: ["SHOP.TO", "BB.TO"],
      date: "2026-09-15",
      balance: 100000,
      json: true,
      help: false,
      vetoSameBarOutSignal: true,
    }, { marketDataService: { getBars } });

    expect(result).toMatchObject({ outcome: "ERROR", message: expect.stringContaining("one .TO symbol per replay") });
    expect(getBars).not.toHaveBeenCalled();
  });

  it("rejects non-TSX symbols when replaying the v3 momentum profile", async () => {
    const getBars = vi.fn(async () => ({ bars: [], meta: null }));
    const result = await runChartSignalReplayFromCli({
      profile: "ROSS_CAMERON_TSX_MOMENTUM",
      symbol: ["AAPL"],
      date: "2026-09-15",
      balance: 100000,
      json: true,
      help: false,
      vetoSameBarOutSignal: true,
    }, { marketDataService: { getBars } });

    expect(result).toMatchObject({ outcome: "ERROR", message: expect.stringContaining(".TO symbols") });
    expect(getBars).not.toHaveBeenCalled();
  });

  it("fetches entry-interval replay bars with a recent-session range and daily liquidity bars", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: ["SHOP.TO"],
      date: "2026-09-15",
      balance: 100000,
      json: true,
      help: false,
      vetoSameBarOutSignal: true,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect("outcome" in result).toBe(false);
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", "1d", CHART_SIGNAL_REPLAY_DAILY_RANGE);
  });

  it("returns a batch result for multiple symbols", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: ["SHOP.TO", "BB.TO"],
      date: "2026-09-15",
      balance: 100000,
      json: false,
      help: false,
      vetoSameBarOutSignal: true,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-16T00:00:00.000Z"),
      detectSignals,
    });

    expect("outcome" in result).toBe(false);
    if ("outcome" in result) return;
    expect(result.run.mode).toBe("chart-signal-batch");
    if (!("results" in result)) return;
    expect(result.run.symbols).toEqual(["SHOP.TO", "BB.TO"]);
    expect(result.results.map((item) => item.run.symbol)).toEqual(["SHOP.TO", "BB.TO"]);
    expect(result.errors).toEqual([]);
    expect(result.summary).toMatchObject({ symbols: 2, succeeded: 2, failed: 0 });
    const expectedAccountEndingEquity = 100000 + Number(result.summary.realizedPnl) + Number(result.summary.unrealizedPnl);
    expect(Number(result.summary.endingEquity)).toBeCloseTo(expectedAccountEndingEquity, 4);
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
    expect(getBars).toHaveBeenCalledWith("BB.TO", CHART_SIGNAL_REPLAY_INTERVAL, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
    const pretty = formatChartSignalReplayPretty(result);
    expect(pretty).toContain("Chart-signal day replay batch");
    expect(pretty).toContain("Initial equity: $100000.0000");
    expect(pretty).not.toContain("per symbol");
    expect(pretty).toContain("Symbol summary");
    expect(pretty).toContain("Standalone ending");
    expect(pretty).toContain("Trades (2)");
    expect(pretty).toContain("SHOP.TO entry=");
    expect(pretty).toContain("BB.TO entry=");
    expect(pretty).not.toContain("Timeline");
  });

  it("returns a grouped date-range result and carries ending equity forward", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d" ? dailyBars() : bars(36),
      meta: null,
    }));
    const getBarsForPeriod = vi.fn(async (_symbol: string, _interval: string, period1: number) => ({
      bars: bars(36).map((item) => ({ ...item, time: item.time + (period1 - sessionOpenSeconds + 13.5 * 60 * 60) })),
      meta: null,
    }));
    const detectSignals = vi.fn((inputBars: Bar[]) => inputBars.length >= 30 ? [signalForLatest(inputBars)] : []);

    const result = await runChartSignalReplayFromCli({
      profile: "DEFAULT",
      symbol: ["SHOP.TO"],
      dateFrom: "2026-09-15",
      dateTo: "2026-09-16",
      balance: 100000,
      json: false,
      help: false,
      vetoSameBarOutSignal: true,
    }, {
      marketDataService: { getBars, getBarsForPeriod },
      now: new Date("2026-09-17T00:00:00.000Z"),
      detectSignals,
    });

    expect("outcome" in result).toBe(false);
    if ("outcome" in result) return;
    expect(result.run.mode).toBe("chart-signal-date-range");
    if (!("days" in result)) return;
    expect(result.run.dates).toEqual(["2026-09-15", "2026-09-16"]);
    expect(getBarsForPeriod).toHaveBeenCalledTimes(2);
    const warmupSeconds = CHART_SIGNAL_REPLAY_WARMUP_DAYS * 24 * 60 * 60;
    expect(getBarsForPeriod).toHaveBeenNthCalledWith(1, "SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, 1789430400 - warmupSeconds, 1789516800);
    expect(getBarsForPeriod).toHaveBeenNthCalledWith(2, "SHOP.TO", CHART_SIGNAL_REPLAY_INTERVAL, 1789516800 - warmupSeconds, 1789603200);
    expect(result.days).toHaveLength(2);
    expect(result.days[1].initialBalance).toBe(result.days[0].endingEquity);
    expect(result.summary.endingEquity).toBe(result.days[1].endingEquity);
    const pretty = formatChartSignalReplayPretty(result);
    expect(pretty).toContain("Chart-signal day replay range");
    expect(pretty).toContain("Date summary");
    expect(pretty).toContain("Date 2026-09-15");
    expect(pretty).toContain("Date 2026-09-16");
    expect(pretty).not.toContain("Timeline");
  });

  it("returns an error instead of silently falling back when a profile file is invalid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chart-signal-profile-"));
    try {
      const profilePath = join(dir, "invalid-profile.json");
      writeFileSync(profilePath, JSON.stringify({
        profile: {
          ...DEFAULT_TRADING_PROFILE,
          risk: {
            ...DEFAULT_TRADING_PROFILE.risk,
            riskPerTradePct: 2,
            maxOpenRiskPct: 1.5,
          },
        },
      }));

      const result = await runChartSignalReplayFromCli({
        profile: profilePath,
        symbol: ["SHOP.TO"],
        date: "2026-09-15",
        balance: 100000,
        json: true,
        help: false,
        vetoSameBarOutSignal: true,
      }, {
        marketDataService: { getBars: vi.fn() },
      });

      expect(result).toMatchObject({ outcome: "ERROR" });
      if (!("outcome" in result)) return;
      expect(result.message).toContain("riskPerTradePct");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
