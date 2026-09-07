import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/lib/auth/resolve-account", () => ({ resolveAccount: vi.fn() }));
vi.mock("@/lib/auth/account-access", () => ({
  canAccessAccountMode: vi.fn(() => true),
  canAccessEngineAdministration: vi.fn(() => true),
}));
vi.mock("@/lib/trading-engine/promotion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trading-engine/promotion")>();
  return {
    ...actual,
    persistPromotionReport: vi.fn(),
  };
});

import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { persistPromotionReport, PROMOTION_REASON_CODES } from "@/lib/trading-engine/promotion";
import { POST } from "../route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const canAccessAccountModeMock = canAccessAccountMode as ReturnType<typeof vi.fn>;
const canAccessEngineAdminMock = canAccessEngineAdministration as ReturnType<typeof vi.fn>;
const persistPromotionReportMock = persistPromotionReport as ReturnType<typeof vi.fn>;

const passingEvidence = {
  profileVersionId: "profile-version-1",
  strategyVersionId: "strategy-version-1",
  replayGatePassed: true,
  liveShadowSessions: 10,
  paperAdvisoryGatePassed: true,
  autonomousPaperApproved: true,
  paperSessions: 30,
  closedPaperTrades: 100,
  outOfSampleExpectancy: "0.25",
  profitFactor: "1.21",
  maxDrawdownPct: 4,
  maxDrawdownPolicyPct: 5,
  unresolvedIncidentCount: 0,
  humanSignedBy: "Operator One",
  humanSignedAt: "2026-09-06T21:30:00.000Z",
  evidenceUri: "docs/promotion/evidence/session-bundle.md",
};

function json(body: unknown) {
  return new Request("http://localhost/api/v1/engine/promotions/evaluate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/engine/promotions/evaluate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", scopes: ["sandbox:write", "engine:admin"], mode: "api_key" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    canAccessAccountModeMock.mockReturnValue(true);
    canAccessEngineAdminMock.mockReturnValue(true);
    persistPromotionReportMock.mockResolvedValue({ id: "journal-1" });
  });

  it("evaluates promotion evidence and returns an approved report without persisting by default", async () => {
    const res = await POST(json({ evidence: passingEvidence }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.result.outcome).toBe("APPROVED");
    expect(body.result.reasonCodes).toEqual([]);
    expect(body.reportMarkdown).toContain("# Autonomous Paper Promotion Report");
    expect(body.reportMarkdown).toContain("Outcome: APPROVED");
    expect(body.persisted).toBeNull();
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });

  it("returns blocked promotion reasons when operational evidence is insufficient", async () => {
    const res = await POST(json({
      evidence: {
        ...passingEvidence,
        liveShadowSessions: 9,
        autonomousPaperApproved: false,
        unresolvedIncidentCount: 1,
      },
    }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.result.outcome).toBe("BLOCKED");
    expect(body.result.reasonCodes).toEqual(expect.arrayContaining([
      PROMOTION_REASON_CODES.liveShadowSessionsInsufficient,
      PROMOTION_REASON_CODES.autonomousPaperApprovalMissing,
      PROMOTION_REASON_CODES.unresolvedIncidentsPresent,
    ]));
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });

  it("persists the rendered promotion report only when requested", async () => {
    const res = await POST(json({ evidence: passingEvidence, persist: true }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.persisted).toEqual({ id: "journal-1" });
    expect(persistPromotionReportMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "acct-1",
      evidence: passingEvidence,
      result: expect.objectContaining({ outcome: "APPROVED" }),
      reportMarkdown: expect.stringContaining("Outcome: APPROVED"),
      occurredAt: expect.any(Date),
    }));
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(json({ evidence: passingEvidence }));

    expect(res.status).toBe(401);
    expect(resolveAccountMock).not.toHaveBeenCalled();
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });

  it("returns 403 for non-admin callers before account resolution", async () => {
    canAccessEngineAdminMock.mockReturnValue(false);

    const res = await POST(json({ evidence: passingEvidence }));

    expect(res.status).toBe(403);
    expect(resolveAccountMock).not.toHaveBeenCalled();
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the trading account cannot be resolved", async () => {
    resolveAccountMock.mockResolvedValue(null);

    const res = await POST(json({ evidence: passingEvidence }));

    expect(res.status).toBe(404);
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });

  it("checks account write access and returns 403 when denied", async () => {
    canAccessAccountModeMock.mockReturnValue(false);

    const res = await POST(json({ evidence: passingEvidence }));

    expect(res.status).toBe(403);
    expect(canAccessAccountModeMock).toHaveBeenCalledWith(
      { userId: "user-1", scopes: ["sandbox:write", "engine:admin"], mode: "api_key" },
      "SANDBOX",
      "write",
    );
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid JSON", async () => {
    const res = await POST(new Request("http://localhost/api/v1/engine/promotions/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    }));

    expect(res.status).toBe(400);
  });

  it("returns 422 for malformed promotion evidence", async () => {
    const res = await POST(json({
      evidence: {
        ...passingEvidence,
        liveShadowSessions: -1,
        outOfSampleExpectancy: "not-a-decimal",
      },
    }));

    expect(res.status).toBe(422);
    expect(persistPromotionReportMock).not.toHaveBeenCalled();
  });
});
