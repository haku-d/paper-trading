import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gatherPromotionEvidence } from "../lib/trading-engine/promotion-gatherer";
import { prisma } from "../lib/db";

function usage(): string {
  return [
    "Usage: pnpm promotion:gather <accountId> <profileVersionId> <strategyVersionId> [--out <evidence.json>]",
    "",
    "Queries the database for operational metrics and builds a PromotionEvidence JSON object.",
  ].join("\n");
}

function parseArgs(argv: string[]) {
  const [, , accountId, profileVersionId, strategyVersionId, ...rest] = argv;
  if (!accountId || accountId === "--help" || accountId === "-h") {
    throw new Error(usage());
  }
  if (!profileVersionId || !strategyVersionId) {
    throw new Error("Missing required arguments.\n\n" + usage());
  }

  let outPath: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--out") {
      const value = rest[index + 1];
      if (!value) throw new Error("Missing value for --out\n\n" + usage());
      outPath = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}\n\n${usage()}`);
  }

  return { accountId, profileVersionId, strategyVersionId, outPath };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  
  console.log(`Gathering promotion evidence for Account: ${args.accountId}, Strategy: ${args.strategyVersionId}...`);
  const evidence = await gatherPromotionEvidence(args);

  const jsonString = JSON.stringify(evidence, null, 2);

  if (args.outPath) {
    await writeFile(resolve(args.outPath), jsonString, "utf8");
    console.log(`Promotion evidence gathered and written to ${args.outPath}`);
  } else {
    console.log(jsonString);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
