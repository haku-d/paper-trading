// GET  /api/v1/api-keys  — list caller's non-revoked API keys (hash never returned)
// POST /api/v1/api-keys  — create a new API key scoped to a trading account

import { NextResponse } from "next/server";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema, ShortTextSchema } from "@/lib/validations/common";

const CreateApiKeySchema = z.object({
  name: ShortTextSchema(64, "Name"),
  accountId: RouteIdSchema,
});

// ─── GET ─────────────────────────────────────────────

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const apiKeys = await prisma.apiKey.findMany({
      where: { userId: requestAuth.userId, revoked: false },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        scopes: true,
        lastUsedAt: true,
        expiresAt: true,
        createdAt: true,
        account: {
          select: { id: true, name: true, mode: true },
        },
      },
    });

    return NextResponse.json({ apiKeys });
  } catch (err) {
    console.error("[GET /api/v1/api-keys]", err);
    return NextResponse.json(
      { error: "Failed to fetch API keys" },
      { status: 500 },
    );
  }
}

// ─── POST ─────────────────────────────────────────────

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`api-keys:create:${requestAuth.userId}`, {
    limit: 10,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = CreateApiKeySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { name, accountId } = parsed.data;

  // Verify the account belongs to this user
  const account = await prisma.account.findFirst({
    where: { id: accountId, userId: requestAuth.userId, active: true },
    select: { id: true, mode: true },
  });

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  // Derive scopes from account mode
  const scopes =
    account.mode === "SANDBOX"
      ? ["sandbox:read", "sandbox:write"]
      : ["live:read", "live:write"];

  const plaintext = `pt_${crypto.randomBytes(24).toString("base64url")}`;
  const keyHash = await bcrypt.hash(plaintext, 12);
  const keyPrefix = plaintext.slice(0, 8);

  try {
    const apiKey = await prisma.apiKey.create({
      data: {
        userId: requestAuth.userId,
        accountId: account.id,
        name,
        keyHash,
        keyPrefix,
        scopes,
      },
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        scopes: true,
        createdAt: true,
        account: {
          select: { id: true, name: true, mode: true },
        },
      },
    });

    return NextResponse.json(
      { apiKey, plaintextKey: plaintext },
      { status: 201 },
    );
  } catch (err) {
    console.error("[POST /api/v1/api-keys]", err);
    return NextResponse.json(
      { error: "Failed to create API key" },
      { status: 500 },
    );
  }
}
