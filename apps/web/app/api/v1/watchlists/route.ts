import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { CreateWatchlistSchema } from "@/lib/validations/watchlist";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";

// GET /api/v1/watchlists — list all watchlists for the authenticated user
export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const rows = await prisma.watchlist.findMany({
      where: { userId: requestAuth.userId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: {
        id: true,
        name: true,
        isDefault: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { items: true } },
      },
    });

    // Transform Prisma's _count.items → symbolCount for client compatibility
    const watchlists = rows.map(({ _count, ...rest }) => ({
      ...rest,
      symbolCount: _count.items,
    }));

    return NextResponse.json({ watchlists });
  } catch (err) {
    console.error("[GET /api/v1/watchlists]", err);
    return NextResponse.json(
      { error: "Failed to fetch watchlists" },
      { status: 500 },
    );
  }
}

// POST /api/v1/watchlists — create a new watchlist
export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`watchlists:create:${requestAuth.userId}`, {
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

  const parsed = CreateWatchlistSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  try {
    const watchlist = await prisma.watchlist.create({
      data: {
        userId: requestAuth.userId,
        name: parsed.data.name,
      },
    });

    return NextResponse.json({ watchlist }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/v1/watchlists]", err);
    return NextResponse.json(
      { error: "Failed to create watchlist" },
      { status: 500 },
    );
  }
}
