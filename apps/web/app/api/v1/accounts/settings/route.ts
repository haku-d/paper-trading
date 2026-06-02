// GET   /api/v1/accounts/settings — get sandbox settings (slippage, etc.)
// PATCH /api/v1/accounts/settings — update sandbox settings

import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { z } from "zod";
import { rateLimit } from "@/lib/rate-limit";
import { ShortTextSchema } from "@/lib/validations/common";

const UpdateSettingsSchema = z.object({
  slippageBps: z
    .number()
    .int()
    .min(0, "Slippage cannot be negative")
    .max(500, "Slippage cannot exceed 500 bps (5%)")
    .optional(),
  name: ShortTextSchema(100, "Name").optional(),
  initialBalance: z
    .number()
    .min(1000, "Initial balance must be at least $1,000")
    .max(10_000_000, "Initial balance cannot exceed $10,000,000")
    .optional(),
});

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await prisma.account.findFirst({
    where: { userId: session.user.id, mode: "SANDBOX", active: true },
    select: {
      id: true,
      name: true,
      slippageBps: true,
      initialBalance: true,
      cashBalance: true,
    },
  });

  if (!account) {
    return NextResponse.json(
      { error: "Sandbox account not found" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    settings: {
      id: account.id,
      name: account.name,
      slippageBps: account.slippageBps,
      initialBalance: Number(account.initialBalance),
      cashBalance: Number(account.cashBalance),
    },
  });
}

export async function PATCH(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:settings:${session.user.id}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = UpdateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { slippageBps, name, initialBalance } = parsed.data;
  if (
    slippageBps === undefined &&
    name === undefined &&
    initialBalance === undefined
  ) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  const account = await prisma.account.findFirst({
    where: { userId: session.user.id, mode: "SANDBOX", active: true },
  });

  if (!account) {
    return NextResponse.json(
      { error: "Sandbox account not found" },
      { status: 404 },
    );
  }

  const updateData: Record<string, unknown> = {};
  if (slippageBps !== undefined) updateData.slippageBps = slippageBps;
  if (name !== undefined) updateData.name = name;
  if (initialBalance !== undefined) updateData.initialBalance = initialBalance;

  const updated = await prisma.account.update({
    where: { id: account.id },
    data: updateData,
    select: {
      id: true,
      name: true,
      slippageBps: true,
      initialBalance: true,
      cashBalance: true,
    },
  });

  return NextResponse.json({
    settings: {
      id: updated.id,
      name: updated.name,
      slippageBps: updated.slippageBps,
      initialBalance: Number(updated.initialBalance),
      cashBalance: Number(updated.cashBalance),
    },
  });
}
