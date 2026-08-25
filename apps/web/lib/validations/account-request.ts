import { z } from "zod";

export const accountRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Invalid email address"),
});

export type AccountRequestInput = z.infer<typeof accountRequestSchema>;
