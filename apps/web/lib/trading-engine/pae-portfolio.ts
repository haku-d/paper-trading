import { createHash } from "node:crypto";
import { z } from "zod";
import { parsePaePortfolioInput } from "./pae-portfolio-config";
import { createPaePortfolioLedger } from "./pae-portfolio-ledger";
import { preparePaeResearchHistory } from "./pae-research-history";
import { detectPaeSignals } from "./pae-signals";
import { createPaeExecutionReplay, PaeExecutionQuoteSchema, type PaeExecutionReplay } from "./pae-execution";
import { getPaeEntryQuoteRejection, planPaeEntry } from "./pae-entry-planning";
import { PaeEntryInputSchema } from "./pae-entry-config";
import { orderPaeQuoteBatch } from "./pae-quote-ordering";
import { summarizePaeResearch } from "./pae-research-summary";
import type { PaeEntryInput, PaeEntryQuote } from "./pae-entry-contracts";
import type { PaePortfolioReport } from "./pae-portfolio-contracts";
import type { PaeResearchSessionResult } from "./pae-research-contracts";

const receiptSchema = z.object({ receivedTime: z.number().finite().nonnegative() });
const entryQuoteSchema = PaeEntryInputSchema.shape.quotes.element.strip();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (symbol: string, date: string) => JSON.stringify([symbol, date]);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
type Stream = { id: string; symbol: string; openTime: number; rows: Array<{ rawQuote: unknown; quoteIndex: number; time: number | null }>;
  cursor: number; lastTime: number; failed: boolean; updates: Map<string, string> };
type Candidate = { row: PaeResearchSessionResult; id: string; template: PaeEntryInput; projected: PaeEntryQuote[]; checks: number; done: boolean };

