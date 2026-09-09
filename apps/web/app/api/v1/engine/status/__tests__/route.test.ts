import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/dashboard", () => ({
  getEngineDashboardStatus: vi.fn(),
  getEngineFunnel: vi.fn(),
  listEngineKillSwitches: vi.fn(),
  getEngineStrategyMetrics: vi.fn(),
}));

import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { getEngineDashboardStatus, getEngineFunnel, getEngineStrategyMetrics, listEngineKillSwitches } from "@/lib/trading-engine/dashboard";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessAccountModeMock = canAccessAccountMode as ReturnType<typeof vi.fn>;
const statusMock = getEngineDashboardStatus as ReturnType<typeof vi.fn>;
const funnelMock = getEngineFunnel as ReturnType<typeof vi.fn>;
const killSwitchesMock = listEngineKillSwitches as ReturnType<typeof vi.fn>;
const metricsMock = getEngineStrategyMetrics as ReturnType<typeof vi.fn>;

function request() {
  return new Request("http://localhost/api/v1/engine/status");
}

describe("GET /api/v1/engine/status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    canAccessAccountModeMock.mockReturnValue(true);
    statusMock.mockResolvedValue({ account: { id: "acct-1", mode: "SANDBOX" }, health: { status: "IDLE" }, risk: {} });
    funnelMock.mockResolvedValue({ qualityPassed: 2 });
    killSwitchesMock.mockResolvedValue([]);
    metricsMock.mockResolvedValue({ closedTrades: 5, expectancy: "10.0000", profitFactor: "1.5000", totalPnl: "50.0000" });
  });

  it("returns account-scoped engine status, funnel, and kill switches", async () => {
    const res = await GET(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(statusMock).toHaveBeenCalledWith({ account: { id: "acct-1", mode: "SANDBOX" } });
    expect(funnelMock).toHaveBeenCalledWith({ accountId: "acct-1" });
    expect(metricsMock).toHaveBeenCalledWith({ accountId: "acct-1" });
    expect(body).toMatchObject({
      account: { id: "acct-1" },
      health: { status: "IDLE" },
      funnel: { qualityPassed: 2 },
      killSwitches: [],
      metrics: { closedTrades: 5, expectancy: "10.0000", profitFactor: "1.5000", totalPnl: "50.0000" },
    });
  });

  it("returns 401/404/403 at auth boundaries", async () => {
    authMock.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(401);

    authMock.mockResolvedValueOnce({ userId: "user-1", scopes: [], mode: "session" });
    resolveAccountMock.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(404);

    authMock.mockResolvedValueOnce({ userId: "user-1", scopes: [], mode: "session" });
    resolveAccountMock.mockResolvedValueOnce({ id: "acct-1", mode: "SANDBOX" });
    canAccessAccountModeMock.mockReturnValueOnce(false);
    expect((await GET(request())).status).toBe(403);
  });
});
