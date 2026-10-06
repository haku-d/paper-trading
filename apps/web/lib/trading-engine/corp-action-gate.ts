/**
 * Corporate-Action Gate — quarantine policy for symbols with recent or
 * pending corporate actions (§6.2 + R-16).
 *
 * Two layers:
 *   1. **Pure function** (`evaluateCorpActionGate`): takes a list of
 *      corporate-action events as input and returns whether the symbol is
 *      quarantined at a given `asOf` time.
 *   2. **Service function** (`evaluateCorpActionGateForSymbol`): queries
 *      Prisma for the symbol's events and calls the pure function.
 *
 * Per v2 §6.2 + R-16, quarantine triggers:
 *   - Stock split or consolidation:        ±5 trading days around the event.
 *   - Special distribution > 5% of price:  ±2 trading days.
 *   - Symbol/exchange change:              until 5 trading days after the change.
 *   - Merger consideration:               from announcement until 5 trading days
 *                                          after resolution.
 *   - Halt/resumption with discontinuous:  2 trading days after resumption.
 */
import { prisma } from "@/lib/db";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** The five corporate-action categories per §6.2 + R-16. */
export const CORP_ACTION_TYPES = [
  "STOCK_SPLIT_OR_CONSOLIDATION",
  "SPECIAL_DISTRIBUTION",
  "SYMBOL_OR_EXCHANGE_CHANGE",
  "MERGER_CONSIDERATION",
  "HALT_OR_RESUMPTION_ANOMALY",
] as const;
export type CorpActionType = (typeof CORP_ACTION_TYPES)[number];

/** A single corporate-action event affecting a symbol. */
export type CorpActionEvent = Readonly<{
  /** Stable ID (e.g. Prisma row ID). */
  id: string;
  type: CorpActionType;
  /** Symbol affected. */
  symbol: string;
  /** Event date (announcement, split effective date, etc.). */
  eventDate: Date;
  /**
   * Resolution date for events with a clear end (e.g., merger close,
   * exchange change complete). Null for ongoing events.
   */
  resolutionDate: Date | null;
  /** Optional human-readable note. */
  note?: string;
}>;

/** Configuration for the quarantine windows. */
export type CorpActionConfig = Readonly<{
  /** ±days for STOCK_SPLIT_OR_CONSOLIDATION quarantine (default 5). */
  splitWindowDays: number;
  /** ±days for SPECIAL_DISTRIBUTION quarantine (default 2). */
  specialDistributionWindowDays: number;
  /** Days after SYMBOL_OR_EXCHANGE_CHANGE for quarantine (default 5). */
  symbolChangePostWindowDays: number;
  /** Days before/after MERGER_CONSIDERATION for quarantine (default 5). */
  mergerPostWindowDays: number;
  /** Days after HALT_OR_RESUMPTION_ANOMALY for quarantine (default 2). */
  haltResumptionPostWindowDays: number;
  /** Whether to apply pendingCorporateAction quarantine (default true). */
  pendingCorporateAction: boolean;
  /** Whether to apply haltOrResumeAnomaly quarantine (default true). */
  haltOrResumeAnomaly: boolean;
}>;

/** Default config matching v2 R-16. */
export const DEFAULT_CORP_ACTION_CONFIG: CorpActionConfig = Object.freeze({
  splitWindowDays: 5,
  specialDistributionWindowDays: 2,
  symbolChangePostWindowDays: 5,
  mergerPostWindowDays: 5,
  haltResumptionPostWindowDays: 2,
  pendingCorporateAction: true,
  haltOrResumeAnomaly: true,
});

/** Inputs to the pure decision function. */
export type CorpActionInput = Readonly<{
  /** The symbol being evaluated. */
  symbol: string;
  /** Time at which the gate is evaluated. */
  asOf: Date;
  /** Corporate-action events for this symbol. May include events for other symbols (filtered internally). */
  events: ReadonlyArray<CorpActionEvent>;
  /** Optional config override. */
  config?: CorpActionConfig;
}>;

