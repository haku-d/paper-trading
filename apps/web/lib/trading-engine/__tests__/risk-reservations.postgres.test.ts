import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  clearEngineKillSwitch,
  reserveRiskForApprovedDecision,
} from "@/lib/trading-engine/risk-reservations";
import { RiskDecision, RiskEvaluationInputSchema } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION_TESTS === "1";
const describePostgres = runPostgresIntegration ? describe : describe.skip;
const testRunId = `risk-reservations-postgres-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const now = new Date("2026-09-06T14:00:00.000Z");
const expiresAt = new Date("2026-09-06T14:05:00.000Z");

const ids = {
  userId: `${testRunId}:user`,
  accountId: `${testRunId}:account`,
  profileId: `${testRunId}:profile`,
  profileVersionId: `${testRunId}:profile-version`,
  policyVersionId: `${testRunId}:risk-policy`,
  sessionId: `${testRunId}:session`,
  riskDecisionId: `${testRunId}:risk-decision`,
  killSwitchId: `${testRunId}:kill-switch`,
};

const approvedDecision: RiskDecision = {
  outcome: "APPROVE",
  approvedQty: "10",
  riskAmount: "25.0000",
  buyingPowerRequired: "500.0000",
  reasonCodes: [],
  profileVersionId: ids.profileVersionId,
  policyVersionId: ids.policyVersionId,
  expiresAt: expiresAt.toISOString(),
};

const riskContext = RiskEvaluationInputSchema.parse({
  candidate: { analysisId: `${testRunId}:analysis`, userId: ids.userId, accountId: ids.accountId,
    symbol: "SHOP.TO", strategyVersion: "chart-signal-v1", profileVersionId: ids.profileVersionId,
    barTime: now.toISOString(), qualityPassed: true, score: 85 },
  account: { id: ids.accountId, currency: "CAD", equity: "100000.0000", cashAvailable: "100000.0000" },
  proposedTrade: { symbol: "SHOP.TO", direction: "long", entryPrice: "50.0000", stopPrice: "47.5000", targetPrice: "55.0000" },
  portfolio: { openPositionCount: 0, openRiskAmount: "0.0000", grossExposureAmount: "0.0000",
    symbolExposureAmount: "0.0000", sectorExposureAmount: "0.0000", dayRealizedPnl: "0.0000",
    currentDrawdownPct: 0, consecutiveLosses: 0 },
  liquidity: { averageDailyVolumeShares: 1000000 }, controls: { killSwitchActive: false, inputsStale: false },
  profile: { ...DEFAULT_TRADING_PROFILE, profileId: ids.profileId, profileVersionId: ids.profileVersionId },
  asOf: now.toISOString(),
});

async function cleanup(): Promise<void> {
  await prisma.$executeRawUnsafe('DELETE FROM "risk_reservations" WHERE "accountId" = $1', ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "daily_risk_states" WHERE "accountId" = $1', ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "engine_kill_switches" WHERE "id" = $1 OR "accountId" = $2', ids.killSwitchId, ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "risk_decision_records" WHERE "id" = $1', ids.riskDecisionId);
  await prisma.$executeRawUnsafe('DELETE FROM "risk_policy_versions" WHERE "id" = $1', ids.policyVersionId);
  await prisma.$executeRawUnsafe('DELETE FROM "TradingProfileVersion" WHERE "id" = $1', ids.profileVersionId);
  await prisma.$executeRawUnsafe('DELETE FROM "TradingProfile" WHERE "id" = $1', ids.profileId);
  await prisma.$executeRawUnsafe('DELETE FROM "market_sessions" WHERE "id" = $1', ids.sessionId);
  await prisma.$executeRawUnsafe('DELETE FROM "Account" WHERE "id" = $1', ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "User" WHERE "id" = $1', ids.userId);
}

async function seedGraph(): Promise<void> {
  await prisma.user.create({
    data: {
      id: ids.userId,
      email: `${testRunId}@example.test`,
      timezone: "America/Toronto",
      currency: "CAD",
      createdAt: now,
      updatedAt: now,
    },
  });
  await prisma.account.create({
    data: {
      id: ids.accountId,
      userId: ids.userId,
      mode: "SANDBOX",
      name: "Risk Reservation Test",
      currency: "CAD",
      cashBalance: "100000.0000",
      reservedCash: "0.0000",
      initialBalance: "100000.0000",
      slippageBps: 5,
      active: true,
      createdAt: now,
      updatedAt: now,
    },
  });
  await prisma.tradingProfile.create({
    data: {
      id: ids.profileId,
      userId: ids.userId,
      accountId: ids.accountId,
      name: "Risk Reservation Profile",
      createdAt: now,
      updatedAt: now,
    },
  });
  await prisma.tradingProfileVersion.create({
    data: {
      id: ids.profileVersionId,
      profileId: ids.profileId,
      version: 1,
      status: "ACTIVE",
      schemaVersion: "trading-profile.v1",
      config: {},
      activatedAt: now,
      createdAt: now,
    },
  });
  await prisma.riskPolicyVersion.create({
    data: {
      id: ids.policyVersionId,
      key: `${testRunId}:risk-policy-key`,
      profileVersionId: ids.profileVersionId,
      schemaVersion: "risk-policy.v1",
      config: {},
      active: true,
      createdAt: now,
    },
  });
  await prisma.marketSession.create({
    data: {
      id: ids.sessionId,
      venue: "XTSE",
      sessionDate: new Date("2026-09-06T04:00:00.000Z"),
      timezone: "America/Toronto",
      openAt: new Date("2026-09-06T13:30:00.000Z"),
      closeAt: new Date("2026-09-06T20:00:00.000Z"),
      forcedExitAt: new Date("2026-09-06T19:50:00.000Z"),
      status: "OPEN",
      isEarlyClose: false,
      createdAt: now,
      updatedAt: now,
    },
  });
  await prisma.riskDecisionRecord.create({
    data: {
      id: ids.riskDecisionId,
      accountId: ids.accountId,
      profileVersionId: ids.profileVersionId,
      policyVersionId: ids.policyVersionId,
      outcome: "APPROVE",
      symbol: "SHOP.TO",
      approvedQty: "10",
      riskAmount: "25.0000",
      buyingPowerRequired: "500.0000",
      reasonCodes: [],
      inputSnapshot: riskContext,
      decidedAt: now,
      expiresAt,
      createdAt: now,
    },
  });
}

describePostgres("risk reservations against real PostgreSQL", () => {
  beforeEach(async () => {
    await cleanup();
    await seedGraph();
  });

  afterAll(async () => {
    if (!runPostgresIntegration) return;
    await cleanup();
    await prisma.$disconnect();
  });

  it("serializes duplicate reservation attempts by account lock and idempotency key", async () => {
    const attempts = await Promise.all([
      reserveRiskForApprovedDecision({
        riskDecisionId: ids.riskDecisionId,
        idempotencyKey: `${testRunId}:reservation`,
        accountId: ids.accountId,
        sessionId: ids.sessionId,
        symbol: "SHOP.TO",
        decision: approvedDecision,
        now,
      }),
      reserveRiskForApprovedDecision({
        riskDecisionId: ids.riskDecisionId,
        idempotencyKey: `${testRunId}:reservation`,
        accountId: ids.accountId,
        sessionId: ids.sessionId,
        symbol: "SHOP.TO",
        decision: approvedDecision,
        now,
      }),
    ]);

    expect(attempts.every((attempt) => attempt.outcome === "RESERVED")).toBe(true);
    expect(attempts.filter((attempt) => attempt.outcome === "RESERVED" && attempt.created)).toHaveLength(1);

    const reservations = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
      'SELECT COUNT(*)::bigint AS "count" FROM "risk_reservations" WHERE "accountId" = $1',
      ids.accountId,
    );
    const dailyStates = await prisma.$queryRawUnsafe<Array<{ openRiskAmount: string; grossExposureAmount: string; entriesApproved: number }>>(
      'SELECT "openRiskAmount"::text AS "openRiskAmount", "grossExposureAmount"::text AS "grossExposureAmount", "entriesApproved" FROM "daily_risk_states" WHERE "accountId" = $1 AND "sessionId" = $2',
      ids.accountId,
      ids.sessionId,
    );

    expect(Number(reservations[0]?.count)).toBe(1);
    expect(dailyStates).toEqual([{ openRiskAmount: "25.0000", grossExposureAmount: "500.0000", entriesApproved: 1 }]);
  });

  it("rejects missing persisted risk context before allocating new capacity", async () => {
    await prisma.riskDecisionRecord.update({ where: { id: ids.riskDecisionId }, data: { inputSnapshot: {} } });
    expect(await reserveRiskForApprovedDecision({
      riskDecisionId: ids.riskDecisionId, idempotencyKey: `${testRunId}:reservation`,
      accountId: ids.accountId, sessionId: ids.sessionId, symbol: "SHOP.TO", decision: approvedDecision, now,
    })).toEqual({ outcome: "REJECTED", reasonCodes: ["RISK_PROPOSED_TRADE_INVALID"] });
    expect(await prisma.riskReservation.count({ where: { accountId: ids.accountId } })).toBe(0);
    expect(await prisma.dailyRiskState.count({ where: { accountId: ids.accountId } })).toBe(0);
  });

  it("clears kill switches exactly once", async () => {
    await prisma.engineKillSwitch.create({
      data: {
        id: ids.killSwitchId,
        scope: "ACCOUNT",
        accountId: ids.accountId,
        active: true,
        reasonCode: "RISK_KILL_SWITCH_ACTIVE",
        reason: "operator pause",
        metadata: {},
        activatedAt: now,
      },
    });

    const results = await Promise.all([
      clearEngineKillSwitch({ id: ids.killSwitchId, clearedBy: ids.userId, now }),
      clearEngineKillSwitch({ id: ids.killSwitchId, clearedBy: ids.userId, now }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
