import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading-engine/market-active-symbols", () => ({
  getMostActiveMarketSymbols: vi.fn(),
}));

vi.mock("@/lib/trading-engine/watchlist-symbols", () => ({
  getCurrentUserWatchlistSymbols: vi.fn(),
}));

vi.mock("@/lib/trading-engine/shadow-analysis", () => ({
  runShadowAnalysisForSymbol: vi.fn(),
}));

import { getMostActiveMarketSymbols } from "@/lib/trading-engine/market-active-symbols";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { runWatchlistScannerTick, startWatchlistScanner, stopWatchlistScanner } from "../watchlist-scanner";

const getMarketSymbolsMock = vi.mocked(getMostActiveMarketSymbols);
const getWatchlistSymbolsMock = vi.mocked(getCurrentUserWatchlistSymbols);
const runAnalysisMock = vi.mocked(runShadowAnalysisForSymbol);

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
    getMarketSymbolsMock.mockResolvedValue(["SHOP.TO"]);
    runAnalysisMock.mockResolvedValue(makeAnalysisResult("SHOP.TO") as never);

    startWatchlistScanner({ userId: "user-1", intervalMs: 60_000, symbolLimit: 25 });
    await vi.waitFor(() => {
      expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "SHOP.TO" });
    });

    expect(getMarketSymbolsMock).toHaveBeenCalledWith(25);
  });

  it("analyzes most-active market symbols instead of the user's watchlist when available", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getMarketSymbolsMock.mockResolvedValue(["SHOP.TO", "RY.TO"]);
    getWatchlistSymbolsMock.mockResolvedValue(["WATCH.TO"]);
    runAnalysisMock.mockImplementation(({ symbol }) => Promise.resolve(makeAnalysisResult(symbol)) as never);

    const symbols = await runWatchlistScannerTick({ userId: "user-1", symbolLimit: 25 });

    expect(getMarketSymbolsMock).toHaveBeenCalledWith(25);
    expect(getWatchlistSymbolsMock).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Selected scanner symbols", {
      source: "most-active",
      count: 2,
      symbols: ["SHOP.TO", "RY.TO"],
    });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "SHOP.TO" });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "RY.TO" });
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Symbol scan completed", expect.objectContaining({
      symbol: "SHOP.TO",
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
    expect(symbols).toEqual(["SHOP.TO", "RY.TO"]);
  });

  it("falls back to the user watchlist when no most-active market symbols are available", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    getMarketSymbolsMock.mockResolvedValue([]);
    getWatchlistSymbolsMock.mockResolvedValue(["WATCH.TO"]);
    runAnalysisMock.mockResolvedValue(makeAnalysisResult("WATCH.TO") as never);

    const symbols = await runWatchlistScannerTick({ userId: "user-1", symbolLimit: 25 });

    expect(getWatchlistSymbolsMock).toHaveBeenCalledWith("user-1", 25);
    expect(debugSpy).toHaveBeenCalledWith("[WatchlistScanner] Selected scanner symbols", {
      source: "watchlist",
      count: 1,
      symbols: ["WATCH.TO"],
    });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "WATCH.TO" });
    expect(symbols).toEqual(["WATCH.TO"]);
  });

  it("continues scanning later symbols when one analysis fails", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getMarketSymbolsMock.mockResolvedValue(["BAD.TO", "RY.TO"]);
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
});
