import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TRADING_PROFILE,
  ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
} from "@/lib/trading-engine/trading-profile";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/auth/account-access", () => ({
  canAccessAccountMode: vi.fn(() => true),
  canAccessEngineAdministration: vi.fn(() => true),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  activateTradingProfileVersion: vi.fn(),
  getTradingProfileVersion: vi.fn(),
}));

import { canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import {
  activateTradingProfileVersion,
  getTradingProfileVersion,
} from "@/lib/trading-engine/trading-profile-repository";
import { POST } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const activateMock = activateTradingProfileVersion as ReturnType<typeof vi.fn>;
const getVersionMock = getTradingProfileVersion as ReturnType<typeof vi.fn>;
const canAccessEngineAdminMock = canAccessEngineAdministration as ReturnType<typeof vi.fn>;

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/engine/profile/activate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/engine/profile/activate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", accountId: null, scopes: ["sandbox:write"], mode: "session" });
    canAccessEngineAdminMock.mockReturnValue(true);
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX", currency: "CAD" } as never);
    getVersionMock.mockResolvedValue({ snapshot: { ...DEFAULT_TRADING_PROFILE, profileVersionId: "version-2" } });
    activateMock.mockResolvedValue({
      profile: { id: "profile-1", name: DEFAULT_TRADING_PROFILE.name },
      version: {
        id: "version-2",
        version: 2,
        status: "ACTIVE",
        createdAt: new Date("2026-09-04T12:00:00.000Z"),
        activatedAt: new Date("2026-09-04T12:05:00.000Z"),
      },
      snapshot: { ...DEFAULT_TRADING_PROFILE, profileVersionId: "version-2" },
    });
  });

  it("activates an account-scoped profile version", async () => {
    const res = await POST(makeRequest({ versionId: "version-2" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(activateMock).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-1", versionId: "version-2" });
    expect(body.version.status).toBe("ACTIVE");
    expect(body.profile.profileVersionId).toBe("version-2");
  });

  it("refuses to activate the v3 strategy until its required gates are implemented", async () => {
    getVersionMock.mockResolvedValue({ snapshot: ROSS_CAMERON_TSX_MOMENTUM_PROFILE });

    const res = await POST(makeRequest({ versionId: "version-2" }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The TSX momentum profile is not ready for activation" });
    expect(activateMock).not.toHaveBeenCalled();
  });

  it("refuses the v3 strategy on a live account", async () => {
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "LIVE", currency: "CAD" } as never);
    getVersionMock.mockResolvedValue({ snapshot: ROSS_CAMERON_TSX_MOMENTUM_PROFILE });

    const res = await POST(makeRequest({ versionId: "version-2" }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The TSX momentum profile requires a CAD sandbox account" });
    expect(activateMock).not.toHaveBeenCalled();
  });

  it("returns 403 when an ordinary API key attempts engine administration", async () => {
    authMock.mockResolvedValue({ userId: "user-1", accountId: "acct-1", scopes: ["sandbox:write"], mode: "api_key" });
    canAccessEngineAdminMock.mockReturnValue(false);

    const res = await POST(makeRequest({ versionId: "version-2" }));

    expect(res.status).toBe(403);
    expect(resolveAccountMock).not.toHaveBeenCalled();
    expect(activateMock).not.toHaveBeenCalled();
  });

  it("returns 422 when versionId is missing", async () => {
    const res = await POST(makeRequest({}));

    expect(res.status).toBe(422);
    expect(activateMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the version does not belong to the resolved account", async () => {
    getVersionMock.mockResolvedValue(null);

    const res = await POST(makeRequest({ versionId: "missing" }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Trading profile version not found" });
  });
});
