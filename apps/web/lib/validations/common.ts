import { z } from "zod";

export const RouteIdSchema = z
  .string()
  .trim()
  .min(1, "ID is required")
  .max(128, "ID is too long")
  .regex(/^[A-Za-z0-9_-]+$/, "ID contains unsupported characters");

export const SymbolSchema = z
  .string()
  .trim()
  .min(1, "Symbol is required")
  .max(16, "Symbol must be 16 characters or less")
  .regex(/^[A-Z0-9.^-]+$/i, "Symbol contains unsupported characters")
  .transform((value) => value.toUpperCase());

export const ShortTextSchema = (max: number, field = "Value") =>
  z
    .string()
    .trim()
    .min(1, `${field} is required`)
    .max(max, `${field} must be ${max} characters or less`);
