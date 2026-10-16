import { prisma } from "@/lib/db";
import { activateEngineKillSwitch } from "./risk-reservations";
import { findUnprotectedPositionIssues, publishEngineAlert } from "./reconciliation";

const RECONCILIATION_KILL_SWITCH_REASON = "ENGINE_RECONCILIATION_REQUIRED";

type PaperReconciliationPrisma = {
  engineKillSwitch: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
  };
};

export async function reconcilePaperAccountState(input: {
  accountId: string;
  now?: Date;
}): Promise<{ issueCount: number; paused: boolean }> {
  const now = input.now ?? new Date();
  const issues = await findUnprotectedPositionIssues({ accountId: input.accountId });
  if (issues.length === 0) return { issueCount: 0, paused: false };

  const killSwitches = (prisma as unknown as PaperReconciliationPrisma).engineKillSwitch;
  const existingSwitch = await killSwitches.findFirst({
    where: {
      scope: "ACCOUNT",
      accountId: input.accountId,
      active: true,
      reasonCode: RECONCILIATION_KILL_SWITCH_REASON,
    },
    select: { id: true },
  });

  if (!existingSwitch) {
    await activateEngineKillSwitch({
      scope: "ACCOUNT",
      accountId: input.accountId,
      reasonCode: RECONCILIATION_KILL_SWITCH_REASON,
      reason: "Paper-account reconciliation found an unprotected open trade; autonomous entries paused",
      metadata: { issueCount: issues.length },
      now,
    });
  }

  for (const issue of issues) {
    await publishEngineAlert({
      issue,
      correlationId: `paper-reconciliation:${input.accountId}:${issue.tradeId ?? issue.symbol ?? "account"}`,
      now,
    });
  }

  return { issueCount: issues.length, paused: true };
}
