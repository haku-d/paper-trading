import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(async (fn) => fn(prismaMock)),
    $queryRawUnsafe: vi.fn(),
    riskReservation: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    dailyRiskState: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    engineKillSwitch: {
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    position: { findMany: vi.fn() },
  },
}));

import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import {
  activateEngineKillSwitch,
  clearEngineKillSwitch,
  consumeRiskReservation,
  expireRiskReservations,
  getEngineExecutionPermissions,
  releaseRiskReservation,
  reserveRiskForApprovedDecision,
} from "@/lib/trading-engine/risk-reservations";
import { RISK_REJECTION_REASON_CODES, RiskDecision } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  $queryRawUnsafe: ReturnType<typeof vi.fn>;
  riskReservation: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  dailyRiskState: {
    upsert: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  engineKillSwitch: {
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  position: { findMany: ReturnType<typeof vi.fn> };
};

const now = new Date("2026-09-06T14:00:00.000Z");
const expiresAt = new Date("2026-09-06T14:05:00.000Z");

const approvedDecision: RiskDecision = {
  outcome: "APPROVE",
  approvedQty: "833",
  riskAmount: "249.9000",
  buyingPowerRequired: "10495.8000",
  reasonCodes: [],
  profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
  policyVersionId: "risk-policy.v1",
  expiresAt: expiresAt.toISOString(),
};

const reservation = {
  id: "reservation-1",
  accountId: "acct-1",
  riskDecisionId: "risk-decision-1",
  sessionId: "session-1",
  idempotencyKey: "risk:quality-1:risk-policy.v1",
  symbol: "SHOP.TO",
  status: "ACTIVE",
  quantity: new Decimal("833"),
  riskAmount: new Decimal("249.9000"),
  cashAmount: new Decimal("10495.8000"),
  expiresAt,
  consumedAt: null,
  releasedAt: null,
  releaseReason: null,
  createdAt: now,
  updatedAt: now,
};

function reserveInput(decision: RiskDecision = approvedDecision) {
  return {
    riskDecisionId: "risk-decision-1",
    idempotencyKey: "risk:quality-1:risk-policy.v1",
    accountId: "acct-1",
    sessionId: "session-1",
    symbol: "SHOP.TO",
    strategyVersionId: "strategy-1",
    decision,
    now,
  };
}

describe("risk reservations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
    prismaMock.engineKillSwitch.findMany.mockResolvedValue([]);
    prismaMock.position.findMany.mockResolvedValue([]);
    prismaMock.riskReservation.findUnique.mockResolvedValue(null);
    prismaMock.riskReservation.findMany.mockResolvedValue([]);
    prismaMock.riskReservation.create.mockResolvedValue(reservation);
    prismaMock.riskReservation.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.dailyRiskState.upsert.mockResolvedValue({ id: "daily-risk-1" });
    prismaMock.dailyRiskState.updateMany.mockResolvedValue({ count: 1 });
  });

  it("serializes account approvals and creates one active reservation", async () => {
    const result = await reserveRiskForApprovedDecision(reserveInput());

    expect(result).toEqual({ outcome: "RESERVED", reservation, created: true });
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE',
      "acct-1",
    );
    expect(prismaMock.riskReservation.create).toHaveBeenCalledWith({
      data: {
        accountId: "acct-1",
        riskDecisionId: "risk-decision-1",
        sessionId: "session-1",
        idempotencyKey: "risk:quality-1:risk-policy.v1",
        symbol: "SHOP.TO",
        status: "ACTIVE",
        quantity: "833",
        riskAmount: "249.9000",
        cashAmount: "10495.8000",
        expiresAt,
      },
    });
    expect(prismaMock.dailyRiskState.upsert).toHaveBeenCalledWith({
      where: { accountId_sessionId: { accountId: "acct-1", sessionId: "session-1" } },
      create: {
        accountId: "acct-1",
        sessionId: "session-1",
        openRiskAmount: "249.9000",
        grossExposureAmount: "10495.8000",
        entriesApproved: 1,
      },
      update: {
        openRiskAmount: { increment: "249.9000" },
        grossExposureAmount: { increment: "10495.8000" },
        entriesApproved: { increment: 1 },
      },
    });
  });

  it("returns the existing reservation for duplicate idempotency keys without double-counting daily risk", async () => {
    prismaMock.riskReservation.findUnique.mockResolvedValue(reservation);

    const result = await reserveRiskForApprovedDecision(reserveInput());

    expect(result).toEqual({ outcome: "RESERVED", reservation, created: false });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
    expect(prismaMock.dailyRiskState.upsert).not.toHaveBeenCalled();
  });

  it("enforces max open positions while holding the account reservation lock", async () => {
    prismaMock.riskReservation.findMany.mockResolvedValue([{ ...reservation, symbol: "RY.TO" }]);

    const result = await reserveRiskForApprovedDecision({ ...reserveInput(), maxOpenPositions: 1 });

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [RISK_REJECTION_REASON_CODES.maxPositionsExceeded],
    });
    expect(prismaMock.position.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { accountId: "acct-1", quantity: { gt: 0 } },
    }));
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it("blocks reservations while a relevant kill switch is active", async () => {
    prismaMock.engineKillSwitch.findMany.mockResolvedValue([{ reasonCode: RISK_REJECTION_REASON_CODES.killSwitchActive }]);

    const result = await reserveRiskForApprovedDecision(reserveInput());

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [RISK_REJECTION_REASON_CODES.killSwitchActive],
    });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it("rejects non-approved risk decisions", async () => {
    const result = await reserveRiskForApprovedDecision(reserveInput({
      outcome: "REJECT",
      reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded],
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      policyVersionId: "risk-policy.v1",
    }));

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid],
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("rejects expired approvals before creating a reservation", async () => {
    const result = await reserveRiskForApprovedDecision(reserveInput({
      ...approvedDecision,
      expiresAt: now.toISOString(),
    }));

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [RISK_REJECTION_REASON_CODES.staleInputs],
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("consumes active reservations exactly once", async () => {
    const consumed = await consumeRiskReservation({ reservationId: "reservation-1", accountId: "acct-1", now });

    expect(consumed).toBe(true);
    expect(prismaMock.riskReservation.updateMany).toHaveBeenCalledWith({
      where: { id: "reservation-1", accountId: "acct-1", status: "ACTIVE" },
      data: { status: "CONSUMED", consumedAt: now },
    });
  });

  it("releases active or consumed reservations exactly once and decrements daily risk", async () => {
    const released = await releaseRiskReservation({
      reservationId: "reservation-1",
      accountId: "acct-1",
      sessionId: "session-1",
      riskAmount: "249.9000",
      cashAmount: "10495.8000",
      reason: "entry-canceled",
      now,
    });

    expect(released).toBe(true);
    expect(prismaMock.riskReservation.updateMany).toHaveBeenCalledWith({
      where: { id: "reservation-1", accountId: "acct-1", status: { in: ["ACTIVE", "CONSUMED"] } },
      data: { status: "RELEASED", releasedAt: now, releaseReason: "entry-canceled" },
    });
    expect(prismaMock.dailyRiskState.updateMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1", sessionId: "session-1" },
      data: {
        openRiskAmount: { decrement: "249.9000" },
        grossExposureAmount: { decrement: "10495.8000" },
      },
    });
  });

  it("does not decrement daily risk when release loses the exact-once race", async () => {
    prismaMock.riskReservation.updateMany.mockResolvedValue({ count: 0 });

    const released = await releaseRiskReservation({
      reservationId: "reservation-1",
      accountId: "acct-1",
      sessionId: "session-1",
      riskAmount: "249.9000",
      cashAmount: "10495.8000",
      reason: "duplicate-release",
      now,
    });

    expect(released).toBe(false);
    expect(prismaMock.dailyRiskState.updateMany).not.toHaveBeenCalled();
  });

  it("expires active due reservations exactly once and releases daily risk", async () => {
    prismaMock.riskReservation.findMany.mockResolvedValue([reservation]);
    prismaMock.riskReservation.updateMany.mockResolvedValue({ count: 1 });

    const count = await expireRiskReservations({ accountId: "acct-1", now });

    expect(count).toBe(1);
    expect(prismaMock.riskReservation.findMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1", status: "ACTIVE", expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" },
    });
    expect(prismaMock.riskReservation.updateMany).toHaveBeenCalledWith({
      where: { id: "reservation-1", accountId: "acct-1", status: "ACTIVE" },
      data: { status: "EXPIRED", releasedAt: now, releaseReason: "expired" },
    });
    expect(prismaMock.dailyRiskState.updateMany).toHaveBeenCalledWith({
      where: { accountId: "acct-1", sessionId: "session-1" },
      data: {
        openRiskAmount: { decrement: "249.9000" },
        grossExposureAmount: { decrement: "10495.8000" },
      },
    });
  });
});

