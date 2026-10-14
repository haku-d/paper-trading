import { Decimal } from "@prisma/client/runtime/library";
import { describe, expect, it } from "vitest";
import type {
  PaeEntryInput,
  PaeEntryPlan,
  PaeEntryRejection,
  PaeEntryResult,
  PaeFeeSchedule,
} from "../pae-entry-contracts";
import { DEFAULT_PAE_ENTRY_POLICY, PaeEntryConfigSchema } from "../pae-entry-config";
import { planPaeEntry } from "../pae-entry-planning";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";

const D = Decimal.clone({ precision: 128 });
const OPEN = Date.parse("2026-03-09T13:30:00.000Z") / 1000;
const CLOSE = Date.parse("2026-03-09T20:00:00.000Z") / 1000;
const SIGNAL_END = OPEN + 3900;
const SIGNAL_DECISION = SIGNAL_END + 1;
const DEADLINE = SIGNAL_END + 5;

function fixture(): PaeEntryInput {
  return {
    session: {
      symbol: "TEST", sessionDate: "2026-03-09", openTime: OPEN,
      closeTime: CLOSE, openingPrice: 105,
    },
    mode: "IMMEDIATE",
    variant: "PAE-R",
    base: {
      startTime: OPEN + 2100, endTime: OPEN + 3600,
      decisionTime: OPEN + 3601, high: 100.7, low: 100, width: 0.7,
    },
    signal: {
      barEndTime: SIGNAL_END, decisionTime: SIGNAL_DECISION,
      close: 100.28, volume: 100, entryCeiling: 100.42, volumeBaseline: null,
    },
    quotes: [{
      symbol: "TEST", eventTime: SIGNAL_DECISION, receivedTime: SIGNAL_DECISION + 0.1,
      bid: "100.19", ask: "100.20", askSize: 1000,
      lockedMarketConfirmed: false, clockOffsetMs: 0,
    }],
    portfolio: {
      accountId: "paper-test", availableTime: SIGNAL_DECISION, currency: "CAD",
      sessionStartEquity: "7000", markedEquity: "7000", equityHighWater: "7000",
      cashAvailable: "7000", openRisk: "0", grossExposure: "0", dayPnl: "0",
      openAndPendingPositions: 0, symbolAlreadyOpen: false,
      entryAttemptAlreadyUsed: false, killSwitchActive: false,
    },
    config: {
      fees: structuredClone(ZERO_PAE_FEE_SCHEDULE),
      tickRule: { id: "test-cent", increment: "0.01", minPrice: "0", maxPriceExclusive: "1000000" },
      policy: { ...DEFAULT_PAE_ENTRY_POLICY },
    },
    asOf: SIGNAL_DECISION + 0.1,
  };
}

function fees(): PaeFeeSchedule {
  return { ...structuredClone(ZERO_PAE_FEE_SCHEDULE), id: "test-explicit-fees" };
}

function planned(input: PaeEntryInput): PaeEntryPlan {
  const result = planPaeEntry(input);
  expect(result.status).toBe("PLANNED");
  expect(result.reason).toBeNull();
  expect(result.plan).not.toBeNull();
  if (!result.plan) throw new Error(`Expected a plan, received ${result.status}: ${result.reason}`);
  expect(result.quoteIndex).toBe(result.plan.quoteIndex);
  expect(result.plan.quantity).toBeGreaterThan(0);
  expect(Number.isSafeInteger(result.plan.quantity)).toBe(true);
  return result.plan;
}

function rejected(input: unknown, reason: PaeEntryRejection): PaeEntryResult {
  const result = planPaeEntry(input);
  expect(result).toMatchObject({ status: "REJECTED", reason, plan: null });
  return result;
}

function money(actual: string, expected: string): void {
  expect(typeof actual).toBe("string");
  expect(new D(actual).equals(new D(expected))).toBe(true);
}

function moveSignal(input: PaeEntryInput, end: number): void {
  input.signal.barEndTime = end;
  input.signal.decisionTime = end + 1;
  input.quotes = [{ ...input.quotes[0], eventTime: end + 1, receivedTime: end + 1.1 }];
  input.portfolio.availableTime = end + 1;
  input.asOf = end + 1.1;
}

