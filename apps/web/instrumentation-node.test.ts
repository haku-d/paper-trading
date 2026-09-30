import { beforeEach, describe, expect, it, vi } from "vitest";

const workerConfig = {
  orderDispatch: true,
  equitySnapshots: true,
  liveAccountSync: true,
  shadowScanner: true,
  autonomousPaperEngine: false,
  scannerUserId: null,
};

vi.mock("./worker/execution-plane", () => ({
  resolveExecutionPlaneWorkerConfig: vi.fn(() => workerConfig),
  startExecutionPlaneWorker: vi.fn(),
  stopExecutionPlaneWorker: vi.fn(),
}));

import {
  startExecutionPlaneWorker,
  stopExecutionPlaneWorker,
} from "./worker/execution-plane";
import { cleanupNodeInstrumentation, registerNodeInstrumentation } from "./instrumentation-node";

const startExecutionPlaneWorkerMock = vi.mocked(startExecutionPlaneWorker);
const stopExecutionPlaneWorkerMock = vi.mocked(stopExecutionPlaneWorker);

describe("registerNodeInstrumentation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TRADING_DISABLE_IN_PROCESS_WORKER;
    delete process.env.VERCEL;
  });

  it("does not start in-process workers on Vercel", () => {
    process.env.VERCEL = "1";

    registerNodeInstrumentation();

    expect(startExecutionPlaneWorkerMock).not.toHaveBeenCalled();
  });

  it("starts the in-process execution-plane worker outside Vercel", () => {
    registerNodeInstrumentation();

    expect(startExecutionPlaneWorkerMock).toHaveBeenCalledTimes(1);
    expect(startExecutionPlaneWorkerMock).toHaveBeenCalledWith(workerConfig);
  });

  it("stops the in-process execution-plane worker on cleanup", () => {
    cleanupNodeInstrumentation();

    expect(stopExecutionPlaneWorkerMock).toHaveBeenCalledTimes(1);
  });
});
