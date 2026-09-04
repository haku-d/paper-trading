import type { PrismaClient } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";

type ReservationClient = Pick<PrismaClient, "$executeRaw">;

export async function reserveCash(
  accountId: string,
  amount: Decimal,
  client: ReservationClient = prisma,
): Promise<boolean> {
  if (amount.lte(0)) return true;

  const updated = await client.$executeRaw`
    UPDATE "Account"
    SET "reservedCash" = "reservedCash" + ${amount}
    WHERE "id" = ${accountId}
      AND ("cashBalance" - "reservedCash") >= ${amount}
  `;

  return Number(updated) === 1;
}

export async function releaseCash(
  accountId: string,
  amount: Decimal,
  client: ReservationClient = prisma,
): Promise<void> {
  if (amount.lte(0)) return;

  await client.$executeRaw`
    UPDATE "Account"
    SET "reservedCash" = GREATEST(0, "reservedCash" - ${amount})
    WHERE "id" = ${accountId}
  `;
}

export async function reserveShares(
  accountId: string,
  symbol: string,
  qty: Decimal,
  client: ReservationClient = prisma,
): Promise<boolean> {
  if (qty.lte(0)) return true;

  const updated = await client.$executeRaw`
    UPDATE "Position"
    SET "reservedQty" = "reservedQty" + ${qty}
    WHERE "accountId" = ${accountId}
      AND "symbol" = ${symbol}
      AND ("quantity" - "reservedQty") >= ${qty}
  `;

  return Number(updated) === 1;
}

export async function releaseShares(
  accountId: string,
  symbol: string,
  qty: Decimal,
  client: ReservationClient = prisma,
): Promise<void> {
  if (qty.lte(0)) return;

  await client.$executeRaw`
    UPDATE "Position"
    SET "reservedQty" = GREATEST(0, "reservedQty" - ${qty})
    WHERE "accountId" = ${accountId}
      AND "symbol" = ${symbol}
  `;
}

export async function releaseOrderReservation(
  order: {
    accountId: string;
    symbol: string;
    reservedCash?: Decimal | null;
    reservedQty?: Decimal | null;
  },
  client: ReservationClient = prisma,
): Promise<void> {
  await releaseCash(order.accountId, new Decimal(order.reservedCash ?? 0), client);
  await releaseShares(order.accountId, order.symbol, new Decimal(order.reservedQty ?? 0), client);
}
