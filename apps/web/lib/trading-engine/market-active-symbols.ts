import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import type { ScreenerSortField } from "@/lib/market-data/yahoo-finance";
import type { Bar, MostActiveSymbol, Quote } from "@/lib/market-data/types";
import {
  calculateTechnicalFeatures,
  detectSetups,
  evaluateMandateEligibility,
  runBreakoutCandidateScanner,
  runMomentumScanner,
} from "@/lib/trading-engine/rules-analysis";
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

function round(value: number | null | undefined, decimals = 2): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function calculateVolumeAcceleration(bars: Bar[]): number | null {
  const latest = bars.at(-1);
  const previousBars = bars.slice(-4, -1);
  const previousAverage = average(previousBars.map((bar) => bar.volume));
  return latest && previousAverage && previousAverage > 0 ? latest.volume / previousAverage : null;
}

function calculateDollarVolumeVelocity(quote: Quote, bars: Bar[]): number | null {
  const latest = bars.at(-1);
  if (!latest || latest.volume <= 0 || quote.price <= 0) return null;
  return quote.price * latest.volume;
}

function calculateActivityScore(input: {
  percentAdvTraded: number | null;
  volumeAcceleration: number | null;
  dollarVolumeVelocity: number | null;
  sessionMovePercent: number | null;
  aboveVwap: boolean;
  higherLow: boolean;
  nearOrAboveOpeningRangeHigh: boolean;
  scannerPassed: boolean;
}): number {
  const percentAdvScore = Math.min((input.percentAdvTraded ?? 0) / 50, 1) * 35;
  const accelerationScore = Math.min((input.volumeAcceleration ?? 0) / 3, 1) * 20;
  const velocityScore = Math.min((input.dollarVolumeVelocity ?? 0) / 1_000_000, 1) * 20;
  const moveScore = Math.min(Math.max(input.sessionMovePercent ?? 0, 0) / 5, 1) * 10;
  const structureScore =
    (input.aboveVwap ? 5 : 0) +
    (input.higherLow ? 4 : 0) +
    (input.nearOrAboveOpeningRangeHigh ? 4 : 0) +
    (input.scannerPassed ? 2 : 0);

  return Math.round(percentAdvScore + accelerationScore + velocityScore + moveScore + structureScore);
}

function calculateDayTradingScore(input: {
  relativeVolume: number;
  averageDailyVolume: number;
  atrPercent: number;
}): number {
  const rvolScore = Math.min(input.relativeVolume / 5, 1) * 45;
  const liquidityScore = Math.min(input.averageDailyVolume / 5_000_000, 1) * 25;
  const atrScore = Math.min(input.atrPercent / 5, 1) * 30;

  return Math.round(rvolScore + liquidityScore + atrScore);
}

function getPremarketOrOpenGapPercent(quote: Quote): { gapPercent: number | null; gapSource: DayTradingScannerItem["gapSource"] } {
  if (typeof quote.preMarketChangePercent === "number" && Number.isFinite(quote.preMarketChangePercent)) {
    return { gapPercent: quote.preMarketChangePercent, gapSource: "pre_market" };
  }

  if (quote.previousClose > 0 && quote.open > 0) {
    return { gapPercent: ((quote.open - quote.previousClose) / quote.previousClose) * 100, gapSource: "open" };
  }

  return { gapPercent: null, gapSource: "open" };
}

export interface ProfileActivityScannerItem {
  symbol: string;
  shortName: string;
  exchange: string;
  currency: string;
  price: number;
  changePercent: number;
  sessionMovePercent: number | null;
  volume: number;
  adv20: number;
  percentAdvTraded: number | null;
  volumeAcceleration: number | null;
  dollarVolumeVelocity: number | null;
  vwap: number | null;
  ema20: number | null;
  ema50: number | null;
  aboveVwap: boolean;
  higherLow: boolean;
  openingRangeHigh: number | null;
  nearOrAboveOpeningRangeHigh: boolean;
  scannerHits: Array<{ scanner: string; passed: boolean }>;
  setups: Array<{ setup: string; state: string }>;
  activityScore: number;
  rank: number;
}

export interface DayTradingScannerItem {
  symbol: string;
  shortName: string;
  exchange: string;
  currency: string;
  price: number;
  changePercent: number;
  gapPercent: number | null;
  gapSource: "pre_market" | "open";
  volume: number;
  averageDailyVolume: number;
  relativeVolume: number;
  atr14: number;
  atrPercent: number;
  activityScore: number;
  rank: number;
}

