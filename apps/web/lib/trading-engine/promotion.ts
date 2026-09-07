import { z } from "zod";
import { prisma } from "@/lib/db";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");

export const PromotionEvidenceSchema = z.object({
  profileVersionId: z.string().min(1),
  strategyVersionId: z.string().min(1),
  replayGatePassed: z.boolean(),
  liveShadowSessions: z.number().int().nonnegative(),
  paperAdvisoryGatePassed: z.boolean(),
  autonomousPaperApproved: z.boolean(),
  paperSessions: z.number().int().nonnegative(),
  closedPaperTrades: z.number().int().nonnegative(),
  outOfSampleExpectancy: decimalString,
  profitFactor: decimalString,
  maxDrawdownPct: z.number().finite().nonnegative(),
  maxDrawdownPolicyPct: z.number().finite().nonnegative(),
  unresolvedIncidentCount: z.number().int().nonnegative(),
  humanSignedBy: z.string().min(1).nullable(),
  humanSignedAt: z.string().datetime().nullable(),
  evidenceUri: z.string().min(1).optional(),
}).strict();

export type PromotionEvidence = z.infer<typeof PromotionEvidenceSchema>;

export type PromotionGateResult = {
  outcome: "APPROVED" | "BLOCKED";
  reasonCodes: string[];
  gates: Array<{ code: string; passed: boolean; measured: string | number | boolean | null; required: string | number | boolean }>;
};

export const PROMOTION_REASON_CODES = {
  replayGateMissing: "PROMOTION_REPLAY_GATE_MISSING",
  liveShadowSessionsInsufficient: "PROMOTION_LIVE_SHADOW_SESSIONS_INSUFFICIENT",
  paperAdvisoryGateMissing: "PROMOTION_PAPER_ADVISORY_GATE_MISSING",
  autonomousPaperApprovalMissing: "PROMOTION_AUTONOMOUS_PAPER_APPROVAL_MISSING",
  paperSessionsInsufficient: "PROMOTION_PAPER_SESSIONS_INSUFFICIENT",
  closedPaperTradesInsufficient: "PROMOTION_CLOSED_PAPER_TRADES_INSUFFICIENT",
  expectancyNonPositive: "PROMOTION_EXPECTANCY_NON_POSITIVE",
  profitFactorTooLow: "PROMOTION_PROFIT_FACTOR_TOO_LOW",
  drawdownOutsidePolicy: "PROMOTION_DRAWDOWN_OUTSIDE_POLICY",
  unresolvedIncidentsPresent: "PROMOTION_UNRESOLVED_INCIDENTS_PRESENT",
  humanSignatureMissing: "PROMOTION_HUMAN_SIGNATURE_MISSING",
  evidenceInvalid: "PROMOTION_EVIDENCE_INVALID",
} as const;

const MIN_LIVE_SHADOW_SESSIONS = 10;
const MIN_PAPER_SESSIONS = 30;
const MIN_CLOSED_PAPER_TRADES = 100;
const MIN_PROFIT_FACTOR = 1.2;

type PromotionPrisma = Omit<typeof prisma, "engineJournalEntry"> & {
  engineJournalEntry: {
    upsert(args: unknown): Promise<{ id: string }>;
  };
};

function db(): PromotionPrisma {
  return prisma as unknown as PromotionPrisma;
}

function numberValue(value: string): number {
  return Number(value);
}

function gate(code: string, passed: boolean, measured: string | number | boolean | null, required: string | number | boolean) {
  return { code, passed, measured, required };
}

export function evaluatePromotionEvidence(evidence: PromotionEvidence | unknown): PromotionGateResult {
  const parsed = PromotionEvidenceSchema.safeParse(evidence);
  if (!parsed.success) {
    return {
      outcome: "BLOCKED",
      reasonCodes: [PROMOTION_REASON_CODES.evidenceInvalid],
      gates: [gate(PROMOTION_REASON_CODES.evidenceInvalid, false, null, "valid PromotionEvidenceSchema")],
    };
  }

  const data = parsed.data;
  const gates = [
    gate(PROMOTION_REASON_CODES.replayGateMissing, data.replayGatePassed, data.replayGatePassed, true),
    gate(PROMOTION_REASON_CODES.liveShadowSessionsInsufficient, data.liveShadowSessions >= MIN_LIVE_SHADOW_SESSIONS, data.liveShadowSessions, MIN_LIVE_SHADOW_SESSIONS),
    gate(PROMOTION_REASON_CODES.paperAdvisoryGateMissing, data.paperAdvisoryGatePassed, data.paperAdvisoryGatePassed, true),
    gate(PROMOTION_REASON_CODES.autonomousPaperApprovalMissing, data.autonomousPaperApproved, data.autonomousPaperApproved, true),
    gate(PROMOTION_REASON_CODES.paperSessionsInsufficient, data.paperSessions >= MIN_PAPER_SESSIONS, data.paperSessions, MIN_PAPER_SESSIONS),
    gate(PROMOTION_REASON_CODES.closedPaperTradesInsufficient, data.closedPaperTrades >= MIN_CLOSED_PAPER_TRADES, data.closedPaperTrades, MIN_CLOSED_PAPER_TRADES),
    gate(PROMOTION_REASON_CODES.expectancyNonPositive, numberValue(data.outOfSampleExpectancy) > 0, data.outOfSampleExpectancy, "> 0 after costs"),
    gate(PROMOTION_REASON_CODES.profitFactorTooLow, numberValue(data.profitFactor) > MIN_PROFIT_FACTOR, data.profitFactor, `> ${MIN_PROFIT_FACTOR}`),
    gate(PROMOTION_REASON_CODES.drawdownOutsidePolicy, data.maxDrawdownPct <= data.maxDrawdownPolicyPct, data.maxDrawdownPct, `<= ${data.maxDrawdownPolicyPct}`),
    gate(PROMOTION_REASON_CODES.unresolvedIncidentsPresent, data.unresolvedIncidentCount === 0, data.unresolvedIncidentCount, 0),
    gate(PROMOTION_REASON_CODES.humanSignatureMissing, Boolean(data.humanSignedBy && data.humanSignedAt), data.humanSignedBy, "human signature"),
  ];
  const reasonCodes = gates.filter((item) => !item.passed).map((item) => item.code);
  return { outcome: reasonCodes.length === 0 ? "APPROVED" : "BLOCKED", reasonCodes, gates };
}

