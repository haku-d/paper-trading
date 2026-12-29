// GET  /api/v1/accounts/[id]/tasks — list account tasks
// PATCH /api/v1/accounts/[id]/tasks — enable or disable a task

import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { buildAccountAccessWhere, canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";
import { ACCOUNT_SCHEDULED_TASK_TYPES, accountTaskKey } from "@/lib/scheduler/task-types";
import { TASK_HANDLER_META } from "@/lib/scheduler/task-meta";

const ToggleTaskSchema = z.object({
  taskType: z.enum(ACCOUNT_SCHEDULED_TASK_TYPES),
  enabled: z.boolean(),
});

// Fields returned to the UI — only what the frontend needs
export type AccountTaskUI = {
  id: string | null; // null for phantom tasks not yet in DB
  type: string;
  status: string;
  enabled: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  lastError: string | null;
  phantom?: boolean; // true if task doesn't exist in DB yet
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:tasks:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid account id" }, { status: 400 });
  }
  const id = parsedId.data;
  if (requestAuth.accountId && requestAuth.accountId !== id) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const accountWhere = buildAccountAccessWhere(requestAuth, "read");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const account = await prisma.account.findFirst({
    where: { ...accountWhere, id, active: true },
  });
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const tasks = await prisma.scheduledTask.findMany({
    where: {
      accountId: id,
      type: { in: [...ACCOUNT_SCHEDULED_TASK_TYPES] },
    },
    select: {
      id: true,
      type: true,
      status: true,
      enabled: true,
      lastRunAt: true,
      nextRunAt: true,
      lastError: true,
    },
    orderBy: [{ type: "asc" }],
  });

  // Build a map of existing tasks by type
  const tasksByType = new Map(tasks.map((t) => [t.type, t]));

  // Merge handler metadata — include phantom tasks (types in meta but not in DB)
  const tasksWithMeta = ACCOUNT_SCHEDULED_TASK_TYPES.map((type) => {
    const task = tasksByType.get(type);
    if (task) {
      return {
        ...task,
        meta: TASK_HANDLER_META[type] ?? null,
        phantom: false,
      };
    }
    // Phantom task — exists in meta but not in DB
    return {
      id: null,
      type,
      status: "phantom",
      enabled: false,
      lastRunAt: null,
      nextRunAt: null,
      lastError: null,
      meta: TASK_HANDLER_META[type] ?? null,
      phantom: true,
    };
  });

  return NextResponse.json({ tasks: tasksWithMeta });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:tasks:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid account id" }, { status: 400 });
  }
  const id = parsedId.data;
  if (requestAuth.accountId && requestAuth.accountId !== id) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const accountWhere = buildAccountAccessWhere(requestAuth, "write");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const account = await prisma.account.findFirst({
    where: { ...accountWhere, id, active: true },
  });
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = ToggleTaskSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { taskType, enabled } = parsed.data;

  if (enabled) {
    // Upsert: create task if it doesn't exist, enable it if it does
    await prisma.scheduledTask.upsert({
      where: {
        singletonKey: accountTaskKey({ userId: requestAuth.userId, accountId: id, type: taskType }),
      },
      create: {
        type: taskType,
        userId: requestAuth.userId,
        accountId: id,
        enabled: true,
        status: "scheduled",
        runAt: new Date(),
        nextRunAt: new Date(),
        singletonKey: accountTaskKey({ userId: requestAuth.userId, accountId: id, type: taskType }),
      },
      update: {
        enabled: true,
        status: "scheduled",
        lastError: null,
        lockedAt: null,
        lockedBy: null,
      },
    });
  } else {
    // Just disable the task
    await prisma.scheduledTask.updateMany({
      where: {
        accountId: id,
        type: taskType,
        userId: requestAuth.userId,
      },
      data: {
        enabled: false,
      },
    });
  }

  return NextResponse.json({ success: true });
}
