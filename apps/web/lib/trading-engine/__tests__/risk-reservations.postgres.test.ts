import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  clearEngineKillSwitch,
  reserveRiskForApprovedDecision,
} from "@/lib/trading-engine/risk-reservations";
import { RiskDecision } from "@/lib/trading-engine/risk-policy";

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
  competingRiskDecisionId: `${testRunId}:competing-risk-decision`,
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

async function cleanup(): Promise<void> {
  await prisma.$executeRawUnsafe('DELETE FROM "risk_reservations" WHERE "accountId" = $1', ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "daily_risk_states" WHERE "accountId" = $1', ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "engine_kill_switches" WHERE "id" = $1 OR "accountId" = $2', ids.killSwitchId, ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "risk_decision_records" WHERE "id" IN ($1, $2)', ids.riskDecisionId, ids.competingRiskDecisionId);
  await prisma.$executeRawUnsafe('DELETE FROM "risk_policy_versions" WHERE "id" = $1', ids.policyVersionId);
  await prisma.$executeRawUnsafe('DELETE FROM "TradingProfileVersion" WHERE "id" = $1', ids.profileVersionId);
  await prisma.$executeRawUnsafe('DELETE FROM "TradingProfile" WHERE "id" = $1', ids.profileId);
  await prisma.$executeRawUnsafe('DELETE FROM "market_sessions" WHERE "id" = $1', ids.sessionId);
  await prisma.$executeRawUnsafe('DELETE FROM "Account" WHERE "id" = $1', ids.accountId);
  await prisma.$executeRawUnsafe('DELETE FROM "User" WHERE "id" = $1', ids.userId);
}

async function seedGraph(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'INSERT INTO "User" ("id", "email", "timezone", "currency", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6)',
    ids.userId,
    `${testRunId}@example.test`,
    "America/Toronto",
    "CAD",
    now,
    now,
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "Account" ("id", "userId", "mode", "name", "currency", "cashBalance", "reservedCash", "initialBalance", "slippageBps", "active", "createdAt", "updatedAt") VALUES ($1, $2, $3::"AccountMode", $4, $5, $6::numeric, $7::numeric, $8::numeric, $9, $10, $11, $12)',
    ids.accountId,
    ids.userId,
    "SANDBOX",
    "Risk Reservation Test",
    "CAD",
    "100000.0000",
    "0.0000",
    "100000.0000",
    5,
    true,
    now,
    now,
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "TradingProfile" ("id", "userId", "accountId", "name", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6)',
    ids.profileId,
    ids.userId,
    ids.accountId,
    "Risk Reservation Profile",
    now,
    now,
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "TradingProfileVersion" ("id", "profileId", "version", "status", "schemaVersion", "config", "activatedAt", "createdAt") VALUES ($1, $2, $3, $4::"TradingProfileStatus", $5, $6::jsonb, $7, $8)',
    ids.profileVersionId,
    ids.profileId,
    1,
    "ACTIVE",
    "trading-profile.v1",
    "{}",
    now,
    now,
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "risk_policy_versions" ("id", "key", "profileVersionId", "schemaVersion", "config", "active", "createdAt") VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)',
    ids.policyVersionId,
    `${testRunId}:risk-policy-key`,
    ids.profileVersionId,
    "risk-policy.v1",
    "{}",
    true,
    now,
  );
  await prisma.$executeRawUnsafe(
    'INSERT INTO "market_sessions" ("id", "venue", "sessionDate", "timezone", "openAt", "closeAt", "forcedExitAt", "status", "isEarlyClose", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"MarketSessionStatus", $9, $10, $11)',
    ids.sessionId,
    "XTSE",
    new Date("2026-09-06T04:00:00.000Z"),
    "America/Toronto",
    new Date("2026-09-06T13:30:00.000Z"),
    new Date("2026-09-06T20:00:00.000Z"),
    new Date("2026-09-06T19:50:00.000Z"),
    "OPEN",
    false,
    now,
    now,
  );
  const insertRiskDecision = async (id: string, symbol: string) => prisma.$executeRawUnsafe(
    'INSERT INTO "risk_decision_records" ("id", "accountId", "profileVersionId", "policyVersionId", "outcome", "symbol", "approvedQty", "riskAmount", "buyingPowerRequired", "reasonCodes", "inputSnapshot", "decidedAt", "expiresAt", "createdAt") VALUES ($1, $2, $3, $4, $5::"RiskDecisionOutcome", $6, $7::numeric, $8::numeric, $9::numeric, $10::jsonb, $11::jsonb, $12, $13, $14)',
    id, ids.accountId, ids.profileVersionId, ids.policyVersionId, "APPROVE", symbol,
    "10", "25.0000", "500.0000", "[]", "{}", now, expiresAt, now,
  );
  await insertRiskDecision(ids.riskDecisionId, "SHOP.TO");
  await insertRiskDecision(ids.competingRiskDecisionId, "RY.TO");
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

  it("allows only one distinct symbol reservation when concurrent approvals share a one-position limit", async () => {
    const attempts = await Promise.all([
      reserveRiskForApprovedDecision({
        riskDecisionId: ids.riskDecisionId,
        idempotencyKey: `${testRunId}:shop-reservation`,
        accountId: ids.accountId,
        sessionId: ids.sessionId,
        symbol: "SHOP.TO",
        maxOpenPositions: 1,
        decision: approvedDecision,
        now,
      }),
      reserveRiskForApprovedDecision({
        riskDecisionId: ids.competingRiskDecisionId,
        idempotencyKey: `${testRunId}:ry-reservation`,
        accountId: ids.accountId,
        sessionId: ids.sessionId,
        symbol: "RY.TO",
        maxOpenPositions: 1,
        decision: approvedDecision,
        now,
      }),
    ]);

    expect(attempts.filter((attempt) => attempt.outcome === "RESERVED" && attempt.created)).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.outcome === "REJECTED")).toEqual([
      { outcome: "REJECTED", reasonCodes: ["RISK_MAX_POSITIONS_EXCEEDED"] },
    ]);
    const reservations = await prisma.riskReservation.findMany({ where: { accountId: ids.accountId } });
    expect(reservations).toHaveLength(1);
  });

  it("clears kill switches exactly once", async () => {
    await prisma.$executeRawUnsafe(
      'INSERT INTO "engine_kill_switches" ("id", "scope", "accountId", "active", "reasonCode", "reason", "metadata", "activatedAt") VALUES ($1, $2::"KillSwitchScope", $3, $4, $5, $6, $7::jsonb, $8)',
      ids.killSwitchId,
      "ACCOUNT",
      ids.accountId,
      true,
      "RISK_KILL_SWITCH_ACTIVE",
      "operator pause",
      "{}",
      now,
    );

    const results = await Promise.all([
      clearEngineKillSwitch({ id: ids.killSwitchId, clearedBy: ids.userId, now }),
      clearEngineKillSwitch({ id: ids.killSwitchId, clearedBy: ids.userId, now }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
