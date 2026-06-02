import { z } from "zod";
import { ShortTextSchema, SymbolSchema } from "./common";

export const CreateWatchlistSchema = z.object({
  name: ShortTextSchema(50, "Name"),
});

export const UpdateWatchlistSchema = z.object({
  name: ShortTextSchema(50, "Name"),
});

export const AddSymbolSchema = z.object({
  symbol: SymbolSchema,
});

export type CreateWatchlistInput = z.infer<typeof CreateWatchlistSchema>;
export type UpdateWatchlistInput = z.infer<typeof UpdateWatchlistSchema>;
export type AddSymbolInput = z.infer<typeof AddSymbolSchema>;
