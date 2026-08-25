import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const DEFAULT_ADMIN_EMAIL = "admin@paper-trading.local";
const DEFAULT_ADMIN_NAME = "Administrator";
const INITIAL_BALANCE = 100_000;

function loadEnvFile(path: string) {
  if (existsSync(path) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(path);
  }
}

function getAdminPassword() {
  const password = process.env.ADMIN_PASSWORD;

  if (!password) {
    throw new Error(
      "ADMIN_PASSWORD is required to seed the administrator account.",
    );
  }

  if (password.length < 8 || password.length > 100) {
    throw new Error("ADMIN_PASSWORD must be between 8 and 100 characters.");
  }

  return password;
}

async function main() {
  loadEnvFile(resolve(process.cwd(), ".env"));
  loadEnvFile(resolve(process.cwd(), ".env.local"));

  const email = (process.env.ADMIN_EMAIL ?? DEFAULT_ADMIN_EMAIL)
    .trim()
    .toLowerCase();
  const name = (process.env.ADMIN_NAME ?? DEFAULT_ADMIN_NAME).trim();
  const passwordHash = await bcrypt.hash(getAdminPassword(), 12);

  const admin = await prisma.$transaction(async (tx) => {
    const user = await tx.user.upsert({
      where: { email },
      update: {
        name,
        passwordHash,
      },
      create: {
        email,
        name,
        passwordHash,
      },
      select: { id: true, email: true, name: true },
    });

    const sandboxAccount = await tx.account.findFirst({
      where: {
        userId: user.id,
        mode: "SANDBOX",
        name: "Paper Account",
      },
      select: { id: true },
    });

    if (!sandboxAccount) {
      await tx.account.create({
        data: {
          userId: user.id,
          mode: "SANDBOX",
          name: "Paper Account",
          currency: "USD",
          cashBalance: INITIAL_BALANCE,
          initialBalance: INITIAL_BALANCE,
        },
      });
    }

    const defaultWatchlist = await tx.watchlist.findFirst({
      where: {
        userId: user.id,
        isDefault: true,
      },
      select: { id: true },
    });

    if (!defaultWatchlist) {
      await tx.watchlist.create({
        data: {
          userId: user.id,
          name: "My Watchlist",
          isDefault: true,
        },
      });
    }

    return user;
  });

  console.log(`Seeded administrator account: ${admin.email}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
