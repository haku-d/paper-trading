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

vi.mock("@/lib/trading-engine/daily-loss-monitor", () => ({
  monitorAccountDailyLoss: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { monitorAccountDailyLoss } from "@/lib/trading-engine/daily-loss-monitor";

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
  const monitorMock = monitorAccountDailyLoss as ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    monitorMock.mockResolvedValue({ outcome: "OK", accountId: "acct-1" });
    vi.resetModules();
    snapshotter = await import("@/lib/trading/equity-snapshotter");
  });

  afterEach(() => {
    snapshotter.stopEquitySnapshotter();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does nothing outside market hours", async () => {
    vi.setSystemTime(new Date("2024-01-07T20:00:00.000Z")); // Sunday 15:00 Toronto

    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).not.toHaveBeenCalled();
    expect(prismaMock.equitySnapshot.create).not.toHaveBeenCalled();
  });

  it("records snapshot with cash only when account has no positions", async () => {
    vi.setSystemTime(new Date("2024-01-08T15:00:00.000Z")); // Monday 10:00 Toronto
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-1", cashBalance: "1000" },
    ]);
    prismaMock.position.findMany.mockResolvedValue([]);

    snapshotter.startEquitySnapshotter();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).toHaveBeenCalledWith({
      where: { active: true },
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
    expect(monitorMock).toHaveBeenCalledWith({ accountId: "acct-1" });
  });

  it("restricts snapshotting to the selected account when accountId is specified", async () => {
    vi.setSystemTime(new Date("2024-01-08T15:00:00.000Z")); // Monday 10:00 Toronto
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-selected", cashBalance: "5000" },
    ]);
    prismaMock.position.findMany.mockResolvedValue([]);

    snapshotter.startEquitySnapshotter({ accountId: "acct-selected" });
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);

    expect(prismaMock.account.findMany).toHaveBeenCalledWith({
      where: { id: "acct-selected", active: true },
    });
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-selected",
          cash: 5000,
          marketValue: 0,
          equity: 5000,
        }),
      }),
    );
    expect(monitorMock).toHaveBeenCalledWith({ accountId: "acct-selected" });
  });

  it("records snapshots directly via recordSnapshots with accountId", async () => {
    vi.setSystemTime(new Date("2024-01-08T15:00:00.000Z")); // Monday 10:00 Toronto
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-custom", cashBalance: "2500" },
    ]);
    prismaMock.position.findMany.mockResolvedValue([]);

    await snapshotter.recordSnapshots({ accountId: "acct-custom" });

    expect(prismaMock.account.findMany).toHaveBeenCalledWith({
      where: { id: "acct-custom", active: true },
    });
    expect(prismaMock.equitySnapshot.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          accountId: "acct-custom",
          cash: 2500,
          marketValue: 0,
          equity: 2500,
        }),
      }),
    );
  });
  it("uses quotes and fallback prices to compute market value", async () => {
    vi.setSystemTime(new Date("2024-01-08T16:00:00.000Z")); // Monday 11:00 Toronto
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

  it("logs when daily loss monitor halts an account", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.setSystemTime(new Date("2024-01-08T15:00:00.000Z")); // Monday 10:00 Toronto
    prismaMock.account.findMany.mockResolvedValue([
      { id: "acct-1", cashBalance: "1000" },
    ]);
    prismaMock.position.findMany.mockResolvedValue([]);
    monitorMock.mockResolvedValueOnce({
      outcome: "HALTED",
      accountId: "acct-1",
      killSwitchId: "kill-1",
      lossPercent: 2.1,
      thresholdPercent: 2,
      created: true,
    });

    await snapshotter.recordSnapshots();

    expect(warnSpy).toHaveBeenCalledWith("[EquitySnapshotter] Daily loss limit breached; account entries paused", {
      accountId: "acct-1",
      killSwitchId: "kill-1",
      lossPercent: 2.1,
      thresholdPercent: 2,
      created: true,
    });
  });

  it("logs account-scoped errors and continues processing other accounts", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.setSystemTime(new Date("2024-01-08T18:00:00.000Z")); // Monday 13:00 Toronto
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
    vi.setSystemTime(new Date("2024-01-08T19:00:00.000Z")); // Monday 14:00 Toronto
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
