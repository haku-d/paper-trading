import { createHash } from "node:crypto";
import { Decimal } from "@prisma/client/runtime/library";
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS } from "./pae-contracts";
import { detectPaeBase } from "./pae-detector";
import { PaeControlEntryInputSchema, PaeEntryInputSchema } from "./pae-entry-config";
import type { PaeControlEntryInput } from "./pae-control-contracts";
import { createPaeFeeCalculator } from "./pae-fees";
import type { PaeEntryInput, PaeEntryPlan, PaeEntryQuote, PaeEntryRejection, PaeEntryResult, PaeQuoteRejection } from "./pae-entry-contracts";

const D = Decimal.clone({ precision: 128 });
const dec = (value: string | number) => new D(value.toString());
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const down = (price: Decimal, tick: Decimal) => price.div(tick).floor().mul(tick);

function validSetup(input: PaeEntryInput, control: PaeControlEntryInput | null): boolean {
  try {
    detectPaeBase({ session: input.session, mode: input.mode, bars: [], asOf: input.asOf });
  } catch { return false; }
  const { base, signal, session, variant } = input;
  const width = dec(base.high).minus(dec(base.low));
  const ceiling = variant === "PAE-R" ? dec(base.low).plus(width.mul("0.60")) : dec(signal.close).mul("1.002");
  const ordinary = control?.researchOrigin === "ORDINARY_BREAKOUT";
  if (control) {
    if (ordinary) {
      if (variant !== "PAE-B" || base.endTime !== signal.barEndTime - PAE_BAR_SECONDS ||
        signal.barEndTime < session.openTime + 30 * 60 || signal.barEndTime > session.openTime + 270 * 60) return false;
    } else if (variant !== "PAE-R" || base.endTime < session.openTime + 30 * 60 || base.endTime > session.openTime + 240 * 60) return false;
  }
  return width.gt(0) && width.toNumber() === base.width && (ordinary || width.lte(dec(base.high).mul("0.007"))) &&
    base.startTime === base.endTime - 5 * PAE_BAR_SECONDS && (ordinary ? base.startTime >= session.openTime : base.startTime > session.openTime) &&
    base.endTime <= session.closeTime && (base.endTime - session.openTime) % PAE_BAR_SECONDS === 0 &&
    base.decisionTime >= base.endTime + PAE_DECISION_DELAY_SECONDS &&
    signal.barEndTime > base.endTime && signal.barEndTime <= Math.min(base.endTime + 6 * PAE_BAR_SECONDS, session.closeTime) &&
    (signal.barEndTime - session.openTime) % PAE_BAR_SECONDS === 0 &&
    signal.decisionTime >= Math.max(signal.barEndTime + PAE_DECISION_DELAY_SECONDS, base.decisionTime) &&
    signal.entryCeiling === ceiling.toNumber();
}

/** Quote eligibility only; callers must first validate the quote's structural schema. */
export function getPaeEntryQuoteRejection(quote: PaeEntryQuote, input: PaeEntryInput): PaeQuoteRejection | null {
  if (quote.eventTime < input.signal.decisionTime || quote.receivedTime < input.signal.decisionTime) return "BEFORE_SIGNAL";
  if (quote.eventTime > quote.receivedTime) return "INVALID_QUOTE_TIME";
  const bid = dec(quote.bid), ask = dec(quote.ask);
  if (bid.lte(0) || ask.lte(0)) return "INVALID_QUOTE_PRICE";
  if (bid.gt(ask)) return "CROSSED_QUOTE";
  if (bid.eq(ask) && !quote.lockedMarketConfirmed) return "UNCONFIRMED_LOCKED_QUOTE";
  if (dec(quote.receivedTime).minus(dec(quote.eventTime)).gt(input.config.policy.maxQuoteAgeSeconds)) return "STALE_QUOTE";
  if (Math.abs(quote.clockOffsetMs) > 250) return "CLOCK_NOT_SYNCHRONIZED";
  return null;
}

/** Pure research proposal. No broker orders, fills, durable attempts or reservation writes. */
export function planPaeEntry(raw: unknown): PaeEntryResult {
  return planEntry(raw, false);
}

/** Explicitly versioned control selection; never usable as a baseline width/timing override. */
export function planPaeControlEntry(raw: unknown): PaeEntryResult {
  return planEntry(raw, true);
}

