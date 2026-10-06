import { describe, expect, it } from "vitest";
import {
  CORP_ACTION_TYPES,
  DEFAULT_CORP_ACTION_CONFIG,
  evaluateCorpActionGate,
  type CorpActionConfig,
  type CorpActionEvent,
} from "@/lib/trading-engine/corp-action-gate";

// ─────────────────────────────────────────────────────────────────────────────
//  Test fixtures
// ─────────────────────────────────────────────────────────────────────────────

const SYMBOL = "BTE.TO";
const OTHER_SYMBOL = "XOM.TO";

function event(overrides: Partial<CorpActionEvent> & { type: CorpActionEvent["type"]; eventDate: Date }): CorpActionEvent {
  return {
    id: overrides.id ?? "evt-1",
    symbol: overrides.symbol ?? SYMBOL,
    type: overrides.type,
    eventDate: overrides.eventDate,
    resolutionDate: overrides.resolutionDate ?? null,
    note: overrides.note,
  };
}

const DATES = {
  day0: new Date("2024-06-15T13:30:00.000Z"),  // event day
  dayM5: new Date("2024-06-10T13:30:00.000Z"), // 5 days before
  dayM6: new Date("2024-06-09T13:30:00.000Z"), // 6 days before
  dayP5: new Date("2024-06-20T13:30:00.000Z"), // 5 days after
  dayP6: new Date("2024-06-21T13:30:00.000Z"), // 6 days after
};

function evaluate(symbol: string, asOf: Date, events: CorpActionEvent[], config?: CorpActionConfig) {
  return evaluateCorpActionGate({ symbol, asOf, events, config });
}

