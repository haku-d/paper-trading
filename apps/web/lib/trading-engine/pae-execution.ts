import { createHash } from "node:crypto";
import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { PaeControlEntryInputSchema, PaeEntryInputSchema } from "./pae-entry-config";
import { planPaeControlEntry, planPaeEntry } from "./pae-entry-planning";
import { createPaeFeeCalculator } from "./pae-fees";
import { createPaeExecutionLedger } from "./pae-execution-ledger";
import { orderPaeQuoteBatch } from "./pae-quote-ordering";
import type { PaeExecutionQuote, PaeExecutionResult, PaeExitReason } from "./pae-execution-contracts";

const D = Decimal.clone({ precision: 128 });
const seconds = z.number().finite().min(0).max(30);
const ticks = z.number().int().min(0).max(10000);
export const PaeExecutionQuoteSchema = PaeEntryInputSchema.shape.quotes.element.extend({
  updateId: z.string().min(1).max(200), bidSize: z.number().int().safe().min(0).max(1_000_000_000),
  marketState: z.enum(["REGULAR", "HALTED"]),
}).strict();
// Quote payloads are admitted individually only once causally available.
export const PaeExecutionInputSchema = z.object({
  version: z.literal("pae-execution.v1"), entry: PaeEntryInputSchema,
  quotes: z.array(z.unknown()).max(10000),
  options: z.object({ entryLatencySeconds: seconds, exitLatencySeconds: seconds, protectionLatencySeconds: seconds,
    entryQuoteTimeoutSeconds: seconds, entrySlippageTicks: ticks, exitSlippageTicks: ticks,
    stopTrigger: z.literal("BID"), protectionOutcome: z.enum(["ACKNOWLEDGED", "REJECTED"]),
  }).strict(), asOf: z.number().finite().nonnegative().max(8.64e12),
}).strict();

export const PaeControlExecutionInputSchema = PaeExecutionInputSchema.extend({ entry: PaeControlEntryInputSchema }).strict();

type Timer = { time: number; kind: "ENTRY_TIMEOUT" | "ACK" | "PROTECTION_TIMEOUT" | "TIME" | "SESSION_CLOSE" };

export interface PaeExecutionReplay {
  /** BEFORE drains earlier timers plus equal-time ACKs; AFTER drains all remaining timers through time. */
  phase(time: number, stage: "BEFORE_QUOTES" | "AFTER_QUOTES"): void;
  /** Caller-sorted market update; only a zero-latency protection ACK is drained automatically. */
  quote(rawQuote: unknown, quoteIndex: number): void;
  requestExit(reason: PaeExitReason, time: number): void;
  /** Reconciled simulated cancellation of an unfilled IOC only, not unknown broker-order handling. */
  cancelEntry(time: number, reason: string): void;
  /** Next relevant scheduled timer, not an exit-readiness timestamp or a reporting deadline. */
  nextTimerTime(): number | null;
  /** Detached valuation at/after the decision clock; does not advance timers, decisions, or that clock. */
  result(asOf: number): PaeExecutionResult;
}

const callTimeSchema = z.number().finite().nonnegative().max(8.64e12);
const exitReasonSchema = z.enum(["TARGET", "STOP", "TIME", "RECOVERY", "PROTECTION_FAILURE", "SESSION_CLOSE", "RISK_LIMIT"]);
const receiptSchema = z.object({ receivedTime: z.number().finite().nonnegative() });
const phaseSchema = z.enum(["BEFORE_QUOTES", "AFTER_QUOTES"]);

/**
 * Incremental top-of-book proxy. The caller routes/sorts quotes and brackets each
 * receipt batch with phases. Snapshots do not advance the decision clock.
 */
export function createPaeExecutionReplay(raw: unknown, options: { accountRiskManagedExternally?: boolean } = {}): PaeExecutionReplay {
  return createExecutionMachine(raw, options, false).replay;
}

/** Incremental control replay uses the same execution model with explicit control admission. */
export function createPaeControlExecutionReplay(raw: unknown, options: { accountRiskManagedExternally?: boolean } = {}): PaeExecutionReplay {
  return createExecutionMachine(raw, options, true).replay;
}

