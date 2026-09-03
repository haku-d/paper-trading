import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { getOpenAiCredentialStatus } from "@/lib/services/ai-credentials";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const openai = await getOpenAiCredentialStatus(requestAuth.userId);
    return NextResponse.json({ providers: { openai } });
  } catch (err) {
    console.error("[GET /api/v1/ai/credentials]", err);
    return NextResponse.json(
      { error: "Failed to fetch AI credential status" },
      { status: 500 },
    );
  }
}
