import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";

const prisma = new PrismaClient();

function makePlaintextKey(): string {
  return `pt_${crypto.randomBytes(24).toString("base64url")}`;
}

async function main() {
  const emailArg = process.argv[2]?.trim().toLowerCase();

  const user = emailArg
    ? await prisma.user.findUnique({ where: { email: emailArg } })
    : await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });

  if (!user) {
    throw new Error(
      emailArg
        ? `No user found for email: ${emailArg}`
        : "No users found. Create a user first, then rerun this script.",
    );
  }

  // Resolve the account to scope this key to (prefer SANDBOX, fall back to first)
  const account = await prisma.account.findFirst({
    where: { userId: user.id, active: true },
    orderBy: [{ mode: "asc" }, { createdAt: "asc" }],
  });

  if (!account) {
    throw new Error(
      `No active account found for user ${user.email}. Create an account first.`,
    );
  }

  const scopes =
    account.mode === "SANDBOX"
      ? ["sandbox:read", "sandbox:write"]
      : ["live:read", "live:write"];

  const plaintext = makePlaintextKey();
  const keyHash = await bcrypt.hash(plaintext, 12);
  const keyPrefix = plaintext.slice(0, 8);

  const key = await prisma.apiKey.create({
    data: {
      userId: user.id,
      accountId: account.id,
      name: "MCP Test Key",
      keyHash,
      keyPrefix,
      scopes,
      revoked: false,
    },
  });

  console.log(
    JSON.stringify(
      {
        userId: user.id,
        email: user.email,
        apiKeyId: key.id,
        accountId: account.id,
        accountName: account.name,
        accountMode: account.mode,
        keyPrefix,
        plaintextKey: plaintext,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
