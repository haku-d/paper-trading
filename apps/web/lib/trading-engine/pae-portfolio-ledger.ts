import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { PaeEntryPolicySchema } from "./pae-entry-config";
import type { PaePortfolioLedger, PaePortfolioLedgerInput, PaePortfolioSnapshot } from "./pae-portfolio-contracts";

const D = Decimal.clone({ precision: 128 });
// Computed execution amounts include share-scaled notionals and repeating partial-exit allocations.
const money = z.string().regex(/^[0-9]{1,27}(?:\.[0-9]{1,128})?(?![\s\S])/);
const signedMoney = z.string().regex(/^-?[0-9]{1,27}(?:\.[0-9]{1,128})?(?![\s\S])/);
const positiveMoney = money.pipe(z.string().refine((value) => new D(value).gt(0), "Expected positive cash"));
const label = z.string().trim().min(1).max(200);
const epoch = z.number().finite().refine((value) => Number.isFinite(new Date(value * 1000).getTime()), "Invalid Unix-second timestamp");
const sessionDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$(?![\s\S])/).pipe(z.string().refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Invalid session date"));
const inputSchema = z.object({
  initialCash: positiveMoney, accountId: label, policy: PaeEntryPolicySchema,
  settlement: z.object({ mode: z.enum(["IMMEDIATE_REUSE", "DECLARED_RELEASES"]),
    releases: z.array(z.object({ saleSessionDate: sessionDateSchema, availableTime: epoch }).strict()),
  }).strict().superRefine((settlement, ctx) => {
    if (settlement.mode === "IMMEDIATE_REUSE" && settlement.releases.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Immediate reuse must have no releases" });
    }
    const dates = settlement.releases.map((release) => release.saleSessionDate);
    if (new Set(dates).size !== dates.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate settlement sale date" });
    }
  }),
}).strict();
// Validate only fields consumed by this account reducer; execution owns the rest of its contract.
const resultSchema = z.object({
  status: z.enum(["INVALID_INPUT", "NOT_PLANNED", "WAITING_FOR_ENTRY", "UNFILLED", "OPEN", "EXIT_PENDING", "CLOSED", "DATA_ERROR"]),
  breaches: z.array(z.string()),
  ledger: z.object({ initialCash: positiveMoney, cash: signedMoney, cashReserved: money,
    positionQuantity: z.number().int().safe().nonnegative(), netTradePnl: signedMoney.nullable(),
    unrealizedPnl: signedMoney.nullable(), frozenRisk: money.nullable(), reservedRisk: money,
    markTime: epoch.nullable(), markStale: z.boolean(),
  }).nullable(),
  portfolioDelta: z.object({ openPositions: z.number().int().safe().nonnegative(), plannedRisk: money.nullable(),
    investedReservedCapital: money.nullable(),
  }).nullable(),
  fills: z.array(z.object({ side: z.enum(["BUY", "SELL"]), time: epoch, notional: money, feeDelta: money })),
});
const torontoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
});
function saleDate(time: number): string {
  const parts = torontoDate.formatToParts(new Date(time * 1000));
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

type Trade = { symbol: string; result: z.infer<typeof resultSchema>; fillCount: number };
type Credit = { amount: Decimal; availableTime: number | null };

/** Pure shared-account reducer. Main supplies monotone cumulative execution snapshots and event times. */
export function createPaePortfolioLedger(raw: PaePortfolioLedgerInput): PaePortfolioLedger {
  const input = inputSchema.parse(raw);
  const initialCash = new D(input.initialCash);
  const releases = new Map(input.settlement.releases.map((release) => [release.saleSessionDate, release.availableTime]));
  const trades = new Map<string, Trade>();
  let credits: Credit[] = [];
  let currentTime = -Infinity;
  let sessionDate: string | null = null;
  let sessionStartEquity: Decimal | null = null;
  let highWater = initialCash;
  let maxDrawdown = new D("0");
  let dailyStopped = false;
  let emergencyFlatten = false;
  let suspended = false;
  const breaches = new Set<string>();

  function suspend(reason: string): void {
    breaches.add(label.parse(reason));
    suspended = true;
  }
  function settle(time: number): void {
    currentTime = Math.max(currentTime, epoch.parse(time));
    credits = credits.filter((credit) => credit.availableTime === null || credit.availableTime > currentTime);
  }
  function snapshot(time: number): PaePortfolioSnapshot {
    settle(time);
    let cash = initialCash, reserved = new D("0"), equity: Decimal | null = initialCash;
    let risk = new D("0"), gross: Decimal | null = new D("0");
    let positions = 0, marksUsable = true, dataUsable = true;
    for (const { result } of trades.values()) {
      const { ledger, portfolioDelta: delta } = result;
      if (!ledger) {
        if (result.status === "OPEN" || result.status === "EXIT_PENDING" || result.status === "DATA_ERROR" || result.status === "WAITING_FOR_ENTRY") {
          equity = null; gross = null; marksUsable = false; dataUsable = false;
        }
        continue;
      }
      cash = cash.plus(new D(ledger.cash).minus(ledger.initialCash));
      reserved = reserved.plus(ledger.cashReserved);
      const active = ledger.positionQuantity > 0 || new D(ledger.cashReserved).gt(0) || (delta?.openPositions ?? 0) > 0;
      if (ledger.netTradePnl === null || (ledger.positionQuantity > 0 && ledger.unrealizedPnl === null)) equity = null;
      else if (equity !== null) equity = equity.plus(ledger.netTradePnl);
      if (ledger.positionQuantity > 0 && (ledger.markStale || ledger.netTradePnl === null || ledger.unrealizedPnl === null ||
        ledger.markTime === null || ledger.markTime > time || time - ledger.markTime > input.policy.maxPortfolioAgeSeconds)) marksUsable = false;
      if (active && (!delta || delta.plannedRisk === null || result.status === "DATA_ERROR")) dataUsable = false;
      positions += delta?.openPositions ?? (active ? 1 : 0);
      if (active) risk = risk.plus(delta?.plannedRisk ?? D.max(ledger.frozenRisk ?? "0", ledger.reservedRisk));
      if (active && (!delta || delta.investedReservedCapital === null)) { gross = null; marksUsable = false; }
      else if (gross !== null && delta) {
        // Pending commitments include the full fee/buffer reserve, never just planned notional.
        gross = gross.plus(ledger.positionQuantity === 0 ? D.max(delta.investedReservedCapital ?? "0", ledger.cashReserved) : delta.investedReservedCapital ?? "0");
      }
    }
    if (equity === null) marksUsable = false;
    const unsettled = credits.reduce((total, credit) => total.plus(credit.amount), new D("0"));
    const available = cash.minus(reserved).minus(unsettled);
    const dayPnl = equity !== null && sessionStartEquity !== null ? equity.minus(sessionStartEquity) : null;
    let drawdown: Decimal | null = null;
    if (equity !== null) {
      highWater = D.max(highWater, equity);
      drawdown = highWater.minus(equity).div(highWater);
      maxDrawdown = D.max(maxDrawdown, drawdown);
      if (drawdown.gte(input.policy.drawdownStopFraction)) suspend("DRAWDOWN_STOP");
    }
    if (dayPnl !== null && sessionStartEquity !== null && sessionStartEquity.gt(0)) {
      if (dayPnl.lte(sessionStartEquity.mul(input.policy.dailyStopFraction).negated())) dailyStopped = true;
      if (dayPnl.lte(sessionStartEquity.mul("-0.015"))) emergencyFlatten = true;
    }
    let capacityUsable = true;
    const breach = (condition: boolean, reason: string) => {
      if (condition) { breaches.add(reason); capacityUsable = false; }
    };
    breach(cash.lt(0), "NEGATIVE_CASH");
    breach(available.lt(0), "CASH_COMMITMENTS_EXCEED_CASH");
    breach(positions > input.policy.maxPositions, "POSITION_CAPACITY_EXCEEDED");
    breach(sessionStartEquity !== null && risk.gt(sessionStartEquity.mul(input.policy.aggregateRiskFraction)), "RISK_CAPACITY_EXCEEDED");
    breach(gross !== null && equity !== null && gross.gt(equity.mul(input.policy.grossExposureFraction)), "GROSS_CAPACITY_EXCEEDED");
    const entriesBlocked = suspended || emergencyFlatten || dailyStopped || !marksUsable || !dataUsable || !capacityUsable ||
      equity === null || equity.lte(0) || sessionStartEquity === null || sessionStartEquity.lte(0);
    return { time, sessionDate, initialCash: initialCash.toFixed(), cash: cash.toFixed(), cashReserved: reserved.toFixed(),
      unsettledCash: unsettled.toFixed(), cashAvailable: D.max("0", available).toFixed(), equity: equity?.toFixed() ?? null,
      marksUsable, sessionStartEquity: sessionStartEquity?.toFixed() ?? null, dayPnl: dayPnl?.toFixed() ?? null,
      equityHighWater: highWater.toFixed(), drawdownFraction: drawdown?.toFixed() ?? null,
      maxObservedDrawdownFraction: maxDrawdown.toFixed(), openRisk: risk.toFixed(), grossExposure: gross?.toFixed() ?? null,
      openAndPendingPositions: positions, entriesBlocked, emergencyFlatten, suspended, breaches: [...breaches] };
  }

  return {
    updateTrade(id, symbol, rawResult) {
      id = label.parse(id);
      symbol = label.parse(symbol);
      const result = resultSchema.parse(rawResult);
      const fillCount = trades.get(id)?.fillCount ?? 0;
      for (const fill of result.fills.slice(fillCount)) {
        if (input.settlement.mode !== "DECLARED_RELEASES" || fill.side !== "SELL") continue;
        const amount = new D(fill.notional).minus(fill.feeDelta);
        if (amount.lte(0)) continue;
        let availableTime = releases.get(saleDate(fill.time)) ?? null;
        if (availableTime !== null && availableTime <= fill.time) {
          suspend(`INVALID_SETTLEMENT_RELEASE:${id}:${saleDate(fill.time)}`);
          availableTime = null;
        }
        if (availableTime === null || availableTime > currentTime) credits.push({ amount, availableTime });
      }
      for (const breach of result.breaches) breaches.add(breach);
      trades.set(id, { symbol, result, fillCount: result.fills.length });
    },
    startSession(date, time) {
      date = sessionDateSchema.parse(date);
      epoch.parse(time);
      if (date === sessionDate) { settle(time); return; }
      const opening = snapshot(time);
      sessionDate = date;
      sessionStartEquity = opening.equity === null ? null : new D(opening.equity);
      dailyStopped = false;
      emergencyFlatten = false;
    },
    settle, suspend, snapshot,
    entryPortfolio(symbol, time, attemptAlreadyUsed) {
      symbol = label.parse(symbol);
      z.boolean().parse(attemptAlreadyUsed);
      const state = snapshot(time);
      if (!state.marksUsable || state.equity === null || new D(state.equity).lte(0) || state.sessionStartEquity === null ||
        new D(state.sessionStartEquity).lte(0) || state.grossExposure === null || state.dayPnl === null) return null;
      // A recovered daily-stop latch has no field in the entry contract; don't publish an admissible portfolio.
      if (state.entriesBlocked && !state.suspended && !state.emergencyFlatten) return null;
      // A kill switch must not mask missing risk/data or negative cash in an otherwise representable portfolio.
      if (new D(state.cash).lt(0) || [...trades.values()].some(({ result }) => {
        const active = (result.ledger?.positionQuantity ?? 0) > 0 || new D(result.ledger?.cashReserved ?? "0").gt(0) || (result.portfolioDelta?.openPositions ?? 0) > 0;
        return active && (result.status === "DATA_ERROR" || !result.portfolioDelta || result.portfolioDelta.plannedRisk === null);
      })) return null;
      const symbolAlreadyOpen = [...trades.values()].some((trade) => trade.symbol === symbol &&
        ((trade.result.portfolioDelta?.openPositions ?? 0) > 0 || (trade.result.ledger?.positionQuantity ?? 0) > 0 || new D(trade.result.ledger?.cashReserved ?? "0").gt(0)));
      return { accountId: input.accountId, availableTime: time, currency: "CAD", sessionStartEquity: state.sessionStartEquity,
        markedEquity: state.equity, equityHighWater: state.equityHighWater, cashAvailable: state.cashAvailable,
        openRisk: state.openRisk, grossExposure: state.grossExposure, dayPnl: state.dayPnl,
        openAndPendingPositions: state.openAndPendingPositions, symbolAlreadyOpen,
        entryAttemptAlreadyUsed: attemptAlreadyUsed, killSwitchActive: state.suspended || state.emergencyFlatten };
    },
  };
}
