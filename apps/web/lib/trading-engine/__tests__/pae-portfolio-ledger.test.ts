import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPaePortfolioLedger } from "../pae-portfolio-ledger";
import { DEFAULT_PAE_ENTRY_POLICY } from "../pae-entry-config";
import { createPaeExecutionLedger } from "../pae-execution-ledger";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import type { PaeExecutionFill, PaeExecutionResult } from "../pae-execution-contracts";
import type { PaePortfolioLedgerInput } from "../pae-portfolio-contracts";

const time = Date.parse("2026-06-01T14:00:00Z") / 1000;
const date = "2026-06-01";
function input(overrides: Partial<PaePortfolioLedgerInput> = {}): PaePortfolioLedgerInput {
  return { initialCash: "10000", accountId: "shared", policy: { ...DEFAULT_PAE_ENTRY_POLICY },
    settlement: { mode: "IMMEDIATE_REUSE", releases: [] }, ...overrides };
}
function book(overrides: Partial<PaePortfolioLedgerInput> = {}) {
  const ledger = createPaePortfolioLedger(input(overrides));
  ledger.startSession(date, time);
  return ledger;
}
function trade(options: { cash?: string; pnl?: string | null; reserved?: string; quantity?: number;
  risk?: string; gross?: string | null; stale?: boolean; markTime?: number | null;
  status?: PaeExecutionResult["status"]; fills?: PaeExecutionFill[]; initialCash?: string; positions?: number } = {}): PaeExecutionResult {
  const quantity = options.quantity ?? 10;
  const reserved = options.reserved ?? "0";
  const pnl = options.pnl === undefined ? "0" : options.pnl;
  return { researchOnly: true, executionAuthorized: false, promotionEligible: false,
    status: options.status ?? (quantity ? "OPEN" : "CLOSED"), reason: null, entryResult: null, plan: null,
    modelSha256: null, attemptConsumed: true, cancelledEntryQuantity: 0, protectionActive: quantity > 0,
    fills: options.fills ?? [], events: [], quoteRejections: [], breaches: [],
    ledger: { initialCash: options.initialCash ?? "10000", cash: options.cash ?? "9000", cashReserved: reserved,
      availableCash: "0", positionQuantity: quantity, entryQuantity: 10, entryNotional: "1000", saleNotional: "0",
      feesPaid: "0", realizedPnl: "0", unrealizedPnl: quantity > 0 ? pnl : "0", markedTradeEquity: pnl,
      netTradePnl: pnl, frozenRisk: "40", reservedRisk: "40", realizedR: null,
      markTime: options.markTime === undefined ? time : options.markTime, markStale: options.stale ?? false, orders: [] },
    portfolioDelta: { cash: "999999", openPositions: options.positions ?? (quantity > 0 || reserved !== "0" ? 1 : 0),
      plannedRisk: options.risk ?? (quantity > 0 || reserved !== "0" ? "40" : "0"),
      investedReservedCapital: options.gross === undefined ? (quantity > 0 ? "1000" : reserved) : options.gross,
      dayPnl: "999999" } };
}
function sale(notional = "1100", feeDelta = "5", saleTime = time + 10): PaeExecutionFill {
  return { orderId: "exit", side: "SELL", quantity: 10, price: "110", time: saleTime, reason: "TARGET",
    notional, feeDelta, cashAfter: "10095", positionAfter: 0 };
}
const deferred = (releases: PaePortfolioLedgerInput["settlement"]["releases"] = []): PaePortfolioLedgerInput["settlement"] =>
  ({ mode: "DECLARED_RELEASES", releases });

