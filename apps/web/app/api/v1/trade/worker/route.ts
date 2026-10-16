import { NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  getExecutionPlaneSchedulerStatus,
  getExecutionPlaneWorkerStatus,
  startExecutionPlaneWorker,
  stopExecutionPlaneWorker,
} from "@/worker/execution-plane";
import {
  assertUserAccount,
  disableAccountExecutionTasks,
  enableAccountExecutionTasks,
} from "@/lib/scheduler/account-tasks";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { prisma } from "@/lib/db";
import { enqueueScheduledTask, getAccountSchedulerStatus } from "@/lib/scheduler/task-queue";
import { isScheduledTaskType } from "@/lib/scheduler/task-types";
import { getActiveWorkerHeartbeat } from "@/lib/scheduler/worker-heartbeat";
import { getNextWeekdayTimeInZone } from "@/lib/trading-engine/xtse-calendar";

export const runtime = "nodejs";

type UserScheduleSettings = {
  timezone: string;
  autonomousPaperStartTime: string;
};

type UserScheduleDelegate = {
  findUnique(args: unknown): Promise<UserScheduleSettings | null>;
};

function userScheduleDelegate(): UserScheduleDelegate {
  return (prisma as unknown as { user: UserScheduleDelegate }).user;
}

type WorkerAction =
  | "start"
  | "stop"
  | "enqueue"
  | "enable-account-tasks"
  | "disable-account-tasks"
  | "enable-autonomous-paper"
  | "disable-autonomous-paper";

function isVercelServerlessRuntime() {
  return process.env.VERCEL === "1";
}

function parseTimeOfDay(value: string) {
  const match = value.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return { hour: 7, minute: 30 };
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

async function requireSession() {
  const session = await auth();
  return session?.user?.id ? session : null;
}

async function getWorkerStatus() {
  const worker = getExecutionPlaneWorkerStatus();
  if (worker.running) return worker;

  let heartbeat: Awaited<ReturnType<typeof getActiveWorkerHeartbeat>>;
  try {
    heartbeat = await getActiveWorkerHeartbeat();
  } catch (error) {
    console.error("[TradeWorkerAPI] Failed to read worker heartbeat:", error);
    return worker;
  }
  if (!heartbeat) return worker;

  return {
    ...worker,
    running: true,
    startedAt: heartbeat.startedAt.toISOString(),
    stoppedAt: null,
    processId: heartbeat.processId,
  };
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const accountId = url.searchParams.get("accountId");
  const accountTasks = accountId
    ? await getAccountSchedulerStatus({ userId: session.user.id, accountId })
    : null;

  return NextResponse.json({
    worker: await getWorkerStatus(),
    scheduler: await getExecutionPlaneSchedulerStatus(),
    accountTasks,
  });
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const bodyRecord = typeof body === "object" && body !== null
    ? body as Record<string, unknown>
    : null;
  const action = bodyRecord && "action" in bodyRecord
    ? (bodyRecord.action as WorkerAction)
    : null;

  if (action === "start") {
    if (isVercelServerlessRuntime()) {
      return NextResponse.json(
        {
          error: "The trading worker cannot be started from a Vercel serverless function. Run the dedicated worker process instead.",
        },
        { status: 409 },
      );
    }

    const config = getExecutionPlaneWorkerStatus().config;
    const autonomousPaperEngine = typeof body === "object" && body !== null && "autonomousPaperEngine" in body
      ? Boolean((body as Record<string, unknown>).autonomousPaperEngine)
      : config.autonomousPaperEngine;
    const requestedAccountId = typeof bodyRecord?.accountId === "string" ? bodyRecord.accountId : null;
    let scannerAccountId = requestedAccountId;

    if (requestedAccountId) {
      const account = await assertUserAccount({ userId: session.user.id, accountId: requestedAccountId });
      if (!account) {
        return NextResponse.json({ error: "Account not found" }, { status: 404 });
      }
      scannerAccountId = account.id;
    } else if (autonomousPaperEngine) {
      const account = await resolveAccount({
        userId: session.user.id,
        accountId: null,
        scopes: ["sandbox:read", "sandbox:write"],
        mode: "session",
      }, request);
      if (!account) {
        return NextResponse.json(
          { error: "An account is required to start autonomous paper scanning" },
          { status: 422 },
        );
      }
      scannerAccountId = account.id;
    }

    startExecutionPlaneWorker({
      ...config,
      autonomousPaperEngine,
      scannerUserId: session.user.id,
      scannerAccountId,
    });
  } else if (action === "stop") {
    stopExecutionPlaneWorker();
  } else if (
    action === "enqueue"
    || action === "enable-account-tasks"
    || action === "disable-account-tasks"
    || action === "enable-autonomous-paper"
    || action === "disable-autonomous-paper"
  ) {
    const accountId = typeof bodyRecord?.accountId === "string" ? bodyRecord.accountId : null;
    if (!accountId) {
      return NextResponse.json({ error: "accountId is required" }, { status: 422 });
    }

    const account = await assertUserAccount({ userId: session.user.id, accountId });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    if (action === "enqueue") {
      const type = bodyRecord?.type;
      if (!isScheduledTaskType(type)) {
        return NextResponse.json({ error: "Invalid scheduled task type" }, { status: 422 });
      }

      await enqueueScheduledTask({
        type,
        userId: account.userId,
        accountId: account.id,
        payload: typeof bodyRecord?.payload === "object" && bodyRecord.payload !== null
          ? bodyRecord.payload as Record<string, unknown>
          : null,
      });
    } else if (action === "enable-account-tasks") {
      await enableAccountExecutionTasks({
        userId: account.userId,
        accountId: account.id,
        autonomousPaperEngine: Boolean(bodyRecord?.autonomousPaperEngine),
        prepareWatchlistBeforeOpen: bodyRecord?.prepareWatchlistBeforeOpen === true,
      });
    } else if (action === "disable-account-tasks") {
      await disableAccountExecutionTasks({ userId: account.userId, accountId: account.id });
    } else if (action === "enable-autonomous-paper") {
      const userSettings = await userScheduleDelegate().findUnique({
        where: { id: session.user.id },
        select: { timezone: true, autonomousPaperStartTime: true },
      });
      const timezone = userSettings?.timezone ?? "America/New_York";
      const startTime = userSettings?.autonomousPaperStartTime ?? "07:30";
      const { hour, minute } = parseTimeOfDay(startTime);

      await enableAccountExecutionTasks({
        userId: account.userId,
        accountId: account.id,
        autonomousPaperEngine: true,
        autonomousPaperStartTime: startTime,
        autonomousPaperStartTimezone: timezone,
        prepareWatchlistBeforeOpen: bodyRecord?.prepareWatchlistBeforeOpen === true,
        runAt: getNextWeekdayTimeInZone(hour, minute, timezone),
      });
    } else if (action === "disable-autonomous-paper") {
      await enableAccountExecutionTasks({
        userId: account.userId,
        accountId: account.id,
        autonomousPaperEngine: false,
      });
    }
  } else {
    return NextResponse.json(
      {
        error: "Invalid action. Use 'start', 'stop', 'enqueue', 'enable-account-tasks', 'disable-account-tasks', 'enable-autonomous-paper', or 'disable-autonomous-paper'.",
      },
      { status: 422 },
    );
  }

  return NextResponse.json({
    worker: await getWorkerStatus(),
    scheduler: await getExecutionPlaneSchedulerStatus(),
  });
}
