import { z } from "zod";

export const AlertConditionSchema = z.enum([
  "ABOVE",
  "BELOW",
  "PERCENT_CHANGE_UP",
  "PERCENT_CHANGE_DOWN",
]);

export const CreatePriceAlertSchema = z.object({
  symbol: z
    .string()
    .trim()
    .min(1, "Symbol is required")
    .max(10, "Symbol must be 10 characters or less")
    .regex(/^[A-Z0-9.-]+$/i, "Symbol contains unsupported characters")
    .transform((value) => value.toUpperCase()),
  condition: AlertConditionSchema,
  threshold: z.coerce
    .number()
    .positive("Threshold must be greater than zero")
    .max(1_000_000, "Threshold is too large"),
  note: z
    .string()
    .trim()
    .max(200, "Note must be 200 characters or less")
    .optional()
    .transform((value) => value || undefined),
});

export const UpdatePriceAlertSchema = z.object({
  triggered: z.boolean().optional(),
});

export type CreatePriceAlertInput = z.infer<typeof CreatePriceAlertSchema>;
export type UpdatePriceAlertInput = z.infer<typeof UpdatePriceAlertSchema>;
