import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { createPaeFeeCalculator } from "./pae-fees";
import type {
  PaeExecutionFill, PaeExecutionLedgerSnapshot, PaeExitReason, PaeFeeOrderSummary,
  PaeLedgerInput, PaeLedgerSnapshotInput,
} from "./pae-execution-contracts";

const D = Decimal.clone({ precision: 128 });
const money = z.string().regex(/^[0-9]{1,27}(?:\.[0-9]{1,12})?(?![\s\S])/);
const price = z.string().regex(/^[0-9]{1,18}(?:\.[0-9]{1,12})?(?![\s\S])/)
  .pipe(z.string().refine((value) => new D(value).gt(0), "Price must be positive"));
const quantity = z.number().int().safe().min(1).max(1_000_000_000);
const time = z.number().finite().nonnegative();
const orderId = z.string().min(1).max(200);
const fillSchema = z.object({
  orderId, side: z.enum(["BUY", "SELL"]), quantity, price, time,
  reason: z.enum(["ENTRY", "TARGET", "STOP", "TIME", "RECOVERY", "PROTECTION_FAILURE", "SESSION_CLOSE", "RISK_LIMIT"]),
});
const snapshotSchema = z.object({
  asOf: time,
  mark: z.object({ price, time }).optional(),
  closingOrderId: orderId.optional(),
  maxMarkAgeSeconds: z.number().finite().nonnegative().optional(),
});

type FillInput = {
  orderId: string; side: "BUY" | "SELL"; quantity: number; price: string;
  time: number; reason: "ENTRY" | PaeExitReason;
};

