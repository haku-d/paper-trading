import { z } from "zod";

export const accountRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Invalid email address"),
});

export type AccountRequestInput = z.infer<typeof accountRequestSchema>;

export const approveAccountRequestSchema = z.object({
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(100, "Password must be 100 characters or less"),
  initialBalance: z.coerce
    .number()
    .finite("Initial balance must be a valid number")
    .min(0, "Initial balance cannot be negative")
    .max(1_000_000_000, "Initial balance is too large"),
});

export type ApproveAccountRequestInput = z.infer<
  typeof approveAccountRequestSchema
>;
