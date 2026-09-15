#!/usr/bin/env tsx
import { prisma } from "../lib/db";
import { marketDataService } from "../lib/market-data/market-data-service";
import { gatherShadowForwardEvidence } from "../lib/trading-engine/shadow-forward-gatherer";
import type { ShadowForwardEvidence } from "../lib/trading-engine/shadow-forward-evidence";

type CliArgs = {
  userId: string;
  accountId?: string | null;
  strategyVersion: string;
  profileVersionId?: string;
  symbols?: string[];
  from?: string;
  to?: string;
  interval?: string;
  range?: string;
  quality?: "passed" | "all";
  horizons?: number[];
  json: boolean;
};

function usage(): string {
  return [
    "Usage: pnpm exec tsx scripts/evaluate-shadow-forward.ts --userId=<id> --strategyVersion=<id> [options]",
    "",
    "Evaluates persisted shadow-analysis decisions against later bars.",
    "This command is read-only for trading state: it does not place orders, activate profiles, or write reports.",
    "",
    "Options:",
    "  --userId=<id>               Required user id that owns the shadow decisions.",
    "  --accountId=<id|null>       Optional account filter. Use 'null' for account-less decisions.",
    "  --strategyVersion=<id>      Required strategy version, e.g. rules-mvp-1.",
    "  --profileVersionId=<id>     Optional profile-version filter from persisted inputSummary.",
    "  --symbols=A.TO,B.TO         Optional comma-separated symbol filter.",
    "  --from=YYYY-MM-DD           Optional decision bar start date.",
    "  --to=YYYY-MM-DD             Optional decision bar end date.",
    "  --interval=5m               Bar interval for forward outcomes (default: 5m).",
    "  --range=60d                 Yahoo range override for fetching forward bars.",
    "  --quality=passed|all        Evaluate passed signals only by default, or all decisions.",
    "  --horizons=1,2,3,6,12       Forward horizons in bars.",
    "  --json                      Emit JSON instead of a pretty summary.",
    "  --help, -h                  Print this help.",
  ].join("\n");
}

function parseArgs(argv: readonly string[]): CliArgs | { help: true } {
  const args: Record<string, string | boolean> = {};
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { help: true };
    if (!arg.startsWith("--")) throw new Error(`Unexpected positional argument: ${arg}`);
    const eq = arg.indexOf("=");
    if (eq === -1) {
      args[arg.slice(2)] = true;
    } else {
      args[arg.slice(2, eq)] = arg.slice(eq + 1);
    }
  }

  const userId = typeof args.userId === "string" ? args.userId : "";
  const strategyVersion = typeof args.strategyVersion === "string" ? args.strategyVersion : "";
  if (!userId || !strategyVersion) throw new Error(`Missing required --userId or --strategyVersion.\n\n${usage()}`);

  const quality = typeof args.quality === "string" ? args.quality : "passed";
  if (quality !== "passed" && quality !== "all") throw new Error("--quality must be 'passed' or 'all'");

  const horizons = typeof args.horizons === "string"
    ? args.horizons.split(",").map((value) => Number(value.trim())).filter((value) => Number.isFinite(value))
    : undefined;

  return {
    userId,
    accountId: typeof args.accountId === "string" ? (args.accountId === "null" ? null : args.accountId) : undefined,
    strategyVersion,
    profileVersionId: typeof args.profileVersionId === "string" ? args.profileVersionId : undefined,
    symbols: typeof args.symbols === "string" ? args.symbols.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean) : undefined,
    from: typeof args.from === "string" ? args.from : undefined,
    to: typeof args.to === "string" ? args.to : undefined,
    interval: typeof args.interval === "string" ? args.interval : undefined,
    range: typeof args.range === "string" ? args.range : undefined,
    quality,
    horizons,
    json: Boolean(args.json),
  };
}

function formatPretty(evidence: ShadowForwardEvidence): string {
  const lines = [
    "Shadow forward evidence",
    "=======================",
    `Decisions:       ${evidence.decisionsCount}`,
    `Ready rows:      ${evidence.readyRowsCount}`,
    `Horizons:        ${evidence.horizons.join(", ")}`,
    "",
    "Summary",
    "-------",
    "  Horizon | Decisions | Avg return % | Win rate | Avg MAE  | Avg MFE",
    "  --------+-----------+--------------+----------+----------+----------",
  ];

  for (const row of evidence.summary) {
    lines.push(
      `  +${String(row.horizonBars).padStart(2)} bars | ${String(row.evaluatedDecisions).padStart(9)} | ${row.avgReturnPct.padStart(12)} | ${row.winRate.padStart(8)} | ${row.avgMae.padStart(8)} | ${row.avgMfe.padStart(8)}`,
    );
  }

  const notReady = evidence.rows.filter((row) => row.status !== "READY");
  if (notReady.length > 0) {
    const byStatus = new Map<string, number>();
    for (const row of notReady) byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);
    lines.push("", "Not ready rows", "--------------");
    for (const [status, count] of [...byStatus.entries()].sort()) {
      lines.push(`  ${status}: ${count}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if ("help" in parsed) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const evidence = await gatherShadowForwardEvidence(parsed, { marketDataService });
  process.stdout.write(parsed.json ? `${JSON.stringify(evidence, null, 2)}\n` : formatPretty(evidence));
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
