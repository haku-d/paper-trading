/**
 * Unit tests for SimulatedFillEngine (lib/trading/fill-engine.ts)
 *
 * Mocking strategy:
 *  - `prisma`              → vi.mock("@/lib/db")
 *  - `marketDataService`   → vi.mock("@/lib/market-data/market-data-service")
 *  - prisma.$transaction   → executes its callback synchronously with a txMock object
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import type { Account, Order, Position } from "@prisma/client";

// ─── Mocks (must be declared before importing the module under test) ──────────

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    order: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    fill: { create: vi.fn() },
    position: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    account: { update: vi.fn() },
    transaction: { create: vi.fn() },
    equitySnapshot: { create: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getQuotes: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/autonomous-fill-reconciler", () => ({
  reconcileAutonomousPaperFills: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", () => ({
  findTradeOrderLegRole: vi.fn().mockResolvedValue(null),
  prepareOcoExitFill: vi.fn().mockResolvedValue({ autonomousExit: false, allowed: true }),
}));

// ─── Imports (after vi.mock) ──────────────────────────────────────────────────

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { SimulatedFillEngine } from "@/lib/trading/fill-engine";
import { reconcileAutonomousPaperFills } from "@/lib/trading-engine/autonomous-fill-reconciler";
import { findTradeOrderLegRole, prepareOcoExitFill } from "@/lib/trading-engine/trade-lifecycle";

// ─── Typed mock helpers ───────────────────────────────────────────────────────

const prismaMock = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  $executeRaw: ReturnType<typeof vi.fn>;
  order: Record<string, ReturnType<typeof vi.fn>>;
  fill: Record<string, ReturnType<typeof vi.fn>>;
  position: Record<string, ReturnType<typeof vi.fn>>;
  account: Record<string, ReturnType<typeof vi.fn>>;
  transaction: Record<string, ReturnType<typeof vi.fn>>;
  equitySnapshot: Record<string, ReturnType<typeof vi.fn>>;
};

const mdsMock = marketDataService as unknown as {
  getQuote: ReturnType<typeof vi.fn>;
  getQuotes: ReturnType<typeof vi.fn>;
};
const reconcileFillsMock = vi.mocked(reconcileAutonomousPaperFills);
const findLegRoleMock = vi.mocked(findTradeOrderLegRole);
const prepareOcoExitFillMock = vi.mocked(prepareOcoExitFill);

// ─── Fixture factories ────────────────────────────────────────────────────────

function makeAccount(overrides: Partial<Account> = {}): Account {
  const account = {
    id: "acct-1",
    userId: "user-1",
    mode: "SANDBOX",
    name: "Test Account",
    currency: "USD",
    cashBalance: new Decimal("10000"),
    reservedCash: new Decimal("0"),
    initialBalance: new Decimal("10000"),
    slippageBps: 10,
    active: true,
    snapTradeCxnId: null,
    externalAcctId: null,
    createdAt: new Date("2024-01-01"),
    updatedAt: new Date("2024-01-01"),
    ...overrides,
  };
  return account as Account;
}

function makeOrder(overrides: Partial<Order> = {}): Order {
  const order = {
    id: "order-1",
    accountId: "acct-1",
    clientOrderId: "client-1",
    externalOrderId: null,
    symbol: "AAPL",
    assetType: "EQUITY",
    side: "BUY",
    orderType: "MARKET",
    timeInForce: "DAY",
    extendedHours: false,
    qty: new Decimal("10"),
    notional: null,
    filledQty: new Decimal("0"),
    filledAvgPrice: null,
    reservedCash: new Decimal("0"),
    reservedQty: new Decimal("0"),
    limitPrice: null,
    stopPrice: null,
    trailPercent: null,
    trailPrice: null,
    status: "PENDING_NEW",
    statusMessage: null,
    submittedAt: new Date("2024-01-01"),
    acceptedAt: null,
    filledAt: null,
    canceledAt: null,
    expiresAt: null,
    updatedAt: new Date("2024-01-01"),
    ...overrides,
  };
  return order as Order;
}

function makePosition(overrides: Partial<Position> = {}): Position {
  const position = {
    id: "pos-1",
    accountId: "acct-1",
    symbol: "AAPL",
    exchange: null,
    assetType: "EQUITY",
    quantity: new Decimal("10"),
    reservedQty: new Decimal("0"),
    averageCost: new Decimal("150"),
    totalCost: new Decimal("1500"),
    currentPrice: null,
    marketValue: null,
    unrealizedPnl: null,
    unrealizedPnlPct: null,
    realizedPnl: new Decimal("0"),
    updatedAt: new Date("2024-01-01"),
    ...overrides,
  };
  return position as Position;
}

/** Creates a minimal quote object returned by marketDataService */
function makeQuote(symbol: string, price: number) {
  return {
    symbol,
    price,
    shortName: symbol,
    longName: symbol,
    previousClose: price - 1,
    change: 1,
    changePercent: 0.01,
    open: price - 0.5,
    high: price + 1,
    low: price - 1,
    volume: 1_000_000,
    currency: "USD",
    exchange: "NASDAQ",
    exchangeName: "NASDAQ",
    marketState: "REGULAR",
    updatedAt: new Date(),
  };
}

/**
 * Builds a transaction mock that mirrors the real prisma tx object,
 * and configures prisma.$transaction to run the callback synchronously.
 *
 * The cash update is now performed via raw SQL (`tx.$executeRaw`) for atomic
 * safety. To make `account.findUniqueOrThrow` reflect the post-update
 * balance, callers can use `mockResolvedValueOnce` on `findUniqueOrThrow`
 * to seed explicit balances. Tests that do not care about the precise
 * post-fill balance get back the current `persistedCash`.
 */