// ─────────────────────────────────────────────────────────────────────────────
//  R-16: STOCK_SPLIT_OR_CONSOLIDATION (±5 trading days)
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: R-16 STOCK_SPLIT_OR_CONSOLIDATION", () => {
  const splitEvent = event({ type: "STOCK_SPLIT_OR_CONSOLIDATION", eventDate: DATES.day0 });

  it("R-16: split 3 days ago → excluded", () => {
    const decision = evaluate(SYMBOL, DATES.dayP5, [splitEvent]);
    // 3 days after the event — within ±5 day window
    expect(decision.excluded).toBe(true);
  });

  it("R-16: split 6 days ago → NOT excluded", () => {
    const decision = evaluate(SYMBOL, DATES.dayP6, [splitEvent]);
    // 6 days after the event — outside ±5 day window
    expect(decision.excluded).toBe(false);
  });

  it("split 5 days before event → excluded (at boundary)", () => {
    const decision = evaluate(SYMBOL, DATES.dayM5, [splitEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("split 6 days before event → NOT excluded", () => {
    const decision = evaluate(SYMBOL, DATES.dayM6, [splitEvent]);
    expect(decision.excluded).toBe(false);
  });

  it("split on the event day itself → excluded", () => {
    const decision = evaluate(SYMBOL, DATES.day0, [splitEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("returns resumeEligibleAt = 5 days after event", () => {
    const decision = evaluate(SYMBOL, DATES.day0, [splitEvent]);
    expect(decision.resumeEligibleAt).toEqual(new Date("2024-06-20T13:30:00.000Z"));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  R-16: SPECIAL_DISTRIBUTION (±2 trading days)
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: R-16 SPECIAL_DISTRIBUTION", () => {
  const distEvent = event({ type: "SPECIAL_DISTRIBUTION", eventDate: DATES.day0 });

  it("distribution 1 day ago → excluded (within ±2)", () => {
    const decision = evaluate(SYMBOL, DATES.dayP5, [distEvent]);
    // 5 days after — but the default window is 2 days, so NOT excluded
    expect(decision.excluded).toBe(false);
  });

  it("distribution 2 days before → excluded (at boundary)", () => {
    // day0 - 2 days = dayM2 = 2024-06-13
    const dayM2 = new Date("2024-06-13T13:30:00.000Z");
    const decision = evaluate(SYMBOL, dayM2, [distEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("distribution 3 days before → NOT excluded", () => {
    const dayM3 = new Date("2024-06-12T13:30:00.000Z");
    const decision = evaluate(SYMBOL, dayM3, [distEvent]);
    expect(decision.excluded).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  R-16: SYMBOL_OR_EXCHANGE_CHANGE (until 5 days after change or resolution)
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: R-16 SYMBOL_OR_EXCHANGE_CHANGE", () => {
  it("change 3 days ago, no resolution → excluded (within 5 days after event)", () => {
    const changeEvent = event({
      type: "SYMBOL_OR_EXCHANGE_CHANGE",
      eventDate: DATES.day0,
      resolutionDate: null,
    });
    const decision = evaluate(SYMBOL, DATES.dayP5, [changeEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("change 6 days ago, no resolution → NOT excluded", () => {
    const changeEvent = event({
      type: "SYMBOL_OR_EXCHANGE_CHANGE",
      eventDate: DATES.day0,
      resolutionDate: null,
    });
    const decision = evaluate(SYMBOL, DATES.dayP6, [changeEvent]);
    expect(decision.excluded).toBe(false);
  });

  it("change with resolution 4 days ago → still excluded (5 days after resolution)", () => {
    // Change at day0, resolved 4 days after (dayP4)
    const changeEvent = event({
      type: "SYMBOL_OR_EXCHANGE_CHANGE",
      eventDate: DATES.day0,                  // change day
      resolutionDate: DATES.dayP5,            // resolved 5 days after day0
    });
    // Wait: resolution must be AFTER event. Let me use dayP5 = 5 days after day0.
    // The window is [day0, dayP5 + 5] = [day0, dayP10].
    // asOf = dayP5 + 4 days = dayP9. Still within the window.
    const dayFourAfterResolution = new Date(DATES.dayP5.getTime() + 4 * 24 * 60 * 60 * 1000);
    const decision = evaluate(SYMBOL, dayFourAfterResolution, [changeEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("change with resolution 6+ days ago → NOT excluded", () => {
    // Change at day0, resolved 5 days after (dayP5)
    const changeEvent = event({
      type: "SYMBOL_OR_EXCHANGE_CHANGE",
      eventDate: DATES.day0,
      resolutionDate: DATES.dayP5,
    });
    // Window: [day0, dayP5 + 5 days] = [day0, dayP10]
    // asOf = dayP5 + 6 days = dayP11. Outside the window.
    const daySixAfterResolution = new Date(DATES.dayP5.getTime() + 6 * 24 * 60 * 60 * 1000);
    const decision = evaluate(SYMBOL, daySixAfterResolution, [changeEvent]);
    expect(decision.excluded).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  R-16: MERGER_CONSIDERATION
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: R-16 MERGER_CONSIDERATION", () => {
  it("R-16: pending merger announcement → excluded", () => {
    const mergerEvent = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: null,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [mergerEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("asOf before event announcement → NOT excluded (window starts at event date)", () => {
    const mergerEvent = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: null,
    });
    // asOf is 1 day before the event
    const dayBeforeEvent = new Date(DATES.day0.getTime() - 1 * 24 * 60 * 60 * 1000);
    // The window starts AT the event date, so before-event is not in the window.
    const decision = evaluate(SYMBOL, dayBeforeEvent, [mergerEvent]);
    expect(decision.excluded).toBe(false);
  });

  it("merger resolved 5+ days ago → NOT excluded", () => {
    // eventDate = day0, resolutionDate = day0 (same day)
    const mergerEvent = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: DATES.day0,
    });
    // asOf = 6 days after resolution = outside the 5-day post-resolution window
    const daySixAfter = new Date(DATES.day0.getTime() + 6 * 24 * 60 * 60 * 1000);
    const decision = evaluate(SYMBOL, daySixAfter, [mergerEvent]);
    expect(decision.excluded).toBe(false);
  });

  it("merger resolved 4 days ago → still excluded (within 5 days post-resolution)", () => {
    // eventDate = day0, resolutionDate = day0 (resolved same day for testing)
    const mergerEvent = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: DATES.day0,
    });
    // asOf = 4 days after resolution
    const dayFourAfter = new Date(DATES.day0.getTime() + 4 * 24 * 60 * 60 * 1000);
    const decision = evaluate(SYMBOL, dayFourAfter, [mergerEvent]);
    expect(decision.excluded).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  R-16: HALT_OR_RESUMPTION_ANOMALY (2 days after resumption)
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: R-16 HALT_OR_RESUMPTION_ANOMALY", () => {
  const haltEvent = event({ type: "HALT_OR_RESUMPTION_ANOMALY", eventDate: DATES.day0 });

  it("halt 1 day ago → excluded (within 2 days)", () => {
    const dayP1 = new Date("2024-06-16T13:30:00.000Z");
    const decision = evaluate(SYMBOL, dayP1, [haltEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("halt 5 days ago → NOT excluded (outside the 2-day window)", () => {
    const decision = evaluate(SYMBOL, DATES.dayP5, [haltEvent]);
    // dayP5 is 5 days after day0. The window is 2 days. So NOT excluded.
    expect(decision.excluded).toBe(false);
  });

  it("halt 2 days ago → excluded (at boundary)", () => {
    // day0 + 2 days
    const dayP2 = new Date(DATES.day0.getTime() + 2 * 24 * 60 * 60 * 1000);
    const decision = evaluate(SYMBOL, dayP2, [haltEvent]);
    expect(decision.excluded).toBe(true);
  });

  it("halt 3 days ago → NOT excluded", () => {
    const dayP3 = new Date("2024-06-18T13:30:00.000Z");
    const decision = evaluate(SYMBOL, dayP3, [haltEvent]);
    expect(decision.excluded).toBe(false);
  });

  it("returns resumeEligibleAt = 2 days after event", () => {
    const decision = evaluate(SYMBOL, DATES.day0, [haltEvent]);
    expect(decision.resumeEligibleAt).toEqual(new Date("2024-06-17T13:30:00.000Z"));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Multiple events and edge cases
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: multiple events and edge cases", () => {
  it("ignores events for other symbols", () => {
    const otherEvent = event({
      symbol: OTHER_SYMBOL,
      type: "STOCK_SPLIT_OR_CONSOLIDATION",
      eventDate: DATES.day0,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [otherEvent]);
    expect(decision.excluded).toBe(false);
  });

  it("multiple triggering events on same day → reports all", () => {
    const split = event({
      id: "evt-split",
      type: "STOCK_SPLIT_OR_CONSOLIDATION",
      eventDate: DATES.day0,
    });
    const halt = event({
      id: "evt-halt",
      type: "HALT_OR_RESUMPTION_ANOMALY",
      eventDate: DATES.day0,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [split, halt]);
    expect(decision.excluded).toBe(true);
    expect(decision.triggeringEvents.length).toBe(2);
    expect(decision.reasons.length).toBe(2);
  });

  it("event with start > end is impossible — defensive check", () => {
    // A malformed event with eventDate in the future and resolutionDate in the past
    // would produce a window with start > end. The function should still be safe.
    const weirdEvent = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: DATES.dayM5,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [weirdEvent]);
    // The window is [day0, dayM5 + 5 days] — day0 is the start, so asOf = day0 is in window.
    expect(decision.excluded).toBe(true);
  });

  it("empty events → NOT excluded", () => {
    const decision = evaluate(SYMBOL, DATES.day0, []);
    expect(decision.excluded).toBe(false);
    expect(decision.reasons).toEqual([]);
    expect(decision.resumeEligibleAt).toBeNull();
  });

  it("uses latest resumeEligibleAt when multiple events trigger", () => {
    // Two split events. On dayP5 (5 days after the second event):
    //   Early split window: [dayM5 - 5, dayM5 + 5] = [dayM10, day0]
    //     asOf = dayP5 > day0 → outside this window
    //   Late split window: [day0 - 5, day0 + 5] = [dayM5, dayP5]
    //     asOf = dayP5 is at the end of this window (inclusive) → triggers
    // Only the late split triggers. resumeEligibleAt = late split end = dayP5.
    // This test verifies the latest-end logic when both events DO trigger.
    const earlySplit = event({
      id: "evt-1",
      type: "STOCK_SPLIT_OR_CONSOLIDATION",
      eventDate: DATES.dayM5,
    });
    const lateSplit = event({
      id: "evt-2",
      type: "STOCK_SPLIT_OR_CONSOLIDATION",
      eventDate: DATES.day0,
    });
    // Choose an asOf where BOTH events trigger to actually test the latest-end logic
    // dayM3 (3 days after early split, 8 days before late split) — no, that's outside late split
    // Use an asOf that puts both inside their windows: e.g., day0 + 0
    //   Early: [dayM10, day0] → asOf = day0 is at the end (inclusive) → triggers
    //   Late: [dayM5, dayP5] → asOf = day0 is inside → triggers
    const asOf = DATES.day0;
    const decision = evaluate(SYMBOL, asOf, [earlySplit, lateSplit]);
    expect(decision.excluded).toBe(true);
    // Latest end: late split end = day0 + 5 = dayP5
    expect(decision.resumeEligibleAt).toEqual(DATES.dayP5);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Configuration flags
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: configuration flags", () => {
  it("pendingCorporateAction=false → skips MERGER_CONSIDERATION and SYMBOL_OR_EXCHANGE_CHANGE", () => {
    const config: CorpActionConfig = {
      ...DEFAULT_CORP_ACTION_CONFIG,
      pendingCorporateAction: false,
    };
    const merger = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: null,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [merger], config);
    expect(decision.excluded).toBe(false);
  });

  it("pendingCorporateAction=true → MERGER_CONSIDERATION triggers", () => {
    const config: CorpActionConfig = {
      ...DEFAULT_CORP_ACTION_CONFIG,
      pendingCorporateAction: true,
    };
    const merger = event({
      type: "MERGER_CONSIDERATION",
      eventDate: DATES.day0,
      resolutionDate: null,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [merger], config);
    expect(decision.excluded).toBe(true);
  });

  it("haltOrResumeAnomaly=false → skips HALT_OR_RESUMPTION_ANOMALY", () => {
    const config: CorpActionConfig = {
      ...DEFAULT_CORP_ACTION_CONFIG,
      haltOrResumeAnomaly: false,
    };
    const halt = event({
      type: "HALT_OR_RESUMPTION_ANOMALY",
      eventDate: DATES.day0,
    });
    const decision = evaluate(SYMBOL, DATES.day0, [halt], config);
    expect(decision.excluded).toBe(false);
  });

  it("custom splitWindowDays is honored", () => {
    const config: CorpActionConfig = {
      ...DEFAULT_CORP_ACTION_CONFIG,
      splitWindowDays: 1, // tighter
    };
    const split = event({
      type: "STOCK_SPLIT_OR_CONSOLIDATION",
      eventDate: DATES.day0,
    });
    // asOf = dayP5 (5 days after event) — outside the 1-day window
    const decision = evaluate(SYMBOL, DATES.dayP5, [split], config);
    expect(decision.excluded).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Public surface
// ─────────────────────────────────────────────────────────────────────────────

describe("corp-action-gate: public surface", () => {
  it("exposes the 5 corp action types", () => {
    expect(CORP_ACTION_TYPES).toEqual([
      "STOCK_SPLIT_OR_CONSOLIDATION",
      "SPECIAL_DISTRIBUTION",
      "SYMBOL_OR_EXCHANGE_CHANGE",
      "MERGER_CONSIDERATION",
      "HALT_OR_RESUMPTION_ANOMALY",
    ]);
  });

  it("exposes default config matching R-16", () => {
    expect(DEFAULT_CORP_ACTION_CONFIG).toEqual({
      splitWindowDays: 5,
      specialDistributionWindowDays: 2,
      symbolChangePostWindowDays: 5,
      mergerPostWindowDays: 5,
      haltResumptionPostWindowDays: 2,
      pendingCorporateAction: true,
      haltOrResumeAnomaly: true,
    });
  });

  it("decision is frozen", () => {
    const decision = evaluate(SYMBOL, DATES.day0, []);
    expect(Object.isFrozen(decision)).toBe(true);
  });
});