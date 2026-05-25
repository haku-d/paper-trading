// GET  /api/v1/api-keys  — list caller's non-revoked API keys (hash never returned)
// POST /api/v1/api-keys  — create a new API key scoped to a trading account

import { NextResponse } from "next/server";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";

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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { name, accountId } = body as { name?: unknown; accountId?: unknown };

  if (typeof name !== "string" || name.trim().length === 0) {
    return NextResponse.json({ error: "Name is required" }, { status: 422 });
  }
  if (name.trim().length > 64) {
    return NextResponse.json(
      { error: "Name must be 64 characters or fewer" },
      { status: 422 },
    );
  }
  if (typeof accountId !== "string" || accountId.trim().length === 0) {
    return NextResponse.json(
      { error: "accountId is required" },
      { status: 422 },
    );
  }

  // Verify the account belongs to this user
  const account = await prisma.account.findFirst({
    where: { id: accountId.trim(), userId: requestAuth.userId, active: true },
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
        name: name.trim(),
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
