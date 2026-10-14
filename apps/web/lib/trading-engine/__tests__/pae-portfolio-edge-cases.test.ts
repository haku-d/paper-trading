import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it } from "vitest";
import { replayPaePortfolio } from "../pae-portfolio";
import { parsePaePortfolioInput } from "../pae-portfolio-config";
import { portfolioFixture, delayPortfolioSignal } from "./pae-portfolio-fixtures";
import { RESEARCH_OPEN, RESEARCH_SIGNAL, researchQuote } from "./pae-research-fixtures";

const D = Decimal.clone({ precision: 128 });
type Input = ReturnType<typeof portfolioFixture>;
type Report = ReturnType<typeof replayPaePortfolio>;
const result = (report: Report, symbol: string, date = "2026-03-09") =>
  report.sessions.find(row => row.session.symbol === symbol && row.session.sessionDate === date)!;
const quote = (symbol: string, time: number, bid = "98.69", ask = "98.70", size = 1000) =>
  ({ ...researchQuote(time, bid, ask, size), symbol, updateId: `${symbol}-${time}` });

function opportunity(symbol: string, date: string) {
  const input = portfolioFixture([symbol]);
  const open = Date.parse(`${date}T${date < "2026-03-08" ? "14" : "13"}:30:00Z`) / 1000;
  const shift = open - RESEARCH_OPEN;
  const row = input.history.sessions[0];
  row.session = { ...row.session, sessionDate: date, openTime: open, closeTime: open + 23400 };
  row.bars = row.bars.map(bar => ({ ...bar, time: bar.time + shift, receivedTime: bar.receivedTime + shift }));
  const market = input.markets[0];
  market.sessionDate = date;
  market.quotes = market.quotes.map(item => ({ ...item, eventTime: item.eventTime + shift,
    receivedTime: item.receivedTime + shift, updateId: `${date}-${item.updateId}` }));
  return { row, market };
}

function nextDay(input: Input, symbol = "BBB", date = "2026-03-10") {
  const next = opportunity(symbol, date);
  input.history.sessions.push(next.row);
  input.markets.push(next.market);
  input.asOf = next.row.session.closeTime + 1;
  return next;
}

function noSignal(row: Input["history"]["sessions"][number]) {
  row.bars = row.bars.map(bar => ({ ...bar, open: 100, high: 100, low: 100, close: 100 }));
}

function permutations<T>(items: T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index)).map(rest => [item, ...rest]));
}

// Compare economic results separately from source row indexes, which intentionally
// identify different recorded rows after a same-receipt permutation.
function economics(report: Report) {
  return { account: report.account, actions: report.actions, equitySeries: report.equitySeries,
    sessions: report.sessions.map(row => ({ symbol: row.session.symbol, stage: row.stage, reason: row.reason,
      plan: row.entry?.plan, fills: row.execution?.fills, ledger: row.execution?.ledger,
      status: row.execution?.status, attemptConsumed: row.execution?.attemptConsumed })) };
}

