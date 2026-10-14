import type { Bar } from "@/lib/market-data/types";

export type PaeVariant = "R/IMMEDIATE" | "R/DELAYED" | "B/IMMEDIATE" | "B/DELAYED";
export type PaeState = "NO_PRESSURE" | "NO_BASE" | "NO_SIGNAL" | "INVALIDATED" | "SIGNAL_SELECTED" | "INELIGIBLE";

export interface PaeDetectorInput {
  bars: ReadonlyArray<Pick<Bar, "time" | "open" | "high" | "low" | "close" | "volume">>;
  sessionOpen: number;
  /** Twenty prior-session volumes indexed by Toronto HH:mm bar-end slot. */
  priorSameSlotVolumes: Readonly<Record<string, ReadonlyArray<number>>>;
}

export interface PaeSetupResult {
  variant: PaeVariant;
  state: PaeState;
  reason: string;
  pressureIndex?: number;
  baseEndIndex?: number;
  baseHigh?: number;
  baseLow?: number;
  signalIndex?: number;
  signalTime?: number;
  signalPrice?: number;
  entryCeiling?: number;
  stopPrice?: number;
  targetPrice?: number;
}

const VARIANTS: readonly PaeVariant[] = ["R/IMMEDIATE", "R/DELAYED", "B/IMMEDIATE", "B/DELAYED"];
const FIVE_MINUTES_SECONDS = 300;

function torontoSlot(time: number): { date: string; minute: number; label: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(time * 1000));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minute: Number(values.hour) * 60 + Number(values.minute),
    label: `${values.hour}:${values.minute}`,
  };
}

function validBar(bar: PaeDetectorInput["bars"][number]): boolean {
  return [bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)
    && bar.low > 0
    && bar.open > 0
    && bar.close > 0
    && bar.high >= Math.max(bar.open, bar.close, bar.low)
    && bar.low <= Math.min(bar.open, bar.close)
    && bar.volume > 0;
}

function contiguousSameSession(bars: PaeDetectorInput["bars"], start: number, end: number): boolean {
  if (start < 0 || end >= bars.length || start > end) return false;
  const date = torontoSlot(bars[start].time).date;
  for (let i = start; i <= end; i += 1) {
    if (!validBar(bars[i]) || torontoSlot(bars[i].time).date !== date) return false;
    if (i > start && bars[i].time - bars[i - 1].time !== FIVE_MINUTES_SECONDS) return false;
  }
  return true;
}

function findPressure(bars: PaeDetectorInput["bars"], sessionOpen: number): number {
  if (!Number.isFinite(sessionOpen) || sessionOpen <= 0) return -1;
  let runningHigh = 0;
  let sessionDate: string | undefined;
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const slot = torontoSlot(bar.time);
    if (sessionDate === undefined) sessionDate = slot.date;
    if (slot.date !== sessionDate || (i > 0 && bar.time - bars[i - 1].time !== FIVE_MINUTES_SECONDS)) return -2;
    if (!validBar(bar)) return -3;
    runningHigh = Math.max(runningHigh, bar.high);
    if (slot.minute < 9 * 60 + 45 || slot.minute > 11 * 60 + 30) continue;
    if ((runningHigh - bar.close) / runningHigh >= 0.012 && bar.close < sessionOpen) return i;
  }
  return -1;
}

function qualifiesBase(bars: PaeDetectorInput["bars"], candidateIndex: number): { high: number; low: number } | null {
  const baseStart = candidateIndex - 5;
  const referenceStart = candidateIndex - 11;
  const referenceEnd = candidateIndex - 6;
  if (!contiguousSameSession(bars, referenceStart, candidateIndex)) return null;
  const base = bars.slice(baseStart, candidateIndex + 1);
  const reference = bars.slice(referenceStart, referenceEnd + 1);
  const high = Math.max(...base.map((bar) => bar.high));
  const low = Math.min(...base.map((bar) => bar.low));
  const width = high - low;
  const baseVolume = base.reduce((sum, bar) => sum + bar.volume, 0) / 6;
  const referenceVolume = reference.reduce((sum, bar) => sum + bar.volume, 0) / 6;
  const referenceLow = Math.min(...reference.map((bar) => bar.low));
  if (width <= 0 || width / high > 0.007 || baseVolume > 0.75 * referenceVolume || low < 0.998 * referenceLow) return null;
  return { high, low };
}

function floorCent(price: number): number {
  return Math.floor((price + Number.EPSILON) * 100) / 100;
}

function chooseBase(input: PaeDetectorInput, pressureIndex: number, delayed: boolean):
  | { base: { index: number; high: number; low: number }; ineligible: false }
  | { base: null; ineligible: boolean } {
  const first = pressureIndex + 6;
  const last = pressureIndex + (delayed ? 24 : 6);
  for (let candidate = first; candidate <= last; candidate += 1) {
    if (candidate >= input.bars.length) break;
    if (!contiguousSameSession(input.bars, pressureIndex, candidate)) return { base: null, ineligible: true };
    if (candidate - 11 < 0) {
      if (delayed) continue;
      return { base: null, ineligible: true };
    }
    const base = qualifiesBase(input.bars, candidate);
    if (base) return { base: { index: candidate, ...base }, ineligible: false };
  }
  return { base: null, ineligible: false };
}