function createExecutionMachine(raw: unknown, replayOptions: { accountRiskManagedExternally?: boolean }, controlled: boolean) {
  const result: PaeExecutionResult = { researchOnly: true, executionAuthorized: false, promotionEligible: false,
    status: "INVALID_INPUT", reason: "INVALID_INPUT", entryResult: null, plan: null, modelSha256: null,
    attemptConsumed: false, cancelledEntryQuantity: 0, protectionActive: false, fills: [], events: [], quoteRejections: [], breaches: [], ledger: null, portfolioDelta: null };
  let clock = 0;
  const validateTime = (time: number) => {
    callTimeSchema.parse(time);
    if (time < clock) throw new RangeError("Execution call times must be monotone");
  };
  const moveClock = (time: number) => { validateTime(time); clock = time; };
  const inert: PaeExecutionReplay = {
    phase: (time, stage) => { phaseSchema.parse(stage); moveClock(time); }, quote: () => {},
    requestExit: (reason, time) => { exitReasonSchema.parse(reason); moveClock(time); },
    cancelEntry: (time, reason) => { z.string().min(1).parse(reason); moveClock(time); }, nextTimerTime: () => null,
    result: asOf => { validateTime(asOf); return structuredClone(result); },
  };
  const parsed = (controlled ? PaeControlExecutionInputSchema : PaeExecutionInputSchema).safeParse(raw);
  const machine = { replay: inert, state: result, input: parsed.success ? parsed.data : null };
  if (!parsed.success) return machine;
  const input = parsed.data;
  if (input.entry.asOf > input.asOf || input.entry.asOf < 0) return machine;
  const entryResult = controlled ? planPaeControlEntry(input.entry) : planPaeEntry(input.entry);
  result.entryResult = entryResult;
  result.plan = entryResult.plan;
  if (!entryResult.plan) {
    result.status = "NOT_PLANNED"; result.reason = entryResult.reason ?? entryResult.status; return machine;
  }
  const plan = entryResult.plan;
  clock = plan.decisionTime;
  const accountRiskManagedExternally = replayOptions.accountRiskManagedExternally === true;
  const { config, portfolio, session } = input.entry;
  const { options } = input;
  result.modelSha256 = createHash("sha256").update(JSON.stringify({ version: "pae-top-of-book.v1", config, options,
      ...(controlled ? { controlVersion: plan.controlVersion, researchOrigin: plan.researchOrigin } : {}),
    })).digest("hex");
  result.status = "WAITING_FOR_ENTRY"; result.reason = null; result.attemptConsumed = true;
  const ledger = createPaeExecutionLedger({ initialCash: portfolio.cashAvailable, maxEntryQuantity: plan.quantity, fees: config.fees });
  ledger.reserve(plan.cashReservation, plan.plannedLoss);
  const fees = createPaeFeeCalculator(config.fees);
  const tick = new D(config.tickRule.increment);
  const arrival = plan.decisionTime + options.entryLatencySeconds;
  const timeout = arrival + options.entryQuoteTimeoutSeconds;
  const emergencyTime = session.closeTime - 600;
  const timers: Timer[] = [ { time: timeout, kind: "ENTRY_TIMEOUT" },
    { time: plan.holdingDeadline, kind: "TIME" }, { time: emergencyTime, kind: "SESSION_CLOSE" } ];
  let entryDone = false, position = 0, filledAt: number | null = null;
  let protectionAcknowledged = false;
  let pending: { reason: PaeExitReason; ready: number; orderId: string } | null = null;
  const closingOrderId = (): string | undefined => pending?.orderId;
  const hasDataError = (): boolean => result.status === "DATA_ERROR";
  let latest: PaeExecutionQuote | null = null;
  let mark: { price: string; time: number } | undefined;
  let lastReceipt = -Infinity;
  let equityHighWater = new D(portfolio.equityHighWater);
  const seen = new Map<string, string>();
  const usedBids = new Set<string>();
  const addEvent = (type: string, time: number, reason: string | null = null) => result.events.push({ type, time, quantity: position, reason });
  const breach = (reason: string) => { if (!result.breaches.includes(reason)) result.breaches.push(reason); };
  addEvent("IOC_SUBMITTED", plan.decisionTime);
  const close = (reason: PaeExitReason, time: number) => {
    if (position === 0 || pending) return;
    pending = { reason, ready: time + options.exitLatencySeconds, orderId: `exit-${reason}` };
    // Atomic simulated OCO coordination: a pending market exit owns the residual.
    result.protectionActive = false; result.status = "EXIT_PENDING";
    addEvent("EXIT_REQUESTED", time, reason);
  };
  const usable = (quote: PaeExecutionQuote, time: number): string | null => {
    if (quote.symbol !== session.symbol) return "OTHER_SYMBOL";
    if (quote.marketState === "HALTED") return "HALTED";
    if (quote.eventTime > quote.receivedTime || quote.eventTime > time) return "INVALID_QUOTE_TIME";
    const bid = new D(quote.bid), ask = new D(quote.ask);
    if (bid.lte(0) || ask.lte(0)) return "INVALID_QUOTE_PRICE";
    if (bid.gt(ask)) return "CROSSED_QUOTE";
    if (bid.eq(ask) && !quote.lockedMarketConfirmed) return "UNCONFIRMED_LOCKED_QUOTE";
    if (time - quote.eventTime > config.policy.maxQuoteAgeSeconds) return "STALE_QUOTE";
    if (Math.abs(quote.clockOffsetMs) > 250) return "CLOCK_NOT_SYNCHRONIZED";
    if ([bid, ask].some(price => price.lt(config.tickRule.minPrice) || price.gte(config.tickRule.maxPriceExclusive))) return "TICK_RULE_NOT_APPLICABLE";
    if (!bid.mod(tick).isZero() || !ask.mod(tick).isZero()) return "QUOTE_OFF_TICK";
    return null;
  };
  const execute = (quote: PaeExecutionQuote, time: number, useCurrentBid = false) => {
    if (usable(quote, time)) return;
    if (!entryDone) {
      // No historical admission snapshot is treated as a future venue execution quote.
      if (time < arrival || quote.eventTime < arrival || time > timeout) return;
      entryDone = true;
      const price = new D(quote.ask).plus(tick.times(options.entrySlippageTicks));
      const quantity = Math.min(plan.quantity, quote.askSize);
      if (price.gt(plan.entryLimit) || quantity === 0) {
        ledger.releaseReservation(); result.cancelledEntryQuantity = plan.quantity;
        result.status = "UNFILLED"; result.reason = quantity === 0 ? "IOC_NO_LIQUIDITY" : "IOC_LIMIT_EXCEEDED";
        addEvent("IOC_CANCELLED", time, result.reason); return;
      }
      result.fills.push(ledger.fill({ orderId: "entry-IOC", side: "BUY", quantity, price: price.toFixed(), time, reason: "ENTRY" }));
      position = quantity; filledAt = time; result.cancelledEntryQuantity = plan.quantity - quantity;
      ledger.releaseReservation(); result.status = "OPEN"; addEvent("IOC_RECONCILED", time);
      const buyFee = new D(fees.calculate("BUY", quantity, price.toFixed()));
      const stopPrice = new D(plan.stop).minus(plan.stopSlippageAllowance);
      const loss = price.minus(stopPrice).times(quantity).plus(buyFee).plus(fees.calculate("SELL", quantity, stopPrice.toFixed()));
      const reward = new D(plan.target).minus(price).times(quantity).minus(buyFee).minus(fees.calculate("SELL", quantity, plan.target));
      // Below-stop improvement is an anomaly, not permission to redefine the frozen levels.
      if (loss.gt(0)) ledger.freezeRisk(loss.toFixed());
      else breach("NONPOSITIVE_FILLED_RISK");
      if (price.lte(plan.stop)) { breach("ENTRY_AT_OR_BELOW_STOP"); close("RECOVERY", time); }
      else if (loss.lte(0) || reward.lte(0) || reward.lt(loss.times(config.policy.minNetRewardRisk)) ||
        loss.gt(new D(portfolio.sessionStartEquity).times(config.policy.riskPerTradeFraction)) ||
        loss.plus(portfolio.openRisk).gt(new D(portfolio.sessionStartEquity).times(config.policy.aggregateRiskFraction))) {
        breach("FILLED_ECONOMICS_FAILED"); close("RECOVERY", time);
      }
      timers.push({ time: time + options.protectionLatencySeconds, kind: "ACK" }, { time: time + 2, kind: "PROTECTION_TIMEOUT" });
      if (time >= Math.min(plan.holdingDeadline, emergencyTime)) close(time >= emergencyTime ? "SESSION_CLOSE" : "TIME", time);
    }
    if (position === 0) return;
    if (!pending && result.protectionActive && new D(quote.bid).lte(plan.stop)) close("STOP", time);
    const isTarget = !pending && result.protectionActive && new D(quote.bid).gte(plan.target);
    if (!isTarget && (!pending || time < pending.ready || (!useCurrentBid && quote.eventTime < pending.ready))) return;
    if (usedBids.has(quote.updateId) || quote.bidSize === 0) return;
    const reason = isTarget ? "TARGET" : pending!.reason;
    const orderId = isTarget ? "exit-TARGET" : pending!.orderId;
    const price = isTarget ? new D(plan.target) : new D(quote.bid).minus(tick.times(options.exitSlippageTicks));
    if (price.lte(0) || price.lt(config.tickRule.minPrice) || price.gte(config.tickRule.maxPriceExclusive)) { breach("EXIT_PRICE_OUTSIDE_TICK_MODEL"); return; }
    const quantity = Math.min(position, quote.bidSize);
    result.fills.push(ledger.fill({ orderId, side: "SELL", quantity, price: price.toFixed(), time, reason }));
    usedBids.add(quote.updateId); position -= quantity;
    if (position === 0) { result.status = "CLOSED"; result.protectionActive = false; addEvent("POSITION_CLOSED", time, reason); }
  };
  const timer = (item: Timer) => {
    if (item.kind === "ENTRY_TIMEOUT" && !entryDone) {
      entryDone = true; ledger.releaseReservation(); result.status = "UNFILLED"; result.reason = "ENTRY_QUOTE_TIMEOUT";
      result.cancelledEntryQuantity = plan.quantity; addEvent("IOC_CANCELLED", item.time, result.reason);
    }
    if (position === 0) return;
    if (item.kind === "ACK") {
      if (options.protectionOutcome === "REJECTED") { breach("PROTECTION_REJECTED"); close("PROTECTION_FAILURE", item.time); }
      else if (!pending) { protectionAcknowledged = true; result.protectionActive = true; addEvent("PROTECTION_ACKNOWLEDGED", item.time); }
    }
    if (item.kind === "PROTECTION_TIMEOUT" && !protectionAcknowledged) { breach("PROTECTION_DEADLINE"); close("PROTECTION_FAILURE", item.time); }
    // Current stop/target is evaluated before a scheduled time exit at the same instant.
    if (latest) execute(latest, item.time);
    if (item.kind === "TIME" || item.kind === "SESSION_CLOSE") { close(item.kind, item.time); if (latest) execute(latest, item.time); }
  };
  const advance = (time: number, includeEqual: boolean, onlyAck = false) => {
    while (true) {
      timers.sort((a, b) => a.time - b.time || (a.kind === "ACK" ? -1 : b.kind === "ACK" ? 1 : 0));
      const index = timers.findIndex(t => t.time < time || (includeEqual && t.time === time && (!onlyAck || t.kind === "ACK")));
      if (index < 0) break;
      const item = timers.splice(index, 1)[0];
      timer(item);
    }
  };
  const dataError = (reason: string) => { result.status = "DATA_ERROR"; result.reason = reason; };
  machine.replay = {
    phase(time, stage) {
      phaseSchema.parse(stage); moveClock(time);
      if (!hasDataError()) advance(time, true, stage === "BEFORE_QUOTES");
    },
    quote(rawQuote, quoteIndex) {
      if (hasDataError()) return;
      const receipt = receiptSchema.safeParse(rawQuote);
      if (!receipt.success) { dataError("INVALID_QUOTE_ROW"); return; }
      const time = receipt.data.receivedTime;
      if (time < lastReceipt || time < clock) { dataError("OUT_OF_ORDER_QUOTES"); return; }
      const parsedQuote = PaeExecutionQuoteSchema.safeParse(rawQuote);
      if (!parsedQuote.success) { dataError("INVALID_QUOTE_ROW"); return; }
      const quote = parsedQuote.data;
      moveClock(time); lastReceipt = time;
      const { receivedTime: _receipt, ...payload } = quote;
      const fingerprint = JSON.stringify(payload);
      const previous = seen.get(quote.updateId);
      if (previous !== undefined && previous !== fingerprint) { dataError("CONFLICTING_UPDATE_ID"); return; }
      seen.set(quote.updateId, fingerprint);
      const rejection = usable(quote, time);
      if (rejection) result.quoteRejections.push({ quoteIndex, reason: rejection });
      latest = quote;
      if (!rejection) {
        mark = { price: quote.bid, time: quote.eventTime }; execute(quote, time);
        if (filledAt !== null && !accountRiskManagedExternally) {
          const snapshot = ledger.snapshot({ asOf: time, mark, closingOrderId: closingOrderId() });
          const pnl = new D(snapshot.netTradePnl!);
          const equity = new D(portfolio.markedEquity).plus(pnl);
          equityHighWater = D.max(equityHighWater, equity);
          if (equityHighWater.minus(equity).gte(equityHighWater.times(config.policy.drawdownStopFraction))) breach("MARKED_DRAWDOWN_SUSPENSION");
          if (new D(portfolio.dayPnl).plus(pnl).lte(new D(portfolio.sessionStartEquity).times("-0.015"))) {
            breach("DAILY_EMERGENCY_LOSS_LIMIT"); close("RISK_LIMIT", time); execute(quote, time);
          }
        }
      }
      // Quotes never drain timers, except a newly scheduled zero-latency ACK.
      if (options.protectionLatencySeconds === 0) {
        const ack = timers.findIndex(item => item.kind === "ACK" && item.time === time);
        if (ack >= 0) timer(timers.splice(ack, 1)[0]);
      }
    },
    requestExit(reason, time) {
      validateTime(time); exitReasonSchema.parse(reason); clock = time;
      if (hasDataError()) return;
      close(reason, time);
      // An external zero-latency action can use the current fresh book, but never
      // relax freshness, reuse liquidity, or bypass a positive-latency order.
      if (pending && latest) execute(latest, time, options.exitLatencySeconds === 0);
    },
    cancelEntry(time, reason) {
      validateTime(time); z.string().min(1).parse(reason); clock = time;
      if (hasDataError() || entryDone) return;
      entryDone = true; ledger.releaseReservation(); result.status = "UNFILLED"; result.reason = reason;
      result.cancelledEntryQuantity = plan.quantity; addEvent("IOC_CANCELLED", time, reason);
    },
    nextTimerTime() {
      if (hasDataError() || (entryDone && position === 0)) return null;
      const relevant = timers.filter(item => {
        if (item.kind === "ENTRY_TIMEOUT") return !entryDone;
        if (item.kind === "ACK") return position > 0 && (options.protectionOutcome === "REJECTED" || (!pending && !protectionAcknowledged));
        if (item.kind === "PROTECTION_TIMEOUT") return position > 0 && !protectionAcknowledged;
        return !entryDone || (position > 0 && !pending);
      });
      return relevant.length ? Math.min(...relevant.map(item => item.time)) : null;
    },
    result(asOf) {
      validateTime(asOf);
      const snapshotResult = structuredClone(result);
      const reportBreach = (reason: string) => { if (!snapshotResult.breaches.includes(reason)) snapshotResult.breaches.push(reason); };
      if (position > 0) {
        if (filledAt !== null && asOf >= filledAt + 2 && !protectionAcknowledged) reportBreach("PROTECTION_DEADLINE");
        if (asOf >= plan.holdingDeadline) reportBreach("HOLDING_DEADLINE_EXCEEDED");
        if (asOf >= session.closeTime) reportBreach("UNCLOSED_AT_SESSION_CLOSE");
      }
      snapshotResult.ledger = ledger.snapshot({ asOf, mark, closingOrderId: closingOrderId(), maxMarkAgeSeconds: config.policy.maxQuoteAgeSeconds });
      if (position > 0 && latest && usable(latest, asOf)) snapshotResult.ledger.markStale = true;
      const snapshot = snapshotResult.ledger;
      const openRisk = position > 0 ? snapshot.frozenRisk ?? plan.plannedLoss : !entryDone ? plan.plannedLoss : "0";
      snapshotResult.portfolioDelta = { cash: new D(snapshot.cash).minus(snapshot.initialCash).toFixed(), openPositions: position > 0 || !entryDone ? 1 : 0,
        plannedRisk: openRisk, investedReservedCapital: position > 0 ? mark ? new D(mark.price).times(position).toFixed() : null : snapshot.cashReserved,
        dayPnl: snapshot.netTradePnl };
      return snapshotResult;
    },
  };
  return machine;
}