function breakout(): PaeEntryInput {
  const input = fixture();
  input.variant = "PAE-B";
  input.signal.close = 101.2;
  input.signal.entryCeiling = 101.4024;
  input.signal.volumeBaseline = {
    status: "AVAILABLE", reason: null, sampleCount: 20,
    sessionDates: [], meanVolume: 50, meanVolumeExact: "50",
  };
  input.quotes = [{ ...input.quotes[0], bid: "100.99", ask: "101.00" }];
  return input;
}

describe("PAE entry config", () => {
  it("exports the entire conservative default policy and accepts explicit zero fees", () => {
    expect(DEFAULT_PAE_ENTRY_POLICY).toEqual({
      riskPerTradeFraction: "0.005", aggregateRiskFraction: "0.01",
      grossExposureFraction: "0.9", cashBufferFraction: "0.01",
      minNetRewardRisk: "1.5", dailyStopFraction: "0.01", drawdownStopFraction: "0.05",
      maxPositions: 2, maxShares: 1_000_000, maxSizingIterations: 10_000,
      stopSlippageTicks: 1, maxQuoteAgeSeconds: 1, maxPortfolioAgeSeconds: 30,
    });
    expect(PaeEntryConfigSchema.safeParse(fixture().config).success).toBe(true);
  });

  it("requires fee configuration rather than silently substituting zero costs", () => {
    const input = fixture();
    const { fees: omitted, ...config } = input.config;
    expect(omitted).toEqual(ZERO_PAE_FEE_SCHEDULE);
    expect(PaeEntryConfigSchema.safeParse(config).success).toBe(false);
    rejected({ ...input, config }, "INVALID_INPUT");
  });

  it("permits stricter risk, gross, position caps and zero stop-slippage stress", () => {
    const input = fixture();
    Object.assign(input.config.policy, {
      riskPerTradeFraction: "0.002", aggregateRiskFraction: "0.004",
      grossExposureFraction: "0.5", maxPositions: 1, stopSlippageTicks: 0,
    });
    expect(PaeEntryConfigSchema.safeParse(input.config).success).toBe(true);
    const plan = planned(input);
    expect(plan.quantity).toBe(34);
    money(plan.stopSlippageAllowance, "0");
  });

  it("rejects relaxed portfolio limits and unbounded or noninteger sizing counts", () => {
    for (const patch of [
      { riskPerTradeFraction: "0.005000000001" }, { aggregateRiskFraction: "0.010000000001" },
      { grossExposureFraction: "0.900000000001" }, { maxPositions: 3 },
      { maxShares: 0 }, { maxShares: 1_000_001 }, { maxShares: 1.5 },
      { maxSizingIterations: 0 }, { maxSizingIterations: 10_001 }, { maxSizingIterations: 1.5 },
      { stopSlippageTicks: -1 },
    ]) {
      const input = fixture();
      Object.assign(input.config.policy, patch);
      expect(PaeEntryConfigSchema.safeParse(input.config).success, JSON.stringify(patch)).toBe(false);
      rejected(input, "INVALID_INPUT");
    }
  });
});