/** One chronological account; all capital/risk snapshots come from already-observed execution. */
export function replayPaePortfolio(raw: unknown): PaePortfolioReport {
  const input = parsePaePortfolioInput(raw);
  const { dataset, selected, asOf } = preparePaeResearchHistory({ ...input, version: "pae-research.v1" });
  const ledger = createPaePortfolioLedger({ initialCash: input.initialCash, accountId: input.accountId, policy: input.config.policy, settlement: input.settlement });
  const markets = new Map(input.markets.map(market => [key(market.symbol, market.sessionDate), market]));
  const active = new Map<string, { engine: PaeExecutionReplay; row: PaeResearchSessionResult }>();
  const attempted = new Set<string>();
  const candidates: Candidate[] = [];
  const streams: Stream[] = [];
  const opens = new Map<number, string>();
  const calendars = new Map<string, { open: number; close: number }>();
  const times = new Set<number>([asOf]);
  const actions: PaePortfolioReport["actions"] = [];
  const equitySeries: PaePortfolioReport["equitySeries"] = [];
  const actionKeys = new Set<string>();
  const sessions = selected.map(({ session, bars, audit, priorSessionDates }) => {
    const calendar = calendars.get(session.sessionDate);
    if (calendar && (calendar.open !== session.openTime || calendar.close !== session.closeTime)) throw new Error("Inconsistent shared-account session calendar");
    calendars.set(session.sessionDate, { open: session.openTime, close: session.closeTime });
    if (session.openTime <= asOf) { opens.set(session.openTime, session.sessionDate); times.add(session.openTime); }
    if (session.closeTime <= asOf) times.add(session.closeTime);
    const signals = detectPaeSignals({ session, bars, mode: input.candidate.mode, asOf, history: dataset!.sessions,
      ...(priorSessionDates === undefined ? {} : { priorSessionDates }) });
    const signal = input.candidate.variant === "PAE-R" ? signals.range : signals.breakout;
    const row: PaeResearchSessionResult = { session, asOf, audit, baseDetection: signals.baseDetection, signal,
      stage: "NO_SIGNAL", reason: signal.signal === null ? signal.termination?.reason ?? signal.status : null, entry: null, execution: null };
    const id = key(session.symbol, session.sessionDate);
    const market = markets.get(id);
    if (market) {
      const rows = market.quotes.flatMap((rawQuote, quoteIndex) => {
        const receipt = receiptSchema.safeParse(rawQuote);
        // Future rows remain cursor barriers. Never expose a following backdated
        // row just because an earlier source row is not yet available.
        return [{ rawQuote, quoteIndex, time: receipt.success ? receipt.data.receivedTime : null }];
      });
      streams.push({ id, symbol: session.symbol, openTime: session.openTime, rows, cursor: 0, lastTime: session.openTime, failed: false, updates: new Map() });
    }
    const base = signals.baseDetection.base;
    if (!base || !signal.signal) return row;
    if (!market) { row.stage = "MARKET_DATA_MISSING"; row.reason = "QUOTE_STREAM_MISSING"; return row; }
    row.stage = "ADMISSION"; row.reason = null;
    const template: PaeEntryInput = { session, mode: input.candidate.mode, variant: input.candidate.variant, base, signal: signal.signal,
      quotes: [], asOf, config: { ...input.config, tickRule: market.tickRule },
      // Quote classification doesn't inspect this placeholder; real sizing always uses ledger.entryPortfolio.
      portfolio: { accountId: input.accountId, availableTime: signal.signal.decisionTime, currency: "CAD", sessionStartEquity: input.initialCash,
        markedEquity: input.initialCash, equityHighWater: input.initialCash, cashAvailable: input.initialCash, openRisk: "0", grossExposure: "0",
        dayPnl: "0", openAndPendingPositions: 0, symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false } };
    candidates.push({ row, id, template, projected: [], checks: 0, done: false });
    for (const time of [signal.signal.decisionTime, signal.signal.barEndTime + 5, signal.signal.barEndTime + 900]) if (time <= asOf) times.add(time);
    return row;
  });
  streams.sort((a, b) => compare(a.symbol, b.symbol) || compare(a.id, b.id));
  if (streams.reduce((count, stream) => count + stream.rows.filter(row => row.time === null || row.time <= asOf).length, 0) > 20000) throw new Error("Portfolio observed quote workload exceeds 20000 rows");
  candidates.sort((a, b) => a.template.signal.decisionTime - b.template.signal.decisionTime || compare(a.row.session.symbol, b.row.session.symbol));
  for (const release of input.settlement.releases) if (release.availableTime <= asOf) times.add(release.availableTime);
  const staticTimes = [...times].sort((a, b) => a - b);
  let staticIndex = 0;
  const nextStreamTime = (stream: Stream): number => stream.failed || stream.cursor >= stream.rows.length ? Infinity
    : Math.max(stream.lastTime, stream.rows[stream.cursor].time ?? stream.lastTime);
  const action = (type: string, time: number, reason: string, symbol: string | null = null) => {
    const id = JSON.stringify([type, reason, symbol, type === "ACCOUNT_ACTION" ? ledger.snapshot(time).sessionDate : time]);
    if (!actionKeys.has(id)) { actionKeys.add(id); actions.push({ type, time, reason, symbol }); }
  };
  const sync = (time: number) => {
    for (const [id, trade] of [...active]) {
      const result = trade.engine.result(time);
      trade.row.execution = result; trade.row.reason = result.reason;
      ledger.updateTrade(id, trade.row.session.symbol, result);
      if (result.status === "DATA_ERROR") ledger.suspend("EXECUTION_DATA_ERROR");
      if (result.breaches.length > 0) ledger.suspend("EXECUTION_SAFETY_BREACH");
      if (result.status === "CLOSED" || result.status === "UNFILLED") active.delete(id);
    }
  };
  const risk = (time: number) => {
    sync(time);
    const state = ledger.snapshot(time);
    if (state.emergencyFlatten || state.suspended) {
      const reason = state.emergencyFlatten ? "DAILY_EMERGENCY_LOSS_LIMIT" : "ACCOUNT_SUSPENDED";
      action("ACCOUNT_ACTION", time, reason);
      for (const { engine } of active.values()) {
        engine.cancelEntry(time, reason);
        if (state.emergencyFlatten) engine.requestExit("RISK_LIMIT", time);
      }
      sync(time);
    }
  };
  const failCandidate = (candidate: Candidate, reason: string) => {
    candidate.done = true; candidate.row.stage = "ADMISSION_DATA_ERROR"; candidate.row.reason = reason;
  };
  while (true) {
    const timerTimes = [...active.values()].map(trade => trade.engine.nextTimerTime()).filter((time): time is number => time !== null);
    const time = Math.min(staticTimes[staticIndex] ?? Infinity, ...streams.map(nextStreamTime), ...timerTimes);
    if (!Number.isFinite(time) || time > asOf) break;
    while (staticIndex < staticTimes.length && staticTimes[staticIndex] <= time) staticIndex++;
    for (const trade of active.values()) trade.engine.phase(time, "BEFORE_QUOTES");
    sync(time);
    const date = opens.get(time);
    if (date) ledger.startSession(date, time);
    ledger.settle(time);
    const offers = new Map<string, Array<{ rawQuote: unknown; quoteIndex: number }>>();
    const damaged: string[] = [];
    for (const stream of streams) {
      if (nextStreamTime(stream) !== time) continue;
      const batch: Array<{ rawQuote: unknown; quoteIndex: number }> = [];
      while (nextStreamTime(stream) === time) {
        const row = stream.rows[stream.cursor++];
        if (row.time === null || row.time < stream.lastTime) {
          // Replay the already-observed prefix before reporting the following
          // source-order error; corruption must not erase a preceding fill.
          if (batch.length > 0) { stream.cursor--; break; }
          const reason = row.time === null ? "INVALID_QUOTE_RECEIPT" : "OUT_OF_ORDER_QUOTES";
          damaged.push(reason); stream.failed = true;
          for (const trade of active.values()) if (trade.row.session.symbol === stream.symbol) trade.engine.quote(row.rawQuote, row.quoteIndex);
          for (const candidate of candidates) if (candidate.id === stream.id && !candidate.done) failCandidate(candidate, reason);
          break;
        }
        stream.lastTime = row.time; batch.push({ rawQuote: row.rawQuote, quoteIndex: row.quoteIndex });
      }
      const ordered = orderPaeQuoteBatch(batch);
      if (!ordered) {
        damaged.push("INVALID_QUOTE_ORDER_METADATA"); stream.failed = true;
        for (const trade of active.values()) if (trade.row.session.symbol === stream.symbol) trade.engine.quote(null, 0);
        for (const candidate of candidates) if (candidate.id === stream.id && !candidate.done) failCandidate(candidate, "INVALID_QUOTE_ORDER_METADATA");
        continue;
      }
      offers.set(stream.id, ordered);
    }
    // Global unresolved ties: event time, source ID, symbol, stable source row.
    // Streams were sorted by symbol/date, so the encoded index is a stable symbol tie-break.
    const merged = streams.flatMap((stream, streamIndex) => (offers.get(stream.id) ?? []).map(offer => ({ stream, offer, index: streamIndex * 10000 + offer.quoteIndex })));
    const mergedByIndex = new Map(merged.map(item => [item.index, item]));
    const orderedGlobal = orderPaeQuoteBatch(merged.map(item => ({ rawQuote: item.offer.rawQuote, quoteIndex: item.index })));
    if (!orderedGlobal) throw new Error("Inconsistent quote ordering metadata");
    for (const global of orderedGlobal) {
      const { stream, offer } = mergedByIndex.get(global.quoteIndex)!;
      const parsed = PaeExecutionQuoteSchema.safeParse(offer.rawQuote);
      let conflict = false;
      if (!parsed.success || parsed.data.symbol !== stream.symbol) { damaged.push("INVALID_QUOTE_PAYLOAD_OR_ROUTING"); stream.failed = true; }
      else {
        const { receivedTime: _receipt, ...payload } = parsed.data;
        const fingerprint = JSON.stringify(payload);
        const previous = stream.updates.get(parsed.data.updateId);
        conflict = previous !== undefined && previous !== fingerprint;
        if (conflict) { damaged.push("CONFLICTING_UPDATE_ID"); stream.failed = true; }
        else stream.updates.set(parsed.data.updateId, fingerprint);
      }
      for (const trade of active.values()) if (trade.row.session.symbol === stream.symbol) {
        trade.engine.quote(conflict || (parsed.success && parsed.data.symbol !== stream.symbol) ? null : offer.rawQuote, offer.quoteIndex);
      }
      sync(time);
      equitySeries.push(ledger.snapshot(time));
    }
    for (const trade of active.values()) trade.engine.phase(time, "AFTER_QUOTES");
    // Market corruption is already observable: suspend before any new admission.
    for (const reason of damaged) { ledger.suspend(reason); action("DATA_ERROR", time, reason); }
    risk(time);
    for (const candidate of candidates) {
      if (candidate.done || candidate.template.signal.decisionTime > time) continue;
      const { row, template, id } = candidate;
      const deadline = template.signal.barEndTime + 5;
      if (time >= deadline) {
        row.entry = planPaeEntry({ ...template, quotes: candidate.projected, asOf: time }); row.reason = row.entry.reason; candidate.done = true; continue;
      }
      const batch = offers.get(id) ?? [];
      for (const offer of batch) {
        const parsed = PaeExecutionQuoteSchema.safeParse(offer.rawQuote);
        if (!parsed.success || parsed.data.symbol !== row.session.symbol) { failCandidate(candidate, "INVALID_ADMISSION_QUOTE_ROW"); break; }
        const quote = parsed.data;
        if (quote.marketState === "HALTED" || quote.receivedTime < template.signal.decisionTime) continue;
        if (++candidate.checks > 1000) { failCandidate(candidate, "ADMISSION_WORKLOAD_LIMIT"); break; }
        const projected = entryQuoteSchema.parse(quote);
        candidate.projected.push(projected);
        if (getPaeEntryQuoteRejection(projected, template)) continue;
        candidate.done = true;
        const portfolio = ledger.entryPortfolio(row.session.symbol, time, attempted.has(id));
        if (!portfolio) { row.reason = ledger.snapshot(time).marksUsable ? "ACCOUNT_ENTRIES_BLOCKED" : "PORTFOLIO_MARK_UNAVAILABLE"; break; }
        const entry: PaeEntryInput = { ...template, quotes: candidate.projected, portfolio, asOf: time };
        row.entry = planPaeEntry(entry); row.reason = row.entry.reason;
        if (!row.entry.plan) break;
        attempted.add(id); row.stage = "EXECUTION";
        const engine = createPaeExecutionReplay({ version: "pae-execution.v1", entry, options: input.execution, quotes: [], asOf: time }, { accountRiskManagedExternally: true });
        active.set(id, { engine, row });
        action("ADMISSION", time, "IOC_SUBMITTED", row.session.symbol);
        sync(time);
        // Admission retains the first valid evidence; execution sees only the
        // latest book at this later submission phase, never a superseded snapshot.
        const currentBook = batch[batch.length - 1];
        engine.quote(currentBook.rawQuote, currentBook.quoteIndex);
        engine.phase(time, "AFTER_QUOTES");
        risk(time);
        break;
      }
      if (!candidate.done) {
        row.entry = { status: "WAITING_FOR_QUOTE", reason: null, quoteIndex: null, plan: null,
          quoteRejections: candidate.projected.flatMap((quote, quoteIndex) => {
            const reason = getPaeEntryQuoteRejection(quote, template); return reason ? [{ quoteIndex, reason }] : [];
          }) };
      }
    }
    risk(time);
    equitySeries.push(ledger.snapshot(time));
  }
  sync(asOf);
  const account = ledger.snapshot(asOf);
  const configuration = { initialCash: input.initialCash, accountId: input.accountId, config: input.config, execution: input.execution };
  return { version: "pae-portfolio-report.v1", status: "PROVISIONAL_SHARED_ACCOUNT_REPLAY", researchOnly: true,
    executionAuthorized: false, promotionEligible: false, finalTestEvaluated: false, controlsCompleted: false,
    stage: input.stage, candidate: input.candidate, manifest: input.manifest, manifestSha256: hash(input.manifest),
    historySource: dataset?.source ?? null, configuration,
    configurationSha256: hash({ model: "pae-shared-account.v1", candidate: input.candidate, stage: input.stage,
      ...configuration, settlement: input.settlement,
      ticks: selected.map(row => ({ symbol: row.session.symbol, date: row.session.sessionDate, tick: markets.get(key(row.session.symbol, row.session.sessionDate))?.tickRule ?? null })) }),
    settlement: input.settlement, warnings: [...(dataset?.warnings ?? ["NO_HISTORY_BEFORE_EVALUATION_END"]), "DECLARED_MANIFEST_AND_SETTLEMENT_NOT_VERIFIED",
      "FINAL_TEST_WITHHELD", "TOP_OF_BOOK_ATOMIC_OCO_PROXY", "STALE_MARKS_BLOCK_NEW_ENTRIES", "CONSERVATIVE_UTC_SPLIT_CUTOFF", "RESEARCH_CONTROLS_NOT_IMPLEMENTED"],
    sessions, summary: summarizePaeResearch(sessions), account, equitySeries, actions };
}
