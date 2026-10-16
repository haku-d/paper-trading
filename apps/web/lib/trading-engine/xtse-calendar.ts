export const XTSE_VENUE = "XTSE";
export const XTSE_TIMEZONE = "America/Toronto";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export type XtseSessionStatus = "SCHEDULED" | "OPEN" | "CLOSED" | "EARLY_CLOSE" | "HOLIDAY";

export interface XtseSession {
  venue: typeof XTSE_VENUE;
  timezone: typeof XTSE_TIMEZONE;
  sessionDate: string;
  status: XtseSessionStatus;
  isMarketDay: boolean;
  isOpen: boolean;
  isEarlyClose: boolean;
  openAt: Date | null;
  closeAt: Date | null;
  entryOpenAt: Date | null;
  entryCloseAt: Date | null;
  forcedExitAt: Date | null;
  reason: string | null;
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string) {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  formatterCache.set(timeZone, formatter);
  return formatter;
}

const weekdayNumbers: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getZonedPartsForTimeZone(date: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    getFormatter(timeZone).formatToParts(date).map((part) => [part.type, part.value]),
  );

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: weekdayNumbers[parts.weekday ?? ""] ?? new Date(date).getUTCDay(),
  };
}

export function getZonedParts(date: Date): ZonedParts {
  return getZonedPartsForTimeZone(date, XTSE_TIMEZONE);
}

