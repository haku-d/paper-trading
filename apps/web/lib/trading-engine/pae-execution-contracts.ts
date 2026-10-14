import type { PaeEntryInput, PaeEntryQuote, PaeEntryResult, PaeEntryPlan, PaeFeeSchedule } from "./pae-entry-contracts";
import type { PaeControlEntryInput } from "./pae-control-contracts";

export interface PaeExecutionQuote extends PaeEntryQuote {
  /** Identifies an underlying market update, not a polling invocation. */
  updateId: string;
  bidSize: number;
  marketState: "REGULAR" | "HALTED";
}

export interface PaeExecutionOptions {
  entryLatencySeconds: number;
  exitLatencySeconds: number;
  protectionLatencySeconds: number;
  entryQuoteTimeoutSeconds: number;
  entrySlippageTicks: number;
  exitSlippageTicks: number;
  stopTrigger: "BID";
  protectionOutcome: "ACKNOWLEDGED" | "REJECTED";
}

export interface PaeExecutionInput {
  version: "pae-execution.v1";
  entry: PaeEntryInput;
  quotes: readonly PaeExecutionQuote[];
  options: PaeExecutionOptions;
  asOf: number;
}

export interface PaeControlExecutionInput extends Omit<PaeExecutionInput, "entry"> {
  entry: PaeControlEntryInput;
}

export type PaeExitReason = "TARGET" | "STOP" | "TIME" | "RECOVERY" | "PROTECTION_FAILURE" | "SESSION_CLOSE" | "RISK_LIMIT";
export interface PaeExecutionFill {
  orderId: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: string;
  time: number;
  reason: "ENTRY" | PaeExitReason;
  notional: string;
  feeDelta: string;
  cashAfter: string;
  positionAfter: number;
}

export interface PaeFeeOrderSummary {
  orderId: string;
  side: "BUY" | "SELL";
  quantity: number;
  notional: string;
  feePaid: string;
}

/** Isolated trade subledger; other holdings and their reserved cash are not simulated. */
export interface PaeExecutionLedgerSnapshot {
  initialCash: string;
  cash: string;
  cashReserved: string;
  availableCash: string;
  positionQuantity: number;
  entryQuantity: number;
  entryNotional: string;
  saleNotional: string;
  feesPaid: string;
  realizedPnl: string;
  unrealizedPnl: string | null;
  markedTradeEquity: string | null;
  netTradePnl: string | null;
  frozenRisk: string | null;
  reservedRisk: string;
  realizedR: string | null;
  markTime: number | null;
  markStale: boolean;
  orders: PaeFeeOrderSummary[];
}

export interface PaeLedgerInput { initialCash: string; maxEntryQuantity: number; fees: PaeFeeSchedule }
export interface PaeLedgerMark { price: string; time: number }
export interface PaeLedgerSnapshotInput { asOf: number; mark?: PaeLedgerMark; closingOrderId?: string; maxMarkAgeSeconds?: number }

export interface PaeExecutionResult {
  researchOnly: true;
  executionAuthorized: false;
  promotionEligible: false;
  status: "INVALID_INPUT" | "NOT_PLANNED" | "WAITING_FOR_ENTRY" | "UNFILLED" | "OPEN" | "EXIT_PENDING" | "CLOSED" | "DATA_ERROR";
  reason: string | null;
  entryResult: PaeEntryResult | null;
  plan: PaeEntryPlan | null;
  modelSha256: string | null;
  attemptConsumed: boolean;
  cancelledEntryQuantity: number;
  protectionActive: boolean;
  fills: PaeExecutionFill[];
  events: Array<{ type: string; time: number; quantity: number; reason: string | null }>;
  quoteRejections: Array<{ quoteIndex: number; reason: string }>;
  breaches: string[];
  ledger: PaeExecutionLedgerSnapshot | null;
  portfolioDelta: { cash: string; openPositions: number; plannedRisk: string; investedReservedCapital: string | null; dayPnl: string | null } | null;
}
