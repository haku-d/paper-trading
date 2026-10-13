import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import type { Bar, Quote } from "@/lib/market-data/types";
import type { TradeCandidateSignal } from "../trade-candidate-markers";
import { DEFAULT_TRADING_PROFILE_V2, type TradingProfileSnapshotV2 } from "../trading-profile";
import { buildV2ChartSignalDayReplay, type V2ReplayTrade } from "../v2-chart-signal-day-replay";
import { buildV2ScoreInput } from "../v2-chart-features";
import { computeMomentumScore } from "../momentum-score";
import { buildV2ReplayBracket } from "../v2-replay-bracket";
import { calculateChartAtr14 } from "../chart-entry-volatility";

const forbidden = vi.hoisted(() => vi.fn(() => {
  throw new Error("Shared replay must not access DB, cache, or network");
}));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: forbidden }) }));
vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: new Proxy({}, { get: forbidden }),
}));

// Red-first contract: do not stub this module or mock features, gates, risk, or bar actions.
import { buildV2SharedAccountReplay } from "../v2-shared-account-replay";

type SymbolInput = {
  symbol: string;
  intradayBars: Bar[];
  dailyBars: Bar[];
  spreads?: ReadonlyArray<{ time: number; bid: number; ask: number }>;
  corpActionEvents?: Parameters<typeof buildV2ChartSignalDayReplay>[0]["corpActionEvents"];
  detectSignals?: (bars: Bar[]) => TradeCandidateSignal[];
};
type SessionInput = {
  date: string;
  benchmarkBars: Bar[];
  benchmarkDailyBars: Bar[];
  symbols: SymbolInput[];
};

const DAY_ONE = "2026-09-14";
const DAY_TWO = "2026-09-15";
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const start = (date = DAY_ONE) => Date.parse(`${date}T13:30:00.000Z`) / 1000;

function bars(date = DAY_ONE): Bar[] {
  return Array.from({ length: 78 }, (_, i) => {
    const close = 10 + i * 0.01;
    return {
      time: start(date) + i * 300, open: close - 0.02, close,
      high: close + 0.005, low: close - 0.05,
      volume: i === 24 || i === 34 ? 2_000_000 : 500_000,
    };
  });
}

function daily(date = DAY_ONE): Bar[] {
  // Sixty prior weekday candles, never same-day or future daily history.
  const result: Bar[] = [];
  const cursor = new Date(`${date}T00:00:00.000Z`);
  while (result.length < 60) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    if (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) continue;
    result.unshift({
      time: cursor.getTime() / 1000, open: 10, close: 10,
      high: 10.1, low: 9.9, volume: 1_000_000,
    });
  }
  return result;
}

function marker(prefix: Bar[]): TradeCandidateSignal {
  return {
    id: "momentum_breakout", direction: "in", time: prefix.at(-1)!.time,
    barIndex: prefix.length - 1, strength: "strong", confidence: 95,
    reasons: ["shared-account fixture"], evidence: {},
  };
}

function signalsAt(...lengths: number[]) {
  return (prefix: Bar[]): TradeCandidateSignal[] => lengths.includes(prefix.length) ? [marker(prefix)] : [];
}

function symbol(symbol = "AAA.TO", date = DAY_ONE, lengths = [25]): SymbolInput {
  return { symbol, intradayBars: bars(date), dailyBars: daily(date), detectSignals: signalsAt(...lengths) };
}

function session(symbols = [symbol()], date = DAY_ONE): SessionInput {
  return { date, benchmarkBars: bars(date), benchmarkDailyBars: daily(date), symbols };
}

function input(sessions = [session()], risk: Partial<TradingProfileSnapshotV2["risk"]> = {}, initialBalance = "10000") {
  const profile = structuredClone(DEFAULT_TRADING_PROFILE_V2);
  Object.assign(profile.risk, risk);
  return { profile, initialBalance, slippageBps: 0, sessions };
}

function targetOnFill(s: SymbolInput): SymbolInput {
  s.intradayBars[25].high = 10.6;
  return s;
}

function stopOnFill(s: SymbolInput): SymbolInput {
  s.intradayBars[25].low = 10;
  return s;
}

function score(s: SymbolInput): number {
  const prefix = s.intradayBars.slice(0, 25);
  return computeMomentumScore(buildV2ScoreInput(marker(prefix), prefix, { price: prefix.at(-1)!.close } as Quote)).total;
}

type Result = ReturnType<typeof buildV2SharedAccountReplay>;
type Row = Result["timeline"][number];

function at(result: Result, date: string, index: number, phase: "OPEN" | "CLOSE"): Row {
  const row = result.timeline.find((r: Row) => r.date === date && r.phase === phase && r.asOf === iso(start(date) + (index + (phase === "CLOSE" ? 1 : 0)) * 300));
  expect(row, `${date} candle ${index} ${phase} must have a real timeline row`).toBeDefined();
  return row!;
}

function event(row: Row, ticker: string, decision: string) {
  const found = row.events.find((e: Row["events"][number]) => e.symbol === ticker && e.decision === decision);
  expect(found, `${ticker}: expected ${decision} at ${row.asOf} ${row.phase}`).toBeDefined();
  return found!;
}

function entry(trade: V2ReplayTrade) {
  return {
    symbol: trade.symbol, signal: trade.signal, signalAt: trade.signalAt,
    entryAt: trade.entryAt, entryPrice: trade.entryPrice, quantity: trade.quantity,
    stopPrice: trade.stopPrice, targetPrice: trade.targetPrice, entryCommission: trade.entryCommission,
  };
}

