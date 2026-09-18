import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./worker/execution-plane", () => ({
  resolveExecutionPlaneWorkerConfig: vi.fn(() => ({
    orderDispatch: true,
    equitySnapshots: true,
    liveAccountSync: true,
    shadowScanner: true,
    autonomousPaperEngine: false,
    scannerUserId: null,
  })),
}));

vi.mock("./lib/trading/equity-snapshotter", () => ({
  startEquitySnapshotter: vi.fn(),
  stopEquitySnapshotter: vi.fn(),
}));

vi.mock("./lib/trading/live-account-syncer", () => ({
  startLiveAccountSyncer: vi.fn(),
  stopLiveAccountSyncer: vi.fn(),
}));

vi.mock("./lib/trading/order-monitor", () => ({
  startOrderMonitor: vi.fn(),
  stopOrderMonitor: vi.fn(),
}));

import { startEquitySnapshotter } from "./lib/trading/equity-snapshotter";
import { startLiveAccountSyncer } from "./lib/trading/live-account-syncer";
import { startOrderMonitor } from "./lib/trading/order-monitor";
import { registerNodeInstrumentation } from "./instrumentation-node";

const startEquitySnapshotterMock = vi.mocked(startEquitySnapshotter);
const startLiveAccountSyncerMock = vi.mocked(startLiveAccountSyncer);
const startOrderMonitorMock = vi.mocked(startOrderMonitor);

describe("registerNodeInstrumentation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TRADING_DISABLE_IN_PROCESS_WORKER;
    delete process.env.VERCEL;
  });

  it("does not start in-process workers on Vercel", () => {
    process.env.VERCEL = "1";

    registerNodeInstrumentation();

    expect(startOrderMonitorMock).not.toHaveBeenCalled();
    expect(startEquitySnapshotterMock).not.toHaveBeenCalled();
    expect(startLiveAccountSyncerMock).not.toHaveBeenCalled();
  });

  it("starts in-process workers outside Vercel", () => {
    registerNodeInstrumentation();

    expect(startOrderMonitorMock).toHaveBeenCalledTimes(1);
    expect(startEquitySnapshotterMock).toHaveBeenCalledTimes(1);
    expect(startLiveAccountSyncerMock).toHaveBeenCalledTimes(1);
  });
});
