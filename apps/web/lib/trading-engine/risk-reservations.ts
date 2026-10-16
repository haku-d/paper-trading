import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { RISK_REJECTION_REASON_CODES, RiskDecision } from "./risk-policy";

export type RiskReservationRecord = {
  id: string;
  accountId: string;
  riskDecisionId: string;
  sessionId: string | null;
  idempotencyKey: string;
  symbol: string;
  status: "ACTIVE" | "CONSUMED" | "RELEASED" | "EXPIRED";
  quantity: Decimal;
  riskAmount: Decimal;
  cashAmount: Decimal;
  expiresAt: Date;
  consumedAt: Date | null;
  releasedAt: Date | null;
  releaseReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type RiskReservationModel = {
  findUnique(args: unknown): Promise<RiskReservationRecord | null>;
  findMany(args: unknown): Promise<RiskReservationRecord[]>;
  create(args: unknown): Promise<RiskReservationRecord>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

type DailyRiskStateModel = {
  upsert(args: unknown): Promise<unknown>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

type EngineKillSwitchRecord = {
  id: string;
  scope: "GLOBAL" | "ACCOUNT" | "STRATEGY";
  accountId: string | null;
  strategyVersionId: string | null;
  active: boolean;
  reasonCode: string;
  reason: string;
  activatedAt: Date;
};

type EngineKillSwitchModel = {
  findMany(args: unknown): Promise<EngineKillSwitchRecord[]>;
  create(args: unknown): Promise<EngineKillSwitchRecord>;
  updateMany(args: unknown): Promise<{ count: number }>;
};

type RiskReservationPrisma = Omit<
  typeof prisma,
  "riskReservation" | "dailyRiskState" | "engineKillSwitch" | "$transaction" | "$queryRawUnsafe"
> & {
  riskReservation: RiskReservationModel;
  dailyRiskState: DailyRiskStateModel;
  engineKillSwitch: EngineKillSwitchModel;
  $transaction<T>(fn: (tx: RiskReservationPrisma) => Promise<T>): Promise<T>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};

function db(): RiskReservationPrisma {
  return prisma as unknown as RiskReservationPrisma;
}

function decimalString(value: Decimal | string | number): string {
  return new Decimal(value).toFixed(4);
}

export async function getActiveEngineKillSwitches(input: {
  accountId: string;
  strategyVersionId?: string | null;
}): Promise<EngineKillSwitchRecord[]> {
  return db().engineKillSwitch.findMany({
    where: {
      active: true,
      OR: [
        { scope: "GLOBAL" },
        { scope: "ACCOUNT", accountId: input.accountId },
        ...(input.strategyVersionId ? [{ scope: "STRATEGY", strategyVersionId: input.strategyVersionId }] : []),
      ],
    },
    orderBy: { activatedAt: "asc" },
  });
}

export async function getEngineExecutionPermissions(input: {
  accountId: string;
  strategyVersionId?: string | null;
}): Promise<{
  entriesAllowed: boolean;
  entryCancellationAllowed: boolean;
  exitProtectionAllowed: boolean;
  reasonCodes: string[];
}> {
  const activeSwitches = await getActiveEngineKillSwitches(input);
  const paused = activeSwitches.length > 0;

  return {
    entriesAllowed: !paused,
    entryCancellationAllowed: true,
    exitProtectionAllowed: true,
    reasonCodes: activeSwitches.map((killSwitch) => killSwitch.reasonCode),
  };
}

export async function activateEngineKillSwitch(input: {
  scope: "GLOBAL" | "ACCOUNT" | "STRATEGY";
  reasonCode: string;
  reason: string;
  accountId?: string | null;
  strategyVersionId?: string | null;
  metadata?: unknown;
  activatedBy?: string | null;
  now?: Date;
}): Promise<EngineKillSwitchRecord> {
  return db().engineKillSwitch.create({
    data: {
      scope: input.scope,
      accountId: input.accountId ?? null,
      strategyVersionId: input.strategyVersionId ?? null,
      active: true,
      reasonCode: input.reasonCode,
      reason: input.reason,
      metadata: input.metadata ?? {},
      activatedBy: input.activatedBy ?? null,
      activatedAt: input.now ?? new Date(),
    },
  });
}

export async function clearEngineKillSwitch(input: {
  id: string;
  clearedBy?: string | null;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const updated = await db().engineKillSwitch.updateMany({
    where: { id: input.id, active: true },
    data: {
      active: false,
      clearedBy: input.clearedBy ?? null,
      clearedAt: now,
    },
  });
  return updated.count === 1;
}

export async function reserveRiskForApprovedDecision(input: {
  riskDecisionId: string;
  idempotencyKey: string;
  accountId: string;
  sessionId: string;
  symbol: string;
  strategyVersionId?: string | null;
  maxOpenPositions?: number;
  decision: RiskDecision;
  now?: Date;
}): Promise<
  | { outcome: "RESERVED"; reservation: RiskReservationRecord; created: boolean }
  | { outcome: "REJECTED"; reasonCodes: string[] }
> {
  const now = input.now ?? new Date();
  if (input.decision.outcome !== "APPROVE") {
    return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid] };
  }
  const approvedDecision = input.decision;
  if (new Date(approvedDecision.expiresAt).getTime() <= now.getTime()) {
    return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.staleInputs] };
  }

  return db().$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE', input.accountId);

    const killSwitchScopes: unknown[] = [
      { scope: "GLOBAL" },
      { scope: "ACCOUNT", accountId: input.accountId },
    ];
    if (input.strategyVersionId) {
      killSwitchScopes.push({ scope: "STRATEGY", strategyVersionId: input.strategyVersionId });
    }

    const activeSwitches = await (tx.engineKillSwitch as EngineKillSwitchModel).findMany({
      where: {
        active: true,
        OR: killSwitchScopes,
      },
      orderBy: { activatedAt: "asc" },
    });
    if (activeSwitches.length > 0) {
      return { outcome: "REJECTED", reasonCodes: activeSwitches.map((killSwitch) => killSwitch.reasonCode) };
    }

    const existing = await tx.riskReservation.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      return { outcome: "RESERVED", reservation: existing, created: false };
    }

    if (input.maxOpenPositions !== undefined) {
      const [positions, reservations] = await Promise.all([
        tx.position.findMany({
          where: { accountId: input.accountId, quantity: { gt: 0 } },
          select: { symbol: true },
        }),
        tx.riskReservation.findMany({
          where: {
            accountId: input.accountId,
            OR: [
              { status: "CONSUMED" },
              { status: "ACTIVE", expiresAt: { gt: now } },
            ],
          },
          select: { symbol: true },
        }),
      ]);
      const occupiedSymbols = new Set([
        ...positions.map((position) => position.symbol),
        ...reservations.map((reservation) => reservation.symbol),
      ]);
      if (occupiedSymbols.size >= input.maxOpenPositions) {
        return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.maxPositionsExceeded] };
      }
    }

    const reservation = await tx.riskReservation.create({
      data: {
        accountId: input.accountId,
        riskDecisionId: input.riskDecisionId,
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        symbol: input.symbol,
        status: "ACTIVE",
        quantity: approvedDecision.approvedQty,
        riskAmount: approvedDecision.riskAmount,
        cashAmount: approvedDecision.buyingPowerRequired,
        expiresAt: new Date(approvedDecision.expiresAt),
      },
    });

    await tx.dailyRiskState.upsert({
      where: { accountId_sessionId: { accountId: input.accountId, sessionId: input.sessionId } },
      create: {
        accountId: input.accountId,
        sessionId: input.sessionId,
        openRiskAmount: approvedDecision.riskAmount,
        grossExposureAmount: approvedDecision.buyingPowerRequired,
        entriesApproved: 1,
      },
      update: {
        openRiskAmount: { increment: approvedDecision.riskAmount },
        grossExposureAmount: { increment: approvedDecision.buyingPowerRequired },
        entriesApproved: { increment: 1 },
      },
    });

    return { outcome: "RESERVED", reservation, created: true };
  });
}

