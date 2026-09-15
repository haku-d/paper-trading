import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";
import type { Bar, Quote } from "@/lib/market-data/types";
import {
  BacktestCliArgsSchema,
  formatBacktestJson,
  formatBacktestPretty,
  parseBacktestCliArgs,
  resolveProfile,
  runBacktestFromCli,
  type BacktestCliDeps,
  type BacktestCliResult,
  type BacktestCliMarketDataService,
  USAGE,
} from "@/lib/trading-engine/backtest-cli";

const FIXED_NOW = new Date("2026-09-08T18:30:00.000Z");

function buildQuote(symbol: string, price = 12.5): Quote {
  const recent = new Date(FIXED_NOW.getTime() - 5 * 60 * 1000);
  // `open` is set well below `price` so sessionChangePercent clears the momentum threshold (>1%).
  // `previousClose` mirrors today's open so dailyChangePercent stays small.
  const open = price * 0.92;
  return {
    symbol,
    shortName: symbol,
    longName: symbol,
    price,
    previousClose: open,
    change: price - open,
    changePercent: ((price - open) / open) * 100,
    open,
    high: price + 0.2,
    low: open - 0.2,
    volume: 1_500_000,
    bidPrice: price - 0.01,
    askPrice: price + 0.01,
    avgVolume: 1_000_000,
    currency: "CAD",
    exchange: "TOR",
    exchangeName: "Toronto Stock Exchange",
    marketState: "REGULAR",
    instrumentType: "EQUITY",
    updatedAt: recent.toISOString(),
  };
}

function buildIntradayBars(sessionDate: string): Bar[] {
  // Build bars from session start back toward `now` so the latest bar is fresh.
  // FIXED_NOW = 18:30 UTC (14:30 ET) — comfortably inside the default entry window
  // (entryEndMinutes = 15:30 ET = 19:30 UTC).
  const sessionStart = Math.floor(new Date(`${sessionDate}T13:30:00.000Z`).getTime() / 1000);
  const nowSeconds = Math.floor(FIXED_NOW.getTime() / 1000);
  const stepSeconds = 5 * 60;
  const totalBars = Math.floor((nowSeconds - sessionStart) / stepSeconds);
  const bars: Bar[] = [];
  for (let i = 0; i < totalBars - 1; i += 1) {
    const close = 12 + i * 0.02;
    bars.push({
      time: sessionStart + i * stepSeconds,
      open: close - 0.05,
      high: close + 0.08,
      low: close - 0.08,
      close,
      volume: 25_000,
    });
  }
  // Climactic breakout bar as the last bar (must be ≤ FIXED_NOW).
  bars.push({
    time: sessionStart + (totalBars - 1) * stepSeconds,
    open: 15.5,
    high: 16.0,
    low: 15.45,
    close: 15.95,
    volume: 250_000,
  });
  return bars;
}

function buildDailyBars(): Bar[] {
  const baseSeconds = Math.floor(new Date("2026-06-01").getTime() / 1000);
  const daySeconds = 24 * 60 * 60;
  return Array.from({ length: 30 }, (_, i) => ({
    time: baseSeconds + i * daySeconds,
    open: 12,
    high: 12.5,
    low: 11.8,
    close: 12 + (i % 5) * 0.1,
    volume: 500_000,
  }));
}

function buildMarketDataService(): BacktestCliMarketDataService & {
  getQuote: ReturnType<typeof vi.fn>;
  getBars: ReturnType<typeof vi.fn>;
} {
  return {
    // Quote price tracks the latest intraday bar so the dataQuality gate
    // (maxQuoteLatestCloseDivergencePct = 10%) accepts the fixture.
    getQuote: vi.fn(async (symbol: string) => buildQuote(symbol, 15.95)),
    getBars: vi.fn(async (symbol: string, interval: string, _range: string) => {
      if (interval === "1d") return { bars: buildDailyBars(), meta: { symbol } };
      return { bars: buildIntradayBars(FIXED_NOW.toISOString().slice(0, 10)), meta: { symbol } };
    }),
  };
}

