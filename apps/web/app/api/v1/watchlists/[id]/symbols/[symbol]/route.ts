import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";

type RouteContext = { params: Promise<{ id: string; symbol: string }> };

// DELETE /api/v1/watchlists/:id/symbols/:symbol — remove a symbol from a watchlist
export async function DELETE(_request: Request, { params }: RouteContext) {
  const requestAuth = await authenticateRequest(_request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id, symbol: rawSymbol } = await params;
  // Decode in case the symbol contains URL-encoded characters (e.g. %5EGSPC for ^GSPC)
  const symbol = decodeURIComponent(rawSymbol).toUpperCase();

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