function dateKey(parts: Pick<ZonedParts, "year" | "month" | "day">): string {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function minutesSinceMidnight(parts: Pick<ZonedParts, "hour" | "minute">): number {
  return parts.hour * 60 + parts.minute;
}

function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone = XTSE_TIMEZONE): Date {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let utcMillis = targetUtc;

  for (let i = 0; i < 3; i += 1) {
    const actual = getZonedPartsForTimeZone(new Date(utcMillis), timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    utcMillis -= actualAsUtc - targetUtc;
  }

  return new Date(utcMillis);
}

function addDaysUtc(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function observedDateKey(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay();
  const observed = weekday === 0 ? addDaysUtc(date, 1) : weekday === 6 ? addDaysUtc(date, 2) : date;
  return `${observed.getUTCFullYear()}-${String(observed.getUTCMonth() + 1).padStart(2, "0")}-${String(observed.getUTCDate()).padStart(2, "0")}`;
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const firstWeekday = first.getUTCDay();
  const day = 1 + ((weekday - firstWeekday + 7) % 7) + (nth - 1) * 7;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function mondayBeforeMay25(year: number): string {
  const may25 = new Date(Date.UTC(year, 4, 25));
  const weekday = may25.getUTCDay();
  const daysBack = weekday === 1 ? 7 : (weekday + 6) % 7;
  const monday = addDaysUtc(may25, -daysBack);
  return `${year}-05-${String(monday.getUTCDate()).padStart(2, "0")}`;
}

function easterSundayUtc(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function goodFridayKey(year: number): string {
  const goodFriday = addDaysUtc(easterSundayUtc(year), -2);
  return `${year}-${String(goodFriday.getUTCMonth() + 1).padStart(2, "0")}-${String(goodFriday.getUTCDate()).padStart(2, "0")}`;
}

function holidayReasonFor(parts: ZonedParts): string | null {
  const key = dateKey(parts);
  const year = parts.year;
  const holidays = new Map<string, string>([
    [observedDateKey(year, 1, 1), "NEW_YEARS_DAY"],
    [nthWeekdayOfMonth(year, 2, 1, 3), "FAMILY_DAY"],
    [goodFridayKey(year), "GOOD_FRIDAY"],
    [mondayBeforeMay25(year), "VICTORIA_DAY"],
    [observedDateKey(year, 7, 1), "CANADA_DAY"],
    [nthWeekdayOfMonth(year, 8, 1, 1), "CIVIC_HOLIDAY"],
    [nthWeekdayOfMonth(year, 9, 1, 1), "LABOUR_DAY"],
    [nthWeekdayOfMonth(year, 10, 1, 2), "THANKSGIVING_DAY"],
    [observedDateKey(year, 12, 25), "CHRISTMAS_DAY"],
    [observedDateKey(year, 12, 26), "BOXING_DAY"],
  ]);

  return holidays.get(key) ?? null;
}

function isEarlyCloseDate(parts: ZonedParts): boolean {
  return parts.month === 12 && parts.day === 24 && parts.weekday >= 1 && parts.weekday <= 5;
}

export function getXtseSession(
  at: Date | Clock = systemClock,
  options: { cutoffMinutes?: number } = {},
): XtseSession {
  const now = at instanceof Date ? at : at.now();
  const parts = getZonedParts(now);
  const sessionDate = dateKey(parts);
  const isWeekend = parts.weekday === 0 || parts.weekday === 6;
  const holidayReason = holidayReasonFor(parts);

  if (isWeekend || holidayReason) {
    return {
      venue: XTSE_VENUE,
      timezone: XTSE_TIMEZONE,
      sessionDate,
      status: "HOLIDAY",
      isMarketDay: false,
      isOpen: false,
      isEarlyClose: false,
      openAt: null,
      closeAt: null,
      entryOpenAt: null,
      entryCloseAt: null,
      forcedExitAt: null,
      reason: holidayReason ?? "WEEKEND",
    };
  }

  const isEarlyClose = isEarlyCloseDate(parts);
  const closeMinute = isEarlyClose ? 13 * 60 : 16 * 60;
  const cutoffMinutes = options.cutoffMinutes ?? 30;
  const forcedExitMinute = closeMinute - cutoffMinutes;
  const entryCloseMinute = Math.min(15 * 60 + 30, closeMinute - cutoffMinutes);
  const currentMinute = minutesSinceMidnight(parts);
  const openMinute = 9 * 60 + 30;

  const isOpen = currentMinute >= openMinute && currentMinute < closeMinute;
  const status: XtseSessionStatus = isOpen ? "OPEN" : currentMinute >= closeMinute ? "CLOSED" : "SCHEDULED";

  return {
    venue: XTSE_VENUE,
    timezone: XTSE_TIMEZONE,
    sessionDate,
    status: isEarlyClose && status !== "OPEN" ? "EARLY_CLOSE" : status,
    isMarketDay: true,
    isOpen,
    isEarlyClose,
    openAt: zonedTimeToUtc(parts.year, parts.month, parts.day, 9, 30),
    closeAt: zonedTimeToUtc(parts.year, parts.month, parts.day, Math.floor(closeMinute / 60), closeMinute % 60),
    entryOpenAt: zonedTimeToUtc(parts.year, parts.month, parts.day, 9, 40),
    entryCloseAt: zonedTimeToUtc(parts.year, parts.month, parts.day, Math.floor(entryCloseMinute / 60), entryCloseMinute % 60),
    forcedExitAt: zonedTimeToUtc(parts.year, parts.month, parts.day, Math.floor(forcedExitMinute / 60), forcedExitMinute % 60),
    reason: isEarlyClose ? "CHRISTMAS_EVE_EARLY_CLOSE" : null,
  };
}

export function getNextWeekdayTimeInZone(hour: number, minute: number, timeZone: string, at: Date | Clock = systemClock): Date {
  const now = at instanceof Date ? at : at.now();

  for (let daysAhead = 0; daysAhead <= 14; daysAhead += 1) {
    const parts = getZonedPartsForTimeZone(addDaysUtc(now, daysAhead), timeZone);
    const isWeekday = parts.weekday >= 1 && parts.weekday <= 5;
    if (!isWeekday) continue;

    const candidate = zonedTimeToUtc(parts.year, parts.month, parts.day, hour, minute, timeZone);
    if (candidate.getTime() >= now.getTime()) return candidate;
  }

  throw new Error("Unable to resolve next weekday time within 14 days");
}

export function getNextXtseWeekdayTime(hour: number, minute: number, at: Date | Clock = systemClock): Date {
  return getNextWeekdayTimeInZone(hour, minute, XTSE_TIMEZONE, at);
}

export function getNextXtseMarketOpen(at: Date | Clock = systemClock): Date {
  const now = at instanceof Date ? at : at.now();
  const currentSession = getXtseSession(now);

  if (currentSession.openAt && now < currentSession.openAt) {
    return currentSession.openAt;
  }

  for (let daysAhead = 1; daysAhead <= 14; daysAhead += 1) {
    const parts = getZonedParts(addDaysUtc(now, daysAhead));
    const midday = zonedTimeToUtc(parts.year, parts.month, parts.day, 12, 0);
    const session = getXtseSession(midday);
    if (session.openAt) return session.openAt;
  }

  throw new Error("Unable to resolve next XTSE market open within 14 days");
}

export function isXtseMarketOpen(clock: Clock = systemClock): boolean {
  return getXtseSession(clock).isOpen;
}

export function isXtsePreMarketPreparationWindow(clock: Clock = systemClock): boolean {
  const now = clock.now();
  const session = getXtseSession(now);
  if (!session.isMarketDay || session.isOpen) return false;

  const parts = getZonedParts(now);
  const currentMinute = minutesSinceMidnight(parts);
  return currentMinute >= 9 * 60 && currentMinute < 9 * 60 + 30;
}

export function isXtseEntryWindowOpen(
  clock: Clock = systemClock,
  window: {
    entryStartMinutes?: number;
    entryEndMinutes?: number;
    closeCutoffMinutes?: number;
  } = {},
): boolean {
  const now = clock.now();
  const session = getXtseSession(now);
  if (!session.isOpen || !session.openAt || !session.closeAt) return false;

  const parts = getZonedParts(now);
  const currentMinute = minutesSinceMidnight(parts);
  const sessionCloseMinute = minutesSinceMidnight(getZonedParts(session.closeAt));
  const entryStart = window.entryStartMinutes ?? 9 * 60 + 40;
  const requestedEntryEnd = window.entryEndMinutes ?? 15 * 60 + 30;
  const closeCutoff = window.closeCutoffMinutes ?? 30;
  const safeEntryEnd = Math.min(requestedEntryEnd, sessionCloseMinute - closeCutoff);

  return currentMinute >= entryStart && currentMinute < safeEntryEnd;
}

export function isXtseDayOrderExpiryTime(clock: Clock = systemClock): boolean {
  const now = clock.now();
  const session = getXtseSession(now);
  return Boolean(session.closeAt && now >= session.closeAt);
}