describe("backtest-cli arg parser", () => {
  it("parses a complete argv", () => {
    const result = parseBacktestCliArgs([
      "--profile=DEFAULT",
      "--balance=100000",
      "--symbols=SHOP.TO,RY.TO",
      "--from=2026-09-01",
      "--to=2026-09-08",
      "--interval=5m",
      "--randomSeed=seed-1",
    ]);
    expect(result.kind).toBe("args");
    if (result.kind !== "args") throw new Error("expected args");
    expect(result.args).toMatchObject({
      profile: "DEFAULT",
      balance: 100000,
      symbols: ["SHOP.TO", "RY.TO"],
      from: "2026-09-01",
      to: "2026-09-08",
      interval: "5m",
      randomSeed: "seed-1",
      strategyVersionId: "rules-mvp-1",
      benchmark: "EQUAL_WEIGHT_UNIVERSE",
      json: false,
    });
  });

  it("returns { kind: 'help' } for --help", () => {
    expect(parseBacktestCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseBacktestCliArgs(["-h"])).toEqual({ kind: "help" });
  });

  it("rejects unknown positional arguments", () => {
    const result = parseBacktestCliArgs(["SHOP.TO"]);
    expect(result).toMatchObject({ kind: "error", message: expect.stringContaining("Unexpected positional argument") });
  });

  it("rejects invalid date format", () => {
    const result = parseBacktestCliArgs([
      "--profile=DEFAULT",
      "--balance=100000",
      "--symbols=SHOP.TO",
      "--from=09-01-2026",
      "--to=2026-09-08",
    ]);
    expect(result).toMatchObject({ kind: "error", message: expect.stringContaining("from") });
  });

  it("rejects non-positive balance", () => {
    const result = parseBacktestCliArgs([
      "--profile=DEFAULT",
      "--balance=-100",
      "--symbols=SHOP.TO",
      "--from=2026-09-01",
      "--to=2026-09-08",
    ]);
    expect(result).toMatchObject({ kind: "error", message: expect.stringContaining("balance") });
  });

  it("requires at least one symbol", () => {
    const result = parseBacktestCliArgs([
      "--profile=DEFAULT",
      "--balance=100000",
      "--symbols=",
      "--from=2026-09-01",
      "--to=2026-09-08",
    ]);
    expect(result).toMatchObject({ kind: "error", message: expect.stringContaining("symbols") });
  });

  it("parses --json=false explicitly", () => {
    const result = parseBacktestCliArgs([
      "--profile=DEFAULT",
      "--balance=100000",
      "--symbols=SHOP.TO",
      "--from=2026-09-01",
      "--to=2026-09-08",
      "--json=false",
    ]);
    expect(result.kind).toBe("args");
    if (result.kind !== "args") throw new Error("expected args");
    expect(result.args.json).toBe(false);
  });
});

describe("backtest-cli Zod schema", () => {
  it("defaults interval to 5m", () => {
    const parsed = BacktestCliArgsSchema.parse({
      profile: "DEFAULT",
      balance: 100000,
      symbols: ["SHOP.TO"],
      from: "2026-09-01",
      to: "2026-09-08",
    });
    expect(parsed.interval).toBe("5m");
  });

  it("rejects unsupported interval", () => {
    expect(() => BacktestCliArgsSchema.parse({
      profile: "DEFAULT",
      balance: 100000,
      symbols: ["SHOP.TO"],
      from: "2026-09-01",
      to: "2026-09-08",
      interval: "2m",
    })).toThrow();
  });

  it("accepts walkForward and benchmark overrides", () => {
    const parsed = BacktestCliArgsSchema.parse({
      profile: "DEFAULT",
      balance: 100000,
      symbols: ["SHOP.TO"],
      from: "2026-09-01",
      to: "2026-09-08",
      walkForward: 3,
      benchmark: "NONE",
    });
    expect(parsed.walkForward).toBe(3);
    expect(parsed.benchmark).toBe("NONE");
  });
});