describe("planPaeEntry causal admission", () => {
  it("returns INVALID_INPUT for malformed raw input without throwing", () => {
    for (const raw of [undefined, null, [], {}, "TEST", { ...fixture(), asOf: NaN },
      { ...fixture(), portfolio: { ...fixture().portfolio, cashAvailable: "NaN" } }]) {
      rejected(raw, "INVALID_INPUT");
    }
  });

  it("returns INVALID_INPUT without throwing for malformed decimal refinement inputs", () => {
    for (const value of ["garbage", "", "1e3", "1\n"]) {
      for (const mutate of [
        (i: PaeEntryInput) => { i.config.tickRule.increment = value; },
        (i: PaeEntryInput) => { i.config.tickRule.minPrice = value; },
        (i: PaeEntryInput) => { i.config.tickRule.maxPriceExclusive = value; },
        (i: PaeEntryInput) => { i.config.policy.riskPerTradeFraction = value; },
        (i: PaeEntryInput) => { i.config.policy.minNetRewardRisk = value; },
        (i: PaeEntryInput) => { i.portfolio.sessionStartEquity = value; },
        (i: PaeEntryInput) => { i.portfolio.markedEquity = value; },
        (i: PaeEntryInput) => { i.portfolio.equityHighWater = value; },
      ]) {
        const input = fixture();
        mutate(input);
        rejected(input, "INVALID_INPUT");
      }
    }
  });

  it("rejects inconsistent base width, six-bar timing, signal timing, ceiling and price band", () => {
    const inputs = [fixture(), fixture(), fixture(), fixture(), fixture(), fixture()];
    inputs[0].base.width = 0.8;
    inputs[1].base.startTime = inputs[1].base.endTime - 1800;
    inputs[2].signal.barEndTime = inputs[2].base.endTime;
    inputs[3].signal.decisionTime = SIGNAL_END;
    inputs[4].signal.entryCeiling = 101;
    inputs[5].base.high = inputs[5].base.low;
    for (const input of inputs) rejected(input, "INVALID_SETUP");
  });

  it("rejects session bounds that disagree with the declared Toronto date", () => {
    const input = fixture();
    input.session.sessionDate = "2026-03-10";
    rejected(input, "INVALID_SETUP");
  });

  it("uses the conservative default policy when policy is omitted but fees are explicit", () => {
    const input = fixture();
    const { policy: _policy, ...config } = input.config;
    const result = planPaeEntry({ ...input, config });
    expect(result.status).toBe("PLANNED");
    expect(result.plan?.quantity).toBe(62);
  });

  it("waits with no known valid quote before the strict entry deadline", () => {
    const input = fixture();
    input.quotes = [];
    input.asOf = DEADLINE - 0.001;
    expect(planPaeEntry(input)).toEqual({
      status: "WAITING_FOR_QUOTE", reason: null, quoteIndex: null, plan: null, quoteRejections: [],
    });
  });

  it("expires at the deadline with no quote or a quote first received at the deadline", () => {
    for (const withQuote of [false, true]) {
      const input = fixture();
      input.quotes = withQuote
        ? [{ ...input.quotes[0], eventTime: DEADLINE, receivedTime: DEADLINE }]
        : [];
      input.asOf = DEADLINE;
      expect(planPaeEntry(input)).toMatchObject({ status: "EXPIRED", reason: "ENTRY_DEADLINE", plan: null });
    }
  });

  it("expires if signal availability itself reaches the deadline", () => {
    const input = fixture();
    input.signal.decisionTime = DEADLINE;
    input.quotes = [];
    input.asOf = DEADLINE;
    expect(planPaeEntry(input)).toMatchObject({ status: "EXPIRED", reason: "ENTRY_DEADLINE", plan: null });
  });

  it("expires on schedule even when signal publication remains unavailable", () => {
    const input = fixture();
    input.signal.decisionTime = SIGNAL_END + 10;
    input.quotes = [];
    input.asOf = DEADLINE - 0.001;
    expect(planPaeEntry(input).status).toBe("WAITING_FOR_QUOTE");
    for (const asOf of [DEADLINE, SIGNAL_END + 9]) {
      input.asOf = asOf;
      expect(planPaeEntry(input)).toMatchObject({ status: "EXPIRED", reason: "ENTRY_DEADLINE" });
    }
  });

  it("admits just before the deadline and freezes holding expiry to the signal boundary", () => {
    const input = fixture();
    input.quotes = [{ ...input.quotes[0], eventTime: DEADLINE - 0.001, receivedTime: DEADLINE - 0.001 }];
    input.asOf = DEADLINE - 0.001;
    const plan = planned(input);
    expect(plan.decisionTime).toBe(DEADLINE - 0.001);
    expect(plan.entryDeadline).toBe(DEADLINE);
    expect(plan.holdingDeadline).toBe(SIGNAL_END + 900);
    expect(plan.holdingDeadline).not.toBe(plan.decisionTime + 900);
  });

  it("blocks entries at the regular-session cutoff and the earlier half-day cutoff", () => {
    const regular = fixture();
    moveSignal(regular, OPEN + 330 * 60);
    rejected(regular, "SESSION_ENTRY_CUTOFF");
    const short = fixture();
    short.session.closeTime = OPEN + 210 * 60;
    moveSignal(short, short.session.closeTime - 30 * 60);
    rejected(short, "SESSION_ENTRY_CUTOFF");
  });

  it("ignores wrong-symbol and future quotes without changing a known prefix result", () => {
    const input = fixture();
    const expected = planPaeEntry(input);
    input.quotes = [
      ...input.quotes,
      { ...input.quotes[0], symbol: "OTHER", eventTime: SIGNAL_DECISION + 0.01, receivedTime: input.asOf },
      { ...input.quotes[0], eventTime: input.asOf + 1, receivedTime: input.asOf + 1 },
    ];
    expect(planPaeEntry(input)).toEqual(expected);
    const waiting = fixture();
    waiting.quotes = [{ ...waiting.quotes[0], eventTime: waiting.asOf + 1, receivedTime: waiting.asOf + 1 }];
    expect(planPaeEntry(waiting).status).toBe("WAITING_FOR_QUOTE");
  });

  it("records quotes whose event or receipt precedes signal availability", () => {
    const input = fixture();
    const valid = input.quotes[0];
    input.quotes = [
      { ...valid, eventTime: SIGNAL_DECISION - 0.1, receivedTime: SIGNAL_DECISION - 0.1 },
      { ...valid, eventTime: SIGNAL_DECISION - 0.1, receivedTime: SIGNAL_DECISION },
      valid,
    ];
    const result = planPaeEntry(input);
    expect(result.status).toBe("PLANNED");
    expect(result.quoteIndex).toBe(2);
    expect(result.quoteRejections).toEqual([
      { quoteIndex: 0, reason: "BEFORE_SIGNAL" }, { quoteIndex: 1, reason: "BEFORE_SIGNAL" },
    ]);
  });

  it("skips invalid two-sided prices, crossed and unconfirmed locked quotes in receipt order", () => {
    const input = fixture();
    const quote = input.quotes[0];
    input.quotes = [
      { ...quote, bid: "0", receivedTime: SIGNAL_DECISION + 0.01 },
      { ...quote, ask: "0", receivedTime: SIGNAL_DECISION + 0.02 },
      { ...quote, bid: "100.21", receivedTime: SIGNAL_DECISION + 0.03 },
      { ...quote, bid: quote.ask, receivedTime: SIGNAL_DECISION + 0.04 },
      quote,
    ];
    const result = planPaeEntry(input);
    expect(result.status).toBe("PLANNED");
    expect(result.quoteIndex).toBe(4);
    expect(result.quoteRejections).toEqual([
      { quoteIndex: 0, reason: "INVALID_QUOTE_PRICE" },
      { quoteIndex: 1, reason: "INVALID_QUOTE_PRICE" },
      { quoteIndex: 2, reason: "CROSSED_QUOTE" },
      { quoteIndex: 3, reason: "UNCONFIRMED_LOCKED_QUOTE" },
    ]);
  });

  it("skips a quote whose event time is later than its receipt", () => {
    const input = fixture();
    input.quotes = [
      { ...input.quotes[0], eventTime: SIGNAL_DECISION + 0.03, receivedTime: SIGNAL_DECISION + 0.01 },
      input.quotes[0],
    ];
    const result = planPaeEntry(input);
    expect(result.status).toBe("PLANNED");
    expect(result.quoteIndex).toBe(1);
    expect(result.quoteRejections).toEqual([{ quoteIndex: 0, reason: "INVALID_QUOTE_TIME" }]);
  });

  it("admits a locked market only with explicit confirmation", () => {
    const input = fixture();
    input.quotes = [{ ...input.quotes[0], bid: "100.20", lockedMarketConfirmed: true }];
    expect(planned(input).quantity).toBe(62);
  });

  it("skips quotes older than one second but accepts exact freshness at receipt", () => {
    const input = fixture();
    const quote = input.quotes[0];
    input.quotes = [
      { ...quote, receivedTime: SIGNAL_DECISION + 1.001 },
      { ...quote, eventTime: SIGNAL_DECISION + 0.1, receivedTime: SIGNAL_DECISION + 1.1 },
    ];
    input.asOf = SIGNAL_DECISION + 3;
    const result = planPaeEntry(input);
    expect(result.status).toBe("PLANNED");
    expect(result.quoteIndex).toBe(1);
    expect(result.quoteRejections).toEqual([{ quoteIndex: 0, reason: "STALE_QUOTE" }]);
    expect(result.plan?.decisionTime).toBe(SIGNAL_DECISION + 1.1);
  });

  it("uses the absolute 250ms clock boundary and records rejected clock offsets", () => {
    for (const sign of [-1, 1]) {
      const input = fixture();
      const quote = input.quotes[0];
      input.quotes = [
        { ...quote, clockOffsetMs: sign * 251, receivedTime: SIGNAL_DECISION + 0.01 },
        { ...quote, clockOffsetMs: sign * 250 },
      ];
      const result = planPaeEntry(input);
      expect(result.status).toBe("PLANNED");
      expect(result.quoteIndex).toBe(1);
      expect(result.quoteRejections).toEqual([{ quoteIndex: 0, reason: "CLOCK_NOT_SYNCHRONIZED" }]);
    }
  });

  it("rejects out-of-order known quote receipts rather than sorting them into a better outcome", () => {
    const input = fixture();
    input.quotes = [input.quotes[0], { ...input.quotes[0], receivedTime: SIGNAL_DECISION + 0.01 }];
    rejected(input, "OUT_OF_ORDER_QUOTES");
  });

  it("terminates on the first valid but economically wide quote without retrying a better quote", () => {
    const input = fixture();
    input.quotes = [
      { ...input.quotes[0], bid: "100.00", receivedTime: SIGNAL_DECISION + 0.01 },
      input.quotes[0],
    ];
    const result = rejected(input, "SPREAD_TOO_WIDE");
    expect(result.quoteIndex).toBe(0);
    expect(result.quoteRejections).toEqual([]);
  });

  it("treats off-grid and ceiling failures as terminal admission failures", () => {
    for (const [bid, ask, reason] of [
      ["100.19", "100.201", "QUOTE_OFF_TICK"],
      ["100.43", "100.44", "ENTRY_ABOVE_CEILING"],
      ["100.415", "100.42", "QUOTE_OFF_TICK"],
    ] as const) {
      const input = fixture();
      input.quotes = [
        { ...input.quotes[0], bid, ask, receivedTime: SIGNAL_DECISION + 0.01 },
        input.quotes[0],
      ];
      expect(rejected(input, reason).quoteIndex).toBe(0);
    }
  });

  it("rejects invalid stop/entry geometry on the first valid quote without retrying", () => {
    const input = fixture();
    input.quotes = [
      { ...input.quotes[0], bid: "99.89", ask: "99.90", receivedTime: SIGNAL_DECISION + 0.01 },
      input.quotes[0],
    ];
    expect(rejected(input, "INVALID_PRICE_LEVELS").quoteIndex).toBe(0);
  });

  it("rejects a supplied tick band that cannot cover all frozen order prices", () => {
    const input = fixture();
    input.config.tickRule.minPrice = "100";
    rejected(input, "TICK_RULE_NOT_APPLICABLE");
    input.config.tickRule.minPrice = "0";
    input.config.tickRule.maxPriceExclusive = "100.7";
    rejected(input, "TICK_RULE_NOT_APPLICABLE");
  });
});

