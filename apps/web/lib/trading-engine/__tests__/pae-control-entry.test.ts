import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PAE_CONTROL_VERSION, type PaeControlEntryInput } from "../pae-control-contracts";
import { DEFAULT_PAE_ENTRY_POLICY } from "../pae-entry-config";
import { planPaeControlEntry, planPaeEntry } from "../pae-entry-planning";
import { createPaeControlExecutionReplay, simulatePaeControlExecution, simulatePaeExecution } from "../pae-execution";
import type { PaeControlExecutionInput, PaeExecutionQuote } from "../pae-execution-contracts";
import { ZERO_PAE_FEE_SCHEDULE } from "../pae-fees";
import { preparePaeControlResearchAdmission, preparePaeResearchAdmission } from "../pae-research-admission";

const OPEN = Date.parse("2026-03-09T13:30:00Z") / 1000;
const SIGNAL = OPEN + 3900;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fixture(origin: PaeControlEntryInput["researchOrigin"] = "ORDINARY_BREAKOUT"): PaeControlEntryInput {
  const support = origin === "NO_PRESSURE_SUPPORT";
  return {
    researchOrigin: origin, controlVersion: PAE_CONTROL_VERSION,
    session: { symbol: "TEST", sessionDate: "2026-03-09", openTime: OPEN, closeTime: OPEN + 23400, openingPrice: 105 },
    mode: "IMMEDIATE", variant: support ? "PAE-R" : "PAE-B",
    base: { startTime: OPEN + 2100, endTime: OPEN + 3600, decisionTime: OPEN + 3601,
      high: support ? 100.7 : 102, low: 100, width: support ? 0.7 : 2 },
    signal: { barEndTime: SIGNAL, decisionTime: SIGNAL + 1, close: support ? 100.28 : 102,
      volume: 100, entryCeiling: support ? 100.42 : 102.204, volumeBaseline: null },
    quotes: [{ symbol: "TEST", eventTime: SIGNAL + 1.1, receivedTime: SIGNAL + 1.1,
      bid: support ? "100.19" : "102", ask: support ? "100.20" : "102.01", askSize: 1000,
      lockedMarketConfirmed: false, clockOffsetMs: 0 }],
    portfolio: { accountId: "control-test", availableTime: SIGNAL + 1, currency: "CAD", sessionStartEquity: "7000",
      markedEquity: "7000", equityHighWater: "7000", cashAvailable: "7000", openRisk: "0", grossExposure: "0",
      dayPnl: "0", openAndPendingPositions: 0, symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false },
    config: { fees: structuredClone(ZERO_PAE_FEE_SCHEDULE), tickRule: { id: "cent", increment: "0.01", minPrice: "0", maxPriceExclusive: "1000000" }, policy: { ...DEFAULT_PAE_ENTRY_POLICY } },
    asOf: SIGNAL + 1.1,
  };
}
function baseline(input: PaeControlEntryInput) {
  const { researchOrigin: _origin, controlVersion: _version, ...entry } = input;
  return entry;
}
function quote(entry: PaeControlEntryInput, time: number, target = false): PaeExecutionQuote {
  return { ...entry.quotes[0], eventTime: time, receivedTime: time, updateId: `update-${time}`, bidSize: 1000,
    marketState: "REGULAR", ...(target ? { bid: "104", ask: "104.01" } : {}) };
}
function execution(entry = fixture()): PaeControlExecutionInput {
  return { version: "pae-execution.v1", entry,
    options: { entryLatencySeconds: 0, exitLatencySeconds: 0, protectionLatencySeconds: 0,
      entryQuoteTimeoutSeconds: 2, entrySlippageTicks: 1, exitSlippageTicks: 0, stopTrigger: "BID", protectionOutcome: "ACKNOWLEDGED" },
    quotes: [quote(entry, entry.signal.barEndTime + 2), quote(entry, entry.signal.barEndTime + 3, true)], asOf: entry.signal.barEndTime + 4 };
}
function move(input: PaeControlEntryInput, signalMinutes: number, baseMinutes = signalMinutes - 5) {
  const end = OPEN + signalMinutes * 60;
  input.base.endTime = OPEN + baseMinutes * 60;
  input.base.startTime = input.base.endTime - 1500;
  input.base.decisionTime = input.base.endTime + 1;
  input.signal.barEndTime = end; input.signal.decisionTime = end + 1;
  input.quotes = [{ ...input.quotes[0], eventTime: end + 1.1, receivedTime: end + 1.1 }];
  input.portfolio.availableTime = end + 1; input.asOf = end + 1.1;
}

