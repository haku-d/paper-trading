import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(async (fn) => fn(prismaMock)),
    $queryRawUnsafe: vi.fn(),
    account: { findUnique: vi.fn() },
    position: { findMany: vi.fn() },
    riskDecisionRecord: { findUnique: vi.fn() },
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
import { RISK_REJECTION_REASON_CODES, RiskDecision, RiskEvaluationInput } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  $queryRawUnsafe: ReturnType<typeof vi.fn>;
  account: { findUnique: ReturnType<typeof vi.fn> };
  position: { findMany: ReturnType<typeof vi.fn> };
  riskDecisionRecord: { findUnique: ReturnType<typeof vi.fn> };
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

function riskContext(): RiskEvaluationInput {
  return {
    candidate: {
      analysisId: "analysis-1", userId: "user-1", accountId: "acct-1", symbol: "SHOP.TO",
      strategyVersion: "strategy-1", profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      barTime: now.toISOString(), qualityPassed: true, score: 85,
    },
    account: { id: "acct-1", currency: "CAD", equity: "100000", cashAvailable: "100000" },
    proposedTrade: { symbol: "SHOP.TO", direction: "long", entryPrice: "12.6", stopPrice: "12.3", targetPrice: "13.2" },
    portfolio: { openPositionCount: 0, openRiskAmount: "0", grossExposureAmount: "0", symbolExposureAmount: "0", sectorExposureAmount: "0", dayRealizedPnl: "0", currentDrawdownPct: 0, consecutiveLosses: 0 },
    liquidity: { averageDailyVolumeShares: 1000000 },
    controls: { killSwitchActive: false, inputsStale: false },
    profile: DEFAULT_TRADING_PROFILE,
    asOf: now.toISOString(),
  };
}

function riskRecord(snapshot: unknown = riskContext(), decision = approvedDecision) {
  if (decision.outcome !== "APPROVE") throw new Error("Expected approval fixture");
  return {
    id: "risk-decision-1", accountId: "acct-1", symbol: "SHOP.TO", outcome: "APPROVE",
    profileVersionId: decision.profileVersionId, policyVersionId: decision.policyVersionId,
    approvedQty: new Decimal(decision.approvedQty), riskAmount: new Decimal(decision.riskAmount),
    buyingPowerRequired: new Decimal(decision.buyingPowerRequired), expiresAt, inputSnapshot: snapshot,
  };
}

