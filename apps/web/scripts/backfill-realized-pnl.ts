/**
 * One-off backfill for closed trade episodes where `realizedPnl` was never
 * written by the engine. The fix in trade-lifecycle.ts/storeRealizedPnlFromAttributions
 * now writes it for any new trade close; this script computes the same number
 * for trades that already closed before the fix and writes it back.
 *
 * Usage: pnpm exec tsx scripts/backfill-realized-pnl.ts --accountId <id>
 */

import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "../lib/db";

const ENTRY_ROLES = new Set<string>(["ENTRY"]);
const EXIT_ROLES = new Set<string>([
  "PROTECTIVE_STOP",
  "TARGET",
  "TIME_EXIT",
  "EMERGENCY_EXIT",
]);

function parseArgs(argv: readonly string[]): { accountId?: string; assumeFreeCommission?: boolean } {
  const out: { accountId?: string; assumeFreeCommission?: boolean } = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--accountId") out.accountId = String(argv[++i] ?? "");
    else if (arg === "--assume-free-commission") out.assumeFreeCommission = true;
    else if (arg === "--help" || arg === "-h") {
      throw new Error(
        "Usage: pnpm exec tsx scripts/backfill-realized-pnl.ts [--accountId <id>] [--assume-free-commission]",
      );
    }
  }
  return out;
}

async function computeAndWrite(
  tradeId: string,
  options: { assumeFreeCommission?: boolean } = {},
): Promise<{ updated: boolean; reason: string }> {
  // 1. Pull fills via FillAttribution (the normal path for entry + plan exits).
  const attributions = await prisma.fillAttribution.findMany({
    where: { tradeId },
    include: { orderLeg: true },
  });

  // 2. Look up the trade to find its planId, then also pull any "window-expired-exit"
  //    sweep orders and their fills (pre-fix backfill path).
  const trade = await prisma.tradeEpisode.findUnique({
    where: { id: tradeId },
    select: { planId: true, openedAt: true, closedAt: true, accountId: true, symbol: true },
  });
  if (!trade) return { updated: false, reason: "trade not found" };

  const sweepOrders = await prisma.order.findMany({
    where: { clientOrderId: { startsWith: `window-expired-exit:${trade.planId}` } },
    select: { id: true },
  });
  const sweepOrderIds = sweepOrders.map((o) => o.id);

  type FillRow = { side: string; qty: Decimal; price: Decimal; commission: Decimal; source: "attr" | "sweep" };

  const fills: FillRow[] = [];

  for (const attribution of attributions ?? []) {
    const qty = new Decimal(attribution.qty);
    if (qty.lte(0)) continue;
    fills.push({
      side: "", // derived from orderLeg role later
      qty,
      price: new Decimal(attribution.price),
      commission: new Decimal(attribution.commission),
      source: "attr",
    });
  }

  // Pull sweep fills directly from `Fill` (no FillAttribution row exists for them pre-fix).
  if (sweepOrderIds.length > 0) {
    const sweepFills = await prisma.fill.findMany({
      where: { orderId: { in: sweepOrderIds } },
    });
    for (const sf of sweepFills) {
      const order = await prisma.order.findUnique({ where: { id: sf.orderId }, select: { side: true } });
      if (!order) continue;
      const qty = new Decimal(sf.qty);
      if (qty.lte(0)) continue;
      fills.push({
        side: order.side,
        qty,
        price: new Decimal(sf.price),
        commission: new Decimal(sf.commission),
        source: "sweep",
      });
    }
  }

  if (fills.length === 0) {
    return { updated: false, reason: "no fills yet" };
  }

  // 3. Classify each fill as entry or exit:
  //    - attributed fills: by orderLeg.role
  //    - sweep fills: by order.side (BUY=entry, SELL=exit)
  let totalCommission = new Decimal(0);
  let entryNotional = new Decimal(0);
  let entryQty = new Decimal(0);
  let exitNotional = new Decimal(0);
  let exitQty = new Decimal(0);
  let attribIndex = 0;

  for (const attribution of attributions ?? []) {
    const qty = new Decimal(attribution.qty);
    if (qty.lte(0)) continue;
    const price = new Decimal(attribution.price);
    const commission = new Decimal(attribution.commission);
    if (!options.assumeFreeCommission) {
      totalCommission = totalCommission.plus(commission);
    }
    const role = attribution.orderLeg?.role;
    if (role && ENTRY_ROLES.has(role)) {
      entryNotional = entryNotional.plus(qty.times(price));
      entryQty = entryQty.plus(qty);
    } else if (role && EXIT_ROLES.has(role)) {
      exitNotional = exitNotional.plus(qty.times(price));
      exitQty = exitQty.plus(qty);
    }
    attribIndex += 1;
  }

  // Sweep fills: classify by side
  for (const f of fills) {
    if (f.source !== "sweep") continue;
    if (!options.assumeFreeCommission) {
      totalCommission = totalCommission.plus(f.commission);
    }
    if (f.side === "BUY") {
      entryNotional = entryNotional.plus(f.qty.times(f.price));
      entryQty = entryQty.plus(f.qty);
    } else if (f.side === "SELL") {
      exitNotional = exitNotional.plus(f.qty.times(f.price));
      exitQty = exitQty.plus(f.qty);
    }
  }

  if (entryQty.lte(0) || exitQty.lte(0)) {
    return { updated: false, reason: "missing entry or exit fills" };
  }

  const entryVwap = entryNotional.div(entryQty).toDecimalPlaces(6);
  const exitVwap = exitNotional.div(exitQty).toDecimalPlaces(6);
  const matchedQty = Decimal.min(entryQty, exitQty);
  const grossPnl = exitVwap.sub(entryVwap).mul(matchedQty);
  const realizedPnl = grossPnl.sub(totalCommission).toDecimalPlaces(4);

  await prisma.tradeEpisode.update({
    where: { id: tradeId },
    data: { realizedPnl },
  });

  return { updated: true, reason: realizedPnl.toFixed(4) };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  const trades = await prisma.tradeEpisode.findMany({
    where: {
      status: "CLOSED",
      ...(args.accountId ? { accountId: args.accountId } : {}),
    },
    orderBy: { openedAt: "asc" },
    select: { id: true, symbol: true, status: true, realizedPnl: true, exitReason: true },
  });

  console.log(`Found ${trades.length} closed trade(s)${args.accountId ? ` for accountId=${args.accountId}` : ""}.`);

  let updated = 0;
  let skipped = 0;
  const mode = args.assumeFreeCommission ? " (assuming $0 commissions)" : "";
  for (const trade of trades) {
    const current = trade.realizedPnl.toString();
    const result = await computeAndWrite(trade.id, { assumeFreeCommission: args.assumeFreeCommission });
    if (result.updated) {
      console.log(`  ${trade.symbol.padEnd(8)} ${trade.id}  realizedPnl: ${current} -> ${result.reason}${mode}  (exitReason=${trade.exitReason})`);
      updated += 1;
    } else {
      console.log(`  ${trade.symbol.padEnd(8)} ${trade.id}  skipped: ${result.reason}${mode}`);
      skipped += 1;
    }
  }

  console.log(`Updated ${updated} trade(s); skipped ${skipped}${mode}.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
