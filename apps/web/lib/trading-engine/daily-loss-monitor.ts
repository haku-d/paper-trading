import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { DEFAULT_TRADING_PROFILE, type RuntimeTradingProfileSnapshot } from "./trading-profile";
import { getXtseSession } from "./xtse-calendar";

export const ENGINE_DAILY_LOSS_LIMIT_EXCEEDED = "ENGINE_DAILY_LOSS_LIMIT_EXCEEDED";

export type DailyLossMonitorResult =
  | {
      outcome: "OK";
      accountId: string;
      baselineEquity: string;
      currentEquity: string;
      lossAmount: string;
      lossPercent: number;
      thresholdPercent: number;
    }
  | {
      outcome: "HALTED";
      accountId: string;
      killSwitchId: string;
      created: boolean;
      baselineEquity: string;
      currentEquity: string;
      lossAmount: string;
      lossPercent: number;
      thresholdPercent: number;
    }
  | { outcome: "SKIPPED"; accountId: string; reason: "ACCOUNT_NOT_FOUND" | "BASELINE_UNAVAILABLE" };

type DailyLossMonitorPrisma = Omit<typeof prisma, "account" | "position" | "equitySnapshot" | "engineKillSwitch"> & {
  account: { findUnique(args: unknown): Promise<{ id: string; cashBalance: Decimal; initialBalance: Decimal | null } | null> };
  position: { findMany(args: unknown): Promise<Array<{ symbol: string; quantity: Decimal; averageCost: Decimal; currentPrice: Decimal | null; marketValue: Decimal | null }>> };
  equitySnapshot: { findFirst(args: unknown): Promise<{ equity: Decimal | number | string } | null> };
  engineKillSwitch: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
    create(args: unknown): Promise<{ id: string }>;
  };
};

function db(): DailyLossMonitorPrisma {
  return prisma as unknown as DailyLossMonitorPrisma;
}

function decimal(value: Decimal | string | number | null | undefined): Decimal {
  return new Decimal(value ?? 0);
}

function decimalString(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

async function getBaselineEquity(input: { accountId: string; fallback: Decimal; now: Date }): Promise<Decimal | null> {
  const session = getXtseSession(input.now);
  const snapshot = await db().equitySnapshot.findFirst({
    where: {
      accountId: input.accountId,
      ...(session.openAt ? { snapshotAt: { gte: session.openAt, lte: input.now } } : {}),
    },
    orderBy: { snapshotAt: "asc" },
    select: { equity: true },
  });

  if (snapshot) return decimal(snapshot.equity);
  return input.fallback.gt(0) ? input.fallback : null;
}

async function calculateCurrentEquity(input: { accountCash: Decimal; accountId: string }): Promise<Decimal> {
  const positions = await db().position.findMany({ where: { accountId: input.accountId } });
  if (positions.length === 0) return input.accountCash;

  const symbols = [...new Set(positions.map((position) => position.symbol.toUpperCase()))];
  const quotes = await marketDataService.getQuotes(symbols);
  const quoteMap = new Map(quotes.map((quote) => [quote.symbol.toUpperCase(), quote.price]));
  const marketValue = positions.reduce((sum, position) => {
    const quantity = decimal(position.quantity);
    const explicitMarketValue = position.marketValue === null ? null : decimal(position.marketValue);
    const quotePrice = quoteMap.get(position.symbol.toUpperCase());
    const fallbackPrice = decimal(position.currentPrice ?? position.averageCost).toNumber();
    const price = quotePrice ?? fallbackPrice;
    return sum.plus(explicitMarketValue ?? quantity.mul(price));
  }, new Decimal(0));

  return input.accountCash.plus(marketValue);
}

async function activateDailyLossKillSwitch(input: {
  accountId: string;
  metadata: Record<string, string | number>;
  now: Date;
}): Promise<{ id: string; created: boolean }> {
  const existing = await db().engineKillSwitch.findFirst({
    where: {
      scope: "ACCOUNT",
      accountId: input.accountId,
      active: true,
      reasonCode: ENGINE_DAILY_LOSS_LIMIT_EXCEEDED,
    },
    select: { id: true },
  });
  if (existing) return { id: existing.id, created: false };

  const created = await db().engineKillSwitch.create({
    data: {
      scope: "ACCOUNT",
      accountId: input.accountId,
      active: true,
      reasonCode: ENGINE_DAILY_LOSS_LIMIT_EXCEEDED,
      reason: "Daily account loss limit exceeded; autonomous entries paused",
      metadata: input.metadata,
      activatedBy: null,
      activatedAt: input.now,
    },
    select: { id: true },
  });
  return { id: created.id, created: true };
}

export async function monitorAccountDailyLoss(input: {
  accountId: string;
  profile?: RuntimeTradingProfileSnapshot;
  thresholdPercent?: number;
  now?: Date;
}): Promise<DailyLossMonitorResult> {
  const now = input.now ?? new Date();
  const account = await db().account.findUnique({
    where: { id: input.accountId },
    select: { id: true, cashBalance: true, initialBalance: true },
  });
  if (!account) return { outcome: "SKIPPED", accountId: input.accountId, reason: "ACCOUNT_NOT_FOUND" };

  const profile = input.profile ?? DEFAULT_TRADING_PROFILE;
  const thresholdPercent = input.thresholdPercent ?? profile.risk.maxDailyLossPct ?? 2;
  const accountCash = decimal(account.cashBalance);
  const baseline = await getBaselineEquity({
    accountId: account.id,
    fallback: decimal(account.initialBalance ?? account.cashBalance),
    now,
  });
  if (!baseline || baseline.lte(0)) return { outcome: "SKIPPED", accountId: account.id, reason: "BASELINE_UNAVAILABLE" };

  const currentEquity = await calculateCurrentEquity({ accountCash, accountId: account.id });
  const lossAmount = Decimal.max(baseline.minus(currentEquity), 0);
  const lossPercent = lossAmount.div(baseline).mul(100).toNumber();
  const metadata = {
    baselineEquity: decimalString(baseline),
    currentEquity: decimalString(currentEquity),
    lossAmount: decimalString(lossAmount),
    lossPercent,
    thresholdPercent,
    checkedAt: now.toISOString(),
  };

  if (lossPercent >= thresholdPercent) {
    const killSwitch = await activateDailyLossKillSwitch({ accountId: account.id, metadata, now });
    return {
      outcome: "HALTED",
      accountId: account.id,
      killSwitchId: killSwitch.id,
      created: killSwitch.created,
      baselineEquity: metadata.baselineEquity,
      currentEquity: metadata.currentEquity,
      lossAmount: metadata.lossAmount,
      lossPercent,
      thresholdPercent,
    };
  }

  return {
    outcome: "OK",
    accountId: account.id,
    baselineEquity: metadata.baselineEquity,
    currentEquity: metadata.currentEquity,
    lossAmount: metadata.lossAmount,
    lossPercent,
    thresholdPercent,
  };
}
