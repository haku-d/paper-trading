import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { Bar, Quote } from "@/lib/market-data/types";
import { STRATEGY_CONTRACT_VERSION } from "@/lib/trading-engine/pipeline-contracts";
import { RiskEvaluationInputSchema } from "@/lib/trading-engine/risk-policy";
import type { createAutonomousPaperEntry } from "@/lib/trading-engine/autonomous-paper-engine";
import type { TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";
import { DEFAULT_TRADING_PROFILE_V2, TradingProfileSnapshotV2Schema } from "@/lib/trading-engine/trading-profile";

export const AS_OF = new Date("2026-09-21T18:30:00.000Z");

/** Must run before importing lib/db, connecting, cleanup, or installing DDL. */
export function assertV2PostgresUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.RUN_V2_POSTGRES_TESTS !== "1") throw new Error("RUN_V2_POSTGRES_TESTS=1 is required");
  const raw = env.DATABASE_URL;
  if (!raw || env.DIRECT_URL !== raw) throw new Error("DATABASE_URL and DIRECT_URL must be present and identical");
  const url = new URL(raw);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1" ||
      url.port !== "55439" || url.pathname !== "/trading_engine_v2_test" || url.hash ||
      [...url.searchParams].some(([key, value]) => key !== "schema" || value !== "public")) {
    throw new Error("Refusing PostgreSQL outside 127.0.0.1:55439/trading_engine_v2_test (public schema only)");
  }
  return raw;
}

export const bars: Bar[] = Array.from({ length: 60 }, (_, i) => {
  const close = Number((9.51 + i * 0.01).toFixed(2));
  return {
    time: AS_OF.getTime() / 1000 - (60 - i) * 300,
    open: close - 0.04, high: close + 0.02, low: close - 0.18, close,
    volume: i === 59 ? 600_000 : 200_000,
  };
});
export const dailyBars: Bar[] = Array.from({ length: 30 }, (_, i) => ({
  time: Date.UTC(2026, 7, 10 + i, 13, 30) / 1000,
  open: 9.5, high: 10.5, low: 9, close: 9.5, volume: 2_000_000,
}));
export const gapBars: Bar[] = [
  { time: Date.UTC(2026, 8, 18, 13, 30) / 1000, open: 9.5, high: 10, low: 9, close: 9.5, volume: 2_000_000 },
  { time: Date.UTC(2026, 8, 21, 13, 30) / 1000, open: 9.5, high: 10.5, low: 9.4, close: 10.1, volume: 2_000_000 },
];
export const entrySignal: TradeCandidateSignal = {
  id: "momentum_breakout", direction: "in", strength: "strong", confidence: 95,
  time: bars[59].time, barIndex: 59,
  reasons: ["Completed bullish breakout with increasing volume"],
  evidence: { close: 10.1, support: 9.9, low: 9.9 },
};
export function quote(price = 10.1): Quote {
  return {
    symbol: "BTE.TO", shortName: "Fixture", longName: "Offline PostgreSQL fixture",
    price, previousClose: 9.5, change: price - 9.5, changePercent: (price / 9.5 - 1) * 100,
    open: 9.5, high: 10.5, low: 9.4, volume: 2_000_000,
    bidPrice: price - 0.005, askPrice: price + 0.005,
    currency: "CAD", exchange: "TOR", exchangeName: "Toronto", marketState: "REGULAR",
    updatedAt: new Date().toISOString(),
  };
}

