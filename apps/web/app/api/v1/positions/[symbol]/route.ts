// GET    /api/v1/positions/:symbol — get position for a symbol
// DELETE /api/v1/positions/:symbol — close position at market

import { NextResponse } from "next/server";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { Decimal } from "@prisma/client/runtime/library";
import { rateLimit } from "@/lib/rate-limit";
import { SymbolSchema } from "@/lib/validations/common";

type Params = { params: Promise<{ symbol: string }> };

// ─── GET ─────────────────────────────────────────────

export async function GET(req: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { symbol } = await params;
  const parsedSymbol = SymbolSchema.safeParse(decodeURIComponent(symbol));
  if (!parsedSymbol.success) {
    return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  }
  const sym = parsedSymbol.data;

  const account = await resolveAccount(requestAuth, req);

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const position = await prisma.position.findUnique({
    where: { accountId_symbol: { accountId: account.id, symbol: sym } },
  });

  if (!position) {
    return NextResponse.json({ error: "Position not found" }, { status: 404 });
  }

  return NextResponse.json({ position });
}

// ─── DELETE (close position) ──────────────────────────

export async function DELETE(req: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`positions:close:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const { symbol } = await params;
  const parsedSymbol = SymbolSchema.safeParse(decodeURIComponent(symbol));
  if (!parsedSymbol.success) {
    return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  }
  const sym = parsedSymbol.data;

  const account = await resolveAccount(requestAuth, req);

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }
  if (account.mode !== "SANDBOX" || !canAccessAccountMode(requestAuth, account.mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const position = await prisma.position.findUnique({
    where: { accountId_symbol: { accountId: account.id, symbol: sym } },
  });

  if (!position) {
    return NextResponse.json({ error: "Position not found" }, { status: 404 });
  }

  try {
    // Get current price for market close
    const quote = await marketDataService.getQuote(sym);
    const fillPrice = new Decimal(quote.price).toDecimalPlaces(4);
    const qty = new Decimal(position.quantity);

    // Create a market SELL order and fill it immediately
    const order = await prisma.order.create({
      data: {
        accountId: account.id,
        symbol: sym,
        side: "SELL",
        orderType: "MARKET",
        timeInForce: "DAY",
        qty,
        status: "ACCEPTED",
        acceptedAt: new Date(),
      },
      include: { account: true },
    });

    await fillEngine.executeFill(order, fillPrice, qty);

    return NextResponse.json({ message: `Position in ${sym} closed`, fillPrice });
  } catch (err) {
    console.error("[DELETE /api/v1/positions/:symbol]", err);
    return NextResponse.json({ error: "Failed to close position" }, { status: 500 });
  }
}