export interface DayTradingScannerCriteria {
  minRelativeVolume: number;
  minAverageDailyVolume: number;
  minPrice: number;
  maxPrice: number;
  minAtrPercent: number;
}

export const DEFAULT_DAY_TRADING_SCANNER_CRITERIA: DayTradingScannerCriteria = {
  minRelativeVolume: 2,
  minAverageDailyVolume: 1_000_000,
  minPrice: 2,
  maxPrice: 30,
  minAtrPercent: 2,
};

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

export async function getProfileActivityScannerItems(options: MandateEligibleMarketSymbolsOptions): Promise<ProfileActivityScannerItem[]> {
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
  const symbols = filterTsxCommonShares(candidates, candidateLimit);
  const rows: ProfileActivityScannerItem[] = [];

  for (const symbol of symbols) {
    try {
      const [quote, intraday, daily] = await Promise.all([
        marketDataService.getQuote(symbol),
        marketDataService.getBars(symbol, "5m", "1d"),
        marketDataService.getBars(symbol, "1d", "1y"),
      ]);
      const completedDailyBars = getCompletedDailyBarsForMandate(daily.bars, quote.marketState, new Date());
      const mandate = profile
        ? evaluateMandateEligibility({
            symbol,
            quote,
            bars: intraday.bars,
            dailyBars: completedDailyBars,
            news: [],
            interval: "5m",
            mandateInterval: "5m",
            tradingProfile: profile,
          })
        : { passed: true };

      if (!mandate.passed) continue;

      const features = calculateTechnicalFeatures(intraday.bars, quote);
      if (!features) continue;

      const lastDailyBars = completedDailyBars.slice(-(profile?.mandate.requiredDailyBars ?? 20));
      const adv20 = average(lastDailyBars.map((bar) => bar.volume)) ?? quote.avgVolume ?? 0;
      const sessionVolume = sum(intraday.bars.map((bar) => bar.volume));
      const percentAdvTraded = adv20 > 0 ? (sessionVolume / adv20) * 100 : null;
      const volumeAcceleration = calculateVolumeAcceleration(intraday.bars);
      const dollarVolumeVelocity = calculateDollarVolumeVelocity(quote, intraday.bars);
      const momentum = runMomentumScanner(features, quote, profile ?? undefined);
      const breakoutCandidate = runBreakoutCandidateScanner(features, quote, profile ?? undefined);
      const setups = detectSetups(features, profile ?? undefined);
      const atr = features.atr14 ?? features.latest.close * 0.02;
      const nearOrAboveOpeningRangeHigh = features.latest.close >= features.openingRangeHigh - atr * 0.25;
      const scannerPassed = momentum.passed || breakoutCandidate.passed;
      const activityScore = calculateActivityScore({
        percentAdvTraded,
        volumeAcceleration,
        dollarVolumeVelocity,
        sessionMovePercent: features.sessionChangePercent,
        aboveVwap: features.latest.close > features.vwap,
        higherLow: features.higherLow,
        nearOrAboveOpeningRangeHigh,
        scannerPassed,
      });

      rows.push({
        symbol,
        shortName: quote.shortName || quote.longName || symbol,
        exchange: quote.exchange || quote.exchangeName,
        currency: quote.currency,
        price: quote.price,
        changePercent: quote.changePercent,
        sessionMovePercent: round(features.sessionChangePercent),
        volume: sessionVolume,
        adv20: Math.round(adv20),
        percentAdvTraded: round(percentAdvTraded),
        volumeAcceleration: round(volumeAcceleration),
        dollarVolumeVelocity: round(dollarVolumeVelocity, 0),
        vwap: round(features.vwap),
        ema20: round(features.ema20),
        ema50: round(features.ema50),
        aboveVwap: features.latest.close > features.vwap,
        higherLow: features.higherLow,
        openingRangeHigh: round(features.openingRangeHigh),
        nearOrAboveOpeningRangeHigh,
        scannerHits: [momentum, breakoutCandidate].map((hit) => ({ scanner: hit.scanner, passed: hit.passed })),
        setups: setups
          .filter((setup) => setup.state !== "invalidated")
          .map((setup) => ({ setup: setup.setup, state: setup.state })),
        activityScore,
        rank: 0,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/\b429\b|too many requests/i.test(message)) throw error;
      console.warn(
        "[market-active-symbols] Failed profile activity scan; skipping symbol",
        { symbol, error: message },
      );
    }
  }

  return rows
    .sort((left, right) => right.activityScore - left.activityScore)
    .slice(0, limit)
    .map((row, index) => ({ ...row, rank: index + 1 }));
}

export async function getDayTradingScannerItems(options: {
  limit?: number;
  candidateLimit?: number;
  sortBy?: ScreenerSortField;
  criteria?: Partial<DayTradingScannerCriteria>;
} = {}): Promise<DayTradingScannerItem[]> {
  const limit = options.limit ?? 50;
  const sortBy: ScreenerSortField = options.sortBy ?? "dayvolume";
  const criteria = { ...DEFAULT_DAY_TRADING_SCANNER_CRITERIA, ...options.criteria };
  const candidateLimit = options.candidateLimit ?? Math.max(limit * 10, limit);
  const candidates = await marketDataService.screenSymbols({
    sortField: sortBy,
    count: candidateLimit,
    priceMin: criteria.minPrice,
    priceMax: criteria.maxPrice,
  });
  const symbols = filterTsxCommonShares(candidates, candidateLimit);
  const rows: DayTradingScannerItem[] = [];

  for (const symbol of symbols) {
    const candidate = candidates.find((item) => item.symbol.trim().toUpperCase() === symbol);

    try {
      const [quote, intraday, daily] = await Promise.all([
        marketDataService.getQuote(symbol),
        marketDataService.getBars(symbol, "5m", "1d"),
        marketDataService.getBars(symbol, "1d", "1y"),
      ]);
      const completedDailyBars = getCompletedDailyBarsForMandate(daily.bars, quote.marketState, new Date());
      const dailyFeatures = calculateTechnicalFeatures(completedDailyBars, quote);
      const price = quote.price > 0 ? quote.price : candidate?.regularMarketPrice ?? 0;
      const lastDailyBars = completedDailyBars.slice(-20);
      const averageDailyVolume = average(lastDailyBars.map((bar) => bar.volume))
        ?? quote.avgVolume
        ?? candidate?.averageDailyVolume3Month
        ?? 0;
      const sessionVolume = sum(intraday.bars.map((bar) => bar.volume));
      const currentVolume = Math.max(quote.volume ?? 0, candidate?.volume ?? 0, sessionVolume);
      const relativeVolume = averageDailyVolume > 0 ? currentVolume / averageDailyVolume : null;
      const { gapPercent, gapSource } = getPremarketOrOpenGapPercent(quote);
      const atr14 = dailyFeatures?.atr14 ?? null;
      const atrPercent = atr14 && price > 0 ? (atr14 / price) * 100 : null;

      if (price < criteria.minPrice || price > criteria.maxPrice) continue;
      if (averageDailyVolume < criteria.minAverageDailyVolume) continue;
      if (!relativeVolume || relativeVolume <= criteria.minRelativeVolume) continue;
      if (!atr14 || !atrPercent || atrPercent < criteria.minAtrPercent) continue;

      rows.push({
        symbol,
        shortName: quote.shortName || quote.longName || candidate?.shortName || symbol,
        exchange: quote.exchange || quote.exchangeName || candidate?.exchange || "",
        currency: quote.currency || candidate?.currency || "CAD",
        price: round(price) ?? price,
        changePercent: round(quote.changePercent) ?? quote.changePercent,
        gapPercent: round(gapPercent) ?? gapPercent,
        gapSource,
        volume: Math.round(currentVolume),
        averageDailyVolume: Math.round(averageDailyVolume),
        relativeVolume: round(relativeVolume) ?? relativeVolume,
        atr14: round(atr14) ?? atr14,
        atrPercent: round(atrPercent) ?? atrPercent,
        activityScore: calculateDayTradingScore({
          relativeVolume,
          averageDailyVolume,
          atrPercent,
        }),
        rank: 0,
      });
    } catch (error) {
      console.warn(
        "[market-active-symbols] Failed day-trading scan; skipping symbol",
        { symbol, error: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  return rows
    .sort((left, right) => right.activityScore - left.activityScore)
    .slice(0, limit)
    .map((row, index) => ({ ...row, rank: index + 1 }));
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
