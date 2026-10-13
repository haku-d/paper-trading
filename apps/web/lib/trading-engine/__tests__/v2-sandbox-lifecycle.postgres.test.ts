import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { evaluateRiskDecision } from "@/lib/trading-engine/risk-evaluation";
import { RiskEvaluationInputSchema, RISK_REJECTION_REASON_CODES as riskReasons } from "@/lib/trading-engine/risk-policy";
import type { TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";

const flag = vi.hoisted(() => {
  const previous = process.env.STRATEGY_V2_ENABLED;
  process.env.STRATEGY_V2_ENABLED = "true";
  return { previous };
});

// Only offline market data and the actionable marker seam are replaced.
// lib/db, runner, risk, planner, executor, fill engine and reconciler stay real.
vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: { getQuote: vi.fn(), getQuotes: vi.fn(), getBars: vi.fn() },
}));
vi.mock("@/lib/trading-engine/trade-candidate-markers", async (original) => ({
  ...await original<typeof import("@/lib/trading-engine/trade-candidate-markers")>(),
  detectTradeCandidateSignals: vi.fn(),
}));

import { marketDataService } from "@/lib/market-data/market-data-service";
import { detectTradeCandidateSignals } from "@/lib/trading-engine/trade-candidate-markers";
import {
  AS_OF, assertV2PostgresUrl, bars, createV2PostgresFixture, dailyBars, entrySignal, gapBars, quote,
  type V2PostgresFixture,
} from "./fixtures/v2-postgres-fixture";

const enabled = process.env.RUN_V2_POSTGRES_TESTS === "1";
// Fail during collection, before any import of lib/db, rather than skip on a bad URL.
if (enabled) assertV2PostgresUrl();
const describePostgres = enabled ? describe : describe.skip;

afterAll(() => {
  if (flag.previous === undefined) delete process.env.STRATEGY_V2_ENABLED;
  else process.env.STRATEGY_V2_ENABLED = flag.previous;
});

// These checks never instantiate Prisma or connect to any database.
describe("v2 PostgreSQL fail-closed URL guard", () => {
  const allowed = "postgresql://test:test@127.0.0.1:55439/trading_engine_v2_test?schema=public";
  const env = (url = allowed): NodeJS.ProcessEnv => ({ NODE_ENV: "test", RUN_V2_POSTGRES_TESTS: "1", DATABASE_URL: url, DIRECT_URL: url });
  it("accepts only the explicit opt-in, loopback disposable database and identical direct URL", () => {
    expect(assertV2PostgresUrl(env())).toBe(allowed);
    expect(() => assertV2PostgresUrl({ ...env(), RUN_V2_POSTGRES_TESTS: "0" })).toThrow();
    expect(() => assertV2PostgresUrl({ ...env(), DIRECT_URL: undefined })).toThrow();
    expect(() => assertV2PostgresUrl({ ...env(), DIRECT_URL: `${allowed}&connection_limit=1` })).toThrow();
    for (const url of [
      allowed.replace("127.0.0.1", "localhost"), allowed.replace("127.0.0.1", "db.example.com"),
      allowed.replace("55439", "5432"), allowed.replace("trading_engine_v2_test", "paper_trading"),
      `${allowed}&host=/tmp`, allowed.replace("schema=public", "schema=other"),
    ]) expect(() => assertV2PostgresUrl(env(url)), url).toThrow();
  });
});