export function renderPromotionReport(input: {
  evidence: PromotionEvidence;
  result: PromotionGateResult;
  generatedAt: string;
}): string {
  const lines = [
    "# Autonomous Paper Promotion Report",
    "",
    `Generated at: ${input.generatedAt}`,
    `Profile version: ${input.evidence.profileVersionId}`,
    `Strategy version: ${input.evidence.strategyVersionId}`,
    `Outcome: ${input.result.outcome}`,
    "",
    "## Gate Results",
    "",
    "| Gate | Passed | Measured | Required |",
    "|---|---:|---:|---:|",
    ...input.result.gates.map((gateResult) => `| ${gateResult.code} | ${gateResult.passed ? "yes" : "no"} | ${gateResult.measured ?? "—"} | ${gateResult.required} |`),
    "",
    "## Evidence",
    "",
    `- Replay gate passed: ${input.evidence.replayGatePassed}`,
    `- Live-shadow sessions: ${input.evidence.liveShadowSessions}`,
    `- Paper-advisory gate passed: ${input.evidence.paperAdvisoryGatePassed}`,
    `- Autonomous-paper approved: ${input.evidence.autonomousPaperApproved}`,
    `- Paper sessions: ${input.evidence.paperSessions}`,
    `- Closed paper trades: ${input.evidence.closedPaperTrades}`,
    `- Out-of-sample expectancy: ${input.evidence.outOfSampleExpectancy}`,
    `- Profit factor: ${input.evidence.profitFactor}`,
    `- Max drawdown %: ${input.evidence.maxDrawdownPct}`,
    `- Max drawdown policy %: ${input.evidence.maxDrawdownPolicyPct}`,
    `- Unresolved incidents: ${input.evidence.unresolvedIncidentCount}`,
    `- Evidence URI: ${input.evidence.evidenceUri ?? "not supplied"}`,
    "",
    "## Human Approval",
    "",
    `Signed by: ${input.evidence.humanSignedBy ?? "MISSING"}`,
    `Signed at: ${input.evidence.humanSignedAt ?? "MISSING"}`,
    "",
    "## Safety Note",
    "",
    "Autonomous live trading remains explicitly deferred. This report only gates autonomous paper promotion unless a separate live-trading promotion process is implemented and approved.",
  ];
  return `${lines.join("\n")}\n`;
}

export async function persistPromotionReport(input: {
  userId: string;
  accountId: string;
  evidence: PromotionEvidence;
  result: PromotionGateResult;
  reportMarkdown: string;
  occurredAt?: Date;
}): Promise<{ id: string }> {
  const occurredAt = input.occurredAt ?? new Date();
  return db().engineJournalEntry.upsert({
    where: { idempotencyKey: `promotion-report:${input.evidence.strategyVersionId}:${input.evidence.profileVersionId}` },
    create: {
      userId: input.userId,
      accountId: input.accountId,
      profileVersionId: input.evidence.profileVersionId,
      strategyVersionId: input.evidence.strategyVersionId,
      idempotencyKey: `promotion-report:${input.evidence.strategyVersionId}:${input.evidence.profileVersionId}`,
      eventType: input.result.outcome === "APPROVED" ? "TRADE_PLANNED" : "ENGINE_FAULT",
      symbol: null,
      reasonCodes: input.result.reasonCodes,
      payload: {
        promotion: {
          outcome: input.result.outcome,
          evidence: input.evidence,
          gates: input.result.gates,
          reportMarkdown: input.reportMarkdown,
        },
      },
      occurredAt,
    },
    update: {},
    select: { id: true },
  } as never) as Promise<{ id: string }>;
}
