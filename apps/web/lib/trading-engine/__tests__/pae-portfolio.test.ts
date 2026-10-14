import { describe, expect, it } from "vitest";
import { replayPaePortfolio } from "../pae-portfolio";
import { portfolioFixture, delayPortfolioSignal } from "./pae-portfolio-fixtures";
import { RESEARCH_SIGNAL, researchQuote } from "./pae-research-fixtures";

const sessionResult = (report: ReturnType<typeof replayPaePortfolio>, symbol: string) => report.sessions.find(row => row.session.symbol === symbol)!;
describe("shared-account chronological portfolio replay", () => {
  it("shares cash and full reservations instead of resetting capital for simultaneous signals", () => {
    const report = replayPaePortfolio(portfolioFixture());
    expect(report).toMatchObject({ status: "PROVISIONAL_SHARED_ACCOUNT_REPLAY", executionAuthorized: false, promotionEligible: false, finalTestEvaluated: false });
    expect(report.summary).toMatchObject({ plannedEntries: 1, executedTrades: 1, completedTrades: 1, completedNetPnl: "18.27" });
    expect(sessionResult(report, "AAA").entry?.plan?.quantity).toBe(63);
    expect(sessionResult(report, "BBB").entry?.reason).toBe("NO_CAPACITY");
    expect(report.account).toMatchObject({ cash: "7018.27", equity: "7018.27", cashReserved: "0", openRisk: "0", openAndPendingPositions: 0 });
  });
  it("arbitrates by availability then ASCII symbol, independent of input permutations", () => {
    const input = portfolioFixture(); const expected = replayPaePortfolio(input);
    input.history.sessions.reverse(); input.markets.reverse();
    const actual = replayPaePortfolio(input);
    expect(actual.sessions).toEqual(expected.sessions); expect(actual.equitySeries).toEqual(expected.equitySeries);
  });
  it("enforces the two open/pending position limit when each order is small", () => {
    const input = portfolioFixture(); input.config.policy.maxShares = 10;
    const result = replayPaePortfolio(input);
    expect(result.summary.executedTrades).toBe(2); expect(sessionResult(result, "CCC").entry?.reason).toBe("MAX_POSITIONS");
  });
  it("releases IOC remainder before admitting a later same-time opportunity", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.markets[0].quotes[1].askSize = 1;
    input.markets[1].quotes = input.markets[1].quotes.slice(1);
    const report = replayPaePortfolio(input);
    expect(sessionResult(report, "AAA").execution?.ledger?.entryQuantity).toBe(1);
    expect(sessionResult(report, "BBB").entry?.plan?.quantity).toBe(62);
    expect(report.account.cashReserved).toBe("0"); expect(report.summary.partialEntries).toBe(1);
  });
  it("reuses actual sale cash for a later opportunity and compounds account equity", () => {
    const input = portfolioFixture(["AAA", "BBB"]); delayPortfolioSignal(input, "BBB");
    const report = replayPaePortfolio(input);
    expect(report.summary.completedTrades).toBe(2); expect(report.account.equity).toBe("7036.54");
    expect(report.equitySeries.some(point => point.equity === "7018.27")).toBe(true);
  });
  it("withholds sale proceeds until an explicit declared release", () => {
    const input = portfolioFixture(["AAA", "BBB"]); delayPortfolioSignal(input, "BBB");
    input.settlement.mode = "DECLARED_RELEASES";
    const report = replayPaePortfolio(input);
    expect(sessionResult(report, "BBB").entry?.plan?.quantity).toBe(7);
    expect(Number(report.account.unsettledCash)).toBeGreaterThan(0);
    input.settlement.releases = [{ saleSessionDate: "2026-03-09", availableTime: RESEARCH_SIGNAL + 500 }];
    expect(replayPaePortfolio(input).account.unsettledCash).toBe("0");
  });
  it("charges actual nonzero fees only once in the account cash balance", () => {
    const input = portfolioFixture(["AAA"]); input.config.fees.buy.minimum = "0.1"; input.config.fees.sell.minimum = "0.1";
    const report = replayPaePortfolio(input);
    expect(report.account.cash).toBe("7018.07"); expect(report.summary.completedFees).toBe("0.2");
  });
  it("blocks admission when another position lacks a fresh executable mark", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.markets[0].quotes = input.markets[0].quotes.slice(0, 2);
    delayPortfolioSignal(input, "BBB"); input.asOf = RESEARCH_SIGNAL + 305;
    const result = replayPaePortfolio(input);
    expect(sessionResult(result, "BBB").reason).toBe("PORTFOLIO_MARK_UNAVAILABLE");
    expect(result.account).toMatchObject({ marksUsable: false, entriesBlocked: true, openAndPendingPositions: 1 });
  });
  it("requests account-wide emergency exits for combined marked losses", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.config.policy.maxShares = 30; input.execution.protectionLatencySeconds = 1.9;
    input.markets = input.markets.map(market => ({ ...market, quotes: [...market.quotes.slice(0, 2),
      { ...researchQuote(RESEARCH_SIGNAL + 3, "96.9", "96.91"), symbol: market.symbol, updateId: `${market.symbol}-loss` },
      { ...researchQuote(RESEARCH_SIGNAL + 4, "96.9", "96.91"), symbol: market.symbol, updateId: `${market.symbol}-exit` }] }));
    const report = replayPaePortfolio(input);
    expect(report.actions.some(action => action.reason === "DAILY_EMERGENCY_LOSS_LIMIT")).toBe(true);
    expect(report.summary.completedTrades).toBe(2);
    for (const row of report.sessions) expect(row.execution?.fills[1].reason).toBe("RISK_LIMIT");
    expect(Number(report.account.dayPnl)).toBeLessThanOrEqual(-105);
  });
  it("preserves open halted exposure and never fabricates flat-by-close", () => {
    const input = portfolioFixture(["AAA"]); input.markets[0].quotes[2].marketState = "HALTED";
    const report = replayPaePortfolio(input);
    expect(report.summary.unresolvedTrades).toBe(1); expect(report.account.openAndPendingPositions).toBe(1);
    expect(report.account.breaches).toContain("UNCLOSED_AT_SESSION_CLOSE");
  });
  it("defers unavailable quote payloads without changing the earlier account prefix", () => {
    const input = portfolioFixture(["AAA"]); input.asOf = RESEARCH_SIGNAL + 2.5;
    const before = replayPaePortfolio(input);
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes, { receivedTime: RESEARCH_SIGNAL + 100, bid: "bad" }] }] };
    expect(replayPaePortfolio(raw)).toEqual(before);
  });
  it("retains fills and cash when later source order is corrupt", () => {
    const input = portfolioFixture(["AAA"]); input.markets[0].quotes = [input.markets[0].quotes[0], input.markets[0].quotes[1],
      { ...input.markets[0].quotes[1], receivedTime: RESEARCH_SIGNAL + 1.5 }];
    const report = replayPaePortfolio(input);
    expect(report.sessions[0].execution?.status).toBe("DATA_ERROR");
    expect(report.sessions[0].execution?.ledger?.entryQuantity).toBe(63); expect(report.account.cash).toBe("781.27");
  });
  it("keeps an unavailable source row as a cursor barrier across replay horizons", () => {
    const input = portfolioFixture(["AAA"]);
    input.markets[0].quotes = [input.markets[0].quotes[0],
      { ...researchQuote(RESEARCH_SIGNAL + 100), symbol: "AAA", updateId: "barrier" }, input.markets[0].quotes[1]];
    input.asOf = RESEARCH_SIGNAL + 2.5;
    const early = replayPaePortfolio(input);
    input.asOf = RESEARCH_SIGNAL + 100;
    const later = replayPaePortfolio(input);
    expect(early.sessions[0].execution?.fills).toEqual([]);
    expect(later.sessions[0].execution?.fills).toEqual(early.sessions[0].execution?.fills);
  });
  it("blocks new admissions when corruption was encountered in the market phase", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.execution.entryLatencySeconds = 0; input.asOf = RESEARCH_SIGNAL + 1.1;
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [{ ...input.markets[0].quotes[0], bid: "bad" }] }, input.markets[1]] };
    const report = replayPaePortfolio(raw);
    expect(report.summary.executedTrades).toBe(0); expect(report.account.cash).toBe("7000");
  });
  it("uses the latest submission-time book rather than replaying superseded admission liquidity", () => {
    const input = portfolioFixture(["AAA"]); input.execution.entryLatencySeconds = 0; input.asOf = RESEARCH_SIGNAL + 2;
    const first = { ...input.markets[0].quotes[0], updateId: "a" };
    input.markets[0].quotes = [first, { ...first, bid: "99", ask: "99.01", updateId: "b" }];
    const report = replayPaePortfolio(input);
    expect(report.sessions[0].entry?.plan?.entryLimit).toBe("98.71");
    expect(report.sessions[0].execution).toMatchObject({ status: "UNFILLED", reason: "IOC_LIMIT_EXCEEDED", fills: [] });
  });
  it("detects conflicting source identities before any execution engine exists", () => {
    const input = portfolioFixture(["AAA"]); input.execution.entryLatencySeconds = 0; input.asOf = RESEARCH_SIGNAL + 1.1;
    const first = { ...input.markets[0].quotes[0], updateId: "same-source-update" };
    input.markets[0].quotes = [first, { ...first, bid: "98.68", ask: "98.69" }];
    const report = replayPaePortfolio(input);
    expect(report.summary.executedTrades).toBe(0); expect(report.account.cash).toBe("7000");
    expect(report.account.breaches).toContain("CONFLICTING_UPDATE_ID");
  });
  it("carries identity fingerprints from pre-signal observations into admission", () => {
    const input = portfolioFixture(["AAA"]); input.execution.entryLatencySeconds = 0;
    const observed = { ...input.markets[0].quotes[0], eventTime: RESEARCH_SIGNAL, receivedTime: RESEARCH_SIGNAL, updateId: "reused-id" };
    input.markets[0].quotes = [observed, { ...input.markets[0].quotes[0], updateId: observed.updateId }];
    const report = replayPaePortfolio(input);
    expect(report.summary.executedTrades).toBe(0); expect(report.account.breaches).toContain("CONFLICTING_UPDATE_ID");
  });
  it("accepts unchanged repeated polls without inventing new source liquidity", () => {
    const input = portfolioFixture(["AAA"]); input.execution.entryLatencySeconds = 0;
    const first = input.markets[0].quotes[0]; input.markets[0].quotes = [first, { ...first, receivedTime: first.receivedTime + 0.1 }, ...input.markets[0].quotes.slice(1)];
    const report = replayPaePortfolio(input);
    expect(report.summary.executedTrades).toBe(1); expect(report.account.breaches).not.toContain("CONFLICTING_UPDATE_ID");
    expect(report.sessions[0].execution?.fills.filter(fill => fill.side === "BUY")).toHaveLength(1);
  });
  it("rejects missing settlement configuration and FINAL-stage evaluation", () => {
    const input = portfolioFixture(); const { settlement: _settlement, ...missing } = input;
    expect(() => replayPaePortfolio(missing)).toThrow();
    expect(() => replayPaePortfolio({ ...input, stage: "FINAL" })).toThrow();
  });
});
