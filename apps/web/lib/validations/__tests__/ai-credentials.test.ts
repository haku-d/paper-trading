import { describe, expect, it } from "vitest";
import {
  OpenAiApiBaseUrlSchema,
  SaveOpenAiCredentialSchema,
  UpdateOpenAiCredentialModelSchema,
} from "@/lib/validations/ai-credentials";

describe("AI credential validation", () => {
  it("normalizes OpenAI-compatible base URLs", () => {
    expect(OpenAiApiBaseUrlSchema.parse(" https://api.openai.com/v1/ ")).toBe(
      "https://api.openai.com/v1",
    );
    expect(OpenAiApiBaseUrlSchema.parse("https://openrouter.ai/api/v1")).toBe(
      "https://openrouter.ai/api/v1",
    );
  });

  it("rejects unsafe custom API endpoints", () => {
    expect(OpenAiApiBaseUrlSchema.safeParse("http://api.openai.com/v1").success).toBe(false);
    expect(OpenAiApiBaseUrlSchema.safeParse("https://localhost:11434/v1").success).toBe(false);
    expect(OpenAiApiBaseUrlSchema.safeParse("https://127.0.0.1/v1").success).toBe(false);
    expect(OpenAiApiBaseUrlSchema.safeParse("https://192.168.1.10/v1").success).toBe(false);
    expect(OpenAiApiBaseUrlSchema.safeParse("https://api.openai.com/v1?token=abc").success).toBe(false);
    expect(OpenAiApiBaseUrlSchema.safeParse("https://user:pass@example.com/v1").success).toBe(false);
  });

  it("accepts optional API endpoint on credential save input", () => {
    const result = SaveOpenAiCredentialSchema.parse({
      apiKey: "sk-test12345678901234567890",
      model: "gpt-4o-mini",
      apiBaseUrl: "https://api.openai.com/v1/",
    });

    expect(result).toEqual({
      apiKey: "sk-test12345678901234567890",
      model: "gpt-4o-mini",
      apiBaseUrl: "https://api.openai.com/v1",
    });
  });

  it("accepts model updates without an API key", () => {
    const result = UpdateOpenAiCredentialModelSchema.parse({
      model: "gpt-4o",
      apiBaseUrl: "https://api.openai.com/v1/",
    });

    expect(result).toEqual({
      model: "gpt-4o",
      apiBaseUrl: "https://api.openai.com/v1",
    });
  });

  it("accepts slash-delimited OpenAI-compatible model ids", () => {
    const result = UpdateOpenAiCredentialModelSchema.parse({
      model: "cx/gpt-5.5",
    });

    expect(result).toEqual({
      model: "cx/gpt-5.5",
    });
  });
});