describe("engine kill switches", () => {
  beforeEach(() => vi.clearAllMocks());

  it("blocks new entries while preserving entry cancellation and exit protection permissions", async () => {
    prismaMock.engineKillSwitch.findMany.mockResolvedValue([
      { reasonCode: RISK_REJECTION_REASON_CODES.killSwitchActive },
    ]);

    const permissions = await getEngineExecutionPermissions({ accountId: "acct-1", strategyVersionId: "strategy-1" });

    expect(permissions).toEqual({
      entriesAllowed: false,
      entryCancellationAllowed: true,
      exitProtectionAllowed: true,
      reasonCodes: [RISK_REJECTION_REASON_CODES.killSwitchActive],
    });
  });

  it("activates and clears kill switches", async () => {
    prismaMock.engineKillSwitch.create.mockResolvedValue({ id: "ks-1" });
    prismaMock.engineKillSwitch.updateMany.mockResolvedValue({ count: 1 });

    await activateEngineKillSwitch({
      scope: "ACCOUNT",
      accountId: "acct-1",
      reasonCode: RISK_REJECTION_REASON_CODES.killSwitchActive,
      reason: "operator pause",
      activatedBy: "user-1",
      now,
    });
    const cleared = await clearEngineKillSwitch({ id: "ks-1", clearedBy: "user-1", now });

    expect(prismaMock.engineKillSwitch.create).toHaveBeenCalledWith({
      data: {
        scope: "ACCOUNT",
        accountId: "acct-1",
        strategyVersionId: null,
        active: true,
        reasonCode: RISK_REJECTION_REASON_CODES.killSwitchActive,
        reason: "operator pause",
        metadata: {},
        activatedBy: "user-1",
        activatedAt: now,
      },
    });
    expect(cleared).toBe(true);
    expect(prismaMock.engineKillSwitch.updateMany).toHaveBeenCalledWith({
      where: { id: "ks-1", active: true },
      data: { active: false, clearedBy: "user-1", clearedAt: now },
    });
  });
});
