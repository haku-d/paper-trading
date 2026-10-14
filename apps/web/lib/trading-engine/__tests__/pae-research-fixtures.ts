import { DEFAULT_PAE_ENTRY_POLICY } from "../pae-entry-config";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import type { PaeExecutionQuote } from "../pae-execution-contracts";

export const RESEARCH_OPEN = Date.parse("2026-03-09T13:30:00Z") / 1000;
export const RESEARCH_SIGNAL = RESEARCH_OPEN + 3900;
export function researchQuote(time: number, bid = "98.69", ask = "98.70", size = 1000): PaeExecutionQuote {
  return { symbol: "TEST", eventTime: time, receivedTime: time, bid, ask, askSize: size, bidSize: size,
    updateId: `synthetic-${time}`, marketState: "REGULAR", lockedMarketConfirmed: false, clockOffsetMs: 0 };
}
export function researchFixture() {
  return {
    version: "pae-research.v1", stage: "DEVELOPMENT", candidate: { mode: "IMMEDIATE", variant: "PAE-R" },
    initialCash: "7000", accountId: "SYNTHETIC-independent-opportunities",
    asOf: RESEARCH_OPEN + 23401,
    manifest: { registrationId: "synthetic-registration", registeredAt: Date.parse("2026-02-01T00:00:00Z") / 1000,
      codeSha256: "a".repeat(64), specSha256: "b".repeat(64), calendarVersion: "synthetic-calendar", universeVersion: "synthetic-universe",
      corporateActionsVersion: "synthetic-actions", quoteSource: "synthetic-quotes", latencyEvidence: "ASSUMED",
      splits: { developmentStart: "2026-03-01", validationStart: "2026-04-01", finalStart: "2026-05-01", finalEndExclusive: "2026-06-01", durationExceptionId: "synthetic-short-split-registration" } },
    history: { schemaVersion: "pae-history.v1", source: { name: "SYNTHETIC research illustration only", timestampConvention: "END", auctionPolicy: "EXCLUDED", receiptPolicy: "RECORDED" },
      sessions: [{ session: { symbol: "TEST", sessionDate: "2026-03-09", openTime: RESEARCH_OPEN, closeTime: RESEARCH_OPEN + 23400, openingPrice: 100 },
        bars: Array.from({ length: 78 }, (_, i) => {
          const index = i + 1, time = RESEARCH_OPEN + index * 300;
          if (index === 6) return { time, receivedTime: time, open: 99, high: 100, low: 98.5, close: 98.8, volume: 1000 };
          if (index === 13) return { time, receivedTime: time, open: 98.8, high: 99, low: 98.7, close: 98.76, volume: 100 };
          return { time, receivedTime: time, open: index <= 5 ? 100 : 98.8, high: index <= 5 ? 100 : 99,
            low: index <= 5 ? 99 : 98.6, close: index <= 5 ? 100 : 98.8, volume: index <= 6 ? 1000 : 500 };
        }) }] },
    config: { fees: structuredClone(ZERO_PAE_FEE_SCHEDULE), policy: { ...DEFAULT_PAE_ENTRY_POLICY } },
    execution: { entryLatencySeconds: 0.2, exitLatencySeconds: 0.2, protectionLatencySeconds: 0.1, entryQuoteTimeoutSeconds: 2,
      entrySlippageTicks: 1, exitSlippageTicks: 1, stopTrigger: "BID", protectionOutcome: "ACKNOWLEDGED" },
    markets: [{ symbol: "TEST", sessionDate: "2026-03-09",
      tickRule: { id: "synthetic-cent-grid", increment: "0.01", minPrice: "0", maxPriceExclusive: "1000000" },
      quotes: [researchQuote(RESEARCH_SIGNAL + 1.1), researchQuote(RESEARCH_SIGNAL + 2), researchQuote(RESEARCH_SIGNAL + 3, "99", "99.01")] }],
  };
}
