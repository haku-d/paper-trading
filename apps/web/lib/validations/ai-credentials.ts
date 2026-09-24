import { z } from "zod";

export const OpenAiApiKeySchema = z
  .string()
  .trim()
  .min(20, "API key is too short")
  .max(4096, "API key is too long")
  .regex(/^\S+$/, "API key cannot contain whitespace");

export const OpenAiModelSchema = z
  .string()
  .trim()
  .min(1, "Model is required")
  .max(100, "Model is too long")
  .regex(/^[A-Za-z0-9._:/-]+$/, "Model contains unsupported characters");

function normalizeOpenAiCompatibleBaseUrl(value: string): string {
  const trimmed = value.trim();
  const url = new URL(trimmed);

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("API endpoint must use http or https");
  }

  if (url.username || url.password) {
    throw new Error("API endpoint cannot include credentials");
  }

  if (url.search || url.hash) {
    throw new Error("API endpoint cannot include query string or fragment");
  }


  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

export const OpenAiApiBaseUrlSchema = z
  .string()
  .trim()
  .min(1, "API endpoint is required")
  .max(300, "API endpoint is too long")
  .transform((value, ctx) => {
    try {
      return normalizeOpenAiCompatibleBaseUrl(value);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: error instanceof Error ? error.message : "Invalid API endpoint",
      });
      return z.NEVER;
    }
  });

export const OptionalOpenAiApiBaseUrlSchema = OpenAiApiBaseUrlSchema.optional().or(
  z.literal("").transform(() => undefined),
);

export const SaveOpenAiCredentialSchema = z
  .object({
    apiKey: OpenAiApiKeySchema,
    model: OpenAiModelSchema.optional().or(z.literal("").transform(() => undefined)),
    apiBaseUrl: OptionalOpenAiApiBaseUrlSchema,
  })
  .strict();

export const UpdateOpenAiCredentialModelSchema = z
  .object({
    model: OpenAiModelSchema.optional().or(z.literal("").transform(() => undefined)),
    apiBaseUrl: OptionalOpenAiApiBaseUrlSchema,
  })
  .strict();

export type SaveOpenAiCredentialInput = z.infer<typeof SaveOpenAiCredentialSchema>;
export type UpdateOpenAiCredentialModelInput = z.infer<typeof UpdateOpenAiCredentialModelSchema>;
