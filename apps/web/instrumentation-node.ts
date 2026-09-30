import {
  resolveExecutionPlaneWorkerConfig,
  startExecutionPlaneWorker,
  stopExecutionPlaneWorker,
} from "./worker/execution-plane";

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

  startExecutionPlaneWorker(resolveExecutionPlaneWorkerConfig());
}

export function cleanupNodeInstrumentation() {
  if (inProcessWorkerDisabled()) return;

  stopExecutionPlaneWorker();
}
