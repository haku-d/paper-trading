import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import {
  SaveOpenAiCredentialSchema,
  UpdateOpenAiCredentialModelSchema,
} from "@/lib/validations/ai-credentials";
import {
  disconnectOpenAiCredential,
  saveOpenAiCredential,
  updateOpenAiCredentialSettings,
} from "@/lib/services/ai-credentials";

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`ai-credentials:openai:save:${requestAuth.userId}`, {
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

  const parsed = SaveOpenAiCredentialSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  try {
    const credential = await saveOpenAiCredential({
      userId: requestAuth.userId,
      apiKey: parsed.data.apiKey,
      model: parsed.data.model,
      apiBaseUrl: parsed.data.apiBaseUrl,
    });

    return NextResponse.json({ credential });
  } catch (err) {
    console.error("[POST /api/v1/ai/credentials/openai]", err);
    return NextResponse.json(
      { error: "Failed to save OpenAI credential" },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`ai-credentials:openai:update:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = UpdateOpenAiCredentialModelSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  try {
    const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
    const hasModel = Object.prototype.hasOwnProperty.call(input, "model");
    const hasApiBaseUrl = Object.prototype.hasOwnProperty.call(input, "apiBaseUrl");
    const credential = await updateOpenAiCredentialSettings({
      userId: requestAuth.userId,
      model: hasModel ? parsed.data.model ?? null : undefined,
      apiBaseUrl: hasApiBaseUrl ? parsed.data.apiBaseUrl ?? null : undefined,
    });

    if (!credential) {
      return NextResponse.json(
        { error: "OpenAI credential is not connected" },
        { status: 404 },
      );
    }

    return NextResponse.json({ credential });
  } catch (err) {
    console.error("[PATCH /api/v1/ai/credentials/openai]", err);
    return NextResponse.json(
      { error: "Failed to update OpenAI credential settings" },
      { status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`ai-credentials:openai:delete:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    await disconnectOpenAiCredential(requestAuth.userId);
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[DELETE /api/v1/ai/credentials/openai]", err);
    return NextResponse.json(
      { error: "Failed to disconnect OpenAI credential" },
      { status: 500 },
    );
  }
}