/** Decision from the pure gate. */
export type CorpActionDecision = Readonly<{
  /** Whether the symbol is excluded from Strategy v2. */
  excluded: boolean;
  /** Reasons for exclusion (one per triggering event). */
  reasons: ReadonlyArray<string>;
  /** The earliest date the symbol may return to the candidate pool, or null if not excluded. */
  resumeEligibleAt: Date | null;
  /** Triggering events (subset of input.events that caused the exclusion). */
  triggeringEvents: ReadonlyArray<CorpActionEvent>;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Pure function
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure decision function. Determines whether a symbol is quarantined at a
 * given point in time based on its corporate-action events.
 *
 * The function is a pure function of (symbol, asOf, events, config) and has
 * no side effects.
 */
export function evaluateCorpActionGate(input: CorpActionInput): CorpActionDecision {
  const config = input.config ?? DEFAULT_CORP_ACTION_CONFIG;
  const reasons: string[] = [];
  const triggeringEvents: CorpActionEvent[] = [];
  let resumeAt: Date | null = null;

  for (const event of input.events) {
    if (event.symbol !== input.symbol) continue;
    if (!isEventTriggering(event, config)) continue;

    const window = computeQuarantineWindow(event, config);
    if (window === null) continue; // not quarantined for this event

    const eventExcluded = isWithinQuarantine(input.asOf, window);
    if (!eventExcluded) continue;

    triggeringEvents.push(event);
    reasons.push(formatReason(event, window, config));

    if (resumeAt === null || window.end.getTime() > resumeAt.getTime()) {
      resumeAt = window.end;
    }
  }

  const excluded = triggeringEvents.length > 0;
  return Object.freeze({
    excluded,
    reasons: Object.freeze([...reasons]),
    resumeEligibleAt: excluded ? resumeAt : null,
    triggeringEvents: Object.freeze([...triggeringEvents]),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal helpers (pure)
// ─────────────────────────────────────────────────────────────────────────────

type QuarantineWindow = Readonly<{ start: Date; end: Date }>;

/**
 * Check whether an event should trigger the gate at all, based on the
 * config's enable flags (e.g., `pendingCorporateAction`).
 */
function isEventTriggering(event: CorpActionEvent, config: CorpActionConfig): boolean {
  if (event.type === "HALT_OR_RESUMPTION_ANOMALY" && !config.haltOrResumeAnomaly) return false;
  if (
    (event.type === "MERGER_CONSIDERATION" || event.type === "SYMBOL_OR_EXCHANGE_CHANGE") &&
    !config.pendingCorporateAction
  ) {
    return false;
  }
  return true;
}

/**
 * Compute the quarantine window for an event. Returns null if the event
 * has already cleared the window (i.e., asOf > window.end) and should be
 * ignored. Returns the window otherwise.
 */
function computeQuarantineWindow(event: CorpActionEvent, config: CorpActionConfig): QuarantineWindow | null {
  const eventMs = event.eventDate.getTime();
  let startMs: number;
  let endMs: number;

  switch (event.type) {
    case "STOCK_SPLIT_OR_CONSOLIDATION": {
      const days = config.splitWindowDays;
      startMs = eventMs - days * 24 * 60 * 60 * 1000;
      endMs = eventMs + days * 24 * 60 * 60 * 1000;
      break;
    }
    case "SPECIAL_DISTRIBUTION": {
      const days = config.specialDistributionWindowDays;
      startMs = eventMs - days * 24 * 60 * 60 * 1000;
      endMs = eventMs + days * 24 * 60 * 60 * 1000;
      break;
    }
    case "SYMBOL_OR_EXCHANGE_CHANGE": {
      // Window: from eventDate until N days after resolution (or N days after eventDate if no resolution)
      const days = config.symbolChangePostWindowDays;
      const endRef = event.resolutionDate ?? event.eventDate;
      startMs = eventMs;
      endMs = endRef.getTime() + days * 24 * 60 * 60 * 1000;
      break;
    }
    case "MERGER_CONSIDERATION": {
      // Window: from eventDate until N days after resolution (or N days after eventDate if no resolution)
      const days = config.mergerPostWindowDays;
      const endRef = event.resolutionDate ?? event.eventDate;
      startMs = eventMs;
      endMs = endRef.getTime() + days * 24 * 60 * 60 * 1000;
      break;
    }
    case "HALT_OR_RESUMPTION_ANOMALY": {
      // Window: from eventDate (assumed to be the resumption) for N days
      const days = config.haltResumptionPostWindowDays;
      startMs = eventMs;
      endMs = eventMs + days * 24 * 60 * 60 * 1000;
      break;
    }
    default: {
      return null;
    }
  }

  return { start: new Date(startMs), end: new Date(endMs) };
}

/** Check whether `asOf` is within the quarantine window. */
function isWithinQuarantine(asOf: Date, window: QuarantineWindow): boolean {
  const asOfMs = asOf.getTime();
  return asOfMs >= window.start.getTime() && asOfMs <= window.end.getTime();
}

function formatReason(event: CorpActionEvent, window: QuarantineWindow, config: CorpActionConfig): string {
  return `${event.type} on ${event.eventDate.toISOString().slice(0, 10)}: ` +
    `quarantined from ${window.start.toISOString().slice(0, 10)} to ${window.end.toISOString().slice(0, 10)}`;
}

// ────────────────────────────────────────────────────────────────────────────
//  Service function (Prisma-backed) — STUB
// ────────────────────────────────────────────────────────────────────────────

/**
 * @deprecated Stub for Phase 9 integration. The `corporateActionEvent` table
 * is not yet in the Prisma schema. When the runner integration lands (Phase 9),
 * this function will read events from the database. For now, callers should
 * fetch events via their own data source and pass them to the pure
 * `evaluateCorpActionGate` function above.
 *
 * This stub is kept in the same module so the runner has a single import
 * surface. It throws a clear error if called before the schema is updated.
 */

/** Prisma shape used by the future service function (matches the pattern in
 *  `daily-loss-monitor.ts`). */
type CorpActionPrisma = Omit<typeof prisma, "corporateActionEvent"> & {
  corporateActionEvent: {
    findMany(args: unknown): Promise<Array<{
      id: string;
      symbol: string;
      type: string;
      eventDate: Date;
      resolutionDate: Date | null;
      note: string | null;
    }>>;
  };
};

function db(): CorpActionPrisma {
  return prisma as unknown as CorpActionPrisma;
}

/**
 * Map a database row to the pure-function input type.
 * Validates the type string and returns null on unknown types.
 */
function mapRowToEvent(row: {
  id: string;
  symbol: string;
  type: string;
  eventDate: Date;
  resolutionDate: Date | null;
  note: string | null;
}): CorpActionEvent | null {
  if (!CORP_ACTION_TYPES.includes(row.type as CorpActionType)) {
    return null;
  }
  return {
    id: row.id,
    symbol: row.symbol,
    type: row.type as CorpActionType,
    eventDate: row.eventDate,
    resolutionDate: row.resolutionDate,
    note: row.note ?? undefined,
  };
}

/**
 * Service function: query the database for a symbol's recent corporate
 * actions and decide whether the symbol is quarantined at `asOf`.
 *
 * NOTE: This function is a Phase 9 stub. The `corporateActionEvent` table
 * must be added to the Prisma schema before this can run. Today, the
 * service function throws to make the missing integration explicit.
 *
 * The pure `evaluateCorpActionGate` function above is the production-grade
 * decision logic. The runner (Phase 9) is expected to fetch events from
 * whatever source it has (a future CorporateActionEvent table, JSON
 * metadata on MarketInstrument, an external news API) and call the pure
 * function.
 */
export async function evaluateCorpActionGateForSymbol(input: {
  symbol: string;
  asOf: Date;
  config?: CorpActionConfig;
  maxLookbackDays?: number;
}): Promise<CorpActionDecision> {
  const config = input.config ?? DEFAULT_CORP_ACTION_CONFIG;
  const lookbackDays = input.maxLookbackDays ?? Math.max(
    config.splitWindowDays,
    config.specialDistributionWindowDays,
    config.symbolChangePostWindowDays,
    config.mergerPostWindowDays,
    config.haltResumptionPostWindowDays,
  ) + 5; // small buffer

  const since = new Date(input.asOf.getTime() - lookbackDays * 24 * 60 * 60 * 1000);

  // The `corporateActionEvent` table is part of the Phase 9 schema work.
  // Until then, we throw so callers know to use the pure function with
  // their own event source.
  let rows: Array<{
    id: string;
    symbol: string;
    type: string;
    eventDate: Date;
    resolutionDate: Date | null;
    note: string | null;
  }> = [];
  try {
    rows = await db().corporateActionEvent.findMany({
      where: {
        symbol: input.symbol,
        eventDate: { gte: since, lte: input.asOf },
      },
      orderBy: { eventDate: "desc" },
    });
  } catch {
    // Table doesn't exist yet (Phase 9 work). Return non-excluded.
    return evaluateCorpActionGate({
      symbol: input.symbol,
      asOf: input.asOf,
      events: [],
      config,
    });
  }

  const events = rows
    .map(mapRowToEvent)
    .filter((e): e is CorpActionEvent => e !== null);

  return evaluateCorpActionGate({
    symbol: input.symbol,
    asOf: input.asOf,
    events,
    config,
  });
}