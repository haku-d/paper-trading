import { resolveTradingProfileSnapshot } from "../lib/trading-engine/trading-profile";
import { runShadowAnalysisForSymbol } from "../lib/trading-engine/shadow-analysis";
import { activateTradingProfileVersion } from "../lib/trading-engine/trading-profile-repository";
import { prisma } from "../lib/db";

type CliArgs = {
  symbol: string;
  userId: string;
  accountId: string;
  profileId: string;
  profileVersionId: string;
  auto: boolean;
};

function usage(): string {
  return [
    "Usage: pnpm tsx scripts/run-shadow-analysis.ts <symbol> <userId> <accountId> <profileId> <profileVersionId>",
    "",
    "Activates the supplied trading-profile version (so the shadow engine uses its",
    "DRAFT config) and then invokes runShadowAnalysisForSymbol for the symbol.",
  ].join("\n");
}

function parseArgs(argv: readonly string[]): CliArgs {
  const auto = argv.includes("--auto");
  const positional = argv.filter((a) => !a.startsWith("--"));
  const [, , symbol, userId, accountId, profileId, profileVersionId] = positional;
  if (!symbol || symbol === "--help" || symbol === "-h") {
    throw new Error(usage());
  }
  if (!userId || !accountId || !profileId || !profileVersionId) {
    throw new Error("Missing required arguments.\n\n" + usage());
  }
  return { symbol, userId, accountId, profileId, profileVersionId, auto };
}

async function activateDraftVersion(args: CliArgs): Promise<{ restoredActiveVersionId: string | null; requestedVersionId: string }> {
  const existingProfile = await prisma.tradingProfile.findFirst({
    where: { userId: args.userId, accountId: args.accountId },
    select: { id: true, activeVersionId: true },
  });

  if (!existingProfile || existingProfile.id !== args.profileId) {
    throw new Error(
      `Profile ${args.profileId} not found for user ${args.userId} on account ${args.accountId}.`,
    );
  }

  const requestedVersion = await prisma.tradingProfileVersion.findFirst({
    where: { id: args.profileVersionId, profileId: args.profileId },
    select: { id: true, version: true, status: true },
  });
  if (!requestedVersion) {
    throw new Error(`Version ${args.profileVersionId} not found on profile ${args.profileId}.`);
  }

  console.log(
    `Activating profile version ${requestedVersion.version} (${requestedVersion.id}) on profile ${args.profileId}...`,
  );
  const activated = await activateTradingProfileVersion({
    userId: args.userId,
    accountId: args.accountId,
    versionId: args.profileVersionId,
  });
  if (!activated) {
    throw new Error(`Failed to activate version ${args.profileVersionId}.`);
  }
  console.log(`Active version is now ${activated.version.id} (status=${activated.version.status}).`);

  return { restoredActiveVersionId: null, requestedVersionId: activated.version.id };
}

function printSetupSignal(signal: { setup: string; state: string; reasons: string[] }): string {
  return `${signal.state.toUpperCase()} ${signal.setup.replace(/_/g, " ")}: ${signal.reasons.join("; ")}.`;
}

function printScoreFactor(factor: { name: string; score: number; max: number; reasons: string[] }): string {
  return `SCORE ${factor.name}: ${factor.score}/${factor.max} — ${factor.reasons.join("; ")}.`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  await activateDraftVersion(args);

  const result = await runShadowAnalysisForSymbol({
    userId: args.userId,
    accountId: args.accountId,
    symbol: args.symbol,
    range: "1mo",
    interval: "5m",
    autonomousPaperEngine: args.auto,
  });

  const analysis = result.analysis;
  console.log("");
  console.log(`=== Shadow analysis for ${analysis.symbol} ===`);
  console.log(`Generated at: ${analysis.generatedAt}`);
  console.log(`Recommendation: ${analysis.recommendation.toUpperCase()} (${analysis.confidence} confidence)`);
  console.log("");
  console.log("Summary:");
  console.log(`  ${analysis.summary}`);
  console.log("");
  console.log("Technical setup:");
  for (const line of analysis.technicalSetup) {
    console.log(`  ${line}`);
  }
  console.log("");
  console.log("Key levels:");
  console.log(`  Support:    ${analysis.keyLevels.support.length === 0 ? "(none)" : analysis.keyLevels.support.join(", ")}`);
  console.log(`  Resistance: ${analysis.keyLevels.resistance.length === 0 ? "(none)" : analysis.keyLevels.resistance.join(", ")}`);
  console.log("");
  console.log("Entry considerations:");
  for (const line of analysis.entryConsiderations) {
    console.log(`  - ${line}`);
  }
  console.log("");
  console.log("Risk management:");
  for (const line of analysis.riskManagement) {
    console.log(`  - ${line}`);
  }
  console.log("");
  console.log("Warnings:");
  for (const line of analysis.warnings) {
    console.log(`  - ${line}`);
  }
  console.log("");
  console.log("Data context:");
  console.log(JSON.stringify(result.dataContext, null, 2));
  console.log("");
  console.log("Autonomous paper entry:");
  console.log(JSON.stringify(result.autonomousEntry ?? null, null, 2));

  // Make the resolved snapshot available for downstream tasks.
  const resolvedActiveSnapshot = resolveTradingProfileSnapshot(
    (await prisma.tradingProfile.findFirst({
      where: { userId: args.userId, accountId: args.accountId },
      include: { activeVersion: true },
    }))?.activeVersion?.config as never,
  );
  console.log("");
  console.log("Active trading profile snapshot (resolved):");
  console.log(JSON.stringify(resolvedActiveSnapshot, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
