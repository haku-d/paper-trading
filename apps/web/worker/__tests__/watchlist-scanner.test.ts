import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading-engine/market-active-symbols", () => ({
  getMostActiveMarketSymbols: vi.fn(),
  getProfileActivityScannerItems: vi.fn(),
  screenMarketSymbols: vi.fn(),
}));

vi.mock("@/lib/trading-engine/watchlist-symbols", () => ({
  getCurrentUserWatchlistSymbols: vi.fn(),
}));

vi.mock("@/lib/trading-engine/autonomous-chart-signal-runner", () => ({
  runAutonomousChartSignalForSymbol: vi.fn(),
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalUniverseScanned: vi.fn(),
}));

vi.mock("@/lib/trading-engine/shadow-analysis", () => ({
  runShadowAnalysisForSymbol: vi.fn(),
}));

import { getMostActiveMarketSymbols, getProfileActivityScannerItems, screenMarketSymbols } from "@/lib/trading-engine/market-active-symbols";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runAutonomousChartSignalForSymbol } from "@/lib/trading-engine/autonomous-chart-signal-runner";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { runWatchlistScannerTick, startWatchlistScanner, stopWatchlistScanner } from "../watchlist-scanner";

const getMarketSymbolsMock = vi.mocked(getMostActiveMarketSymbols);
const getProfileActivityItemsMock = vi.mocked(getProfileActivityScannerItems);
const screenMarketSymbolsMock = vi.mocked(screenMarketSymbols);
const getWatchlistSymbolsMock = vi.mocked(getCurrentUserWatchlistSymbols);
const runAutonomousChartSignalMock = vi.mocked(runAutonomousChartSignalForSymbol);
const runAnalysisMock = vi.mocked(runShadowAnalysisForSymbol);

function fixedClock(iso: string) {
  return { now: () => new Date(iso) };
}

function makeAnalysisResult(symbol: string) {
  return {
    analysis: {
      symbol,
      recommendation: "bullish",
      confidence: "medium",
    },
    dataContext: {
      decisionData: {
        barsUsed: 120,
      },
      newsUsed: 3,
    },
  };
}

