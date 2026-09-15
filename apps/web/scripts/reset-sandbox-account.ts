/**
 * Full reset of the sandbox trading account: clear all trade state (orders,
 * fills, attributions, episodes, plans, legs, journal, decisions, analyses,
 * risk reservations, daily risk state, positions, transactions, equity
 * snapshots) and restore the cash balance to the account's `initialBalance`
 * with a fresh DEPOSIT transaction and starting equity snapshot.
 *
 * The user/active profile/version is preserved — only trade state and cash
 * ledger are reset. Profile config (v15 currently, with commission-free
 * defaults) stays active.
 *
 * Usage:
 *   pnpm exec tsx scripts/reset-sandbox-account.ts --accountId <id> [--userId <id>]
 */

import { prisma } from "../lib/db";

type CliArgs = { accountId: string; userId?: string };

function parseArgs(argv: readonly string[]): CliArgs {
  const out: CliArgs = { accountId: "" };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--accountId") out.accountId = String(argv[++i] ?? "");
    else if (arg === "--userId") out.userId = String(argv[++i] ?? "");
    else if (arg === "--help" || arg === "-h") {
      throw new Error(
        "Usage: pnpm exec tsx scripts/reset-sandbox-account.ts --accountId <id> [--userId <id>]",
      );
    }
  }
  if (!out.accountId) {
    throw new Error(
      "Missing --accountId.\n\nUsage: pnpm exec tsx scripts/reset-sandbox-account.ts --accountId <id> [--userId <id>]",
    );
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  const account = await prisma.account.findUnique({
    where: { id: args.accountId },
    select: { id: true, userId: true, initialBalance: true, currency: true },
  });
  if (!account) {
    throw new Error(`Account ${args.accountId} not found.`);
  }
  const userId = args.userId ?? account.userId;
  const initialBalance = account.initialBalance;

  console.log(`Resetting account ${account.id} (user ${userId}) to initial balance ${initialBalance} ${account.currency}…`);

  // Delete in dependency order. Each table can be deleted independently here
  // because Prisma deleteMany operates per-table; foreign keys use `onDelete:
  // Cascade` where appropriate, but a few require manual ordering. We do
  // explicit per-table deletes for clarity.
  const del = async (label: string, fn: () => Promise<{ count: number }>) => {
    const r = await fn();
    console.log(`  ✓ ${label.padEnd(28)} ${r.count} row(s)`);
  };

  await del("FillAttribution", () =>
    prisma.fillAttribution.deleteMany({ where: { trade: { accountId: account.id } } }),
  );
  await del("TradeOrderLeg", () =>
    prisma.tradeOrderLeg.deleteMany({ where: { trade: { accountId: account.id } } }),
  );
  await del("TradeEpisode", () =>
    prisma.tradeEpisode.deleteMany({ where: { accountId: account.id } }),
  );
  await del("TradePlanRecord", () =>
    prisma.tradePlanRecord.deleteMany({ where: { accountId: account.id } }),
  );
  await del("EngineJournalEntry", () =>
    prisma.engineJournalEntry.deleteMany({ where: { accountId: account.id } }),
  );
  // Decision records (SetupSignalRecord, QualityDecisionRecord, ScannerDecisionRecord)
  // are linked to TradePlanRecord via reverse relations but don't carry an
  // `accountId` of their own. Scope them through the related plan.
  await del("SetupSignalRecord", async () => {
    const plans = await prisma.tradePlanRecord.findMany({ where: { accountId: account.id }, select: { signalId: true } });
    const ids = plans.map((p) => p.signalId).filter((id): id is string => Boolean(id));
    if (ids.length === 0) return { count: 0 };
    return prisma.setupSignalRecord.deleteMany({ where: { id: { in: ids } } });
  });
  await del("QualityDecisionRecord", async () => {
    const plans = await prisma.tradePlanRecord.findMany({ where: { accountId: account.id }, select: { qualityDecisionId: true } });
    const ids = plans.map((p) => p.qualityDecisionId).filter((id): id is string => Boolean(id));
    if (ids.length === 0) return { count: 0 };
    return prisma.qualityDecisionRecord.deleteMany({ where: { id: { in: ids } } });
  });
  await del("ScannerDecisionRecord", async () => {
    const plans = await prisma.tradePlanRecord.findMany({ where: { accountId: account.id }, select: { id: true } });
    if (plans.length === 0) return { count: 0 };
    // Scanner decisions are linked to profileVersion/symbol/barTime for plans
    // on this account; we filter via the plan-relative symbol+barTime.
    const planRows = await prisma.tradePlanRecord.findMany({
      where: { accountId: account.id },
      select: { signalId: true },
    });
    const signalIds = planRows.map((p) => p.signalId).filter((id): id is string => Boolean(id));
    if (signalIds.length === 0) return { count: 0 };
    // ScannerDecision rows are keyed by profile/strategy/symbol/barTime and do not
    // carry accountId or signalId, so account-scoped reset cannot safely target them.
    return { count: 0 };
  });
  await del("RiskDecisionRecord", () =>
    prisma.riskDecisionRecord.deleteMany({ where: { accountId: account.id } }),
  );
  await del("TradingEngineAnalysis", () =>
    prisma.tradingEngineAnalysis.deleteMany({ where: { userId } }),
  );
  await del("Fill", () =>
    prisma.fill.deleteMany({ where: { order: { accountId: account.id } } }),
  );
  await del("Order", () =>
    prisma.order.deleteMany({ where: { accountId: account.id } }),
  );
  await del("RiskReservation", () =>
    prisma.riskReservation.deleteMany({ where: { accountId: account.id } }),
  );
  await del("DailyRiskState", () =>
    prisma.dailyRiskState.deleteMany({ where: { accountId: account.id } }),
  );
  await del("ExecutionIntentRecord", () =>
    prisma.executionIntentRecord.deleteMany({ where: { accountId: account.id } }),
  );
  await del("TradeOrderLeg (post-intent cleanup)", () =>
    prisma.tradeOrderLeg.deleteMany({ where: { trade: { accountId: account.id } } }),
  );
  await del("Position", () =>
    prisma.position.deleteMany({ where: { accountId: account.id } }),
  );
  await del("Transaction", () =>
    prisma.transaction.deleteMany({ where: { accountId: account.id } }),
  );
  await del("EquitySnapshot", () =>
    prisma.equitySnapshot.deleteMany({ where: { accountId: account.id } }),
  );

  // Reset cash balance and create the starting DEPOSIT + equity snapshot.
  const now = new Date();
  await prisma.account.update({
    where: { id: account.id },
    data: { cashBalance: initialBalance },
  });
  await prisma.transaction.create({
    data: {
      accountId: account.id,
      type: "DEPOSIT",
      amount: initialBalance,
      balance: initialBalance,
      description: "Account reset — initial deposit",
      occurredAt: now,
    },
  });
  await prisma.equitySnapshot.create({
    data: {
      accountId: account.id,
      equity: Number(initialBalance),
      cash: Number(initialBalance),
      marketValue: 0,
      snapshotAt: now,
    },
  });

  const after = await prisma.account.findUnique({
    where: { id: account.id },
    select: { cashBalance: true, initialBalance: true, currency: true },
  });
  console.log("");
  console.log("✓ Reset complete.");
  console.log(`  Account:    ${account.id}`);
  console.log(`  Currency:   ${after?.currency}`);
  console.log(`  Initial:    ${after?.initialBalance}`);
  console.log(`  Cash now:   ${after?.cashBalance}`);
  console.log("");
  console.log("Active profile (commission-free v15) is preserved. The next autonomous run will start from a clean slate.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