describe("PAE entry portfolio gates", () => {
  it("requires the portfolio to be available no later than the selected quote receipt", () => {
    const input = fixture();
    input.portfolio.availableTime = input.asOf;
    planned(input);
    input.portfolio.availableTime = input.asOf + 0.001;
    rejected(input, "PORTFOLIO_UNAVAILABLE");
  });

  it("accepts portfolio age exactly 30 seconds and rejects anything older", () => {
    const input = fixture();
    input.portfolio.availableTime = input.asOf - 30;
    planned(input);
    input.portfolio.availableTime = input.asOf - 30.001;
    rejected(input, "PORTFOLIO_STALE");
  });

  it("blocks kill switch, used attempt, already-open symbol and the two-position cap", () => {
    for (const [patch, reason] of [
      [{ killSwitchActive: true }, "KILL_SWITCH"],
      [{ entryAttemptAlreadyUsed: true }, "ENTRY_ATTEMPT_ALREADY_USED"],
      [{ symbolAlreadyOpen: true }, "SYMBOL_ALREADY_OPEN"],
      [{ openAndPendingPositions: 2 }, "MAX_POSITIONS"],
    ] as const) {
      const input = fixture();
      Object.assign(input.portfolio, patch);
      rejected(input, reason);
    }
    const input = fixture();
    input.portfolio.openAndPendingPositions = 1;
    planned(input);
  });

  it("blocks daily P&L at minus one percent using exact decimals, not an epsilon", () => {
    const input = fixture();
    input.portfolio.dayPnl = "-69.999999999999";
    planned(input);
    input.portfolio.dayPnl = "-70";
    rejected(input, "DAILY_LOSS_LIMIT");
    input.portfolio.dayPnl = "-70.000000000001";
    rejected(input, "DAILY_LOSS_LIMIT");
  });

  it("blocks a five-percent high-water drawdown inclusively", () => {
    const input = fixture();
    input.portfolio.markedEquity = "6650.000000000001";
    planned(input);
    input.portfolio.markedEquity = "6650";
    rejected(input, "DRAWDOWN_LIMIT");
    input.portfolio.markedEquity = "6649.999999999999";
    rejected(input, "DRAWDOWN_LIMIT");
  });

  it("does not plan zero quantity when cash, aggregate risk or gross capacity is exhausted", () => {
    for (const patch of [
      { cashAvailable: "0" }, { openRisk: "70" }, { grossExposure: "6300" },
    ]) {
      const input = fixture();
      Object.assign(input.portfolio, patch);
      rejected(input, "NO_CAPACITY");
    }
  });
});

