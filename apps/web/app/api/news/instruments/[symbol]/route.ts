import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { listNewsArticles } from "@/lib/news/queries";

function parseLimit(value: string | null): number {
  const parsed = Number.parseInt(value ?? "50", 10);
  if (!Number.isFinite(parsed)) return 50;
  return Math.max(1, Math.min(parsed, 100));
}

function parseSymbol(value: string): string | null {
  const symbol = value.trim().toUpperCase();
  return /^[A-Z0-9.-]{1,16}$/.test(symbol) ? symbol : null;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ symbol: string }> },
) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = await context.params;
  const symbol = parseSymbol(params.symbol);
  if (!symbol) {
    return NextResponse.json({ error: "Invalid symbol", items: [] }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const items = await listNewsArticles({
    symbol,
    limit: parseLimit(searchParams.get("limit")),
  });

  return NextResponse.json({ symbol, items });
}
