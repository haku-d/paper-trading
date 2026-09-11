import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/today-trades", () => ({ listTodayEngineTrades: vi.fn() }));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { listTodayEngineTrades } from "@/lib/trading-engine/today-trades";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const listTodayTradesMock = listTodayEngineTrades as ReturnType<typeof vi.fn>;

describe("GET /api/v1/engine/trades/today", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    listTodayTradesMock.mockResolvedValue({ trades: [], summary: { total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0.0000" } });
  });

  it("returns today's trades and summary for the resolved account", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/trades/today"));

    expect(res.status).toBe(200);
    expect(listTodayTradesMock).toHaveBeenCalledWith({ accountId: "acct-1" });
    const body = await res.json();
    expect(body.trades).toEqual([]);
    expect(body.summary.total).toBe(0);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/engine/trades/today"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when no account is resolved", async () => {
    resolveAccountMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/engine/trades/today"));
    expect(res.status).toBe(404);
  });

  it("returns 403 when the caller cannot read the account mode", async () => {
    const { canAccessAccountMode } = await import("@/lib/auth/account-access");
    (canAccessAccountMode as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    const res = await GET(new Request("http://localhost/api/v1/engine/trades/today"));
    expect(res.status).toBe(403);
  });
});