function assertAccounting(result: Result, initialBalance: string) {
  let cash = new Decimal(initialBalance);
  let fees = new Decimal(0);
  let pnl = new Decimal(0);
  for (const trade of result.trades as V2ReplayTrade[]) {
    const quantity = new Decimal(trade.quantity);
    expect(quantity.gt(0) && quantity.isInteger()).toBe(true);
    cash = cash.minus(quantity.mul(trade.entryPrice)).minus(trade.entryCommission);
    fees = fees.plus(trade.entryCommission);
    if (trade.exitAt !== null) {
      const net = quantity.mul(new Decimal(trade.exitPrice!).minus(trade.entryPrice))
        .minus(trade.entryCommission).minus(trade.exitCommission!);
      expect(trade.realizedPnl).toBe(net.toFixed(4));
      pnl = pnl.plus(net);
      fees = fees.plus(trade.exitCommission!);
      cash = cash.plus(quantity.mul(trade.exitPrice!)).minus(trade.exitCommission!);
    }
  }
  expect(result.summary.trades).toBe(result.trades.length);
  expect(result.summary.closedTrades).toBe(result.trades.filter((t: V2ReplayTrade) => t.exitAt !== null).length);
  expect(result.summary.endingCash).toBe(cash.toFixed(4));
  expect(result.summary.realizedPnl).toBe(pnl.toFixed(4));
  expect(result.summary.commissions).toBe(fees.toFixed(4));
  expect(result.timeline.every((r: Row) => new Decimal(r.cash).gte(0))).toBe(true);
  if (result.trades.every((t: V2ReplayTrade) => t.exitAt !== null)) {
    expect(result.summary.endingEquity).toBe(cash.toFixed(4));
    expect(cash.toFixed(4)).toBe(new Decimal(initialBalance).plus(pnl).toFixed(4));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", forbidden);
});
afterEach(() => {
  expect(forbidden).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shared v2 account — fixtures, alignment, and pure replay boundary", () => {
  it("uses complete UTC XTSE sessions and sixty strictly prior daily candles", () => {
    for (const date of [DAY_ONE, DAY_TWO]) {
      const fixture = session([symbol("AAA.TO", date)], date);
      expect(fixture.benchmarkBars).toHaveLength(78);
      expect(fixture.symbols[0].intradayBars).toHaveLength(78);
      expect(iso(fixture.benchmarkBars[0].time)).toBe(`${date}T13:30:00.000Z`);
      expect(iso(fixture.benchmarkBars.at(-1)!.time + 300)).toBe(`${date}T20:00:00.000Z`);
      expect(fixture.benchmarkDailyBars).toHaveLength(60);
      expect(fixture.benchmarkDailyBars.every(b => b.time < start(date))).toBe(true);
    }
  });

  it("has one OPEN and CLOSE per actual candle, not one account snapshot per symbol", () => {
    const result = buildV2SharedAccountReplay(input([session([symbol(), symbol("BBB.TO")])]));
    expect(result.timeline).toHaveLength(156);
    for (let i = 0; i < 78; i++) {
      expect(result.timeline[i * 2]).toBe(at(result, DAY_ONE, i, "OPEN"));
      expect(result.timeline[i * 2 + 1]).toBe(at(result, DAY_ONE, i, "CLOSE"));
    }
    assertAccounting(result, "10000");
  });

  it.each(["symbol missing", "benchmark missing", "symbol duplicate", "benchmark duplicate", "symbol shifted", "benchmark shifted"])("fails closed on %s without synthesizing a missing candle", kind => {
    const fixture = session();
    const stream = kind.startsWith("symbol") ? fixture.symbols[0].intradayBars : fixture.benchmarkBars;
    if (kind.endsWith("missing")) stream.splice(25, 1);
    else if (kind.endsWith("duplicate")) stream[25] = { ...stream[24] };
    else stream[25].time += 1;
    expect(() => buildV2SharedAccountReplay(input([fixture]))).toThrow(/align|bar|history|session|timestamp|contiguous|duplicate/i);
  });

  it.each(["missing open", "missing close", "short prefix", "duplicate date", "duplicate symbol"])("rejects %s before replaying a partial account", kind => {
    const first = session();
    const fixtures = [first];
    if (kind === "missing open") first.symbols[0].intradayBars.shift();
    if (kind === "missing close") first.benchmarkBars.pop();
    if (kind === "short prefix") {
      first.benchmarkBars.splice(26);
      first.symbols[0].intradayBars.splice(26);
    }
    if (kind === "duplicate date") fixtures.push(session());

    if (kind === "duplicate symbol") first.symbols.push(symbol("aaa.to"));
    expect(() => buildV2SharedAccountReplay(input(fixtures))).toThrow(/align|bar|session|date|order|duplicate|symbol|complete/i);
  });

  it("processes sessions chronologically regardless of caller ordering", () => {
    const first = session([stopOnFill(symbol())]);
    const second = session([targetOnFill(symbol("BBB.TO", DAY_TWO))], DAY_TWO);
    const chronological = buildV2SharedAccountReplay(input([first, second]));
    const reversed = buildV2SharedAccountReplay(input([second, first]));
    expect(reversed).toEqual(chronological);
    expect(reversed.trades.map((t: V2ReplayTrade) => t.symbol)).toEqual(["AAA.TO", "BBB.TO"]);
  });

  it("fails closed on unavailable history for any symbol or the benchmark", () => {
    const badSymbol = session([symbol(), symbol("BBB.TO")]);
    badSymbol.symbols[1].dailyBars = [];
    expect(() => buildV2SharedAccountReplay(input([badSymbol]))).toThrow(/daily|history/i);
    const badBenchmark = session();
    badBenchmark.benchmarkDailyBars = [];
    expect(() => buildV2SharedAccountReplay(input([badBenchmark]))).toThrow(/daily|history/i);
  });

  it("validates later sessions before invoking any signal detector", () => {
    const detect = vi.fn(signalsAt(25));
    const first = session([{ ...symbol(), detectSignals: detect }]);
    const second = session([symbol("BBB.TO", DAY_TWO)], DAY_TWO);
    second.symbols[0].intradayBars.splice(40, 1);
    expect(() => buildV2SharedAccountReplay(input([first, second]))).toThrow();
    expect(detect).not.toHaveBeenCalled();
  });

  it("does not mutate profiles, bars, spreads, action fixtures, symbol ordering, or detector inputs", () => {
    const a = symbol("BBB.TO");
    a.spreads = [{ time: a.intradayBars[24].time, bid: 10.239, ask: 10.241 }];
    a.corpActionEvents = [];
    const detect = vi.fn((prefix: Bar[]) => {
      const result = signalsAt(25)(prefix);
      prefix[0].close = 999;
      prefix.pop();
      return result;
    });
    a.detectSignals = detect;
    const request = input([session([a, symbol()])]);
    const before = structuredClone({ ...request, sessions: request.sessions.map(s => ({ ...s, symbols: s.symbols.map(({ detectSignals: _detect, ...rest }) => rest) })) });
    buildV2SharedAccountReplay(request);
    const after = { ...request, sessions: request.sessions.map(s => ({ ...s, symbols: s.symbols.map(({ detectSignals: _detect, ...rest }) => rest) })) };
    expect(after).toEqual(before);
    expect(detect).toHaveBeenCalled();
  });
});

