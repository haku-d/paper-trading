import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { AddSymbolSchema } from "@/lib/validations/watchlist";
import { Prisma } from "@prisma/client";
import { authenticateRequest } from "@/lib/auth/request-auth";

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/v1/watchlists/:id/symbols — add a symbol to the watchlist
export async function POST(request: Request, { params }: RouteContext) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = AddSymbolSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 }
    );
  }

  // Verify watchlist ownership
  try {
    const watchlist = await prisma.watchlist.findUnique({ where: { id } });
    if (!watchlist || watchlist.userId !== requestAuth.userId) {
      return NextResponse.json({ error: "Watchlist not found" }, { status: 404 });
    }
  } catch (err) {
    console.error(`[POST /api/v1/watchlists/${id}/symbols] ownership check`, err);
    return NextResponse.json({ error: "Failed to verify watchlist" }, { status: 500 });
  }

  try {
    const item = await prisma.watchlistItem.create({
      data: {
        watchlistId: id,
        symbol: parsed.data.symbol,
      },
    });

    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    // Unique constraint violation — symbol already in watchlist
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "Symbol already exists in this watchlist" },
        { status: 409 }
      );
    }

    console.error(`[POST /api/v1/watchlists/${id}/symbols]`, err);
    return NextResponse.json({ error: "Failed to add symbol" }, { status: 500 });
  }
}
