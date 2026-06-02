// DELETE /api/v1/api-keys/:id  — revoke an API key (sets revoked = true)

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";

type Params = { params: Promise<{ id: string }> };

// ─── DELETE ───────────────────────────────────────────

export async function DELETE(request: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`api-keys:delete:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid API key id" }, { status: 400 });
  }
  const id = parsedId.data;

  const apiKey = await prisma.apiKey.findFirst({
    where: { id, userId: requestAuth.userId, revoked: false },
  });

  if (!apiKey) {
    return NextResponse.json({ error: "API key not found" }, { status: 404 });
  }

  try {
    await prisma.apiKey.update({
      where: { id },
      data: { revoked: true },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[DELETE /api/v1/api-keys/:id]", err);
    return NextResponse.json({ error: "Failed to revoke API key" }, { status: 500 });
  }
}