describe("portfolio session rollover and settlement", () => {
  it("compounds settled cash into day-two sizing and resets only daily PnL", () => {
    const input = portfolioFixture(["AAA"]);
    nextDay(input);
    const report = replayPaePortfolio(input);
    const opening = report.equitySeries.find(point => point.time === RESEARCH_OPEN + 86400)!;
    expect(opening).toMatchObject({ sessionDate: "2026-03-10", cash: "7018.27", equity: "7018.27",
      sessionStartEquity: "7018.27", dayPnl: "0", equityHighWater: "7018.27" });
    expect(result(report, "BBB", "2026-03-10").entry?.plan?.quantity).toBe(63);
    expect(report.account).toMatchObject({ cash: "7036.54", sessionStartEquity: "7018.27", dayPnl: "18.27",
      equityHighWater: "7036.54", openAndPendingPositions: 0 });
  });

  it("retains the prior high-water after a losing day and a no-trade rollover", () => {
    const input = portfolioFixture(["AAA"]);
    const losing = nextDay(input);
    losing.market.quotes[2] = quote("BBB", losing.row.session.openTime + 3903, "98.5", "98.51");
    losing.market.quotes.push(quote("BBB", losing.row.session.openTime + 3904, "98.5", "98.51"));
    const idle = nextDay(input, "CCC", "2026-03-11"); noSignal(idle.row); idle.market.quotes = [];
    const report = replayPaePortfolio(input);
    expect(report.account).toMatchObject({ cash: "7004.41", equityHighWater: "7018.27", dayPnl: "0",
      sessionStartEquity: "7004.41", sessionDate: "2026-03-11" });
    expect(new D(report.account.maxObservedDrawdownFraction).gt(0)).toBe(true);
    expect(result(report, "CCC", "2026-03-11").stage).toBe("NO_SIGNAL");
  });

  it("keeps a data-error suspension across later valid sessions", () => {
    const input = portfolioFixture(["AAA"]);
    input.markets[0].quotes = [{ ...input.markets[0].quotes[0], symbol: "WRONG" }];
    nextDay(input);
    const report = replayPaePortfolio(input);
    expect(report.account).toMatchObject({ suspended: true, entriesBlocked: true, sessionDate: "2026-03-10", cash: "7000" });
    expect(report.account.breaches).toContain("INVALID_QUOTE_PAYLOAD_OR_ROUTING");
    expect(result(report, "BBB", "2026-03-10").entry?.reason).toBe("KILL_SWITCH");
    expect(report.actions.filter(action => action.type === "ADMISSION")).toEqual([]);
  });

  it("does not open a second trade in a symbol with unresolved overnight residual", () => {
    const input = portfolioFixture(["AAA"]);
    input.markets[0].quotes[2].marketState = "HALTED";
    const next = nextDay(input, "AAA");
    next.market.quotes = next.market.quotes.map(item => ({ ...item, bidSize: 0 }));
    const report = replayPaePortfolio(input);
    expect(result(report, "AAA").execution?.ledger?.positionQuantity).toBe(63);
    expect(result(report, "AAA", "2026-03-10").execution).toBeNull();
    expect(report.actions.filter(action => action.type === "ADMISSION")).toHaveLength(1);
    expect(report.account.openAndPendingPositions).toBe(1);
    expect(report.account.breaches).toContain("UNCLOSED_AT_SESSION_CLOSE");
  });

  it.each([true, false])("releases prior-day net sale proceeds before next-day admission (release=%s)", release => {
    const input = portfolioFixture(["AAA"]); input.settlement.mode = "DECLARED_RELEASES";
    const next = nextDay(input);
    if (release) input.settlement.releases = [{ saleSessionDate: "2026-03-09", availableTime: next.market.quotes[0].receivedTime }];
    const report = replayPaePortfolio(input);
    expect(result(report, "BBB", "2026-03-10").entry?.plan?.quantity).toBe(release ? 63 : 7);
    const admission = report.equitySeries.filter(point => point.time === next.market.quotes[0].receivedTime);
    expect(admission[0].unsettledCash).toBe(release ? "0" : "6237");
    expect(admission[0].cashAvailable).toBe(release ? "7018.27" : "781.27");
    expect(report.account.unsettledCash).toBe(release ? "6237" : "6930");
  });

  it("does not apply an unavailable release to an earlier account prefix", () => {
    const input = portfolioFixture(["AAA"]); input.settlement.mode = "DECLARED_RELEASES";
    const before = replayPaePortfolio(input);
    input.settlement.releases = [{ saleSessionDate: "2026-03-09", availableTime: input.asOf + 86400 }];
    const after = replayPaePortfolio(input);
    expect(after.account).toEqual(before.account);
    expect(after.equitySeries).toEqual(before.equitySeries);
    expect(after.account).toMatchObject({ cash: "7018.27", unsettledCash: "6237", cashAvailable: "781.27" });
  });

  it.each([RESEARCH_SIGNAL + 2, RESEARCH_SIGNAL + 3])("suspends an invalid release at/before the sale (%s)", availableTime => {
    const input = portfolioFixture(["AAA"]); input.settlement.mode = "DECLARED_RELEASES";
    input.settlement.releases = [{ saleSessionDate: "2026-03-09", availableTime }]; nextDay(input);
    const report = replayPaePortfolio(input);
    expect(report.account).toMatchObject({ suspended: true, unsettledCash: "6237", cashAvailable: "781.27" });
    expect(report.account.breaches.some(reason => reason.startsWith("INVALID_SETTLEMENT_RELEASE:"))).toBe(true);
    expect(result(report, "BBB", "2026-03-10").execution).toBeNull();
  });

  it("starts and closes a no-trade calendar day without inventing orders or PnL", () => {
    const input = portfolioFixture(["AAA"]); noSignal(input.history.sessions[0]); input.markets = [];
    const report = replayPaePortfolio(input);
    expect(report.sessions[0]).toMatchObject({ stage: "NO_SIGNAL", entry: null, execution: null });
    expect(report.account).toMatchObject({ sessionStartEquity: "7000", dayPnl: "0", cash: "7000", equityHighWater: "7000" });
    expect(report.equitySeries.map(point => point.time)).toEqual([RESEARCH_OPEN, RESEARCH_OPEN + 23400, input.asOf]);
    expect(report.actions).toEqual([]);
  });

  it("uses an early close's emergency deadline and preserves unexecutable residual", () => {
    const input = portfolioFixture(["AAA"]); const row = input.history.sessions[0];
    row.session.closeTime = RESEARCH_OPEN + 12600; row.bars = row.bars.slice(0, 42);
    input.asOf = row.session.closeTime + 1;
    input.markets[0].quotes = input.markets[0].quotes.slice(0, 2);
    input.markets[0].quotes.push({ ...quote("AAA", row.session.closeTime - 600), marketState: "HALTED" });
    const report = replayPaePortfolio(input);
    expect(report.equitySeries.some(point => point.time === row.session.closeTime - 600)).toBe(true);
    expect(report.account.openAndPendingPositions).toBe(1);
    expect(report.sessions[0].execution?.ledger?.positionQuantity).toBe(63);
    expect(report.account.breaches).toContain("UNCLOSED_AT_SESSION_CLOSE");
  });
});

