import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/dashboard", () => ({ listEngineDecisions: vi.fn() }));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { listEngineDecisions } from "@/lib/trading-engine/dashboard";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const listDecisionsMock = listEngineDecisions as ReturnType<typeof vi.fn>;

describe("GET /api/v1/engine/decisions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    listDecisionsMock.mockResolvedValue({ data: [], pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 } });
  });

  it("returns paginated decision-inspector rows with filters", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/decisions?outcome=PASS&symbol=shop.to"));

    expect(res.status).toBe(200);
    expect(listDecisionsMock).toHaveBeenCalledWith({ accountId: "acct-1", page: 1, pageSize: 20, outcome: "PASS", symbol: "shop.to" });
  });

  it("validates decision outcome", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/decisions?outcome=MAYBE"));
    expect(res.status).toBe(422);
  });
});
