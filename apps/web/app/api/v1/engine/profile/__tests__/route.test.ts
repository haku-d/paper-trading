import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";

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

  it("rejects a contradictory imported version envelope before saving a draft", async () => {
    const res = await PUT(makeRequest({
      profile: DEFAULT_TRADING_PROFILE,
      version: { id: "different-version" },
    }));

    expect(res.status).toBe(422);
    expect((await res.json()).details).toMatch(/profileVersionId.*version.id/);
    expect(createDraftMock).not.toHaveBeenCalled();
  });

  it("accepts a coherent exported envelope without treating its status as activation", async () => {
    const res = await PUT(makeRequest({
      profile: DEFAULT_TRADING_PROFILE,
      version: { id: DEFAULT_TRADING_PROFILE.profileVersionId, status: "ACTIVE" },
    }));

    expect(res.status).toBe(201);
    expect((await res.json()).version.status).toBe("DRAFT");
    expect(createDraftMock).toHaveBeenCalled();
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
    it("saves and returns v2 without stripping its tag or fields", async () => {
      const editedProfile = {
        ...DEFAULT_TRADING_PROFILE_V2,
        risk: { ...DEFAULT_TRADING_PROFILE_V2.risk, absoluteRiskPerTradeCad: 25 },
      };
      const savedProfile = { ...editedProfile, profileId: "profile-1", profileVersionId: "version-2" };
      createDraftMock.mockResolvedValueOnce({
        ...profileRecord,
        version: { ...version, id: "version-2", version: 2, status: "DRAFT", activatedAt: null },
        snapshot: savedProfile,
      });
      const res = await PUT(makeRequest({ profile: editedProfile, version: { id: editedProfile.profileVersionId } }));
      expect(res.status).toBe(201);
      expect(createDraftMock).toHaveBeenCalledWith({ userId: "user-1", accountId: "acct-1", actorId: "user-1", snapshot: editedProfile });
      expect((await res.json()).profile).toEqual(savedProfile);
    });

    it.each([
      { ...DEFAULT_TRADING_PROFILE_V2, risk: { ...DEFAULT_TRADING_PROFILE_V2.risk, absoluteRiskPerTradeCad: undefined } },
      { ...DEFAULT_TRADING_PROFILE_V2, scanners: { ...DEFAULT_TRADING_PROFILE_V2.scanners, regime: undefined } },
      { ...DEFAULT_TRADING_PROFILE_V2, quality: { ...DEFAULT_TRADING_PROFILE_V2.quality, minScoreSupportive: 99, minScoreNeutral: 80 } },
      { ...DEFAULT_TRADING_PROFILE_V2, schemaVersion: "trading-profile.v3" },
      { ...DEFAULT_TRADING_PROFILE_V2, schemaVersion: undefined },
    ])("returns 422 for malformed v2 or unsupported schemas without saving: %j", async (profile) => {
      const res = await PUT(makeRequest({ profile }));
      expect(res.status).toBe(422);
      expect((await res.json()).error).toBe("Validation failed");
      expect(createDraftMock).not.toHaveBeenCalled();
    });

    it("keeps the v2 exported-envelope identity check", async () => {
      const res = await PUT(makeRequest({ profile: DEFAULT_TRADING_PROFILE_V2, version: { id: "wrong-version" } }));
      expect(res.status).toBe(422);
      expect(createDraftMock).not.toHaveBeenCalled();
    });

    it("maps repository schema validation failures to 422", async () => {
      createDraftMock.mockRejectedValueOnce(new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["schemaVersion"], message: "Schema mismatch" }]));
      const res = await PUT(makeRequest({ profile: DEFAULT_TRADING_PROFILE_V2 }));
      expect(res.status).toBe(422);
      expect((await res.json()).details.fieldErrors.schemaVersion).toEqual(["Schema mismatch"]);
    });

    it("does not disguise unrelated repository failures as validation errors", async () => {
      createDraftMock.mockRejectedValueOnce(new Error("Database unavailable"));
      await expect(PUT(makeRequest({ profile: DEFAULT_TRADING_PROFILE_V2 }))).rejects.toThrow("Database unavailable");
    });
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
