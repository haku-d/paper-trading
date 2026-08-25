import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { rateLimit, requestRateLimitKey } from "@/lib/rate-limit";
import { accountRequestSchema } from "@/lib/validations/account-request";

const ACCEPTED_MESSAGE =
  "Request received. If this email is eligible, an administrator will review it.";

// POST /api/v1/account-requests — request manual account creation
export async function POST(request: Request) {
  const limited = rateLimit(requestRateLimitKey(request, "account-request"), {
    limit: 5,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = accountRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { email } = parsed.data;

  try {
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (!existingUser) {
      const existingRequest = await prisma.accountRequest.findUnique({
        where: { email },
        select: { id: true, status: true },
      });

      if (!existingRequest) {
        await prisma.accountRequest.create({
          data: { email },
        });
      } else if (existingRequest.status !== "APPROVED") {
        await prisma.accountRequest.update({
          where: { id: existingRequest.id },
          data: {
            status: "PENDING",
            reviewedAt: null,
          },
        });
      }
    }

    return NextResponse.json({ message: ACCEPTED_MESSAGE }, { status: 202 });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return NextResponse.json({ message: ACCEPTED_MESSAGE }, { status: 202 });
    }

    console.error("[POST /api/v1/account-requests]", err);
    return NextResponse.json(
      { error: "Failed to submit account request" },
      { status: 500 },
    );
  }
}