describe("shared v2 account — scarce capacity and deterministic admission", () => {
  it("reserves the default two slots at trigger close before any next-open fill", () => {
    const request = input([session([symbol("CCC.TO"), symbol("BBB.TO"), symbol()])]);
    expect(request.profile.risk).toMatchObject({ maxPositions: 2, absoluteRiskPerTradeCad: 15, maxOpenRiskPct: 1, maxGrossExposurePct: 75, maxSectorExposurePct: 50 });
    const result = buildV2SharedAccountReplay(request);
    const trigger = at(result, DAY_ONE, 24, "CLOSE");
    expect(trigger.openPositions).toBe(0);
    expect(trigger.pendingEntries).toBe(2);
    expect(trigger.events.filter((e: Row["events"][number]) => e.decision === "ENTRY_PENDING").map((e: Row["events"][number]) => e.symbol)).toEqual(["AAA.TO", "BBB.TO"]);
    expect(event(trigger, "CCC.TO", "REJECTED").reasons.join(" ")).toMatch(/POSITION|SLOT|CAPACITY/i);
    expect(at(result, DAY_ONE, 25, "OPEN").openPositions).toBe(2);
    expect(result.trades.map((t: V2ReplayTrade) => t.symbol)).toEqual(["AAA.TO", "BBB.TO"]);
  });

  it.each([
    { label: "open risk", risk: { maxOpenRiskPct: 0.25 }, reason: /OPEN_RISK/i },
    { label: "gross exposure", risk: { maxGrossExposurePct: 15, maxSymbolExposurePct: 15, maxSectorExposurePct: 15 }, reason: /GROSS.*EXPOSURE/i },
    // There is no sector field in this contract: unknown sectors must share a conservative bucket.
    { label: "unknown-sector exposure", risk: { maxSectorExposurePct: 15 }, reason: /SECTOR.*EXPOSURE/i },
  ])("reserves shared $label for pending candidates, not independent per-symbol accounts", ({ risk, reason }) => {
    const request = input([session([symbol("BBB.TO"), symbol()])], risk);
    const result = buildV2SharedAccountReplay(request);
    const trigger = at(result, DAY_ONE, 24, "CLOSE");
    expect(trigger.pendingEntries).toBe(1);
    expect(event(trigger, "AAA.TO", "ENTRY_PENDING")).toBeDefined();
    expect(event(trigger, "BBB.TO", "REJECTED").reasons.join(" ")).toMatch(reason);
    expect(result.trades).toHaveLength(1);
    const filled = at(result, DAY_ONE, 25, "OPEN");
    const equity = new Decimal(filled.equity);
    expect(new Decimal(filled.openRiskAmount).lte(equity.mul(request.profile.risk.maxOpenRiskPct).div(100))).toBe(true);
    expect(new Decimal(filled.grossExposureAmount).lte(equity.mul(request.profile.risk.maxGrossExposurePct).div(100))).toBe(true);
    const trade = result.trades[0];
    expect(new Decimal(trade.quantity).mul(trade.entryPrice).lte(equity.mul(request.profile.risk.maxSectorExposurePct!).div(100))).toBe(true);
    assertAccounting(result, request.initialBalance);
  });

  it("accepts exact aggregate open-risk equality and rejects just over it", () => {
    const fixture = symbol();
    const prefix = fixture.intradayBars.slice(0, 25);
    const bracket = buildV2ReplayBracket({ entryPrice: prefix.at(-1)!.close, atrPrice: calculateChartAtr14(prefix), minStopBps: DEFAULT_TRADING_PROFILE_V2.quality.minStopBps, targetR: 2 })!;
    const riskPerShare = new Decimal(String(prefix.at(-1)!.close)).minus(String(bracket.stopPrice));
    const quantity = Decimal.min(
      new Decimal("15").div(riskPerShare).floor(),
      new Decimal("10000").mul(DEFAULT_TRADING_PROFILE_V2.risk.maxSymbolExposurePct).div(100).div("10.24").floor(),
    );
    const exactPct = quantity.mul(riskPerShare).mul(2).div(10000).mul(100).toNumber();
    function run(maxOpenRiskPct: number) {
      const a = symbol(), b = symbol("BBB.TO");
      a.intradayBars[25].open = b.intradayBars[25].open = 10.24;
      return buildV2SharedAccountReplay(input([session([b, a])], { maxOpenRiskPct }));
    }
    const exact = run(exactPct);
    expect(at(exact, DAY_ONE, 24, "CLOSE").pendingEntries).toBe(2);
    expect(at(exact, DAY_ONE, 25, "OPEN").openPositions).toBe(2);
    const below = run(exactPct - 0.000001);
    expect(at(below, DAY_ONE, 24, "CLOSE").pendingEntries).toBe(1);
    expect(event(at(below, DAY_ONE, 24, "CLOSE"), "BBB.TO", "REJECTED").reasons.join(" ")).toMatch(/OPEN_RISK/i);
  });

  it.each(["gross", "sector"] as const)("includes the exact %s exposure boundary and floors just below it", kind => {
    const notional = new Decimal("10.24").mul(146);
    const exactPct = notional.div("10000").mul(100).toNumber();
    function run(cap: number) {
      const risk = kind === "gross"
        ? { maxGrossExposurePct: cap, maxSymbolExposurePct: cap, maxSectorExposurePct: cap }
        : { maxSectorExposurePct: cap };
      const a = targetOnFill(symbol());
      a.intradayBars[25].open = 10.24;
      return buildV2SharedAccountReplay(input([session([a])], risk));
    }
    const exact = run(exactPct);
    expect(exact.trades).toHaveLength(1);
    expect(exact.trades[0].quantity).toBe("146");
    expect(at(exact, DAY_ONE, 25, "OPEN").grossExposureAmount).toBe(notional.toFixed(4));
    const below = run(exactPct - 0.000001);
    expect(below.trades).toHaveLength(1);
    expect(below.trades[0].quantity).toBe("145");
    assertAccounting(exact, "10000");
    assertAccounting(below, "10000");
  });

  it("sorts score descending before lexical symbol, invariant to symbol permutations", () => {
    const weaker = symbol("AAA.TO"), stronger = symbol("ZZZ.TO");
    weaker.intradayBars[24].volume = 1_000_000;
    expect(score(stronger)).toBeGreaterThan(score(weaker));
    expect(score(weaker)).toBeGreaterThanOrEqual(DEFAULT_TRADING_PROFILE_V2.quality.minScoreSupportive);
    const first = buildV2SharedAccountReplay(input([session([weaker, stronger])], { maxPositions: 1 }));
    const shuffled = buildV2SharedAccountReplay(input([session([stronger, weaker])], { maxPositions: 1 }));
    expect(first).toEqual(shuffled);
    expect(first.trades).toHaveLength(1);
    expect(first.trades[0].symbol).toBe("ZZZ.TO");
    expect(event(at(first, DAY_ONE, 24, "CLOSE"), "ZZZ.TO", "ENTRY_PENDING").score).toBe(score(stronger));
  });

  it("uses lexical normalized symbols to break an exact score tie", () => {
    const a = symbol("aaa.to"), b = symbol("BBB.TO"), c = symbol("CCC.TO");
    expect(score(a)).toBe(score(b));
    const results = [[c, a, b], [b, c, a], [a, b, c]].map(symbols => buildV2SharedAccountReplay(input([session(symbols)], { maxPositions: 1 })));
    expect(results[0]).toEqual(results[1]);
    expect(results[1]).toEqual(results[2]);
    expect(results[0].trades[0].symbol).toBe("AAA.TO");
  });

  it("deducts shared cash and commissions once, never overdrawing on simultaneous fills", () => {
    // Only this cash-isolation scenario raises exposure/risk caps; real defaults remain untouched.
    const request = input([session([targetOnFill(symbol("BBB.TO")), targetOnFill(symbol())])], {
      riskPerTradePct: 10, absoluteRiskPerTradeCad: 100, maxOpenRiskPct: 20,
      maxGrossExposurePct: 100, maxSymbolExposurePct: 100, maxSectorExposurePct: 100,
      commissionMin: 1, commissionPerShare: 0.15,
    }, "104");
    const result = buildV2SharedAccountReplay(request);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ symbol: "AAA.TO", quantity: "10", entryCommission: "1.5000", exitCommission: "1.5000" });
    expect(at(result, DAY_ONE, 25, "OPEN").cash).toBe("0.2000");
    assertAccounting(result, "104");
  });

  it.each([
    { balance: "103.3000", quantity: "9", fee: "1.0000" },
    { balance: "103.30002", quantity: "10", fee: "1.0001" },
  ])("uses rounded fees at the exact cash boundary $balance", ({ balance, quantity, fee }) => {
    const a = targetOnFill(symbol());
    // Equal trigger/fill prices isolate rounded fees, not fixed-reservation repricing policy.
    a.intradayBars[24].close = 10.229992;
    a.intradayBars[25].open = 10.229992;
    const result = buildV2SharedAccountReplay(input([session([a])], {
      riskPerTradePct: 10, absoluteRiskPerTradeCad: 100, maxOpenRiskPct: 20,
      maxGrossExposurePct: 100, maxSymbolExposurePct: 100, maxSectorExposurePct: 100,
      commissionMin: 1, commissionPerShare: 0.100006,
    }, balance));
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ entryPrice: "10.22999200", quantity, entryCommission: fee });
    const remaining = new Decimal(balance).minus(new Decimal(quantity).mul("10.229992")).minus(fee);
    expect(at(result, DAY_ONE, 25, "OPEN").cash).toBe(remaining.toFixed(4));
    expect(remaining.gte(0)).toBe(true);
    if (quantity === "10") expect(remaining.isZero()).toBe(true);
    else expect(new Decimal("10.229992").mul(10).plus("1.0001").minus(balance).toFixed(5)).toBe("0.00002");
    assertAccounting(result, balance);
  });
});

