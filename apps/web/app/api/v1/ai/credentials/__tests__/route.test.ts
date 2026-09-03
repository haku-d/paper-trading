import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/services/ai-credentials", () => ({
  getOpenAiCredentialStatus: vi.fn(),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { getOpenAiCredentialStatus } from "@/lib/services/ai-credentials";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const statusMock = getOpenAiCredentialStatus as ReturnType<typeof vi.fn>;

describe("GET /api/v1/ai/credentials", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/ai/credentials"));

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns OpenAI credential status for the current user without secrets", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    statusMock.mockResolvedValue({
      provider: "OPENAI",
      connected: true,
      isEnabled: true,
      model: "gpt-4o-mini",
      apiBaseUrl: "https://api.openai.com/v1",
      lastValidatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const res = await GET(new Request("http://localhost/api/v1/ai/credentials"));
    const body = await res.json();

    expect(statusMock).toHaveBeenCalledWith("user-1");
    expect(res.status).toBe(200);
    expect(body.providers.openai.connected).toBe(true);
    expect(JSON.stringify(body)).not.toContain("sk-");
    expect(JSON.stringify(body)).not.toContain("encryptedApiKey");
  });
});