describe("portfolio account risk and accepted attempts", () => {
  it("does not reset drawdown suspension or high-water on a later no-trade day", () => {
    const input = portfolioFixture(["AAA"]);
    input.markets[0].quotes = [...input.markets[0].quotes.slice(0, 2),
      quote("AAA", RESEARCH_SIGNAL + 3, "92", "92.01"), quote("AAA", RESEARCH_SIGNAL + 4, "92", "92.01")];
    const next = nextDay(input); noSignal(next.row); next.market.quotes = [];
    const report = replayPaePortfolio(input);
    expect(report.account).toMatchObject({ suspended: true, entriesBlocked: true, equityHighWater: "7000",
      sessionStartEquity: "6576.64", cash: "6576.64", dayPnl: "0", emergencyFlatten: false });
    expect(report.account.breaches).toContain("DRAWDOWN_STOP");
    expect(new D(report.account.maxObservedDrawdownFraction).gte("0.05")).toBe(true);
    expect(result(report, "BBB", "2026-03-10").execution).toBeNull();
  });
  it("blocks new entries at the daily marked loss limit without emergency-flattening", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.config.policy.maxShares = 30;
    delayPortfolioSignal(input, "BBB"); input.asOf = RESEARCH_SIGNAL + 302;
    input.markets[0].quotes = [...input.markets[0].quotes.slice(0, 2),
      quote("AAA", RESEARCH_SIGNAL + 301, "96.3", "96.31")];
    const report = replayPaePortfolio(input);
    expect(report.account).toMatchObject({ entriesBlocked: true, emergencyFlatten: false, suspended: false, dayPnl: "-72.3" });
    expect(result(report, "BBB").reason).toBe("ACCOUNT_ENTRIES_BLOCKED");
    expect(result(report, "BBB").execution).toBeNull();
    expect(report.actions.some(action => action.reason === "DAILY_EMERGENCY_LOSS_LIMIT")).toBe(false);
  });

  it("cancels a pending IOC on emergency loss once and never retries it", () => {
    const input = portfolioFixture(["AAA", "BBB", "CCC"]); input.config.policy.maxShares = 30;
    input.execution.entryLatencySeconds = 0.5; input.execution.protectionLatencySeconds = 1.9;
    input.markets[2].quotes = [quote("CCC", RESEARCH_SIGNAL + 3.5), quote("CCC", RESEARCH_SIGNAL + 4)];
    input.markets[1].quotes = [quote("BBB", RESEARCH_SIGNAL + 2.1), quote("BBB", RESEARCH_SIGNAL + 2.4),
      quote("BBB", RESEARCH_SIGNAL + 3), quote("BBB", RESEARCH_SIGNAL + 4)];
    input.markets[0].quotes = [quote("AAA", RESEARCH_SIGNAL + 1.1), quote("AAA", RESEARCH_SIGNAL + 2),
      quote("AAA", RESEARCH_SIGNAL + 2.4, "95", "95.01"), quote("AAA", RESEARCH_SIGNAL + 3, "95", "95.01")];
    const report = replayPaePortfolio(input);
    const cancelled = result(report, "BBB").execution!;
    expect(cancelled).toMatchObject({ status: "UNFILLED", reason: "DAILY_EMERGENCY_LOSS_LIMIT", attemptConsumed: true,
      cancelledEntryQuantity: 30, fills: [], ledger: { cashReserved: "0", positionQuantity: 0 } });
    expect(report.actions.filter(action => action.type === "ADMISSION" && action.symbol === "BBB")).toHaveLength(1);
    expect(report.account.emergencyFlatten).toBe(true);
    expect(result(report, "AAA").execution?.fills.at(-1)?.reason).toBe("RISK_LIMIT");
  });

  it("enforces combined emergency loss even when neither position individually loses 1.5%", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.config.policy.maxShares = 30;
    input.execution.protectionLatencySeconds = 1.9;
    input.markets.forEach(market => { market.quotes = [...market.quotes.slice(0, 2),
      quote(market.symbol, RESEARCH_SIGNAL + 3, "96.9", "96.91"), quote(market.symbol, RESEARCH_SIGNAL + 4, "96.9", "96.91")]; });
    const report = replayPaePortfolio(input);
    expect(report.actions.filter(action => action.reason === "DAILY_EMERGENCY_LOSS_LIMIT")).toHaveLength(1);
    expect(report.account).toMatchObject({ emergencyFlatten: true, cash: "6890.8", dayPnl: "-109.2", openAndPendingPositions: 0 });
    for (const row of report.sessions) {
      expect(row.execution?.fills.at(-1)?.reason).toBe("RISK_LIMIT");
      expect(new D(row.execution!.ledger!.netTradePnl!).gt(-105)).toBe(true);
    }
  });

  it("does not queue an economically rejected candidate for later better prices", () => {
    const input = portfolioFixture(["AAA"]); input.markets[0].quotes[0] = quote("AAA", RESEARCH_SIGNAL + 1.1, "98.83", "98.84");
    const report = replayPaePortfolio(input);
    expect(report.sessions[0].entry?.plan).toBeNull();
    expect(report.sessions[0].execution).toBeNull(); expect(report.actions).toEqual([]);
    expect(report.account.cash).toBe("7000");
  });

  it("preserves exposure and cash after protection rejection with no executable recovery", () => {
    const input = portfolioFixture(["AAA"]); input.execution.protectionOutcome = "REJECTED";
    input.markets[0].quotes = input.markets[0].quotes.slice(0, 2);
    const report = replayPaePortfolio(input);
    expect(report.account).toMatchObject({ suspended: true, cash: "781.27", openAndPendingPositions: 1 });
    expect(report.account.breaches).toContain("PROTECTION_REJECTED");
    expect(report.sessions[0].execution?.fills).toHaveLength(1);
    expect(report.sessions[0].execution?.ledger?.positionQuantity).toBe(63);
  });

  it("preserves bought shares, frozen risk and cash after malformed observed execution data", () => {
    const input = portfolioFixture(["AAA"]);
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes.slice(0, 2),
      { receivedTime: RESEARCH_SIGNAL + 3, eventTime: RESEARCH_SIGNAL + 3, updateId: "later-corrupt", bid: "bad" }] }] };
    const report = replayPaePortfolio(raw);
    expect(report.account).toMatchObject({ suspended: true, entriesBlocked: true, cash: "781.27", openAndPendingPositions: 1 });
    expect(report.sessions[0].execution).toMatchObject({ status: "DATA_ERROR", fills: [expect.objectContaining({ side: "BUY", quantity: 63 })],
      ledger: { entryQuantity: 63, positionQuantity: 63, cashReserved: "0" } });
    expect(new D(report.account.openRisk).gt(0)).toBe(true);
  });
});

