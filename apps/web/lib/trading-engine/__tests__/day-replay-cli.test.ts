import { describe, expect, it, vi } from "vitest";
import {
  REPLAY_TRADING_DAY_USAGE,
  buildReplayBatchAggregate,
  buildReplayEfficiencyReport,
  filterBarsToTorontoSession,
  formatReplayTradingDayJson,
  formatReplayTradingDayPretty,
  parseReplayTradingDayCliArgs,
  resolveReplayProfile,
  runReplayTradingDayFromCli,
  type ReplayTradingDayCliResult,
} from "@/lib/trading-engine/day-replay-cli";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";
import type { Bar } from "@/lib/market-data/types";

function bar(time: string, close = 10): Bar {
  return {
    time: Math.floor(new Date(time).getTime() / 1000),
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 100_000,
  };
}

function sampleResult(overrides: Partial<ReplayTradingDayCliResult> = {}): ReplayTradingDayCliResult {
  return {
    run: {
      profile: { id: "DEFAULT_TSX_INTRADAY", versionId: DEFAULT_TRADING_PROFILE.profileVersionId, name: "Default TSX intraday paper profile" },
      symbol: "SHOP.TO",
      date: "2026-09-15",
      interval: "5m",
      initialBalance: "100000.0000",
      startedAt: "2026-09-15T21:00:00.000Z",
      completedAt: "2026-09-15T21:00:01.000Z",
    },
    timeline: [
      {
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
      },
      {
        index: 1,
        barTime: "2026-09-15T13:35:00.000Z",
        decision: "REJECT",
        close: 10.1,
        visibleBars: 2,
        positionState: "FLAT",
        reasons: ["Score is below the configured passing threshold"],
        scanner: null,
        setup: null,
        quality: null,
        order: null,
        trade: null,
        realizedPnl: "0.0000",
        unrealizedPnl: "0.0000",
        cash: "100000.0000",
        equity: "100000.0000",
      },
    ],
    trades: [],
    summary: {
      barsProcessed: 2,
      trades: 0,
      wins: 0,
      losses: 0,
      realizedPnl: "0.0000",
      unrealizedPnl: "0.0000",
      endingCash: "100000.0000",
      endingEquity: "100000.0000",
      maxDrawdown: "0.0000",
      rejectedEntries: 1,
      verdict: "INCONCLUSIVE_SAMPLE",
    },
    paeResearch: { status: "PROVISIONAL_OHLC_PROXY", variants: [] },
    report: {
      totalTrades: 0,
      wins: 0,
      losses: 0,
      realizedPnl: "0.0000",
      unrealizedPnl: "0.0000",
      maxDrawdown: "0.0000",
      maxAdverseExcursion: "0.0000",
      maxFavorableExcursion: "0.0000",
      rejectedEntriesByReason: { "Score is below the configured passing threshold": 1 },
      dominantBlockers: [
        { reason: "No setup is fully triggered", count: 1 },
        { reason: "Score is below the configured passing threshold", count: 1 },
      ],
      timeSpent: { waitingSeconds: 300, watchingSeconds: 0, holdingSeconds: 0 },
      verdict: "INCONCLUSIVE_SAMPLE",
    },
    ...overrides,
  };
}

describe("replay trading day CLI args", () => {
  it("parses canonical flags", () => {
    const parsed = parseReplayTradingDayCliArgs([
      "--profile=DEFAULT",
      "--symbol=SHOP.TO",
      "--date=2026-09-15",
      "--balance=100000",
      "--interval=5m",
      "--json",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: { profile: "DEFAULT", symbol: "SHOP.TO", date: "2026-09-15", balance: 100000, interval: "5m", json: true },
    });
  });

  it("parses batch and comparison flags", () => {
    const parsed = parseReplayTradingDayCliArgs([
      "--profile=DEFAULT",
      "--compareProfile=apps/web/trading-profile/v18.json",
      "--symbols=SHOP.TO, RY.TO",
      "--from=2026-09-15",
      "--to=2026-09-16",
      "--balance=100000",
    ]);

    expect(parsed).toMatchObject({
      kind: "args",
      args: {
        compareProfile: "apps/web/trading-profile/v18.json",
        symbols: ["SHOP.TO", "RY.TO"],
        from: "2026-09-15",
        to: "2026-09-16",
        balance: 100000,
      },
    });
  });

  it("reports help and invalid arguments", () => {
    expect(parseReplayTradingDayCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseReplayTradingDayCliArgs(["--symbol=SHOP.TO", "--date=2026-09-15"]).kind).toBe("error");
    expect(parseReplayTradingDayCliArgs(["--symbols=", "--date=2026-09-15", "--balance=100000"]).kind).toBe("error");
    expect(parseReplayTradingDayCliArgs(["--symbol=SHOP.TO", "--from=2026-09-16", "--to=2026-09-15", "--balance=100000"]).kind).toBe("error");
  });

  it("resolves the documented root-relative profile path from the web package cwd", () => {
    const profile = resolveReplayProfile("apps/web/trading-profile/v18.json", ".");

    expect(profile.profileVersionId).toBeTruthy();
  });

  it("lists the canonical usage flags", () => {
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--profile=DEFAULT|<path>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--compareProfile=DEFAULT|<path>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--symbol=<ticker>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--symbols=<a,b,c>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--date=<YYYY-MM-DD>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--from=<YYYY-MM-DD>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--to=<YYYY-MM-DD>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--balance=<cad>");
    expect(REPLAY_TRADING_DAY_USAGE).toContain("--json");
  });
});