/** Pure, isolated single-IOC trade accounting. Reconciliation and all-stop risk calculation belong to the caller. */
export function createPaeExecutionLedger(input: PaeLedgerInput): {
  reserve(cash: string, risk: string): void;
  releaseReservation(): void;
  freezeRisk(risk: string): void;
  fill(input: FillInput): PaeExecutionFill;
  snapshot(input: PaeLedgerSnapshotInput): PaeExecutionLedgerSnapshot;
} {
  const initialCash = new D(money.parse(input.initialCash));
  const maxEntryQuantity = quantity.parse(input.maxEntryQuantity);
  const fees = createPaeFeeCalculator(input.fees);
  let cash = initialCash;
  let cashReserved = new D(0);
  let reservedRisk = new D(0);
  let reservationMade = false;
  let frozenRisk: Decimal | null = null;
  let entryQuantity = 0;
  let positionQuantity = 0;
  let entryNotional = new D(0);
  let buyFee = new D(0);
  let saleNotional = new D(0);
  let sellFees = new D(0);
  const orders = new Map<string, PaeFeeOrderSummary>();

  // Compute from cumulative sold quantity, not repeatedly rounded per-fill allocations.
  const remainingEntryCost = () => positionQuantity === 0 ? new D(0)
    : entryNotional.plus(buyFee).times(positionQuantity).div(entryQuantity);
  const realizedPnl = () => saleNotional.minus(sellFees)
    .minus(entryNotional.plus(buyFee).minus(remainingEntryCost()));

  return {
    reserve(cashAmount, risk) {
      const amount = new D(money.parse(cashAmount));
      const loss = new D(money.parse(risk));
      if (reservationMade || entryQuantity > 0) throw new Error("Entry reservation already consumed");
      if (amount.gt(cash)) throw new Error("Insufficient cash for reservation");
      cashReserved = amount;
      reservedRisk = loss;
      reservationMade = true;
    },
    releaseReservation() {
      cashReserved = new D(0);
    },
    freezeRisk(risk) {
      const loss = new D(money.parse(risk));
      if (entryQuantity === 0 || loss.lte(0)) throw new Error("Positive filled-position all-stop risk required");
      if (frozenRisk !== null) throw new Error("Filled-position risk is immutable");
      frozenRisk = loss;
    },
    fill(raw) {
      const fill = fillSchema.parse(raw);
      const isBuy = fill.side === "BUY";
      if (isBuy !== (fill.reason === "ENTRY")) throw new Error("Fill side and reason disagree");
      if (isBuy && (entryQuantity > 0 || fill.quantity > maxEntryQuantity)) {
        throw new Error("Only one IOC BUY fill within maximum entry quantity is allowed");
      }
      if (!isBuy && fill.quantity > positionQuantity) throw new Error("Cannot oversell position");
      const previous = orders.get(fill.orderId);
      if (previous && previous.side !== fill.side) throw new Error("Order side cannot change");
      const notional = new D(fill.price).times(fill.quantity);
      const cumulativeQuantity = (previous?.quantity ?? 0) + fill.quantity;
      const cumulativeNotional = new D(previous?.notional ?? "0").plus(notional);
      const feePaid = fees.calculateFromNotional(fill.side, cumulativeQuantity, cumulativeNotional.toFixed());
      const feeDelta = new D(feePaid).minus(previous?.feePaid ?? "0");
      const cashAfter = isBuy ? cash.minus(notional).minus(feeDelta) : cash.plus(notional).minus(feeDelta);
      if (cashAfter.lt(0)) throw new Error("Insufficient cash including fees");

      cash = cashAfter;
      if (isBuy) {
        entryQuantity = fill.quantity;
        positionQuantity = fill.quantity;
        entryNotional = notional;
        buyFee = feeDelta;
      } else {
        positionQuantity -= fill.quantity;
        saleNotional = saleNotional.plus(notional);
        sellFees = sellFees.plus(feeDelta);
      }
      orders.set(fill.orderId, { orderId: fill.orderId, side: fill.side, quantity: cumulativeQuantity,
        notional: cumulativeNotional.toFixed(), feePaid });
      return { ...fill, notional: notional.toFixed(), feeDelta: feeDelta.toFixed(),
        cashAfter: cash.toFixed(), positionAfter: positionQuantity };
    },
    snapshot(raw) {
      const options = snapshotSchema.parse(raw);
      if (options.mark && options.mark.time > options.asOf) throw new Error("Mark cannot be in the future");
      const closingOrder = options.closingOrderId === undefined ? undefined : orders.get(options.closingOrderId);
      if (closingOrder?.side === "BUY") throw new Error("Closing order must be a SELL");
      const realized = realizedPnl();
      let unrealized: Decimal | null = positionQuantity === 0 ? new D(0) : null;
      let equity: Decimal | null = positionQuantity === 0 ? cash : null;
      if (positionQuantity > 0 && options.mark) {
        const proceeds = new D(options.mark.price).times(positionQuantity);
        const closingFee = new D(fees.calculateFromNotional("SELL",
          (closingOrder?.quantity ?? 0) + positionQuantity,
          new D(closingOrder?.notional ?? "0").plus(proceeds).toFixed()))
          .minus(closingOrder?.feePaid ?? "0");
        unrealized = proceeds.minus(closingFee).minus(remainingEntryCost());
        equity = cash.plus(proceeds).minus(closingFee);
      }
      return {
        initialCash: initialCash.toFixed(), cash: cash.toFixed(), cashReserved: cashReserved.toFixed(),
        availableCash: D.max(0, cash.minus(cashReserved)).toFixed(), positionQuantity, entryQuantity,
        entryNotional: entryNotional.toFixed(), saleNotional: saleNotional.toFixed(),
        feesPaid: buyFee.plus(sellFees).toFixed(), realizedPnl: realized.toFixed(),
        unrealizedPnl: unrealized?.toFixed() ?? null, markedTradeEquity: equity?.toFixed() ?? null,
        netTradePnl: equity?.minus(initialCash).toFixed() ?? null,
        frozenRisk: frozenRisk?.toFixed() ?? null, reservedRisk: reservedRisk.toFixed(),
        realizedR: frozenRisk === null ? null : realized.div(frozenRisk).toFixed(),
        markTime: options.mark?.time ?? null,
        markStale: positionQuantity > 0 && (!options.mark || (options.maxMarkAgeSeconds !== undefined
          && options.asOf - options.mark.time > options.maxMarkAgeSeconds)),
        orders: Array.from(orders.values(), (order) => ({ ...order })),
      };
    },
  };
}
