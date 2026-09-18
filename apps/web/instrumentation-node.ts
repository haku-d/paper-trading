import { resolveExecutionPlaneWorkerConfig } from "./worker/execution-plane";
import { startEquitySnapshotter, stopEquitySnapshotter } from "./lib/trading/equity-snapshotter";
import { startLiveAccountSyncer, stopLiveAccountSyncer } from "./lib/trading/live-account-syncer";
import { startOrderMonitor, stopOrderMonitor } from "./lib/trading/order-monitor";

function inProcessWorkerDisabled() {
  if (process.env.VERCEL === "1") return true;

  const value = process.env.TRADING_DISABLE_IN_PROCESS_WORKER;
  return value === "1" || value?.toLowerCase() === "true";
}

export function registerNodeInstrumentation() {
  if (inProcessWorkerDisabled()) {
    console.log("[Instrumentation] In-process trading worker disabled; use the dedicated worker process.");
    return;
  }

  const config = resolveExecutionPlaneWorkerConfig();

  if (config.orderDispatch) startOrderMonitor();
  if (config.equitySnapshots) startEquitySnapshotter();
  if (config.liveAccountSync) startLiveAccountSyncer();
}

export function cleanupNodeInstrumentation() {
  if (inProcessWorkerDisabled()) return;

  stopEquitySnapshotter();
  stopOrderMonitor();
  stopLiveAccountSyncer();
}