/** Deterministic whole-envelope adapter over the incremental execution mechanics. */
export function simulatePaeExecution(raw: unknown): PaeExecutionResult {
  return simulateExecution(raw, false);
}

export function simulatePaeControlExecution(raw: unknown): PaeExecutionResult {
  return simulateExecution(raw, true);
}

function simulateExecution(raw: unknown, controlled: boolean): PaeExecutionResult {
  const { replay, state, input } = createExecutionMachine(raw, {}, controlled);
  if (!input) return replay.result(0);
  const initial = replay.result(input.asOf);
  if (!initial.plan) return initial;
  const plan = initial.plan;
  const session = input.entry.session;
  let lastReceipt = -Infinity;
  const hasDataError = () => state.status === "DATA_ERROR";
  const dataError = () => replay.quote(null, 0);
  // Receipt order is never repaired. Only equal-receipt market updates use the declared
  // event-time/source-id/stable-row tie-break, before scheduled exits at that instant.
  const symbolSchema = z.object({ symbol: z.string() });
  const observed = input.quotes.flatMap((rawQuote, quoteIndex) => {
    const receipt = receiptSchema.safeParse(rawQuote);
    if (receipt.success && (receipt.data.receivedTime > input.asOf || receipt.data.receivedTime < plan.decisionTime)) return [];
    const symbol = symbolSchema.safeParse(rawQuote);
    if (symbol.success && symbol.data.symbol !== session.symbol) return [];
    return [{ rawQuote, quoteIndex, header: receipt }];
  });
  for (let index = 0; index < observed.length;) {
    const row = observed[index];
    if (!row.header.success) { dataError(); break; }
    const time = row.header.data.receivedTime;
    if (time < lastReceipt) { replay.quote(row.rawQuote, row.quoteIndex); break; }
    replay.phase(time, "BEFORE_QUOTES");
    lastReceipt = time;
    const batch: Array<{ rawQuote: unknown; quoteIndex: number }> = [];
    while (index < observed.length) {
      const next = observed[index];
      if (!next.header.success || next.header.data.receivedTime !== time) break;
      batch.push({ rawQuote: next.rawQuote, quoteIndex: next.quoteIndex }); index++;
    }
    const ordered = orderPaeQuoteBatch(batch);
    if (!ordered) { dataError(); break; }
    for (const { rawQuote, quoteIndex } of ordered) {
      replay.quote(rawQuote, quoteIndex);
      if (hasDataError()) break;
    }
    if (hasDataError()) break;

    replay.phase(time, "AFTER_QUOTES");
  }
  if (!hasDataError()) replay.phase(input.asOf, "AFTER_QUOTES");
  return replay.result(input.asOf);
}