describe.each(["CONTROL", "BASELINE"] as const)("%s causal admission ordering", path => {
  const entry = () => fixture(path === "CONTROL" ? "ORDINARY_BREAKOUT" : "NO_PRESSURE_SUPPORT");
  const prepare = (input: PaeControlEntryInput, rows: readonly unknown[]) => path === "CONTROL"
    ? preparePaeControlResearchAdmission(input, rows)
    : preparePaeResearchAdmission(baseline(input), rows);

  it("resolves invalid setup at signal availability before a dirty later quote", () => {
    const input = entry(); input.base.width += 0.1; input.asOf = SIGNAL + 2;
    const result = prepare(input, [{ receivedTime: SIGNAL + 1.1, eventTime: SIGNAL + 1.1 }]);
    expect(result).toMatchObject({ dataError: null, result: { status: "REJECTED", reason: "INVALID_SETUP", plan: null },
      entryInput: { asOf: input.signal.decisionTime, quotes: [] } });
  });

  it("does not let a future portfolio snapshot hide a quote-independent setup rejection", () => {
    const input = entry(); input.base.width += 0.1; input.asOf = SIGNAL + 2;
    input.portfolio.availableTime = SIGNAL + 100;
    expect(prepare(input, [{ receivedTime: SIGNAL + 1.1, eventTime: SIGNAL + 1.1 }])).toMatchObject({
      dataError: null, result: { reason: "INVALID_SETUP" }, entryInput: { portfolio: { availableTime: SIGNAL + 100 } },
    });
  });

  it("waits for signal availability without consuming a future dirty quote or changing asOf", () => {
    const input = entry(); input.base.width += 0.1; input.asOf = SIGNAL + 0.5;
    input.portfolio.availableTime = SIGNAL + 100;
    expect(prepare(input, [{ receivedTime: SIGNAL + 1.1, eventTime: SIGNAL + 1.1 }])).toMatchObject({
      dataError: null, result: { status: "WAITING_FOR_QUOTE", reason: null }, entryInput: { asOf: SIGNAL + 0.5 },
    });
  });

  it("still admits a timely valid quote when the reporting horizon is beyond the deadline", () => {
    const input = entry(); const row = quote(input, SIGNAL + 1.1); input.asOf = SIGNAL + 10;
    const admitted = prepare(input, [row]);
    expect(admitted).toMatchObject({ dataError: null, result: { status: "PLANNED" }, entryInput: { asOf: row.receivedTime } });
    expect(prepare(input, [])).toMatchObject({ dataError: null, result: { status: "EXPIRED", reason: "ENTRY_DEADLINE" },
      entryInput: { asOf: SIGNAL + 10 } });
  });

  it("preserves expiry before an unavailable late signal and does not reject its setup early", () => {
    const input = entry(); input.base.width += 0.1; input.signal.decisionTime = SIGNAL + 6; input.asOf = SIGNAL + 5;
    expect(prepare(input, [{ receivedTime: SIGNAL + 6.1, eventTime: SIGNAL + 6.1 }])).toMatchObject({
      dataError: null, result: { status: "EXPIRED", reason: "ENTRY_DEADLINE" }, entryInput: { asOf: SIGNAL + 5 },
    });
  });

  it("keeps portfolio availability and malformed-payload checks quote-dependent for valid setups", () => {
    const input = entry(); input.asOf = SIGNAL + 2; input.portfolio.availableTime = SIGNAL + 100;
    expect(prepare(input, [quote(input, SIGNAL + 1.1)])).toMatchObject({ dataError: null, result: { reason: "PORTFOLIO_UNAVAILABLE" },
      entryInput: { asOf: SIGNAL + 1.1 } });
    expect(prepare(input, [{ receivedTime: SIGNAL + 1.1, eventTime: SIGNAL + 1.1 }])).toMatchObject({
      dataError: "INVALID_ADMISSION_QUOTE_ROW", result: null,
    });
  });
});

