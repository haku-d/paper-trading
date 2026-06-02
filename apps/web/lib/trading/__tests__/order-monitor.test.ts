import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trading/fill-engine", () => ({
  fillEngine: {
    processPendingOrders: vi.fn(),
    expireDayOrders: vi.fn(),
  },
}));

import { fillEngine } from "@/lib/trading/fill-engine";

type OrderMonitorModule = typeof import("@/lib/trading/order-monitor");

describe("order-monitor", () => {
  let monitor: OrderMonitorModule;
const fillEngineMock = fillEngine as unknown as {
    processPendingOrders: ReturnType<typeof vi.fn>;
    expireDayOrders: ReturnType<typeof vi.fn>;
  };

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

  it("starts polling and calls fillEngine methods each interval", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(logSpy).toHaveBeenCalledWith(
      "[OrderMonitor] Starting — polling every 5 s",
    );
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
  });

  it("does not create a second interval when already running", async () => {
    monitor.startOrderMonitor();
    monitor.startOrderMonitor();

    await vi.advanceTimersByTimeAsync(5_000);

    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
  });

  it("logs poll errors and keeps polling on later ticks", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    fillEngineMock.processPendingOrders
      .mockRejectedValueOnce(new Error("poll failed"))
      .mockResolvedValue(undefined);

    monitor.startOrderMonitor();

    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(errSpy).toHaveBeenCalledWith(
      "[OrderMonitor] Poll error:",
      expect.any(Error),
    );
    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(2);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
  });

  it("stops polling and logs when stopped", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    monitor.startOrderMonitor();
    await vi.advanceTimersByTimeAsync(5_000);

    monitor.stopOrderMonitor();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(fillEngineMock.processPendingOrders).toHaveBeenCalledTimes(1);
    expect(fillEngineMock.expireDayOrders).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith("[OrderMonitor] Stopped");
  });

  it("is safe to stop when monitor is not running", () => {
    expect(() => monitor.stopOrderMonitor()).not.toThrow();
  });
});