describe("shared v2 account — projected post-fill cost conservation", () => {
  it.each([
    { cap: "per-trade", reason: /PER_TRADE|RISK_PER_TRADE/i },
    { cap: "open-risk", reason: /OPEN_RISK/i },
    { cap: "gross", reason: /GROSS.*EXPOSURE/i },
    { cap: "symbol", reason: /SYMBOL.*EXPOSURE/i },
    { cap: "sector", reason: /SECTOR.*EXPOSURE/i },
  ].flatMap(scenario => [
    { ...scenario, cost: "fee", commissionMin: 1, slippageBps: 0 },
    { ...scenario, cost: "adverse slippage", commissionMin: 0, slippageBps: 0.01 },
  ]))("rejects the fixed $cap allocation after $cost shrinks projected equity, without resizing", ({ cap, reason, cost, commissionMin, slippageBps }) => {
    const isExposure = ["gross", "symbol", "sector"].includes(cap);
    const quantity = new Decimal(isExposure ? "146" : "244");
    const count = cap === "open-risk" ? 2 : 1;
    const rawOpen = new Decimal("10.24");
    const fill = rawOpen.mul(new Decimal(1).plus(new Decimal(String(slippageBps)).div(10000))).toDecimalPlaces(8);
    const prefix = bars().slice(0, 25);
    const bracket = buildV2ReplayBracket({ entryPrice: 10.24, atrPrice: calculateChartAtr14(prefix), minStopBps: DEFAULT_TRADING_PROFILE_V2.quality.minStopBps, targetR: 2.25 })!;
    const filledRisk = fill.minus(String(bracket.stopPrice)).mul(quantity);
    const allocated = isExposure ? fill.mul(quantity) : filledRisk.mul(count);
    const limitPct = allocated.div("10000").mul(100);
    const risk: Partial<TradingProfileSnapshotV2["risk"]> = { commissionMin, commissionPerShare: 0 };
    if (cap === "per-trade") risk.riskPerTradePct = limitPct.toNumber();
    if (cap === "open-risk") risk.maxOpenRiskPct = limitPct.toNumber();
    if (cap === "gross") Object.assign(risk, { maxGrossExposurePct: limitPct.toNumber(), maxSymbolExposurePct: limitPct.toNumber(), maxSectorExposurePct: limitPct.toNumber() });
    if (cap === "symbol") risk.maxSymbolExposurePct = limitPct.toNumber();
    if (cap === "sector") risk.maxSectorExposurePct = limitPct.toNumber();

    const makeSession = () => session(Array.from({ length: count }, (_, i) => {
      const s = symbol(i === 0 ? "AAA.TO" : "BBB.TO");
      s.intradayBars[25].open = 10.24;
      return s;
    }));
    // An explicit wider target keeps adverse slippage inside the unchanged minimum-RR gate.
    const control = buildV2SharedAccountReplay({ ...input([makeSession()], { ...risk, commissionMin: 0 }), targetR: 2.25 });
    expect(control.trades).toHaveLength(count);
    expect(control.trades.every((t: V2ReplayTrade) => t.quantity === quantity.toFixed(0))).toBe(true);

    const request = input([makeSession()], risk);
    request.slippageBps = slippageBps;
    const result = buildV2SharedAccountReplay({ ...request, targetR: 2.25 });
    const trigger = at(result, DAY_ONE, 24, "CLOSE");
    expect(trigger.pendingEntries).toBe(count);
    for (const ticker of count === 2 ? ["AAA.TO", "BBB.TO"] : ["AAA.TO"]) {
      expect(event(trigger, ticker, "ENTRY_PENDING").evidence?.quantity).toBe(quantity.toNumber());
    }

    // Independent oracle: cash + raw-open marks, not a production risk helper or rounded timeline equity.
    const hypotheticalEquity = new Decimal("10000")
      .minus(quantity.mul(fill.minus(rawOpen)).mul(count))
      .minus(new Decimal(String(commissionMin)).mul(count));
    expect(allocated.lte(new Decimal("10000").mul(limitPct).div(100))).toBe(true);
    expect(allocated.gt(hypotheticalEquity.mul(limitPct).div(100))).toBe(true);
    if (cap === "gross" && cost === "fee") {
      expect(limitPct.toFixed(4)).toBe("14.9504");
      expect(allocated.toFixed(2)).toBe("1495.04");
      expect(hypotheticalEquity.toFixed(0)).toBe("9999");
      expect(hypotheticalEquity.mul(limitPct).div(100).toFixed(6)).toBe("1494.890496");
    }

    const open = at(result, DAY_ONE, 25, "OPEN");
    // Fees immediately breach the aggregate risk INCLUDING the other pending reservation:
    // AAA is rejected and BBB then fits alone. With slippage, the unchanged pending risk
    // leaves room for AAA, but BBB's repriced risk breaches the projected second-fill cap.
    expect(result.trades).toHaveLength(count - 1);
    const rejectedTicker = count === 1 || cost === "fee" ? "AAA.TO" : "BBB.TO";
    const rejected = event(open, rejectedTicker, "REJECTED");
    expect(rejected.reasons.join(" ")).toMatch(reason);
    expect(rejected.evidence?.quantity).toBe(quantity.toNumber());
    expect(open.pendingEntries).toBe(0);
    expect(result.trades.every((t: V2ReplayTrade) => t.quantity === quantity.toFixed(0))).toBe(true);

    function assertOpenLedger(replay: Result, profile: TradingProfileSnapshotV2) {
      let cash = new Decimal("10000"), gross = new Decimal(0), riskAmount = new Decimal(0);
      for (const trade of replay.trades as V2ReplayTrade[]) {
        const qty = new Decimal(trade.quantity);
        cash = cash.minus(qty.mul(trade.entryPrice)).minus(trade.entryCommission);
        gross = gross.plus(qty.mul(rawOpen));
        riskAmount = riskAmount.plus(qty.mul(new Decimal(trade.entryPrice).minus(trade.stopPrice)));
      }
      const equity = cash.plus(gross);
      const admitted = at(replay, DAY_ONE, 25, "OPEN");
      expect(admitted.cash).toBe(cash.toFixed(4));
      expect(admitted.equity).toBe(equity.toFixed(4));
      expect(admitted.grossExposureAmount).toBe(gross.toFixed(4));
      expect(admitted.openRiskAmount).toBe(riskAmount.toFixed(4));
      expect(cash.gte(0)).toBe(true);
      expect(riskAmount.lte(equity.mul(profile.risk.maxOpenRiskPct).div(100))).toBe(true);
      expect(gross.lte(equity.mul(profile.risk.maxGrossExposurePct).div(100))).toBe(true);
      expect(gross.lte(equity.mul(profile.risk.maxSectorExposurePct!).div(100))).toBe(true);
      for (const trade of replay.trades as V2ReplayTrade[]) {
        const qty = new Decimal(trade.quantity);
        expect(qty.mul(rawOpen).lte(equity.mul(profile.risk.maxSymbolExposurePct).div(100))).toBe(true);
        expect(qty.mul(new Decimal(trade.entryPrice).minus(trade.stopPrice)).lte(Decimal.min(
          equity.mul(profile.risk.riskPerTradePct).div(100), profile.risk.absoluteRiskPerTradeCad,
        ))).toBe(true);
      }
      assertAccounting(replay, "10000");
    }
    assertOpenLedger(result, request.profile);

    // Same costs, same fixed shares: $0.20 of cap headroom covers the ~$0.1495
    // exposure-cap contraction caused by a $1 fee.
    // This is a separate positive control, not a relaxation of the boundary above.
    const headroom = limitPct.plus("0.002").toNumber();
    const safe = input([makeSession()], risk);
    safe.slippageBps = slippageBps;
    if (cap === "per-trade") safe.profile.risk.riskPerTradePct = headroom;
    if (cap === "open-risk") safe.profile.risk.maxOpenRiskPct = headroom;
    if (cap === "gross") Object.assign(safe.profile.risk, { maxGrossExposurePct: headroom, maxSymbolExposurePct: headroom, maxSectorExposurePct: headroom });
    if (cap === "symbol") safe.profile.risk.maxSymbolExposurePct = headroom;
    if (cap === "sector") safe.profile.risk.maxSectorExposurePct = headroom;
    const admitted = buildV2SharedAccountReplay({ ...safe, targetR: 2.25 });
    expect(admitted.trades).toHaveLength(count);
    expect(admitted.trades.every((t: V2ReplayTrade) => t.quantity === quantity.toFixed(0))).toBe(true);
    expect(at(admitted, DAY_ONE, 25, "OPEN").openPositions).toBe(count);
    assertOpenLedger(admitted, safe.profile);
  });
});