describe("watchlist scanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    stopWatchlistScanner();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs an initial scan immediately when started", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    getWatchlistSymbolsMock.mockResolvedValue(["SHOP.TO"]);
    runAnalysisMock.mockResolvedValue(makeAnalysisResult("SHOP.TO") as never);

    startWatchlistScanner({
      userId: "user-1",
      intervalMs: 60_000,
      symbolLimit: 25,
      clock: fixedClock("2026-01-15T15:00:00.000Z"),
    });
    await vi.waitFor(() => {
      expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "SHOP.TO" });
    });

    expect(getWatchlistSymbolsMock).toHaveBeenCalledWith("user-1", 25);
    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
  });

  it("does not start when the market is closed", () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    startWatchlistScanner({
      userId: "user-1",
      intervalMs: 60_000,
      clock: fixedClock("2026-01-15T21:00:00.000Z"),
    });
    vi.advanceTimersByTime(60_000);

    expect(runAnalysisMock).not.toHaveBeenCalled();
    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith("[WatchlistScanner] Market is closed; scanner not started", {
      sessionDate: "2026-01-15",
      status: "CLOSED",
      reason: null,
    });
  });

  it("stops scheduled scans after the market closes", async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const clock = { now: vi.fn() };
    clock.now.mockReturnValueOnce(new Date("2026-01-15T15:00:00.000Z"));
    clock.now.mockReturnValueOnce(new Date("2026-01-15T15:00:00.000Z"));
    clock.now.mockReturnValueOnce(new Date("2026-01-15T21:00:00.000Z"));
    getWatchlistSymbolsMock.mockResolvedValue(["SHOP.TO"]);
    runAnalysisMock.mockResolvedValue(makeAnalysisResult("SHOP.TO") as never);

    startWatchlistScanner({ userId: "user-1", intervalMs: 60_000, clock });
    await vi.waitFor(() => {
      expect(runAnalysisMock).toHaveBeenCalledTimes(1);
    });

    vi.advanceTimersByTime(60_000);

    expect(logSpy).toHaveBeenCalledWith("[WatchlistScanner] Market is closed; stopping scanner", {
      sessionDate: "2026-01-15",
      status: "CLOSED",
      reason: null,
    });
  });

  it("skips a scanner tick when market-hours enforcement is enabled and the market is closed", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const symbols = await runWatchlistScannerTick({
      userId: "user-1",
      enforceMarketHours: true,
      clock: fixedClock("2026-01-15T21:00:00.000Z"),
    });

    expect(symbols).toEqual([]);
    expect(runAnalysisMock).not.toHaveBeenCalled();
    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith("[WatchlistScanner] Market is closed; skipping scan", {
      sessionDate: "2026-01-15",
      status: "CLOSED",
      reason: null,
    });
  });

  it("uses the user's watchlist when an account is provided", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    screenMarketSymbolsMock.mockResolvedValue(["SHOP.TO", "RY.TO"]);
    getWatchlistSymbolsMock.mockResolvedValue(["WATCH.TO", "RY.TO"]);
    runAnalysisMock.mockImplementation(({ symbol }) => Promise.resolve(makeAnalysisResult(symbol)) as never);

    const symbols = await runWatchlistScannerTick({
      userId: "user-1",
      accountId: "acct-1",
      symbolLimit: 25,
    });

    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
    expect(getWatchlistSymbolsMock).toHaveBeenCalledWith("user-1", 25);
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Selected watchlist symbols", {
      source: "watchlist",
      userId: "user-1",
      accountId: "acct-1",
      count: 2,
      symbols: ["WATCH.TO", "RY.TO"],
    });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "WATCH.TO" });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "RY.TO" });
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Symbol scan completed", expect.objectContaining({
      symbol: "WATCH.TO",
      scannedAt: expect.any(String),
      elapsedMs: expect.any(Number),
      result: "success",
      recommendation: "bullish",
      confidence: "medium",
      barsUsed: 120,
      newsUsed: 3,
    }));
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Symbol scan completed", expect.objectContaining({
      symbol: "RY.TO",
      result: "success",
    }));
    expect(symbols).toEqual(["WATCH.TO", "RY.TO"]);
  });

  it("analyzes watchlist symbols instead of screener symbols when screener data is available", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    screenMarketSymbolsMock.mockResolvedValue(["SHOP.TO", "RY.TO"]);
    getWatchlistSymbolsMock.mockResolvedValue(["WATCH.TO"]);
    runAnalysisMock.mockImplementation(({ symbol }) => Promise.resolve(makeAnalysisResult(symbol)) as never);

    const symbols = await runWatchlistScannerTick({ userId: "user-1", symbolLimit: 25 });

    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
    expect(getWatchlistSymbolsMock).toHaveBeenCalledWith("user-1", 25);
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Selected watchlist symbols", {
      source: "watchlist",
      userId: "user-1",
      accountId: null,
      count: 1,
      symbols: ["WATCH.TO"],
    });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "WATCH.TO" });
    expect(symbols).toEqual(["WATCH.TO"]);
  });

  it("returns no symbols when the user's watchlist is empty", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getWatchlistSymbolsMock.mockResolvedValue([]);

    const symbols = await runWatchlistScannerTick({ userId: "user-1", symbolLimit: 25 });

    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
    expect(getWatchlistSymbolsMock).toHaveBeenCalledWith("user-1", 25);
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Selected watchlist symbols", {
      source: "watchlist",
      userId: "user-1",
      accountId: null,
      count: 0,
      symbols: [],
    });
    expect(runAnalysisMock).not.toHaveBeenCalled();
    expect(symbols).toEqual([]);
  });

  it("continues scanning later symbols when one analysis fails", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getWatchlistSymbolsMock.mockResolvedValue(["BAD.TO", "RY.TO"]);
    runAnalysisMock
      .mockRejectedValueOnce(new Error("upstream"))
      .mockResolvedValueOnce(makeAnalysisResult("RY.TO") as never);

    await runWatchlistScannerTick({ userId: "user-1" });

    expect(runAnalysisMock).toHaveBeenCalledTimes(2);
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Symbol scan completed", expect.objectContaining({
      symbol: "BAD.TO",
      scannedAt: expect.any(String),
      elapsedMs: expect.any(Number),
      result: "error",
      error: "upstream",
    }));
    expect(errorSpy).toHaveBeenCalledWith("[WatchlistScanner] Failed to analyze BAD.TO:", expect.any(Error));
  });

  it("uses ranked market candidates for autonomous trading instead of the user watchlist", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getProfileActivityItemsMock.mockResolvedValue([
      { symbol: "SHOP.TO", rank: 1, activityScore: 91 },
      { symbol: "RY.TO", rank: 2, activityScore: 84 },
    ] as never);
    getWatchlistSymbolsMock.mockResolvedValue(["WATCH.TO"]);
    runAutonomousChartSignalMock.mockResolvedValue({ outcome: "ENTRY_CREATED", symbol: "SHOP.TO" } as never);

    const symbols = await runWatchlistScannerTick({
      userId: "user-1",
      accountId: "acct-1",
      autonomousPaperEngine: true,
      symbolLimit: 10,
    });

    expect(getProfileActivityItemsMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      limit: 10,
      candidateLimit: 30,
    });
    expect(getWatchlistSymbolsMock).not.toHaveBeenCalled();
    expect(symbols).toEqual(["SHOP.TO", "RY.TO"]);
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Selected autonomous market candidates", {
      source: "profile_activity",
      userId: "user-1",
      accountId: "acct-1",
      count: 2,
      symbols: ["SHOP.TO", "RY.TO"],
      rankings: [
        { symbol: "SHOP.TO", rank: 1, activityScore: 91 },
        { symbol: "RY.TO", rank: 2, activityScore: 84 },
      ],
    });
  });

  it("reuses ranked autonomous candidates for five minutes", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const clock = fixedClock("2026-01-15T15:00:00.000Z");
    getProfileActivityItemsMock.mockResolvedValue([{ symbol: "SHOP.TO", rank: 1, activityScore: 91 }] as never);
    runAutonomousChartSignalMock.mockResolvedValue({ outcome: "NO_SIGNAL", symbol: "SHOP.TO" } as never);

    await runWatchlistScannerTick({ userId: "user-1", accountId: "acct-1", autonomousPaperEngine: true, clock });
    await runWatchlistScannerTick({ userId: "user-1", accountId: "acct-1", autonomousPaperEngine: true, clock });

    expect(getProfileActivityItemsMock).toHaveBeenCalledTimes(1);
    expect(runAutonomousChartSignalMock).toHaveBeenCalledTimes(2);
  });

  it("routes autonomous mode to the direct chart-signal runner instead of shadow analysis", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getProfileActivityItemsMock.mockResolvedValue([{ symbol: "SHOP.TO", rank: 1, activityScore: 91 }] as never);
    runAutonomousChartSignalMock.mockResolvedValue({ outcome: "ENTRY_CREATED", symbol: "SHOP.TO" } as never);

    await runWatchlistScannerTick({ userId: "user-1", accountId: "acct-1", autonomousPaperEngine: true });

    expect(runAutonomousChartSignalMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      asOf: expect.any(Date),
    }));
    expect(runAnalysisMock).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Autonomous chart-signal scan completed", expect.objectContaining({
      symbol: "SHOP.TO",
      result: "ENTRY_CREATED",
    }));
  });

  it("logs autonomous block reason codes", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getProfileActivityItemsMock.mockResolvedValue([{ symbol: "SHOP.TO", rank: 1, activityScore: 91 }] as never);
    runAutonomousChartSignalMock.mockResolvedValue({
      outcome: "BLOCKED",
      symbol: "SHOP.TO",
      reasonCodes: ["ACCOUNT_REQUIRED"],
    } as never);

    await runWatchlistScannerTick({ userId: "user-1", autonomousPaperEngine: true });

    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Autonomous chart-signal scan completed", expect.objectContaining({
      symbol: "SHOP.TO",
      result: "BLOCKED",
      reasonCodes: ["ACCOUNT_REQUIRED"],
    }));
  });

  it("logs autonomous quality rejection reasons", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getProfileActivityItemsMock.mockResolvedValue([{ symbol: "SHOP.TO", rank: 1, activityScore: 91 }] as never);
    runAutonomousChartSignalMock.mockResolvedValue({
      outcome: "QUALITY_REJECTED",
      symbol: "SHOP.TO",
      signal: { id: "momentum_breakout" },
      quality: { passed: false, rejectedReasons: ["QUOTE_STALE_OR_INVALID"], score: 55, factors: [] },
    } as never);

    await runWatchlistScannerTick({ userId: "user-1", accountId: "acct-1", autonomousPaperEngine: true });

    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Autonomous chart-signal scan completed", expect.objectContaining({
      symbol: "SHOP.TO",
      result: "QUALITY_REJECTED",
      rejectedReasons: ["QUOTE_STALE_OR_INVALID"],
      score: 55,
    }));
  });

  it("logs autonomous sequence block reasons", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getProfileActivityItemsMock.mockResolvedValue([{ symbol: "SHOP.TO", rank: 1, activityScore: 91 }] as never);
    runAutonomousChartSignalMock.mockResolvedValue({
      outcome: "SEQUENCE_IGNORED",
      symbol: "SHOP.TO",
      signal: { id: "momentum_breakout" },
      sequenceOutcome: "PYRAMIDING_DISABLED",
      reason: "Open trade already exists",
    } as never);

    await runWatchlistScannerTick({ userId: "user-1", accountId: "acct-1", autonomousPaperEngine: true });

    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Autonomous chart-signal scan completed", expect.objectContaining({
      symbol: "SHOP.TO",
      result: "SEQUENCE_IGNORED",
      sequenceOutcome: "PYRAMIDING_DISABLED",
      reason: "Open trade already exists",
    }));
  });

  it("keeps non-autonomous mode on shadow analysis", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    getWatchlistSymbolsMock.mockResolvedValue(["SHOP.TO"]);
    runAnalysisMock.mockResolvedValue(makeAnalysisResult("SHOP.TO") as never);

    await runWatchlistScannerTick({ userId: "user-1", accountId: "acct-1", autonomousPaperEngine: false });

    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "SHOP.TO" });
    expect(runAutonomousChartSignalMock).not.toHaveBeenCalled();
  });

  // Sanity: market screener helpers are no longer used by the scanner tick. If
  // a future refactor accidentally wires them back in, this assertion makes the
  // regression obvious.
  it("does not call market screener helpers", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    getWatchlistSymbolsMock.mockResolvedValue(["SHOP.TO"]);
    runAnalysisMock.mockResolvedValue(makeAnalysisResult("SHOP.TO") as never);

    await runWatchlistScannerTick({ userId: "user-1", symbolLimit: 5 });

    expect(getMarketSymbolsMock).not.toHaveBeenCalled();
    expect(screenMarketSymbolsMock).not.toHaveBeenCalled();
  });
});
