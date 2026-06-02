import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { registerSchema } from "@/lib/validations/auth";
import type { Prisma } from "@prisma/client";
import { rateLimit, requestRateLimitKey } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  try {
    const limited = rateLimit(requestRateLimitKey(req, "auth:register"), {
      limit: 10,
      windowMs: 60_000,
    });
    if (limited) return limited;

    const body = await req.json();

    // Validate input
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors[0]?.message ?? "Invalid input" },
        { status: 400 },
      );
    }

    const { name, email, password } = parsed.data;

    // Check if email is already taken
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return NextResponse.json(
        { error: "An account with this email already exists" },
        { status: 409 },
      );
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 12);

    // Create user + sandbox account + default watchlist in a transaction
    const user = await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const newUser = await tx.user.create({
          data: {
            email,
            name: name ?? null,
            passwordHash,
          },
          select: { id: true, email: true, name: true },
        });

        // Auto-create sandbox account with $100,000 virtual cash
        await tx.account.create({
          data: {
            userId: newUser.id,
            mode: "SANDBOX",
            name: "Paper Account",
            currency: "USD",
            cashBalance: 100000,
            initialBalance: 100000,
          },
        });

        // Auto-create a default watchlist
        await tx.watchlist.create({
          data: {
            userId: newUser.id,
            name: "My Watchlist",
            isDefault: true,
          },
        });

        return newUser;
      },
    );

    return NextResponse.json(
      { user: { id: user.id, email: user.email, name: user.name } },
      { status: 201 },
    );
  } catch (error) {
    console.error("[register]", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
