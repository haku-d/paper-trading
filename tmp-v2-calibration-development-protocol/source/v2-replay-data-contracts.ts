import type { Bar } from "../market-data/types";
import { TradingProfileSnapshotV2Schema, type TradingProfileSnapshotV2 } from "./trading-profile";
import { areChartBarsValid } from "./chart-market-snapshot";
import { getXtseSession, getZonedParts, type XtseSession } from "./xtse-calendar";

// Keep data acquisition independent of runner, journal, DB and service imports.
function rejectUnknownKeys(raw: unknown, parsed: unknown, path = "profile"): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const known = parsed as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(known, key)) throw new Error(`Unknown profile field: ${path}.${key}`);
    rejectUnknownKeys(value, known[key], `${path}.${key}`);
  }
}
export function validateProfile(raw: unknown): TradingProfileSnapshotV2 {
  const parsed = TradingProfileSnapshotV2Schema.parse(raw);
  rejectUnknownKeys(raw, parsed);
  return parsed;
}
export function normalizeTsxSymbol(raw: string): string {
  const symbol = raw.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]*\.TO$/.test(symbol)) throw new Error("Replay requires exactly one TSX symbol ending in .TO");
  return symbol;
}
function dateKey(seconds: number): string {
  const p = getZonedParts(new Date(seconds * 1000));
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
export function replaySession(date: string, profile: TradingProfileSnapshotV2): XtseSession {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error("Invalid replay date");
  const session = getXtseSession(new Date(`${date}T16:00:00Z`), { cutoffMinutes: profile.session.closeCutoffMinutes });
  if (!session.isMarketDay || !session.openAt || !session.closeAt || !session.forcedExitAt) throw new Error(`No XTSE session for ${date}`);
  return session;
}
export function sessionBars(input: Bar[], session: XtseSession, label: string): Bar[] {
  const bars = input.filter(b => b.time * 1000 >= session.openAt!.getTime() && (b.time + 300) * 1000 <= session.closeAt!.getTime());
  if (!bars.length || !areChartBarsValid(bars) || bars[0].time * 1000 !== session.openAt!.getTime() || bars.some((b, i) => i > 0 && b.time - bars[i - 1].time !== 300)) throw new Error(`Missing, invalid or non-contiguous ${label} 5m session bars`);
  return bars;
}
export function priorDaily(input: Bar[], date: string, required: number, label: string): Bar[] {
  const bars = input.filter(b => dateKey(b.time) < date);
  if (bars.length < required || !areChartBarsValid(bars) || bars.some((b, i) => i > 0 && dateKey(b.time) <= dateKey(bars[i - 1].time))) throw new Error(`Missing or invalid prior ${label} daily history (need ${required} bars)`);
  return bars;
}
