// DELETE /api/v1/api-keys/:id  — revoke an API key (sets revoked = true)

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";

type Params = { params: Promise<{ id: string }> };

// ─── DELETE ───────────────────────────────────────────

export async function DELETE(request: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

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