export async function consumeRiskReservation(input: {
  reservationId: string;
  accountId: string;
  now?: Date;
}): Promise<boolean> {
  const updated = await db().riskReservation.updateMany({
    where: {
      id: input.reservationId,
      accountId: input.accountId,
      status: "ACTIVE",
    },
    data: {
      status: "CONSUMED",
      consumedAt: input.now ?? new Date(),
    },
  });
  return updated.count === 1;
}

export async function releaseRiskReservation(input: {
  reservationId: string;
  accountId: string;
  sessionId: string;
  riskAmount: Decimal | string | number;
  cashAmount: Decimal | string | number;
  reason: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return db().$transaction(async (tx) => {
    const updated = await tx.riskReservation.updateMany({
      where: {
        id: input.reservationId,
        accountId: input.accountId,
        status: { in: ["ACTIVE", "CONSUMED"] },
      },
      data: {
        status: "RELEASED",
        releasedAt: now,
        releaseReason: input.reason,
      },
    });

    if (updated.count !== 1) return false;

    await tx.dailyRiskState.updateMany({
      where: { accountId: input.accountId, sessionId: input.sessionId },
      data: {
        openRiskAmount: { decrement: decimalString(input.riskAmount) },
        grossExposureAmount: { decrement: decimalString(input.cashAmount) },
      },
    });

    return true;
  });
}

export async function expireRiskReservations(input: {
  accountId?: string;
  now?: Date;
}): Promise<number> {
  const now = input.now ?? new Date();
  return db().$transaction(async (tx) => {
    const expiredReservations = await tx.riskReservation.findMany({
      where: {
        ...(input.accountId ? { accountId: input.accountId } : {}),
        status: "ACTIVE",
        expiresAt: { lte: now },
      },
      orderBy: { expiresAt: "asc" },
    });

    let expiredCount = 0;
    for (const reservation of expiredReservations) {
      const updated = await tx.riskReservation.updateMany({
        where: {
          id: reservation.id,
          accountId: reservation.accountId,
          status: "ACTIVE",
        },
        data: {
          status: "EXPIRED",
          releasedAt: now,
          releaseReason: "expired",
        },
      });
      if (updated.count !== 1) continue;

      expiredCount += 1;
      if (reservation.sessionId) {
        await tx.dailyRiskState.updateMany({
          where: { accountId: reservation.accountId, sessionId: reservation.sessionId },
          data: {
            openRiskAmount: { decrement: decimalString(reservation.riskAmount) },
            grossExposureAmount: { decrement: decimalString(reservation.cashAmount) },
          },
        });
      }
    }

    return expiredCount;
  });
}
