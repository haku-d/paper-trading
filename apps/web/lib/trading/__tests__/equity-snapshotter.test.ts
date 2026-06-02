import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
    equitySnapshot: { create: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";

type EquitySnapshotterModule = typeof import("@/lib/trading/equity-snapshotter");

describe("equity-snapshotter", () => {
  let snapshotter: EquitySnapshotterModule;
  const prismaMock = prisma as unknown as {
    account: { findMany: ReturnType<typeof vi.fn> };
    position: { findMany: ReturnType<typeof vi.fn> };
    equitySnapshot: { create: ReturnType<typeof vi.fn> };
  };
const mdsMock = marketDataService as unknown as {
    getQuotes: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.resetModules();
    snapshotter = await import("@/lib/trading/equity-snapshotter");
  });

  afterEach(() => {
    snapshotter.stopEquitySnapshotter();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does nothing outside market hours", async () => {
    vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("1/7/2024, 8:00:00 PM"); // Sunday

    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).not.toHaveBeenCalled();
    expect(prismaMock.equitySnapshot.create).not.toHaveBeenCalled();
  });

  it("records snapshot with cash only when account has no positions", async () => {
    vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("1/8/2024, 10:00:00 AM"); // Monday market hours
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-1", cashBalance: "1000" },
    ]);
    prismaMock.position.findMany.mockResolvedValue([]);

    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).toHaveBeenCalledWith({
      where: { mode: "SANDBOX", active: true },
    });
    expect(mdsMock.getQuotes).not.toHaveBeenCalled();
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-1",
          cash: 1000,
          marketValue: 0,
          equity: 1000,
        }),
      }),
    );
  });

  it("uses quotes and fallback prices to compute market value", async () => {
    vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("1/8/2024, 11:00:00 AM");
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-1", cashBalance: "500" },
    ]);
    prismaMock.position.findMany.mockResolvedValue([
      { symbol: "AAPL", quantity: "2", currentPrice: null, averageCost: "90" },
      { symbol: "MSFT", quantity: "3", currentPrice: "20", averageCost: "19" },
    ]);
    mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 100 }]);

    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(mdsMock.getQuotes).toHaveBeenCalledWith(["AAPL", "MSFT"]);
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-1",
          cash: 500,
          marketValue: 260,
          equity: 760,
        }),
      }),
    );
  });

  it("logs account-scoped errors and continues processing other accounts", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("1/8/2024, 1:00:00 PM");
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-1", cashBalance: "100" },
      { id: "acct-2", cashBalance: "200" },
    ]);
    prismaMock.position.findMany
      .mockRejectedValueOnce(new Error("db fail"))
      .mockResolvedValueOnce([]);

    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(errSpy).toHaveBeenCalledWith(
      "[EquitySnapshotter] Failed for account acct-1:",
      expect.any(Error),
    );
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ accountId: "acct-2", equity: 200 }),
      }),
    );
  });

  it("starts once and stops further polling", async () => {
    vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("1/8/2024, 2:00:00 PM");
    prismaMock.account.findMany.mockResolvedValue([]);

    snapshotter.startEquitySnapshotter();
    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).toHaveBeenCalledTimes(1);

    snapshotter.stopEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).toHaveBeenCalledTimes(1);
  });
});
