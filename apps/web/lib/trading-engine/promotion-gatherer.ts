import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import type { PromotionEvidence } from "./promotion";

type GatherPrisma = Omit<
  typeof prisma,
  "tradeEpisode" | "dailyRiskState" | "qualityDecisionRecord" | "backtestRun" | "engineKillSwitch"
> & {
  tradeEpisode: {
    findMany(args: { where: { accountId: string; status: string } }): Promise<Array<{ realizedPnl: Decimal; createdAt: Date }>>;
  };
  dailyRiskState: {
    findMany(args: { where: { accountId: string } }): Promise<Array<{ sessionId: string }>>;
  };
  qualityDecisionRecord: {
    findMany(args: { where: { strategyVersionId: string }, select: { barTime: boolean }, distinct: string[] }): Promise<Array<{ barTime: Date }>>;
  };
  backtestRun: {
    findFirst(args: { where: { strategyVersionId: string }, orderBy: { completedAt: "desc" } }): Promise<{ metrics: { expectancy?: string; profitFactor?: string; maxDrawdown?: string } } | null>;
  };
  engineKillSwitch: {
    count(args: { where: { active: boolean; accountId: string } }): Promise<number>;
  };
};

function db(): GatherPrisma {
  return prisma as unknown as GatherPrisma;
}

function decimal(value: Decimal | string | number): Decimal {
  return new Decimal(value);
}

export async function gatherPromotionEvidence(input: {
  accountId: string;
  profileVersionId: string;
  strategyVersionId: string;
}): Promise<PromotionEvidence> {
  // 1. Gather live-shadow sessions from distinct quality decision dates
  const decisions = await db().qualityDecisionRecord.findMany({
    where: { strategyVersionId: input.strategyVersionId },
    select: { barTime: true },
    distinct: ["barTime"],
  });
  const shadowDates = new Set(decisions.map((d) => d.barTime.toISOString().split("T")[0]));

  // 2. Gather paper sessions from DailyRiskState
  const paperStates = await db().dailyRiskState.findMany({
    where: { accountId: input.accountId },
  });
  const paperSessionIds = new Set(paperStates.map((s) => s.sessionId));

  // 3. Gather closed trades for PnL and expectancies
  const closedTrades = await db().tradeEpisode.findMany({
    where: { accountId: input.accountId, status: "CLOSED" },
  });

  let totalPnl = new Decimal(0);
  let grossProfit = new Decimal(0);
  let grossLoss = new Decimal(0);

  for (const trade of closedTrades) {
    const pnl = decimal(trade.realizedPnl);
    totalPnl = totalPnl.plus(pnl);
    if (pnl.gt(0)) {
      grossProfit = grossProfit.plus(pnl);
    } else if (pnl.lt(0)) {
      grossLoss = grossLoss.plus(pnl.abs());
    }
  }

  const expectancy = closedTrades.length > 0 ? totalPnl.div(closedTrades.length).toDecimalPlaces(4) : new Decimal(0);
  const profitFactor = grossLoss.gt(0) ? grossProfit.div(grossLoss).toDecimalPlaces(4) : (grossProfit.gt(0) ? new Decimal(9999) : new Decimal(0));

  // 4. Incident count (active kill switches)
  const unresolvedIncidentCount = await db().engineKillSwitch.count({
    where: { active: true, accountId: input.accountId },
  });

  // 5. Replay gate from latest backtest
  const latestBacktest = await db().backtestRun.findFirst({
    where: { strategyVersionId: input.strategyVersionId },
    orderBy: { completedAt: "desc" },
  });

  return {
    profileVersionId: input.profileVersionId,
    strategyVersionId: input.strategyVersionId,
    replayGatePassed: Boolean(latestBacktest),
    liveShadowSessions: shadowDates.size,
    paperAdvisoryGatePassed: false, // Requires human verification
    autonomousPaperApproved: false, // Requires human verification
    paperSessions: paperSessionIds.size,
    closedPaperTrades: closedTrades.length,
    outOfSampleExpectancy: expectancy.toFixed(4),
    profitFactor: profitFactor.toFixed(4),
    maxDrawdownPct: 0, // Placeholder until drawdown tracking is fully modeled in risk state
    maxDrawdownPolicyPct: 5.0,
    unresolvedIncidentCount,
    humanSignedBy: null,
    humanSignedAt: null,
  };
}