function planEntry(raw: unknown, controlled: boolean): PaeEntryResult {
  const quoteRejections: PaeEntryResult["quoteRejections"] = [];
  const reject = (reason: PaeEntryRejection, quoteIndex: number | null = null): PaeEntryResult => ({ status: "REJECTED", reason, quoteIndex, plan: null, quoteRejections });
  const expire = (): PaeEntryResult => ({ status: "EXPIRED", reason: "ENTRY_DEADLINE", quoteIndex: null, plan: null, quoteRejections });
  const wait = (): PaeEntryResult => ({ status: "WAITING_FOR_QUOTE", reason: null, quoteIndex: null, plan: null, quoteRejections });
  const controlParsed = controlled ? PaeControlEntryInputSchema.safeParse(raw) : null;
  const parsed = controlParsed ?? PaeEntryInputSchema.safeParse(raw);
  if (!parsed.success) return reject("INVALID_INPUT");
  const input = parsed.data;
  const control = controlParsed?.success ? controlParsed.data : null;
  const stamp = control ? { controlVersion: control.controlVersion, researchOrigin: control.researchOrigin } : null;
  const { session, signal, config, portfolio, base } = input;
  const deadline = signal.barEndTime + 5;
  if (input.asOf < signal.decisionTime) return input.asOf >= deadline ? expire() : wait();
  const cutoff = Math.min(session.openTime + 330 * 60, session.closeTime - 30 * 60);
  if (signal.decisionTime >= cutoff) return reject("SESSION_ENTRY_CUTOFF");
  if (!validSetup(input, control)) return reject("INVALID_SETUP");
  if (signal.decisionTime >= deadline) return expire();

  for (const [quoteIndex, quote] of input.quotes.entries()) {
    if (quote.symbol !== session.symbol || quote.receivedTime > input.asOf) continue;
    if (quote.receivedTime >= deadline) continue;
    const reason = getPaeEntryQuoteRejection(quote, input);
    if (reason) { quoteRejections.push({ quoteIndex, reason }); continue; }
    // A backdated row already available at this candidate invalidates ordering; later rows cannot rewrite it.
    const knownPrefix = input.quotes.filter((item) => item.symbol === session.symbol && item.receivedTime <= quote.receivedTime);
    if (knownPrefix.some((item, index) => index > 0 && item.receivedTime < knownPrefix[index - 1].receivedTime)) return reject("OUT_OF_ORDER_QUOTES", quoteIndex);
    if (quote.receivedTime >= cutoff) return reject("SESSION_ENTRY_CUTOFF", quoteIndex);
    if (portfolio.availableTime > quote.receivedTime) return reject("PORTFOLIO_UNAVAILABLE", quoteIndex);
    if (dec(quote.receivedTime).minus(dec(portfolio.availableTime)).gt(config.policy.maxPortfolioAgeSeconds)) return reject("PORTFOLIO_STALE", quoteIndex);
    if (portfolio.killSwitchActive) return reject("KILL_SWITCH", quoteIndex);
    if (portfolio.entryAttemptAlreadyUsed) return reject("ENTRY_ATTEMPT_ALREADY_USED", quoteIndex);
    if (portfolio.symbolAlreadyOpen) return reject("SYMBOL_ALREADY_OPEN", quoteIndex);
    if (portfolio.openAndPendingPositions >= config.policy.maxPositions) return reject("MAX_POSITIONS", quoteIndex);
    const startEquity = dec(portfolio.sessionStartEquity), markedEquity = dec(portfolio.markedEquity);
    if (dec(portfolio.dayPnl).lte(startEquity.mul(config.policy.dailyStopFraction).negated())) return reject("DAILY_LOSS_LIMIT", quoteIndex);
    const highWater = dec(portfolio.equityHighWater);
    if (highWater.minus(markedEquity).gte(highWater.mul(config.policy.drawdownStopFraction))) return reject("DRAWDOWN_LIMIT", quoteIndex);
    const bid = dec(quote.bid), ask = dec(quote.ask), tick = dec(config.tickRule.increment);
    if (ask.minus(bid).mul("2").gt(ask.plus(bid).mul("0.0015"))) return reject("SPREAD_TOO_WIDE", quoteIndex);
    if (!bid.mod(tick).isZero() || !ask.mod(tick).isZero()) return reject("QUOTE_OFF_TICK", quoteIndex);
    if (input.variant === "PAE-B" && ask.lte(base.high)) return reject("BREAKOUT_ASK_NOT_ABOVE_BASE", quoteIndex);
    const width = dec(base.high).minus(base.low);
    const ceiling = input.variant === "PAE-R" ? dec(base.low).plus(width.mul("0.60")) : dec(signal.close).mul("1.002");
    const entry = D.min(down(ceiling, tick), ask.plus(tick));
    if (entry.lt(ask)) return reject("ENTRY_ABOVE_CEILING", quoteIndex);
    const stop = down(input.variant === "PAE-R" ? dec(base.low).minus(entry.mul("0.0005")) : dec(base.high).minus(width.mul("0.25")), tick);
    const target = down(input.variant === "PAE-R" ? dec(base.high) : entry.plus(entry.minus(stop).mul("2")), tick);
    const stopAllowance = tick.mul(config.policy.stopSlippageTicks);
    const stoppedPrice = stop.minus(stopAllowance);
    if (entry.lte(stop) || target.lte(entry) || stoppedPrice.lte(0)) return reject("INVALID_PRICE_LEVELS", quoteIndex);
    if (input.variant === "PAE-B" && entry.minus(stop).gt(entry.mul("0.01"))) return reject("STOP_DISTANCE_TOO_WIDE", quoteIndex);
    const inBand = (price: Decimal) => price.gte(config.tickRule.minPrice) && price.lt(config.tickRule.maxPriceExclusive);
    if (![bid, ask, entry, stop, target, stoppedPrice].every(inBand)) return reject("TICK_RULE_NOT_APPLICABLE", quoteIndex);
    const rewardPerShare = target.minus(entry), lossPerShare = entry.minus(stoppedPrice);
    const minimumRR = dec(config.policy.minNetRewardRisk);
    if (rewardPerShare.lt(lossPerShare.mul(minimumRR))) return reject("NET_REWARD_RISK_TOO_LOW", quoteIndex);

    const fee = createPaeFeeCalculator(config.fees);
    const cache = new Map<number, { buyFee: Decimal; targetFee: Decimal; stopFee: Decimal; reward: Decimal; loss: Decimal; cash: Decimal; gross: Decimal; fits: boolean }>();
    let iterations = 0;
    const evaluate = (quantity: number) => {
      const cached = cache.get(quantity);
      if (cached) return cached;
      if (iterations >= config.policy.maxSizingIterations) return null;
      iterations += 1;
      const buyFee = dec(fee.calculate("BUY", quantity, entry.toFixed()));
      const targetFee = dec(fee.calculate("SELL", quantity, target.toFixed()));
      const stopFee = dec(fee.calculate("SELL", quantity, stoppedPrice.toFixed()));
      const gross = entry.mul(quantity);
      const cash = gross.mul(dec("1").plus(config.policy.cashBufferFraction)).plus(buyFee);
      const loss = lossPerShare.mul(quantity).plus(buyFee).plus(stopFee);
      const reward = rewardPerShare.mul(quantity).minus(buyFee).minus(targetFee);
      const fits = cash.lte(portfolio.cashAvailable) && cash.plus(portfolio.grossExposure).lte(markedEquity.mul(config.policy.grossExposureFraction)) &&
        loss.lte(startEquity.mul(config.policy.riskPerTradeFraction)) && loss.plus(portfolio.openRisk).lte(startEquity.mul(config.policy.aggregateRiskFraction));
      const value = { buyFee, targetFee, stopFee, reward, loss, cash, gross, fits };
      cache.set(quantity, value);
      return value;
    };
    // Capacity is monotone with nonnegative charges. Rounded fee/share ratios are not.
    let low = 0, high = Math.min(quote.askSize, config.policy.maxShares);
    while (low < high) {
      const mid = Math.floor((low + high + 1) / 2);
      const value = evaluate(mid);
      if (!value) return reject("SIZING_SEARCH_LIMIT", quoteIndex);
      if (value.fits) low = mid; else high = mid - 1;
    }
    if (low === 0) return reject("NO_CAPACITY", quoteIndex);
    for (let quantity = low; quantity >= 1; quantity -= 1) {
      const value = evaluate(quantity);
      if (!value) return reject("SIZING_SEARCH_LIMIT", quoteIndex);
      if (value.reward.lte(0) || value.reward.lt(value.loss.mul(minimumRR))) continue;
      const plan: PaeEntryPlan = Object.freeze({
        researchOnly: true, executionAuthorized: false,
        ...(stamp ?? {}),
        attemptKey: `pae-entry:${hash([portfolio.accountId, session.sessionDate, session.symbol, input.mode, input.variant, signal.barEndTime, ...(stamp ? [stamp.controlVersion, stamp.researchOrigin] : [])])}`,
        configSha256: hash(stamp ? { config, ...stamp } : config), feeScheduleId: fee.schedule.id, tickRuleId: config.tickRule.id,
        quoteIndex, decisionTime: quote.receivedTime, entryDeadline: deadline, holdingDeadline: signal.barEndTime + 900,
        quantity, entryLimit: entry.toFixed(), stop: stop.toFixed(), target: target.toFixed(), stopSlippageAllowance: stopAllowance.toFixed(),
        buyFee: value.buyFee.toFixed(), targetSellFee: value.targetFee.toFixed(), stopSellFee: value.stopFee.toFixed(),
        plannedReward: value.reward.toFixed(), plannedLoss: value.loss.toFixed(), netRewardRisk: value.reward.div(value.loss).toFixed(),
        cashReservation: value.cash.toFixed(), grossNotional: value.gross.toFixed(), sizingIterations: iterations,
      });
      return { status: "PLANNED", reason: null, quoteIndex, plan, quoteRejections };
    }
    return reject("NET_REWARD_RISK_TOO_LOW", quoteIndex);
  }
  return input.asOf >= deadline ? expire() : wait();
}
