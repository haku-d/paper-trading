import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isXtseMarketOpenMock = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/lib/trading/order-dispatcher", () => ({
  orderDispatcher: {
    processPendingNewOrders: vi.fn(),
  },
}));

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: {
    processPendingOrders: vi.fn(),
    expireDayOrders: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/autonomous-fill-reconciler", () => ({
  reconcileAutonomousPaperFills: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/lib/trading-engine/observation-window", () => ({
  runObservationWindowSweep: vi.fn().mockResolvedValue({ sweptCount: 0, extendedCount: 0, tradeIds: [], exitOrderIds: [] }),
}));

vi.mock("@/lib/trading-engine/xtse-calendar", () => ({
  isXtseMarketOpen: isXtseMarketOpenMock,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findUnique: vi.fn() },
    tradingProfile: { findFirst: vi.fn() },
  },
}));

import { orderDispatcher } from "@/lib/trading/order-dispatcher";
import { fillEngine } from "@/lib/trading/fill-engine";
import { reconcileAutonomousPaperFills } from "@/lib/trading-engine/autonomous-fill-reconciler";
import { runObservationWindowSweep } from "@/lib/trading-engine/observation-window";

type OrderMonitorModule = typeof import("@/lib/trading/order-monitor");

describe("order-monitor", () => {
  let monitor: OrderMonitorModule;
  const orderDispatcherMock = orderDispatcher as unknown as {
    processPendingNewOrders: ReturnType<typeof vi.fn>;
  };
  const fillEngineMock = fillEngine as unknown as {
    processPendingOrders: ReturnType<typeof vi.fn>;
    expireDayOrders: ReturnType<typeof vi.fn>;
  };
  const reconcileFillsMock = vi.mocked(reconcileAutonomousPaperFills);
  const observationWindowMock = vi.mocked(runObservationWindowSweep);

  beforeEach(() => {
    isXtseMarketOpenMock.mockReturnValue(true);
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.resetModules();
    monitor = await import("@/lib/trading/order-monitor");
  });

  afterEach(() => {
    monitor.stopOrderMonitor();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts polling and dispatches persisted orders each interval", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(logSpy).toHaveBeenCalledWith(
      "[OrderMonitor] Starting — polling every 5 s",
    );
    expect(reconcileFillsMock).toHaveBeenCalledWith({ accountId: undefined });
    expect(observationWindowMock).toHaveBeenCalledWith(expect.objectContaining({ accountId: undefined }));
    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledTimes(1);
    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledWith({ accountId: undefined });
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledWith(undefined);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledWith(undefined);
  });

  it("passes the selected account profile through each poll", async () => {
    monitor.startOrderMonitor({ accountId: "acct-selected" });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(reconcileFillsMock).toHaveBeenCalledWith({ accountId: "acct-selected" });
    expect(observationWindowMock).toHaveBeenCalledWith(expect.objectContaining({ accountId: "acct-selected" }));
    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledWith({ accountId: "acct-selected" });
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledWith("acct-selected");
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledWith("acct-selected");
  });

  it("does not create a second interval when already running", async () => {
    monitor.startOrderMonitor();
    monitor.startOrderMonitor();

    await vi.advanceTimersByTimeAsync(5_000);

    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
  });

  it("logs poll errors and keeps polling on later ticks", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    orderDispatcherMock.processPendingNewOrders
      .mockRejectedValueOnce(new Error("poll failed"))
      .mockResolvedValue(undefined);

    monitor.startOrderMonitor();

    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(errSpy).toHaveBeenCalledWith(
      "[OrderMonitor] Poll error:",
      expect.any(Error),
    );
    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledTimes(2);
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
  });

  it("stops polling and logs when stopped", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000);

    monitor.stopOrderMonitor();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("[OrderMonitor] Stopped");
  });

  it("is safe to stop when monitor is not running", () => {
    expect(() => monitor.stopOrderMonitor()).not.toThrow();
  });

  it("logs a heartbeat every 12 polls", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000 * 12);

    expect(logSpy).toHaveBeenCalledWith(
      "[OrderMonitor] Heartbeat",
      expect.objectContaining({ pollCount: 12, marketOpen: true }),
    );
  });

  it("skips poll work but still heartbeats when the XTSE market is closed", async () => {
    isXtseMarketOpenMock.mockReturnValue(false);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000 * 12);

    expect(reconcileFillsMock).not.toHaveBeenCalled();
    expect(observationWindowMock).not.toHaveBeenCalled();
    expect(orderDispatcherMock.processPendingNewOrders).not.toHaveBeenCalled();
    expect(fillEngineMock.processPendingOrders).not.toHaveBeenCalled();
    expect(fillEngineMock.expireDayOrders).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      "[OrderMonitor] Heartbeat",
      expect.objectContaining({ pollCount: 12, marketOpen: false }),
    );
  });

  it("resumes poll work automatically once the market reopens", async () => {
    isXtseMarketOpenMock.mockReturnValue(false);

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(orderDispatcherMock.processPendingNewOrders).not.toHaveBeenCalled();

    isXtseMarketOpenMock.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(orderDispatcherMock.processPendingNewOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
  });
});
