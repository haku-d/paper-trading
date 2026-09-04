import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading-engine/watchlist-symbols", () => ({
  getCurrentUserWatchlistSymbols: vi.fn(),
}));

vi.mock("@/lib/trading-engine/shadow-analysis", () => ({
  runShadowAnalysisForSymbol: vi.fn(),
}));

import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";
import { runShadowAnalysisForSymbol } from "@/lib/trading-engine/shadow-analysis";
import { runWatchlistScannerTick } from "../watchlist-scanner";

const getSymbolsMock = vi.mocked(getCurrentUserWatchlistSymbols);
const runAnalysisMock = vi.mocked(runShadowAnalysisForSymbol);

describe("watchlist scanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("re-reads the current user's watchlist and analyzes every current symbol", async () => {
    getSymbolsMock.mockResolvedValue(["SHOP.TO", "RY.TO"]);
    runAnalysisMock.mockResolvedValue({ analysis: { symbol: "SHOP.TO" }, dataContext: {} } as never);

    const symbols = await runWatchlistScannerTick({ userId: "user-1", symbolLimit: 25 });

    expect(getSymbolsMock).toHaveBeenCalledWith("user-1", 25);
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "SHOP.TO" });
    expect(runAnalysisMock).toHaveBeenCalledWith({ userId: "user-1", symbol: "RY.TO" });
    expect(symbols).toEqual(["SHOP.TO", "RY.TO"]);
  });

  it("continues scanning later symbols when one analysis fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getSymbolsMock.mockResolvedValue(["BAD.TO", "RY.TO"]);
    runAnalysisMock
      .mockRejectedValueOnce(new Error("upstream"))
      .mockResolvedValueOnce({ analysis: { symbol: "RY.TO" }, dataContext: {} } as never);

    await runWatchlistScannerTick({ userId: "user-1" });

    expect(runAnalysisMock).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledWith("[WatchlistScanner] Failed to analyze BAD.TO:", expect.any(Error));
    errorSpy.mockRestore();
  });
});
