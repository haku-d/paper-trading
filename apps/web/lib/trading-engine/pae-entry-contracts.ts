import type { PaeDetectorMode, PaeFrozenBase, PaeSession } from "./pae-contracts";
import type { PaeSelectedSignal } from "./pae-signal-contracts";
import type { PAE_CONTROL_VERSION, PaeResearchControlOrigin } from "./pae-control-contracts";

export interface PaeOrderFee {
  fixed: string;
  perShare: string;
  notionalBps: string;
  minimum: string;
}

/** Nonnegative, per-order all-in charges; spread/slippage are NOT fees. No implicit zero default. */
export interface PaeFeeSchedule {
  version: "pae-fees.v1";
  id: string;
  currency: "CAD";
  increment: string;
  buy: PaeOrderFee;
  sell: PaeOrderFee;
}

export interface PaeEntryPolicy {
  riskPerTradeFraction: string;
  aggregateRiskFraction: string;
  grossExposureFraction: string;
  cashBufferFraction: string;
  minNetRewardRisk: string;
  dailyStopFraction: string;
  drawdownStopFraction: string;
  maxPositions: number;
  maxShares: number;
  maxSizingIterations: number;
  stopSlippageTicks: number;
  maxQuoteAgeSeconds: number;
  maxPortfolioAgeSeconds: number;
}

export interface PaeEntryConfig {
  fees: PaeFeeSchedule;
  /** One supplied price-band grid; a plan crossing this band is rejected, not guessed. */
  tickRule: { id: string; increment: string; minPrice: string; maxPriceExclusive: string };
  policy: PaeEntryPolicy;
}

export interface PaeEntryQuote {
  symbol: string;
  eventTime: number;
  receivedTime: number;
  bid: string;
  ask: string;
  /** Already normalized to whole shares, not provider board-lot units. */
  askSize: number;
  lockedMarketConfirmed: boolean;
  clockOffsetMs: number;
}

export interface PaeEntryPortfolio {
  accountId: string;
  availableTime: number;
  currency: "CAD";
  sessionStartEquity: string;
  markedEquity: string;
  equityHighWater: string;
  /** Broker-usable cash after subtracting all existing pending cash reservations. */
  cashAvailable: string;
  /** Includes open and pending planned stopped loss. */
  openRisk: string;
  /** Marked invested capital plus existing pending cash reservations, including their fees/buffers. */
  grossExposure: string;
  dayPnl: string;
  openAndPendingPositions: number;
  symbolAlreadyOpen: boolean;
  entryAttemptAlreadyUsed: boolean;
  killSwitchActive: boolean;
}

export interface PaeEntryInput {
  session: PaeSession;
  mode: PaeDetectorMode;
  variant: "PAE-R" | "PAE-B";
  base: PaeFrozenBase;
  signal: PaeSelectedSignal;
  quotes: readonly PaeEntryQuote[];
  portfolio: PaeEntryPortfolio;
  config: PaeEntryConfig;
  asOf: number;
}

export type PaeQuoteRejection =
  | "BEFORE_SIGNAL"
  | "INVALID_QUOTE_TIME"
  | "INVALID_QUOTE_PRICE"
  | "CROSSED_QUOTE"
  | "UNCONFIRMED_LOCKED_QUOTE"
  | "STALE_QUOTE"
  | "CLOCK_NOT_SYNCHRONIZED";

export type PaeEntryRejection =
  | "INVALID_INPUT"
  | "INVALID_SETUP"
  | "ENTRY_DEADLINE"
  | "SESSION_ENTRY_CUTOFF"
  | "OUT_OF_ORDER_QUOTES"
  | "PORTFOLIO_UNAVAILABLE"
  | "PORTFOLIO_STALE"
  | "KILL_SWITCH"
  | "ENTRY_ATTEMPT_ALREADY_USED"
  | "SYMBOL_ALREADY_OPEN"
  | "MAX_POSITIONS"
  | "DAILY_LOSS_LIMIT"
  | "DRAWDOWN_LIMIT"
  | "TICK_RULE_NOT_APPLICABLE"
  | "QUOTE_OFF_TICK"
  | "ENTRY_ABOVE_CEILING"
  | "BREAKOUT_ASK_NOT_ABOVE_BASE"
  | "SPREAD_TOO_WIDE"
  | "INVALID_PRICE_LEVELS"
  | "STOP_DISTANCE_TOO_WIDE"
  | "NO_CAPACITY"
  | "NET_REWARD_RISK_TOO_LOW"
  | "SIZING_SEARCH_LIMIT";

export interface PaeEntryPlan {
  researchOrigin?: PaeResearchControlOrigin;
  controlVersion?: typeof PAE_CONTROL_VERSION;
  researchOnly: true;
  executionAuthorized: false;
  attemptKey: string;
  configSha256: string;
  feeScheduleId: string;
  tickRuleId: string;
  quoteIndex: number;
  decisionTime: number;
  entryDeadline: number;
  holdingDeadline: number;
  quantity: number;
  entryLimit: string;
  stop: string;
  target: string;
  stopSlippageAllowance: string;
  buyFee: string;
  targetSellFee: string;
  stopSellFee: string;
  plannedReward: string;
  plannedLoss: string;
  netRewardRisk: string;
  cashReservation: string;
  grossNotional: string;
  sizingIterations: number;
}

export interface PaeEntryResult {
  status: "WAITING_FOR_QUOTE" | "EXPIRED" | "REJECTED" | "PLANNED";
  reason: PaeEntryRejection | null;
  quoteIndex: number | null;
  plan: PaeEntryPlan | null;
  quoteRejections: Array<{ quoteIndex: number; reason: PaeQuoteRejection }>;
}
