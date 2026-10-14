import { researchFixture } from "./pae-research-fixtures";

export function portfolioFixture(symbols = ["AAA", "BBB", "CCC"]) {
  const base = researchFixture();
  return { ...base, version: "pae-portfolio.v1", accountId: "SYNTHETIC-shared-account",
    settlement: { mode: "IMMEDIATE_REUSE", releases: [] as Array<{ saleSessionDate: string; availableTime: number }> },
    history: { ...base.history, sessions: symbols.map(symbol => ({ ...structuredClone(base.history.sessions[0]), session: { ...base.history.sessions[0].session, symbol } })) },
    markets: symbols.map(symbol => ({ ...base.markets[0], symbol,
      quotes: base.markets[0].quotes.map(quote => ({ ...quote, symbol, updateId: `${symbol}-${quote.updateId}` })) })),
  };
}
export function delayPortfolioSignal(input: ReturnType<typeof portfolioFixture>, symbol: string, seconds = 300): void {
  const row = input.history.sessions.find(row => row.session.symbol === symbol)!;
  row.bars[12] = { ...row.bars[12], low: 98.8, close: 98.8 };
  const index = 12 + seconds / 300;
  row.bars[index] = { ...row.bars[index], open: 98.8, high: 99, low: 98.7, close: 98.76, volume: 100 };
  const market = input.markets.find(row => row.symbol === symbol)!;
  market.quotes = market.quotes.map(quote => ({ ...quote, eventTime: quote.eventTime + seconds, receivedTime: quote.receivedTime + seconds, updateId: `${quote.updateId}-delayed` }));
}
