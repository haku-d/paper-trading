import { prisma } from "@/lib/db";
import type { RequestAuth } from "./request-auth";

/**
 * Resolves the trading account for a request:
 * 1. If the API key is scoped to a specific account, use that account.
 * 2. For session auth, try the `active-account-id` cookie.
 * 3. Fall back to the user's first active SANDBOX account.
 */
export async function resolveAccount(
  requestAuth: RequestAuth,
  request?: Request,
) {
  // API key explicitly pinned to an account
  if (requestAuth.accountId) {
    return prisma.account.findFirst({
      where: {
        id: requestAuth.accountId,
        userId: requestAuth.userId,
        active: true,
      },
    });
  }

  // Session auth: honour the active-account-id cookie (works for both SANDBOX and LIVE)
  if (requestAuth.mode === "session" && request) {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const match = cookieHeader.match(/(?:^|;\s*)active-account-id=([^;]+)/);
    const cookieAccountId = match?.[1];
    if (cookieAccountId) {
      const account = await prisma.account.findFirst({
        where: {
          id: cookieAccountId,
          userId: requestAuth.userId,
          active: true,
        },
      });
      if (account) return account;
    }
  }

  // Fallback: first active SANDBOX account (backward-compat)
  return prisma.account.findFirst({
    where: { userId: requestAuth.userId, mode: "SANDBOX", active: true },
  });
}
