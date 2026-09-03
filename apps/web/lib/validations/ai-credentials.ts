import { z } from "zod";

export const OpenAiApiKeySchema = z
  .string()
  .trim()
  .min(20, "API key is too short")
  .max(512, "API key is too long")
  .regex(/^\S+$/, "API key cannot contain whitespace");

export const OpenAiModelSchema = z
  .string()
  .trim()
  .min(1, "Model is required")
  .max(100, "Model is too long")
  .regex(/^[A-Za-z0-9._:/-]+$/, "Model contains unsupported characters");

const PRIVATE_IPV4_RANGES = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.168\./,
  /^0\./,
] as const;

function isPrivateOrLocalHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();

  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "0.0.0.0" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("fe80:")
  ) {
    return true;
  }

  return PRIVATE_IPV4_RANGES.some((pattern) => pattern.test(normalized));
}

function normalizeOpenAiCompatibleBaseUrl(value: string): string {
  const trimmed = value.trim();
  const url = new URL(trimmed);

  if (url.protocol !== "https:") {
    throw new Error("API endpoint must use https");
  }

  if (url.username || url.password) {
    throw new Error("API endpoint cannot include credentials");
  }

  if (url.search || url.hash) {
    throw new Error("API endpoint cannot include query string or fragment");
  }

  if (isPrivateOrLocalHost(url.hostname)) {
    throw new Error("API endpoint cannot target localhost or private network addresses");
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
