import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import type { ScreenerSortField } from "@/lib/market-data/yahoo-finance";
import type { MostActiveSymbol } from "@/lib/market-data/types";
import { evaluateMandateEligibility } from "@/lib/trading-engine/rules-analysis";
import { getCompletedDailyBarsForMandate } from "@/lib/trading-engine/shadow-analysis";
import {
  resolveTradingProfileSnapshot,
  type TradingProfileSnapshot,
} from "@/lib/trading-engine/trading-profile";

function isTsxCommonShare(candidate: MostActiveSymbol): boolean {
  const symbol = candidate.symbol.toUpperCase();
  const exchange = candidate.exchange.toUpperCase();
  const quoteType = candidate.quoteType.toUpperCase();
  const currency = candidate.currency.toUpperCase();

  return symbol.endsWith(".TO")
    && !symbol.endsWith(".V")
    && (exchange === "TOR" || exchange === "TSX" || exchange === "XTSE" || exchange === "")
    && quoteType === "EQUITY"
    && (currency === "CAD" || currency === "");
}

export async function getMostActiveMarketSymbols(limit = 50): Promise<string[]> {
  const candidates = await marketDataService.getMostActiveSymbols(Math.max(limit * 3, limit));
  return filterTsxCommonShares(candidates, limit);
}

export async function getDayGainersMarketSymbols(limit = 50): Promise<string[]> {
  const candidates = await marketDataService.getDayGainersSymbols(Math.max(limit * 3, limit));
  return filterTsxCommonShares(candidates, limit);
}

/**
 * Resolve the active trading profile for a user, optionally pinned to a
 * specific account. Returns `null` when no account or profile is found —
 * callers should treat that as "no price band available" and proceed
 * without server-side filtering rather than failing the scan.
 */
async function resolveActiveTradingProfile(input: {
  userId: string;
  accountId?: string | null;
}): Promise<TradingProfileSnapshot | null> {
  const account = input.accountId
    ? await prisma.account.findFirst({
        where: { id: input.accountId, userId: input.userId, active: true },
        select: { id: true },
      })
    : await prisma.account.findFirst({
        where: { userId: input.userId, active: true },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });

  if (!account) return null;

  const profile = await prisma.tradingProfile.findFirst({
    where: { userId: input.userId, accountId: account.id },
    select: { activeVersion: { select: { config: true } } },
  });
  if (!profile?.activeVersion) return null;

  return resolveTradingProfileSnapshot(profile.activeVersion.config);
}

export type ScreenMarketSymbolsOptions = {
  userId: string;
  /**
   * Optional account id. When omitted, the user's first active account is
   * used to resolve the trading profile. Pass `null` to explicitly opt out
   * of profile lookup (e.g. when the caller has no profile context).
   */
  accountId?: string | null;
  limit?: number;
  sortBy?: ScreenerSortField;
};

/**
 * Fetch market symbols ranked by `sortBy`, constrained to the trading
 * profile's `mandate.minPriceCad`/`mandate.maxPriceCad` band via Yahoo's
 * custom screener, then narrowed to TSX common shares. If no profile can
 * be resolved for the user, falls back to the unscreened custom endpoint
 * so callers always get a usable list (degraded, not failing).
 */
export async function screenMarketSymbols(options: ScreenMarketSymbolsOptions): Promise<string[]> {
  const limit = options.limit ?? 50;
  const sortBy: ScreenerSortField = options.sortBy ?? "dayvolume";
  const fetchLimit = Math.max(limit * 3, limit);

  const profile = await resolveProfileForScreening(options);
  const priceMin = profile?.mandate.minPriceCad;
  const priceMax = profile?.mandate.maxPriceCad;

  const candidates = await marketDataService.screenSymbols({
    sortField: sortBy,
    count: fetchLimit,
    priceMin,
    priceMax,
  });
  return filterTsxCommonShares(candidates, limit);
}