describe("shared v2 account — causality and real production gates", () => {
  it.each(["OPEN target", "intrabar target"] as const)("existing-position %s exit respects its phase and cannot borrow future proceeds", timing => {
    const a = symbol("ZZZ.TO");
    a.intradayBars[25].open = 10.24;
    Object.assign(a.intradayBars[25], { high: 10.30, low: 10.23, close: 10.28 });
    Object.assign(a.intradayBars[26], {
      open: timing === "OPEN target" ? 10.6 : 10.28,
      high: 10.65, low: 10.25, close: 10.4,
    });
    const b = symbol("AAA.TO", DAY_ONE, [26]);
    b.intradayBars[25].volume = 2_000_000;
    b.intradayBars[26].open = 10.251;
    // A reserves/fills 49 shares, leaving exactly $492 for B's 48 × $10.25
    // reservation. The next-open fixed cost $492.048 is unaffordable without A's exit.
    const request = input([session([b, a])], {
      riskPerTradePct: 10, absoluteRiskPerTradeCad: 100, maxOpenRiskPct: 20,
      maxGrossExposurePct: 100, maxSymbolExposurePct: 51, maxSectorExposurePct: 100,
      commissionMin: 0, commissionPerShare: 0,
    }, "993.76");
    const result = buildV2SharedAccountReplay({ ...request, targetR: 2.25 });
    const prior = at(result, DAY_ONE, 25, "CLOSE");
    expect(prior.cash).toBe("492.0000");
    expect(prior.pendingEntries).toBe(1);
    expect(event(prior, "AAA.TO", "ENTRY_PENDING").evidence?.quantity).toBe(48);
    const open = at(result, DAY_ONE, 26, "OPEN");
    const close = at(result, DAY_ONE, 26, "CLOSE");
    const trade = result.trades.find((t: V2ReplayTrade) => t.symbol === "ZZZ.TO")!;
    expect(trade.quantity).toBe("49");
    expect(trade.exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(trade.exitPrice!).equals(trade.targetPrice)).toBe(true);
    const sale = new Decimal(trade.exitPrice!).mul(trade.quantity);
    expect(new Decimal("10.251").mul(48).gt(prior.cash)).toBe(true);
    expect(new Decimal("10.251").mul(48).lte(new Decimal(prior.cash).plus(sale))).toBe(true);
    if (timing === "OPEN target") {
      expect(trade.exitTiming).toBe("BAR_OPEN");
      expect(trade.exitAt).toBe(open.asOf);
      expect(open.events.map((e: Row["events"][number]) => [e.symbol, e.decision])).toEqual([["ZZZ.TO", "EXITED"], ["AAA.TO", "ENTERED"]]);
      expect(result.trades).toHaveLength(2);
      expect(result.trades[1]).toMatchObject({ symbol: "AAA.TO", quantity: "48", entryPrice: "10.25100000", entryAt: open.asOf });
      expect(open.cash).toBe(new Decimal(prior.cash).plus(sale).minus(new Decimal("10.251").mul(48)).toFixed(4));
      expect(close.events.some((e: Row["events"][number]) => e.symbol === "ZZZ.TO" && e.decision === "EXITED")).toBe(false);
    } else {
      expect(trade.exitTiming).toBe("INTRABAR_UNKNOWN");
      expect(trade.exitAt).toBe(close.asOf);
      expect(open.events.some((e: Row["events"][number]) => e.symbol === "ZZZ.TO" && e.decision === "EXITED")).toBe(false);
      const rejection = event(open, "AAA.TO", "REJECTED");
      expect(rejection.reasons.join(" ")).toMatch(/CASH_UNAVAILABLE/i);
      expect(rejection.evidence?.quantity).toBe(48);
      expect(open.cash).toBe(prior.cash);
      expect(open.openPositions).toBe(1);
      expect(event(close, "ZZZ.TO", "EXITED").reasons).toContain("TARGET_REACHED");
      expect(close.cash).toBe(new Decimal(prior.cash).plus(sale).toFixed(4));
      expect(close.openPositions).toBe(0);
      expect(result.trades).toHaveLength(1);
      expect(result.timeline.some((r: Row) => r.events.some((e: Row["events"][number]) => e.symbol === "AAA.TO" && e.decision === "ENTERED"))).toBe(false);
    }
    assertAccounting(result, request.initialBalance);
  });

  it("does not contaminate OPEN fills with any symbol's future close/high/low/volume", () => {
    const original = input([session([symbol(), symbol("BBB.TO")])]);
    const changed = input([session([symbol(), symbol("BBB.TO")])]);
    for (const s of changed.sessions[0].symbols) {
      for (let i = 25; i < 78; i++) {
        Object.assign(s.intradayBars[i], { high: 100, low: 0.01, close: 70, volume: 999_000_000 });
      }
    }
    for (let i = 25; i < 78; i++) Object.assign(changed.sessions[0].benchmarkBars[i], { high: 200, low: 0.01, close: 150, volume: 1 });
    const baseline = buildV2SharedAccountReplay(original);
    const hostileFuture = buildV2SharedAccountReplay(changed);
    expect(baseline.trades).toHaveLength(2);
    expect(hostileFuture.trades.map(entry)).toEqual(baseline.trades.map(entry));
    expect(at(hostileFuture, DAY_ONE, 24, "CLOSE")).toEqual(at(baseline, DAY_ONE, 24, "CLOSE"));
    expect(at(hostileFuture, DAY_ONE, 25, "OPEN")).toEqual(at(baseline, DAY_ONE, 25, "OPEN"));
  });

  it("calls the marker seam with completed prefixes only and records real scores", () => {
    const a = symbol();
    const detect = vi.fn(signalsAt(25));
    a.detectSignals = detect;
    const result = buildV2SharedAccountReplay(input([session([a])]));
    expect(result.trades).toHaveLength(1);
    const lengths = detect.mock.calls.map(([prefix]) => prefix.length);
    expect(lengths[0]).toBe(1);
    expect(lengths).toContain(25);
    expect(lengths.every((length, i) => i === 0 || length > lengths[i - 1])).toBe(true);
    for (const [prefix] of detect.mock.calls) expect(prefix).toEqual(a.intradayBars.slice(0, prefix.length));
    expect(event(at(result, DAY_ONE, 24, "CLOSE"), "AAA.TO", "ENTRY_PENDING").score).toBe(score(a));
  });

  it("filters same-day/future daily candles out of every symbol and benchmark decision", () => {
    const original = input();
    const changed = input();
    const future = { time: start(), open: 999, high: 1000, low: 900, close: 999, volume: 1 };
    changed.sessions[0].symbols[0].dailyBars.push(future, { ...future, time: start(DAY_TWO) });
    changed.sessions[0].benchmarkDailyBars.push(future, { ...future, time: start(DAY_TWO) });
    expect(buildV2SharedAccountReplay(changed)).toEqual(buildV2SharedAccountReplay(original));
  });

  it("uses the real corporate-action gate while allowing the unaffected symbol", () => {
    const blocked = symbol();
    blocked.corpActionEvents = [{ id: "split", symbol: "AAA.TO", type: "STOCK_SPLIT_OR_CONSOLIDATION", eventDate: new Date(`${DAY_ONE}T00:00:00.000Z`), resolutionDate: null }];
    const result = buildV2SharedAccountReplay(input([session([blocked, targetOnFill(symbol("BBB.TO"))])]));
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].symbol).toBe("BBB.TO");
    expect(event(at(result, DAY_ONE, 24, "CLOSE"), "AAA.TO", "REJECTED").reasons.join(" ")).toMatch(/CORP|SPLIT|QUARANTINE/i);
  });

  it("uses real missing-spread and historical spread policy", () => {
    const a = symbol(), b = symbol("BBB.TO");
    b.spreads = b.intradayBars.map(bar => ({ time: bar.time, bid: bar.close - 0.001, ask: bar.close + 0.001 }));
    const request = input([session([a, b])]);
    request.profile.dataQuality.allowMissingSpreadInSandbox = false;
    const result = buildV2SharedAccountReplay(request);
    expect(result.trades.map((t: V2ReplayTrade) => t.symbol)).toEqual(["BBB.TO"]);
    expect(event(at(result, DAY_ONE, 24, "CLOSE"), "AAA.TO", "REJECTED").reasons.join(" ")).toMatch(/SPREAD/i);
  });

  it("blocks all symbols in a hostile benchmark through the real regime gate", () => {
    const fixture = session([symbol(), symbol("BBB.TO")]);
    fixture.benchmarkBars = fixture.benchmarkBars.map((b, i) => ({ ...b, open: 10 - i * 0.02, close: 9.99 - i * 0.02, high: 10.01 - i * 0.02, low: 9.98 - i * 0.02 }));
    const result = buildV2SharedAccountReplay(input([fixture]));
    expect(result.trades).toHaveLength(0);
    for (const ticker of ["AAA.TO", "BBB.TO"]) expect(event(at(result, DAY_ONE, 24, "CLOSE"), ticker, "REJECTED").reasons.join(" ")).toMatch(/HOSTILE|REGIME/i);
  });

  it("applies adverse entry slippage while targets remain exact limits and net costs reconcile", () => {
    const request = input([session([targetOnFill(symbol())])], { commissionMin: 1, commissionPerShare: 0.01 });
    request.slippageBps = 5;
    const result = buildV2SharedAccountReplay(request);
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0];
    expect(trade.entryPrice).toBe(new Decimal("10.23").mul("1.0005").toFixed(8));
    expect(trade.exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(trade.exitPrice!).equals(trade.targetPrice)).toBe(true);
    assertAccounting(result, "10000");
  });

  it("rejects inconsistent exit policies and supports explicit 2.25R research policy", () => {
    const request = input([session([targetOnFill(symbol())])]);
    request.profile.quality.minRewardRisk = 2.25;
    expect(() => buildV2SharedAccountReplay(request)).toThrow(/REPLAY_EXIT_POLICY_INCONSISTENT/);
    const result = buildV2SharedAccountReplay({ ...request, targetR: 2.25 });
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0];
    const trigger = new Decimal("10.24");
    const rewardRisk = new Decimal(trade.targetPrice).minus(trigger).div(trigger.minus(trade.stopPrice));
    expect(rewardRisk.gte("2.25")).toBe(true);
    expect(trade.exitReason).toBe("TARGET_REACHED");
    assertAccounting(result, "10000");
  });

  it("has simple single-symbol parity only where account policy semantics agree", () => {
    const request = input([session([targetOnFill(symbol())])], { commissionMin: 1, commissionPerShare: 0.01 });
    const shared = buildV2SharedAccountReplay(request);
    const fixture = request.sessions[0];
    const single = buildV2ChartSignalDayReplay({ ...fixture.symbols[0], profile: request.profile, date: fixture.date, benchmarkBars: fixture.benchmarkBars, benchmarkDailyBars: fixture.benchmarkDailyBars, initialBalance: request.initialBalance, slippageBps: request.slippageBps });
    expect(shared.trades).toHaveLength(1);
    expect(shared.trades.map(entry)).toEqual(single.trades.map(entry));
    for (const key of ["closedTrades", "endingCash", "endingEquity", "realizedPnl", "commissions"] as const) expect(shared.summary[key]).toBe(single.summary[key]);
    expect(shared.trades[0]).toMatchObject({ exitReason: "TARGET_REACHED", exitPrice: single.trades[0].targetPrice, realizedPnl: single.trades[0].realizedPnl });
    assertAccounting(shared, request.initialBalance);
  });
});

