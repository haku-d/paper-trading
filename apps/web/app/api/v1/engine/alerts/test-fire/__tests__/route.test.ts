import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true), canAccessEngineAdministration: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/observability", () => ({ createTelemetryContext: vi.fn(() => ({ correlationId: "corr-1", causationId: null })) }));
vi.mock("@/lib/trading-engine/reconciliation", () => ({ testFireEngineAlerts: vi.fn() }));

import { canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { createTelemetryContext } from "@/lib/trading-engine/observability";
import { testFireEngineAlerts } from "@/lib/trading-engine/reconciliation";
import { POST } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessEngineAdminMock = canAccessEngineAdministration as ReturnType<typeof vi.fn>;
const contextMock = createTelemetryContext as ReturnType<typeof vi.fn>;
const testFireMock = testFireEngineAlerts as ReturnType<typeof vi.fn>;

describe("POST /api/v1/engine/alerts/test-fire", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:write", "engine:admin"], mode: "api_key" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    canAccessEngineAdminMock.mockReturnValue(true);
    testFireMock.mockResolvedValue({ alertsPublished: 1, telemetry: { correlationId: "corr-1" } });
  });

  it("test-fires engine alerts with propagated correlation id", async () => {
    const req = new Request("http://localhost/api/v1/engine/alerts/test-fire", {
      method: "POST",
      headers: { "x-correlation-id": "corr-1" },
    });

    const res = await POST(req);

    expect(res.status).toBe(202);
    expect(contextMock).toHaveBeenCalledWith({ correlationId: "corr-1" });
    expect(testFireMock).toHaveBeenCalledWith({ accountId: "acct-1", correlationId: "corr-1" });
  });

  it("denies non-admin API keys", async () => {
    canAccessEngineAdminMock.mockReturnValue(false);

    const res = await POST(new Request("http://localhost/api/v1/engine/alerts/test-fire", { method: "POST" }));

    expect(res.status).toBe(403);
    expect(resolveAccountMock).not.toHaveBeenCalled();
    expect(testFireMock).not.toHaveBeenCalled();
  });
});