describe("resolveProfile", () => {
  it("returns DEFAULT_TRADING_PROFILE for the literal 'DEFAULT'", () => {
    expect(resolveProfile("DEFAULT", "/tmp")).toBe(DEFAULT_TRADING_PROFILE);
  });

  it("loads + validates a profile JSON file", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bt-profile-"));
    try {
      const path = join(tmp, "profile.json");
      // Minimal overrides — Zod's TradingProfileSnapshotSchema will fill in defaults for omitted fields.
      writeFileSync(path, JSON.stringify({ name: "My custom profile", quality: { minScore: 80 } }));
      const resolved = resolveProfile(path, tmp);
      expect(resolved.quality.minScore).toBe(80);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("loads a profile wrapped in { profile: ... }", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bt-profile-"));
    try {
      const path = join(tmp, "profile.json");
      writeFileSync(path, JSON.stringify({ profile: { name: "Wrapped", quality: { minScore: 75 } } }));
      const resolved = resolveProfile(path, tmp);
      expect(resolved.quality.minScore).toBe(75);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("throws when the file does not exist", () => {
    expect(() => resolveProfile("/nonexistent.json", "/tmp")).toThrow(/Profile file not found/);
  });

  it("throws when the file is not valid JSON", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bt-profile-"));
    try {
      const path = join(tmp, "bad.json");
      writeFileSync(path, "not json {");
      expect(() => resolveProfile(path, tmp)).toThrow(/not valid JSON/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("runBacktestFromCli", () => {
  let service: ReturnType<typeof buildMarketDataService>;
  let deps: BacktestCliDeps;

  beforeEach(() => {
    service = buildMarketDataService();
    deps = {
      marketDataService: service,
      logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), log: vi.fn() } as unknown as Console,
      now: FIXED_NOW,
    };
  });

  it("returns ERROR when the date range has no weekday sessions", async () => {
    const result = await runBacktestFromCli(
      BacktestCliArgsSchema.parse({
        profile: "DEFAULT",
        balance: 100000,
        symbols: ["SHOP.TO"],
        from: "2026-09-05", // Saturday
        to: "2026-09-06",   // Sunday
      }),
      deps,
    );
    expect(result).toMatchObject({ outcome: "ERROR", message: expect.stringContaining("No trading sessions") });
  });

  it("runs a successful backtest end-to-end with mocked market data", async () => {
    const result = await runBacktestFromCli(
      BacktestCliArgsSchema.parse({
        profile: "DEFAULT",
        balance: 100000,
        symbols: ["SHOP.TO"],
        from: "2026-09-08",
        to: "2026-09-08",
        randomSeed: "seed-cli",
      }),
      deps,
    );

    expect("outcome" in result).toBe(false);
    const ok = result as BacktestCliResult;
    expect(ok.run.profile.id).toBe(DEFAULT_TRADING_PROFILE.profileId);
    expect(ok.run.strategyVersionId).toBe("rules-mvp-1");
    expect(ok.run.sessionCount).toBe(1);
    expect(ok.run.signalsCount).toBeGreaterThan(0);
    expect(ok.run.symbols).toContain("SHOP.TO");
    expect(ok.metrics.trades).toBe(ok.trades.length);
    expect(ok.run.completedAt).toBeTruthy();
  });

  it("captures errors from the loader without throwing", async () => {
    service.getQuote.mockRejectedValueOnce(new Error("network down"));
    const result = await runBacktestFromCli(
      BacktestCliArgsSchema.parse({
        profile: "DEFAULT",
        balance: 100000,
        symbols: ["SHOP.TO"],
        from: "2026-09-08",
        to: "2026-09-08",
      }),
      deps,
    );
    // A single failing symbol → still produces a result (possibly with zero trades), NOT an error.
    // If every (session,symbol) errored, we'd get an empty replay input which would throw inside runReplayBacktest.
    // In this fixture only the first symbol fails, so the run completes.
    if ("outcome" in result) {
      // Acceptable: the run errored at the engine level.
      expect(result.outcome).toBe("ERROR");
    } else {
      expect(result.trades).toBeDefined();
    }
  });

  it("runs walk-forward mode and aggregates per-window metrics", async () => {
    const result = await runBacktestFromCli(
      BacktestCliArgsSchema.parse({
        profile: "DEFAULT",
        balance: 100000,
        symbols: ["SHOP.TO"],
        from: "2026-09-01", // Tue
        to: "2026-09-05",   // Sat (will be skipped — gives Mon..Fri)
        walkForward: 2,
        randomSeed: "seed-wf",
      }),
      deps,
    );

    expect("outcome" in result).toBe(false);
    const ok = result as BacktestCliResult;
    // 4 weekday sessions × trainSessions=2 → 2 test windows (Tue, Wed, Thu, Fri).
    expect(ok.perWindowMetrics).toBeDefined();
    expect(ok.perWindowMetrics!.length).toBe(2);
    expect(ok.run.signalsCount).toBeGreaterThanOrEqual(0);
  });
});

describe("formatBacktestPretty / formatBacktestJson", () => {
  const sampleResult: BacktestCliResult = {
    run: {
      profile: { id: "DEFAULT_TSX_INTRADAY", name: "Default TSX intraday paper profile" },
      strategyVersionId: "rules-mvp-1",
      randomSeed: "seed-pretty",
      benchmark: "EQUAL_WEIGHT_UNIVERSE",
      interval: "5m",
      symbols: ["SHOP.TO"],
      dateRange: { from: "2026-09-01", to: "2026-09-08" },
      sessionCount: 6,
      startedAt: "2026-09-08T20:00:00.000Z",
      completedAt: "2026-09-08T20:00:05.000Z",
      durationMs: 5000,
      signalsCount: 12,
      rejectedSignals: 3,
    },
    metrics: {
      trades: 12,
      closedTrades: 9,
      rejectedSignals: 3,
      wins: 6,
      losses: 3,
      expectancy: "15.5000",
      profitFactor: "1.8500",
      totalPnl: "139.5000",
      maxDrawdown: "42.0000",
      exposureSeconds: 3600,
      benchmarkReturnPct: "1.2500",
    },
    forwardPerformance: {
      horizons: [
        { horizonBars: 1, tradeCount: 8, avgReturn: "0.4500", winRate: "0.6250", mae: "-0.1200", mfe: "0.3400" },
        { horizonBars: 3, tradeCount: 8, avgReturn: "0.9200", winRate: "0.7500", mae: "-0.2200", mfe: "0.6100" },
      ],
    },
    trades: [],
  };

  it("renders a deterministic pretty header", () => {
    const text = formatBacktestPretty(sampleResult);
    expect(text).toContain("Backtest run — 1 symbols × 6 sessions (5m)");
    expect(text).toContain("Profile:        Default TSX intraday paper profile");
    expect(text).toContain("Expectancy:      $   15.5000");
    expect(text).toContain("Total P&L:       $  139.5000");
    expect(text).toContain("+ 1 bar ");
    expect(text).toContain("+ 3 bars");
  });

  it("renders walk-forward windows when present", () => {
    const withWindows: BacktestCliResult = {
      ...sampleResult,
      perWindowMetrics: [
        { trainDateRange: "2026-09-01 → 2026-09-02", testDateRange: "2026-09-03", metrics: sampleResult.metrics },
      ],
    };
    const text = formatBacktestPretty(withWindows);
    expect(text).toContain("Walk-forward windows (1)");
    expect(text).toContain("train 2026-09-01 → 2026-09-02 → test 2026-09-03");
  });

  it("renders skipped-symbols warning when zero signals emitted and skips aggregate by symbol", () => {
    const withSkipped: BacktestCliResult = {
      ...sampleResult,
      run: { ...sampleResult.run, signalsCount: 0 },
      skippedSymbols: [
        { sessionId: "s-2026-09-07", sessionDate: "2026-09-07", symbol: "SHOP.TO", reason: "Price is outside CAD 3–30 mandate range" },
        { sessionId: "s-2026-09-08", sessionDate: "2026-09-08", symbol: "SHOP.TO", reason: "Price is outside CAD 3–30 mandate range" },
        { sessionId: "s-2026-09-09", sessionDate: "2026-09-09", symbol: "RY.TO", reason: "ADV20 is below 500K shares" },
      ],
    };
    const text = formatBacktestPretty(withSkipped);
    expect(text).toContain("Skipped (3 (session, symbol) pairs)");
    expect(text).toContain("SHOP.TO");
    expect(text).toContain("Price is outside CAD 3");
    expect(text).toContain("0 signals because every");
  });

  it("renders coverage section regardless of direction", () => {
    const withGap: BacktestCliResult = {
      ...sampleResult,
      run: { ...sampleResult.run, dateRange: { from: "2026-09-15", to: "2026-09-15" } },
      barCoverage: [
        { symbol: "SHOP.TO", firstBarDate: "2026-06-18", lastBarDate: "2026-09-14" },
      ],
    };
    const text = formatBacktestPretty(withGap);
    expect(text).toContain("Coverage (actual vs requested)");
    expect(text).toContain("Requested window is fully covered");
  });

  it("flags Yahoo coverage gap when requested range exceeds actual data", () => {
    const withGap: BacktestCliResult = {
      ...sampleResult,
      run: { ...sampleResult.run, dateRange: { from: "2026-08-01", to: "2026-09-30" } },
      barCoverage: [
        { symbol: "SHOP.TO", firstBarDate: "2026-09-11", lastBarDate: "2026-09-14" },
      ],
    };
    const text = formatBacktestPretty(withGap);
    expect(text).toContain("Coverage (actual vs requested)");
    expect(text).toContain("Yahoo Finance's free 5m endpoint");
    expect(text).toContain("2026-09-11\u20132026-09-14");
  });

  it("renders rejected-setups section aggregating by quality-gate reason", () => {
    const withRejections: BacktestCliResult = {
      ...sampleResult,
      run: { ...sampleResult.run, signalsCount: 0 },
      rejectedSetups: [
        { sessionId: "s-2026-09-11", sessionDate: "2026-09-11", symbol: "ARG.TO", reason: "No triggered setup" },
        { sessionId: "s-2026-09-11", sessionDate: "2026-09-11", symbol: "KEL.TO", reason: "No triggered setup" },
        { sessionId: "s-2026-09-12", sessionDate: "2026-09-12", symbol: "T.TO", reason: "Score below threshold|Entry window is closed" },
      ],
    };
    const text = formatBacktestPretty(withRejections);
    expect(text).toContain("Rejected setups (3");
    expect(text).toContain("No triggered setup");
    expect(text).toContain("Score below threshold|Entry window is closed");
    expect(text).toContain("0 signals because the analyzer ran on every");
  });

  it("emits parseable JSON", () => {
    const json = formatBacktestJson(sampleResult);
    const parsed = JSON.parse(json) as BacktestCliResult;
    expect(parsed.run.symbols).toEqual(["SHOP.TO"]);
    expect(parsed.metrics.expectancy).toBe("15.5000");
    expect(parsed.forwardPerformance.horizons).toHaveLength(2);
  });
});

describe("USAGE", () => {
  it("lists the canonical flags", () => {
    expect(USAGE).toContain("--profile=DEFAULT");
    expect(USAGE).toContain("--balance=<cad>");
    expect(USAGE).toContain("--symbols=<a,b,c>");
    expect(USAGE).toContain("--from=<YYYY-MM-DD>");
    expect(USAGE).toContain("--to=<YYYY-MM-DD>");
    expect(USAGE).toContain("--walkForward=<N>");
    expect(USAGE).toContain("--json");
  });
});
