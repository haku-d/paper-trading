import { describe, expect, it } from "vitest";
import {
  getNextXtseMarketOpen,
  getXtseSession,
  isXtseDayOrderExpiryTime,
  isXtseEntryWindowOpen,
  isXtseMarketOpen,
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
