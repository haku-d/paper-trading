import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import {
  evaluatePromotionEvidence,
  persistPromotionReport,
  PromotionEvidenceSchema,
  renderPromotionReport,
} from "@/lib/trading-engine/promotion";

const BodySchema = z.object({
  evidence: PromotionEvidenceSchema,
  persist: z.boolean().default(false),
}).strict();

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAccessEngineAdministration(requestAuth)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const account = await resolveAccount(requestAuth, request);
  if (!account) return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  if (!canAccessAccountMode(requestAuth, account.mode, "write")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", details: parsed.error.flatten() }, { status: 422 });
  }

  const result = evaluatePromotionEvidence(parsed.data.evidence);
  const generatedAt = new Date().toISOString();
  const reportMarkdown = renderPromotionReport({ evidence: parsed.data.evidence, result, generatedAt });
  const persisted = parsed.data.persist
    ? await persistPromotionReport({
      userId: requestAuth.userId,
      accountId: account.id,
      evidence: parsed.data.evidence,
      result,
      reportMarkdown,
      occurredAt: new Date(generatedAt),
    })
    : null;

  return NextResponse.json({ result, reportMarkdown, persisted });
}
