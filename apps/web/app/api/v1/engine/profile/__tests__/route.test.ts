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
  canAccessEngineAdministration: vi.fn(() => true),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getEditableTradingProfile: vi.fn(),
  createDraftTradingProfileVersion: vi.fn(),
}));

import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import {
  createDraftTradingProfileVersion,
  getEditableTradingProfile,
} from "@/lib/trading-engine/trading-profile-repository";
import { GET, PUT } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessAccountModeMock = canAccessAccountMode as ReturnType<typeof vi.fn>;
const canAccessEngineAdminMock = canAccessEngineAdministration as ReturnType<typeof vi.fn>;
const getEditableProfileMock = getEditableTradingProfile as ReturnType<typeof vi.fn>;
const createDraftMock = createDraftTradingProfileVersion as ReturnType<typeof vi.fn>;

const auth = { userId: "user-1", accountId: null, scopes: ["sandbox:read", "sandbox:write"], mode: "session" };
const account = { id: "acct-1", mode: "SANDBOX" };
const version = {
  id: "version-1",
  version: 1,
  status: "ACTIVE",
  createdAt: new Date("2026-09-04T12:00:00.000Z"),
  activatedAt: new Date("2026-09-04T12:00:00.000Z"),
};
const profileRecord = {
  profile: { id: "profile-1", name: DEFAULT_TRADING_PROFILE.name },
  version,
  snapshot: DEFAULT_TRADING_PROFILE,
};

function makeRequest(body?: unknown): Request {
  return new Request("http://localhost/api/v1/engine/profile", {
    method: body === undefined ? "GET" : "PUT",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("/api/v1/engine/profile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue(auth);
    resolveAccountMock.mockResolvedValue(account);
    canAccessAccountModeMock.mockReturnValue(true);
    canAccessEngineAdminMock.mockReturnValue(true);
    getEditableProfileMock.mockResolvedValue(profileRecord);
    createDraftMock.mockResolvedValue({
      ...profileRecord,
      version: { ...version, id: "version-2", version: 2, status: "DRAFT", activatedAt: null },
      snapshot: { ...DEFAULT_TRADING_PROFILE, profileVersionId: "version-2" },
    });
  });

  describe("GET", () => {
    it("returns 401 when unauthenticated", async () => {
      authMock.mockResolvedValue(null);

      const res = await GET(makeRequest());

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
    });

    it("returns 404 when no trading account can be resolved", async () => {
      resolveAccountMock.mockResolvedValue(null);

      const res = await GET(makeRequest());

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Trading account not found" });
    });

    it("returns the active account and editable trading profile", async () => {
      const res = await GET(makeRequest());
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(getEditableProfileMock).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-1", actorId: "user-1" });
      expect(body.account).toEqual({ id: "acct-1", mode: "SANDBOX" });
      expect(body.profile.profileVersionId).toBe(DEFAULT_TRADING_PROFILE.profileVersionId);
      expect(body.version).toMatchObject({ id: "version-1", number: 1, status: "ACTIVE" });
    });

    it("returns a saved draft profile on reload before activation", async () => {
      getEditableProfileMock.mockResolvedValue({
        ...profileRecord,
        version: { ...version, id: "version-2", version: 2, status: "DRAFT", activatedAt: null },
        snapshot: {
          ...DEFAULT_TRADING_PROFILE,
          profileVersionId: "version-2",
          quality: { ...DEFAULT_TRADING_PROFILE.quality, minRewardRisk: 1 },
        },
      });

      const res = await GET(makeRequest());
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.version).toMatchObject({ id: "version-2", number: 2, status: "DRAFT" });
      expect(body.profile.quality.minRewardRisk).toBe(1);
    });

    it("returns 403 when auth scopes cannot read the account mode", async () => {
      canAccessAccountModeMock.mockReturnValue(false);

      const res = await GET(makeRequest());

      expect(res.status).toBe(403);
    });
  });

  describe("PUT", () => {
    it("creates a draft profile version from a valid profile", async () => {
      const editedProfile = {
        ...DEFAULT_TRADING_PROFILE,
        mandate: { ...DEFAULT_TRADING_PROFILE.mandate, minAdv20Shares: 500_000 },
      };

      const res = await PUT(makeRequest({ profile: editedProfile }));
      const body = await res.json();

      expect(res.status).toBe(201);
      expect(createDraftMock).toHaveBeenCalledWith({
        userId: "user-1",
        accountId: "acct-1",
        actorId: "user-1",
        snapshot: editedProfile,
      });
      expect(body.version.status).toBe("DRAFT");
    });

    it("returns 403 when an ordinary API key attempts engine administration", async () => {
      authMock.mockResolvedValue({ userId: "user-1", accountId: "acct-1", scopes: ["sandbox:write"], mode: "api_key" });
      canAccessEngineAdminMock.mockReturnValue(false);

      const res = await PUT(makeRequest({ profile: DEFAULT_TRADING_PROFILE }));

      expect(res.status).toBe(403);
      expect(resolveAccountMock).not.toHaveBeenCalled();
      expect(createDraftMock).not.toHaveBeenCalled();
    });

    it("returns 422 for invalid profile values", async () => {
      const res = await PUT(makeRequest({
        profile: {
          ...DEFAULT_TRADING_PROFILE,
          mandate: { ...DEFAULT_TRADING_PROFILE.mandate, minPriceCad: 30, maxPriceCad: 3 },
        },
      }));

      expect(res.status).toBe(422);
      expect(createDraftMock).not.toHaveBeenCalled();
    });
  });
});
