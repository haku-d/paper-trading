import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import type { PaeFeeSchedule } from "./pae-entry-contracts";

// Bounded inputs and quantity leave ample precision for exact products and increment rounding.
const FeeDecimal = Decimal.clone({ precision: 128 });
// The end assertion also rejects a trailing newline (which JavaScript's $ would accept).
const money = z.string().regex(/^[0-9]{1,18}(?:\.[0-9]{1,12})?(?![\s\S])/);
const aggregateNotional = z.string().regex(/^[0-9]{1,27}(?:\.[0-9]{1,12})?(?![\s\S])/);
const orderFee = z.object({
  fixed: money,
  perShare: money,
  notionalBps: money,
  minimum: money,
}).strict();

export const PaeFeeScheduleSchema = z.object({
  version: z.literal("pae-fees.v1"),
  id: z.string().min(1).max(200),
  currency: z.literal("CAD"),
  increment: money.refine((value) => /[1-9]/.test(value), "Fee increment must be positive"),
  buy: orderFee,
  sell: orderFee,
}).strict() satisfies z.ZodType<PaeFeeSchedule>;

/** Explicit opt-in, never a fallback for missing fee configuration. */
export const ZERO_PAE_FEE_SCHEDULE: PaeFeeSchedule = Object.freeze({
  version: "pae-fees.v1",
  id: "explicit-zero-fees",
  currency: "CAD",
  increment: "0.01",
  buy: Object.freeze({ fixed: "0", perShare: "0", notionalBps: "0", minimum: "0" }),
  sell: Object.freeze({ fixed: "0", perShare: "0", notionalBps: "0", minimum: "0" }),
});

const orderSide = z.enum(["BUY", "SELL"]);
const orderQuantity = z.number().int().safe().min(0).max(1_000_000_000);

/**
 * Per-order all-in CAD charges (commission/routing combined). No rebates,
 * per-day aggregation, or mixed-exit fee model. A configuration id is not
 * trusted broker proof; this calculator performs no I/O or order execution.
 */
export function createPaeFeeCalculator(raw: unknown): {
  schedule: PaeFeeSchedule;
  calculate(side: "BUY" | "SELL", quantity: number, price: string): string;
  calculateFromNotional(side: "BUY" | "SELL", quantity: number, notional: string): string;
} {
  const parsed = PaeFeeScheduleSchema.parse(raw);
  const schedule: PaeFeeSchedule = Object.freeze({
    ...parsed,
    buy: Object.freeze(parsed.buy),
    sell: Object.freeze(parsed.sell),
  });
  const increment = new FeeDecimal(schedule.increment);
  const decimalFees = (fee: PaeFeeSchedule["buy"]) => ({
    fixed: new FeeDecimal(fee.fixed),
    perShare: new FeeDecimal(fee.perShare),
    notionalBps: new FeeDecimal(fee.notionalBps),
    minimum: new FeeDecimal(fee.minimum),
  });
  const buy = decimalFees(schedule.buy);
  const sell = decimalFees(schedule.sell);

  function calculateFromNotional(side: "BUY" | "SELL", quantity: number, notional: string): string {
    orderSide.parse(side);
    orderQuantity.parse(quantity);
    aggregateNotional.parse(notional);
    if (quantity === 0) return "0";

    const fee = side === "BUY" ? buy : sell;
    const variable = fee.fixed.plus(new FeeDecimal(quantity.toString()).times(fee.perShare))
      .plus(new FeeDecimal(notional).times(fee.notionalBps).div("10000"));
    const total = FeeDecimal.max(fee.minimum, variable);
    return total.div(increment).ceil().times(increment).toFixed();
  }

  return {
    schedule,
    calculateFromNotional,
    calculate(side, quantity, price) {
      orderSide.parse(side);
      orderQuantity.parse(quantity);
      money.parse(price);
      return calculateFromNotional(side, quantity, new FeeDecimal(quantity.toString()).times(price).toFixed());
    },
  };
}
