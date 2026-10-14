import type { PaeReplayMode, PaeReplayReport } from "./pae-replay-cli";

export interface PaeYahooRequest {
  symbols: string[];
  days: number;
  mode: PaeReplayMode;
  /** Frozen UTC Unix seconds; network retrieval is NOT historical receipt evidence. */
  asOf: number;
  reconstructionDelaySeconds: number;
}
const requestKeys = ["symbols", "days", "mode", "asOf", "reconstructionDelaySeconds"];

/** Shared transport/adapter boundary; failures never echo untrusted request values. */
export function validatePaeYahooRequest(request: unknown): asserts request is PaeYahooRequest {
  try {
    if (!request || typeof request !== "object" || Array.isArray(request) ||
      Reflect.ownKeys(request).some((key) => typeof key !== "string" || !requestKeys.includes(key)) ||
      requestKeys.some((key) => !Object.prototype.hasOwnProperty.call(request, key))) {
      throw new Error();
    }
    const value = request as PaeYahooRequest;
    const rangeStart = value.asOf - value.days * 86400;
    if (!Array.isArray(value.symbols) || value.symbols.length < 1 || value.symbols.length > 20 ||
      Array.from(value.symbols).some((symbol) => typeof symbol !== "string" || symbol.length > 64 || !/^[A-Z0-9]+(?:[.-][A-Z0-9]+)*\.TO$/.test(symbol)) ||
      new Set(value.symbols).size !== value.symbols.length ||
      !Number.isInteger(value.days) || value.days < 1 || value.days > 60 ||
      !["BOTH", "IMMEDIATE", "DELAYED"].includes(value.mode) ||
      !Number.isSafeInteger(value.asOf) || value.asOf <= 0 || !Number.isFinite(new Date(value.asOf * 1000).getTime()) ||
      rangeStart <= 0 || value.asOf > Date.now() / 1000 + 300 ||
      !Number.isFinite(value.reconstructionDelaySeconds) || value.reconstructionDelaySeconds < 0 || value.reconstructionDelaySeconds > 3600) {
      throw new Error();
    }
  } catch {
    throw new Error("Invalid Yahoo replay request");
  }
}

export interface PaeYahooSnapshot {
  symbol: string;
  endpoint: string;
  fetchedAt: number;
  responseSha256: string;
  /** Exact accepted response bytes decoded as UTF-8, retained for reproducibility. */
  responseText: string;
}
export interface PaeYahooExclusion {
  symbol: string;
  sessionDate: string | null;
  rowIndex: number | null;
  timestamp: number | null;
  reason: string;
}
export interface PaeYahooReport {
  version: "pae-yahoo-report.v1";
  status: "PROVISIONAL_YAHOO_CANDLE_REPLAY";
  researchOnly: true;
  executionAuthorized: false;
  promotionEligible: false;
  manualAuditCompleted: false;
  request: PaeYahooRequest;
  warnings: string[];
  snapshots: PaeYahooSnapshot[];
  exclusions: PaeYahooExclusion[];
  /** Strict pae-history.v1 envelope, or null when no usable opening bars exist. */
  history: unknown | null;
  replay: PaeReplayReport | null;
}