async function resolveProfileForScreening(options: { userId?: string; accountId?: string | null }): Promise<TradingProfileSnapshot | null> {
  if (options.accountId === null || !options.userId) return null;

  try {
    const profile = await resolveActiveTradingProfile({
      userId: options.userId,
      accountId: options.accountId ?? undefined,
    });
    if (profile) return profile;
    console.warn(
      "[market-active-symbols] No active trading profile for user; running custom screener without price band",
      { userId: options.userId, accountId: options.accountId ?? null },
    );
  } catch (error) {
    console.warn(
      "[market-active-symbols] Failed to load trading profile; running custom screener without price band",
      { userId: options.userId, error: error instanceof Error ? error.message : String(error) },
    );
  }

  return null;
}

export type MandateEligibleMarketSymbolsOptions = Omit<ScreenMarketSymbolsOptions, "userId"> & {
  /** User id for DB profile lookup. Optional when `profile` is provided. */
  userId?: string;
  /** Already-resolved profile snapshot, e.g. from a profile JSON file. */
  profile?: TradingProfileSnapshot;
  /**
   * Number of screened candidates to inspect before mandate filtering. Defaults
   * to a wider pool than `limit` because ADV/dollar-volume checks can reject
   * many active symbols after Yahoo's price-band screen.
   */
  candidateLimit?: number;
};

/**
 * Fetch symbols ranked by market activity, apply the profile's cheap price band
 * in Yahoo's screener, then validate each remaining TSX common share against
 * the full trading-profile mandate using current quote + completed daily bars.
 */
export async function getMandateEligibleMarketSymbols(options: MandateEligibleMarketSymbolsOptions): Promise<string[]> {
  const limit = options.limit ?? 50;
  const sortBy: ScreenerSortField = options.sortBy ?? "dayvolume";
  const profile = options.profile ?? await resolveProfileForScreening(options);
  const candidateLimit = options.candidateLimit ?? Math.max(limit * 8, limit);
  const candidates = await marketDataService.screenSymbols({
    sortField: sortBy,
    count: candidateLimit,
    priceMin: profile?.mandate.minPriceCad,
    priceMax: profile?.mandate.maxPriceCad,
  });

  if (!profile) return filterTsxCommonShares(candidates, limit);

  const symbols = filterTsxCommonShares(candidates, candidateLimit);
  const passed: string[] = [];
  for (const symbol of symbols) {
    if (await passesTradingProfileMandate(symbol, profile)) {
      passed.push(symbol);
      if (passed.length >= limit) break;
    }
  }

  return passed;
}

async function passesTradingProfileMandate(symbol: string, profile: TradingProfileSnapshot): Promise<boolean> {
  try {
    const [quote, daily] = await Promise.all([
      marketDataService.getQuote(symbol),
      marketDataService.getBars(symbol, "1d", "1y"),
    ]);
    return evaluateMandateEligibility({
      symbol,
      quote,
      bars: [],
      dailyBars: getCompletedDailyBarsForMandate(daily.bars, quote.marketState, new Date()),
      news: [],
      interval: "5m",
      mandateInterval: "5m",
      tradingProfile: profile,
    }).passed;
  } catch (error) {
    console.warn(
      "[market-active-symbols] Failed mandate eligibility check; skipping symbol",
      { symbol, error: error instanceof Error ? error.message : String(error) },
    );
    return false;
  }
}

function filterTsxCommonShares(
  candidates: Awaited<ReturnType<typeof marketDataService.getMostActiveSymbols>>,
  limit: number,
): string[] {
  const seen = new Set<string>();
  const symbols: string[] = [];

  for (const candidate of candidates) {
    const symbol = candidate.symbol.trim().toUpperCase();
    if (!symbol || seen.has(symbol) || !isTsxCommonShare({ ...candidate, symbol })) continue;

    seen.add(symbol);
    symbols.push(symbol);
    if (symbols.length >= limit) break;
  }

  return symbols;
}
