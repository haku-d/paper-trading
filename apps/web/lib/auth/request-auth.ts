import bcrypt from "bcryptjs";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";

export type RequestAuth = {
  userId: string;
  accountId: string | null;
  scopes: string[];
  mode: "api_key" | "session";
};

const DEFAULT_SCOPES = ["sandbox:read", "sandbox:write"];

export async function authenticateRequest(
  request: Request,
): Promise<RequestAuth | null> {
  const bearer = request.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "")
    .trim();

  if (bearer?.startsWith("pt_")) {
    const prefix = bearer.slice(0, 8);
    const key = await prisma.apiKey.findFirst({
      where: { keyPrefix: prefix, revoked: false },
      include: { user: true },
    });

    if (!key) return null;

    const valid = await bcrypt.compare(bearer, key.keyHash);
    if (!valid) return null;

    if (key.expiresAt && key.expiresAt <= new Date()) return null;

    await prisma.apiKey.update({
      where: { id: key.id },
      data: { lastUsedAt: new Date() },
    });

    return {
      userId: key.userId,
      accountId: key.accountId ?? null,
      scopes: key.scopes.length > 0 ? key.scopes : DEFAULT_SCOPES,
      mode: "api_key",
    };
  }

  const session = await auth();
  if (!session?.user?.id) return null;

  return {
    userId: session.user.id,
    accountId: null,
    scopes: DEFAULT_SCOPES,
    mode: "session",
  };
}