describe("filterBarsToTorontoSession", () => {
  it("filters bars to the requested Toronto regular session", () => {
    const bars = [
      bar("2026-09-15T13:25:00.000Z", 9.9),
      bar("2026-09-15T13:30:00.000Z", 10),
      bar("2026-09-15T19:55:00.000Z", 10.2),
      bar("2026-09-15T20:00:00.000Z", 10.3),
    ];

    expect(filterBarsToTorontoSession(bars, "2026-09-15").map((b) => b.close)).toEqual([10, 10.2]);
  });
});

describe("runReplayTradingDayFromCli", () => {
  it("fetches bars, filters the session, and returns a replay result", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d"
        ? [bar("2026-09-14T20:00:00.000Z", 9.8)]
        : [
          bar("2026-09-15T13:25:00.000Z", 9.9),
          bar("2026-09-15T13:30:00.000Z", 10),
          bar("2026-09-15T13:35:00.000Z", 10.05),
          bar("2026-09-15T13:40:00.000Z", 10.1),
        ],
      meta: { symbol: "SHOP.TO" },
    }));

    const result = await runReplayTradingDayFromCli({
      profile: "DEFAULT",
      symbol: "SHOP.TO",
      date: "2026-09-15",
      balance: 100000,
      interval: "5m",
      json: false,
      help: false,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-15T21:00:00.000Z"),
    });

    expect(getBars).toHaveBeenCalledWith("SHOP.TO", "5m", "60d");
    expect(getBars).toHaveBeenCalledWith("SHOP.TO", "1d", "1y");
    expect(result).not.toHaveProperty("outcome");
    expect((result as ReplayTradingDayCliResult).run).toMatchObject({ symbol: "SHOP.TO", date: "2026-09-15", interval: "5m" });
    expect((result as ReplayTradingDayCliResult).summary.barsProcessed).toBe(3);
    expect((result as ReplayTradingDayCliResult).paeResearch).toMatchObject({
      status: "INELIGIBLE_UNIVERSE",
      reason: "PAE_UNIVERSE_REQUIRES_20_PRIOR_DAILY_BARS",
      variants: [{ variant: "R/IMMEDIATE", state: "INELIGIBLE" }, { variant: "R/DELAYED", state: "INELIGIBLE" }, { variant: "B/IMMEDIATE", state: "INELIGIBLE" }, { variant: "B/DELAYED", state: "INELIGIBLE" }],
    });
  });

  it("rejects incomplete sessions", async () => {
    const result = await runReplayTradingDayFromCli({
      profile: "DEFAULT",
      symbol: "SHOP.TO",
      date: "2026-09-15",
      balance: 100000,
      interval: "5m",
      json: false,
      help: false,
    }, {
      marketDataService: { getBars: vi.fn() },
      now: new Date("2026-09-15T19:00:00.000Z"),
    });

    expect(result).toMatchObject({ outcome: "ERROR", message: expect.stringContaining("completed session") });
  });

  it("runs multi-symbol and multi-day batches", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d"
        ? [bar("2026-09-14T20:00:00.000Z", 9.8), bar("2026-09-15T20:00:00.000Z", 10.1)]
        : [
          bar("2026-09-15T13:30:00.000Z", 10),
          bar("2026-09-15T13:35:00.000Z", 10.05),
          bar("2026-09-16T13:30:00.000Z", 10.1),
          bar("2026-09-16T13:35:00.000Z", 10.15),
        ],
      meta: null,
    }));

    const result = await runReplayTradingDayFromCli({
      profile: "DEFAULT",
      symbols: ["SHOP.TO", "RY.TO"],
      from: "2026-09-15",
      to: "2026-09-16",
      balance: 100000,
      interval: "5m",
      json: false,
      help: false,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-16T21:00:00.000Z"),
    });

    expect(result).toMatchObject({ mode: "batch" });
    if (!("mode" in result)) throw new Error("Expected batch result");
    expect(result.baseline.runs).toHaveLength(4);
    expect(result.baseline.aggregate).toMatchObject({ totalRuns: 4, symbols: ["RY.TO", "SHOP.TO"], dates: ["2026-09-15", "2026-09-16"] });
    expect(getBars).toHaveBeenCalledTimes(4);
  });

  it("runs profile comparison on the same symbols and dates", async () => {
    const getBars = vi.fn(async (_symbol: string, interval: string) => ({
      bars: interval === "1d"
        ? [bar("2026-09-14T20:00:00.000Z", 9.8)]
        : [bar("2026-09-15T13:30:00.000Z", 10), bar("2026-09-15T13:35:00.000Z", 10.05)],
      meta: null,
    }));

    const result = await runReplayTradingDayFromCli({
      profile: "DEFAULT",
      compareProfile: "DEFAULT",
      symbol: "SHOP.TO",
      date: "2026-09-15",
      balance: 100000,
      interval: "5m",
      json: false,
      help: false,
    }, {
      marketDataService: { getBars },
      now: new Date("2026-09-15T21:00:00.000Z"),
    });

    expect(result).toMatchObject({ mode: "comparison" });
    if (!("mode" in result)) throw new Error("Expected comparison result");
    expect(result.baseline.runs).toHaveLength(1);
    expect(result.candidate?.runs).toHaveLength(1);
    expect(result.deltas).toMatchObject({ totalTrades: 0, wins: 0, losses: 0 });
    expect(getBars).toHaveBeenCalledTimes(2);
  });
});

