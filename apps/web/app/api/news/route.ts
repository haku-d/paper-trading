import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { NEWS_TOPIC_KEYS, type NewsProviderKey, type NewsTopicKey } from "@/lib/news/config";
import { listNewsArticles } from "@/lib/news/queries";

const PROVIDER_KEYS = ["yahoo", "trading-economics", "gurufocus", "reuters"] as const;

function parseLimit(value: string | null): number {
  const parsed = Number.parseInt(value ?? "50", 10);
  if (!Number.isFinite(parsed)) return 50;
  return Math.max(1, Math.min(parsed, 100));
}

function parseDate(value: string | null): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function parseMinRelevance(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.max(0, Math.min(parsed, 1));
}

function parseSector(value: string | null): NewsTopicKey | undefined {
  if (!value) return undefined;
  return NEWS_TOPIC_KEYS.includes(value as NewsTopicKey) ? value as NewsTopicKey : undefined;
}

function parseProvider(value: string | null): NewsProviderKey | undefined {
  if (!value) return undefined;
  return PROVIDER_KEYS.includes(value as NewsProviderKey) ? value as NewsProviderKey : undefined;
}

function parseSymbol(value: string | null): string | undefined {
  const symbol = value?.trim().toUpperCase();
  return symbol && /^[A-Z0-9.-]{1,16}$/.test(symbol) ? symbol : undefined;
}

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const sectorParam = searchParams.get("sector");
  const providerParam = searchParams.get("provider");
  const sector = parseSector(sectorParam);
  const provider = parseProvider(providerParam);

  if (sectorParam && !sector) {
    return NextResponse.json({ error: "Invalid sector", items: [] }, { status: 400 });
  }
  if (providerParam && !provider) {
    return NextResponse.json({ error: "Invalid provider", items: [] }, { status: 400 });
  }

  const items = await listNewsArticles({
    sector,
    provider,
    symbol: parseSymbol(searchParams.get("symbol")),
    since: parseDate(searchParams.get("since")),
    minRelevance: parseMinRelevance(searchParams.get("minRelevance")),
    limit: parseLimit(searchParams.get("limit")),
  });

  return NextResponse.json({ items });
}
