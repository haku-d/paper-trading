import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema, SymbolSchema } from "@/lib/validations/common";

type RouteContext = { params: Promise<{ id: string; symbol: string }> };

// DELETE /api/v1/watchlists/:id/symbols/:symbol — remove a symbol from a watchlist
export async function DELETE(_request: Request, { params }: RouteContext) {
  const requestAuth = await authenticateRequest(_request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`watchlists:remove-symbol:${requestAuth.userId}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const { id: rawId, symbol: rawSymbol } = await params;
  const parsedId = RouteIdSchema.safeParse(rawId);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid watchlist id" }, { status: 400 });
  }
  const id = parsedId.data;

  // Decode in case the symbol contains URL-encoded characters (e.g. %5EGSPC for ^GSPC)
  const parsedSymbol = SymbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!parsedSymbol.success) {
    return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  }
  const symbol = parsedSymbol.data;

  // Verify watchlist ownership
  try {
    const watchlist = await prisma.watchlist.findUnique({ where: { id } });
    if (!watchlist || watchlist.userId !== requestAuth.userId) {
      return NextResponse.json({ error: "Watchlist not found" }, { status: 404 });
    }
  } catch (err) {
    console.error(
      `[DELETE /api/v1/watchlists/${id}/symbols/${symbol}] ownership check`,
      err
    );
    return NextResponse.json({ error: "Failed to verify watchlist" }, { status: 500 });
  }

  try {
    await prisma.watchlistItem.delete({
      where: {
        watchlistId_symbol: { watchlistId: id, symbol },
      },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    // P2025 = record not found
    if (
      err instanceof Error &&
      "code" in err &&
      (err as { code: string }).code === "P2025"
    ) {
      return NextResponse.json(
        { error: "Symbol not found in this watchlist" },
        { status: 404 }
      );
    }

    console.error(`[DELETE /api/v1/watchlists/${id}/symbols/${symbol}]`, err);
    return NextResponse.json({ error: "Failed to remove symbol" }, { status: 500 });
  }
}