function currentAccount(cashBalance = "100000", reservedCash = "0") {
  return { id: "acct-1", userId: "user-1", mode: "SANDBOX", currency: "CAD", cashBalance: new Decimal(cashBalance), reservedCash: new Decimal(reservedCash) };
}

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
    prismaMock.$queryRawUnsafe.mockReset();
    prismaMock.$transaction.mockImplementation(async (fn) => fn(prismaMock));
    prismaMock.account.findUnique.mockResolvedValue(currentAccount());
    prismaMock.position.findMany.mockResolvedValue([]);
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord());
    prismaMock.engineKillSwitch.findMany.mockResolvedValue([]);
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

  it.each(["CONSUMED", "RELEASED", "EXPIRED"])("rejects %s reservation reuse without creating or counting capacity", async (status) => {
    prismaMock.riskReservation.findUnique.mockResolvedValue({ ...reservation, status });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
    expect(prismaMock.dailyRiskState.upsert).not.toHaveBeenCalled();
  });

  it("does not reuse a reservation after first-attempt cleanup releases it", async () => {
    const first = await reserveRiskForApprovedDecision(reserveInput());
    expect(first.outcome).toBe("RESERVED");
    await releaseRiskReservation({ reservationId: reservation.id, accountId: reservation.accountId, sessionId: reservation.sessionId, riskAmount: reservation.riskAmount, cashAmount: reservation.cashAmount, reason: "PLANNING_REJECTED", now });
    prismaMock.riskReservation.findUnique.mockResolvedValue({ ...reservation, status: "RELEASED" });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"] });
    expect(prismaMock.riskReservation.create).toHaveBeenCalledOnce();
    expect(prismaMock.dailyRiskState.upsert).toHaveBeenCalledOnce();
    expect(prismaMock.dailyRiskState.updateMany).toHaveBeenCalledOnce();
  });

  it("rejects an expired ACTIVE reservation even when a fresh approval is supplied", async () => {
    prismaMock.riskReservation.findUnique.mockResolvedValue({ ...reservation, expiresAt: now });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.staleInputs] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it.each([{ accountId: "another-account" }, { riskDecisionId: "another-decision" }, { sessionId: "another-session" }, { symbol: "BTE.TO" }])("rejects reservation identity mismatch %j", async (overrides) => {
    prismaMock.riskReservation.findUnique.mockResolvedValue({ ...reservation, ...overrides });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: ["RISK_RESERVATION_IDENTITY_MISMATCH"] });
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

  it.each([undefined, {}, { analysisId: "analysis-1" }, { ...riskContext(), profile: {} }])("fails closed for missing or invalid persisted risk context %j", async (snapshot) => {
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue({ ...riskRecord(), inputSnapshot: snapshot });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it("keeps identity-checked ACTIVE retries working without legacy context", async () => {
    prismaMock.riskReservation.findUnique.mockResolvedValue(reservation);
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(null);
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "RESERVED", reservation, created: false });
    expect(prismaMock.riskDecisionRecord.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.position.findMany).not.toHaveBeenCalled();
  });

  it.each([
    { accountId: "other-account" }, { symbol: "BTE.TO" }, { profileVersionId: "other-profile" },
    { policyVersionId: "other-policy" }, { approvedQty: new Decimal("832") },
    { riskAmount: new Decimal("249") }, { buyingPowerRequired: new Decimal("10000") },
  ])("rejects persisted approval identity mismatch %j", async (overrides) => {
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue({ ...riskRecord(), ...overrides });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it("loads all authoritative context inside the transaction after the account lock", async () => {
    let locked = false;
    let inTransaction = false;
    prismaMock.$transaction.mockImplementation(async (fn) => {
      inTransaction = true;
      try { return await fn(prismaMock); } finally { inTransaction = false; }
    });
    prismaMock.$queryRawUnsafe.mockImplementation(async () => { expect(inTransaction).toBe(true); locked = true; return []; });
    for (const [mock, value] of [
      [prismaMock.account.findUnique, currentAccount()],
      [prismaMock.position.findMany, []],
      [prismaMock.riskDecisionRecord.findUnique, riskRecord()],
      [prismaMock.riskReservation.findMany, []],
    ] as const) {
      mock.mockImplementation(async () => { expect(inTransaction && locked).toBe(true); return value; });
    }
    expect((await reserveRiskForApprovedDecision(reserveInput())).outcome).toBe("RESERVED");
  });

  it("rejects stale cash without resizing the persisted approved quantity", async () => {
    prismaMock.account.findUnique.mockResolvedValue(currentAccount("100000", "90000"));
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.cashUnavailable] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
    expect(prismaMock.dailyRiskState.upsert).not.toHaveBeenCalled();
    await expect(prismaMock.riskDecisionRecord.findUnique.mock.results[0].value).resolves.toMatchObject({ approvedQty: new Decimal("833") });
  });

  it.each([
    ["riskPerTradePct", 0.2498, RISK_REJECTION_REASON_CODES.riskPerTradeExceeded],

    ["maxSymbolExposurePct", 10, RISK_REJECTION_REASON_CODES.symbolExposureLimitExceeded],
    ["maxSectorExposurePct", 10, RISK_REJECTION_REASON_CODES.sectorExposureLimitExceeded],
  ])("enforces pinned %s at fixed approved quantity", async (limit, value, reason) => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, [limit]: value } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [reason] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it("enforces aggregate gross and conservative sector exposure for another symbol", async () => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxSectorExposurePct: 75 } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    prismaMock.riskReservation.findMany.mockResolvedValue([{ ...reservation, symbol: "BTE.TO", cashAmount: new Decimal("70000") }]);
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.grossExposureLimitExceeded, RISK_REJECTION_REASON_CODES.sectorExposureLimitExceeded] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it("enforces the v2 absolute risk cap as well as percent risk", async () => {
    const context = riskContext();
    context.profile = DEFAULT_TRADING_PROFILE_V2;
    context.candidate.profileVersionId = context.profile.profileVersionId;
    const decision = { ...approvedDecision, profileVersionId: context.profile.profileVersionId };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context, decision));
    expect(await reserveRiskForApprovedDecision(reserveInput(decision))).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.riskPerTradeExceeded] });
  });

  it("allows exact risk/exposure/cash boundaries without changing quantity", async () => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk,
      riskPerTradePct: 0.2499, maxOpenRiskPct: 0.2499,
      maxGrossExposurePct: 10.4958, maxSymbolExposurePct: 10.4958, maxSectorExposurePct: 10.4958,
    } };
    prismaMock.account.findUnique.mockResolvedValue(currentAccount("100000", "89504.2"));
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    expect((await reserveRiskForApprovedDecision(reserveInput())).outcome).toBe("RESERVED");
    expect(prismaMock.riskReservation.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ quantity: "833" }) }));
  });

  it.each(["ACTIVE", "CONSUMED"])("counts %s reservations from prior sessions even after their expiry time", async (status) => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxOpenRiskPct: 0.4 } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    prismaMock.riskReservation.findMany.mockResolvedValue([{ ...reservation, status, sessionId: "prior-session", expiresAt: new Date(now.getTime() - 1) }]);
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded] });
    expect(prismaMock.riskReservation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { accountId: "acct-1", status: { in: ["ACTIVE", "CONSUMED"] } } }));
  });

  it("rejects the second distinct concurrently approved stale candidate after serialized capacity reload", async () => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxOpenRiskPct: 0.4 } };
    const live: typeof reservation[] = [];
    let queue: Promise<unknown> = Promise.resolve();
    prismaMock.$transaction.mockImplementation((fn) => {
      const next = queue.then(() => fn(prismaMock));
      queue = next;
      return next;
    });
    prismaMock.riskDecisionRecord.findUnique.mockImplementation(async ({ where }) => {
      const symbol = where.id === "risk-decision-1" ? "SHOP.TO" : "BTE.TO";
      return { ...riskRecord({ ...context, candidate: { ...context.candidate, symbol }, proposedTrade: { ...context.proposedTrade, symbol } }), id: where.id, symbol };
    });
    prismaMock.riskReservation.findMany.mockImplementation(async () => [...live]);
    prismaMock.riskReservation.create.mockImplementation(async ({ data }) => {
      const created = { ...reservation, ...data, quantity: new Decimal(data.quantity), cashAmount: new Decimal(data.cashAmount), riskAmount: new Decimal(data.riskAmount) };
      live.push(created);
      return created;
    });
    const results = await Promise.all([
      reserveRiskForApprovedDecision(reserveInput()),
      reserveRiskForApprovedDecision({ ...reserveInput(), riskDecisionId: "risk-decision-2", idempotencyKey: "second-candidate", symbol: "BTE.TO", sessionId: "session-2" }),
    ]);
    expect(results[0]).toMatchObject({ outcome: "RESERVED", created: true });
    expect(results[1]).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded] });
    expect(prismaMock.riskReservation.create).toHaveBeenCalledOnce();
    expect(prismaMock.dailyRiskState.upsert).toHaveBeenCalledOnce();
  });

  it("counts pending reservations as position capacity, including same-symbol candidates", async () => {
    prismaMock.riskReservation.findMany.mockResolvedValue(Array.from({ length: 3 }, (_, index) => ({ ...reservation, id: `prior-${index}`, sessionId: `session-${index}` })));
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.maxPositionsExceeded, RISK_REJECTION_REASON_CODES.symbolExposureLimitExceeded] });
  });

  it.each(["0", "400", "833"])("does not double count cash/exposure/risk for %s filled shares", async (filledQty) => {
    const filled = new Decimal(filledQty);
    const value = filled.mul("12.6");

    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk,
      maxPositions: 2, maxOpenRiskPct: 0.4998,
      maxGrossExposurePct: 20.9916, maxSymbolExposurePct: 20.9916, maxSectorExposurePct: 20.9916,
    } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    prismaMock.account.findUnique.mockResolvedValue(currentAccount(new Decimal("100000").minus(value).toFixed(4)));
    prismaMock.position.findMany.mockResolvedValue(filled.gt(0) ? [{ symbol: "SHOP.TO", quantity: filled, averageCost: new Decimal("12.6"), marketValue: value }] : []);
    prismaMock.riskReservation.findMany.mockResolvedValue([{ ...reservation, status: "CONSUMED", riskDecision: { tradePlan: { orderLegs: [{ order: { filledQty: filled, reservedCash: new Decimal("0"), status: filled.eq("833") ? "FILLED" : "PARTIALLY_FILLED" } }] } } }]);
    expect((await reserveRiskForApprovedDecision(reserveInput())).outcome).toBe("RESERVED");
  });

  it("frees elapsed ACTIVE capacity only after explicit expiry releases it", async () => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxOpenRiskPct: 0.4 } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    const due = { ...reservation, id: "prior-reservation", sessionId: "prior-session", expiresAt: new Date(now.getTime() - 1), riskDecision: { tradePlan: null } };
    prismaMock.riskReservation.findMany.mockImplementation(async ({ where }) => {
      const statuses = typeof where.status === "string" ? [where.status] : where.status.in;
      return statuses.includes(due.status) ? [due] : [];
    });
    prismaMock.riskReservation.updateMany.mockImplementation(async ({ data }) => { due.status = data.status; return { count: 1 }; });
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded] });
    expect(await expireRiskReservations({ accountId: "acct-1", now })).toBe(1);
    expect((await reserveRiskForApprovedDecision(reserveInput())).outcome).toBe("RESERVED");
    expect(prismaMock.riskReservation.create).toHaveBeenCalledOnce();
  });

  it("counts unrelated account reserved cash plus unbacked reservation cash", async () => {
    prismaMock.account.findUnique.mockResolvedValue(currentAccount("100000", "80000"));
    prismaMock.riskReservation.findMany.mockResolvedValue([reservation]);
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.cashUnavailable] });
  });

  it("never credits linked order-local cash against unrelated account cash holds", async () => {
    prismaMock.account.findUnique.mockResolvedValue(currentAccount("100000", "80000"));
    prismaMock.riskReservation.findMany.mockResolvedValue([{
      ...reservation,
      riskDecision: { tradePlan: { orderLegs: [{ order: {
        filledQty: new Decimal("0"), reservedCash: reservation.cashAmount, status: "OPEN",
      } }] } },
    }]);
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.cashUnavailable] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it.each([new Decimal("20"), null])("uses current quantity and price/cost instead of stale cached market value (%s)", async (currentPrice) => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxSectorExposurePct: 18 } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    prismaMock.position.findMany.mockResolvedValue([{
      symbol: "BTE.TO", quantity: new Decimal("500"), averageCost: new Decimal(currentPrice ? "10" : "20"), currentPrice, marketValue: new Decimal("1"),
    }]);
    prismaMock.riskReservation.findMany.mockResolvedValue([{
      ...reservation, symbol: "BTE.TO", status: "CONSUMED", quantity: new Decimal("500"), cashAmount: new Decimal("5000"), riskAmount: new Decimal("5"),
      riskDecision: { tradePlan: { orderLegs: [{ order: { filledQty: new Decimal("500"), reservedCash: new Decimal("0"), status: "FILLED" } }] } },
    }]);
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.sectorExposureLimitExceeded] });
    expect(prismaMock.riskReservation.create).not.toHaveBeenCalled();
  });

  it.each([
    ["PENDING_NEW", "0"], ["ACCEPTED", "0"], ["OPEN", "0"], ["PENDING_CANCEL", "0"],
    ["PENDING_REPLACE", "0"], ["DONE_FOR_DAY", "0"], ["SUSPENDED", "0"], ["REPLACED", "0"],
    ["PARTIALLY_FILLED", "400"], ["FILLED", "833"], ["CANCELED", "400"], ["EXPIRED", "400"], ["REJECTED", "400"],
  ])("retains elapsed ACTIVE reservation with %s entry and %s filled shares", async (status, filledQty) => {
    const context = riskContext();
    context.profile = { ...DEFAULT_TRADING_PROFILE, risk: { ...DEFAULT_TRADING_PROFILE.risk, maxOpenRiskPct: 0.4 } };
    prismaMock.riskDecisionRecord.findUnique.mockResolvedValue(riskRecord(context));
    prismaMock.riskReservation.findMany.mockResolvedValue([{
      ...reservation, expiresAt: now,
      riskDecision: { tradePlan: { orderLegs: [{ order: { status, filledQty: new Decimal(filledQty), reservedCash: new Decimal("0") } }] } },
    }]);
    expect(await expireRiskReservations({ accountId: "acct-1", now })).toBe(0);
    expect(prismaMock.riskReservation.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.dailyRiskState.updateMany).not.toHaveBeenCalled();
    expect(await reserveRiskForApprovedDecision(reserveInput())).toEqual({ outcome: "REJECTED", reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded] });
  });

  it.each(["CANCELED", "REJECTED", "EXPIRED"])("expires demonstrably unfilled terminal %s entries", async (status) => {
    prismaMock.riskReservation.findMany.mockResolvedValue([{
      ...reservation, expiresAt: now,
      riskDecision: { tradePlan: { orderLegs: [{ order: { status, filledQty: new Decimal("0") } }] } },
    }]);
    expect(await expireRiskReservations({ accountId: "acct-1", now })).toBe(1);
    expect(prismaMock.riskReservation.updateMany).toHaveBeenCalledOnce();
    expect(prismaMock.dailyRiskState.updateMany).toHaveBeenCalledOnce();
  });

  it.each([
    {}, { riskDecision: { tradePlan: { orderLegs: [] } } },
    { riskDecision: { tradePlan: { orderLegs: [{ order: null }] } } },
    { riskDecision: { tradePlan: { orderLegs: [{ order: { status: "UNKNOWN", filledQty: new Decimal("0") } }] } } },
  ])("retains ambiguous expiry linkage fail-closed (%j)", async (linkage) => {
    prismaMock.riskReservation.findMany.mockResolvedValue([{ ...reservation, ...linkage }]);
    expect(await expireRiskReservations({ accountId: "acct-1", now })).toBe(0);
    expect(prismaMock.riskReservation.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.dailyRiskState.updateMany).not.toHaveBeenCalled();
  });

  it("reloads expiry eligibility only after acquiring the account lock", async () => {
    let inTransaction = false;
    let locked = false;
    prismaMock.$transaction.mockImplementation(async (fn) => {
      inTransaction = true;
      try { return await fn(prismaMock); } finally { inTransaction = false; }
    });
    prismaMock.$queryRawUnsafe.mockImplementation(async () => { expect(inTransaction).toBe(true); locked = true; return []; });
    prismaMock.riskReservation.findMany.mockImplementation(async () => {
      expect(inTransaction && locked).toBe(true);
      return [{ ...reservation, riskDecision: { tradePlan: null } }];
    });
    prismaMock.riskReservation.updateMany.mockImplementation(async () => { expect(inTransaction && locked).toBe(true); return { count: 1 }; });
    expect(await expireRiskReservations({ accountId: "acct-1", now })).toBe(1);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledWith('SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE', "acct-1");
  });

  it("global expiry discovers accounts but reloads order linkage separately under each account lock", async () => {
    const lockedAccounts: string[] = [];
    prismaMock.$queryRawUnsafe.mockImplementation(async (_query, accountId) => { lockedAccounts.push(accountId); return []; });
    prismaMock.riskReservation.findMany.mockImplementation(async ({ where, select }) => {
      if (select) return [{ accountId: "acct-2" }, { accountId: "acct-1" }, { accountId: "acct-2" }];
      expect(lockedAccounts).toContain(where.accountId);
      return [{ ...reservation, accountId: where.accountId, riskDecision: { tradePlan: null } }];
    });
    expect(await expireRiskReservations({ now })).toBe(2);
    expect(lockedAccounts).toEqual(["acct-1", "acct-2"]);
    expect(prismaMock.riskReservation.updateMany).toHaveBeenCalledTimes(2);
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
    prismaMock.riskReservation.findMany.mockResolvedValue([{ ...reservation, riskDecision: { tradePlan: null } }]);
    prismaMock.riskReservation.updateMany.mockResolvedValue({ count: 1 });

    const count = await expireRiskReservations({ accountId: "acct-1", now });

    expect(count).toBe(1);
    expect(prismaMock.riskReservation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { accountId: "acct-1", status: "ACTIVE", expiresAt: { lte: now } },
      include: { riskDecision: { include: { tradePlan: { include: {
        orderLegs: { where: { role: "ENTRY" }, include: { order: true } },
      } } } } },
      orderBy: { expiresAt: "asc" },
    }));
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
