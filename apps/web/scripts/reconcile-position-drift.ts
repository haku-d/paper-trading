/**
 * Reconcile closed-trade ledger drift.
 *
 * The observation-window sweep (apps/web/lib/trading-engine/observation-window.ts)
 * was extended in Sep 2026 to also drive a market SELL exit order through the
 * fill engine, so the position ledger is decremented when a trade is closed
 * past its observation deadline. That fixes the drift going forward.
 *
 * For trades that were force-closed before the fix landed, the trade episode
 * is `CLOSED` with `exitReason = window_expired` but the position ledger still
 * shows a positive quantity. This script:
 *
 *   1. Finds all such drifted positions.
 *   2. Places a market SELL order with a stable idempotency key per plan.
 *   3. Drives the order through the fill engine via processNewOrder.
 *   4. Emits a `LEDGER_DRIFT_RECONCILED` journal event for each fix.
 *
 * Run with:
 *
 *   pnpm --filter web reconcile:position-drift
 *
 * Optional flags:
 *
 *   --dry-run       Detect drift and print findings, do not place orders.
 *   --user-id <id>  Restrict to a single user.
 *   --account-id <id>  Restrict to a single account.
 */
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { journalLedgerDriftReconciled } from "@/lib/trading-engine/journal";

interface DriftRow {
  tradeId: string;
  accountId: string;
  userId: string;
  planId: string;
  symbol: string;
  positionQty: string;
  reservedQty: string;
}

function parseArgs(argv: string[]) {
  const args = { dryRun: false, userId: null as string | null, accountId: null as string | null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--dry-run") args.dryRun = true;
    if (flag === "--user-id") args.userId = argv[++i] ?? null;
    if (flag === "--account-id") args.accountId = argv[++i] ?? null;
  }
  return args;
}

async function findDriftedPositions(filter: { userId?: string | null; accountId?: string | null }): Promise<DriftRow[]> {
  const conditions: string[] = [];
  const params: Array<string> = [];
  if (filter.accountId) {
    params.push(filter.accountId);
    conditions.push(`AND t."accountId" = $${params.length + 1}`);
  }
  if (filter.userId) {
    params.push(filter.userId);
    conditions.push(`AND a."userId" = $${params.length + 1}`);
  }
  const whereClause = conditions.join("\n       ");

  const rows = await prisma.$queryRawUnsafe<Array<{
    tradeId: string;
    accountId: string;
    userId: string;
    planId: string;
    symbol: string;
    positionQty: import("@prisma/client/runtime/library").Decimal;
    reservedQty: import("@prisma/client/runtime/library").Decimal;
  }>>(
    `SELECT t."id" AS "tradeId",
            t."accountId" AS "accountId",
            a."userId" AS "userId",
            t."planId" AS "planId",
            t."symbol" AS "symbol",
            p."quantity" AS "positionQty",
            p."reservedQty" AS "reservedQty"
     FROM "trade_episodes" t
     JOIN "Account" a ON a."id" = t."accountId"
     LEFT JOIN "Position" p ON p."accountId" = t."accountId" AND p."symbol" = t."symbol"
     WHERE t."status" = 'CLOSED'
       AND t."exitReason" = 'window_expired'
       AND p."quantity" IS NOT NULL
       AND p."quantity" > 0
       ${whereClause}`,
    ...params,
  );
  return rows.map((row) => ({
    tradeId: row.tradeId,
    accountId: row.accountId,
    userId: row.userId,
    planId: row.planId,
    symbol: row.symbol,
    positionQty: row.positionQty.toString(),
    reservedQty: (row.reservedQty ?? new Decimal(0)).toString(),
  }));
}

async function reconcileOne(row: DriftRow, dryRun: boolean): Promise<{ orderId: string | null }> {
  const clientOrderId = `ledger-drift-exit:${row.planId}`;
  const openQty = new Decimal(row.positionQty).sub(new Decimal(row.reservedQty));
  if (openQty.lte(0)) return { orderId: null };

  if (dryRun) {
    console.log("[reconcile:position-drift] (dry-run) would place market SELL", {
      accountId: row.accountId,
      symbol: row.symbol,
      qty: openQty.toFixed(8),
      clientOrderId,
    });
    return { orderId: null };
  }

  const order = await prisma.order.upsert({
    where: { clientOrderId },
    create: {
      accountId: row.accountId,
      clientOrderId,
      symbol: row.symbol,
      side: "SELL",
      orderType: "MARKET",
      timeInForce: "DAY",
      extendedHours: false,
      qty: openQty.toFixed(8),
      limitPrice: null,
      stopPrice: null,
      reservedCash: new Decimal(0),
      reservedQty: openQty.toFixed(8),
      status: "PENDING_NEW",
    },
    update: {},
    select: { id: true },
  });

  await fillEngine.processNewOrder(order.id);

  // Look up the resulting fill for the journal payload.
  const fill = await prisma.fill.findFirst({
    where: { orderId: order.id },
    orderBy: { filledAt: "desc" },
    select: { price: true },
  });

  await journalLedgerDriftReconciled({
    userId: row.userId,
    accountId: row.accountId,
    tradeId: row.tradeId,
    planId: row.planId,
    symbol: row.symbol,
    driftedPositionQty: row.positionQty,
    exitOrderId: order.id,
    exitFillPrice: fill ? fill.price.toString() : null,
    occurredAt: new Date(),
  });

  console.log("[reconcile:position-drift] Reconciled ledger drift", {
    tradeId: row.tradeId,
    accountId: row.accountId,
    symbol: row.symbol,
    orderId: order.id,
    fillPrice: fill?.price?.toString() ?? null,
  });

  return { orderId: order.id };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[reconcile:position-drift] Starting${args.dryRun ? " (dry-run)" : ""}`);

  const rows = await findDriftedPositions({
    userId: args.userId,
    accountId: args.accountId,
  });

  if (rows.length === 0) {
    console.log("[reconcile:position-drift] No drift detected.");
    return;
  }

  console.log(`[reconcile:position-drift] Found ${rows.length} drifted trade(s):`);
  for (const row of rows) {
    console.log("  -", {
      tradeId: row.tradeId,
      accountId: row.accountId,
      symbol: row.symbol,
      positionQty: row.positionQty,
    });
  }

  for (const row of rows) {
    try {
      await reconcileOne(row, args.dryRun);
    } catch (error) {
      console.error(`[reconcile:position-drift] Failed to reconcile trade ${row.tradeId}:`, error);
    }
  }

  console.log("[reconcile:position-drift] Done.");
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error) => {
    console.error("[reconcile:position-drift] Fatal error:", error);
    await prisma.$disconnect();
    process.exit(1);
  });
