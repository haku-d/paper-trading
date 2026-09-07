import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/dashboard", () => ({ listEngineTrades: vi.fn() }));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { listEngineTrades } from "@/lib/trading-engine/dashboard";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const listTradesMock = listEngineTrades as ReturnType<typeof vi.fn>;

describe("GET /api/v1/engine/trades", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    listTradesMock.mockResolvedValue({ data: [], pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 } });
  });

  it("returns paginated active trades", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/trades?status=OPEN"));

    expect(res.status).toBe(200);
    expect(listTradesMock).toHaveBeenCalledWith({ accountId: "acct-1", page: 1, pageSize: 20, status: "OPEN" });
  });

  it("validates trade status", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/trades?status=BROKEN"));
    expect(res.status).toBe(422);
  });
});