describe("explicit research control entry", () => {
  it.each(["0", "0.5"])("admits a feasible wide ordinary breakout with %s fixed fees, never through baseline", fixed => {
    const input = fixture(); input.config.fees.buy.fixed = fixed; input.config.fees.sell.fixed = fixed;
    const result = planPaeControlEntry(input);
    expect(result.status).toBe("PLANNED");
    expect(result.plan).toMatchObject({ researchOnly: true, executionAuthorized: false, researchOrigin: input.researchOrigin, controlVersion: PAE_CONTROL_VERSION });
    expect(Number(result.plan?.netRewardRisk)).toBeGreaterThanOrEqual(1.5);
    expect(Number(result.plan?.buyFee)).toBe(Number(fixed));
    expect(planPaeEntry(input)).toMatchObject({ reason: "INVALID_INPUT", plan: null });
    expect(planPaeEntry(baseline(input))).toMatchObject({ reason: "INVALID_SETUP", plan: null });
    const admission = preparePaeControlResearchAdmission({ ...input, quotes: [] }, [quote(input, input.asOf)]);
    expect(admission.result).toEqual(result); expect(admission.entryInput.researchOrigin).toBe(input.researchOrigin);
    expect(preparePaeResearchAdmission(input, []).result).toMatchObject({ reason: "INVALID_INPUT", plan: null });
  });

  it("keeps baseline economics and exact hashes while isolating controlled identities", () => {
    const input = fixture("NO_PRESSURE_SUPPORT");
    const normal = planPaeEntry(baseline(input)).plan!;
    const controlled = planPaeControlEntry(input).plan!;
    expect(normal).toBeTruthy(); expect(controlled).toBeTruthy();
    expect(normal.attemptKey).toBe(`pae-entry:${digest([input.portfolio.accountId, input.session.sessionDate, input.session.symbol, input.mode, input.variant, input.signal.barEndTime])}`);
    expect(normal.configSha256).toBe(digest(input.config));
    expect(normal).not.toHaveProperty("researchOrigin"); expect(normal).not.toHaveProperty("controlVersion");
    expect(controlled.attemptKey).not.toBe(normal.attemptKey); expect(controlled.configSha256).not.toBe(normal.configSha256);
    expect(controlled).toMatchObject({ quantity: normal.quantity, plannedLoss: normal.plannedLoss, plannedReward: normal.plannedReward, entryLimit: normal.entryLimit });
    const resized = structuredClone(input); resized.config.policy.maxShares = 10;
    expect(planPaeControlEntry(resized).plan?.attemptKey).toBe(controlled.attemptKey);
    const baseExecution = execution(input); const raw = { ...baseExecution, entry: baseline(input) };
    expect(simulatePaeExecution(raw).modelSha256).toBe(digest({ version: "pae-top-of-book.v1", config: input.config, options: raw.options }));
    expect(simulatePaeControlExecution(baseExecution).modelSha256).not.toBe(simulatePaeExecution(raw).modelSha256);
  });

  it("rejects missing, unknown, or tampered control fields rather than treating them as baseline", () => {
    const input = fixture();
    for (const raw of [baseline(input), { ...input, controlVersion: "v2" }, { ...input, researchOrigin: "BASELINE" }, { ...input, bypass: true }]) {
      expect(planPaeControlEntry(raw)).toMatchObject({ reason: "INVALID_INPUT", plan: null });
      expect(simulatePaeControlExecution({ ...execution(input), entry: raw }).status).toBe("INVALID_INPUT");
    }
    expect(simulatePaeExecution(execution(input)).status).toBe("INVALID_INPUT");
    expect(planPaeEntry({ ...baseline(input), researchOrigin: undefined }).reason).toBe("INVALID_INPUT");
  });

  it.each(["NO_PRESSURE_SUPPORT", "ORDINARY_BREAKOUT"] as const)("rejects wrong variant and inconsistent setup for %s", origin => {
    const wrong = fixture(origin); wrong.variant = wrong.variant === "PAE-R" ? "PAE-B" : "PAE-R";
    expect(planPaeControlEntry(wrong).reason).toBe("INVALID_SETUP");
    const mutations: Array<(input: PaeControlEntryInput) => void> = [
      input => { input.base.width += 0.1; }, input => { input.base.startTime -= 300; },
      input => { input.base.decisionTime = input.base.endTime; }, input => { input.signal.decisionTime = input.signal.barEndTime; },
      input => { input.signal.entryCeiling += 0.01; }, input => { input.session.sessionDate = "2026-03-10"; },
    ];
    for (const mutate of mutations) { const input = fixture(origin); mutate(input); expect(planPaeControlEntry(input).reason).toBe("INVALID_SETUP"); }
  });

  it("enforces support width, base timing boundaries, and the next-six-bar signal window", () => {
    for (const minutes of [30, 240]) { const input = fixture("NO_PRESSURE_SUPPORT"); move(input, minutes + 5, minutes); expect(planPaeControlEntry(input).status).toBe("PLANNED"); }
    for (const [signal, base] of [[30, 25], [250, 245], [95, 60], [60, 60]]) {
      const input = fixture("NO_PRESSURE_SUPPORT"); move(input, signal, base); expect(planPaeControlEntry(input).reason).toBe("INVALID_SETUP");
    }
    const wide = fixture("NO_PRESSURE_SUPPORT"); wide.base.low = 99.7; wide.base.width = 1; wide.signal.entryCeiling = 100.3;
    expect(planPaeControlEntry(wide).reason).toBe("INVALID_SETUP");
    const sixth = fixture("NO_PRESSURE_SUPPORT"); move(sixth, 90, 60); expect(planPaeControlEntry(sixth).status).toBe("PLANNED");
  });

  it("allows ordinary signals only at 30..270 minutes with the immediately preceding six-bar range", () => {
    for (const minutes of [30, 270]) { const input = fixture(); move(input, minutes); expect(planPaeControlEntry(input).status).toBe("PLANNED"); }
    for (const minutes of [25, 275]) { const input = fixture(); move(input, minutes); expect(planPaeControlEntry(input).reason).toBe("INVALID_SETUP"); }
    const earlier = fixture(); move(earlier, 65, 55); expect(planPaeControlEntry(earlier).reason).toBe("INVALID_SETUP");
  });

  it("retains shared stop-distance, RR, tick, cash, risk, quote, and deadline protections", () => {
    const tooWide = fixture(); tooWide.base.low = 97; tooWide.base.width = 5;
    expect(planPaeControlEntry(tooWide).reason).toBe("STOP_DISTANCE_TOO_WIDE");
    const expensive = fixture(); expensive.config.fees.buy.fixed = "100";
    expect(planPaeControlEntry(expensive).plan).toBeNull();
    const offTick = fixture(); offTick.quotes = [{ ...offTick.quotes[0], ask: "102.015" }]; expect(planPaeControlEntry(offTick).reason).toBe("QUOTE_OFF_TICK");
    const cash = fixture(); cash.portfolio.cashAvailable = "1"; expect(planPaeControlEntry(cash).reason).toBe("NO_CAPACITY");
    const risk = fixture(); risk.portfolio.openRisk = "70"; expect(planPaeControlEntry(risk).reason).toBe("NO_CAPACITY");
    const kill = fixture(); kill.portfolio.killSwitchActive = true; expect(planPaeControlEntry(kill).reason).toBe("KILL_SWITCH");
    const stale = fixture(); stale.quotes = [{ ...stale.quotes[0], eventTime: SIGNAL - 1 }]; expect(planPaeControlEntry(stale).plan).toBeNull();
    const late = fixture(); late.quotes = [{ ...late.quotes[0], receivedTime: SIGNAL + 5 }]; late.asOf = SIGNAL + 5;
    expect(planPaeControlEntry(late).status).toBe("EXPIRED");
  });

  it.each(["0", "0.5"])("replans and executes a wide ordinary control end-to-end with %s fees", fixed => {
    const input = execution(); input.entry.config.fees.buy.fixed = fixed; input.entry.config.fees.sell.fixed = fixed;
    const result = simulatePaeControlExecution(input);
    expect(result.status).toBe("CLOSED"); expect(result.fills.map(fill => fill.reason)).toEqual(["ENTRY", "TARGET"]);
    expect(result.plan).toEqual(planPaeControlEntry(input.entry).plan);
    expect(result.ledger?.positionQuantity).toBe(0); expect(Number(result.ledger?.feesPaid)).toBe(Number(fixed) * 2);
    expect(result).toMatchObject({ researchOnly: true, executionAuthorized: false, promotionEligible: false });
    const replay = createPaeControlExecutionReplay(input);
    for (const [index, row] of input.quotes.entries()) { replay.phase(row.receivedTime, "BEFORE_QUOTES"); replay.quote(row, index); replay.phase(row.receivedTime, "AFTER_QUOTES"); }
    replay.phase(input.asOf, "AFTER_QUOTES"); expect(replay.result(input.asOf)).toEqual(result);
  });
});
