import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { getNewsCrawlerStatus, listNewsProviderStatus } from "@/lib/news/queries";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [providers, crawler] = await Promise.all([
    listNewsProviderStatus(),
    Promise.resolve(getNewsCrawlerStatus()),
  ]);

  return NextResponse.json({ ...crawler, providerStatus: providers });
}
