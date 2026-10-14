import { Decimal } from "@prisma/client/runtime/library";
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS, type PaeBar, type PaeSession } from "./pae-contracts";
import { detectPaeBase } from "./pae-detector";
import type { PaeVolumeBaseline, PaeVolumeBaselineInput, PaeVolumeUnavailableReason } from "./pae-signal-contracts";
import { getZonedParts } from "./xtse-calendar";

// Finite JS numeric inputs span roughly 632 decimal places; 20 summands and
// division by 20 / multiplication by 1.5 fit within 700 digits without global settings changes.
const VolumeDecimal = Decimal.clone({ precision: 700 });

const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());
const dateKey = (parts: ReturnType<typeof getZonedParts>) =>
  `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;

function validDate(date: string): boolean {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function validSession(session: PaeSession, decisionTime: number): boolean {
  try {
    detectPaeBase({ session, bars: [], mode: "IMMEDIATE", asOf: decisionTime });
    return true;
  } catch {
    return false;
  }
}

function validEnd(endTime: number, session: PaeSession): boolean {
  return validTime(endTime) && endTime > session.openTime && endTime <= session.closeTime &&
    (endTime - session.openTime) % PAE_BAR_SECONDS === 0 &&
    dateKey(getZonedParts(new Date(endTime * 1000))) === session.sessionDate;
}

function validReference(bar: PaeBar, session: PaeSession): boolean {
  return validEnd(bar.endTime, session) && validTime(bar.receivedTime) &&
    bar.receivedTime >= bar.endTime && bar.quality === "CONTINUOUS" &&
    [bar.open, bar.high, bar.low, bar.close, bar.volume].every((value) => Number.isFinite(value) && value > 0) &&
    bar.high >= Math.max(bar.open, bar.close, bar.low) && bar.low <= Math.min(bar.open, bar.close);
}

/** Calendar declarations are trusted upstream inputs, not proof of audited provenance. */
export function getPaeVolumeBaseline(input: PaeVolumeBaselineInput): PaeVolumeBaseline {
  const { session, bar, decisionTime, priorSessionDates, history } = input;
  const sessionDates: string[] = [];
  const unavailable = (reason: PaeVolumeUnavailableReason): PaeVolumeBaseline => ({
    status: "UNAVAILABLE", reason, sampleCount: sessionDates.length, sessionDates, meanVolume: null, meanVolumeExact: null,
  });

  if (!Array.isArray(priorSessionDates) || priorSessionDates.length !== 20 ||
    !Array.from(priorSessionDates).every((date, index) => validDate(date) && date < session.sessionDate &&
      (index === 0 || date > priorSessionDates[index - 1]))) {
    return unavailable("CALENDAR_UNAVAILABLE");
  }
  if (!validSession(session, decisionTime) || !validEnd(bar.endTime, session)) {
    return unavailable("INVALID_REFERENCE_BAR");
  }
  const slot = getZonedParts(new Date(bar.endTime * 1000));
  const matchesSlot = (endTime: number) => {
    const parts = getZonedParts(new Date(endTime * 1000));
    return parts.hour === slot.hour && parts.minute === slot.minute;
  };
  let sum = new VolumeDecimal("0");

  for (const date of priorSessionDates) {
    const records = history.filter((record) => record.session.symbol === session.symbol && record.session.sessionDate === date);
    if (records.length === 0) return unavailable("HISTORY_SESSION_MISSING");
    if (records.length !== 1) return unavailable("DUPLICATE_REFERENCE_SESSION");
    const reference = records[0];
    if (!validSession(reference.session, decisionTime)) return unavailable("INVALID_REFERENCE_BAR");

    const matched: PaeBar[] = [];
    let futureSlot = false;
    for (const row of reference.bars) {
      const endValid = validTime(row.endTime);
      // Either timestamp independently proves unavailability, even if the other is malformed.
      // Exclude these rows before duplicate checks so later corrections cannot rewrite decisions.
      if ((endValid && row.endTime + PAE_DECISION_DELAY_SECONDS > decisionTime) ||
        (validTime(row.receivedTime) && row.receivedTime > decisionTime)) {
        if (!endValid || matchesSlot(row.endTime)) futureSlot = true;
        continue;
      }
      // An unknown end label cannot prove this is an unrelated slot; fail closed.
      if (!endValid) return unavailable("INVALID_REFERENCE_BAR");
      if (matchesSlot(row.endTime)) matched.push(row);
    }
    if (matched.length > 1) return unavailable("DUPLICATE_REFERENCE_SLOT");
    if (matched.length === 0) {
      return unavailable(futureSlot ? "REFERENCE_UNAVAILABLE_AT_DECISION" : "HISTORY_SLOT_MISSING");
    }
    const sample = matched[0];
    if (!validReference(sample, reference.session)) return unavailable("INVALID_REFERENCE_BAR");
    sum = sum.plus(new VolumeDecimal(sample.volume.toString()));
    sessionDates.push(date);
  }

  const mean = sum.div("20");
  return {
    status: "AVAILABLE", reason: null, sampleCount: 20, sessionDates,
    meanVolume: mean.toNumber(), meanVolumeExact: mean.toString(),
  };
}

export function meetsPaeVolumeThreshold(volume: number, baseline: PaeVolumeBaseline): boolean {
  if (!Number.isFinite(volume) || volume <= 0 || baseline.status !== "AVAILABLE" || baseline.meanVolumeExact === null) {
    return false;
  }
  return new VolumeDecimal(volume.toString()).gte(new VolumeDecimal(baseline.meanVolumeExact).mul("1.5"));
}
