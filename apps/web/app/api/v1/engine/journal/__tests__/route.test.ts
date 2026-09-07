import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({ canAccessAccountMode: vi.fn(() => true) }));
vi.mock("@/lib/trading-engine/dashboard", () => ({ listEngineJournal: vi.fn() }));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { listEngineJournal } from "@/lib/trading-engine/dashboard";
import { GET } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const listJournalMock = listEngineJournal as ReturnType<typeof vi.fn>;

describe("GET /api/v1/engine/journal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    listJournalMock.mockResolvedValue({ data: [], pagination: { page: 2, pageSize: 5, totalItems: 0, totalPages: 0 } });
  });

  it("returns paginated account-scoped journal entries with filters", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/journal?page=2&pageSize=5&eventType=TRADE_COMPLETED&symbol=shop.to"));

    expect(res.status).toBe(200);
    expect(listJournalMock).toHaveBeenCalledWith({ accountId: "acct-1", page: 2, pageSize: 5, eventType: "TRADE_COMPLETED", symbol: "shop.to" });
  });

  it("validates pagination", async () => {
    const res = await GET(new Request("http://localhost/api/v1/engine/journal?pageSize=500"));
    expect(res.status).toBe(422);
  });
});