describe("createPaePortfolioLedger", () => {
  it("starts with one account's capital and requires a session before entry", () => {
    const ledger = createPaePortfolioLedger(input());
    expect(ledger.snapshot(time)).toMatchObject({ cash: "10000", equity: "10000", sessionDate: null,
      sessionStartEquity: null, entriesBlocked: true });
    expect(ledger.entryPortfolio("A", time, false)).toBeNull();
    ledger.startSession(date, time);
    expect(ledger.entryPortfolio("A", time, true)).toEqual({ accountId: "shared", availableTime: time,
      currency: "CAD", sessionStartEquity: "10000", markedEquity: "10000", equityHighWater: "10000",
      cashAvailable: "10000", openRisk: "0", grossExposure: "0", dayPnl: "0", openAndPendingPositions: 0,
      symbolAlreadyOpen: false, entryAttemptAlreadyUsed: true, killSwitchActive: false });
  });

  it("replaces cumulative snapshots idempotently without counting seed cash or delta cash twice", () => {
    const ledger = book();
    const first = trade({ cash: "8997", pnl: "-8" });
    ledger.updateTrade("a", "A", first);
    ledger.updateTrade("a", "A", first);
    ledger.updateTrade("b", "B", trade({ initialCash: "5000", cash: "4500", pnl: "12", gross: "512" }));
    expect(ledger.snapshot(time)).toMatchObject({ cash: "8497", equity: "10004", dayPnl: "4",
      cashReserved: "0", openRisk: "80", grossExposure: "1512", openAndPendingPositions: 2 });
    ledger.updateTrade("a", "A", trade({ cash: "10095", pnl: "95", quantity: 0 }));
    expect(ledger.snapshot(time)).toMatchObject({ cash: "9595", equity: "10107", openRisk: "40",
      grossExposure: "512", openAndPendingPositions: 1 });
    expect(ledger.entryPortfolio("A", time, false)?.symbolAlreadyOpen).toBe(false);
    expect(ledger.entryPortfolio("B", time, false)?.symbolAlreadyOpen).toBe(true);
  });

  it("counts full pending fee/buffer reserves in cash and gross, and retains risk through partial exits", () => {
    const ledger = book();
    ledger.updateTrade("pending", "P", trade({ quantity: 0, reserved: "1013", cash: "10000", gross: "1000" }));
    ledger.updateTrade("open", "A", trade({ quantity: 4, cash: "9600", gross: "400", risk: "40" }));
    expect(ledger.snapshot(time)).toMatchObject({ cash: "9600", cashReserved: "1013", cashAvailable: "8587",
      grossExposure: "1413", openRisk: "80", openAndPendingPositions: 2 });
    expect(ledger.entryPortfolio("P", time, false)?.symbolAlreadyOpen).toBe(true);
    ledger.updateTrade("open", "A", trade({ quantity: 0, cash: "10020", pnl: "20" }));
    expect(ledger.snapshot(time).openRisk).toBe("40");
  });

  it("does not mutate retained results or expose internal breach state", () => {
    const ledger = book();
    const result = trade();
    ledger.updateTrade("a", "A", result);
    result.ledger!.cash = "1";
    result.portfolioDelta!.plannedRisk = "999";
    ledger.suspend("manual");
    ledger.snapshot(time).breaches.length = 0;
    expect(ledger.snapshot(time)).toMatchObject({ cash: "9000", openRisk: "40", breaches: ["manual"] });
  });

  it.each([
    { pnl: null, gross: null, markTime: null },
    { stale: true },
    { markTime: time - 31 },
    { markTime: time + 1 },
    { gross: null },
  ])("blocks entries for unknown or stale open marks: %j", (options) => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade(options));
    expect(ledger.snapshot(time)).toMatchObject({ marksUsable: false, entriesBlocked: true });
    expect(ledger.entryPortfolio("B", time, false)).toBeNull();
  });

  it("freezes an unknown opening equity for the entire session even when marks recover", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ pnl: null, gross: null, markTime: null }));
    ledger.startSession("2026-06-02", time + 86400);
    ledger.updateTrade("a", "A", trade({ markTime: time + 86400 }));
    ledger.startSession("2026-06-02", time + 86401);
    expect(ledger.snapshot(time + 86401)).toMatchObject({ equity: "10000", sessionStartEquity: null, dayPnl: null, entriesBlocked: true });
    expect(ledger.entryPortfolio("B", time + 86401, false)).toBeNull();
  });

  it("ignores mark staleness for flat trades but blocks DATA_ERROR holdings and missing deltas", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10003", pnl: "3", stale: true, markTime: null }));
    expect(ledger.snapshot(time).marksUsable).toBe(true);
    ledger.updateTrade("b", "B", trade({ status: "DATA_ERROR" }));
    expect(ledger.snapshot(time).entriesBlocked).toBe(true);
    expect(ledger.entryPortfolio("C", time, false)).toBeNull();
    const missing = trade();
    missing.portfolioDelta = null;
    ledger.updateTrade("b", "B", missing);
    expect(ledger.snapshot(time).entriesBlocked).toBe(true);
    expect(ledger.entryPortfolio("C", time, false)).toBeNull();
  });

  it("rolls marked capital, not initial cash or cumulative trade PnL, into the next session", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ pnl: "200", cash: "9200" }));
    expect(ledger.snapshot(time).equityHighWater).toBe("10200");
    ledger.startSession("2026-06-02", time + 86400);
    ledger.updateTrade("a", "A", trade({ pnl: "190", cash: "9200", markTime: time + 86400 }));
    expect(ledger.snapshot(time + 86400)).toMatchObject({ cash: "9200", sessionStartEquity: "10200", dayPnl: "-10",
      equityHighWater: "10200" });
  });

  it("latches daily entry loss at equality, including marks/fees, until the next session", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ pnl: "-100" }));
    expect(ledger.snapshot(time)).toMatchObject({ dayPnl: "-100", entriesBlocked: true, emergencyFlatten: false });
    ledger.updateTrade("a", "A", trade({ pnl: "0" }));
    expect(ledger.snapshot(time).entriesBlocked).toBe(true);
    expect(ledger.entryPortfolio("B", time, false)).toBeNull();
    ledger.startSession("2026-06-02", time + 86400);
    ledger.updateTrade("a", "A", trade({ markTime: time + 86400 }));
    expect(ledger.snapshot(time + 86400).entriesBlocked).toBe(false);
  });

  it("latches the 1.5% emergency until rollover but never resets drawdown suspension or high water", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "9850", pnl: "-150" }));
    expect(ledger.snapshot(time)).toMatchObject({ emergencyFlatten: true, suspended: false });
    expect(ledger.entryPortfolio("B", time, false)?.killSwitchActive).toBe(true);
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10000", pnl: "0" }));
    expect(ledger.snapshot(time).emergencyFlatten).toBe(true);
    ledger.startSession("2026-06-02", time + 86400);
    expect(ledger.snapshot(time + 86400).emergencyFlatten).toBe(false);
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "9500", pnl: "-500" }));
    expect(ledger.snapshot(time + 86400)).toMatchObject({ suspended: true, drawdownFraction: "0.05", maxObservedDrawdownFraction: "0.05" });
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10100", pnl: "100" }));
    ledger.startSession("2026-06-03", time + 172800);
    expect(ledger.snapshot(time + 172800)).toMatchObject({ suspended: true, equityHighWater: "10100", maxObservedDrawdownFraction: "0.05" });
    expect(ledger.entryPortfolio("B", time + 172800, false)?.killSwitchActive).toBe(true);
  });

  it("keeps observed over-capacity and gap losses rather than throwing or dropping cash", () => {
    const ledger = book();
    expect(() => ledger.updateTrade("a", "A", trade({ cash: "-10", pnl: "-10010", risk: "150", gross: "10010", positions: 3 }))).not.toThrow();
    const snapshot = ledger.snapshot(time);
    expect(snapshot).toMatchObject({ cash: "-10", equity: "-10", cashAvailable: "0", entriesBlocked: true, suspended: true });
    expect(snapshot.breaches.length).toBeGreaterThan(0);
    expect(ledger.entryPortfolio("B", time, false)).toBeNull();
  });

  it("reports risk, gross, positions and unavailable cash capacity breaches without losing observations", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ risk: "101", gross: "9001", positions: 3, reserved: "9500" }));
    expect(ledger.snapshot(time)).toMatchObject({ cash: "9000", openRisk: "101", grossExposure: "9001", openAndPendingPositions: 3, entriesBlocked: true });
    expect(ledger.snapshot(time).breaches.length).toBeGreaterThanOrEqual(4);
  });

  it("preserves explicit suspension and execution breaches across sessions", () => {
    const ledger = book();
    const result = trade({ quantity: 0, cash: "10000" });
    result.breaches = ["observed fill breach"];
    ledger.updateTrade("a", "A", result);
    ledger.suspend("operator");
    ledger.suspend("operator");
    ledger.startSession("2026-06-02", time + 86400);
    expect(ledger.snapshot(time + 86400)).toMatchObject({ suspended: true, entriesBlocked: true,
      breaches: ["observed fill breach", "operator"] });
  });

  it("does not block SELL proceeds in immediate reuse mode", () => {
    const ledger = book();
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10095", pnl: "95", fills: [sale()] }));
    expect(ledger.snapshot(time + 10)).toMatchObject({ cash: "10095", cashAvailable: "10095", unsettledCash: "0" });
  });

  it("withholds net sale credits once per trade/index and releases exactly at declared time", () => {
    const releaseTime = time + 86400;
    const ledger = book({ settlement: deferred([{ saleSessionDate: date, availableTime: releaseTime }]) });
    const result = trade({ quantity: 0, cash: "10095", pnl: "95", fills: [sale()] });
    ledger.updateTrade("a", "A", result);
    ledger.updateTrade("a", "A", result);
    ledger.updateTrade("b", "B", result);
    expect(ledger.snapshot(time + 10)).toMatchObject({ cash: "10190", unsettledCash: "2190", cashAvailable: "8000" });
    ledger.settle(releaseTime - 1);
    expect(ledger.snapshot(releaseTime - 1).unsettledCash).toBe("2190");
    ledger.settle(releaseTime);
    ledger.settle(releaseTime);
    ledger.updateTrade("a", "A", result);
    expect(ledger.snapshot(releaseTime)).toMatchObject({ unsettledCash: "0", cashAvailable: "10190" });
  });

  it("ingests additional cumulative SELL fills by index, not order id, and ignores BUY fills", () => {
    const ledger = book({ settlement: deferred() });
    const buy = { ...sale("1000", "3"), side: "BUY", reason: "ENTRY" } as const;
    ledger.updateTrade("a", "A", trade({ fills: [buy, sale("400", "5")] }));
    ledger.updateTrade("a", "A", trade({ fills: [buy, sale("400", "5"), sale("600", "1")] }));
    expect(ledger.snapshot(time + 10).unsettledCash).toBe("994");
    ledger.settle(time + 10 * 86400);
    expect(ledger.snapshot(time + 10 * 86400).unsettledCash).toBe("994");
  });

  it("maps settlement using the Toronto sale date, not UTC date or current session", () => {
    const saleTime = Date.parse("2026-06-02T01:00:00Z") / 1000;
    const ledger = book({ settlement: deferred([{ saleSessionDate: date, availableTime: saleTime + 100 }]) });
    ledger.startSession("2026-06-02", saleTime);
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10095", pnl: "95", fills: [sale("1100", "5", saleTime)] }));
    expect(ledger.snapshot(saleTime).unsettledCash).toBe("1095");
    ledger.settle(saleTime + 100);
    expect(ledger.snapshot(saleTime + 100).unsettledCash).toBe("0");
  });

  it.each([time + 9, time + 10])("withholds and suspends invalid release at/before sale (%s)", (availableTime) => {
    const ledger = book({ settlement: deferred([{ saleSessionDate: date, availableTime }]) });
    ledger.settle(time + 100);
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10095", pnl: "95", fills: [sale()] }));
    expect(ledger.snapshot(time + 100)).toMatchObject({ unsettledCash: "1095", cashAvailable: "9000", suspended: true });
    expect(ledger.snapshot(time + 100).breaches.length).toBeGreaterThan(0);
  });

  it("releases late-ingested credits only when the declaration is strictly after the fill", () => {
    const ledger = book({ settlement: deferred([{ saleSessionDate: date, availableTime: time + 20 }]) });
    ledger.settle(time + 100);
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "10095", pnl: "95", fills: [sale()] }));
    expect(ledger.snapshot(time + 100)).toMatchObject({ unsettledCash: "0", cashAvailable: "10095", suspended: false });
  });

  it("does not withhold negative net sale credits or turn them into buying power", () => {
    const ledger = book({ settlement: deferred() });
    ledger.updateTrade("a", "A", trade({ quantity: 0, cash: "9998", pnl: "-2", fills: [sale("3", "5")] }));
    expect(ledger.snapshot(time + 10)).toMatchObject({ cash: "9998", unsettledCash: "0", cashAvailable: "9998" });
  });

  it.each([
    { initialCash: "bad" }, { initialCash: "0" }, { initialCash: "-1" },
    { accountId: "" }, { policy: { ...DEFAULT_PAE_ENTRY_POLICY, dailyStopFraction: "bad" } },
    { settlement: { mode: "IMMEDIATE_REUSE", releases: [{ saleSessionDate: date, availableTime: time }] } },
    { settlement: deferred([{ saleSessionDate: "2026-02-30", availableTime: time }]) },
    { settlement: deferred([{ saleSessionDate: date, availableTime: NaN }]) },
    { settlement: deferred([{ saleSessionDate: date, availableTime: time }, { saleSessionDate: date, availableTime: time + 1 }]) },
  ])("validates input without dirty Decimal refinements: %j", (overrides) => {
    expect(() => createPaePortfolioLedger(input(overrides as Partial<PaePortfolioLedgerInput>))).toThrow(z.ZodError);
  });

  it("accepts full-precision partial-exit accounting from the real execution ledger", () => {
    const execution = createPaeExecutionLedger({ initialCash: "10000", maxEntryQuantity: 3,
          fees: { ...ZERO_PAE_FEE_SCHEDULE, buy: { ...ZERO_PAE_FEE_SCHEDULE.buy, fixed: "0.01" } } });
    execution.fill({ orderId: "buy", side: "BUY", quantity: 3, price: "1", time, reason: "ENTRY" });
    execution.fill({ orderId: "sell", side: "SELL", quantity: 1, price: "1.5", time, reason: "TARGET" });
    // A one-cent entry fee produces repeating proportional cost on a partial exit.
    const result = trade({ cash: "9998.5", pnl: "0.5", quantity: 2, gross: "2" });
    result.ledger = execution.snapshot({ asOf: time, mark: { price: "1", time } });

    const ledger = book();
    expect(() => ledger.updateTrade("a", "A", result)).not.toThrow();
    expect(ledger.snapshot(time)).toMatchObject({ cash: "9998.49", equity: "10000.49" });
  });

  it("blocks unknown risk even with a persistent kill switch", () => {
    const ledger = book();
    const result = trade();
    Object.assign(result.portfolioDelta!, { plannedRisk: null });
    ledger.updateTrade("a", "A", result);
    ledger.suspend("manual");
    expect(ledger.snapshot(time).entriesBlocked).toBe(true);
    expect(ledger.entryPortfolio("B", time, false)).toBeNull();
  });

  it("ignores inactive results without ledgers but blocks potentially active unknown results", () => {
    const ledger = book();
    const inactive = trade({ status: "NOT_PLANNED" });
    inactive.ledger = null;
    inactive.portfolioDelta = null;
    ledger.updateTrade("a", "A", inactive);
    expect(ledger.snapshot(time)).toMatchObject({ equity: "10000", entriesBlocked: false });
    ledger.updateTrade("a", "A", { ...inactive, status: "WAITING_FOR_ENTRY" });
    expect(ledger.snapshot(time)).toMatchObject({ equity: null, grossExposure: null, entriesBlocked: true });
  });

  it("accepts computed execution amounts larger than input prices", () => {
    const ledger = book();
    expect(() => ledger.updateTrade("a", "A", trade({ cash: "100000000000000000000", pnl: "99999999999999990000", quantity: 0 }))).not.toThrow();
    expect(ledger.snapshot(time).equity).toBe("100000000000000000000");
  });

  it("rejects invalid method arguments and malformed decimals before mutation", () => {
    const ledger = book();
    expect(() => ledger.startSession("2026-02-30", time)).toThrow(z.ZodError);
    expect(() => ledger.settle(NaN)).toThrow(z.ZodError);
    expect(() => ledger.snapshot(Infinity)).toThrow(z.ZodError);
    expect(() => ledger.suspend("")).toThrow(z.ZodError);
    expect(() => ledger.updateTrade("", "A", trade())).toThrow(z.ZodError);
    expect(() => ledger.updateTrade("a", "A", trade({ cash: "bad" }))).toThrow(z.ZodError);
    expect(ledger.snapshot(time).cash).toBe("10000");
  });
});
