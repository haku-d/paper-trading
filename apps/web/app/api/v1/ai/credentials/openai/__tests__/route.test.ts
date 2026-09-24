import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/services/ai-credentials", () => ({
  disconnectOpenAiCredential: vi.fn(),
  saveOpenAiCredential: vi.fn(),
  updateOpenAiCredentialSettings: vi.fn(),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import {
  disconnectOpenAiCredential,
  saveOpenAiCredential,
  updateOpenAiCredentialSettings,
} from "@/lib/services/ai-credentials";
import { DELETE, PATCH, POST } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const saveMock = saveOpenAiCredential as ReturnType<typeof vi.fn>;
const updateMock = updateOpenAiCredentialSettings as ReturnType<typeof vi.fn>;
const disconnectMock = disconnectOpenAiCredential as ReturnType<typeof vi.fn>;

function jsonRequest(body: unknown, method = "POST"): Request {
  return new Request("http://localhost/api/v1/ai/credentials/openai", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("/api/v1/ai/credentials/openai", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("POST", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);

      const res = await POST(jsonRequest({ apiKey: "sk-test12345678901234567890" }));

      expect(res.status).toBe(401);
    });

    it("returns 400 for invalid JSON", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });

      const res = await POST(
        new Request("http://localhost/api/v1/ai/credentials/openai", {
          method: "POST",
          body: "{bad",
        }),
      );

      expect(res.status).toBe(400);
    });

    it("returns 422 for invalid OpenAI key input", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });

      const res = await POST(jsonRequest({ apiKey: "not-a-key" }));

      expect(res.status).toBe(422);
      expect(saveMock).not.toHaveBeenCalled();
    });

    it("accepts long OpenAI-compatible provider tokens and local http endpoints", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      saveMock.mockResolvedValue({
        provider: "OPENAI",
        connected: true,
        isEnabled: true,
        model: "cx/gpt-5.6-sol",
        apiBaseUrl: "http://localhost:20128/v1",
        lastValidatedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const longToken = `nr_${"a".repeat(900)}`;

      const res = await POST(jsonRequest({
        apiKey: longToken,
        model: "cx/gpt-5.6-sol",
        apiBaseUrl: "http://localhost:20128/v1/",
      }));

      expect(saveMock).toHaveBeenCalledWith({
        userId: "user-1",
        apiKey: longToken,
        model: "cx/gpt-5.6-sol",
        apiBaseUrl: "http://localhost:20128/v1",
      });
      expect(res.status).toBe(200);
    });

    it("saves an OpenAI credential for the current user without returning the raw key", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      saveMock.mockResolvedValue({
        provider: "OPENAI",
        connected: true,
        isEnabled: true,
        model: "gpt-4o-mini",
        apiBaseUrl: "https://openrouter.ai/api/v1",
        lastValidatedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const res = await POST(jsonRequest({
        apiKey: "sk-test12345678901234567890",
        model: "gpt-4o-mini",
        apiBaseUrl: "https://openrouter.ai/api/v1/",
      }));
      const body = await res.json();

      expect(saveMock).toHaveBeenCalledWith({
        userId: "user-1",
        apiKey: "sk-test12345678901234567890",
        model: "gpt-4o-mini",
        apiBaseUrl: "https://openrouter.ai/api/v1",
      });
      expect(res.status).toBe(200);
      expect(body.credential.connected).toBe(true);
      expect(JSON.stringify(body)).not.toContain("sk-test");
      expect(JSON.stringify(body)).not.toContain("encryptedApiKey");
    });
  });

  describe("PATCH", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);

      const res = await PATCH(jsonRequest({ model: "gpt-4o" }, "PATCH"));

      expect(res.status).toBe(401);
    });

    it("returns 422 for invalid model settings", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });

      const res = await PATCH(jsonRequest({ model: "bad model with spaces" }, "PATCH"));

      expect(res.status).toBe(422);
      expect(updateMock).not.toHaveBeenCalled();
    });

    it("updates local http endpoint settings", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      updateMock.mockResolvedValue({
        provider: "OPENAI",
        connected: true,
        isEnabled: true,
        model: "cx/gpt-5.6-sol",
        apiBaseUrl: "http://localhost:20128/v1",
        lastValidatedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const res = await PATCH(jsonRequest({
        model: "cx/gpt-5.6-sol",
        apiBaseUrl: "http://localhost:20128/v1/",
      }, "PATCH"));

      expect(updateMock).toHaveBeenCalledWith({
        userId: "user-1",
        model: "cx/gpt-5.6-sol",
        apiBaseUrl: "http://localhost:20128/v1",
      });
      expect(res.status).toBe(200);
    });

    it("updates OpenAI model settings without requiring a raw key", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      updateMock.mockResolvedValue({
        provider: "OPENAI",
        connected: true,
        isEnabled: true,
        model: "gpt-4o",
        apiBaseUrl: "https://api.openai.com/v1",
        lastValidatedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const res = await PATCH(jsonRequest({
        model: "gpt-4o",
        apiBaseUrl: "https://api.openai.com/v1/",
      }, "PATCH"));
      const body = await res.json();

      expect(updateMock).toHaveBeenCalledWith({
        userId: "user-1",
        model: "gpt-4o",
        apiBaseUrl: "https://api.openai.com/v1",
      });
      expect(res.status).toBe(200);
      expect(body.credential.model).toBe("gpt-4o");
      expect(JSON.stringify(body)).not.toContain("sk-test");
      expect(JSON.stringify(body)).not.toContain("encryptedApiKey");
    });

    it("preserves omitted endpoint settings for model-only updates", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      updateMock.mockResolvedValue({
        provider: "OPENAI",
        connected: true,
        isEnabled: true,
        model: "gpt-4o",
        apiBaseUrl: "https://openrouter.ai/api/v1",
        lastValidatedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });

      const res = await PATCH(jsonRequest({ model: "gpt-4o" }, "PATCH"));

      expect(updateMock).toHaveBeenCalledWith({
        userId: "user-1",
        model: "gpt-4o",
        apiBaseUrl: undefined,
      });
      expect(res.status).toBe(200);
    });

    it("returns 404 when updating settings before connecting a credential", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      updateMock.mockResolvedValue(null);

      const res = await PATCH(jsonRequest({ model: "gpt-4o" }, "PATCH"));

      expect(res.status).toBe(404);
    });
  });

  describe("DELETE", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);

      const res = await DELETE(new Request("http://localhost/api/v1/ai/credentials/openai", { method: "DELETE" }));

      expect(res.status).toBe(401);
    });

    it("disconnects the current user's OpenAI credential", async () => {
      authMock.mockResolvedValue({ userId: "user-1" });
      disconnectMock.mockResolvedValue(true);

      const res = await DELETE(new Request("http://localhost/api/v1/ai/credentials/openai", { method: "DELETE" }));

      expect(disconnectMock).toHaveBeenCalledWith("user-1");
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ success: true });
    });
  });
});