describe("PAE frozen levels and fee-aware integer sizing", () => {
  it("freezes the canonical 62-share R plan with cost-inclusive loss and cash buffer", () => {
    const plan = planned(fixture());
    expect(plan.quantity).toBe(62);
    for (const [key, expected] of [
      ["entryLimit", "100.21"], ["stop", "99.94"], ["target", "100.7"],
      ["stopSlippageAllowance", "0.01"], ["buyFee", "0"], ["targetSellFee", "0"],
      ["stopSellFee", "0"], ["plannedReward", "30.38"], ["plannedLoss", "17.36"],
      ["cashReservation", "6275.1502"], ["grossNotional", "6213.02"],
    ] as const) money(plan[key], expected);
    expect(plan.netRewardRisk).toMatch(/^[0-9]+(?:\.[0-9]+)?$/);
    money(plan.netRewardRisk, "1.75");
    expect(plan.sizingIterations).toBeGreaterThan(0);
    expect(plan.sizingIterations).toBeLessThanOrEqual(10_000);
  });

  it("uses the lesser ceiling or ask-plus-tick without exceeding the ceiling", () => {
    const input = breakout();
    input.quotes = [{ ...input.quotes[0], bid: "101.39", ask: "101.40" }];
    money(planned(input).entryLimit, "101.4");
  });

  it("uses B cap-based stop and 2R target while requiring ask strictly above base high", () => {
    const input = breakout();
    const plan = planned(input);
    money(plan.entryLimit, "101.01");
    money(plan.stop, "100.52");
    money(plan.target, "101.99");
    money(plan.netRewardRisk, "1.96");
    input.quotes = [{ ...input.quotes[0], bid: "100.69", ask: "100.70" }];
    rejected(input, "BREAKOUT_ASK_NOT_ABOVE_BASE");
  });

  it("rejects B price risk above one percent of the frozen entry limit", () => {
    const input = breakout();
    input.signal.close = 102.1;
    input.signal.entryCeiling = 102.3042;
    input.quotes = [{ ...input.quotes[0], bid: "102.09", ask: "102.10" }];
    rejected(input, "STOP_DISTANCE_TOO_WIDE");
  });

  it("rounds prices on a half-cent grid and rejects a coarse grid whose net RR falls below 1.5", () => {
    const input = fixture();
    input.config.tickRule.increment = "0.005";
    const plan = planned(input);
    money(plan.entryLimit, "100.205");
    money(plan.stop, "99.945");
    money(plan.target, "100.7");
    money(plan.stopSlippageAllowance, "0.005");
    money(plan.plannedReward, "30.69");
    money(plan.plannedLoss, "16.43");
    input.config.tickRule.increment = "0.05";
    input.quotes = [{ ...input.quotes[0], bid: "100.15", ask: "100.20" }];
    rejected(input, "NET_REWARD_RISK_TOO_LOW");
  });

  it("charges fixed/minimum tickets explicitly and rejects an otherwise feasible zero-fee trade", () => {
    const input = fixture();
    const zero = planned(input);
    input.config.fees = fees();
    input.config.fees.buy.fixed = "0.2";
    input.config.fees.buy.minimum = "0.5";
    input.config.fees.sell.minimum = "0.5";
    const charged = planned(input);
    expect(charged.quantity).toBe(zero.quantity);
    money(charged.buyFee, "0.5");
    money(charged.plannedReward, "29.38");
    money(charged.plannedLoss, "18.36");
    money(charged.cashReservation, "6275.6502");
    input.config.fees.buy.minimum = "1";
    input.config.fees.sell.minimum = "1";
    rejected(input, "NET_REWARD_RISK_TOO_LOW");
  });

  it("uses distinct buy/target-sell/stop-sell notional fees with no duplicate spread charge", () => {
    const input = fixture();
    input.config.fees = fees();
    input.config.fees.buy = { fixed: "0.1", perShare: "0.001", notionalBps: "0.1", minimum: "0" };
    input.config.fees.sell = { fixed: "0.196", perShare: "0.002", notionalBps: "1", minimum: "0" };
    const plan = planned(input);
    expect(plan.quantity).toBe(62);
    money(plan.buyFee, "0.23");
    money(plan.targetSellFee, "0.95");
    money(plan.stopSellFee, "0.94");
    money(plan.plannedReward, "29.2");
    money(plan.plannedLoss, "18.53");
    money(plan.cashReservation, "6275.3802");
  });

  it("keeps fee charges separate from stop-slippage stress", () => {
    const input = fixture();
    input.config.fees = fees();
    input.config.fees.buy.fixed = "0.1";
    input.config.fees.sell.fixed = "0.1";
    const one = planned(input);
    input.config.policy.stopSlippageTicks = 0;
    const zero = planned(input);
    expect(zero.quantity).toBe(one.quantity);
    for (const key of ["buyFee", "targetSellFee", "stopSellFee", "plannedReward", "cashReservation"] as const) {
      money(zero[key], one[key]);
    }
    money(new D(one.plannedLoss).minus(zero.plannedLoss).toFixed(), "0.62");
  });

  it("includes equality at the exact trade-risk boundary and excludes an infinitesimal excess", () => {
    const input = fixture();
    input.config.policy.riskPerTradeFraction = "0.00248";
    expect(planned(input).quantity).toBe(62);
    input.config.policy.riskPerTradeFraction = "0.002479999999";
    expect(planned(input).quantity).toBe(61);
  });

  it("includes equality at exact buffered cash capacity without substituting marked equity", () => {
    const input = fixture();
    input.portfolio.cashAvailable = "6275.1502";
    expect(planned(input).quantity).toBe(62);
    input.portfolio.cashAvailable = "6275.150199999999";
    expect(planned(input).quantity).toBe(61);
  });

  it("subtracts reserved aggregate risk and gross exposure and respects displayed whole-share liquidity", () => {
    const input = fixture();
    input.portfolio.openRisk = "67.2";
    expect(planned(input).quantity).toBe(10);
    input.portfolio.openRisk = "0";
    input.portfolio.grossExposure = "5793.9395";
    expect(planned(input).quantity).toBe(5);
    input.portfolio.grossExposure = "0";
    input.quotes = [{ ...input.quotes[0], askSize: 3 }];
    expect(planned(input).quantity).toBe(3);
    input.config.policy.maxShares = 2;
    expect(planned(input).quantity).toBe(2);
    input.quotes = [{ ...input.quotes[0], askSize: 0 }];
    rejected(input, "NO_CAPACITY");
  });

  it("counts the full new cash reservation against the 90% capital cap", () => {
    const input = fixture();
    input.portfolio.grossExposure = "5798.95";
    const plan = planned(input);
    expect(plan.quantity).toBe(4);
    money(plan.cashReservation, "404.8484");
    expect(new D(input.portfolio.grossExposure).plus(plan.cashReservation).lte("6300")).toBe(true);
    expect(new D("5798.95").plus("506.0605").gt("6300")).toBe(true);
  });

  it("matches an exhaustive integer oracle despite fee-rounded nonmonotonic RR", () => {
    // q=40 passes; q=41 jumps to a CAD 2 buy ticket, and every q through 62 fails.
    // Searching RR by binary search would miss the largest admissible smaller order.
    for (const cap of [1, 20, 39, 40, 41, 50, 62]) {
      const input = fixture();
      input.config.fees = fees();
      input.config.fees.increment = "1";
      input.config.fees.buy.perShare = "0.025";
      input.config.policy.maxShares = cap;
      let oracleQuantity = 0;
      for (let q = 1; q <= cap; q += 1) {
        const shares = BigInt(q);
        const buyFeeCents = ((shares + BigInt(39)) / BigInt(40)) * BigInt(100);
        const rewardCents = shares * BigInt(49) - buyFeeCents;
        const lossCents = shares * BigInt(28) + buyFeeCents;
        const notionalCents = shares * BigInt(10021);
        const cashHundredthCents = notionalCents * BigInt(101) + buyFeeCents * BigInt(100);
        if (rewardCents > BigInt(0) && rewardCents * BigInt(2) >= lossCents * BigInt(3)
          && lossCents <= BigInt(3500) && lossCents <= BigInt(7000)
          && cashHundredthCents <= BigInt(63000000) && cashHundredthCents <= BigInt(70000000)) {
          oracleQuantity = q;
        }
      }
      if (oracleQuantity === 0) rejected(input, "NET_REWARD_RISK_TOO_LOW");
      else expect(planned(input).quantity).toBe(oracleQuantity);
    }
  });

  it("fails closed when its bounded search cannot prove a largest admissible quantity", () => {
    const input = fixture();
    input.config.policy.maxSizingIterations = 1;
    rejected(input, "SIZING_SEARCH_LIMIT");
  });

  it("keeps plans immutable, research-only, deterministic and does not mutate caller data", () => {
    const input = fixture();
    const before = structuredClone(input);
    const plan = planned(input);
    expect(input).toEqual(before);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.config.policy)).toBe(false);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(plan.researchOnly).toBe(true);
    expect(plan.executionAuthorized).toBe(false);
    expect(Reflect.set(plan, "quantity", 999)).toBe(false);
    expect(planned(input)).toEqual(plan);
    input.portfolio.cashAvailable = "0";
    expect(plan.quantity).toBe(62);
  });

  it("binds attempt identity to the account/session/symbol/mode/variant/signal, not fees or sizing", () => {
    const input = fixture();
    const initial = planned(input);
    input.config.policy.maxShares = 10;
    input.config.fees = fees();
    input.config.fees.buy.fixed = "0.01";
    const resized = planned(input);
    expect(resized.quantity).toBe(10);
    expect(resized.attemptKey).toBe(initial.attemptKey);
    expect(initial.attemptKey.length).toBeGreaterThan(0);
    expect(initial.configSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(resized.configSha256).not.toBe(initial.configSha256);
    for (const mutate of [
      (raw: PaeEntryInput) => { raw.portfolio.accountId = "paper-other"; },
      (raw: PaeEntryInput) => { raw.session.symbol = "OTHER"; raw.quotes = [{ ...raw.quotes[0], symbol: "OTHER" }]; },
      (raw: PaeEntryInput) => { raw.mode = "DELAYED"; },
      (raw: PaeEntryInput) => { moveSignal(raw, SIGNAL_END + 300); },
    ]) {
      const other = fixture();
      mutate(other);
      expect(planned(other).attemptKey).not.toBe(initial.attemptKey);
    }
    expect(planned(breakout()).attemptKey).not.toBe(initial.attemptKey);
    const nextDay = fixture();
    nextDay.session.sessionDate = "2026-03-10";
    nextDay.session.openTime += 86400;
    nextDay.session.closeTime += 86400;
    nextDay.base.startTime += 86400;
    nextDay.base.endTime += 86400;
    nextDay.base.decisionTime += 86400;
    moveSignal(nextDay, SIGNAL_END + 86400);
    expect(planned(nextDay).attemptKey).not.toBe(initial.attemptKey);
  });

  it("records explicit fee/tick settings in config SHA even when fees remain zero", () => {
    const input = fixture();
    const initial = planned(input);
    input.config.fees.id = "another-explicit-zero";
    const relabeled = planned(input);
    expect(relabeled.attemptKey).toBe(initial.attemptKey);
    expect(relabeled.configSha256).not.toBe(initial.configSha256);
    expect(relabeled.feeScheduleId).toBe("another-explicit-zero");
    input.config.tickRule.id = "audited-cent-band";
    const reticked = planned(input);
    expect(reticked.tickRuleId).toBe("audited-cent-band");
    expect(reticked.configSha256).not.toBe(relabeled.configSha256);
    expect(reticked.attemptKey).toBe(initial.attemptKey);
  });

  it("binds the selected signal once: a later better quote is not a second signal attempt", () => {
    const input = fixture();
    input.quotes = [
      { ...input.quotes[0], askSize: 0, receivedTime: SIGNAL_DECISION + 0.01 },
      input.quotes[0],
    ];
    const result = rejected(input, "NO_CAPACITY");
    expect(result.quoteIndex).toBe(0);
    input.portfolio.entryAttemptAlreadyUsed = true;
    input.quotes = [input.quotes[1]];
    rejected(input, "ENTRY_ATTEMPT_ALREADY_USED");
  });
});
