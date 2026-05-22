import { z } from "zod";

// ─────────────────────────────────────────────────────
// Order placement validation schema
// ─────────────────────────────────────────────────────

export const PlaceOrderSchema = z
  .object({
    symbol: z
      .string()
      .min(1, "Symbol is required")
      .max(10, "Symbol too long")
      .transform((s) => s.toUpperCase()),
    side: z.enum(["BUY", "SELL", "SELL_SHORT", "BUY_TO_COVER"]),
    type: z.enum(["MARKET", "LIMIT", "STOP", "STOP_LIMIT", "TRAILING_STOP"]),
    time_in_force: z.enum(["DAY", "GTC", "IOC", "FOK"]).default("DAY"),
    qty: z.number().positive("qty must be positive").optional(),
    notional: z.number().positive("notional must be positive").optional(),
    limit_price: z.number().positive("limit_price must be positive").optional(),
    stop_price: z.number().positive("stop_price must be positive").optional(),
    trail_percent: z.number().positive("trail_percent must be positive").optional(),
    trail_price: z.number().positive("trail_price must be positive").optional(),
    extended_hours: z.boolean().default(false),
  })
  .refine((d) => d.qty !== undefined || d.notional !== undefined, {
    message: "Either qty or notional must be provided",
  })
  .refine(
    (d) =>
      d.type !== "LIMIT" && d.type !== "STOP_LIMIT"
        ? true
        : d.limit_price !== undefined,
    { message: "limit_price is required for LIMIT and STOP_LIMIT orders" },
  )
  .refine(
    (d) =>
      d.type !== "STOP" && d.type !== "STOP_LIMIT"
        ? true
        : d.stop_price !== undefined,
    { message: "stop_price is required for STOP and STOP_LIMIT orders" },
  )
  .refine(
    (d) =>
      d.type !== "TRAILING_STOP"
        ? true
        : d.trail_percent !== undefined || d.trail_price !== undefined,
    { message: "trail_percent or trail_price is required for TRAILING_STOP orders" },
  );

export const ReplaceOrderSchema = z
  .object({
    qty: z.number().positive().optional(),
    limit_price: z.number().positive().optional(),
    stop_price: z.number().positive().optional(),
    time_in_force: z.enum(["DAY", "GTC", "IOC", "FOK"]).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "At least one field must be provided to replace an order",
  });

export type PlaceOrderInput = z.infer<typeof PlaceOrderSchema>;
export type ReplaceOrderInput = z.infer<typeof ReplaceOrderSchema>;
