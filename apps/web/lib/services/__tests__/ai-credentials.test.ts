import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    userAiProviderCredential: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/crypto", () => ({
  encrypt: vi.fn(async (value: string) => `encrypted:${value}`),
  decrypt: vi.fn(async (value: string) => value.replace("encrypted:", "")),
}));

import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import {
  disconnectOpenAiCredential,
  getDecryptedOpenAiCredential,
  getOpenAiCredentialStatus,
  saveOpenAiCredential,
  testStoredOpenAiCredential,
  updateOpenAiCredentialSettings,
  validateOpenAiApiKey,
} from "@/lib/services/ai-credentials";

const prismaMock = prisma as unknown as {
  userAiProviderCredential: {
    findUnique: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

const baseCredential = {
  id: "cred-1",
  userId: "user-1",
  provider: "OPENAI",
  encryptedApiKey: "encrypted:sk-test12345678901234567890",
  model: "gpt-4o-mini",
  apiBaseUrl: "https://api.openai.com/v1",
  isEnabled: true,
  lastValidatedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

describe("ai credential service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
  });

  it("returns disconnected status without exposing a credential", async () => {
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue(null);

    const status = await getOpenAiCredentialStatus("user-1");

    expect(prismaMock.userAiProviderCredential.findUnique).toHaveBeenCalledWith({
      where: { userId_provider: { userId: "user-1", provider: "OPENAI" } },
    });
    expect(status).toEqual({
      provider: "OPENAI",
      connected: false,
      isEnabled: false,
      model: null,
      apiBaseUrl: "https://api.openai.com/v1",
      lastValidatedAt: null,
      createdAt: null,
      updatedAt: null,
    });
    expect(JSON.stringify(status)).not.toContain("sk-");
  });

  it("encrypts and upserts an OpenAI credential for the current user", async () => {
    prismaMock.userAiProviderCredential.upsert.mockResolvedValue(baseCredential);

    const status = await saveOpenAiCredential({
      userId: "user-1",
      apiKey: "sk-test12345678901234567890",
      model: "gpt-4o-mini",
      apiBaseUrl: "https://openrouter.ai/api/v1",
    });

    expect(encrypt).toHaveBeenCalledWith("sk-test12345678901234567890");
    expect(prismaMock.userAiProviderCredential.upsert).toHaveBeenCalledWith({
      where: { userId_provider: { userId: "user-1", provider: "OPENAI" } },
      create: expect.objectContaining({
        userId: "user-1",
        provider: "OPENAI",
        encryptedApiKey: "encrypted:sk-test12345678901234567890",
        model: "gpt-4o-mini",
        apiBaseUrl: "https://openrouter.ai/api/v1",
        isEnabled: true,
      }),
      update: expect.objectContaining({
        encryptedApiKey: "encrypted:sk-test12345678901234567890",
        model: "gpt-4o-mini",
        apiBaseUrl: "https://openrouter.ai/api/v1",
        isEnabled: true,
      }),
    });
    expect(JSON.stringify(status)).not.toContain("sk-test");
    expect(JSON.stringify(status)).not.toContain("encrypted:");
  });

  it("updates model settings without decrypting or replacing the saved key", async () => {
    const updatedCredential = {
      ...baseCredential,
      model: "gpt-4o",
      lastValidatedAt: null,
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    };
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue(baseCredential);
    prismaMock.userAiProviderCredential.update.mockResolvedValue(updatedCredential);

    const status = await updateOpenAiCredentialSettings({
      userId: "user-1",
      model: "gpt-4o",
      apiBaseUrl: "https://api.openai.com/v1",
    });

    expect(decrypt).not.toHaveBeenCalled();
    expect(encrypt).not.toHaveBeenCalled();
    expect(prismaMock.userAiProviderCredential.update).toHaveBeenCalledWith({
      where: { id: "cred-1" },
      data: {
        model: "gpt-4o",
        apiBaseUrl: "https://api.openai.com/v1",
        lastValidatedAt: null,
      },
    });
    expect(status?.model).toBe("gpt-4o");
    expect(JSON.stringify(status)).not.toContain("sk-test");
    expect(JSON.stringify(status)).not.toContain("encrypted:");
  });

  it("preserves existing endpoint settings when updating only the model", async () => {
    const updatedCredential = {
      ...baseCredential,
      model: "gpt-4o",
    };
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue(baseCredential);
    prismaMock.userAiProviderCredential.update.mockResolvedValue(updatedCredential);

    await updateOpenAiCredentialSettings({
      userId: "user-1",
      model: "gpt-4o",
    });

    expect(prismaMock.userAiProviderCredential.update).toHaveBeenCalledWith({
      where: { id: "cred-1" },
      data: {
        model: "gpt-4o",
        lastValidatedAt: null,
      },
    });
  });

  it("returns null when updating model settings without an existing credential", async () => {
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue(null);

    const status = await updateOpenAiCredentialSettings({
      userId: "user-1",
      model: "gpt-4o",
    });

    expect(status).toBeNull();
    expect(prismaMock.userAiProviderCredential.update).not.toHaveBeenCalled();
  });

  it("deletes only the current user's OpenAI credential", async () => {
    prismaMock.userAiProviderCredential.deleteMany.mockResolvedValue({ count: 1 });

    await expect(disconnectOpenAiCredential("user-1")).resolves.toBe(true);

    expect(prismaMock.userAiProviderCredential.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", provider: "OPENAI" },
    });
  });

  it("decrypts an enabled credential for server-side use", async () => {
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue(baseCredential);

    const credential = await getDecryptedOpenAiCredential("user-1");

    expect(decrypt).toHaveBeenCalledWith(baseCredential.encryptedApiKey);
    expect(credential).toEqual({
      provider: "OPENAI",
      apiKey: "sk-test12345678901234567890",
      model: "gpt-4o-mini",
      apiBaseUrl: "https://api.openai.com/v1",
      isEnabled: true,
    });
  });

  it("does not decrypt disabled credentials", async () => {
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue({
      ...baseCredential,
      isEnabled: false,
    });

    await expect(getDecryptedOpenAiCredential("user-1")).resolves.toBeNull();
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("validates OpenAI-compatible credentials with the chat completions endpoint", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await expect(validateOpenAiApiKey({
      apiKey: "sk-test12345678901234567890",
      model: "cx/gpt-5.5",
      apiBaseUrl: "https://openrouter.ai/api/v1",
    })).resolves.toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sk-test12345678901234567890",
        },
        body: JSON.stringify({
          model: "cx/gpt-5.5",
          messages: [{ role: "user", content: "Reply with OK." }],
          max_tokens: 1,
        }),
      }),
    );
  });

  it("returns a sanitized model error when chat completion validation cannot find the model", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 404 }));

    await expect(validateOpenAiApiKey({
      apiKey: "sk-test12345678901234567890",
      model: "gpt-5.5",
      apiBaseUrl: "https://api.openai.com/v1",
    })).resolves.toEqual({
      ok: false,
      error: "OpenAI-compatible chat endpoint or model \"gpt-5.5\" was not found.",
    });
  });

  it("marks a stored credential validated after OpenAI accepts it", async () => {
    const updatedCredential = {
      ...baseCredential,
      lastValidatedAt: new Date("2026-01-02T00:00:00.000Z"),
    };
    prismaMock.userAiProviderCredential.findUnique.mockResolvedValue(baseCredential);
    prismaMock.userAiProviderCredential.update.mockResolvedValue(updatedCredential);
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 200 }));

    const result = await testStoredOpenAiCredential("user-1");

    expect(result.ok).toBe(true);
    expect(prismaMock.userAiProviderCredential.update).toHaveBeenCalledWith({
      where: { id: "cred-1" },
      data: { lastValidatedAt: expect.any(Date), isEnabled: true },
    });
    expect(result.status?.lastValidatedAt).toBe("2026-01-02T00:00:00.000Z");
  });
});
