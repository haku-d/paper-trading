import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/services/ai-credentials", () => ({
  testStoredOpenAiCredential: vi.fn(),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { testStoredOpenAiCredential } from "@/lib/services/ai-credentials";
import { POST } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const testMock = testStoredOpenAiCredential as ReturnType<typeof vi.fn>;

describe("POST /api/v1/ai/credentials/openai/test", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(new Request("http://localhost/api/v1/ai/credentials/openai/test", { method: "POST" }));

    expect(res.status).toBe(401);
  });

  it("returns 422 when the stored credential cannot be validated", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    testMock.mockResolvedValue({ ok: false, error: "OpenAI rejected the API key." });

    const res = await POST(new Request("http://localhost/api/v1/ai/credentials/openai/test", { method: "POST" }));

    expect(testMock).toHaveBeenCalledWith("user-1");
    expect(res.status).toBe(422);
    await expect(res.json()).resolves.toEqual({ error: "OpenAI rejected the API key." });
  });

  it("returns success with sanitized credential status", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    testMock.mockResolvedValue({
      ok: true,
      status: {
        provider: "OPENAI",
        connected: true,
        isEnabled: true,
        model: "gpt-4o-mini",
        apiBaseUrl: "https://api.openai.com/v1",
        lastValidatedAt: "2026-01-02T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    });

    const res = await POST(new Request("http://localhost/api/v1/ai/credentials/openai/test", { method: "POST" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.credential.connected).toBe(true);
    expect(JSON.stringify(body)).not.toContain("sk-");
    expect(JSON.stringify(body)).not.toContain("encryptedApiKey");
  });
});