export function createV2PostgresFixture(prisma: PrismaClient) {
  const runId = `v2-pg-${randomUUID()}`;
  const ids = {
    userId: `${runId}:user`, accountId: `${runId}:account`, profileId: `${runId}:profile`,
    profileVersionId: `${runId}:profile.v2`, sessionId: `${runId}:session`,
  };
  let profile = TradingProfileSnapshotV2Schema.parse({
    ...DEFAULT_TRADING_PROFILE_V2, profileId: ids.profileId, profileVersionId: ids.profileVersionId,
  });
  const options = { userId: ids.userId, accountId: ids.accountId, sessionId: ids.sessionId, symbol: "BTE.TO", asOf: AS_OF };
  // Identifiers are generated locally, never interpolated from URLs or caller input.
  const triggerName = `v2_leg_fail_${randomUUID().replaceAll("-", "")}`;
  let triggerInstalled = false;

  async function seed() {
    assertV2PostgresUrl();
    await prisma.$transaction(async (tx) => {
      await tx.user.create({ data: { id: ids.userId, email: `${runId}@example.test`, timezone: "America/Toronto", currency: "CAD" } });
      await tx.account.create({ data: {
        id: ids.accountId, userId: ids.userId, mode: "SANDBOX", name: "Isolated v2 PostgreSQL verification",
        currency: "CAD", cashBalance: new Prisma.Decimal("10000"), initialBalance: new Prisma.Decimal("10000"),
        reservedCash: new Prisma.Decimal("0"), slippageBps: 0, active: true,
      } });
      await tx.tradingProfile.create({ data: { id: ids.profileId, userId: ids.userId, accountId: ids.accountId, name: profile.name } });
      await tx.tradingProfileVersion.create({ data: {
        id: ids.profileVersionId, profileId: ids.profileId, version: 2, status: "ACTIVE",
        schemaVersion: profile.schemaVersion, config: profile as Prisma.InputJsonObject, activatedAt: AS_OF,
      } });
      await tx.tradingProfile.update({ where: { id: ids.profileId }, data: { activeVersionId: ids.profileVersionId } });
      await tx.marketSession.create({ data: {
        id: ids.sessionId, venue: "XTSE", sessionDate: new Date("2026-09-21T00:00:00.000Z"),
        timezone: "America/Toronto", openAt: new Date("2026-09-21T13:30:00.000Z"),
        closeAt: new Date("2026-09-21T20:00:00.000Z"), forcedExitAt: new Date("2026-09-21T19:50:00.000Z"),
        status: "OPEN", isEarlyClose: false,
      } });
    });
  }

  async function setRiskProfile(risk: Partial<typeof profile.risk>) {
    assertV2PostgresUrl();
    profile = TradingProfileSnapshotV2Schema.parse({ ...profile, risk: { ...profile.risk, ...risk } });
    await prisma.tradingProfileVersion.update({
      where: { id: ids.profileVersionId }, data: { config: profile as Prisma.InputJsonObject },
    });
  }

  // Independent accounting oracle: a consumed reservation contributes risk,
  // but its filled position (not the reservation) contributes exposure/cash.
  async function riskBaseline(symbol: string) {
    assertV2PostgresUrl();
    const [account, positions, reservations] = await Promise.all([
      prisma.account.findUniqueOrThrow({ where: { id: ids.accountId } }),
      prisma.position.findMany({ where: { accountId: ids.accountId, quantity: { gt: 0 } } }),
      prisma.riskReservation.findMany({ where: { accountId: ids.accountId, status: { in: ["ACTIVE", "CONSUMED"] } } }),
    ]);
    // Approval TTL is not the lifetime of an already executable entry.
    const pending = reservations.filter((r) => r.status === "ACTIVE");
    const sum = (values: Prisma.Decimal[]) => values.reduce((total, value) => total.plus(value), new Prisma.Decimal("0"));
    const value = (p: typeof positions[number]) => p.quantity.mul(p.currentPrice ?? p.averageCost);
    const positionExposure = sum(positions.map(value));
    const pendingCash = sum(pending.map((r) => r.cashAmount));
    const gross = positionExposure.plus(pendingCash);
    return {
      account: {
        id: ids.accountId, currency: "CAD" as const,
        equity: account.cashBalance.plus(positionExposure).toFixed(4),
        cashAvailable: account.cashBalance.minus(account.reservedCash).minus(pendingCash).toFixed(4),
      },
      portfolio: {
        openPositionCount: reservations.length + positions.filter((p) => !reservations.some((r) => r.status === "CONSUMED" && r.symbol === p.symbol)).length,
        openRiskAmount: sum(reservations.map((r) => r.riskAmount)).toFixed(4),
        grossExposureAmount: gross.toFixed(4),
        symbolExposureAmount: sum([
          ...positions.filter((p) => p.symbol === symbol).map(value),
          ...pending.filter((r) => r.symbol === symbol).map((r) => r.cashAmount),
        ]).toFixed(4),
        // No sector classifier exists in this contract: use the conservative
        // shared/unknown-sector bucket for these deliberately related candidates.
        sectorExposureAmount: gross.toFixed(4),
        dayRealizedPnl: "0.0000", currentDrawdownPct: 0, consecutiveLosses: 0,
      },
    };
  }

  async function candidate(symbol: string, sequence: number, baseline: Awaited<ReturnType<typeof riskBaseline>>) {
    assertV2PostgresUrl();
    const strategyVersionId = "TSX_SHORT_DURATION_MOMENTUM.v2";
    const riskPolicyVersionId = "risk-policy.v1";
    // Seed only upstream contracts; decisions, reservations and executable
    // artifacts must be produced by the actual engine.
    await prisma.strategyVersion.upsert({ where: { key: strategyVersionId }, update: {}, create: {
      id: strategyVersionId, key: strategyVersionId, name: "PG cap regression", schemaVersion: STRATEGY_CONTRACT_VERSION, config: {}, active: true,
    } });
    await prisma.riskPolicyVersion.upsert({ where: { key: riskPolicyVersionId }, update: {}, create: {
      id: riskPolicyVersionId, key: riskPolicyVersionId, schemaVersion: "risk-policy.v1", config: {}, active: true,
    } });
    const barTime = new Date(AS_OF.getTime() - sequence * 300_000);
    const expiresAt = new Date(AS_OF.getTime() + 600_000);
    const signal = await prisma.setupSignalRecord.create({ data: {
      profileVersionId: ids.profileVersionId, strategyVersionId, setup: "BREAKOUT", direction: "LONG",
      symbol, barTime, state: "TRIGGERED", triggerPrice: "10", invalidationPrice: "9", targetPrice: "12",
      expiresAt, evidence: {}, reasonCodes: [],
    } });
    const quality = await prisma.qualityDecisionRecord.create({ data: {
      signalId: signal.id, profileVersionId: ids.profileVersionId, strategyVersionId,
      outcome: "PASS", symbol, barTime, decidedAt: AS_OF, reasonCodes: [], inputSnapshot: {},
    } });
    const risk = RiskEvaluationInputSchema.parse({
      ...baseline,
      candidate: {
        analysisId: `${runId}:candidate:${sequence}`, userId: ids.userId, accountId: ids.accountId,
        symbol, strategyVersion: strategyVersionId, profileVersionId: ids.profileVersionId,
        barTime: barTime.toISOString(), qualityPassed: true, score: 95,
      },
      proposedTrade: { symbol, direction: "long", entryPrice: "10.0000", stopPrice: "9.0000", targetPrice: "12.0000", latestPrice: "10.0000", estimatedSlippageBps: 0 },
      liquidity: { averageDailyVolumeShares: 2_000_000 },
      controls: { killSwitchActive: false, inputsStale: false }, profile, asOf: AS_OF.toISOString(),
    });
    return {
      enabled: true, accountId: ids.accountId, sessionId: ids.sessionId, strategyVersionId, riskPolicyVersionId, risk, asOf: AS_OF,
      planning: {
        signal: {
          contractVersion: STRATEGY_CONTRACT_VERSION, signalId: signal.id, profileVersionId: ids.profileVersionId,
          strategyVersionId, setup: "BREAKOUT", direction: "LONG", symbol, barTime: barTime.toISOString(),
          state: "TRIGGERED", triggerPrice: "10.0000", invalidationPrice: "9.0000", targetPrice: "12.0000",
          expiresAt: expiresAt.toISOString(), evidence: [{ code: "PG_CAP_CANDIDATE", passed: true, message: "Finalized upstream fixture candidate", measured: { entry: 10, stop: 9, target: 12 } }],
        },
        qualityDecisionId: quality.id, strategyVersionId, gapBand: "NORMAL", exitModel: "FIXED_2R",
        market: { currentPrice: "10.0000" }, execution: { tickSize: "0.01", lotSize: 1 },
      },
    } satisfies Parameters<typeof createAutonomousPaperEntry>[0];
  }

  async function removeLegFailure() {
    assertV2PostgresUrl();
    if (!triggerInstalled) return;
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${triggerName}" ON "trade_order_legs"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${triggerName}"()`);
    triggerInstalled = false;
  }

  async function installLegFailure() {
    assertV2PostgresUrl();
    // Transactional DDL avoids a leaked function if CREATE TRIGGER fails. The
    // trigger affects only this fixture's account, even in the disposable DB.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE FUNCTION "${triggerName}"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM "trade_episodes" WHERE "id" = NEW."tradeId" AND "accountId" = '${ids.accountId}') THEN
            RAISE EXCEPTION 'V2_TEST_TRADE_ORDER_LEG_INSERT_FAILURE';
          END IF;
          RETURN NEW;
        END;
      $$`);
      await tx.$executeRawUnsafe(`CREATE TRIGGER "${triggerName}" BEFORE INSERT ON "trade_order_legs"
        FOR EACH ROW EXECUTE FUNCTION "${triggerName}"()`);
    });
    triggerInstalled = true;
  }

  async function counts() {
    const account = { accountId: ids.accountId };
    const ownedProfile = { profileVersionId: ids.profileVersionId };
    const [plans, orders, reservations, trades, legs, fills, attributions, transactions, risks, signals, qualities] = await Promise.all([
      prisma.tradePlanRecord.count({ where: account }), prisma.order.count({ where: account }),
      prisma.riskReservation.count({ where: account }), prisma.tradeEpisode.count({ where: account }),
      prisma.tradeOrderLeg.count({ where: { trade: account } }), prisma.fill.count({ where: { order: account } }),
      prisma.fillAttribution.count({ where: { trade: account } }), prisma.transaction.count({ where: account }),
      prisma.riskDecisionRecord.count({ where: account }), prisma.setupSignalRecord.count({ where: ownedProfile }),
      prisma.qualityDecisionRecord.count({ where: ownedProfile }),
    ]);
    return { plans, orders, reservations, trades, legs, fills, attributions, transactions, risks, signals, qualities };
  }

  async function cleanup() {
    assertV2PostgresUrl();
    await removeLegFailure();
    // No global truncate: explicit dependency order, restricted to owned IDs.
    // Production creates shared strategy/risk-policy versions; leave those intact.
    await prisma.$transaction(async (tx) => {
      await tx.engineJournalEntry.deleteMany({ where: { accountId: ids.accountId } });
      await tx.tradeEpisode.deleteMany({ where: { accountId: ids.accountId } });
      await tx.tradePlanRecord.deleteMany({ where: { accountId: ids.accountId } });
      await tx.riskReservation.deleteMany({ where: { accountId: ids.accountId } });
      await tx.riskDecisionRecord.deleteMany({ where: { accountId: ids.accountId } });
      await tx.qualityDecisionRecord.deleteMany({ where: { profileVersionId: ids.profileVersionId } });
      await tx.scoreCardRecord.deleteMany({ where: { profileVersionId: ids.profileVersionId } });
      await tx.setupSignalRecord.deleteMany({ where: { profileVersionId: ids.profileVersionId } });
      await tx.rejectedTrigger.deleteMany({ where: { accountId: ids.accountId } });
      await tx.user.deleteMany({ where: { id: ids.userId } });
      await tx.marketSession.deleteMany({ where: { id: ids.sessionId } });
    });
  }
  return { ids, get profile() { return profile; }, options, seed, counts, cleanup, installLegFailure, removeLegFailure, setRiskProfile, riskBaseline, candidate };
}
export type V2PostgresFixture = ReturnType<typeof createV2PostgresFixture>;