describePostgres("v2 sandbox lifecycle — real PostgreSQL / real modules", () => {
  let prisma: PrismaClient;
  let fixture: V2PostgresFixture;
  let runner: typeof import("@/lib/trading-engine/v2-runner-integration");
  let lifecycle: typeof import("@/lib/trading-engine/autonomous-paper-engine");
  let reconciler: typeof import("@/lib/trading-engine/autonomous-fill-reconciler");
  let FillEngine: typeof import("@/lib/trading/fill-engine").SimulatedFillEngine;

  beforeAll(async () => {
    assertV2PostgresUrl();
    // Skipped suites never load the application Prisma singleton.
    ({ prisma } = await import("@/lib/db"));
    [runner, lifecycle, reconciler] = await Promise.all([
      import("@/lib/trading-engine/v2-runner-integration"),
      import("@/lib/trading-engine/autonomous-paper-engine"),
      import("@/lib/trading-engine/autonomous-fill-reconciler"),
    ]);
    ({ SimulatedFillEngine: FillEngine } = await import("@/lib/trading/fill-engine"));
    // Verify the server-side identity as well as the URL before seeding/DDL.
    const identity = await prisma.$queryRaw<Array<{ database: string; port: number; version: number }>>`
      SELECT current_database() AS database, inet_server_port() AS port,
        current_setting('server_version_num')::integer AS version`;
    expect(identity).toHaveLength(1);
    expect(identity[0]).toMatchObject({ database: "trading_engine_v2_test", port: 55439 });
    expect(identity[0].version).toBeGreaterThanOrEqual(160000);
    expect(identity[0].version).toBeLessThan(170000);
  }, 30_000);

  beforeEach(async () => {
    assertV2PostgresUrl();
    vi.clearAllMocks();
    // Prisma relies on real setTimeout for transactions and its query engine.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AS_OF);
    fixture = createV2PostgresFixture(prisma);
    await fixture.seed();
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([entrySignal]);
    setQuote(10.1);
    vi.mocked(marketDataService.getBars).mockImplementation(async (symbol, interval, range) => {
      if (![fixture.options.symbol, "XIU.TO"].includes(symbol)) throw new Error(`Unexpected offline market symbol: ${symbol}`);
      return {
        bars: interval === "5m" ? bars : range === "5d" ? gapBars : dailyBars,
        meta: { symbol, currency: "CAD", exchange: "TOR", interval, range },
      };
    });
  }, 30_000);

  afterEach(async () => {
    try { if (fixture) await fixture.cleanup(); }
    finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  }, 30_000);
  afterAll(async () => { if (prisma) await prisma.$disconnect(); });

  function setQuote(price: number) {
    vi.mocked(marketDataService.getQuote).mockResolvedValue(quote(price));
    vi.mocked(marketDataService.getQuotes).mockResolvedValue([quote(price)]);
  }
  async function enter() {
    const result = await runner.runV2AutonomousChartSignalForSymbol(fixture.options);
    expect(result, JSON.stringify(result)).toMatchObject({ outcome: "ENTRY_CREATED", lifecycle: { outcome: "ENTRY_CREATED" } });
    if (result.outcome !== "ENTRY_CREATED" || result.lifecycle.outcome !== "ENTRY_CREATED") {
      throw new Error(`Real runner entry blocked: ${JSON.stringify(result)}`);
    }
    return result.lifecycle;
  }
  async function fillEntry() {
    const entry = await enter();
    const engine = new FillEngine();
    engine.setCommissionConfig({ perShare: 0, min: 0 });
    await engine.processNewOrder(entry.entryOrderId);
    await engine.processPendingOrders();
    expect(await prisma.order.findUniqueOrThrow({ where: { id: entry.entryOrderId } })).toMatchObject({ status: "OPEN" });
    expect(await prisma.fill.count({ where: { orderId: entry.entryOrderId } })).toBe(0);
    setQuote(10.09);
    await engine.processPendingOrders();
    expect(await prisma.order.findUniqueOrThrow({ where: { id: entry.entryOrderId } })).toMatchObject({ status: "FILLED" });
    const reservation = await prisma.riskReservation.findUniqueOrThrow({ where: { id: entry.reservationId } });
    expect(reservation.status).toBe("CONSUMED");
    const position = await prisma.position.findUniqueOrThrow({ where: { accountId_symbol: { accountId: fixture.ids.accountId, symbol: fixture.options.symbol } } });
    expect(position.quantity.equals(reservation.quantity)).toBe(true);
    const stopLeg = await prisma.tradeOrderLeg.findUniqueOrThrow({
      where: { tradeId_role: { tradeId: entry.tradeId, role: "PROTECTIVE_STOP" } }, include: { order: true },
    });
    expect(stopLeg.order).toMatchObject({ side: "SELL", orderType: "STOP", status: "PENDING_NEW" });
    expect(stopLeg.order!.qty!.equals(reservation.quantity)).toBe(true);
    await engine.processNewOrder(stopLeg.orderId!);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: stopLeg.orderId! } })).toMatchObject({ status: "OPEN" });
    return { entry, engine, stopId: stopLeg.orderId! };
  }

  it("runs entry → marketable fill → stop protection → runner exit → exactly-once risk release", async () => {
    const errors = vi.spyOn(console, "error");
    const { entry, engine, stopId } = await fillEntry();
    const plan = await prisma.tradePlanRecord.findUniqueOrThrow({ where: { id: entry.planId } });
    const risk = await prisma.riskDecisionRecord.findUniqueOrThrow({ where: { id: plan.riskDecisionId } });
    expect(plan).toMatchObject({ status: "ACTIVE", profileVersionId: fixture.ids.profileVersionId });
    expect(risk).toMatchObject({ outcome: "APPROVE", profileVersionId: fixture.ids.profileVersionId });
    expect(risk.approvedQty!.gt(0)).toBe(true);
    expect(await prisma.tradeEpisode.findUniqueOrThrow({ where: { id: entry.tradeId } })).toMatchObject({ openedAt: AS_OF });
    expect(await fixture.counts()).toMatchObject({ plans: 1, orders: 2, reservations: 1, trades: 1, fills: 1, attributions: 1, risks: 1 });
    const filled = await fixture.counts();
    await engine.processNewOrder(entry.entryOrderId);
    expect(await reconciler.reconcileAutonomousPaperFills({ accountId: fixture.ids.accountId })).toBe(0);
    expect(await fixture.counts()).toEqual(filled);

    vi.setSystemTime(new Date(AS_OF.getTime() + 300_000));
    setQuote(10.4);
    vi.mocked(detectTradeCandidateSignals).mockReturnValue([{ ...entrySignal, direction: "out", reasons: ["Chart exit"] }]);
    const exit = await runner.runV2AutonomousChartSignalForSymbol({ ...fixture.options, asOf: new Date() });
    expect(exit, JSON.stringify(exit)).toMatchObject({ outcome: "EXIT_CREATED", lifecycle: { outcome: "EXIT_CREATED" } });
    if (exit.outcome !== "EXIT_CREATED" || exit.lifecycle.outcome !== "EXIT_CREATED") throw new Error(JSON.stringify(exit));
    const retry = await runner.runV2AutonomousChartSignalForSymbol({ ...fixture.options, asOf: new Date() });
    expect(retry).toMatchObject({ outcome: "EXIT_CREATED", lifecycle: { exitOrderId: exit.lifecycle.exitOrderId } });
    await engine.processNewOrder(exit.lifecycle.exitOrderId);
    expect(await fixture.counts()).toMatchObject({ fills: 2, attributions: 2, orders: 3 });
    expect(await prisma.position.count({ where: { accountId: fixture.ids.accountId } })).toBe(0);
    const trade = await prisma.tradeEpisode.findUniqueOrThrow({ where: { id: entry.tradeId } });
    expect(trade).toMatchObject({ status: "CLOSED", exitReason: "emergency" });
    expect(trade.realizedPnl.gt(0)).toBe(true);
    expect(await prisma.tradePlanRecord.findUniqueOrThrow({ where: { id: entry.planId } })).toMatchObject({ status: "COMPLETED" });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: stopId } })).toMatchObject({ status: "CANCELED" });
    expect(await prisma.riskReservation.findUniqueOrThrow({ where: { id: entry.reservationId } })).toMatchObject({ status: "RELEASED" });
    const state = await prisma.dailyRiskState.findUniqueOrThrow({ where: { accountId_sessionId: { accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId } } });
    expect(state.openRiskAmount.toFixed(4)).toBe("0.0000");
    expect(state.grossExposureAmount.toFixed(4)).toBe("0.0000");
    expect((await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } })).reservedCash.toFixed(4)).toBe("0.0000");
    const closed = await fixture.counts();
    await engine.processNewOrder(exit.lifecycle.exitOrderId);
    expect(await reconciler.reconcileAutonomousPaperFills({ accountId: fixture.ids.accountId })).toBe(0);
    expect(await fixture.counts()).toEqual(closed);
    expect(await prisma.engineJournalEntry.count({ where: { accountId: fixture.ids.accountId, eventType: "RISK_RELEASED" } })).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  }, 30_000);

  it("observes concurrent same-candidate runner entries without hiding persistence/race blockers", async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 2 }, () => runner.runV2AutonomousChartSignalForSymbol(fixture.options)));
    const counts = await fixture.counts();
    // Keep actual outcomes in test output: ERROR/P2002/deadlock are blockers, not
    // alternate successes or expected failures that would conceal a regression.
    const report = JSON.stringify({ attempts, counts });
    console.info("[v2-postgres concurrent entries]", report);
    expect(attempts.every((attempt) => attempt.status === "fulfilled"), report).toBe(true);
    const results = attempts.flatMap((attempt) => attempt.status === "fulfilled" ? [attempt.value] : []);
    expect(results.some((result) => result.outcome === "ENTRY_CREATED"), report).toBe(true);
    for (const result of results) {
      if (result.outcome === "BLOCKED") expect(result.reasonCodes, report).toEqual(["BLOCKED", "ENTRY_RESERVATION_ALREADY_IN_PROGRESS"]);
      else expect(result.outcome, report).toBe("ENTRY_CREATED");
    }
    expect(counts, report).toMatchObject({ signals: 1, qualities: 1, risks: 1, reservations: 1, plans: 1, orders: 1, trades: 1, legs: 4 });
    const state = await prisma.dailyRiskState.findUniqueOrThrow({ where: { accountId_sessionId: { accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId } } });
    const reservation = await prisma.riskReservation.findFirstOrThrow({ where: { accountId: fixture.ids.accountId } });
    expect(state.entriesApproved).toBe(1);
    expect(state.openRiskAmount.equals(reservation.riskAmount)).toBe(true);
    expect(state.grossExposureAmount.equals(reservation.cashAmount)).toBe(true);
    const recovered = await enter();
    const original = results.find((result) => result.outcome === "ENTRY_CREATED");
    expect(original).toMatchObject({ lifecycle: { entryOrderId: recovered.entryOrderId, tradeId: recovered.tradeId, reservationId: recovered.reservationId } });
    expect(await fixture.counts()).toEqual(counts);
  }, 30_000);

  const capCases = [
    { cap: "open risk", reason: riskReasons.openRiskLimitExceeded },
    { cap: "max positions", reason: riskReasons.maxPositionsExceeded },
    { cap: "gross exposure", reason: riskReasons.grossExposureLimitExceeded },
    { cap: "symbol exposure", reason: riskReasons.symbolExposureLimitExceeded },
    { cap: "sector exposure", reason: riskReasons.sectorExposureLimitExceeded },
    { cap: "cash", reason: riskReasons.cashUnavailable },
    { cap: "nondefault absolute risk", reason: riskReasons.openRiskLimitExceeded },
  ] as const;

  for (const existing of [false, true]) {
    it.each(capCases)(`serializes distinct candidates at $cap — ${existing ? "existing position + pending entry, no double count" : "no executable entries"}`, async ({ cap, reason }) => {
      // Wide test-only limits keep all but the selected gate nonbinding.
      await fixture.setRiskProfile({
        riskPerTradePct: 10, absoluteRiskPerTradeCad: 15, maxOpenRiskPct: 20,
        maxPositions: 10, maxGrossExposurePct: 200, maxSymbolExposurePct: 100,
        maxSectorExposurePct: 200,
      });
      if (existing) {
        const first = await lifecycle.createAutonomousPaperEntry(await fixture.candidate("BTE.TO", 1, await fixture.riskBaseline("BTE.TO")));
        expect(first).toMatchObject({ outcome: "ENTRY_CREATED" });
        if (first.outcome !== "ENTRY_CREATED") throw new Error(JSON.stringify(first));
        const engine = new FillEngine();
        engine.setCommissionConfig({ perShare: 0, min: 0 });
        // Marketable at exactly the planned price: no mark-to-market drift.
        const exactQuote = { ...quote(10), bidPrice: 10, askPrice: 10 };
        vi.mocked(marketDataService.getQuote).mockResolvedValue(exactQuote);
        vi.mocked(marketDataService.getQuotes).mockResolvedValue([exactQuote]);
        await engine.processNewOrder(first.entryOrderId);
        await engine.processPendingOrders();
        expect(await prisma.order.findUniqueOrThrow({ where: { id: first.entryOrderId } })).toMatchObject({ status: "FILLED" });
        expect(await prisma.riskReservation.findUniqueOrThrow({ where: { id: first.reservationId } })).toMatchObject({ status: "CONSUMED" });
        const pending = await lifecycle.createAutonomousPaperEntry(await fixture.candidate("BTE.TO", 2, await fixture.riskBaseline("BTE.TO")));
        expect(pending).toMatchObject({ outcome: "ENTRY_CREATED" });
        expect((await fixture.riskBaseline("BTE.TO")).portfolio).toMatchObject({
          openPositionCount: 2, openRiskAmount: "30.0000", grossExposureAmount: "300.0000",
          symbolExposureAmount: "300.0000", sectorExposureAmount: "300.0000",
        });
        expect((await fixture.riskBaseline("BTE.TO")).account).toMatchObject({ equity: "10000.0000", cashAvailable: "9700.0000" });
      }

      const symbols = cap === "symbol exposure" ? ["BTE.TO", "BTE.TO"] : ["CNQ.TO", "SU.TO"];
      const perTradeRisk = cap === "nondefault absolute risk" ? 6 : 15;
      const perTradeCash = perTradeRisk * 10;
      if (cap === "cash") {
        // Keep equity real: cash is low, while broad exposure caps remain loose.
        // No fabricated account-equity input or application threshold changes.
        await prisma.account.update({ where: { id: fixture.ids.accountId }, data: { cashBalance: (existing ? 150 : 0) + perTradeCash * 1.5 } });

      }
      const baseline = await fixture.riskBaseline(symbols[0]);
      const equity = new Prisma.Decimal(baseline.account.equity);
      const pct = (amount: number | string) => new Prisma.Decimal(amount).div(equity).mul(100).toNumber();
      const riskCap = new Prisma.Decimal(baseline.portfolio.openRiskAmount).plus(perTradeRisk * 1.5);
      const exposureCap = new Prisma.Decimal(baseline.portfolio.grossExposureAmount).plus(perTradeCash * 1.5);
      const symbolCap = new Prisma.Decimal(baseline.portfolio.symbolExposureAmount).plus(perTradeCash * 1.5);
      await fixture.setRiskProfile({
        absoluteRiskPerTradeCad: perTradeRisk,
        ...(cap === "open risk" || cap === "nondefault absolute risk" ? {
          riskPerTradePct: pct(perTradeRisk), maxOpenRiskPct: pct(riskCap.toFixed(4)),
        } : {}),
        ...(cap === "max positions" ? { maxPositions: baseline.portfolio.openPositionCount + 1 } : {}),
        ...(cap === "gross exposure" ? {
          maxGrossExposurePct: pct(exposureCap.toFixed(4)), maxSymbolExposurePct: pct(exposureCap.toFixed(4)), maxSectorExposurePct: undefined,
        } : {}),
        ...(cap === "symbol exposure" ? { maxSymbolExposurePct: pct(symbolCap.toFixed(4)) } : {}),
        ...(cap === "sector exposure" ? { maxSectorExposurePct: pct(exposureCap.toFixed(4)) } : {}),
      });
      // Both upstream analyses finish before either reserve call starts. Same
      // baseline, distinct signal/quality IDs (even in the same-symbol case).
      const inputs = [
        await fixture.candidate(symbols[0], 3, baseline),
        await fixture.candidate(symbols[1], 4, await fixture.riskBaseline(symbols[1])),
      ];
      expect(inputs[0].planning.signal.signalId).not.toBe(inputs[1].planning.signal.signalId);
      expect(inputs[0].planning.qualityDecisionId).not.toBe(inputs[1].planning.qualityDecisionId);
      expect(inputs[0].risk.account).toEqual(inputs[1].risk.account);
      expect(inputs[0].risk.portfolio).toEqual(inputs[1].risk.portfolio);
      for (const input of inputs) expect(evaluateRiskDecision(input.risk)).toMatchObject({
        outcome: "APPROVE", approvedQty: String(perTradeRisk), riskAmount: perTradeRisk.toFixed(4), buyingPowerRequired: perTradeCash.toFixed(4),
      });
      // Check the fixed approvals against every cap, independently of the
      // fresh evaluator's ability to resize a new candidate.
      const exceeds = (amount: Prisma.Decimal, limitPct: number) => amount.gt(equity.mul(limitPct).div(100));
      const limits = fixture.profile.risk;
      const combinedViolations = [
        [riskReasons.openRiskLimitExceeded, exceeds(new Prisma.Decimal(baseline.portfolio.openRiskAmount).plus(perTradeRisk * 2), limits.maxOpenRiskPct)],
        [riskReasons.maxPositionsExceeded, baseline.portfolio.openPositionCount + 2 > limits.maxPositions],
        [riskReasons.grossExposureLimitExceeded, exceeds(new Prisma.Decimal(baseline.portfolio.grossExposureAmount).plus(perTradeCash * 2), limits.maxGrossExposurePct)],
        [riskReasons.symbolExposureLimitExceeded, exceeds(new Prisma.Decimal(baseline.portfolio.symbolExposureAmount).plus(perTradeCash * (symbols[0] === symbols[1] ? 2 : 1)), limits.maxSymbolExposurePct)],
        [riskReasons.sectorExposureLimitExceeded, exceeds(new Prisma.Decimal(baseline.portfolio.sectorExposureAmount!).plus(perTradeCash * 2), limits.maxSectorExposurePct ?? 50)],
        [riskReasons.cashUnavailable, new Prisma.Decimal(baseline.account.cashAvailable).lt(perTradeCash * 2)],
      ].filter(([, breached]) => breached).map(([code]) => code);
      expect(combinedViolations).toEqual([reason]);
      const combined = structuredClone(inputs[0].risk);
      combined.account.cashAvailable = new Prisma.Decimal(combined.account.cashAvailable).minus(perTradeCash).toFixed(4);
      combined.portfolio.openPositionCount += 1;
      combined.portfolio.openRiskAmount = new Prisma.Decimal(combined.portfolio.openRiskAmount).plus(perTradeRisk).toFixed(4);
      combined.portfolio.grossExposureAmount = new Prisma.Decimal(combined.portfolio.grossExposureAmount).plus(perTradeCash).toFixed(4);
      combined.portfolio.sectorExposureAmount = combined.portfolio.grossExposureAmount;
      if (symbols[0] === symbols[1]) combined.portfolio.symbolExposureAmount = new Prisma.Decimal(combined.portfolio.symbolExposureAmount).plus(perTradeCash).toFixed(4);
      // Cash/exposure sizing can shrink fresh approvals; the gate must instead
      // reject an already approved stale allocation rather than execute it.
      const fresh = evaluateRiskDecision(combined);
      if (cap === "open risk" || cap === "nondefault absolute risk" || cap === "max positions") {
        expect(fresh).toMatchObject({ outcome: "REJECT", reasonCodes: [reason] });
      } else {
        expect(fresh).toMatchObject({ outcome: "APPROVE" });
        if (fresh.outcome === "APPROVE") expect(Number(fresh.approvedQty)).toBeLessThan(perTradeRisk);
      }

      const before = await fixture.counts();
      const attempts = await Promise.allSettled(inputs.map((input) => lifecycle.createAutonomousPaperEntry(input)));
      const report = JSON.stringify({ cap, existing, attempts, counts: await fixture.counts() });
      for (const attempt of attempts) expect(attempt.status, report).toBe("fulfilled");
      const results = attempts.flatMap((attempt) => attempt.status === "fulfilled" ? [attempt.value] : []);
      expect(results.map((result) => result.outcome).sort(), report).toEqual(["BLOCKED", "ENTRY_CREATED"]);
      expect(results.find((result) => result.outcome === "BLOCKED"), report).toMatchObject({ reasonCodes: [reason] });
      const winner = results.find((result) => result.outcome === "ENTRY_CREATED");
      if (!winner || winner.outcome !== "ENTRY_CREATED") throw new Error(report);
      expect(winner.riskDecision).toMatchObject({ approvedQty: String(perTradeRisk), riskAmount: perTradeRisk.toFixed(4), buyingPowerRequired: perTradeCash.toFixed(4) });
      const afterCounts = await fixture.counts();
      for (const key of ["reservations", "plans", "orders", "trades"] as const) expect(afterCounts[key] - before[key], `${key}: ${report}`).toBe(1);
      expect(afterCounts.legs - before.legs, report).toBe(4);
      expect(afterCounts.risks - before.risks, report).toBe(2);
      expect(afterCounts.fills, report).toBe(before.fills);
      const decisions = await prisma.riskDecisionRecord.findMany({ where: { qualityDecisionId: { in: inputs.map((input) => input.planning.qualityDecisionId) } } });
      expect(decisions).toHaveLength(2);
      for (const decision of decisions) {
        expect(decision.outcome).toBe("APPROVE");
        const snapshot = RiskEvaluationInputSchema.parse(decision.inputSnapshot);
        const original = inputs.find((input) => input.planning.qualityDecisionId === decision.qualityDecisionId)!;
        expect(snapshot).toEqual(original.risk);
      }
      const after = await fixture.riskBaseline(symbols[0]);
      expect(after.account.equity).toBe(baseline.account.equity);
      expect(after.account.cashAvailable).toBe(new Prisma.Decimal(baseline.account.cashAvailable).minus(perTradeCash).toFixed(4));
      expect(after.portfolio.openPositionCount).toBe(baseline.portfolio.openPositionCount + 1);
      expect(after.portfolio.openRiskAmount).toBe(new Prisma.Decimal(baseline.portfolio.openRiskAmount).plus(perTradeRisk).toFixed(4));
      expect(after.portfolio.grossExposureAmount).toBe(new Prisma.Decimal(baseline.portfolio.grossExposureAmount).plus(perTradeCash).toFixed(4));
      expect(after.portfolio.sectorExposureAmount).toBe(after.portfolio.grossExposureAmount);
      const winnerSymbol = winner.allocationPreview.symbol;
      for (const symbol of new Set(symbols)) {
        const old = inputs.find((input) => input.risk.candidate.symbol === symbol)!.risk.portfolio.symbolExposureAmount;
        expect((await fixture.riskBaseline(symbol)).portfolio.symbolExposureAmount).toBe(new Prisma.Decimal(old).plus(symbol === winnerSymbol ? perTradeCash : 0).toFixed(4));
      }
      const order = await prisma.order.findUniqueOrThrow({ where: { id: winner.entryOrderId } });
      expect(order).toMatchObject({ status: "PENDING_NEW", symbol: winnerSymbol, side: "BUY", orderType: "LIMIT" });
      expect(order.qty!.toFixed(0)).toBe(String(perTradeRisk));
      const reservation = await prisma.riskReservation.findUniqueOrThrow({ where: { id: winner.reservationId } });
      expect(reservation).toMatchObject({ status: "ACTIVE", riskDecisionId: winner.riskDecisionRecordId });
      expect(reservation.riskAmount.toFixed(4)).toBe(perTradeRisk.toFixed(4));
      expect(reservation.cashAmount.toFixed(4)).toBe(perTradeCash.toFixed(4));
      const state = await prisma.dailyRiskState.findUniqueOrThrow({ where: { accountId_sessionId: { accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId } } });
      expect(state.entriesApproved).toBe((existing ? 2 : 0) + 1);
      expect(state.openRiskAmount.toFixed(4)).toBe(after.portfolio.openRiskAmount);

      expect(state.grossExposureAmount.toFixed(4)).toBe(((existing ? 300 : 0) + perTradeCash).toFixed(4));
    }, 30_000);
  }

  function setExactQuote(price = 10) {
    const exact = { ...quote(price), bidPrice: price, askPrice: price };
    vi.mocked(marketDataService.getQuote).mockResolvedValue(exact);
    vi.mocked(marketDataService.getQuotes).mockResolvedValue([exact]);
  }

  async function fillCandidate(entry: Extract<Awaited<ReturnType<typeof lifecycle.createAutonomousPaperEntry>>, { outcome: "ENTRY_CREATED" }>) {
    setExactQuote();
    const engine = new FillEngine();
    engine.setCommissionConfig({ perShare: 0, min: 0 });
    await engine.processNewOrder(entry.entryOrderId);
    await engine.processPendingOrders();
    expect(await prisma.order.findUniqueOrThrow({ where: { id: entry.entryOrderId } })).toMatchObject({ status: "FILLED" });
    expect(await prisma.riskReservation.findUniqueOrThrow({ where: { id: entry.reservationId } })).toMatchObject({ status: "CONSUMED", releasedAt: null });
    const stop = await prisma.tradeOrderLeg.findUniqueOrThrow({
      where: { tradeId_role: { tradeId: entry.tradeId, role: "PROTECTIVE_STOP" } }, include: { order: true },
    });
    expect(stop.order).toMatchObject({ side: "SELL", orderType: "STOP", status: "PENDING_NEW" });
    expect(stop.order!.qty!.toFixed(0)).toBe(entry.riskDecision.approvedQty);
    await engine.processNewOrder(stop.orderId!);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: stop.orderId! } })).toMatchObject({ status: "OPEN" });
    return engine;
  }

  it.each([
    { cap: "risk", reason: riskReasons.openRiskLimitExceeded, outcome: "RISK_REJECTED" },
    { cap: "cash", reason: riskReasons.cashUnavailable, outcome: "BLOCKED" },
    { cap: "slots", reason: riskReasons.maxPositionsExceeded, outcome: "BLOCKED" },
  ] as const)("retains a live entry after approval TTL during new-candidate cleanup — $cap", async ({ cap, reason, outcome }) => {
    await fixture.setRiskProfile({
      riskPerTradePct: cap === "risk" ? 0.15 : 10, absoluteRiskPerTradeCad: 15,
      maxOpenRiskPct: cap === "risk" ? 0.225 : 20, maxPositions: cap === "slots" ? 1 : 10,
      maxGrossExposurePct: 200, maxSymbolExposurePct: cap === "cash" ? 200 : 100, maxSectorExposurePct: 200,
    });
    if (cap === "cash") await prisma.account.update({ where: { id: fixture.ids.accountId }, data: { cashBalance: "225" } });
    const input = await fixture.candidate("BTE.TO", 1, await fixture.riskBaseline("BTE.TO"));
    const entry = await lifecycle.createAutonomousPaperEntry(input);
    expect(entry).toMatchObject({ outcome: "ENTRY_CREATED" });
    if (entry.outcome !== "ENTRY_CREATED") throw new Error(JSON.stringify(entry));
    const engine = new FillEngine();
    await engine.processNewOrder(entry.entryOrderId);
    const originalOrder = await prisma.order.findUniqueOrThrow({ where: { id: entry.entryOrderId } });
    expect(originalOrder.status).toBe("OPEN");
    const original = await prisma.riskReservation.findUniqueOrThrow({ where: { id: entry.reservationId } });
    const before = await fixture.riskBaseline("BTE.TO");
    const stateBefore = await prisma.dailyRiskState.findUniqueOrThrow({ where: { accountId_sessionId: { accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId } } });
    vi.setSystemTime(new Date(AS_OF.getTime() + 6 * 60_000));
    expect(original.expiresAt.getTime()).toBeLessThan(Date.now());
    expect(originalOrder).toMatchObject({ timeInForce: "DAY", status: "OPEN", canceledAt: null, filledQty: new Prisma.Decimal("0") });

    // This public engine path actually runs expireRiskReservations before
    // producing the next decision; a direct create call alone would not.
    const next = await lifecycle.executeAutonomousPaperEntryFromChartSignal({
      ...fixture.options, analysisId: `${fixture.ids.accountId}:after-ttl`, asOf: new Date(),
      signal: { ...entrySignal, time: Date.now() / 1000, reasons: ["Distinct candidate after approval TTL"] },
      quality: { passed: true, rejectedReasons: [], score: 95, factors: [] },
      quote: { ...quote(10), bidPrice: 10, askPrice: 10 }, bars, dailyBars,
      prices: { entryPrice: 10, stopPrice: 9, targetPrice: 12 }, tradingProfile: fixture.profile,
    });
    expect(next, JSON.stringify(next)).toMatchObject({ outcome });
    if (next?.outcome === "RISK_REJECTED") expect(next.decision).toMatchObject({ reasonCodes: [reason] });
    else expect(next).toMatchObject({ reasonCodes: [reason] });
    expect(await prisma.riskReservation.findUniqueOrThrow({ where: { id: entry.reservationId } })).toEqual(original);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: originalOrder.id } })).toEqual(originalOrder);
    expect(await fixture.riskBaseline("BTE.TO")).toEqual(before);
    expect(await prisma.dailyRiskState.findUniqueOrThrow({ where: { id: stateBefore.id } })).toEqual(stateBefore);
    expect(await fixture.counts()).toMatchObject({ reservations: 1, plans: 1, orders: 1, trades: 1, fills: 0, risks: 2 });
    await fillCandidate(entry);
    expect((await fixture.riskBaseline("BTE.TO")).portfolio).toMatchObject({
      openPositionCount: 1, openRiskAmount: "15.0000", grossExposureAmount: "150.0000", symbolExposureAmount: "150.0000",
    });
    expect(await fixture.counts()).toMatchObject({ reservations: 1, plans: 1, orders: 2, trades: 1, fills: 1, attributions: 1 });
    expect(await prisma.engineJournalEntry.count({ where: { accountId: fixture.ids.accountId, eventType: "RISK_RELEASED" } })).toBe(0);
  }, 30_000);

  it.each([false, true])("does not offset unrelated account reserves with autonomous local metadata — legacy local reserve %s", async (legacyLocalReserve) => {
    await fixture.setRiskProfile({
      riskPerTradePct: 2, absoluteRiskPerTradeCad: 1000, maxOpenRiskPct: 10,
      maxPositions: 10, maxGrossExposurePct: 100, maxSymbolExposurePct: 100, maxSectorExposurePct: 100,
    });
    await prisma.account.update({ where: { id: fixture.ids.accountId }, data: { cashBalance: "100000", reservedCash: "80000" } });
    const unrelated = await prisma.order.create({ data: {
      accountId: fixture.ids.accountId, clientOrderId: `${fixture.ids.accountId}:unrelated-funded-buy`,
      symbol: "XIU.TO", side: "BUY", orderType: "LIMIT", timeInForce: "DAY",
      qty: "80000", limitPrice: "1", status: "OPEN", reservedCash: "80000",
    } });
    const upstream = await fixture.riskBaseline("BTE.TO");
    expect(upstream.account.cashAvailable).toBe("20000.0000");
    const entry = await lifecycle.createAutonomousPaperEntry(await fixture.candidate("BTE.TO", 1, upstream));
    expect(entry).toMatchObject({ outcome: "ENTRY_CREATED", riskDecision: { approvedQty: "1000", buyingPowerRequired: "10000.0000" } });
    if (entry.outcome !== "ENTRY_CREATED") throw new Error(JSON.stringify(entry));
    const order = await prisma.order.findUniqueOrThrow({ where: { id: entry.entryOrderId } });
    expect(order.reservedCash.toFixed(4)).toBe("0.0000");
    if (legacyLocalReserve) {
      // Reproduce the historical unbacked local field, without ever incrementing
      // Account.reservedCash. It must not be inferred to fund this reservation.
      await prisma.order.update({ where: { id: order.id }, data: { reservedCash: "10000" } });
    }
    expect((await fixture.riskBaseline("BTE.TO")).account.cashAvailable).toBe("10000.0000");
    await fixture.setRiskProfile({ absoluteRiskPerTradeCad: 1500 });
    const nextInput = await fixture.candidate("CNQ.TO", 2, upstream);
    expect(evaluateRiskDecision(nextInput.risk)).toMatchObject({ outcome: "APPROVE", approvedQty: "1500", buyingPowerRequired: "15000.0000" });
    const before = await fixture.counts();
    const next = await lifecycle.createAutonomousPaperEntry(nextInput);
    expect(next, JSON.stringify(next)).toMatchObject({ outcome: "BLOCKED", reasonCodes: [riskReasons.cashUnavailable] });
    const after = await fixture.counts();
    for (const key of ["reservations", "orders", "plans", "trades", "fills"] as const) expect(after[key]).toBe(before[key]);
    expect(after.risks - before.risks).toBe(1);
    const decision = await prisma.riskDecisionRecord.findFirstOrThrow({ where: { qualityDecisionId: nextInput.planning.qualityDecisionId } });
    expect(decision.outcome).toBe("APPROVE");
    expect(RiskEvaluationInputSchema.parse(decision.inputSnapshot)).toEqual(nextInput.risk);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } })).reservedCash.toFixed(4)).toBe("80000.0000");
    expect(await prisma.order.findUniqueOrThrow({ where: { id: unrelated.id } })).toEqual(unrelated);
    if (legacyLocalReserve) return;

    const fillEngine = await fillCandidate(entry);
    let account = await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } });
    expect(account.cashBalance.toFixed(4)).toBe("90000.0000");
    expect(account.reservedCash.toFixed(4)).toBe("80000.0000");
    expect((await fixture.riskBaseline("BTE.TO")).account.cashAvailable).toBe("10000.0000");
    const exit = await lifecycle.executeAutonomousPaperExitFromChartSignal({
      ...fixture.options, signal: { ...entrySignal, direction: "out", reasons: ["Release only autonomous risk"] },
    });
    expect(exit).toMatchObject({ outcome: "EXIT_CREATED" });
    if (exit.outcome !== "EXIT_CREATED") throw new Error(JSON.stringify(exit));
    await fillEngine.processNewOrder(exit.exitOrderId);
    account = await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } });
    expect(account.cashBalance.toFixed(4)).toBe("100000.0000");
    expect(account.reservedCash.toFixed(4)).toBe("80000.0000");
    expect(await prisma.order.findUniqueOrThrow({ where: { id: unrelated.id } })).toEqual(unrelated);
    expect(await prisma.riskReservation.findUniqueOrThrow({ where: { id: entry.reservationId } })).toMatchObject({ status: "RELEASED" });
    expect((await fixture.riskBaseline("BTE.TO")).account.cashAvailable).toBe("20000.0000");
    const state = await prisma.dailyRiskState.findUniqueOrThrow({ where: { accountId_sessionId: { accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId } } });
    expect(state.openRiskAmount.toFixed(4)).toBe("0.0000");
    expect(state.grossExposureAmount.toFixed(4)).toBe("0.0000");
  }, 30_000);

  it("uses current position quantity × price when a second BUY leaves a smaller cached market value", async () => {
    await fixture.setRiskProfile({
      riskPerTradePct: 10, absoluteRiskPerTradeCad: 15, maxOpenRiskPct: 20,
      maxPositions: 10, maxGrossExposurePct: 100, maxSymbolExposurePct: 100, maxSectorExposurePct: 100,
    });
    const first = await lifecycle.createAutonomousPaperEntry(await fixture.candidate("BTE.TO", 1, await fixture.riskBaseline("BTE.TO")));
    expect(first).toMatchObject({ outcome: "ENTRY_CREATED" });
    if (first.outcome !== "ENTRY_CREATED") throw new Error(JSON.stringify(first));
    await fillCandidate(first);
    await prisma.position.update({ where: { accountId_symbol: { accountId: fixture.ids.accountId, symbol: "BTE.TO" } }, data: { currentPrice: "10", marketValue: "150" } });
    const second = await lifecycle.createAutonomousPaperEntry(await fixture.candidate("BTE.TO", 2, await fixture.riskBaseline("BTE.TO")));
    expect(second).toMatchObject({ outcome: "ENTRY_CREATED" });
    if (second.outcome !== "ENTRY_CREATED") throw new Error(JSON.stringify(second));
    await fillCandidate(second);
    const position = await prisma.position.findUniqueOrThrow({ where: { accountId_symbol: { accountId: fixture.ids.accountId, symbol: "BTE.TO" } } });
    expect(position.quantity.toFixed(0)).toBe("30");
    expect(position.marketValue!.toFixed(4)).toBe("150.0000");
    expect(position.quantity.mul(position.currentPrice!).toFixed(4)).toBe("300.0000");
    const actual = await fixture.riskBaseline("BTE.TO");
    expect(actual.account).toMatchObject({ equity: "10000.0000", cashAvailable: "9700.0000" });
    expect(actual.portfolio).toMatchObject({ openPositionCount: 2, openRiskAmount: "30.0000", grossExposureAmount: "300.0000", symbolExposureAmount: "300.0000" });
    await fixture.setRiskProfile({ maxSymbolExposurePct: 3.75 });
    // A stale upstream analysis sees only the cache; it approves another $150.
    // The lock-time gate must see $300 already held and reject $450 > $375.
    const stale = { account: { ...actual.account, equity: "9850.0000" }, portfolio: { ...actual.portfolio, grossExposureAmount: "150.0000", symbolExposureAmount: "150.0000", sectorExposureAmount: "150.0000" } };
    const nextInput = await fixture.candidate("BTE.TO", 3, stale);
    expect(evaluateRiskDecision(nextInput.risk)).toMatchObject({ outcome: "APPROVE", buyingPowerRequired: "150.0000" });
    const before = await fixture.counts();
    expect(await lifecycle.createAutonomousPaperEntry(nextInput)).toMatchObject({ outcome: "BLOCKED", reasonCodes: [riskReasons.symbolExposureLimitExceeded] });
    const after = await fixture.counts();
    for (const key of ["reservations", "orders", "plans", "trades", "fills"] as const) expect(after[key]).toBe(before[key]);
    expect(after.risks - before.risks).toBe(1);
    const decision = await prisma.riskDecisionRecord.findFirstOrThrow({ where: { qualityDecisionId: nextInput.planning.qualityDecisionId } });
    expect(decision.outcome).toBe("APPROVE");
    expect(RiskEvaluationInputSchema.parse(decision.inputSnapshot)).toEqual(nextInput.risk);
    expect(await fixture.riskBaseline("BTE.TO")).toEqual(actual);
    expect(await prisma.position.findUniqueOrThrow({ where: { id: position.id } })).toEqual(position);
  }, 30_000);

  it("directly rejects a pinned nondefault absolute-cap approval when equity shrinks its effective per-trade budget", async () => {
    await fixture.setRiskProfile({ riskPerTradePct: 0.06, absoluteRiskPerTradeCad: 6, maxOpenRiskPct: 20 });
    const input = await fixture.candidate("BTE.TO", 1, await fixture.riskBaseline("BTE.TO"));
    const approval = evaluateRiskDecision(input.risk);
    expect(approval).toMatchObject({ outcome: "APPROVE", approvedQty: "6", riskAmount: "6.0000", buyingPowerRequired: "60.0000" });
    if (approval.outcome !== "APPROVE") throw new Error(JSON.stringify(approval));
    const record = await prisma.riskDecisionRecord.create({ data: {
      accountId: fixture.ids.accountId, qualityDecisionId: input.planning.qualityDecisionId,
      profileVersionId: fixture.ids.profileVersionId, policyVersionId: input.riskPolicyVersionId,
      outcome: "APPROVE", symbol: "BTE.TO", approvedQty: approval.approvedQty, riskAmount: approval.riskAmount,
      buyingPowerRequired: approval.buyingPowerRequired, reasonCodes: [],
      inputSnapshot: input.risk as Prisma.InputJsonObject, decidedAt: AS_OF, expiresAt: new Date(approval.expiresAt),
    } });
    await prisma.account.update({ where: { id: fixture.ids.accountId }, data: { cashBalance: "5000" } });
    // The active profile is intentionally different: only the persisted decision
    // context may govern this approval, not a later profile or a default $15 cap.
    await fixture.setRiskProfile({ riskPerTradePct: 1, absoluteRiskPerTradeCad: 15 });
    const { reserveRiskForApprovedDecision } = await import("@/lib/trading-engine/risk-reservations");
    expect(await reserveRiskForApprovedDecision({
      riskDecisionId: record.id, idempotencyKey: `risk-reservation:${record.id}`, accountId: fixture.ids.accountId,
      sessionId: fixture.ids.sessionId, symbol: "BTE.TO", strategyVersionId: input.strategyVersionId, decision: approval, now: AS_OF,
    })).toEqual({ outcome: "REJECTED", reasonCodes: [riskReasons.riskPerTradeExceeded] });
    expect(await prisma.riskDecisionRecord.findUniqueOrThrow({ where: { id: record.id } })).toEqual(record);
    expect(await fixture.counts()).toMatchObject({ risks: 1, reservations: 0, orders: 0, plans: 0, trades: 0, fills: 0 });
    expect(await prisma.dailyRiskState.count({ where: { accountId: fixture.ids.accountId } })).toBe(0);
    const account = await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } });
    expect(account.cashBalance.toFixed(4)).toBe("5000.0000");
    expect(account.reservedCash.toFixed(4)).toBe("0.0000");
  }, 30_000);

  it("directly rejects a stale $7 approval against its pinned $6 absolute cap despite spare percentage risk", async () => {
    await fixture.setRiskProfile({ riskPerTradePct: 0.1, absoluteRiskPerTradeCad: 6, maxOpenRiskPct: 20 });
    const input = await fixture.candidate("BTE.TO", 1, await fixture.riskBaseline("BTE.TO"));
    // Reproduce a stale policy computation, not an invented approval payload:
    // the real evaluator computes $7, but the persisted lock-time context pins $6.
    const oldContext = structuredClone(input.risk);
    oldContext.profile.risk.absoluteRiskPerTradeCad = 7;
    const approval = evaluateRiskDecision(oldContext);
    expect(approval).toMatchObject({ outcome: "APPROVE", approvedQty: "7", riskAmount: "7.0000", buyingPowerRequired: "70.0000" });
    if (approval.outcome !== "APPROVE") throw new Error(JSON.stringify(approval));
    const record = await prisma.riskDecisionRecord.create({ data: {
      accountId: fixture.ids.accountId, qualityDecisionId: input.planning.qualityDecisionId,
      profileVersionId: fixture.ids.profileVersionId, policyVersionId: input.riskPolicyVersionId,
      outcome: "APPROVE", symbol: "BTE.TO", approvedQty: approval.approvedQty, riskAmount: approval.riskAmount,
      buyingPowerRequired: approval.buyingPowerRequired, reasonCodes: [],
      inputSnapshot: input.risk as Prisma.InputJsonObject, decidedAt: AS_OF, expiresAt: new Date(approval.expiresAt),
    } });
    await prisma.account.update({ where: { id: fixture.ids.accountId }, data: { cashBalance: "9000" } });
    await fixture.setRiskProfile({ absoluteRiskPerTradeCad: 15 });
    expect(new Prisma.Decimal("9000").mul(input.risk.profile.risk.riskPerTradePct).div(100).gt(approval.riskAmount)).toBe(true);
    const { reserveRiskForApprovedDecision } = await import("@/lib/trading-engine/risk-reservations");
    expect(await reserveRiskForApprovedDecision({
      riskDecisionId: record.id, idempotencyKey: `risk-reservation:${record.id}`, accountId: fixture.ids.accountId,
      sessionId: fixture.ids.sessionId, symbol: "BTE.TO", strategyVersionId: input.strategyVersionId, decision: approval, now: AS_OF,
    })).toEqual({ outcome: "REJECTED", reasonCodes: [riskReasons.riskPerTradeExceeded] });
    expect(await prisma.riskDecisionRecord.findUniqueOrThrow({ where: { id: record.id } })).toEqual(record);
    expect(await fixture.counts()).toMatchObject({ risks: 1, reservations: 0, orders: 0, plans: 0, trades: 0, fills: 0 });
    expect(await prisma.dailyRiskState.count({ where: { accountId: fixture.ids.accountId } })).toBe(0);
    const account = await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } });
    expect(account.cashBalance.toFixed(4)).toBe("9000.0000");
    expect(account.reservedCash.toFixed(4)).toBe("0.0000");
  }, 30_000);

  it("serializes exits with distinct marker keys into exactly one executable order/link", async () => {
    const { entry, engine } = await fillEntry();
    vi.setSystemTime(new Date(AS_OF.getTime() + 300_000));
    setQuote(10.4);
    const markers: TradeCandidateSignal[] = [
      { ...entrySignal, direction: "out", reasons: ["First exit marker"] },
      { ...entrySignal, direction: "out", time: entrySignal.time + 300, reasons: ["Distinct exit marker"] },
    ];
    const exits = await Promise.all(markers.map((signal) => lifecycle.executeAutonomousPaperExitFromChartSignal({
      userId: fixture.ids.userId, accountId: fixture.ids.accountId, symbol: fixture.options.symbol, signal, asOf: new Date(),
    })));
    expect(exits, JSON.stringify(exits)).toEqual([
      expect.objectContaining({ outcome: "EXIT_CREATED" }), expect.objectContaining({ outcome: "EXIT_CREATED" }),
    ]);
    if (exits[0].outcome !== "EXIT_CREATED" || exits[1].outcome !== "EXIT_CREATED") throw new Error(JSON.stringify(exits));
    expect(exits[0].exitOrderId).toBe(exits[1].exitOrderId);
    expect(await prisma.order.count({ where: { accountId: fixture.ids.accountId, clientOrderId: { startsWith: `chart-exit:${entry.tradeId}:` } } })).toBe(1);
    const legs = await prisma.tradeOrderLeg.findMany({ where: { tradeId: entry.tradeId, role: "EMERGENCY_EXIT" } });
    expect(legs).toHaveLength(1);
    expect(legs[0].orderId).toBe(exits[0].exitOrderId);
    await engine.processNewOrder(exits[0].exitOrderId);
    expect(await fixture.counts()).toMatchObject({ fills: 2, attributions: 2, orders: 3 });
    expect(await prisma.position.count({ where: { accountId: fixture.ids.accountId } })).toBe(0);
  }, 30_000);

  it("enforces actual PostgreSQL trade-role/order uniqueness and trade/plan/order foreign keys", async () => {
    const entry = await enter();
    const before = await fixture.counts();
    const data = { tradeId: entry.tradeId, planId: entry.planId, intendedQty: "1" };
    await expect(prisma.tradeOrderLeg.create({ data: { ...data, role: "ENTRY" } })).rejects.toMatchObject({ code: "P2002" });
    await expect(prisma.tradeOrderLeg.create({ data: { ...data, role: "EMERGENCY_EXIT", orderId: entry.entryOrderId } })).rejects.toMatchObject({ code: "P2002" });
    for (const invalid of [
      { tradeId: `${fixture.ids.accountId}:missing-trade` },
      { planId: `${fixture.ids.accountId}:missing-plan` },
      { orderId: `${fixture.ids.accountId}:missing-order` },
    ]) {
      await expect(prisma.tradeOrderLeg.create({ data: { ...data, role: "EMERGENCY_EXIT", ...invalid } })).rejects.toMatchObject({ code: "P2003" });
    }
    expect(await fixture.counts()).toEqual(before);
  }, 30_000);

  it("rolls back plan/order/episode/leg writes on a real PostgreSQL insert failure and compensates risk", async () => {
    await fixture.installLegFailure();
    try {
      const result = await runner.runV2AutonomousChartSignalForSymbol(fixture.options);
      expect(result, JSON.stringify(result)).toMatchObject({ outcome: "ERROR", error: expect.stringContaining("V2_TEST_TRADE_ORDER_LEG_INSERT_FAILURE") });
      expect(await fixture.counts()).toMatchObject({
        signals: 1, qualities: 1, risks: 1, reservations: 1,
        plans: 0, orders: 0, trades: 0, legs: 0, fills: 0, attributions: 0, transactions: 0,
      });
      const reservation = await prisma.riskReservation.findFirstOrThrow({ where: { accountId: fixture.ids.accountId } });
      expect(reservation).toMatchObject({ status: "RELEASED", releaseReason: "ENTRY_CREATION_FAILED" });
      const account = await prisma.account.findUniqueOrThrow({ where: { id: fixture.ids.accountId } });
      expect(account.cashBalance.toFixed(4)).toBe("10000.0000");
      expect(account.reservedCash.toFixed(4)).toBe("0.0000");
      const state = await prisma.dailyRiskState.findUniqueOrThrow({ where: { accountId_sessionId: { accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId } } });
      expect(state.openRiskAmount.toFixed(4)).toBe("0.0000");
      expect(state.grossExposureAmount.toFixed(4)).toBe("0.0000");
      // Entry compensation releases persisted capacity without a trade-close
      // journal event. A second real release must not decrement capacity again.
      const { releaseRiskReservation } = await import("@/lib/trading-engine/risk-reservations");
      expect(await releaseRiskReservation({
        reservationId: reservation.id, accountId: fixture.ids.accountId, sessionId: fixture.ids.sessionId,
        riskAmount: reservation.riskAmount, cashAmount: reservation.cashAmount,
        reason: "ENTRY_CREATION_FAILED", now: AS_OF,
      })).toBe(false);
      expect(await prisma.dailyRiskState.findUniqueOrThrow({ where: { id: state.id } })).toEqual(state);
      expect(await prisma.riskReservation.findUniqueOrThrow({ where: { id: reservation.id } })).toEqual(reservation);
    } finally { await fixture.removeLegFailure(); }
  }, 30_000);
});
