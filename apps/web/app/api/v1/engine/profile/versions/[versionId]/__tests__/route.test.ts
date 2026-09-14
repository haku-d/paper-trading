import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/auth/account-access", () => ({
  canAccessAccountMode: vi.fn(() => true),
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getTradingProfileVersion: vi.fn(),
}));

import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { getTradingProfileVersion } from "@/lib/trading-engine/trading-profile-repository";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessAccountModeMock = canAccessAccountMode as ReturnType<typeof vi.fn>;
const getVersionMock = getTradingProfileVersion as ReturnType<typeof vi.fn>;

const auth = { userId: "user-1", accountId: null, scopes: ["sandbox:read", "sandbox:write"], mode: "session" };
const account = { id: "acct-1", mode: "SANDBOX" };

function makeRequest(versionId: string): Request {
  return new Request(`http://localhost/api/v1/engine/profile/versions/${versionId}`);
}

function makeRouteContext(versionId: string): { params: Promise<{ versionId: string }> } {
  return { params: Promise.resolve({ versionId }) };
}

describe("GET /api/v1/engine/profile/versions/[versionId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue(auth);
    resolveAccountMock.mockResolvedValue(account);
    canAccessAccountModeMock.mockReturnValue(true);
  });

  it("returns the requested version snapshot for the resolved account", async () => {
    getVersionMock.mockResolvedValue({
      profile: { id: "profile-1", name: DEFAULT_TRADING_PROFILE.name },
      version: {
        id: "version-2",
        version: 2,
        status: "DRAFT",
        createdAt: new Date("2026-09-04T13:00:00.000Z"),
        activatedAt: null,
        archivedAt: null,
      },
      snapshot: { ...DEFAULT_TRADING_PROFILE, profileVersionId: "version-2" },
    });

    const res = await GET(makeRequest("version-2"), makeRouteContext("version-2"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(getVersionMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      versionId: "version-2",
    });
    expect(body.account).toEqual({ id: "acct-1", mode: "SANDBOX" });
    expect(body.version).toMatchObject({ id: "version-2", number: 2, status: "DRAFT" });
    expect(body.profile.profileVersionId).toBe("version-2");
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(makeRequest("version-2"), makeRouteContext("version-2"));

    expect(res.status).toBe(401);
    expect(getVersionMock).not.toHaveBeenCalled();
  });

  it("returns 404 when no trading account can be resolved", async () => {
    resolveAccountMock.mockResolvedValue(null);

    const res = await GET(makeRequest("version-2"), makeRouteContext("version-2"));

    expect(res.status).toBe(404);
    expect(getVersionMock).not.toHaveBeenCalled();
  });

  it("returns 403 when the active token cannot read the account mode", async () => {
    canAccessAccountModeMock.mockReturnValue(false);

    const res = await GET(makeRequest("version-2"), makeRouteContext("version-2"));

    expect(res.status).toBe(403);
    expect(getVersionMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the version does not belong to the resolved account", async () => {
    getVersionMock.mockResolvedValue(null);

    const res = await GET(makeRequest("missing"), makeRouteContext("missing"));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Trading profile version not found" });
  });
});
