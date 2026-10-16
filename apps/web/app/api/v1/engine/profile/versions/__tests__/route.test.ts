import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "@/lib/trading-engine/trading-profile";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({
  canAccessAccountMode: vi.fn(() => true),
  canAccessEngineAdministration: vi.fn(() => true),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(() => null) }));
vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  createDraftTradingProfileVersion: vi.fn(),
  listTradingProfileVersions: vi.fn(),
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { createDraftTradingProfileVersion } from "@/lib/trading-engine/trading-profile-repository";
import { POST } from "../route";

const authMock = vi.mocked(authenticateRequest);
const resolveAccountMock = vi.mocked(resolveAccount);
const createDraftMock = vi.mocked(createDraftTradingProfileVersion);

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/engine/profile/versions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/engine/profile/versions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", accountId: null, scopes: ["sandbox:write"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX", currency: "CAD" } as never);
    createDraftMock.mockResolvedValue({
      profile: { id: "profile-1", name: ROSS_CAMERON_TSX_MOMENTUM_PROFILE.name } as never,
      version: {
        id: "version-2",
        version: 2,
        status: "DRAFT",
        createdAt: new Date("2026-10-15T15:00:00.000Z"),
        activatedAt: null,
      } as never,
      snapshot: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
    });
  });

  it("creates the v3 preset as an account-scoped draft without activating it", async () => {
    const response = await POST(makeRequest({ preset: "ROSS_CAMERON_TSX_MOMENTUM.v3" }));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(createDraftMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "acct-1",
      snapshot: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
    }));
    expect(body.version.status).toBe("DRAFT");
    expect(body.account).toEqual({ id: "acct-1", mode: "SANDBOX" });
  });

  it("refuses to create the TSX preset for a USD sandbox account", async () => {
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX", currency: "USD" } as never);

    const response = await POST(makeRequest({ preset: "ROSS_CAMERON_TSX_MOMENTUM.v3" }));

    expect(response.status).toBe(409);
    expect(createDraftMock).not.toHaveBeenCalled();
  });

  it("refuses to create the TSX preset for a live account", async () => {
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "LIVE", currency: "CAD" } as never);

    const response = await POST(makeRequest({ preset: "ROSS_CAMERON_TSX_MOMENTUM.v3" }));

    expect(response.status).toBe(409);
    expect(createDraftMock).not.toHaveBeenCalled();
  });
});