function setupTransactionMock(
  positionResult: Position | null = null,
  startingCash: Decimal = new Decimal("10000"),
) {
  let persistedCash = startingCash;
  const txMock = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    fill: { create: vi.fn() },
    order: { update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    position: {
      findUnique: vi.fn().mockResolvedValue(positionResult),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    account: {
      update: vi.fn().mockImplementation(async ({ data }) => {
        const cashUpdate = data.cashBalance;
        if (
          typeof cashUpdate === "object" &&
          cashUpdate !== null &&
          "increment" in cashUpdate
        ) {
          persistedCash = persistedCash
            .add(new Decimal(cashUpdate.increment))
            .toDecimalPlaces(4);
        } else {
          persistedCash = new Decimal(cashUpdate).toDecimalPlaces(4);
        }
        return { cashBalance: persistedCash };
      }),
      findUniqueOrThrow: vi
        .fn()
        .mockImplementation(async () => ({ cashBalance: persistedCash })),
    },
    transaction: { create: vi.fn() },
    equitySnapshot: { create: vi.fn() },
  };

  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: typeof txMock) => Promise<void>) => cb(txMock),
  );

  return txMock;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("SimulatedFillEngine", () => {
  let engine: SimulatedFillEngine;

  beforeEach(() => {
    engine = new SimulatedFillEngine();
    // Tests are written against the legacy default ($1 minimum, $0.01/share)
    // so existing assertions continue to validate that math. Production
    // defaults to commission-free (0/0) and the order monitor pushes the
    // profile-driven config into the engine each poll.
    engine.setCommissionConfig({ perShare: "0.01", min: "1.00" });
    vi.clearAllMocks();
    prismaMock.$executeRaw.mockResolvedValue(1);
    prismaMock.order.findMany.mockResolvedValue([]);
    prismaMock.order.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.$transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $executeRaw: prismaMock.$executeRaw,
        order: prismaMock.order,
      }),
    );
  });

  // ── processNewOrder ────────────────────────────────────────────────────────

  describe("processNewOrder", () => {
    it("warns and returns early when order is not found", async () => {
      prismaMock.order.findFirst.mockResolvedValue(null);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.processNewOrder("nonexistent-id");

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("nonexistent-id"),
      );
      expect(prismaMock.order.update).not.toHaveBeenCalled();

      warn.mockRestore();
    });

    it("transitions MARKET order to ACCEPTED then triggers immediate fill", async () => {
      const account = makeAccount();
      const order = makeOrder({ orderType: "MARKET" });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 150));
      setupTransactionMock(null);

      await engine.processNewOrder("order-1");

      // First claim must set status ACCEPTED only for the sandbox order.
      expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: "order-1",
          status: "PENDING_NEW",
          account: { mode: "SANDBOX" },
        },
        data: { status: "ACCEPTED", acceptedAt: expect.any(Date) },
      });
      // marketDataService must be called for a MARKET order
      expect(mdsMock.getQuote).toHaveBeenCalledWith("AAPL");
      // $transaction must be invoked (the fill path)
      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    });

    it("constrains new-order lookup and claim to the selected account profile", async () => {
      const account = makeAccount({ id: "acct-selected" });
      const order = makeOrder({ accountId: "acct-selected", orderType: "LIMIT" });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});

      await engine.processNewOrder("order-1", "acct-selected");

      expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
        where: { id: "order-1", accountId: "acct-selected" },
        include: { account: true },
      });
      expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: "order-1",
          accountId: "acct-selected",
          status: "PENDING_NEW",
          account: { mode: "SANDBOX" },
        },
        data: { status: "ACCEPTED", acceptedAt: expect.any(Date) },
      });
    });

    it("rejects unsupported IOC, FOK, extended-hours, and trailing orders before opening", async () => {
      const account = makeAccount();
      for (const order of [
        makeOrder({ id: "ioc-order", timeInForce: "IOC" }),
        makeOrder({ id: "fok-order", timeInForce: "FOK" }),
        makeOrder({ id: "extended-order", extendedHours: true }),
        makeOrder({ id: "trailing-order", orderType: "TRAILING_STOP" }),
      ]) {
        prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
        await engine.processNewOrder(order.id);
      }

      expect(prismaMock.order.update).toHaveBeenCalledTimes(4);
      expect(prismaMock.order.update).toHaveBeenNthCalledWith(1, {
        where: { id: "ioc-order" },
        data: { status: "REJECTED", statusMessage: "Sandbox fill engine does not support IOC orders" },
      });
      expect(prismaMock.order.update).toHaveBeenNthCalledWith(2, {
        where: { id: "fok-order" },
        data: { status: "REJECTED", statusMessage: "Sandbox fill engine does not support FOK orders" },
      });
      expect(prismaMock.order.update).toHaveBeenNthCalledWith(3, {
        where: { id: "extended-order" },
        data: { status: "REJECTED", statusMessage: "Sandbox fill engine does not support extended-hours orders" },
      });
      expect(prismaMock.order.update).toHaveBeenNthCalledWith(4, {
        where: { id: "trailing-order" },
        data: { status: "REJECTED", statusMessage: "Sandbox fill engine does not support trailing stop orders" },
      });
      expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    });

    it("transitions non-MARKET order to ACCEPTED then OPEN (no fill)", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "LIMIT",
        limitPrice: new Decimal("145"),
      });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});

      await engine.processNewOrder("order-1");

      // Must claim as ACCEPTED first, then mark non-market order OPEN.
      expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: "order-1",
          status: "PENDING_NEW",
          account: { mode: "SANDBOX" },
        },
        data: { status: "ACCEPTED", acceptedAt: expect.any(Date) },
      });
      expect(prismaMock.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: { status: "OPEN" },
      });
      // No fill should happen
      expect(mdsMock.getQuote).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  // ── _processMarketOrder (via processNewOrder) ──────────────────────────────

  describe("_processMarketOrder (via processNewOrder)", () => {
    it("applies buy-side slippage and fills at adjusted price", async () => {
      const account = makeAccount({ slippageBps: 10 }); // 10bps = 0.1%
      const order = makeOrder({ orderType: "MARKET", qty: new Decimal("5") });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 100)); // raw price = 100
      const txMock = setupTransactionMock(null);

      await engine.processNewOrder("order-1");

      // Expected fill price: 100 * (1 + 0.001) = 100.1, rounded to 4dp = 100.1
      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("100.1000");
    });

    it("applies sell-side slippage and fills at adjusted price", async () => {
      const account = makeAccount({ slippageBps: 10 });
      const order = makeOrder({
        orderType: "MARKET",
        side: "SELL",
        qty: new Decimal("5"),
      });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 100));
      // Existing position so sell path doesn't short-circuit
      const existingPosition = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
      });
      const txMock = setupTransactionMock(existingPosition);

      await engine.processNewOrder("order-1");

      // Expected fill price: 100 * (1 - 0.001) = 99.9
      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("99.9000");
    });

    it("uses ask for buy market fills and records commission", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({ orderType: "MARKET", side: "BUY", qty: new Decimal("5") });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue({ ...makeQuote("AAPL", 100), bidPrice: 99.95, askPrice: 100.05 });
      const txMock = setupTransactionMock(null);

      await engine.processNewOrder("order-1");

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("100.0500");
      expect(new Decimal(fillArg.commission).toFixed(4)).toBe("1.0000");
      // tradeAmount = 5 * 100.05 = 500.25; commission = max(1.00, 5*0.01) = 1.00;
      // cash delta = -(500.25 + 1.00) = -501.25. Observed via the ledger entry
      // because the cash update now goes through raw SQL, not account.update.
      const txEntry = txMock.transaction.create.mock.calls[0][0].data;
      expect(new Decimal(txEntry.amount).toFixed(4)).toBe("-501.2500");
    });

    it("uses bid for sell market fills", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({ orderType: "MARKET", side: "SELL", qty: new Decimal("5") });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue({ ...makeQuote("AAPL", 100), bidPrice: 99.95, askPrice: 100.05 });
      const existingPosition = makePosition({ quantity: new Decimal("10") });
      const txMock = setupTransactionMock(existingPosition);

      await engine.processNewOrder("order-1");

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("99.9500");
    });

    it("fills an autonomous order completely instead of leaving an unmanaged partial position", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({ orderType: "MARKET", side: "BUY", qty: new Decimal("10") });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue({ ...makeQuote("AAPL", 100), volume: 100 });
      findLegRoleMock.mockResolvedValueOnce("ENTRY");
      const txMock = setupTransactionMock(null);

      await engine.processNewOrder("order-1");

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.qty).toFixed(8)).toBe("10.00000000");
    });

    it("adds participation slippage for large market orders", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({ orderType: "MARKET", side: "BUY", qty: new Decimal("20000") });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue({ ...makeQuote("AAPL", 100), volume: 1_000_000 });
      const txMock = setupTransactionMock(null, new Decimal("5000000"));

      await engine.processNewOrder("order-1");

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("100.2000");
    });

    it("does not reject an order whose fill committed when lifecycle reconciliation fails", async () => {
      const account = makeAccount();
      const order = makeOrder({ orderType: "MARKET" });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 150));
      setupTransactionMock(null);
      reconcileFillsMock.mockRejectedValueOnce(new Error("reconciliation failed"));
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      await engine.processNewOrder("order-1");

      expect(prismaMock.order.update).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: "REJECTED" }),
      }));
      expect(errSpy).toHaveBeenCalledWith(
        "[FillEngine] Fill order-1 committed but lifecycle reconciliation failed:",
        expect.any(Error),
      );
      errSpy.mockRestore();
    });

    it("rejects order when getQuote throws", async () => {
      const account = makeAccount();
      const order = makeOrder({ orderType: "MARKET" });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockRejectedValue(new Error("network error"));
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      await engine.processNewOrder("order-1");

      expect(prismaMock.order.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "REJECTED",
            statusMessage: expect.stringContaining("Failed"),
          }),
        }),
      );

      errSpy.mockRestore();
    });

    it("rejects order when qty and notional are both null", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "MARKET",
        qty: null,
        notional: null,
      });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 150));

      await engine.processNewOrder("order-1");

      expect(prismaMock.order.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "REJECTED",
            statusMessage: expect.stringContaining("quantity"),
          }),
        }),
      );
    });

    it("resolves qty from notional when qty is null", async () => {
      // Use slippageBps: 0 so fill price stays exactly at the quote price,
      // making the notional → qty arithmetic exact: 1000 / 100 = 10.00000000
      const account = makeAccount({ slippageBps: 0 });
      // notional = 1000, price = 100 → qty = 10.00000000
      const order = makeOrder({
        orderType: "MARKET",
        qty: null,
        notional: new Decimal("1000"),
      });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 100));
      const txMock = setupTransactionMock(null);

      await engine.processNewOrder("order-1");

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.qty).toFixed(8)).toBe("10.00000000");
    });
  });

  // ── _executeFill — BUY side ────────────────────────────────────────────────

  describe("_executeFill — BUY (via executeFill)", () => {
    it("does not create fill side effects when an OCO exit is no longer eligible", async () => {
      const account = makeAccount();
      const order = makeOrder({ side: "SELL", qty: new Decimal("10") });
      const txMock = setupTransactionMock(makePosition());
      prepareOcoExitFillMock.mockResolvedValueOnce({ autonomousExit: true, allowed: false });

      await engine.executeFill({ ...order, account }, new Decimal("150"), new Decimal("10"));

      expect(txMock.fill.create).not.toHaveBeenCalled();
      expect(txMock.position.update).not.toHaveBeenCalled();
      expect(txMock.account.update).not.toHaveBeenCalled();
      expect(reconcileFillsMock).not.toHaveBeenCalled();
    });

    it("creates a new position when none exists", async () => {
      const account = makeAccount({ cashBalance: new Decimal("10000") });
      const order = makeOrder({ side: "BUY", qty: new Decimal("10") });
      const txMock = setupTransactionMock(null); // no existing position

      const fillPrice = new Decimal("150");
      const qty = new Decimal("10");

      await engine.executeFill({ ...order, account }, fillPrice, qty);

      expect(txMock.position.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            symbol: "AAPL",
            quantity: qty,
            averageCost: fillPrice,
          }),
        }),
      );
      expect(txMock.position.update).not.toHaveBeenCalled();
      expect(reconcileFillsMock).toHaveBeenCalledWith({ accountId: "acct-1", orderId: "order-1" });
    });

    it("updates existing position with blended average cost", async () => {
      const account = makeAccount({ cashBalance: new Decimal("10000") });
      const order = makeOrder({ side: "BUY", qty: new Decimal("10") });
      // Existing: 10 shares @ 100 → totalCost = 1000
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
      });
      const txMock = setupTransactionMock(existing);

      // New fill: 10 shares @ 150 → totalCost += 1500 → newTotal = 2500, newAvg = 125
      await engine.executeFill(
        { ...order, account },
        new Decimal("150"),
        new Decimal("10"),
      );

      const updateCall = txMock.position.update.mock.calls[0][0];
      expect(new Decimal(updateCall.data.quantity).toFixed(0)).toBe("20");
      expect(new Decimal(updateCall.data.averageCost).toFixed(4)).toBe(
        "125.0000",
      );
      expect(new Decimal(updateCall.data.totalCost).toFixed(4)).toBe(
        "2500.0000",
      );
    });

    it("debits cashBalance by tradeAmount", async () => {
      const account = makeAccount({ cashBalance: new Decimal("10000") });
      const order = makeOrder({ side: "BUY", qty: new Decimal("10") });
      const txMock = setupTransactionMock(null);

      await engine.executeFill(
        { ...order, account },
        new Decimal("150"),
        new Decimal("10"),
      );

      // tradeAmount = 150 * 10 = 1500, cash delta = -1500 (executeFill uses 0 commission)
      // Cash update is now applied via raw SQL inside the engine; the amount
      // is observable through the transaction ledger entry.
      const txEntry = txMock.transaction.create.mock.calls[0][0].data;
      expect(new Decimal(txEntry.amount).toFixed(4)).toBe("-1500.0000");
      // The atomic safety guard ran (returned a row count from the UPDATE).
      expect(txMock.$executeRaw).toHaveBeenCalled();
    });

    it("creates a BUY transaction ledger entry with correct description", async () => {
      const account = makeAccount({ cashBalance: new Decimal("10000") });
      const order = makeOrder({ side: "BUY", qty: new Decimal("5") });
      const txMock = setupTransactionMock(null);

      await engine.executeFill(
        { ...order, account },
        new Decimal("100"),
        new Decimal("5"),
      );

      const txEntry = txMock.transaction.create.mock.calls[0][0].data;
      expect(txEntry.type).toBe("BUY");
      expect(txEntry.description).toMatch(/Bought 5 AAPL @ \$100\.00/);
    });

    it("inserts an equity snapshot after fill", async () => {
      const account = makeAccount({ cashBalance: new Decimal("5000") });
      const order = makeOrder({ side: "BUY", qty: new Decimal("1") });
      // After fill, position.findMany returns a single position
      const txMock = setupTransactionMock(null);
      txMock.position.findMany.mockResolvedValue([
        makePosition({
          quantity: new Decimal("1"),
          averageCost: new Decimal("100"),
          currentPrice: null,
        }),
      ]);

      await engine.executeFill(
        { ...order, account },
        new Decimal("100"),
        new Decimal("1"),
      );

      expect(txMock.equitySnapshot.create).toHaveBeenCalledOnce();
      const snap = txMock.equitySnapshot.create.mock.calls[0][0].data;
      // cash = 5000 - 100 = 4900; marketValue ≈ 100 (averageCost proxy); equity ≈ 5000
      expect(snap).toHaveProperty("equity");
      expect(snap).toHaveProperty("cash");
      expect(snap).toHaveProperty("marketValue");
    });
  });

  // ── _executeFill — SELL side ───────────────────────────────────────────────

  describe("_executeFill — SELL (via executeFill)", () => {
    it("deletes position on full close (newQty = 0)", async () => {
      const account = makeAccount({ cashBalance: new Decimal("0") });
      const order = makeOrder({ side: "SELL", qty: new Decimal("10") });
      // Existing: exactly 10 shares
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
      });
      const txMock = setupTransactionMock(existing);

      await engine.executeFill(
        { ...order, account },
        new Decimal("150"),
        new Decimal("10"),
      );

      expect(txMock.position.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "pos-1" } }),
      );
      expect(txMock.position.update).not.toHaveBeenCalled();
    });

    it("updates position qty and realized P&L on partial close", async () => {
      const account = makeAccount({ cashBalance: new Decimal("0") });
      const order = makeOrder({ side: "SELL", qty: new Decimal("5") });
      // Existing: 10 shares @ 100
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
        realizedPnl: new Decimal("0"),
      });
      const txMock = setupTransactionMock(existing);

      // Sell 5 @ 150 → realizedPnl = (150-100)*5 = 250
      await engine.executeFill(
        { ...order, account },
        new Decimal("150"),
        new Decimal("5"),
      );

      const updateCall = txMock.position.update.mock.calls[0][0];
      expect(new Decimal(updateCall.data.quantity).toFixed(0)).toBe("5");
      expect(new Decimal(updateCall.data.realizedPnl).toFixed(4)).toBe(
        "250.0000",
      );
    });

    it("credits cashBalance by tradeAmount on sell", async () => {
      const account = makeAccount({ cashBalance: new Decimal("0") });
      const order = makeOrder({ side: "SELL", qty: new Decimal("10") });
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
      });
      const txMock = setupTransactionMock(existing);

      // Sell 10 @ 150 → proceeds = 1500, cash delta = +1500 (executeFill uses 0 commission)
      await engine.executeFill(
        { ...order, account },
        new Decimal("150"),
        new Decimal("10"),
      );

      // The cash update path runs for both buys and sells via $executeRaw.
      // Observing the cash delta through the ledger entry keeps the test
      // decoupled from the underlying UPDATE mechanism.
      const txEntry = txMock.transaction.create.mock.calls[0][0].data;
      expect(new Decimal(txEntry.amount).toFixed(4)).toBe("1500.0000");
      expect(txMock.$executeRaw).toHaveBeenCalled();
    });

    it("uses the latest persisted cash balance when the account payload is stale", async () => {
      const staleAccount = makeAccount({ cashBalance: new Decimal("1000") });
      const buyOrder = makeOrder({
        id: "buy-order",
        side: "BUY",
        qty: new Decimal("1"),
      });
      const sellOrder = makeOrder({
        id: "sell-order",
        side: "SELL",
        qty: new Decimal("1"),
      });
      const sellPosition = makePosition({
        quantity: new Decimal("1"),
        averageCost: new Decimal("500"),
        totalCost: new Decimal("500"),
      });

      function makeTxMock(positionResult: Position | null) {
        // First fill is the BUY (no existing position); second is the SELL.
        // The cash guard writes the new balance to the DB; we simulate what
        // findUniqueOrThrow would read back.
        const postFillCash =
          positionResult === null
            ? new Decimal("500") // after BUY 1 @ 500: 1000 - 500
            : new Decimal("1100"); // after SELL 1 @ 600: 500 + 600
        return {
          $executeRaw: vi.fn().mockResolvedValue(1),
          fill: { create: vi.fn() },
          order: { update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
          position: {
            findUnique: vi.fn().mockResolvedValue(positionResult),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
          },
          account: {
            // account.update is no longer called for the cash step (the engine
            // uses raw SQL + findUniqueOrThrow now), but keep the spy in case
            // future assertions need it.
            update: vi.fn(),
            findUniqueOrThrow: vi
              .fn()
              .mockResolvedValue({ cashBalance: postFillCash }),
          },
          transaction: { create: vi.fn() },
          equitySnapshot: { create: vi.fn() },
        };
      }

      const txMocks: Array<ReturnType<typeof makeTxMock>> = [];
      prismaMock.$transaction.mockImplementation(
        async (cb: (tx: ReturnType<typeof makeTxMock>) => Promise<void>) => {
          const txMock = makeTxMock(txMocks.length === 0 ? null : sellPosition);
          txMocks.push(txMock);
          return cb(txMock);
        },
      );

      await engine.executeFill(
        { ...buyOrder, account: staleAccount },
        new Decimal("500"),
        new Decimal("1"),
      );
      await engine.executeFill(
        { ...sellOrder, account: staleAccount },
        new Decimal("600"),
        new Decimal("1"),
      );

      // The SELL fill reads the latest balance (1100), not the stale 1000.
      const sellLedger = txMocks[1].transaction.create.mock.calls[0][0].data;
      expect(new Decimal(sellLedger.balance).toFixed(4)).toBe("1100.0000");
    });

    it("creates a SELL transaction ledger entry with correct description", async () => {
      const account = makeAccount({ cashBalance: new Decimal("0") });
      const order = makeOrder({ side: "SELL", qty: new Decimal("3") });
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
      });
      const txMock = setupTransactionMock(existing);

      await engine.executeFill(
        { ...order, account },
        new Decimal("200"),
        new Decimal("3"),
      );

      const txEntry = txMock.transaction.create.mock.calls[0][0].data;
      expect(txEntry.type).toBe("SELL");
      expect(txEntry.description).toMatch(/Sold 3 AAPL @ \$200\.00/);
    });

    it("skips position changes when no existing position on sell", async () => {
      const account = makeAccount({ cashBalance: new Decimal("0") });
      const order = makeOrder({ side: "SELL", qty: new Decimal("5") });
      const txMock = setupTransactionMock(null); // no existing position

      // Should not throw; account cash and ledger still processed
      await engine.executeFill(
        { ...order, account },
        new Decimal("100"),
        new Decimal("5"),
      );

      expect(txMock.position.update).not.toHaveBeenCalled();
      expect(txMock.position.delete).not.toHaveBeenCalled();
      // Cash still updates (via raw SQL) and the ledger entry is still written.
      expect(txMock.$executeRaw).toHaveBeenCalled();
      expect(txMock.transaction.create).toHaveBeenCalledOnce();
    });
  });

  // ── processPendingOrders ───────────────────────────────────────────────────

  describe("processPendingOrders", () => {
    it("returns early when there are no open orders", async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await engine.processPendingOrders();

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ account: { mode: "SANDBOX" } }),
        }),
      );
      expect(mdsMock.getQuotes).not.toHaveBeenCalled();
    });

    it("does not select live orders for sandbox pending processing", async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await engine.processPendingOrders();

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ account: { mode: "SANDBOX" } }),
          include: { account: true },
        }),
      );
    });

    it("restricts pending sandbox processing to the selected account profile", async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await engine.processPendingOrders("acct-selected");

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            accountId: "acct-selected",
            account: { mode: "SANDBOX" },
          }),
          include: { account: true },
        }),
      );
    });

    it("skips a fill when another worker already claimed the order", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "LIMIT",
        side: "BUY",
        limitPrice: new Decimal("150"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 145 }]);
      const txMock = setupTransactionMock(null);
      txMock.order.updateMany.mockResolvedValue({ count: 0 });

      await engine.processPendingOrders();

      expect(txMock.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: order.id,
          status: { in: ["ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
          account: { mode: "SANDBOX" },
        },
        data: { status: "SUSPENDED" },
      });
      expect(txMock.fill.create).not.toHaveBeenCalled();
    });

    it("continues processing partially-filled market orders on later monitor cycles", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({
        orderType: "MARKET",
        side: "BUY",
        qty: new Decimal("100"),
        filledQty: new Decimal("20"),
        filledAvgPrice: new Decimal("150"),
        status: "PARTIALLY_FILLED",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 145, volume: 10_000 }]);
      const txMock = setupTransactionMock(null, new Decimal("50000"));

      await engine.processPendingOrders();

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: ["OPEN", "ACCEPTED", "PARTIALLY_FILLED"] },
            orderType: { in: ["MARKET", "LIMIT", "STOP", "STOP_LIMIT", "TRAILING_STOP"] },
          }),
        }),
      );
      expect(txMock.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: expect.objectContaining({
          status: "FILLED",
          filledQty: new Decimal("100.00000000"),
        }),
      });
    });

    it("preserves momentum exit reason tags through simulated fills", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({
        orderType: "MARKET",
        side: "SELL",
        qty: new Decimal("5"),
        status: "OPEN",
        statusMessage: "momentum_exit:spike_sell",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 150, volume: 10_000 }]);
      const txMock = setupTransactionMock(makePosition({ quantity: new Decimal("5") }));

      await engine.processPendingOrders();

      expect(txMock.order.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: "order-1" },
        data: expect.objectContaining({
          status: "FILLED",
          statusMessage: "momentum_exit:spike_sell",
        }),
      }));
    });

    it("partially fills when simulated available volume is smaller than order quantity", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({
        orderType: "LIMIT",
        side: "BUY",
        limitPrice: new Decimal("150"),
        qty: new Decimal("100"),
        reservedCash: new Decimal("15000"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 145, volume: 1_000 }]);
      const txMock = setupTransactionMock(null, new Decimal("50000"));

      await engine.processPendingOrders();

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.qty).toFixed(8)).toBe("20.00000000");
      expect(new Decimal(fillArg.commission).toFixed(4)).toBe("1.0000");
      expect(txMock.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: expect.objectContaining({
          status: "PARTIALLY_FILLED",
          filledQty: new Decimal("20.00000000"),
          filledAt: null,
        }),
      });
    });

    it("fills sell stops at adverse bid-side gap price rather than the stop price", async () => {
      const account = makeAccount({ slippageBps: 0 });
      const order = makeOrder({
        orderType: "STOP",
        side: "SELL",
        stopPrice: new Decimal("130"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      const existing = makePosition({ quantity: new Decimal("10"), averageCost: new Decimal("150") });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 120, bidPrice: 119.5, askPrice: 120.5, volume: 1_000_000 }]);
      const txMock = setupTransactionMock(existing);

      await engine.processPendingOrders();

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("119.5000");
    });

    it("fills LIMIT BUY when currentPrice <= limitPrice without exceeding the limit after slippage", async () => {
      const account = makeAccount({ slippageBps: 10 });
      const order = makeOrder({
        orderType: "LIMIT",
        side: "BUY",
        limitPrice: new Decimal("150"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([
        { symbol: "AAPL", price: 145 }, // price < limit → fill, but never above limit
      ]);
      const txMock = setupTransactionMock(null);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("150.0000");
    });

    it("leaves a protective stop untouched and logs a halt only once per symbol", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const account = makeAccount();
      const stopOrder = makeOrder({
        orderType: "STOP",
        side: "SELL",
        stopPrice: new Decimal("145"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...stopOrder, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ ...makeQuote("AAPL", 140), marketState: "HALTED" }]);

      await engine.processPendingOrders();
      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(prismaMock.order.update).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it("does NOT fill LIMIT BUY when currentPrice > limitPrice", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "LIMIT",
        side: "BUY",
        limitPrice: new Decimal("150"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([
        { symbol: "AAPL", price: 155 }, // price > limit → no fill
      ]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("fills LIMIT SELL when currentPrice >= limitPrice without falling below the limit after slippage", async () => {
      const account = makeAccount({ slippageBps: 10 });
      const order = makeOrder({
        orderType: "LIMIT",
        side: "SELL",
        limitPrice: new Decimal("150"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("100"),
        totalCost: new Decimal("1000"),
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 155 }]);
      const txMock = setupTransactionMock(existing);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.price).toFixed(4)).toBe("150.0000");
    });

    it("fills STOP BUY when currentPrice >= stopPrice", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP",
        side: "BUY",
        stopPrice: new Decimal("140"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 145 }]);
      setupTransactionMock(null);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    });

    it("does NOT fill STOP BUY when currentPrice < stopPrice", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP",
        side: "BUY",
        stopPrice: new Decimal("140"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 135 }]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("fills STOP SELL when currentPrice <= stopPrice", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP",
        side: "SELL",
        stopPrice: new Decimal("130"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("150"),
        totalCost: new Decimal("1500"),
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 125 }]);
      setupTransactionMock(existing);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    });

    it("fills STOP_LIMIT BUY when stop triggered and price within limit range", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP_LIMIT",
        side: "BUY",
        stopPrice: new Decimal("140"),
        limitPrice: new Decimal("145"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      // stop=140 triggered (price 142 >= 140), price 142 <= limit 145 → fill at limit
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 142 }]);
      setupTransactionMock(null);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    });

    it("does NOT fill STOP_LIMIT BUY when price exceeds limit", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP_LIMIT",
        side: "BUY",
        stopPrice: new Decimal("140"),
        limitPrice: new Decimal("145"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      // price 148 >= stop 140 but 148 > limit 145 → no fill
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 148 }]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("rejects TRAILING_STOP BUY because sandbox trailing stops are unsupported", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "TRAILING_STOP",
        side: "BUY",
        trailPrice: new Decimal("145"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 150 }]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(prismaMock.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: {
          status: "REJECTED",
          statusMessage: "Sandbox fill engine does not support trailing stop orders",
        },
      });
    });

    it("rejects TRAILING_STOP SELL because sandbox trailing stops are unsupported", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "TRAILING_STOP",
        side: "SELL",
        trailPrice: new Decimal("130"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 125 }]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(prismaMock.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: {
          status: "REJECTED",
          statusMessage: "Sandbox fill engine does not support trailing stop orders",
        },
      });
    });

    it("skips an order when no quote is available for its symbol", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "LIMIT",
        side: "BUY",
        limitPrice: new Decimal("100"),
        qty: new Decimal("1"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      // Quote map is empty — no quote for AAPL
      mdsMock.getQuotes.mockResolvedValue([]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("logs an error but continues when _executeFill throws on one order", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "LIMIT",
        side: "BUY",
        limitPrice: new Decimal("150"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 145 }]);
      prismaMock.$transaction.mockRejectedValue(new Error("db error"));
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      await expect(engine.processPendingOrders()).resolves.not.toThrow();
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining("Failed to fill order"),
        expect.any(Error),
      );

      errSpy.mockRestore();
    });
  });

  // ── timeoutUnfilledEntryOrders ────────────────────────────────────────────

  describe("timeoutUnfilledEntryOrders", () => {
    it("cancels only overdue, wholly unfilled autonomous entry orders", async () => {
      const now = new Date("2026-10-15T15:00:20.000Z");
      const overdueOrder = makeOrder({
        submittedAt: new Date(now.getTime() - 10_001),
        reservedCash: new Decimal("100"),
      });
      const txMock = setupTransactionMock();
      prismaMock.order.findMany.mockResolvedValue([overdueOrder]);
      findLegRoleMock.mockResolvedValueOnce("ENTRY");

      await expect(engine.timeoutUnfilledEntryOrders({ now, timeoutMs: 10_000 })).resolves.toBe(1);

      expect(txMock.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: overdueOrder.id, filledQty: new Decimal(0) }),
        data: expect.objectContaining({ status: "CANCELED", canceledAt: now }),
      }));
    });

    it("does not cancel partially filled entry orders", async () => {
      const now = new Date("2026-10-15T15:00:20.000Z");
      prismaMock.order.findMany.mockResolvedValue([]);

      await expect(engine.timeoutUnfilledEntryOrders({ now, timeoutMs: 10_000 })).resolves.toBe(0);

      expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    });
  });

  // ── expireDayOrders ────────────────────────────────────────────────────────

  describe("expireDayOrders", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("does NOT expire orders before the regular XTSE close", async () => {
      // 2024-01-15 15:00:00 Toronto = 2024-01-15 20:00:00 UTC
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-15T20:00:00.000Z")); // 15:00 Toronto

      await engine.expireDayOrders();

      expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    });

    it("expires DAY orders at/after the regular XTSE close and logs when count > 0", async () => {
      // 2024-01-15 21:00 UTC = 16:00 Toronto
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-15T21:05:00.000Z")); // 16:05 Toronto

      const expirableOrders = [
        makeOrder({ id: "order-1", orderType: "LIMIT", status: "OPEN", reservedCash: new Decimal("100") } as never),
        makeOrder({ id: "order-2", orderType: "LIMIT", status: "ACCEPTED", reservedCash: new Decimal("100") } as never),
        makeOrder({ id: "order-3", orderType: "LIMIT", status: "PENDING_NEW", reservedCash: new Decimal("100") } as never),
      ];
      prismaMock.order.findMany.mockResolvedValue(expirableOrders);
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await engine.expireDayOrders();

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            timeInForce: "DAY",
            account: { mode: "SANDBOX" },
          }),
        }),
      );
      expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "order-1",
            account: { mode: "SANDBOX" },
          }),
          data: expect.objectContaining({ status: "DONE_FOR_DAY" }),
        }),
      );
      expect(prismaMock.$executeRaw).toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining("Expired 3 DAY orders"),
      );

      logSpy.mockRestore();
    });

    it("restricts DAY expiry to the selected account profile", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-15T21:05:00.000Z"));

      const expirableOrders = [
        makeOrder({ id: "order-1", accountId: "acct-selected", orderType: "LIMIT", status: "OPEN" } as never),
      ];
      prismaMock.order.findMany.mockResolvedValue(expirableOrders);
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      await engine.expireDayOrders("acct-selected");

      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            accountId: "acct-selected",
            account: { mode: "SANDBOX" },
          }),
        }),
      );
      expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "order-1",
            accountId: "acct-selected",
            account: { mode: "SANDBOX" },
          }),
        }),
      );
    });

    it("expires DAY orders at/after an XTSE early close", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-24T18:05:00.000Z")); // 13:05 Toronto early close

      const expirableOrders = [
        makeOrder({ id: "order-early-close", orderType: "LIMIT", status: "OPEN", reservedCash: new Decimal("100") } as never),
      ];
      prismaMock.order.findMany.mockResolvedValue(expirableOrders);
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      await engine.expireDayOrders();

      expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: "order-early-close" }),
          data: expect.objectContaining({ status: "DONE_FOR_DAY" }),
        }),
      );
    });

    it("does NOT log when no orders were expired", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-15T21:05:00.000Z")); // after regular XTSE close

      prismaMock.order.findMany.mockResolvedValue([]);
      prismaMock.order.updateMany.mockResolvedValue({ count: 0 });
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await engine.expireDayOrders();

      expect(logSpy).not.toHaveBeenCalled();

      logSpy.mockRestore();
    });
  });

  // ── _checkFillCondition edge cases ────────────────────────────────────────

  describe("_checkFillCondition (via processPendingOrders)", () => {
    it("returns null for STOP_LIMIT SELL when price is above limit", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP_LIMIT",
        side: "SELL",
        stopPrice: new Decimal("130"),
        limitPrice: new Decimal("125"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      // price 122 <= stop 130 but 122 < limit 125 → no fill (price below limit)
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 122 }]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("fills STOP_LIMIT SELL when price is between stop and limit", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "STOP_LIMIT",
        side: "SELL",
        stopPrice: new Decimal("130"),
        limitPrice: new Decimal("125"),
        qty: new Decimal("5"),
        status: "OPEN",
      });
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("150"),
        totalCost: new Decimal("1500"),
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      // price 127: 127 <= stop 130 and 127 >= limit 125 → fill at limit (125)
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 127 }]);
      setupTransactionMock(existing);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    });

    it("returns null for TRAILING_STOP when trailPrice is null", async () => {
      const account = makeAccount();
      const order = makeOrder({
        orderType: "TRAILING_STOP",
        side: "BUY",
        trailPrice: null,
        trailPercent: null,
        qty: new Decimal("5"),
        status: "OPEN",
      });
      prismaMock.order.findMany.mockResolvedValue([{ ...order, account }]);
      mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 150 }]);

      await engine.processPendingOrders();

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  // ── _resolveQty edge cases ────────────────────────────────────────────────

  describe("_resolveQty (via processNewOrder)", () => {
    it("prefers qty over notional when both are set", async () => {
      const account = makeAccount();
      // qty=5, notional=1000 — should use qty=5 (not 1000/price)
      const order = makeOrder({
        orderType: "MARKET",
        qty: new Decimal("5"),
        notional: new Decimal("1000"),
      });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("AAPL", 100));
      const txMock = setupTransactionMock(null);

      await engine.processNewOrder("order-1");

      const fillArg = txMock.fill.create.mock.calls[0][0].data;
      expect(new Decimal(fillArg.qty).toFixed(0)).toBe("5");
    });
  });

  // ── Insufficient-cash guard (regression: 2026-09-14 negative balance) ───────

  describe("insufficient-cash guard", () => {
    /**
     * Regression coverage for the bug observed on 2026-09-14: the trading
     * engine fired 4 concurrent BUYs in 6 seconds and the last one drove
     * the cash balance to −$297.92. The fix is an atomic SQL UPDATE that
     * refuses to debit cash below the currently reserved cash for other
     * open orders.
     */

    it("rejects a BUY fill that would push cash below zero", async () => {
      const account = makeAccount({
        cashBalance: new Decimal("100"),
        reservedCash: new Decimal("0"),
      });
      const order = makeOrder({ id: "buy-1", side: "BUY", qty: new Decimal("10") });
      const txMock = setupTransactionMock(null);
      // Simulate the constraint violation: the atomic UPDATE affects 0 rows.
      txMock.$executeRaw.mockResolvedValueOnce(0);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.executeFill(
        { ...order, account },
        new Decimal("50"), // 10 * 50 = 500 > 100 available
        new Decimal("10"),
      );

      // The atomic guard's UPDATE was invoked exactly once.
      expect(txMock.$executeRaw).toHaveBeenCalled();

      // The engine caught the rejection and persisted a REJECTED status
      // *outside* the rolled-back transaction.
      expect(prismaMock.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "buy-1" },
          data: expect.objectContaining({
            status: "REJECTED",
            statusMessage: expect.stringMatching(/Insufficient cash at fill/),
          }),
        }),
      );

      // The engine logged a structured warning with the cash context.
      expect(warnSpy).toHaveBeenCalledWith(
        "[FillEngine] Fill rejected: insufficient cash",
        expect.objectContaining({
          orderId: "buy-1",
          symbol: "AAPL",
          side: "BUY",
          cashDelta: "-500.0000",
          currentBalance: "100.0000",
          reservedCash: "0.0000",
        }),
      );

      warnSpy.mockRestore();
    });

    it("rejects a BUY fill that would push cash below reservedCash", async () => {
      const account = makeAccount({
        cashBalance: new Decimal("500"),
        reservedCash: new Decimal("400"), // committed to other open orders
      });
      const order = makeOrder({ id: "buy-2", side: "BUY", qty: new Decimal("10") });
      const txMock = setupTransactionMock(null);
      // 10 * 60 = 600 debit; 500 - 600 = -100 < 400 reserved → must reject.
      txMock.$executeRaw.mockResolvedValueOnce(0);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.executeFill(
        { ...order, account },
        new Decimal("60"),
        new Decimal("10"),
      );

      // Engine marked the order REJECTED with the cash context.
      expect(prismaMock.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "buy-2" },
          data: expect.objectContaining({ status: "REJECTED" }),
        }),
      );
      // Reserved cash context made it into the warning.
      expect(warnSpy).toHaveBeenCalledWith(
        "[FillEngine] Fill rejected: insufficient cash",
        expect.objectContaining({
          reservedCash: "400.0000",
          currentBalance: "500.0000",
        }),
      );

      warnSpy.mockRestore();
    });

    it("allows a BUY fill when the resulting balance stays above reservedCash", async () => {
      const account = makeAccount({
        cashBalance: new Decimal("1000"),
        reservedCash: new Decimal("300"),
      });
      const order = makeOrder({ id: "buy-3", side: "BUY", qty: new Decimal("5") });
      const txMock = setupTransactionMock(null);
      // 5 * 100 = 500 debit; 1000 - 500 = 500 >= 300 reserved → ok.
      // Default mock returns 1 from $executeRaw, simulating the UPDATE
      // affecting one row.
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.executeFill(
        { ...order, account },
        new Decimal("100"),
        new Decimal("5"),
      );

      expect(txMock.fill.create).toHaveBeenCalledOnce();
      expect(txMock.transaction.create).toHaveBeenCalledOnce();
      expect(prismaMock.order.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: "REJECTED" }) }),
      );
      expect(warnSpy).not.toHaveBeenCalled();

      warnSpy.mockRestore();
    });

    it("never blocks a SELL fill via the cash guard", async () => {
      // Even with cashBalance = 0 and reservedCash > 0, a SELL credits cash
      // so the constraint (balance + delta >= reserved) is trivially true.
      const account = makeAccount({
        cashBalance: new Decimal("0"),
        reservedCash: new Decimal("9999"),
      });
      const order = makeOrder({ id: "sell-1", side: "SELL", qty: new Decimal("5") });
      const existing = makePosition({
        quantity: new Decimal("10"),
        averageCost: new Decimal("80"),
        totalCost: new Decimal("800"),
      });
      const txMock = setupTransactionMock(existing);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.executeFill(
        { ...order, account },
        new Decimal("100"), // 5 * 100 = 500 credit
        new Decimal("5"),
      );

      expect(txMock.fill.create).toHaveBeenCalledOnce();
      expect(txMock.transaction.create).toHaveBeenCalledOnce();
      expect(warnSpy).not.toHaveBeenCalled();

      warnSpy.mockRestore();
    });

    it("rejects a BUY initiated via processNewOrder when quote-cache reservation was bypassed", async () => {
      // This is the actual 2026-09-14 incident shape: the trading engine
      // submits a MARKET BUY while the quote cache is empty, so the orders
      // route skips the upfront cash reservation (reservedCash stays 0).
      // The fill engine must still refuse to drive cash negative.
      const account = makeAccount({
        cashBalance: new Decimal("6.4443"),
        reservedCash: new Decimal("0"),
      });
      const order = makeOrder({
        id: "kel-buy",
        orderType: "MARKET",
        side: "BUY",
        symbol: "KEL.TO",
        qty: new Decimal("28"),
      });
      prismaMock.order.findFirst.mockResolvedValue({ ...order, account });
      prismaMock.order.update.mockResolvedValue({});
      mdsMock.getQuote.mockResolvedValue(makeQuote("KEL.TO", 10.87));
      const txMock = setupTransactionMock(null);
      // tradeAmount ≈ 28 * 10.87 ≈ 304.36; cash after would be ≈ -298 → reject.
      txMock.$executeRaw.mockResolvedValueOnce(0);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await engine.processNewOrder("kel-buy");

      // Order transitioned ACCEPTED (via the engine's claim step) and was
      // then explicitly marked REJECTED by the cash guard.
      expect(prismaMock.order.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { id: "kel-buy" },
          data: expect.objectContaining({
            status: "REJECTED",
            statusMessage: expect.stringContaining("Insufficient cash at fill"),
          }),
        }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        "[FillEngine] Fill rejected: insufficient cash",
        expect.objectContaining({
          orderId: "kel-buy",
          symbol: "KEL.TO",
          side: "BUY",
          currentBalance: "6.4443",
          reservedCash: "0.0000",
        }),
      );

      warnSpy.mockRestore();
    });
  });
});
