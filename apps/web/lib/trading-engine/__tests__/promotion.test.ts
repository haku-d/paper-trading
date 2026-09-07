import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    engineJournalEntry: { upsert: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  evaluatePromotionEvidence,
  persistPromotionReport,
  renderPromotionReport,
  type PromotionEvidence,
} from "@/lib/trading-engine/promotion";

const prismaMock = prisma as unknown as {
  engineJournalEntry: { upsert: ReturnType<typeof vi.fn> };
};

const approvedEvidence: PromotionEvidence = {
  profileVersionId: "profile-v1",
  strategyVersionId: "strategy-v1",
  replayGatePassed: true,
  liveShadowSessions: 10,
  paperAdvisoryGatePassed: true,
  autonomousPaperApproved: true,
  paperSessions: 30,
  closedPaperTrades: 100,
  outOfSampleExpectancy: "1.2500",
  profitFactor: "1.2100",
  maxDrawdownPct: 4.5,
  maxDrawdownPolicyPct: 5,
  unresolvedIncidentCount: 0,
  humanSignedBy: "tdang",
  humanSignedAt: "2026-09-08T20:00:00.000Z",
  evidenceUri: "apps/web/docs/promotion/strategy-v1.md",
};

describe("staged promotion gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.engineJournalEntry.upsert.mockResolvedValue({ id: "journal-1" });
  });

  it("approves only when every staged promotion requirement has evidence", () => {
    const result = evaluatePromotionEvidence(approvedEvidence);

    expect(result.outcome).toBe("APPROVED");
    expect(result.reasonCodes).toEqual([]);
    expect(result.gates.every((gate) => gate.passed)).toBe(true);
  });

  it("blocks promotion when live-shadow, paper, performance, incident, or signature evidence is missing", () => {
    const result = evaluatePromotionEvidence({
      ...approvedEvidence,
      replayGatePassed: false,
      liveShadowSessions: 9,
      paperAdvisoryGatePassed: false,
      autonomousPaperApproved: false,
      paperSessions: 29,
      closedPaperTrades: 99,
      outOfSampleExpectancy: "0.0000",
      profitFactor: "1.2000",
      maxDrawdownPct: 5.1,
      unresolvedIncidentCount: 1,
      humanSignedBy: null,
      humanSignedAt: null,
    });

    expect(result.outcome).toBe("BLOCKED");
    expect(result.reasonCodes).toEqual([
      "PROMOTION_REPLAY_GATE_MISSING",
      "PROMOTION_LIVE_SHADOW_SESSIONS_INSUFFICIENT",
      "PROMOTION_PAPER_ADVISORY_GATE_MISSING",
      "PROMOTION_AUTONOMOUS_PAPER_APPROVAL_MISSING",
      "PROMOTION_PAPER_SESSIONS_INSUFFICIENT",
      "PROMOTION_CLOSED_PAPER_TRADES_INSUFFICIENT",
      "PROMOTION_EXPECTANCY_NON_POSITIVE",
      "PROMOTION_PROFIT_FACTOR_TOO_LOW",
      "PROMOTION_DRAWDOWN_OUTSIDE_POLICY",
      "PROMOTION_UNRESOLVED_INCIDENTS_PRESENT",
      "PROMOTION_HUMAN_SIGNATURE_MISSING",
    ]);
  });

  it("fails closed on malformed evidence", () => {
    expect(evaluatePromotionEvidence({ strategyVersionId: "strategy-v1" })).toEqual({
      outcome: "BLOCKED",
      reasonCodes: ["PROMOTION_EVIDENCE_INVALID"],
      gates: [{ code: "PROMOTION_EVIDENCE_INVALID", passed: false, measured: null, required: "valid PromotionEvidenceSchema" }],
    });
  });

  it("renders an auditable human-readable promotion report", () => {
    const result = evaluatePromotionEvidence(approvedEvidence);
    const report = renderPromotionReport({ evidence: approvedEvidence, result, generatedAt: "2026-09-08T21:00:00.000Z" });

    expect(report).toContain("# Autonomous Paper Promotion Report");
    expect(report).toContain("Outcome: APPROVED");
    expect(report).toContain("| PROMOTION_REPLAY_GATE_MISSING | yes | true | true |");
    expect(report).toContain("Autonomous live trading remains explicitly deferred");
  });

  it("persists the signed promotion report as an idempotent engine journal record", async () => {
    const result = evaluatePromotionEvidence(approvedEvidence);
    const reportMarkdown = renderPromotionReport({ evidence: approvedEvidence, result, generatedAt: "2026-09-08T21:00:00.000Z" });

    await expect(persistPromotionReport({
      userId: "user-1",
      accountId: "acct-1",
      evidence: approvedEvidence,
      result,
      reportMarkdown,
      occurredAt: new Date("2026-09-08T21:00:00.000Z"),
    })).resolves.toEqual({ id: "journal-1" });

    expect(prismaMock.engineJournalEntry.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { idempotencyKey: "promotion-report:strategy-v1:profile-v1" },
      create: expect.objectContaining({
        eventType: "TRADE_PLANNED",
        reasonCodes: [],
        payload: expect.objectContaining({
          promotion: expect.objectContaining({ outcome: "APPROVED", reportMarkdown }),
        }),
      }),
      update: {},
    }));
  });
});