describe("portfolio exact budgets, fees and causal arbitration", () => {
  it.each(["riskPerTradeFraction", "aggregateRiskFraction", "grossExposureFraction"] as const)
    ("accepts exact %s capacity and removes one share just below it", field => {
      const input = portfolioFixture(["AAA"]); input.initialCash = "10000";
      input.config.policy[field] = field === "grossExposureFraction" ? "0.0996971" : "0.00017";
      input.asOf = RESEARCH_SIGNAL + 1.2;
      const exact = replayPaePortfolio(input); const plan = exact.sessions[0].entry!.plan!;
      expect(plan).toMatchObject({ quantity: 10, entryLimit: "98.71", stop: "98.55", target: "99",
        plannedLoss: "1.7", plannedReward: "2.9", cashReservation: "996.971" });
      expect(exact.account).toMatchObject({ cashReserved: "996.971", openRisk: "1.7", grossExposure: "996.971" });
      input.config.policy[field] = field === "grossExposureFraction" ? "0.099697099999" : "0.000169999999";
      expect(replayPaePortfolio(input).sessions[0].entry?.plan?.quantity).toBe(9);
    });

  it("rejects minimum tickets that make every feasible quantity fail net RR", () => {
    const input = portfolioFixture(["AAA"]); input.config.fees.buy.minimum = "1"; input.config.fees.sell.minimum = "1";
    const report = replayPaePortfolio(input);
    expect(report.sessions[0].entry).toMatchObject({ status: "REJECTED", reason: "NET_REWARD_RISK_TOO_LOW", plan: null });
    expect(report.sessions[0].execution).toBeNull();
    expect(report.account).toMatchObject({ cash: "7000", cashReserved: "0", openAndPendingPositions: 0 });
  });
  it.each(["0", "0.05", "0.1"])("charges minimum tickets exactly once (minimum=%s)", minimum => {
    const input = portfolioFixture(["AAA"]); input.config.fees.buy.minimum = minimum; input.config.fees.sell.minimum = minimum;
    const report = replayPaePortfolio(input); const row = report.sessions[0]; const plan = row.entry!.plan!;
    const execution = row.execution!; const buys = execution.fills.filter(fill => fill.side === "BUY");
    const sells = execution.fills.filter(fill => fill.side === "SELL");
    const spent = buys.reduce((sum, fill) => sum.plus(fill.notional).plus(fill.feeDelta), new D(0));
    const proceeds = sells.reduce((sum, fill) => sum.plus(fill.notional).minus(fill.feeDelta), new D(0));
    expect(report.account.cash).toBe(new D(input.initialCash).minus(spent).plus(proceeds).toFixed());
    expect(report.summary.completedFees).toBe(new D(minimum).times(2).toFixed());
    expect(new D(plan.plannedLoss).lte(new D(input.initialCash).times("0.005"))).toBe(true);
    expect(new D(plan.cashReservation).lte(new D(input.initialCash).times("0.9"))).toBe(true);
    expect(report.account).toMatchObject({ cashReserved: "0", openRisk: "0", grossExposure: "0" });
    if (minimum === "0") expect(report.account.cash).toBe("7018.27");
  });

  it("reserves exact cash including the one-percent buffer while an IOC is pending", () => {
    const input = portfolioFixture(["AAA"]); input.asOf = RESEARCH_SIGNAL + 1.2;
    const report = replayPaePortfolio(input); const plan = report.sessions[0].entry!.plan!;
    const required = new D(plan.entryLimit).times(plan.quantity).times("1.01");
    expect(report.account.cashReserved).toBe(required.toFixed());
    expect(report.account.cashAvailable).toBe(new D("7000").minus(required).toFixed());
    expect(report.account.grossExposure).toBe(required.toFixed());
    expect(report.account.openRisk).toBe(plan.plannedLoss);
    expect(report.sessions[0].execution).toMatchObject({ status: "WAITING_FOR_ENTRY", attemptConsumed: true, fills: [] });
  });

  it("uses earliest signal availability before quote arrival among three candidates", () => {
    const input = portfolioFixture(["AAA", "BBB", "CCC"]); input.config.policy.maxShares = 10;
    input.history.sessions[0].bars[12].receivedTime += 1.4;
    input.markets[0].quotes[0] = quote("AAA", RESEARCH_SIGNAL + 1.5);
    input.markets[1].quotes[0] = quote("BBB", RESEARCH_SIGNAL + 1.5);
    input.markets[2].quotes[0] = quote("CCC", RESEARCH_SIGNAL + 1.5);
    const report = replayPaePortfolio(input);
    expect(report.actions.filter(action => action.type === "ADMISSION").map(action => action.symbol)).toEqual(["BBB", "CCC"]);
    expect(result(report, "AAA").entry?.reason).toBe("MAX_POSITIONS");
    for (const rows of permutations(input.history.sessions)) {
      expect(economics(replayPaePortfolio({ ...input, history: { ...input.history, sessions: rows }, markets: [...input.markets].reverse() })))
        .toEqual(economics(report));
    }
  });

  it("admits a later-available symbol when the earlier candidate has not received a quote", () => {
    const input = portfolioFixture(["AAA", "BBB", "CCC"]);
    input.history.sessions[1].bars[12].receivedTime += 1.05;
    input.markets[0].quotes[0] = quote("AAA", RESEARCH_SIGNAL + 1.8);
    input.markets[2].quotes[0] = quote("CCC", RESEARCH_SIGNAL + 1.9);
    const report = replayPaePortfolio(input);
    expect(report.actions.filter(action => action.type === "ADMISSION").map(action => action.symbol)).toEqual(["BBB"]);
    expect(result(report, "AAA").entry?.reason).toBe("NO_CAPACITY");
  });

  it.each(["eventTime", "updateId"])("globally orders equal receipts by %s before symbol", tie => {
    const input = portfolioFixture(["AAA", "BBB"]); input.config.policy.maxShares = 10;
    const time = RESEARCH_SIGNAL + 3;
    const first = { ...quote("BBB", time, "99", "99.01"), eventTime: tie === "eventTime" ? time - 0.5 : time, updateId: "A-first" };
    const second = { ...quote("AAA", time, "98.69", "98.70"), updateId: "Z-second" };
    input.markets[0].quotes[2] = second; input.markets[1].quotes[2] = first;
    const report = replayPaePortfolio(input);
    const snapshots = report.equitySeries.filter(point => point.time === time);
    // BBB's earlier source event closes its target before AAA's market update.
    expect(snapshots[0].cash).toBe("6015.8");
    expect(snapshots[0].openAndPendingPositions).toBe(1);
    expect(economics(replayPaePortfolio({ ...input, markets: [...input.markets].reverse(),
      history: { ...input.history, sessions: [...input.history.sessions].reverse() } }))).toEqual(economics(report));
  });

  it("uses ASCII symbol to resolve exact global event-time/source-ID ties", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.config.policy.maxShares = 10;
    input.markets.forEach(market => { market.quotes[2] = { ...quote(market.symbol, RESEARCH_SIGNAL + 3, "99", "99.01"), updateId: "same-source-id" }; });
    const report = replayPaePortfolio(input);
    expect(report.equitySeries.filter(point => point.time === RESEARCH_SIGNAL + 3)[0].cash).toBe("6015.8");
    expect(report.summary.completedTrades).toBe(2);
  });

  it("does not consume unchanged source liquidity twice, but accepts a new update", () => {
    const input = portfolioFixture(["AAA"]); input.config.policy.maxShares = 10;
    const target = quote("AAA", RESEARCH_SIGNAL + 3, "99", "99.01", 3);
    input.markets[0].quotes = [...input.markets[0].quotes.slice(0, 2), target,
      { ...target, receivedTime: target.receivedTime + 0.5 },
      { ...target, eventTime: target.eventTime + 1, receivedTime: target.receivedTime + 1, updateId: "new-liquidity" }];
    input.asOf = RESEARCH_SIGNAL + 4;
    const report = replayPaePortfolio(input);
    expect(report.sessions[0].execution?.fills.map(fill => [fill.side, fill.quantity])).toEqual([["BUY", 10], ["SELL", 3], ["SELL", 3]]);
    expect(report.sessions[0].execution?.ledger?.positionQuantity).toBe(4);
    expect(report.account).toMatchObject({ cash: "6606.9", openAndPendingPositions: 1 });
  });

  it("ignores all future quote payloads and future bars at an earlier horizon", () => {
    const input = portfolioFixture(["AAA"]); input.asOf = RESEARCH_SIGNAL + 2.5;
    const before = replayPaePortfolio(input);
    const raw = { ...input, markets: [{ ...input.markets[0], quotes: [...input.markets[0].quotes.slice(0, 2),
      { receivedTime: input.asOf + 1, bid: "future-corrupt" }, { receivedTime: input.asOf + 2 }] }],
      history: { ...input.history, sessions: input.history.sessions.map(row => ({ ...row,
        bars: row.bars.map(bar => bar.receivedTime > input.asOf ? { ...bar, close: 1, volume: 999999 } : bar) })) } };
    expect(replayPaePortfolio(raw)).toEqual(before);
  });

  it("keeps same-receipt fill economics invariant when a later receipt is corrupt", () => {
    const input = portfolioFixture(["AAA"]); input.execution.entryLatencySeconds = 0;
    const early = { ...quote("AAA", RESEARCH_SIGNAL + 1.1), eventTime: RESEARCH_SIGNAL + 1.05, updateId: "A" };
    const late = { ...early, eventTime: RESEARCH_SIGNAL + 1.1, updateId: "B" };
    const corrupt = { receivedTime: RESEARCH_SIGNAL + 2, eventTime: RESEARCH_SIGNAL + 2, updateId: "corrupt", bid: "bad" };
    const reports = permutations([early, late]).map(batch => replayPaePortfolio({ ...input,
      markets: [{ ...input.markets[0], quotes: [...batch, corrupt] }] }));
    expect(economics(reports[0])).toEqual(economics(reports[1]));
    expect(reports[0].sessions[0].execution).toMatchObject({ status: "DATA_ERROR", ledger: { entryQuantity: 63, positionQuantity: 63 } });
    expect(reports[0].account.cash).toBe("781.27");
  });
});

