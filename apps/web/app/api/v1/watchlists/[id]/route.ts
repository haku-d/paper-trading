import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { UpdateWatchlistSchema } from "@/lib/validations/watchlist";
import { marketDataService } from "@/lib/market-data/market-data-service";
import type { Quote } from "@/lib/market-data/types";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";

type RouteContext = { params: Promise<{ id: string }> };

// ─────────────────────────────────────────────────────
// GET /api/v1/watchlists/:id
// Returns the watchlist with its items, each enriched with a live quote
// ─────────────────────────────────────────────────────
export async function GET(_request: Request, { params }: RouteContext) {
  const requestAuth = await authenticateRequest(_request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid watchlist id" }, { status: 400 });
  }
  const id = parsedId.data;

  try {
    const watchlist = await prisma.watchlist.findUnique({
      where: { id },
      include: {
        items: { orderBy: { addedAt: "asc" } },
      },
    });

    if (!watchlist || watchlist.userId !== requestAuth.userId) {
      return NextResponse.json({ error: "Watchlist not found" }, { status: 404 });
    }

    // Fetch live quotes for all symbols in the watchlist
    const symbols = watchlist.items.map((item) => item.symbol);
    const quotesMap = new Map<string, Quote>();

    if (symbols.length > 0) {
      try {
        const quotes = await marketDataService.getQuotes(symbols);
        for (const quote of quotes) {
          quotesMap.set(quote.symbol, quote);
        }
      } catch (err) {
        // Non-fatal — items will have quote: null
        console.warn(`[GET /api/v1/watchlists/${id}] Quote fetch failed:`, err);
      }
    }

    const enrichedItems = watchlist.items.map((item) => ({
      id: item.id,
      symbol: item.symbol,
      addedAt: item.addedAt,
      quote: quotesMap.get(item.symbol) ?? null,
    }));

    return NextResponse.json({
      watchlist: {
        id: watchlist.id,
        name: watchlist.name,
        isDefault: watchlist.isDefault,
        createdAt: watchlist.createdAt,
        updatedAt: watchlist.updatedAt,
        items: enrichedItems,
      },
    });
  } catch (err) {
    console.error(`[GET /api/v1/watchlists/${id}]`, err);
    return NextResponse.json({ error: "Failed to fetch watchlist" }, { status: 500 });
  }
}

// ─────────────────────────────────────────────────────
// PATCH /api/v1/watchlists/:id
// Update the watchlist name
// ─────────────────────────────────────────────────────
export async function PATCH(request: Request, { params }: RouteContext) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`watchlists:update:${requestAuth.userId}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid watchlist id" }, { status: 400 });
  }
  const id = parsedId.data;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = UpdateWatchlistSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 }
    );
  }

  try {
    // Verify ownership before update
    const existing = await prisma.watchlist.findUnique({ where: { id } });
    if (!existing || existing.userId !== requestAuth.userId) {
      return NextResponse.json({ error: "Watchlist not found" }, { status: 404 });
    }

    const watchlist = await prisma.watchlist.update({
      where: { id },
      data: { name: parsed.data.name },
    });

    return NextResponse.json({ watchlist });
  } catch (err) {
    console.error(`[PATCH /api/v1/watchlists/${id}]`, err);
    return NextResponse.json({ error: "Failed to update watchlist" }, { status: 500 });
  }
}

// ─────────────────────────────────────────────────────
// DELETE /api/v1/watchlists/:id
// Delete the watchlist and all its items (cascade)
// ─────────────────────────────────────────────────────
export async function DELETE(_request: Request, { params }: RouteContext) {
  const requestAuth = await authenticateRequest(_request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`watchlists:delete:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid watchlist id" }, { status: 400 });
  }
  const id = parsedId.data;

  try {
    // Verify ownership before deletion
    const existing = await prisma.watchlist.findUnique({ where: { id } });
    if (!existing || existing.userId !== requestAuth.userId) {
      return NextResponse.json({ error: "Watchlist not found" }, { status: 404 });
    }

    await prisma.watchlist.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(`[DELETE /api/v1/watchlists/${id}]`, err);
    return NextResponse.json({ error: "Failed to delete watchlist" }, { status: 500 });
  }
}
