import { describe, expect, it } from "vitest";
import {
  getNextXtseMarketOpen,
  getXtseSession,
  isXtseDayOrderExpiryTime,
  isXtseEntryWindowOpen,
  isXtseMarketOpen,
  isXtsePreMarketPreparationWindow,
  type Clock,
} from "@/lib/trading-engine/xtse-calendar";

function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) };
}

describe("XTSE calendar", () => {
  it("opens regular sessions using America/Toronto wall-clock time", () => {
    const clock = fixedClock("2026-01-15T15:00:00.000Z"); // 10:00 EST
    const session = getXtseSession(clock);

    expect(session.sessionDate).toBe("2026-01-15");
    expect(session.status).toBe("OPEN");
    expect(session.isOpen).toBe(true);
    expect(session.openAt?.toISOString()).toBe("2026-01-15T14:30:00.000Z");
    expect(session.closeAt?.toISOString()).toBe("2026-01-15T21:00:00.000Z");
    expect(isXtseMarketOpen(clock)).toBe(true);
  });

  it("allows watchlist preparation only during the 09:00-09:30 Toronto pre-market window", () => {
    expect(isXtsePreMarketPreparationWindow(fixedClock("2026-01-15T14:00:00.000Z"))).toBe(true); // 09:00 EST
    expect(isXtsePreMarketPreparationWindow(fixedClock("2026-01-15T14:29:59.000Z"))).toBe(true); // 09:29 EST
    expect(isXtsePreMarketPreparationWindow(fixedClock("2026-01-15T14:30:00.000Z"))).toBe(false); // 09:30 EST
    expect(isXtsePreMarketPreparationWindow(fixedClock("2026-01-15T13:59:59.000Z"))).toBe(false); // 08:59 EST
    expect(isXtsePreMarketPreparationWindow(fixedClock("2026-01-17T14:00:00.000Z"))).toBe(false); // Saturday
  });

  it("handles daylight-saving time without changing local session hours", () => {
    const summerClock = fixedClock("2026-07-15T14:00:00.000Z"); // 10:00 EDT
    const session = getXtseSession(summerClock);

    expect(session.status).toBe("OPEN");
    expect(session.openAt?.toISOString()).toBe("2026-07-15T13:30:00.000Z");
    expect(session.closeAt?.toISOString()).toBe("2026-07-15T20:00:00.000Z");
  });

  it("uses the configured 09:40-15:30 entry window and forced exit on regular sessions", () => {
    const session = getXtseSession(fixedClock("2026-01-15T15:00:00.000Z"));

    expect(session.forcedExitAt?.toISOString()).toBe("2026-01-15T20:30:00.000Z");
    expect(isXtseEntryWindowOpen(fixedClock("2026-01-15T14:39:00.000Z"))).toBe(false); // 09:39 EST
    expect(isXtseEntryWindowOpen(fixedClock("2026-01-15T14:40:00.000Z"))).toBe(true); // 09:40 EST
    expect(isXtseEntryWindowOpen(fixedClock("2026-01-15T20:29:00.000Z"))).toBe(true); // 15:29 EST
    expect(isXtseEntryWindowOpen(fixedClock("2026-01-15T20:30:00.000Z"))).toBe(false); // 15:30 EST
  });

  it("respects a custom closeCutoffMinutes when evaluating the entry window", () => {
    const clock = fixedClock("2026-01-15T20:00:00.000Z"); // 15:00 EST

    // Default cutoff is 30 min before 16:00 close -> safe end 15:30. 15:00 is inside.
    expect(isXtseEntryWindowOpen(clock)).toBe(true);

    // 60-min cutoff -> safe end 15:00. Boundary is exclusive, so 15:00 is now outside.
    expect(isXtseEntryWindowOpen(clock, { closeCutoffMinutes: 60 })).toBe(false);

    // 55-min cutoff -> safe end 15:05. 15:00 is inside.
    expect(isXtseEntryWindowOpen(clock, { closeCutoffMinutes: 55 })).toBe(true);

    // A 90-min cutoff puts safe end at 14:30, which is before 15:00 -> window closed.
    expect(isXtseEntryWindowOpen(clock, { closeCutoffMinutes: 90 })).toBe(false);
  });

  it("propagates cutoffMinutes through getXtseSession for forcedExitAt and entryCloseAt", () => {
    const clock = fixedClock("2026-01-15T15:00:00.000Z"); // 10:00 EST, regular session

    // Default cutoff keeps the legacy 30-min-before-close semantics.
    // forcedExitAt = 16:00 close - 30 min = 15:30 EST = 20:30 UTC.
    // entryCloseAt = min(15:30, 16:00 - 30) = 15:30 EST = 20:30 UTC.
    const defaultSession = getXtseSession(clock);
    expect(defaultSession.forcedExitAt?.toISOString()).toBe("2026-01-15T20:30:00.000Z");
    expect(defaultSession.entryCloseAt?.toISOString()).toBe("2026-01-15T20:30:00.000Z");

    // A 60-minute cutoff pulls both forcedExitAt and entryCloseAt earlier.
    const widened = getXtseSession(clock, { cutoffMinutes: 60 });
    expect(widened.forcedExitAt?.toISOString()).toBe("2026-01-15T20:00:00.000Z"); // 15:00 EST
    expect(widened.entryCloseAt?.toISOString()).toBe("2026-01-15T20:00:00.000Z"); // min(15:30, 15:00) = 15:00

    // A smaller cutoff pushes both closer to the bell.
    const tightened = getXtseSession(clock, { cutoffMinutes: 10 });
    expect(tightened.forcedExitAt?.toISOString()).toBe("2026-01-15T20:50:00.000Z"); // 15:50 EST
    expect(tightened.entryCloseAt?.toISOString()).toBe("2026-01-15T20:30:00.000Z"); // capped at 15:30 default
  });

  it("propagates cutoffMinutes through getXtseSession on early-close days", () => {
    const beforeClose = fixedClock("2026-12-24T17:30:00.000Z"); // 12:30 EST on Christmas Eve

    // Default cutoff: 13:00 close - 30 min = 12:30.
    const defaultSession = getXtseSession(beforeClose);
    expect(defaultSession.isEarlyClose).toBe(true);
    expect(defaultSession.forcedExitAt?.toISOString()).toBe("2026-12-24T17:30:00.000Z");
    expect(defaultSession.entryCloseAt?.toISOString()).toBe("2026-12-24T17:30:00.000Z");

    // 60-min cutoff on early close: 13:00 - 60 min = 12:00.
    const widened = getXtseSession(beforeClose, { cutoffMinutes: 60 });
    expect(widened.forcedExitAt?.toISOString()).toBe("2026-12-24T17:00:00.000Z");
    expect(widened.entryCloseAt?.toISOString()).toBe("2026-12-24T17:00:00.000Z");
  });

  it("treats Canadian market holidays as closed", () => {
    const canadaDay = getXtseSession(fixedClock("2026-07-01T14:00:00.000Z"));
    expect(canadaDay.status).toBe("HOLIDAY");
    expect(canadaDay.reason).toBe("CANADA_DAY");
    expect(canadaDay.isOpen).toBe(false);

    const goodFriday = getXtseSession(fixedClock("2026-04-03T14:00:00.000Z"));
    expect(goodFriday.status).toBe("HOLIDAY");
    expect(goodFriday.reason).toBe("GOOD_FRIDAY");
    expect(goodFriday.isOpen).toBe(false);
  });

  it("handles Christmas Eve as an early-close session", () => {
    const beforeClose = fixedClock("2026-12-24T17:30:00.000Z"); // 12:30 EST
    const session = getXtseSession(beforeClose);

    expect(session.status).toBe("OPEN");
    expect(session.isEarlyClose).toBe(true);
    expect(session.closeAt?.toISOString()).toBe("2026-12-24T18:00:00.000Z");
    expect(session.forcedExitAt?.toISOString()).toBe("2026-12-24T17:30:00.000Z");
    expect(session.entryCloseAt?.toISOString()).toBe("2026-12-24T17:30:00.000Z");
    expect(isXtseEntryWindowOpen(beforeClose)).toBe(false);

    expect(isXtseDayOrderExpiryTime(fixedClock("2026-12-24T17:59:59.000Z"))).toBe(false);
    expect(isXtseDayOrderExpiryTime(fixedClock("2026-12-24T18:00:00.000Z"))).toBe(true);
  });

  it("does not expire DAY orders before the regular close and does after close", () => {
    expect(isXtseDayOrderExpiryTime(fixedClock("2026-01-15T20:59:59.000Z"))).toBe(false);
    expect(isXtseDayOrderExpiryTime(fixedClock("2026-01-15T21:00:00.000Z"))).toBe(true);
  });

  it("resolves the next market open after a regular close", () => {
    expect(getNextXtseMarketOpen(fixedClock("2026-01-15T21:00:00.000Z")).toISOString())
      .toBe("2026-01-16T14:30:00.000Z");
  });

  it("resolves the next market open across weekends and holidays", () => {
    expect(getNextXtseMarketOpen(fixedClock("2026-07-03T20:00:00.000Z")).toISOString())
      .toBe("2026-07-06T13:30:00.000Z");
  });
});