describe("shared v2 account — account-wide sticky locks and session boundaries", () => {
  it.each([
    { label: "daily loss", risk: { maxDailyLossPct: 0.05 }, reason: /DAILY_LOSS/i },
    { label: "consecutive loss", risk: { consecutiveLossLockCount: 1 }, reason: /CONSECUTIVE|STREAK/i },
  ])("a losing symbol blocks another symbol through the shared $label lock", ({ risk, reason }) => {
    const loser = stopOnFill(symbol());
    const later = symbol("BBB.TO", DAY_ONE, [35]);
    const result = buildV2SharedAccountReplay(input([session([later, loser])], risk));
    expect(result.trades).toHaveLength(1);
    expect(new Decimal(result.trades[0].realizedPnl!).lt(0)).toBe(true);
    const rejected = at(result, DAY_ONE, 34, "CLOSE");
    expect(rejected.entriesHalted).toBe(true);
    expect(event(rejected, "BBB.TO", "REJECTED").reasons.join(" ")).toMatch(reason);
    assertAccounting(result, "10000");
  });

  it("processes a losing gap-stop at OPEN before filling another symbol's pending entry", () => {
    const a = symbol("ZZZ.TO");
    Object.assign(a.intradayBars[25], { open: 10.23, high: 10.30, low: 10.23, close: 10.28 });
    Object.assign(a.intradayBars[26], { open: 10, high: 10.1, low: 9.99, close: 10.05 });
    const b = symbol("AAA.TO", DAY_ONE, [26]);
    b.intradayBars[25].volume = 2_000_000;
    const result = buildV2SharedAccountReplay(input([session([b, a])], { consecutiveLossLockCount: 1 }));
    expect(at(result, DAY_ONE, 25, "CLOSE").pendingEntries).toBe(1);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ symbol: "ZZZ.TO", exitTiming: "BAR_OPEN", exitPrice: "10.00000000", exitReason: "PROTECTIVE_STOP_EXECUTED" });
    const open = at(result, DAY_ONE, 26, "OPEN");
    expect(open.entriesHalted).toBe(true);
    expect(open.openPositions).toBe(0);
    expect(open.pendingEntries).toBe(0);
    expect(open.events.some((e: Row["events"][number]) => e.symbol === "AAA.TO" && /CONSECUTIVE|STREAK/i.test(e.reasons.join(" ")))).toBe(true);
    assertAccounting(result, "10000");
  });

  it.each(["daily", "drawdown"] as const)("latches the %s halt at exact equality, not just above the limit", kind => {
    function run(limit: number) {
      return buildV2SharedAccountReplay(input([session([targetOnFill(symbol()), targetOnFill(symbol("BBB.TO"))])], {
        commissionMin: 3, commissionPerShare: 0,
        ...(kind === "daily" ? { maxDailyLossPct: limit } : { maxDrawdownPct: limit }),
      }));
    }
    const exact = run(0.03);
    const exactOpen = at(exact, DAY_ONE, 25, "OPEN");
    expect(exact.trades).toHaveLength(1);
    expect(exactOpen.equity).toBe("9997.0000");
    expect(exactOpen.entriesHalted).toBe(true);
    expect(exactOpen.pendingEntries).toBe(0);
    expect(exactOpen.reasons.join(" ")).toMatch(kind === "daily" ? /DAILY_LOSS/i : /DRAWDOWN/i);
    const slightlyHigher = run(0.030001);
    // The first fee is below this limit: the second fill is admitted before its fee latches it.
    expect(slightlyHigher.trades).toHaveLength(2);
    expect(at(slightlyHigher, DAY_ONE, 25, "OPEN").equity).toBe("9994.0000");
    assertAccounting(exact, "10000");
    assertAccounting(slightlyHigher, "10000");
  });

  it("marks unrealized losses into daily loss; a recovery cannot unlock entries and exits still run", () => {
    const a = symbol();
    // Entry 10.23, stop below 10.20: this is an unrealized mark, not a stop exit.
    Object.assign(a.intradayBars[25], { open: 10.23, high: 10.30, low: 10.20, close: 10.21 });
    Object.assign(a.intradayBars[26], { open: 10.24, high: 10.30, low: 10.23, close: 10.28 });
    a.intradayBars[27].high = 10.6;
    const result = buildV2SharedAccountReplay(input([session([a, symbol("BBB.TO", DAY_ONE, [35])])], { maxDailyLossPct: 0.02 }));
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0];
    expect(Number(trade.stopPrice)).toBeLessThan(10.20);
    const marked = at(result, DAY_ONE, 25, "CLOSE");
    expect(marked.openPositions).toBe(1);
    const expected = new Decimal("10000").plus(new Decimal("10.21").minus(trade.entryPrice).mul(trade.quantity));
    expect(marked.equity).toBe(expected.toFixed(4));
    expect(Number(marked.dailyLossPct)).toBeCloseTo(new Decimal("10000").minus(expected).div(10000).mul(100).toNumber(), 6);
    expect(marked.entriesHalted).toBe(true);
    expect(at(result, DAY_ONE, 26, "CLOSE").entriesHalted).toBe(true);
    expect(trade.exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(trade.realizedPnl!).gt(0)).toBe(true);
    const later = at(result, DAY_ONE, 34, "CLOSE");
    expect(later.entriesHalted).toBe(true);
    expect(event(later, "BBB.TO", "REJECTED").reasons.join(" ")).toMatch(/DAILY_LOSS/i);
    assertAccounting(result, "10000");
  });

  it("entry fees alone halt at OPEN, cancel other pending entries, and do not disable exits", () => {
    const result = buildV2SharedAccountReplay(input([session([targetOnFill(symbol("BBB.TO")), targetOnFill(symbol()), symbol("CCC.TO", DAY_ONE, [35])])], {
      commissionMin: 3, commissionPerShare: 0, maxDailyLossPct: 0.02,
    }));
    expect(at(result, DAY_ONE, 24, "CLOSE").pendingEntries).toBe(2);
    const fill = at(result, DAY_ONE, 25, "OPEN");
    expect(fill.openPositions).toBe(1);
    expect(fill.pendingEntries).toBe(0);
    expect(fill.equity).toBe("9997.0000");
    expect(Number(fill.dailyLossPct)).toBeCloseTo(0.03, 8);
    expect(fill.entriesHalted).toBe(true);
    expect(fill.reasons.join(" ")).toMatch(/DAILY_LOSS/i);
    expect(fill.events.some((e: Row["events"][number]) => e.symbol === "BBB.TO" && e.decision !== "ENTERED" && /DAILY_LOSS/i.test(e.reasons.join(" ")))).toBe(true);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(result.trades[0].realizedPnl!).gt(0)).toBe(true);
    expect(at(result, DAY_ONE, 34, "CLOSE").entriesHalted).toBe(true);
    expect(event(at(result, DAY_ONE, 34, "CLOSE"), "CCC.TO", "REJECTED").reasons.join(" ")).toMatch(/DAILY_LOSS/i);
    assertAccounting(result, "10000");
  });

  it.each([
    { label: "daily", risk: { maxDailyLossPct: 0.05 } },
    { label: "streak", risk: { consecutiveLossLockCount: 1 } },
  ])("resets the $label lock next session while carrying cash and global peak", ({ risk }) => {
    const first = session([stopOnFill(symbol()), symbol("BBB.TO", DAY_ONE, [35])]);
    const second = session([targetOnFill(symbol("BBB.TO", DAY_TWO))], DAY_TWO);
    const result = buildV2SharedAccountReplay(input([first, second], risk));
    expect(result.trades).toHaveLength(2);
    expect(result.trades[1].entryAt).toBe(iso(start(DAY_TWO) + 25 * 300));
    const yesterday = at(result, DAY_ONE, 77, "CLOSE");
    const today = at(result, DAY_TWO, 0, "OPEN");
    expect(yesterday.entriesHalted).toBe(true);
    expect(today.entriesHalted).toBe(false);
    expect(today.cash).toBe(yesterday.cash);
    expect(today.equity).toBe(yesterday.equity);
    expect(today.peakEquity).toBe(yesterday.peakEquity);
    expect(Number(today.dailyLossPct)).toBe(0);
    expect(Number(today.drawdownPct)).toBeGreaterThan(0);
    expect(event(at(result, DAY_TWO, 24, "CLOSE"), "BBB.TO", "ENTRY_PENDING")).toBeDefined();
    assertAccounting(result, "10000");
  });

  it("carries the global drawdown halt into the next session despite resetting daily state", () => {
    const first = session([stopOnFill(symbol())]);
    const second = session([symbol("BBB.TO", DAY_TWO)], DAY_TWO);
    const result = buildV2SharedAccountReplay(input([first, second], { maxDrawdownPct: 0.05 }));
    expect(result.trades).toHaveLength(1);
    const end = at(result, DAY_ONE, 77, "CLOSE");
    const next = at(result, DAY_TWO, 0, "OPEN");
    expect(next.cash).toBe(end.cash);
    expect(next.peakEquity).toBe(end.peakEquity);
    expect(Number(next.dailyLossPct)).toBe(0);
    expect(next.entriesHalted).toBe(true);
    expect(next.reasons.join(" ")).toMatch(/DRAWDOWN/i);
    expect(event(at(result, DAY_TWO, 24, "CLOSE"), "BBB.TO", "REJECTED").reasons.join(" ")).toMatch(/DRAWDOWN/i);
    const maximum = Math.max(...result.timeline.map((r: Row) => Number(r.drawdownPct)));
    expect(Number(result.summary.maxDrawdownPct)).toBeCloseTo(maximum, 6);
    assertAccounting(result, "10000");
  });

  it("tracks one global equity peak and drawdown from shared marks rather than adding symbol drawdowns", () => {
    const result = buildV2SharedAccountReplay(input([session([targetOnFill(symbol()), stopOnFill(symbol("BBB.TO"))])]));
    expect(result.trades).toHaveLength(2);
    let peak = new Decimal("10000");
    let maximum = 0;
    for (const row of result.timeline as Row[]) {
      peak = Decimal.max(peak, row.equity);
      expect(row.peakEquity).toBe(peak.toFixed(4));
      const drawdown = peak.minus(row.equity).div(peak).mul(100).toNumber();
      expect(Number(row.drawdownPct)).toBeCloseTo(drawdown, 6);
      maximum = Math.max(maximum, drawdown);
    }
    expect(Number(result.summary.maxDrawdownPct)).toBeCloseTo(maximum, 6);
    assertAccounting(result, "10000");
  });
});
