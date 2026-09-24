import type { NewsTopicKey } from "@/lib/news/config";
import type { NormalizedNewsArticle } from "@/lib/news/normalize";

export type InstrumentAlias = {
  symbol: string;
  name: string;
  aliases: string[];
  sectors: NewsTopicKey[];
};

export type NewsInstrumentMatch = {
  symbol: string;
  name: string;
  confidence: number;
  matchReason: "provider_symbol" | "ticker_exact" | "company_name" | "alias" | "sector_default";
};

export const INSTRUMENT_ALIASES: InstrumentAlias[] = [
  { symbol: "NVDA", name: "NVIDIA", aliases: ["nvidia", "nvidia corp", "nvidia corporation"], sectors: ["ai", "semiconductor"] },
  { symbol: "MU", name: "Micron Technology", aliases: ["micron", "micron technology", "memory chip", "dram", "hbm"], sectors: ["semiconductor"] },
  { symbol: "GOOGL", name: "Alphabet", aliases: ["google", "alphabet", "gemini", "deepmind"], sectors: ["ai"] },
  { symbol: "AAPL", name: "Apple", aliases: ["apple", "apple intelligence", "iphone maker"], sectors: ["ai", "semiconductor"] },
  { symbol: "MSFT", name: "Microsoft", aliases: ["microsoft", "azure ai", "copilot", "openai partner"], sectors: ["ai"] },
  { symbol: "AMD", name: "Advanced Micro Devices", aliases: ["amd", "advanced micro devices", "instinct gpu", "radeon"], sectors: ["ai", "semiconductor"] },
  { symbol: "TSM", name: "Taiwan Semiconductor Manufacturing", aliases: ["tsmc", "taiwan semiconductor", "taiwan semi"], sectors: ["semiconductor"] },
  { symbol: "INTC", name: "Intel", aliases: ["intel", "intel corp", "intel foundry"], sectors: ["semiconductor"] },
  { symbol: "AVGO", name: "Broadcom", aliases: ["broadcom"], sectors: ["ai", "semiconductor"] },
  { symbol: "META", name: "Meta Platforms", aliases: ["meta", "facebook parent", "llama ai"], sectors: ["ai"] },
  { symbol: "AMZN", name: "Amazon", aliases: ["amazon", "aws", "amazon web services", "bedrock ai"], sectors: ["ai"] },
  { symbol: "XOM", name: "Exxon Mobil", aliases: ["exxon", "exxon mobil", "exxonmobil"], sectors: ["oil"] },
  { symbol: "CVX", name: "Chevron", aliases: ["chevron"], sectors: ["oil"] },
  { symbol: "COP", name: "ConocoPhillips", aliases: ["conocophillips", "conoco phillips"], sectors: ["oil"] },
  { symbol: "SLB", name: "Schlumberger", aliases: ["slb", "schlumberger"], sectors: ["oil"] },
  { symbol: "OXY", name: "Occidental Petroleum", aliases: ["occidental", "occidental petroleum"], sectors: ["oil"] },
  { symbol: "USO", name: "United States Oil Fund", aliases: ["uso", "oil etf", "united states oil fund"], sectors: ["oil"] },
  { symbol: "XLE", name: "Energy Select Sector SPDR Fund", aliases: ["xle", "energy etf", "energy select sector"], sectors: ["oil"] },
  { symbol: "GLD", name: "SPDR Gold Shares", aliases: ["gld", "gold etf", "spdr gold shares"], sectors: ["gold"] },
  { symbol: "GDX", name: "VanEck Gold Miners ETF", aliases: ["gdx", "gold miners", "gold miner etf"], sectors: ["gold"] },
  { symbol: "NEM", name: "Newmont", aliases: ["newmont"], sectors: ["gold"] },
  { symbol: "GOLD", name: "Barrick Gold", aliases: ["barrick", "barrick gold"], sectors: ["gold"] },
];

const DEFAULT_SECTOR_INSTRUMENTS: Partial<Record<NewsTopicKey, string[]>> = {
  oil: ["USO"],
  gold: ["GLD"],
};

const AMBIGUOUS_SYMBOLS = new Set(["AAPL", "AMZN", "META"]);

function combinedArticleText(article: Pick<NormalizedNewsArticle, "title" | "summary" | "bodySnippet">): string {
  return [article.title, article.summary, article.bodySnippet].filter(Boolean).join(" ").toLowerCase();
}

function hasPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

function upsertMatch(matches: Map<string, NewsInstrumentMatch>, match: NewsInstrumentMatch): void {
  const existing = matches.get(match.symbol);
  if (!existing || match.confidence > existing.confidence) {
    matches.set(match.symbol, match);
  }
}

function canUseNameOrAliasMatch(instrument: InstrumentAlias, sectors: NewsTopicKey[]): boolean {
  if (!AMBIGUOUS_SYMBOLS.has(instrument.symbol)) return true;
  return sectors.some((sector) => instrument.sectors.includes(sector));
}

export function mapNewsInstruments(input: {
  article: Pick<NormalizedNewsArticle, "title" | "summary" | "bodySnippet" | "symbols">;
  sectors: NewsTopicKey[];
}): NewsInstrumentMatch[] {
  const text = combinedArticleText(input.article);
  const matches = new Map<string, NewsInstrumentMatch>();

  for (const symbol of input.article.symbols) {
    const instrument = INSTRUMENT_ALIASES.find((candidate) => candidate.symbol === symbol);
    if (instrument) {
      upsertMatch(matches, {
        symbol: instrument.symbol,
        name: instrument.name,
        confidence: 0.98,
        matchReason: "provider_symbol",
      });
    }
  }

  for (const instrument of INSTRUMENT_ALIASES) {
    if (hasPhrase(text, `$${instrument.symbol}`) || hasPhrase(text, instrument.symbol)) {
      upsertMatch(matches, {
        symbol: instrument.symbol,
        name: instrument.name,
        confidence: 0.95,
        matchReason: "ticker_exact",
      });
    }

    if (canUseNameOrAliasMatch(instrument, input.sectors) && hasPhrase(text, instrument.name.toLowerCase())) {
      upsertMatch(matches, {
        symbol: instrument.symbol,
        name: instrument.name,
        confidence: 0.85,
        matchReason: "company_name",
      });
    }

    if (!canUseNameOrAliasMatch(instrument, input.sectors)) continue;

    for (const alias of instrument.aliases) {
      if (hasPhrase(text, alias)) {
        upsertMatch(matches, {
          symbol: instrument.symbol,
          name: instrument.name,
          confidence: 0.75,
          matchReason: "alias",
        });
      }
    }
  }

  for (const sector of input.sectors) {
    for (const symbol of DEFAULT_SECTOR_INSTRUMENTS[sector] ?? []) {
      const instrument = INSTRUMENT_ALIASES.find((candidate) => candidate.symbol === symbol);
      if (instrument) {
        upsertMatch(matches, {
          symbol: instrument.symbol,
          name: instrument.name,
          confidence: 0.45,
          matchReason: "sector_default",
        });
      }
    }
  }

  return Array.from(matches.values()).sort((left, right) => right.confidence - left.confidence);
}