function evaluateSignal(
  input: PaeDetectorInput,
  setup: "PAE-R" | "PAE-B",
  base: { index: number; high: number; low: number },
): PaeSetupResult {
  const { bars, priorSameSlotVolumes } = input;
  const width = base.high - base.low;
  const last = Math.min(base.index + 6, bars.length - 1);
  for (let i = base.index + 1; i <= last; i += 1) {
    const bar = bars[i];
    if (!contiguousSameSession(bars, base.index, i)) {
      return { variant: setup === "PAE-R" ? "R/IMMEDIATE" : "B/IMMEDIATE", state: "INELIGIBLE", reason: "GAPPED_OR_INVALID_SIGNAL_WINDOW", baseEndIndex: base.index, baseHigh: base.high, baseLow: base.low };
    }
    if (bar.close < base.low) {
      return { variant: "R/IMMEDIATE", state: "INVALIDATED", reason: "CLOSE_BELOW_FROZEN_BASE_LOW", baseEndIndex: base.index, baseHigh: base.high, baseLow: base.low };
    }
    let entryCeiling: number;
    let stopPrice: number;
    let targetPrice: number;
    if (setup === "PAE-R") {
      if (bar.low > base.low + 0.25 * width || bar.close < base.low + 0.4 * width) continue;
      entryCeiling = base.low + 0.6 * width;
      stopPrice = floorCent(base.low - 0.0005 * entryCeiling);
      targetPrice = floorCent(base.high);
      if (!(stopPrice < entryCeiling && entryCeiling < targetPrice)) continue;
    } else {
      if (!(bar.close > base.high * 1.0005 && bar.high > bar.low && (bar.close - bar.low) / (bar.high - bar.low) >= 0.75)) continue;
      const priorVolumes = priorSameSlotVolumes[torontoSlot(bar.time).label];
      if (!priorVolumes || priorVolumes.length !== 20 || priorVolumes.some((v) => !Number.isFinite(v) || v <= 0)) continue;
      const meanPriorVolume = priorVolumes.reduce((sum, volume) => sum + volume, 0) / 20;
      if (bar.volume < 1.5 * meanPriorVolume) continue;
      entryCeiling = bar.close * 1.002;
      stopPrice = floorCent(base.high - 0.25 * width);
      const risk = entryCeiling - stopPrice;
      targetPrice = floorCent(entryCeiling + 2 * risk);
      if (!(risk > 0 && risk / entryCeiling <= 0.01 && targetPrice > entryCeiling)) continue;
    }
    // Quote-dependent admission and net reward/risk are evaluated after signal selection.
    // OHLC bars alone cannot establish the executable ask or applicable fees.
    return {
      variant: setup === "PAE-R" ? "R/IMMEDIATE" : "B/IMMEDIATE",
      state: "SIGNAL_SELECTED",
      reason: `${setup}_FIRST_SIGNAL_SELECTED`,
      baseEndIndex: base.index,
      baseHigh: base.high,
      baseLow: base.low,
      signalIndex: i,
      signalTime: bar.time,
      signalPrice: bar.close,
      entryCeiling,
      stopPrice,
      targetPrice,
    };
  }
  return { variant: setup === "PAE-R" ? "R/IMMEDIATE" : "B/IMMEDIATE", state: "NO_SIGNAL", reason: "NO_SIGNAL_IN_SIX_BAR_WINDOW", baseEndIndex: base.index, baseHigh: base.high, baseLow: base.low };
}

function detectVariant(input: PaeDetectorInput, variant: PaeVariant): PaeSetupResult {
  if (input.bars.length < 1) return { variant, state: "INELIGIBLE", reason: "BARS_EMPTY" };
  const pressureIndex = findPressure(input.bars, input.sessionOpen);
  if (pressureIndex === -2) return { variant, state: "INELIGIBLE", reason: "GAPPED_SESSION_BARS_BEFORE_PRESSURE" };
  if (pressureIndex === -3) return { variant, state: "INELIGIBLE", reason: "INVALID_OR_ZERO_VOLUME_BAR_BEFORE_PRESSURE" };
  if (pressureIndex < 0) return { variant, state: "NO_PRESSURE", reason: "NO_PRESSURE_EVENT_IN_TIME_WINDOW" };
  const setup = variant.startsWith("R/") ? "PAE-R" : "PAE-B";
  const baseSearch = chooseBase(input, pressureIndex, variant.endsWith("DELAYED"));
  if (baseSearch.ineligible) return { variant, state: "INELIGIBLE", reason: "GAPPED_OR_INVALID_BARS_BEFORE_BASE", pressureIndex };
  if (!baseSearch.base) return { variant, state: "NO_BASE", reason: "NO_QUALIFYING_BASE", pressureIndex };
  const result = evaluateSignal(input, setup, baseSearch.base);
  return { ...result, variant, pressureIndex };
}

export function detectPaeSetups(input: PaeDetectorInput): PaeSetupResult[] {
  return VARIANTS.map((variant) => detectVariant(input, variant));
}
