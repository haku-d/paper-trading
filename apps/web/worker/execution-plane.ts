import { startEquitySnapshotter, stopEquitySnapshotter } from "../lib/trading/equity-snapshotter";
import { startLiveAccountSyncer, stopLiveAccountSyncer } from "../lib/trading/live-account-syncer";
import { startOrderMonitor, stopOrderMonitor } from "../lib/trading/order-monitor";
import { reconcileScheduledAccountTasks } from "@/lib/scheduler/account-tasks";
import { ensureNewsCrawlerTask } from "@/lib/scheduler/news-tasks";
import {
  getTaskSchedulerRuntimeStatus,
  startTaskScheduler,
  stopTaskScheduler,
} from "./task-scheduler";
import {
  getWatchlistScannerStatus,
  startWatchlistScanner,
  stopWatchlistScanner,
} from "./watchlist-scanner";

export interface ExecutionPlaneWorkerConfig {
  orderDispatch: boolean;
  equitySnapshots: boolean;
  liveAccountSync: boolean;
  shadowScanner: boolean;
  autonomousPaperEngine: boolean;
  scannerUserId?: string | null;
  scannerAccountId?: string | null;
}

const DEFAULT_CONFIG: ExecutionPlaneWorkerConfig = {
  orderDispatch: true,
  equitySnapshots: true,
  liveAccountSync: true,
  shadowScanner: false,
  autonomousPaperEngine: false,
  scannerUserId: null,
  scannerAccountId: null,
};

let running = false;
let startedAt: string | null = null;
let stoppedAt: string | null = null;
let activeConfig: ExecutionPlaneWorkerConfig | null = null;

function envFlag(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

export function resolveExecutionPlaneWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): ExecutionPlaneWorkerConfig {
  const autonomousPaperEngine = envFlag(env.TRADING_ENGINE_AUTONOMOUS_PAPER);
  return {
    orderDispatch: !envFlag(env.TRADING_WORKER_DISABLE_ORDER_DISPATCH),
    equitySnapshots: !envFlag(env.TRADING_WORKER_DISABLE_EQUITY_SNAPSHOTS),
    liveAccountSync: !envFlag(env.TRADING_WORKER_DISABLE_LIVE_ACCOUNT_SYNC),
    shadowScanner: !envFlag(env.TRADING_WORKER_DISABLE_SHADOW_SCANNER)
      && (envFlag(env.TRADING_WORKER_ENABLE_SHADOW_SCANNER) || autonomousPaperEngine),
    autonomousPaperEngine,
    scannerUserId: null,
    scannerAccountId: null,
  };
}

export function startExecutionPlaneWorker(
  config: ExecutionPlaneWorkerConfig = resolveExecutionPlaneWorkerConfig(),
): void {
  if (running) return;
  running = true;
  startedAt = new Date().toISOString();
  stoppedAt = null;
  activeConfig = config;

  console.log("[ExecutionPlaneWorker] Starting execution plane");

  if (config.orderDispatch) startOrderMonitor();
  if (config.equitySnapshots) startEquitySnapshotter();
  if (config.liveAccountSync) startLiveAccountSyncer();
  const scannerEnabled = config.shadowScanner || config.autonomousPaperEngine;
  if (scannerEnabled && config.scannerUserId) {
    startWatchlistScanner({
      userId: config.scannerUserId,
      accountId: config.scannerAccountId,
      autonomousPaperEngine: config.autonomousPaperEngine,
    });
  } else if (scannerEnabled) {
    console.warn("[ExecutionPlaneWorker] Scanner enabled but no user is selected; start the worker from an authenticated session so analyses can be persisted for that user.");
  }

  if (config.autonomousPaperEngine) {
    console.log(
      "[ExecutionPlaneWorker] Autonomous paper engine enabled; running risk/plan/order jobs with execution maintenance jobs.",
    );
  } else {
    console.log(
      "[ExecutionPlaneWorker] Autonomous risk/plan/order jobs disabled; shadow scanner remains paper-only.",
    );
  }
}

export function stopExecutionPlaneWorker(): void {
  if (!running) return;

  stopWatchlistScanner();
  stopLiveAccountSyncer();
  stopEquitySnapshotter();
  stopOrderMonitor();
  running = false;
  stoppedAt = new Date().toISOString();
  activeConfig = null;

  console.log("[ExecutionPlaneWorker] Stopped");
}

export function isExecutionPlaneWorkerRunning(): boolean {
  return running;
}

export function getExecutionPlaneWorkerStatus() {
  return {
    running,
    startedAt,
    stoppedAt,
    config: activeConfig ?? resolveExecutionPlaneWorkerConfig(),
    scanner: getWatchlistScannerStatus(),
    processId: process.pid,
  };
}

function createWorkerId() {
  return ["execution-plane", process.env.HOSTNAME, String(process.pid)]
    .filter(Boolean)
    .join("-");
}

export async function runExecutionPlaneWorker(
  config: ExecutionPlaneWorkerConfig = DEFAULT_CONFIG,
): Promise<void> {
  running = true;
  startedAt = new Date().toISOString();
  stoppedAt = null;
  activeConfig = config;

  console.log("[ExecutionPlaneWorker] Starting scheduled execution plane");

  await reconcileScheduledAccountTasks({
    orderDispatch: config.orderDispatch,
    equitySnapshots: config.equitySnapshots,
    liveAccountSync: config.liveAccountSync,
    shadowScanner: config.shadowScanner || config.autonomousPaperEngine,
    autonomousPaperEngine: config.autonomousPaperEngine,
  });
  await ensureNewsCrawlerTask();

  startTaskScheduler({
    workerId: createWorkerId(),
    pollIntervalMs: 5_000,
    claimLimit: 10,
    staleLockMs: 5 * 60_000,
  });

  const keepAlive = setInterval(() => undefined, 60_000);

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      clearInterval(keepAlive);
      void stopTaskScheduler().finally(() => {
        running = false;
        stoppedAt = new Date().toISOString();
        activeConfig = null;
        resolve();
      });
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

export async function getExecutionPlaneSchedulerStatus() {
  return getTaskSchedulerRuntimeStatus();
}
