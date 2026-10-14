import { createHash } from "node:crypto";
import { Decimal } from "@prisma/client/runtime/library";
import { PAE_BAR_SECONDS, PAE_DECISION_DELAY_SECONDS, type PaeBar } from "./pae-contracts";
import { detectPaeBase, getPaeBarRejection } from "./pae-detector";
import { getPaeBarReplayObservations } from "./pae-bar-replay";
import type { PaeRandomOffsetDraw, PaeRandomOffsetResult } from "./pae-experiment-contracts";
import type { PaeSignalInput, PaeVariantSignalResult } from "./pae-signal-contracts";

const Decimal128 = Decimal.clone({ precision: 128 });
const decimal = (value: number) => new Decimal128(value.toString());
const validTime = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value * 1000).getTime());
const availability = (bar: PaeBar) => Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime);

function drawOffset(input: PaeSignalInput, seed: string, endTime: number, decisionTime: number): PaeRandomOffsetDraw {
  // Identity deliberately excludes mode, variant and all post-base observations.
  for (let block = 0; block < 16; block++) {
    const digest = createHash("sha256").update(JSON.stringify([
      "pae-random-offset.v1", seed, input.session.symbol, input.session.sessionDate, endTime, block,
    ])).digest();
    for (let byteIndex = 0; byteIndex < digest.length; byteIndex++) {
      const byte = digest[byteIndex];
      if (byte >= 252) continue;
      const offset = byte % 6 + 1;
      return { algorithm: "SHA256_REJECTION_BYTES_V1", offset, decisionTime,
        selectedBarEndTime: endTime + offset * PAE_BAR_SECONDS,
        digestSha256: digest.toString("hex"), block, byteIndex };
    }
  }
  throw new Error("PAE random offset rejection sampling exhausted");
}

/** Research candle-selection control only; downstream entry gates and execution remain separate. */
export function selectPaeRandomOffset(input: PaeSignalInput, variant: "PAE-R" | "PAE-B", seed: string): PaeRandomOffsetResult {
  if (typeof seed !== "string" || seed.length < 1 || seed.length > 200) {
    throw new Error("PAE random offset seed must be an explicit string of 1..200 characters");
  }
  if (variant !== "PAE-R" && variant !== "PAE-B") throw new Error("Invalid PAE random offset variant");
  const baseDetection = detectPaeBase(input);
  const signal: PaeVariantSignalResult = { variant, status: "BASE_UNAVAILABLE", signal: null, evaluations: [], termination: null };
  const result: PaeRandomOffsetResult = { baseDetection, signal, draw: null, limitation: null };
  const base = baseDetection.base;
  if (!base) return result;
  const draw = drawOffset(input, seed, base.endTime, base.decisionTime);
  result.draw = draw;
  signal.status = "WAITING_FOR_SIGNAL";
  if (base.endTime === input.session.closeTime) {
    signal.status = "NO_SIGNAL";
    return result;
  }
  const observations = getPaeBarReplayObservations(input);
  const baseIndex = observations.findIndex(({ bar }) => bar.endTime === base.endTime);
  let previous = observations[baseIndex].bar;
  let decisionTime = base.decisionTime;

  function terminate(status: "INVALIDATED" | "CANCELLED", reason: NonNullable<PaeVariantSignalResult["termination"]>["reason"], bar: PaeBar, time: number) {
    signal.status = status;
    signal.termination = { reason, barEndTime: bar.endTime, decisionTime: time };
    return result;
  }

  for (const { bar, decisionTime: evidenceTime } of observations.slice(baseIndex + 1)) {
    decisionTime = Math.max(decisionTime, evidenceTime);
    if (!validTime(bar.endTime) || !validTime(bar.receivedTime)) {
      return terminate("CANCELLED", "INVALID_TIMESTAMP", bar, decisionTime);
    }
    const rejection = getPaeBarRejection(bar, previous, input.session.openTime, input.session.closeTime);
    if (rejection) return terminate("CANCELLED", rejection, bar, decisionTime);
    previous = bar;
    if (bar.endTime === draw.selectedBarEndTime && availability(bar) <= draw.decisionTime) {
      signal.status = "CANCELLED";
      result.limitation = "OFFSET_ALREADY_OBSERVABLE_AT_DRAW";
      return result;
    }
    if (decimal(bar.close).lt(decimal(base.low))) return terminate("INVALIDATED", "CLOSE_BELOW_BASE", bar, decisionTime);
    if (bar.endTime === draw.selectedBarEndTime) {
      // Reconstruct width from frozen bounds, not its numeric display representation.
      const ceiling = variant === "PAE-R"
        ? decimal(base.low).plus(decimal(base.high).minus(decimal(base.low)).mul("0.60"))
        : decimal(bar.close).mul("1.002");
      signal.evaluations.push({ barEndTime: bar.endTime, decisionTime, rejections: [], volumeBaseline: null });
      signal.status = "SIGNAL_SELECTED";
      signal.signal = { barEndTime: bar.endTime, decisionTime, close: bar.close, volume: bar.volume,
        entryCeiling: ceiling.toNumber(), volumeBaseline: null };
      return result;
    }
    if (bar.endTime === input.session.closeTime) break;
  }
  if (draw.selectedBarEndTime > input.session.closeTime && input.asOf >= input.session.closeTime + PAE_DECISION_DELAY_SECONDS) {
    signal.status = "NO_SIGNAL";
  }
  return result;
}
