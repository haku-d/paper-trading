import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import {
  updateProfileSchema,
  changePasswordSchema,
} from "@/lib/validations/auth";
import { rateLimit } from "@/lib/rate-limit";

type UserProfileRecord = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  timezone: string;
  currency: string;
  autonomousPaperStartTime: string;
  createdAt?: Date;
};

type UserProfileDelegate = {
  findUnique(args: unknown): Promise<UserProfileRecord | null>;
  update(args: unknown): Promise<UserProfileRecord>;
};

function userProfileDelegate(): UserProfileDelegate {
  return (prisma as unknown as { user: UserProfileDelegate }).user;
}

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await userProfileDelegate().findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      email: true,
      name: true,
      image: true,
      timezone: true,
      currency: true,
      autonomousPaperStartTime: true,
      createdAt: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json({ user });
}

export async function PATCH(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`auth:me:${session.user.id}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Route to password-change handler when currentPassword is present
  if (body && typeof body === "object" && "currentPassword" in body) {
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Validation failed", details: parsed.error.flatten() },
        { status: 422 },
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { passwordHash: true },
    });

    if (!user?.passwordHash) {
      return NextResponse.json(
        { error: "Password change is not available for OAuth accounts" },
        { status: 400 },
      );
    }

    const isValid = await bcrypt.compare(
      parsed.data.currentPassword,
      user.passwordHash,
    );
    if (!isValid) {
      return NextResponse.json(
        { error: "Current password is incorrect" },
        { status: 400 },
      );
    }

    const newHash = await bcrypt.hash(parsed.data.newPassword, 12);
    await prisma.user.update({
      where: { id: session.user.id },
      data: { passwordHash: newHash },
    });

    return NextResponse.json({ success: true });
  }

  // Profile update
  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { name, timezone, currency, autonomousPaperStartTime } = parsed.data;
  const updateData: Record<string, unknown> = {};
  if (name !== undefined) updateData.name = name ?? null;
  if (timezone !== undefined) updateData.timezone = timezone;
  if (currency !== undefined) updateData.currency = currency;
  if (autonomousPaperStartTime !== undefined) updateData.autonomousPaperStartTime = autonomousPaperStartTime;

  if (Object.keys(updateData).length === 0) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  const updated = await userProfileDelegate().update({
    where: { id: session.user.id },
    data: updateData,
    select: {
      id: true,
      email: true,
      name: true,
      image: true,
      timezone: true,
      currency: true,
      autonomousPaperStartTime: true,
    },
  });

  return NextResponse.json({ user: updated });
}