describe("replay efficiency report formatting", () => {
  it("aggregates rejected reasons, blockers, time spent, and verdict", () => {
    const result = sampleResult();
    const report = buildReplayEfficiencyReport(result.timeline, result.trades, "5m");

    expect(report).toMatchObject({
      totalTrades: 0,
      rejectedEntriesByReason: { "Score is below the configured passing threshold": 1 },
      timeSpent: { waitingSeconds: 300, holdingSeconds: 0 },
      verdict: "INCONCLUSIVE_SAMPLE",
    });
    expect(report.dominantBlockers[0].count).toBe(1);
  });

  it("aggregates batch metrics across runs", () => {
    const first = sampleResult();
    const second = sampleResult({
      run: { ...sampleResult().run, symbol: "RY.TO", date: "2026-09-16" },
      report: {
        ...sampleResult().report,
        totalTrades: 1,
        wins: 1,
        realizedPnl: "25.0000",
        maxFavorableExcursion: "30.0000",
        verdict: "GOOD_DAY",
      },
    });

    const aggregate = buildReplayBatchAggregate([first, second]);

    expect(aggregate).toMatchObject({
      totalRuns: 2,
      symbols: ["RY.TO", "SHOP.TO"],
      dates: ["2026-09-15", "2026-09-16"],
      totalTrades: 1,
      wins: 1,
      realizedPnl: "25.0000",
      verdicts: { GOOD_DAY: 1, BAD_DAY: 0, INCONCLUSIVE_SAMPLE: 1 },
    });
  });

  it("renders readable text and parseable JSON", () => {
    const result = sampleResult();
    const pretty = formatReplayTradingDayPretty(result);
    const json = formatReplayTradingDayJson(result);

    expect(pretty).toContain("Trading day replay — SHOP.TO 2026-09-15 (5m)");
    expect(pretty).toContain("PAE v1.2 research (PROVISIONAL_OHLC_PROXY)");
    expect(pretty).toContain("No trades opened — dominant blockers");
    expect(pretty).toContain("Rejected entries by reason");
    expect(JSON.parse(json).run.symbol).toBe("SHOP.TO");
  });

  it("renders batch comparison text and JSON", () => {
    const baselineRun = sampleResult();
    const candidateRun = sampleResult({
      report: { ...sampleResult().report, realizedPnl: "10.0000", verdict: "GOOD_DAY" },
    });
    const baseline = {
      profile: { ref: "DEFAULT", id: "DEFAULT_TSX_INTRADAY", versionId: DEFAULT_TRADING_PROFILE.profileVersionId, name: "Default TSX intraday paper profile" },
      runs: [baselineRun],
      aggregate: buildReplayBatchAggregate([baselineRun]),
    };
    const candidate = {
      profile: { ref: "DEFAULT", id: "DEFAULT_TSX_INTRADAY", versionId: DEFAULT_TRADING_PROFILE.profileVersionId, name: "Default TSX intraday paper profile" },
      runs: [candidateRun],
      aggregate: buildReplayBatchAggregate([candidateRun]),
    };
    const result = {
      mode: "comparison" as const,
      requested: { symbols: ["SHOP.TO"], dates: ["2026-09-15"], interval: "5m" as const, initialBalance: "100000.0000" },
      baseline,
      candidate,
      deltas: { realizedPnl: "10.0000", totalTrades: 0, wins: 0, losses: 0 },
      errors: [],
    };

    expect(formatReplayTradingDayPretty(result)).toContain("Candidate delta vs baseline");
    expect(JSON.parse(formatReplayTradingDayJson(result)).mode).toBe("comparison");
  });
});
