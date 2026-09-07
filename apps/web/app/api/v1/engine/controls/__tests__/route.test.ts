import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true), canAccessEngineAdministration: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/dashboard", () => ({ pauseEngineForAccount: vi.fn(), resumeEngineForAccount: vi.fn() }));

import { canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { pauseEngineForAccount, resumeEngineForAccount } from "@/lib/trading-engine/dashboard";
import { POST } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessEngineAdminMock = canAccessEngineAdministration as ReturnType<typeof vi.fn>;
const pauseMock = pauseEngineForAccount as ReturnType<typeof vi.fn>;
const resumeMock = resumeEngineForAccount as ReturnType<typeof vi.fn>;

function json(body: unknown) {
  return new Request("http://localhost/api/v1/engine/controls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/engine/controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:write", "engine:admin"], mode: "api_key" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    canAccessEngineAdminMock.mockReturnValue(true);
    pauseMock.mockResolvedValue({ id: "kill-1", reasonCode: "ENGINE_ACCOUNT_PAUSED" });
    resumeMock.mockResolvedValue({ count: 1 });
  });

  it("pauses account entries through an audited kill switch", async () => {
    const res = await POST(json({ action: "PAUSE", reason: "Operator requested halt" }));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(pauseMock).toHaveBeenCalledWith({ accountId: "acct-1", actorId: "user-1", reason: "Operator requested halt", reasonCode: "ENGINE_ACCOUNT_PAUSED" });
    expect(body.killSwitch).toEqual({ id: "kill-1", reasonCode: "ENGINE_ACCOUNT_PAUSED" });
  });

  it("records emergency stop as a distinct audited kill switch", async () => {
    pauseMock.mockResolvedValueOnce({ id: "kill-2", reasonCode: "ENGINE_EMERGENCY_STOP" });

    const res = await POST(json({ action: "EMERGENCY_STOP", reason: "Unprotected position detected" }));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(pauseMock).toHaveBeenCalledWith({
      accountId: "acct-1",
      actorId: "user-1",
      reason: "Unprotected position detected",
      reasonCode: "ENGINE_EMERGENCY_STOP",
    });
    expect(body.action).toBe("EMERGENCY_STOP");
  });

  it("resumes account entries by clearing active account switches", async () => {
    const res = await POST(json({ action: "RESUME" }));

    expect(res.status).toBe(200);
    expect(resumeMock).toHaveBeenCalledWith({ accountId: "acct-1", actorId: "user-1" });
  });

  it("denies ordinary API keys without engine admin", async () => {
    canAccessEngineAdminMock.mockReturnValue(false);
    const res = await POST(json({ action: "RESUME" }));

    expect(res.status).toBe(403);
    expect(resolveAccountMock).not.toHaveBeenCalled();
  });

  it("validates control actions", async () => {
    const res = await POST(json({ action: "PAUSE", reason: "no" }));
    expect(res.status).toBe(422);
  });
});
