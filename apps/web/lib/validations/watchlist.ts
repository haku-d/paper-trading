import { z } from "zod";

export const CreateWatchlistSchema = z.object({
  name: z.string().min(1, "Name is required").max(50, "Name must be 50 characters or less"),
});

export const UpdateWatchlistSchema = z.object({
  name: z.string().min(1, "Name is required").max(50, "Name must be 50 characters or less"),
});

export const AddSymbolSchema = z.object({
  symbol: z
    .string()
    .min(1, "Symbol is required")
    .max(10, "Symbol must be 10 characters or less")
    .toUpperCase(),
});

export type CreateWatchlistInput = z.infer<typeof CreateWatchlistSchema>;
export type UpdateWatchlistInput = z.infer<typeof UpdateWatchlistSchema>;
export type AddSymbolInput = z.infer<typeof AddSymbolSchema>;
