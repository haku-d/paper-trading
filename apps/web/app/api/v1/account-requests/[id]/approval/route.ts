import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { auth } from "@/auth";
import { isAdminEmail } from "@/lib/auth/admin";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";
import { approveAccountRequestSchema } from "@/lib/validations/account-request";

type Params = { params: Promise<{ id: string }> };

// POST /api/v1/account-requests/:id/approval — create a user from a pending account request
export async function POST(request: Request, { params }: Params) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!isAdminEmail(session.user.email)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const limited = rateLimit(`account-requests:approve:${session.user.id}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json(
      { error: "Invalid account request id" },
      { status: 400 },
    );
  }
  const id = parsedId.data;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = approveAccountRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const initialBalance = parsed.data.initialBalance.toFixed(4);
  const reviewedAt = new Date();

  try {
    const result = await prisma.$transaction(async (tx) => {
      const accountRequest = await tx.accountRequest.findUnique({
        where: { id },
        select: { id: true, email: true, status: true },
      });

      if (!accountRequest) {
        return { type: "not-found" as const };
      }

      if (accountRequest.status === "APPROVED") {
        return { type: "already-approved" as const };
      }

      if (accountRequest.status !== "PENDING") {
        return { type: "not-pending" as const };
      }

      const existingUser = await tx.user.findUnique({
        where: { email: accountRequest.email },
        select: { id: true },
      });

      if (existingUser) {
        return { type: "user-exists" as const };
      }

      const user = await tx.user.create({
        data: {
          email: accountRequest.email,
          passwordHash,
        },
        select: { id: true, email: true, name: true },
      });

      const account = await tx.account.create({
        data: {
          userId: user.id,
          mode: "SANDBOX",
          name: "Paper Account",
          currency: "USD",
          cashBalance: initialBalance,
          initialBalance,
        },
        select: {
          id: true,
          name: true,
          mode: true,
          currency: true,
          cashBalance: true,
          initialBalance: true,
        },
      });

      await tx.watchlist.create({
        data: {
          userId: user.id,
          name: "My Watchlist",
          isDefault: true,
        },
      });

      const updatedRequest = await tx.accountRequest.update({
        where: { id: accountRequest.id },
        data: {
          status: "APPROVED",
          reviewedAt,
          note: "Account created manually by administrator.",
        },
        select: {
          id: true,
          email: true,
          status: true,
          reviewedAt: true,
          updatedAt: true,
        },
      });

      return {
        type: "created" as const,
        user,
        account,
        accountRequest: updatedRequest,
      };
    });

    if (result.type === "not-found") {
      return NextResponse.json(
        { error: "Account request not found" },
        { status: 404 },
      );
    }

    if (result.type === "already-approved") {
      return NextResponse.json(
        { error: "Account request has already been approved" },
        { status: 409 },
      );
    }

    if (result.type === "not-pending") {
      return NextResponse.json(
        { error: "Only pending account requests can be approved" },
        { status: 409 },
      );
    }

    if (result.type === "user-exists") {
      return NextResponse.json(
        { error: "A user with this email already exists" },
        { status: 409 },
      );
    }

    return NextResponse.json(
      {
        user: result.user,
        account: result.account,
        accountRequest: result.accountRequest,
      },
      { status: 201 },
    );
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "A user or account request with this email already exists" },
        { status: 409 },
      );
    }

    console.error("[POST /api/v1/account-requests/:id/approval]", err);
    return NextResponse.json(
      { error: "Failed to create account from request" },
      { status: 500 },
    );
  }
}
