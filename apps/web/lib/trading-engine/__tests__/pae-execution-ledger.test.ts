import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Decimal } from "@prisma/client/runtime/library";
import { createPaeExecutionLedger } from "../pae-execution-ledger";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import type { PaeFeeSchedule } from "../pae-entry-contracts";

function ledger(fees: PaeFeeSchedule = ZERO_PAE_FEE_SCHEDULE, initialCash = "1000", maxEntryQuantity = 10) {
  return createPaeExecutionLedger({ initialCash, maxEntryQuantity, fees });
}
const buy = { orderId: "entry", side: "BUY", quantity: 10, price: "10", time: 1, reason: "ENTRY" } as const;
const sell = { orderId: "exit", side: "SELL", quantity: 4, price: "12", time: 2, reason: "TARGET" } as const;
function paidFees(): PaeFeeSchedule {
  return { ...ZERO_PAE_FEE_SCHEDULE, buy: { fixed: "3", perShare: "0", notionalBps: "0", minimum: "0" },
    sell: { fixed: "0", perShare: "1", notionalBps: "0", minimum: "5" } };
}

describe("createPaeExecutionLedger", () => {
  it("rejects malformed decimal prices with a validation error rather than a Decimal exception", () => {
    const book = ledger();
    expect(() => book.fill({ ...buy, price: "bad" })).toThrow(z.ZodError);
  });
  it("separates reserved and available cash and releases only on reconciliation", () => {
    const book = ledger();
    book.reserve("101", "12");
    expect(book.snapshot({ asOf: 0 })).toMatchObject({ cash: "1000", cashReserved: "101", availableCash: "899", reservedRisk: "12", frozenRisk: null, realizedR: null });
    book.fill(buy);
    expect(book.snapshot({ asOf: 1 })).toMatchObject({ cash: "900", cashReserved: "101", availableCash: "799", reservedRisk: "12" });
    book.releaseReservation();
    expect(book.snapshot({ asOf: 1 })).toMatchObject({ cashReserved: "0", availableCash: "900", reservedRisk: "12" });
    book.releaseReservation();
  });

  it("floors available cash while a spent reservation awaits reconciliation", () => {
    const book = ledger(ZERO_PAE_FEE_SCHEDULE, "100");
    book.reserve("100", "10");
    book.fill(buy);
    expect(book.snapshot({ asOf: 1 })).toMatchObject({ cash: "0", cashReserved: "100", availableCash: "0" });
  });

  it("allocates entry notional and buy fees proportionally and freezes actual-fill R", () => {
    const book = ledger(paidFees());
    book.reserve("104", "30");
    expect(book.fill(buy)).toEqual({ ...buy, notional: "100", feeDelta: "3", cashAfter: "897", positionAfter: 10 });
    book.freezeRisk("20");
    expect(book.fill(sell)).toMatchObject({ feeDelta: "5", cashAfter: "940", positionAfter: 6 });
    expect(book.snapshot({ asOf: 2, mark: { price: "11", time: 2 }, closingOrderId: "exit" })).toMatchObject({
      entryQuantity: 10, entryNotional: "100", saleNotional: "48", feesPaid: "8", realizedPnl: "1.8",
      unrealizedPnl: "-0.8", markedTradeEquity: "1001", netTradePnl: "1", frozenRisk: "20", reservedRisk: "30", realizedR: "0.09",
    });
    expect(book.snapshot({ asOf: 2, mark: { price: "11", time: 2 } }).unrealizedPnl).toBe("-1.8");
    expect(book.fill({ ...sell, quantity: 6, price: "9", time: 3, reason: "STOP" })).toMatchObject({ feeDelta: "5", positionAfter: 0 });
    expect(book.snapshot({ asOf: 3 })).toMatchObject({ cash: "989", realizedPnl: "-11", unrealizedPnl: "0", netTradePnl: "-11", markedTradeEquity: "989", frozenRisk: "20", realizedR: "-0.55", cashReserved: "104" });
  });

  it("aggregates different fill prices exactly and charges independent order tickets", () => {
    const fees = paidFees();
    fees.sell = { fixed: "1", perShare: "0", notionalBps: "10000", minimum: "0" };
    const book = ledger(fees);
    book.fill(buy);
    expect(book.fill({ ...sell, quantity: 1, price: "0.333333333333" }).feeDelta).toBe("1.34");
    expect(book.fill({ ...sell, quantity: 2, price: "0.333333333334" }).feeDelta).toBe("0.67");
    expect(book.snapshot({ asOf: 2 }).orders[1]).toEqual({ orderId: "exit", side: "SELL", quantity: 3, notional: "1.000000000001", feePaid: "2.01" });
    expect(book.fill({ ...sell, orderId: "stop", quantity: 1, price: "1" }).feeDelta).toBe("2");
  });

  it("discloses missing and stale bid marks without mutating orders", () => {
    const book = ledger();
    book.fill(buy);
    expect(book.snapshot({ asOf: 5 })).toMatchObject({ unrealizedPnl: null, markedTradeEquity: null, netTradePnl: null, markTime: null, markStale: true });
    expect(book.snapshot({ asOf: 5, mark: { price: "11", time: 2 }, maxMarkAgeSeconds: 2 })).toMatchObject({ unrealizedPnl: "10", netTradePnl: "10", markTime: 2, markStale: true });
    expect(book.snapshot({ asOf: 4, mark: { price: "11", time: 2 }, maxMarkAgeSeconds: 2 }).markStale).toBe(false);
    const snapshot = book.snapshot({ asOf: 5, mark: { price: "11", time: 2 } });
    snapshot.orders[0].notional = "999";
    expect(book.snapshot({ asOf: 5 }).orders[0].notional).toBe("100");
  });

  it("rejects oversells, repeat IOC buys, excess quantity and insufficient cash atomically", () => {
    const book = ledger(paidFees(), "102");
    const before = book.snapshot({ asOf: 0 });
    expect(() => book.fill(sell)).toThrow();
    expect(() => book.fill(buy)).toThrow();
    expect(() => book.fill({ ...buy, quantity: 11 })).toThrow();
    expect(book.snapshot({ asOf: 0 })).toEqual(before);
    book.fill({ ...buy, quantity: 5 });
    expect(() => book.fill({ ...buy, quantity: 1 })).toThrow();
    expect(() => book.fill({ ...sell, quantity: 6 })).toThrow();
    expect(() => book.fill({ ...sell, orderId: "entry", quantity: 1 })).toThrow();
    book.fill({ ...sell, quantity: 5 });
    expect(() => book.fill(buy)).toThrow();
  });

  it("retains fractional allocation remainders until flat", () => {
    const book = ledger(paidFees());
    book.fill({ ...buy, quantity: 3 });
    for (let i = 0; i < 3; i++) book.fill({ ...sell, quantity: 1, price: "12" });
    expect(book.snapshot({ asOf: 2 })).toMatchObject({ realizedPnl: "-2", cash: "998", netTradePnl: "-2" });
  });

  it("keeps frozen risk immutable and prevents replacing original reservations", () => {
    const book = ledger();
    expect(() => book.freezeRisk("1")).toThrow();
    expect(() => book.reserve("1001", "1")).toThrow();
    book.reserve("101", "20");
    expect(() => book.reserve("1", "1")).toThrow();
    book.fill({ ...buy, quantity: 5 });
    expect(() => book.freezeRisk("0")).toThrow();
    book.freezeRisk("10");
    expect(() => book.freezeRisk("11")).toThrow();
    book.releaseReservation();
    expect(() => book.reserve("1", "1")).toThrow();
    expect(book.snapshot({ asOf: 1 })).toMatchObject({ entryQuantity: 5, frozenRisk: "10", reservedRisk: "20" });
  });

  it.each(["-1", "1e2", "1\n", "", "0.0000000000001"])("rejects malformed money %j", (value) => {
    expect(() => ledger(ZERO_PAE_FEE_SCHEDULE, value)).toThrow();
    const book = ledger();
    expect(() => book.reserve(value, "1")).toThrow();
    expect(() => book.reserve("1", value)).toThrow();
    expect(() => book.fill({ ...buy, price: value })).toThrow();
  });

  it("validates fill identity, reason, price, quantity and time", () => {
    const book = ledger();
    for (const patch of [{ orderId: "" }, { side: "HOLD" }, { reason: "STOP" }, { price: "0" }, { quantity: 0 }, { quantity: 0.5 }, { time: NaN }, { time: -1 }]) {
      expect(() => book.fill({ ...buy, ...patch } as typeof buy)).toThrow();
    }
    book.fill(buy);
    expect(() => book.fill({ ...sell, reason: "ENTRY" })).toThrow();
    expect(() => book.snapshot({ asOf: NaN })).toThrow();
    expect(() => book.snapshot({ asOf: 2, mark: { price: "1", time: 3 } })).toThrow();
    expect(() => book.snapshot({ asOf: 2, maxMarkAgeSeconds: -1 })).toThrow();
    expect(() => book.snapshot({ asOf: 2, mark: { price: "1", time: 2 }, closingOrderId: "entry" })).toThrow();
    expect(() => ledger(ZERO_PAE_FEE_SCHEDULE, "100", 1.5)).toThrow();
  });

  it("supports exact maximum aggregate notional with isolated decimal precision", () => {
    const precision = Decimal.precision;
    try {
      Decimal.set({ precision: 3 });
      const book = ledger(ZERO_PAE_FEE_SCHEDULE, "999999999999999999999999999.999", 1_000_000_000);
      book.fill({ ...buy, quantity: 1_000_000_000, price: "999999999999999999.999999999999" });
      expect(book.snapshot({ asOf: 1 }).cash).toBe("0");
      expect(Decimal.precision).toBe(3);
    } finally { Decimal.set({ precision }); }
  });
});
