import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { testStoredOpenAiCredential } from "@/lib/services/ai-credentials";

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`ai-credentials:openai:test:${requestAuth.userId}`, {
    limit: 10,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const result = await testStoredOpenAiCredential(requestAuth.userId);

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error ?? "OpenAI credential validation failed" },
        { status: 422 },
      );
    }

    return NextResponse.json({ success: true, credential: result.status });
  } catch (err) {
    console.error("[POST /api/v1/ai/credentials/openai/test]", err);
    return NextResponse.json(
      { error: "Failed to test OpenAI credential" },
      { status: 500 },
    );
  }
}
