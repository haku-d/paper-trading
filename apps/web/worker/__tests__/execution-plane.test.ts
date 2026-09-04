import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/trading/order-monitor", () => ({
  startOrderMonitor: vi.fn(),
  stopOrderMonitor: vi.fn(),
}));

vi.mock("../../lib/trading/equity-snapshotter", () => ({
  startEquitySnapshotter: vi.fn(),
  stopEquitySnapshotter: vi.fn(),
}));

vi.mock("../../lib/trading/live-account-syncer", () => ({
  startLiveAccountSyncer: vi.fn(),
  stopLiveAccountSyncer: vi.fn(),
}));

vi.mock("../watchlist-scanner", () => ({
  getWatchlistScannerStatus: vi.fn(() => ({ running: false, userId: null })),
  startWatchlistScanner: vi.fn(),
  stopWatchlistScanner: vi.fn(),
}));

import { startEquitySnapshotter, stopEquitySnapshotter } from "../../lib/trading/equity-snapshotter";
import { startLiveAccountSyncer, stopLiveAccountSyncer } from "../../lib/trading/live-account-syncer";
import { startOrderMonitor, stopOrderMonitor } from "../../lib/trading/order-monitor";
import { startWatchlistScanner, stopWatchlistScanner } from "../watchlist-scanner";

type ExecutionPlaneModule = typeof import("../execution-plane");

describe("execution-plane worker", () => {
  let worker: ExecutionPlaneModule;
  const startOrderMonitorMock = vi.mocked(startOrderMonitor);
  const stopOrderMonitorMock = vi.mocked(stopOrderMonitor);
  const startEquitySnapshotterMock = vi.mocked(startEquitySnapshotter);
  const stopEquitySnapshotterMock = vi.mocked(stopEquitySnapshotter);
  const startLiveAccountSyncerMock = vi.mocked(startLiveAccountSyncer);
  const stopLiveAccountSyncerMock = vi.mocked(stopLiveAccountSyncer);
  const startWatchlistScannerMock = vi.mocked(startWatchlistScanner);
  const stopWatchlistScannerMock = vi.mocked(stopWatchlistScanner);

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    worker = await import("../execution-plane");
  });

  afterEach(() => {
    worker.stopExecutionPlaneWorker();
    vi.restoreAllMocks();
  });

  it("enables execution maintenance jobs and leaves autonomous strategy jobs off by default", () => {
    expect(worker.resolveExecutionPlaneWorkerConfig({})).toEqual({
      orderDispatch: true,
      equitySnapshots: true,
      liveAccountSync: true,
      shadowScanner: true,
      autonomousPaperEngine: false,
      scannerUserId: null,
    });
  });

  it("parses explicit disable flags and autonomous-paper intent", () => {
    expect(
      worker.resolveExecutionPlaneWorkerConfig({
        TRADING_WORKER_DISABLE_ORDER_DISPATCH: "true",
        TRADING_WORKER_DISABLE_EQUITY_SNAPSHOTS: "1",
        TRADING_WORKER_DISABLE_LIVE_ACCOUNT_SYNC: "TRUE",
        TRADING_WORKER_DISABLE_SHADOW_SCANNER: "true",
        TRADING_ENGINE_AUTONOMOUS_PAPER: "true",
      }),
    ).toEqual({
      orderDispatch: false,
      equitySnapshots: false,
      liveAccountSync: false,
      shadowScanner: false,
      autonomousPaperEngine: true,
      scannerUserId: null,
    });
  });

  it("starts the existing execution services once", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    worker.startExecutionPlaneWorker();
    worker.startExecutionPlaneWorker();

    expect(worker.isExecutionPlaneWorkerRunning()).toBe(true);
    expect(logSpy).toHaveBeenCalledWith("[ExecutionPlaneWorker] Starting execution plane");
    expect(startOrderMonitorMock).toHaveBeenCalledTimes(1);
    expect(startEquitySnapshotterMock).toHaveBeenCalledTimes(1);
    expect(startLiveAccountSyncerMock).toHaveBeenCalledTimes(1);
    expect(startWatchlistScannerMock).not.toHaveBeenCalled();
  });

  it("does not start disabled services", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});

    worker.startExecutionPlaneWorker({
      orderDispatch: false,
      equitySnapshots: true,
      liveAccountSync: false,
      shadowScanner: false,
      autonomousPaperEngine: false,
      scannerUserId: null,
    });

    expect(startOrderMonitorMock).not.toHaveBeenCalled();
    expect(startEquitySnapshotterMock).toHaveBeenCalledTimes(1);
    expect(startLiveAccountSyncerMock).not.toHaveBeenCalled();
  });

  it("warns but does not wire autonomous jobs when autonomous-paper is requested", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    worker.startExecutionPlaneWorker({
      orderDispatch: true,
      equitySnapshots: true,
      liveAccountSync: true,
      shadowScanner: true,
      autonomousPaperEngine: true,
      scannerUserId: "user-1",
    });

    expect(warnSpy).toHaveBeenCalledWith(
      "[ExecutionPlaneWorker] TRADING_ENGINE_AUTONOMOUS_PAPER is set, but autonomous risk/plan/order jobs are not wired yet. Running shadow scanner and execution maintenance jobs only.",
    );
    expect(startOrderMonitorMock).toHaveBeenCalledTimes(1);
    expect(startWatchlistScannerMock).toHaveBeenCalledWith({ userId: "user-1" });
  });

  it("stops services in reverse order", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});

    worker.startExecutionPlaneWorker();
    worker.stopExecutionPlaneWorker();

    expect(worker.isExecutionPlaneWorkerRunning()).toBe(false);
    expect(stopWatchlistScannerMock).toHaveBeenCalledTimes(1);
    expect(stopLiveAccountSyncerMock).toHaveBeenCalledTimes(1);
    expect(stopEquitySnapshotterMock).toHaveBeenCalledTimes(1);
    expect(stopOrderMonitorMock).toHaveBeenCalledTimes(1);
  });
});
