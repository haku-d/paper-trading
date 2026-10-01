// GET  /api/v1/accounts/[id]/tasks — list account tasks
// PATCH /api/v1/accounts/[id]/tasks — enable or disable a task

import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { buildAccountAccessWhere, canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";
import { ACCOUNT_SCHEDULED_TASK_TYPES } from "@/lib/scheduler/task-types";
import { TASK_HANDLER_META } from "@/lib/scheduler/task-registry";

const ToggleTaskSchema = z.object({
  taskType: z.enum(ACCOUNT_SCHEDULED_TASK_TYPES),
  enabled: z.boolean(),
});

// Fields returned to the UI — only what the frontend needs
export type AccountTaskUI = {
  id: string;
  type: string;
  status: string;
  enabled: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  lastError: string | null;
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
      type: { in: ACCOUNT_SCHEDULED_TASK_TYPES },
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

  // Merge handler metadata so the UI gets labels + descriptions
  const tasksWithMeta = tasks.map((task) => ({
    ...task,
    meta: TASK_HANDLER_META[task.type as keyof typeof TASK_HANDLER_META] ?? null,
  }));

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

  const updated = await prisma.scheduledTask.updateMany({
    where: {
      accountId: id,
      type: taskType,
      // Also match by userId to enforce ownership
      userId: requestAuth.userId,
    },
    data: {
      enabled,
      ...(enabled ? { status: "scheduled", lastError: null } : {}),
      lockedAt: null,
      lockedBy: null,
    },
  });

  if (updated.count === 0) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  return NextResponse.json({ success: true });
}
