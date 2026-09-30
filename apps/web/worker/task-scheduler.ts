import { claimDueTasks, completeTask, failTask, getSchedulerStatus } from "@/lib/scheduler/task-queue";
import { runScheduledTaskHandler } from "@/lib/scheduler/task-registry";
import { markWorkerStopped, recordWorkerHeartbeat } from "@/lib/scheduler/worker-heartbeat";

export type TaskSchedulerOptions = {
  workerId: string;
  pollIntervalMs?: number;
  claimLimit?: number;
  staleLockMs?: number;
};

let interval: ReturnType<typeof setInterval> | null = null;
let running = false;
let tickInFlight = false;
let activeOptions: Required<TaskSchedulerOptions> | null = null;
let lastTickAt: string | null = null;
let lastError: string | null = null;
let schedulerStartedAt: Date | null = null;

function normalizeOptions(options: TaskSchedulerOptions): Required<TaskSchedulerOptions> {
  return {
    workerId: options.workerId,
    pollIntervalMs: options.pollIntervalMs ?? 5_000,
    claimLimit: options.claimLimit ?? 5,
    staleLockMs: options.staleLockMs ?? 5 * 60_000,
  };
}

async function schedulerTick(options: Required<TaskSchedulerOptions>) {
  if (tickInFlight) return;
  tickInFlight = true;
  const tickStartedAt = new Date();
  lastTickAt = tickStartedAt.toISOString();

  try {
    await recordWorkerHeartbeat({
      workerId: options.workerId,
      processId: process.pid,
      startedAt: schedulerStartedAt ?? tickStartedAt,
      config: {
        pollIntervalMs: options.pollIntervalMs,
        claimLimit: options.claimLimit,
        staleLockMs: options.staleLockMs,
      },
      now: tickStartedAt,
      lastError,
    });
  } catch (error) {
    console.error("[TaskScheduler] Heartbeat update failed:", error);
  }

  try {
    const tasks = await claimDueTasks({
      workerId: options.workerId,
      limit: options.claimLimit,
      staleLockMs: options.staleLockMs,
    });

    for (const task of tasks) {
      if (!running) break;

      try {
        const result = await runScheduledTaskHandler(task);
        await completeTask(task, new Date(), result?.nextRunAt);
      } catch (error) {
        console.error("[TaskScheduler] Task failed", {
          taskId: task.id,
          type: task.type,
          userId: task.userId,
          accountId: task.accountId,
          error,
        });
        await failTask(task, error);
      }
    }

    lastError = null;
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    console.error("[TaskScheduler] Poll error:", error);
  } finally {
    tickInFlight = false;
  }
}

export function startTaskScheduler(options: TaskSchedulerOptions): void {
  if (interval) return;

  activeOptions = normalizeOptions(options);
  running = true;
  schedulerStartedAt = new Date();
  console.log("[TaskScheduler] Starting", activeOptions);

  void schedulerTick(activeOptions);
  interval = setInterval(() => {
    if (activeOptions) void schedulerTick(activeOptions);
  }, activeOptions.pollIntervalMs);

  if (interval.unref) interval.unref();
}

export async function stopTaskScheduler(): Promise<void> {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }

  running = false;
  const stoppedOptions = activeOptions;
  activeOptions = null;

  while (tickInFlight) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  if (stoppedOptions) {
    try {
      await markWorkerStopped({ workerId: stoppedOptions.workerId, lastError });
    } catch (error) {
      console.error("[TaskScheduler] Failed to mark worker stopped:", error);
    }
  }

  schedulerStartedAt = null;

  console.log("[TaskScheduler] Stopped");
}

export async function getTaskSchedulerRuntimeStatus() {
  return {
    running,
    workerId: activeOptions?.workerId ?? null,
    pollIntervalMs: activeOptions?.pollIntervalMs ?? null,
    claimLimit: activeOptions?.claimLimit ?? null,
    lastTickAt,
    lastError,
    queue: await getSchedulerStatus(),
  };
}