describe("portfolio admission data, schemas and research boundaries", () => {
  it("preserves an already-admitted fill across corrupt same-receipt permutations", () => {
    const input = portfolioFixture(["AAA"]); input.execution.entryLatencySeconds = 0;
    const admitted = quote("AAA", RESEARCH_SIGNAL + 1.1);
    const good = quote("AAA", RESEARCH_SIGNAL + 2);
    const bad = { ...good, eventTime: good.eventTime + 0.01, updateId: "corrupt-later", bid: "bad" };
    const reports = permutations([good, bad]).map(batch => replayPaePortfolio({ ...input,
      markets: [{ ...input.markets[0], quotes: [admitted, ...batch] }] }));
    expect(economics(reports[0])).toEqual(economics(reports[1]));
    expect(reports[0].sessions[0].execution).toMatchObject({ status: "DATA_ERROR",
      fills: [expect.objectContaining({ side: "BUY", quantity: 63 })], ledger: { positionQuantity: 63 } });
    expect(reports[0].account).toMatchObject({ cash: "781.27", suspended: true, openAndPendingPositions: 1 });
  });

  it("does not admit any row from a same-receipt batch with unorderable metadata", () => {
    const input = portfolioFixture(["AAA"]); const good = input.markets[0].quotes[0];
    for (const batch of permutations<unknown>([good, { ...good, eventTime: "bad", updateId: "corrupt" }])) {
      const report = replayPaePortfolio({ ...input, markets: [{ ...input.markets[0], quotes: batch }] });
      expect(report.sessions[0]).toMatchObject({ stage: "ADMISSION_DATA_ERROR", reason: "INVALID_QUOTE_ORDER_METADATA", execution: null });
      expect(report.account).toMatchObject({ cash: "7000", suspended: true });
    }
  });

  it("replays PAE-B with 20 explicit prior slot references, never an inferred calendar", () => {
    const input = portfolioFixture(["AAA"]); input.candidate.variant = "PAE-B";
    const dates = ["2026-02-06", "2026-02-09", "2026-02-10", "2026-02-11", "2026-02-12", "2026-02-13",
      "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23", "2026-02-24", "2026-02-25",
      "2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"];
    input.history.sessions[0].bars[12] = { ...input.history.sessions[0].bars[12], open: 98.8, high: 99.2, low: 98.8, close: 99.1, volume: 300 };
    const references = dates.map(date => {
      const { row } = opportunity("AAA", date);
      row.bars = row.bars.slice(12, 18).map(bar => ({ ...bar, volume: 200 })); return row;
    });
    input.markets[0].quotes = [quote("AAA", RESEARCH_SIGNAL + 1.1, "99.09", "99.10"),
      quote("AAA", RESEARCH_SIGNAL + 2, "99.09", "99.10"), quote("AAA", RESEARCH_SIGNAL + 3, "99.60", "99.61")];
    const history = { ...input.history, sessions: [...references, { ...input.history.sessions[0], priorSessionDates: dates }] };
    const report = replayPaePortfolio({ ...input, history });
    expect(result(report, "AAA")).toMatchObject({ stage: "EXECUTION", signal: { signal: { volumeBaseline: {
      status: "AVAILABLE", sampleCount: 20, meanVolume: 200, sessionDates: dates } } },
      execution: { status: "CLOSED", ledger: { positionQuantity: 0 } } });
    expect(replayPaePortfolio({ ...input, history: { ...history, sessions: [...history.sessions].reverse() } })).toEqual(report);
    const missingCalendar = replayPaePortfolio({ ...input, history: { ...history,
      sessions: history.sessions.map(({ session, bars }) => ({ session, bars })) } });
    expect(result(missingCalendar, "AAA")).toMatchObject({ stage: "NO_SIGNAL", entry: null, execution: null });
    expect(result(missingCalendar, "AAA").signal.evaluations[0].volumeBaseline?.reason).toBe("CALENDAR_UNAVAILABLE");
  });
  it("reports missing streams separately from no signal", () => {
    const input = portfolioFixture(["AAA", "BBB"]); input.markets = []; noSignal(input.history.sessions[1]);
    const report = replayPaePortfolio(input);
    expect(result(report, "AAA")).toMatchObject({ stage: "MARKET_DATA_MISSING", reason: "QUOTE_STREAM_MISSING", execution: null });
    expect(result(report, "BBB")).toMatchObject({ stage: "NO_SIGNAL", execution: null });
  });

  it("waits for a quote then expires at the exclusive admission deadline", () => {
    const input = portfolioFixture(["AAA"]); input.markets[0].quotes = [];
    input.asOf = RESEARCH_SIGNAL + 2;
    expect(replayPaePortfolio(input).sessions[0].entry?.status).toBe("WAITING_FOR_QUOTE");
    input.asOf = RESEARCH_SIGNAL + 5; input.markets[0].quotes = [quote("AAA", input.asOf)];
    const report = replayPaePortfolio(input);
    expect(report.sessions[0].entry?.plan).toBeNull(); expect(report.sessions[0].execution).toBeNull();
    expect(report.account.cash).toBe("7000");
  });

  it("skips halted, pre-decision and crossed quotes before the first valid quote", () => {
    const input = portfolioFixture(["AAA"]);
    input.markets[0].quotes = [quote("AAA", RESEARCH_SIGNAL + 0.5),
      { ...quote("AAA", RESEARCH_SIGNAL + 1.1), marketState: "HALTED" },
      quote("AAA", RESEARCH_SIGNAL + 1.2, "98.71", "98.70"), quote("AAA", RESEARCH_SIGNAL + 1.3),
      quote("AAA", RESEARCH_SIGNAL + 2), quote("AAA", RESEARCH_SIGNAL + 3, "99", "99.01")];
    const report = replayPaePortfolio(input);
    expect(report.actions.find(action => action.type === "ADMISSION")?.time).toBe(RESEARCH_SIGNAL + 1.3);
    expect(report.sessions[0].entry?.quoteRejections).toHaveLength(1);
    expect(report.summary.completedTrades).toBe(1);
  });

  it.each([
    { receivedTime: "bad" },
    { receivedTime: RESEARCH_SIGNAL + 1.1, eventTime: "bad", updateId: "bad" },
    { receivedTime: RESEARCH_SIGNAL + 1.1, eventTime: RESEARCH_SIGNAL + 1.1, updateId: "bad", bid: "bad" },
  ])("fails closed for an observed malformed admission row: %j", bad => {
    const input = portfolioFixture(["AAA"]);
    const report = replayPaePortfolio({ ...input, markets: [{ ...input.markets[0], quotes: [bad] }] });
    expect(report.sessions[0].stage).toBe("ADMISSION_DATA_ERROR");
    expect(report.sessions[0].execution).toBeNull();
    expect(report.account).toMatchObject({ suspended: true, cash: "7000" });
  });

  it("rejects decreasing receipt order before an accepted entry", () => {
    const input = portfolioFixture(["AAA"]);
    input.markets[0].quotes = [quote("AAA", RESEARCH_SIGNAL + 0.9), quote("AAA", RESEARCH_SIGNAL + 0.8)];
    const report = replayPaePortfolio(input);
    expect(report.sessions[0]).toMatchObject({ stage: "ADMISSION_DATA_ERROR", reason: "OUT_OF_ORDER_QUOTES", execution: null });
    expect(report.account.cash).toBe("7000");
  });

  it("bounds nonterminal admission checks at 1000", () => {
    const input = portfolioFixture(["AAA"]);
    const rows = Array.from({ length: 1001 }, (_, i) => ({ ...quote("AAA", RESEARCH_SIGNAL + 1.1, "98.71", "98.70"), updateId: `crossed-${i}` }));
    const accepted = replayPaePortfolio({ ...input, asOf: RESEARCH_SIGNAL + 2, markets: [{ ...input.markets[0], quotes: rows.slice(0, 1000) }] });
    expect(accepted.sessions[0].entry?.status).toBe("WAITING_FOR_QUOTE");
    const excess = replayPaePortfolio({ ...input, asOf: RESEARCH_SIGNAL + 2, markets: [{ ...input.markets[0], quotes: rows }] });
    expect(excess.sessions[0]).toMatchObject({ stage: "ADMISSION_DATA_ERROR", reason: "ADMISSION_WORKLOAD_LIMIT", execution: null });
  });

  it.each(["DEVELOPMENT", "VALIDATION"])("withholds malformed final outcomes during %s", stage => {
    const input = portfolioFixture(["AAA"]); input.stage = stage;
    const baseline = replayPaePortfolio(input);
    const report = replayPaePortfolio({ ...input, history: { ...input.history, sessions: [...input.history.sessions,
      { session: { sessionDate: "2026-05-01" }, bars: "secret-final" },
      { session: { sessionDate: "2026-06-01" }, bars: null }] } });
    expect(report).toEqual(baseline);
    expect(report).toMatchObject({ finalTestEvaluated: false, promotionEligible: false, executionAuthorized: false });
    expect(report.warnings).toContain("FINAL_TEST_WITHHELD");
  });

  it("starts only validation sessions while retaining development as reference history", () => {
    const input = portfolioFixture(["AAA"]); input.stage = "VALIDATION"; nextDay(input, "BBB", "2026-04-02");
    const report = replayPaePortfolio(input);
    expect(report.sessions.map(row => row.session.symbol)).toEqual(["BBB"]);
    expect(report.account).toMatchObject({ sessionDate: "2026-04-02", sessionStartEquity: "7000", cash: "7018.27" });
    expect(report.actions.filter(action => action.type === "ADMISSION")).toHaveLength(1);
  });

  it.each(["FINAL", "TRAINING", null])("rejects unsupported or final stage %j", stage => {
    expect(() => replayPaePortfolio({ ...portfolioFixture(["AAA"]), stage })).toThrow("Invalid PAE portfolio input");
  });

  it.each([
    { mode: "IMMEDIATE_REUSE", releases: [{ saleSessionDate: "2026-03-09", availableTime: RESEARCH_OPEN }] },
    { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-02-30", availableTime: RESEARCH_OPEN }] },
    { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-03-09", availableTime: -1 }] },
    { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-03-09", availableTime: Infinity }] },
    { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-03-09", availableTime: 8.64e12 + 1 }] },
    { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-03-09", availableTime: RESEARCH_OPEN },
      { saleSessionDate: "2026-03-09", availableTime: RESEARCH_OPEN + 1 }] },
    { mode: "DECLARED_RELEASES", releases: [], extra: true },
    { mode: "DECLARED_RELEASES", releases: [{ saleSessionDate: "2026-03-09", availableTime: RESEARCH_OPEN, extra: true }] },
    { mode: "UNDECLARED", releases: [] },
  ])("rejects malformed settlement declarations: %j", settlement => {
    expect(() => parsePaePortfolioInput({ ...portfolioFixture(["AAA"]), settlement })).toThrow("Invalid PAE portfolio input");
  });

  it("rejects missing settlement, unknown fields and malformed calendar routing", () => {
    const input = portfolioFixture(["AAA"]); const { settlement: _settlement, ...missing } = input;
    expect(() => replayPaePortfolio(missing)).toThrow("Invalid PAE portfolio input");
    expect(() => replayPaePortfolio({ ...input, portfolio: { cash: "7000" } })).toThrow("Invalid PAE portfolio input");
    expect(() => replayPaePortfolio({ ...input, history: { ...input.history, sessions: [{ session: { sessionDate: "2026-02-30" } }] } }))
      .toThrow("Invalid PAE research history routing");
  });

  it("rejects inconsistent open/close calendars across symbols sharing a session date", () => {
    const input = portfolioFixture(["AAA", "BBB"]);
    input.history.sessions[1].session.closeTime -= 300; input.history.sessions[1].bars.pop();
    expect(() => replayPaePortfolio(input)).toThrow("Inconsistent shared-account session calendar");
  });

  it("bounds declared release count without applying unavailable releases", () => {
    const input = portfolioFixture(["AAA"]);
    const releases = Array.from({ length: 1000 }, (_, i) => ({ saleSessionDate: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10),
      availableTime: RESEARCH_OPEN + 1e9 + i }));
    expect(parsePaePortfolioInput({ ...input, settlement: { mode: "DECLARED_RELEASES", releases } }).settlement.releases).toHaveLength(1000);
    expect(() => parsePaePortfolioInput({ ...input, settlement: { mode: "DECLARED_RELEASES", releases: [...releases,
      { saleSessionDate: "2040-01-01", availableTime: RESEARCH_OPEN + 1e9 }] } })).toThrow("Invalid PAE portfolio input");
  });

  it("allows 20000 observed quotes, rejects 20001, and excludes future rows from that bound", () => {
    const input = portfolioFixture(["AAA", "BBB", "CCC"]);
    input.history.sessions.forEach(noSignal);
    const observed = (symbol: string, count: number) => Array.from({ length: count }, (_, i) => ({ ...quote(symbol, RESEARCH_OPEN + 1), updateId: `${symbol}-${i}` }));
    input.markets[0].quotes = observed("AAA", 10000); input.markets[1].quotes = observed("BBB", 10000); input.markets[2].quotes = [];
    expect(replayPaePortfolio(input).account.cash).toBe("7000");
    input.markets[2].quotes = [quote("CCC", input.asOf + 1)];
    expect(replayPaePortfolio(input).account.cash).toBe("7000");
    input.markets[2].quotes = [quote("CCC", RESEARCH_OPEN + 1)];
    expect(() => replayPaePortfolio(input)).toThrow("Portfolio observed quote workload exceeds 20000 rows");
  });
});
