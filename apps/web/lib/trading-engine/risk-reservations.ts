import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { RISK_REJECTION_REASON_CODES, RiskDecision, RiskDecisionSchema, RiskEvaluationInputSchema } from "./risk-policy";
import { evaluateRiskDecision } from "./risk-evaluation";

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

type ReservationWithEntry = RiskReservationRecord & {
  riskDecision?: { tradePlan: { orderLegs: Array<{ order: {
    filledQty: Decimal;
    status: string;
  } | null }> } | null };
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
  decision: RiskDecision;
  now?: Date;
}): Promise<
  | { outcome: "RESERVED"; reservation: RiskReservationRecord; created: boolean }
  | { outcome: "REJECTED"; reasonCodes: string[] }
> {
  const now = input.now ?? new Date();
  const approval = RiskDecisionSchema.safeParse(input.decision);
  if (!approval.success || approval.data.outcome !== "APPROVE") {
    return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid] };
  }
  const approvedDecision = approval.data;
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
      if (existing.accountId !== input.accountId || existing.riskDecisionId !== input.riskDecisionId ||
          existing.sessionId !== input.sessionId || existing.symbol !== input.symbol ||
          !existing.quantity.equals(approvedDecision.approvedQty) || !existing.riskAmount.equals(approvedDecision.riskAmount) ||
          !existing.cashAmount.equals(approvedDecision.buyingPowerRequired)) {
        return { outcome: "REJECTED", reasonCodes: ["RISK_RESERVATION_IDENTITY_MISMATCH"] };
      }
      // A consumed/released/expired reservation is never capacity for a new order.
      // Existing orders are recovered by the engine before requesting a reservation.
      if (existing.status !== "ACTIVE") {
        return { outcome: "REJECTED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"] };
      }
      if (existing.expiresAt.getTime() <= now.getTime()) {
        return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.staleInputs] };
      }
      return { outcome: "RESERVED", reservation: existing, created: false };
    }

    // Context is mandatory for new capacity, but not for an identity-checked retry.
    const record = await tx.riskDecisionRecord.findUnique({ where: { id: input.riskDecisionId } });
    const context = RiskEvaluationInputSchema.safeParse(record?.inputSnapshot);
    const invalid = { outcome: "REJECTED" as const, reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid] };
    if (!record || !context.success ||
        record.outcome !== "APPROVE" || record.accountId !== input.accountId || record.symbol !== input.symbol ||
        record.profileVersionId !== approvedDecision.profileVersionId || record.policyVersionId !== approvedDecision.policyVersionId ||
        !record.approvedQty?.equals(approvedDecision.approvedQty) || !record.riskAmount?.equals(approvedDecision.riskAmount) ||
        !record.buyingPowerRequired?.equals(approvedDecision.buyingPowerRequired) ||
        record.expiresAt?.getTime() !== new Date(approvedDecision.expiresAt).getTime()) return invalid;
    const snapshot = context.data;
    if (snapshot.account.id !== input.accountId || snapshot.candidate.accountId !== input.accountId ||
        snapshot.candidate.symbol !== input.symbol || snapshot.proposedTrade.symbol !== input.symbol ||
        snapshot.profile.profileVersionId !== record.profileVersionId || snapshot.candidate.profileVersionId !== record.profileVersionId ||
        (input.strategyVersionId && snapshot.candidate.strategyVersion !== input.strategyVersionId)) return invalid;

    const [account, positions, liveReservations] = await Promise.all([
      tx.account.findUnique({ where: { id: input.accountId } }),
      tx.position.findMany({ where: { accountId: input.accountId } }),
      tx.riskReservation.findMany({
        where: { accountId: input.accountId, status: { in: ["ACTIVE", "CONSUMED"] } },
        include: { riskDecision: { include: { tradePlan: { include: {
          orderLegs: { where: { role: "ENTRY" }, include: { order: true } },
        } } } } },
      }),
    ]);
    if (!account || account.userId !== snapshot.candidate.userId || account.mode !== "SANDBOX" || account.currency !== "CAD") return invalid;
    let gross = new Decimal(0);
    let symbolExposure = new Decimal(0);
    let openRisk = new Decimal(0);
    let pendingCash = new Decimal(0);

    // Unreleased reservations occupy slots even after their entries fill.
    let occupiedSlots = liveReservations.length;
    const filledBySymbol = new Map<string, Decimal>();
    for (const live of liveReservations as ReservationWithEntry[]) {
      const quantity = new Decimal(live.quantity);
      if (!quantity.isFinite() || quantity.lte(0) || !live.cashAmount.isFinite() || live.cashAmount.lt(0) ||
          !live.riskAmount.isFinite() || live.riskAmount.lt(0)) return invalid;
      const entry = live.riskDecision?.tradePlan?.orderLegs[0]?.order;
      const filled = Decimal.min(quantity, Decimal.max(entry?.filledQty ?? 0, 0));
      const pending = quantity.minus(filled);
      const cash = live.cashAmount.mul(pending).div(quantity);
      pendingCash = pendingCash.plus(cash);

      gross = gross.plus(cash);
      if (live.symbol === input.symbol) symbolExposure = symbolExposure.plus(cash);
      openRisk = openRisk.plus(live.riskAmount);
      filledBySymbol.set(live.symbol, (filledBySymbol.get(live.symbol) ?? new Decimal(0)).plus(filled));
    }
    let positionValue = new Decimal(0);
    for (const position of positions) {
      if (position.quantity.lt(0)) return invalid;
      if (position.quantity.isZero()) continue;
      const value = position.quantity.mul(position.currentPrice ?? position.averageCost);
      if (!value.isFinite() || value.lt(0)) return invalid;
      positionValue = positionValue.plus(value);
      gross = gross.plus(value);
      if (position.symbol === input.symbol) symbolExposure = symbolExposure.plus(value);
      if (!(filledBySymbol.get(position.symbol)?.gt(0))) occupiedSlots += 1;
      // Reserved risk already covers attributed fills. Unattributed holdings have no
      // trustworthy stop context; conservatively charge their full value as risk.
      const uncovered = Decimal.max(position.quantity.minus(filledBySymbol.get(position.symbol) ?? 0), 0);
      openRisk = openRisk.plus(value.mul(uncovered).div(position.quantity));
    }
    // Autonomous entries use only the risk-reservation ledger for pending cash.
    // Order-local reservedCash is not evidence of funding in Account.reservedCash.
    const cashAvailable = account.cashBalance.minus(account.reservedCash).minus(pendingCash);
    const equity = account.cashBalance.plus(positionValue);
    if (!equity.isFinite() || equity.lte(0)) return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.accountEquityUnavailable] };
    if (!cashAvailable.isFinite() || cashAvailable.lt(0)) return { outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.cashUnavailable] };
    const reevaluated = evaluateRiskDecision({
      ...snapshot,
      account: { ...snapshot.account, equity: equity.toFixed(4, Decimal.ROUND_DOWN), cashAvailable: cashAvailable.toFixed(4, Decimal.ROUND_DOWN) },
      portfolio: {
        ...snapshot.portfolio,
        openPositionCount: occupiedSlots,
        openRiskAmount: openRisk.toFixed(4, Decimal.ROUND_UP),
        grossExposureAmount: gross.toFixed(4, Decimal.ROUND_UP),
        symbolExposureAmount: symbolExposure.toFixed(4, Decimal.ROUND_UP),
        // Sector metadata is not persisted: treat every holding as the same sector.
        sectorExposureAmount: gross.toFixed(4, Decimal.ROUND_UP),
      },
    }, approvedDecision.approvedQty);
    if (reevaluated.outcome === "REJECT") return { outcome: "REJECTED", reasonCodes: reevaluated.reasonCodes };
    if (!new Decimal(reevaluated.riskAmount).equals(approvedDecision.riskAmount) ||
        !new Decimal(reevaluated.buyingPowerRequired).equals(approvedDecision.buyingPowerRequired)) return invalid;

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
    await tx.$queryRawUnsafe('SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE', input.accountId);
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
  // Global sweeps discover account IDs only; all release eligibility is reloaded
  // under the same account lock used by reservation and executable-entry creation.
  const accountIds = input.accountId ? [input.accountId] : [...new Set(
    (await db().riskReservation.findMany({
      where: { status: "ACTIVE", expiresAt: { lte: now } },
      select: { accountId: true },
    })).map((reservation) => reservation.accountId),
  )].sort();
  let expiredCount = 0;
  for (const accountId of accountIds) {
    expiredCount += await db().$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE', accountId);
      const due = await tx.riskReservation.findMany({
        where: { accountId, status: "ACTIVE", expiresAt: { lte: now } },
        include: { riskDecision: { include: { tradePlan: { include: {
          orderLegs: { where: { role: "ENTRY" }, include: { order: true } },
        } } } } },
        orderBy: { expiresAt: "asc" },
      });
      let releasedCount = 0;
      for (const reservation of due as ReservationWithEntry[]) {
        const plan = reservation.riskDecision?.tradePlan;
        // A missing relation is unknown, not proof of an unlinked reservation.
        if (plan === undefined) continue;
        if (plan !== null) {
          const entry = plan.orderLegs[0]?.order;
          if (!entry || plan.orderLegs.length !== 1 || !entry.filledQty.isFinite() || !entry.filledQty.isZero() ||
              !["CANCELED", "REJECTED", "EXPIRED"].includes(entry.status)) continue;
        }
        // A conclusively unlinked reservation can expire: an in-flight creator
        // must acquire this lock and recheck ACTIVE before committing its order.
        const updated = await tx.riskReservation.updateMany({
          where: { id: reservation.id, accountId, status: "ACTIVE" },
          data: { status: "EXPIRED", releasedAt: now, releaseReason: "expired" },
        });
        if (updated.count !== 1) continue;
        releasedCount += 1;
        if (reservation.sessionId) {
          await tx.dailyRiskState.updateMany({
            where: { accountId, sessionId: reservation.sessionId },
            data: {
              openRiskAmount: { decrement: decimalString(reservation.riskAmount) },
              grossExposureAmount: { decrement: decimalString(reservation.cashAmount) },
            },
          });
        }
      }
      return releasedCount;
    });
  }
  return expiredCount;
}
