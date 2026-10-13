import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2, TradingProfileSnapshotV2Schema } from "@/lib/trading-engine/trading-profile";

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
}));

import { canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { activateTradingProfileVersion } from "@/lib/trading-engine/trading-profile-repository";
import { POST } from "../route";
import { TradingProfileIdentityError } from "@/lib/trading-engine/trading-profile-identity";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const activateMock = activateTradingProfileVersion as ReturnType<typeof vi.fn>;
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
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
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

  it("returns all v2 fields and the stored identity after activation", async () => {
    const snapshot = { ...DEFAULT_TRADING_PROFILE_V2, profileId: "profile-1", profileVersionId: "version-2" };
    activateMock.mockResolvedValueOnce({
      snapshot,
      version: { id: "version-2", version: 2, status: "ACTIVE", createdAt: new Date("2026-09-04T12:00:00.000Z"), activatedAt: new Date("2026-09-04T12:05:00.000Z") },
    });
    const res = await POST(makeRequest({ versionId: "version-2" }));
    expect(res.status).toBe(200);
    expect((await res.json()).profile).toEqual(snapshot);
  });

  it("returns 422 for malformed stored v2", async () => {
    const parsed = TradingProfileSnapshotV2Schema.safeParse({ ...DEFAULT_TRADING_PROFILE_V2, risk: {} });
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error("Expected invalid fixture");
    activateMock.mockRejectedValueOnce(parsed.error);
    const res = await POST(makeRequest({ versionId: "version-2" }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("Validation failed");
  });

  it("returns 422 for a stored row/config schema mismatch", async () => {
    activateMock.mockRejectedValueOnce(new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["schemaVersion"], message: "Profile snapshot schemaVersion does not match version.schemaVersion." }]));
    const res = await POST(makeRequest({ versionId: "version-2" }));
    expect(res.status).toBe(422);
    expect((await res.json()).details.fieldErrors.schemaVersion).toEqual(["Profile snapshot schemaVersion does not match version.schemaVersion."]);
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

  it("returns 422 for a contradictory stored profile identity", async () => {
    activateMock.mockRejectedValueOnce(new TradingProfileIdentityError("Profile snapshot profileVersionId does not match version.id."));

    const res = await POST(makeRequest({ versionId: "version-2" }));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "Validation failed", details: "Profile snapshot profileVersionId does not match version.id." });
  });

  it("does not disguise unrelated repository errors as identity validation failures", async () => {
    activateMock.mockRejectedValueOnce(new Error("Database unavailable"));
    await expect(POST(makeRequest({ versionId: "version-2" }))).rejects.toThrow("Database unavailable");
  });

  it("returns 404 when the version does not belong to the resolved account", async () => {
    activateMock.mockResolvedValue(null);

    const res = await POST(makeRequest({ versionId: "missing" }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Trading profile version not found" });
  });
});
