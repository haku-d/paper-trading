"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  CheckCircle2,
  CircleDollarSign,
  ExternalLink,
  ListChecks,
  Play,
  Power,
  ScanLine,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { TodayTradesTable, type TodayTradesResponse } from "./TodayTradesTable";
import { useMarketStream } from "@/hooks/use-market-stream";
import type { Quote } from "@/lib/market-data/types";

const TODAY_TRADES_POPUP_FEATURES = "width=1100,height=720,resizable=yes,scrollbars=yes";
const TODAY_TRADES_POPUP_NAME = "alpha-trader-today-trades";
const EMPTY_TODAY_TRADES: TodayTradesResponse["trades"] = [];

type WorkerStatus = {
  running: boolean;
  startedAt: string | null;
  stoppedAt: string | null;
  processId: number;
  config: {
    orderDispatch: boolean;
    equitySnapshots: boolean;
    liveAccountSync: boolean;
    shadowScanner: boolean;
    autonomousPaperEngine: boolean;
    scannerUserId?: string | null;
  };
  scanner?: {
    running: boolean;
    userId: string | null;
  };
};

type AccountScheduledTask = {
  type: string;
  enabled: boolean;
  payload: unknown;
  runAt: string;
  nextRunAt: string | null;
};

type WorkerResponse = {
  worker: WorkerStatus;
  accountTasks?: AccountScheduledTask[] | null;
};

type Portfolio = {
  accountId: string | null;
  equity: number;
  marketValue: number;
  dailyPnl: number;
  dailyPnlPct: number;
  unrealizedPnl: number;
  cashBalance: number;
  initialBalance: number;
};

type EngineEvent = {
  id: string;
  symbol: string;
  accountId: string | null;
  generatedAt: string;
  barTime: string;
  recommendation: string;
  confidence: string;
  qualityPassed: boolean;
  qualityReasons: string[];
  score: number | null;
  summary: string | null;
  scannerLines: string[];
  setupLines: string[];
  riskLines: string[];
  warnings: string[];
  executionStatus?: "entry_created" | "planned" | "risk_rejected" | "quality_passed" | "quality_rejected";
  executionLabel?: string;
};

type ActivityResponse = {
  events: EngineEvent[];
};

type EngineDecisionResponse = {
  data: EngineDecision[];
};

type EngineDecision = {
  id: string;
  signalId: string | null;
  scoreCardId: string | null;
  profileVersionId: string;
  strategyVersionId: string;
  outcome: string;
  symbol: string;
  barTime: string;
  decidedAt: string;
  reasonCodes: unknown;
  inputSnapshot: unknown;
  signal: {
    setup: string;
    direction: string;
    state: string;
    triggerPrice: string;
    invalidationPrice: string;
    targetPrice: string;
    evidence: unknown;
    reasonCodes: unknown;
  } | null;
  scoreCard: {
    total: number;
    factors: unknown;
  } | null;
  riskDecision: {
    id: string;
    outcome: string;
    reasonCodes: unknown;
    decidedAt: string;
  } | null;
  tradePlan: {
    id: string;
    status: string;
    createdAt: string;
    entryOrderId: string | null;
  } | null;
};

const SCAN_CYCLE_GAP_MS = 45_000;

function sortEventsByGeneratedAtDesc(events: EngineEvent[]) {
  return [...events].sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt));
}

function getLatestScanEvents(events: EngineEvent[]): EngineEvent[] {
  const sorted = sortEventsByGeneratedAtDesc(events);
  if (sorted.length < 2) return sorted;

  const latestScan = [sorted[0]];
  for (let index = 1; index < sorted.length; index += 1) {
    const previousTime = Date.parse(sorted[index - 1].generatedAt);
    const currentTime = Date.parse(sorted[index].generatedAt);
    if (previousTime - currentTime > SCAN_CYCLE_GAP_MS) break;
    latestScan.push(sorted[index]);
  }

  return latestScan;
}

const fetcher = async <T,>(url: string): Promise<T> => {
  const res = await fetch(url);
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error ?? "Request failed");
  return json;
};

function fmtCurrency(value: number | null | undefined): string {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return Number(value).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
}

function fmtPct(value: number | null | undefined): string {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}


function fmtTime(value: string): string {
  return new Date(value).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatScore(score: number | null): string {
  return score == null ? "Score unavailable" : `Score ${score}/100`;
}

function humanizeIdentifier(value: string | null | undefined): string {
  if (!value) return "Chart signal";
  return value
    .split(/[_.-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function taskPayloadFlag(payload: unknown, key: string): boolean | undefined {
  if (!payload || typeof payload !== "object" || !(key in payload)) return undefined;
  return Boolean((payload as Record<string, unknown>)[key]);
}

function isAutonomousPaperScheduled(tasks: AccountScheduledTask[] | null | undefined) {
  return Boolean(tasks?.some((task) => (
    task.type === "account.autonomous-paper-engine.tick"
    && task.enabled
    && taskPayloadFlag(task.payload, "autonomousPaperEngine") === true
  )));
}

function unknownToStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function formatEvidenceValue(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(value % 1 === 0 ? 0 : 2);
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "boolean") return value ? "yes" : "no";
  return null;
}

function buildChartSignalEvidenceLines(evidenceInput: unknown): string[] {
  const evidence = asRecord(evidenceInput);
  const markerId = typeof evidence.markerId === "string" ? evidence.markerId : null;
  const strength = typeof evidence.markerStrength === "string" ? evidence.markerStrength : null;
  const confidence = formatEvidenceValue(evidence.markerConfidence);

  return [
    markerId ? `Marker: ${humanizeIdentifier(markerId)}` : null,
    strength ? `Strength: ${humanizeIdentifier(strength)}` : null,
    confidence ? `Confidence: ${confidence}` : null,
  ].filter((line): line is string => Boolean(line));
}

function getChartSignalExecutionState(decision: EngineDecision): Pick<EngineEvent, "executionStatus" | "executionLabel"> {
  if (decision.tradePlan?.entryOrderId) return { executionStatus: "entry_created", executionLabel: "Entry submitted" };
  if (decision.tradePlan) return { executionStatus: "planned", executionLabel: `Plan ${humanizeIdentifier(decision.tradePlan.status)}` };
  if (decision.riskDecision?.outcome === "REJECT") return { executionStatus: "risk_rejected", executionLabel: "Risk rejected" };
  if (decision.outcome === "PASS") return { executionStatus: "quality_passed", executionLabel: "Quality passed" };
  return { executionStatus: "quality_rejected", executionLabel: "Quality rejected" };
}

function latestEventPerSymbol(events: EngineEvent[]): EngineEvent[] {
  const latestBySymbol = new Map<string, EngineEvent>();
  for (const event of sortEventsByGeneratedAtDesc(events)) {
    if (!latestBySymbol.has(event.symbol)) latestBySymbol.set(event.symbol, event);
  }
  return Array.from(latestBySymbol.values());
}

function mapEngineDecisionToEvent(decision: EngineDecision): EngineEvent {
  const passed = decision.outcome === "PASS";
  const setup = humanizeIdentifier(decision.signal?.setup);
  const reasonCodes = unknownToStringArray(decision.reasonCodes);
  const signalReasonCodes = unknownToStringArray(decision.signal?.reasonCodes);
  const execution = getChartSignalExecutionState(decision);
  const scannerLines = [
    "Watchlist chart-signal scanner",
    decision.signal?.state ? `Signal state: ${humanizeIdentifier(decision.signal.state)}` : null,
    decision.signal?.direction ? `Direction: ${humanizeIdentifier(decision.signal.direction)}` : null,
    execution.executionLabel ? `Entry status: ${execution.executionLabel}` : null,
  ].filter((line): line is string => Boolean(line));
  const setupLines = [
    `${setup} setup`,
    ...buildChartSignalEvidenceLines(decision.signal?.evidence),
  ];
  const riskDecisionReasons = unknownToStringArray(decision.riskDecision?.reasonCodes);
  const riskLines = decision.signal
    ? [
      `Entry: ${fmtCurrency(Number(decision.signal.triggerPrice))}`,
      `Stop: ${fmtCurrency(Number(decision.signal.invalidationPrice))}`,
      `Target: ${fmtCurrency(Number(decision.signal.targetPrice))}`,
      decision.riskDecision ? `Risk: ${humanizeIdentifier(decision.riskDecision.outcome)}` : "Risk: not evaluated",
      decision.tradePlan?.entryOrderId ? `Entry order: ${decision.tradePlan.entryOrderId}` : null,
      ...riskDecisionReasons,
    ].filter((line): line is string => Boolean(line))
    : [];

  return {
    id: `engine-decision:${decision.id}`,
    symbol: decision.symbol,
    accountId: null,
    generatedAt: decision.decidedAt,
    barTime: decision.barTime,
    recommendation: setup,
    confidence: passed ? "PASS" : "REJECT",
    qualityPassed: passed,
    qualityReasons: reasonCodes.length ? reasonCodes : [passed ? "Chart signal quality passed" : "Chart signal quality rejected"],
    score: decision.scoreCard?.total ?? null,
    summary: `${setup} from the watchlist chart-signal scanner is at ${execution.executionLabel?.toLowerCase() ?? "unknown status"}.`,
    scannerLines,
    setupLines,
    riskLines,
    warnings: signalReasonCodes,
    ...execution,
  };
}

function MetricCard({ title, value, description, icon: Icon, valueClassName }: {
  title: string;
  value: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  valueClassName?: string;
}) {
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4 pb-0">
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</CardTitle>
          <Icon className="size-4 text-muted-foreground" />
        </div>
      </CardHeader>
      <CardContent className="px-4">
        <div className={cn("text-2xl font-bold tabular-nums", valueClassName)}>{value}</div>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </CardContent>
    </Card>
  );
}

function MetricSkeleton() {
  return <Skeleton className="h-28 rounded-xl" />;
}


function EventLineGroup({ title, lines, fallback }: { title: string; lines: string[]; fallback: string }) {
  return (
    <div>
      <div className="mb-1 font-medium text-muted-foreground">{title}</div>
      <ul className="space-y-1">
        {(lines.length ? lines : [fallback]).slice(0, 3).map((line) => <li key={line} className="line-clamp-1">{line}</li>)}
      </ul>
    </div>
  );
}


function ScannerDecisionList({
  events,
  isLoading,
  isWorkerRunning,
  selectedEventId,
  onSelectEvent,
}: {
  events: EngineEvent[];
  isLoading: boolean;
  isWorkerRunning: boolean;
  selectedEventId: string | null;
  onSelectEvent: (eventId: string) => void;
}) {
  if (isLoading) return <div className="space-y-2">{Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-16 w-full" />)}</div>;

  if (!events.length) {
    return (
      <div className="flex min-h-64 flex-col items-center justify-center rounded-lg border border-dashed p-8 text-center">
        <ScanLine className="size-8 text-muted-foreground" />
        <h3 className="mt-3 text-sm font-semibold">No scanner decisions yet</h3>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          {isWorkerRunning
            ? "The worker is online. Scanner/risk/plan jobs are not wired yet, so this panel will show persisted analysis decisions when they are generated."
            : "Start the worker. Scanner and quality decisions will appear here once the engine writes analysis records."}
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border" role="list" aria-label="Scanner decisions">
      {events.map((event) => {
        const passed = event.qualityPassed;
        const selected = event.id === selectedEventId;
        return (
          <button
            key={event.id}
            type="button"
            className={cn(
              "flex w-full items-center gap-3 border-b px-3 py-3 text-left transition-colors last:border-b-0 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected && "bg-muted",
            )}
            aria-pressed={selected}
            onClick={() => onSelectEvent(event.id)}
            role="listitem"
          >
            <div className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", passed ? "bg-green-500/15 text-green-700 dark:text-green-400" : "bg-red-500/15 text-red-700 dark:text-red-400")}>
              {passed ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-mono text-sm font-semibold">{event.symbol}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtTime(event.generatedAt)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="max-w-32 truncate">{event.recommendation}</Badge>
                <Badge variant={event.executionStatus === "entry_created" || event.executionStatus === "planned" ? "success" : event.executionStatus === "risk_rejected" || !passed ? "destructive" : "warning"}>{event.executionLabel ?? (passed ? "Quality passed" : "Rejected")}</Badge>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function ScannerDecisionDetail({ event }: { event: EngineEvent | null }) {
  if (!event) {
    return (
      <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
        Select a scanner row to view analysis detail.
      </div>
    );
  }

  return (
    <div className="rounded-lg border bg-muted/20 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-base font-semibold">{event.symbol}</span>
            <Badge variant={event.executionStatus === "entry_created" || event.executionStatus === "planned" ? "success" : event.executionStatus === "risk_rejected" || !event.qualityPassed ? "destructive" : "warning"}>{event.executionLabel ?? (event.qualityPassed ? "Quality passed" : "Rejected")}</Badge>
            <Badge variant="outline">{formatScore(event.score)}</Badge>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{event.summary ?? event.qualityReasons[0] ?? "Decision persisted by rules engine."}</p>
        </div>
        <div className="text-xs text-muted-foreground tabular-nums">{fmtTime(event.generatedAt)}</div>
      </div>
      <div className="mt-4 grid gap-3 text-xs md:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
        <EventLineGroup title="Scanner" lines={event.scannerLines} fallback="No scanner details recorded." />
        <EventLineGroup title="Setup" lines={event.setupLines} fallback="No setup trigger recorded." />
        <EventLineGroup title="Decision" lines={event.riskLines.length ? event.riskLines : event.qualityReasons} fallback="No decision reason recorded." />
      </div>
      {event.warnings.length ? (
        <div className="mt-4 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <div className="font-medium">Warnings</div>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {event.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function TradePageClient() {
  const { data: portfolioData, isLoading: portfolioLoading } = useSWR<{ portfolio: Portfolio }>("/api/v1/portfolio", fetcher, { refreshInterval: 5000 });
  const workerStatusUrl = portfolioData?.portfolio.accountId
    ? `/api/v1/trade/worker?accountId=${encodeURIComponent(portfolioData.portfolio.accountId)}`
    : "/api/v1/trade/worker";
  const { data: workerData, isLoading: workerLoading, mutate: mutateWorker } = useSWR<WorkerResponse>(workerStatusUrl, fetcher, { refreshInterval: 3000 });
  const { data: todayTradesData, isLoading: todayTradesLoading } = useSWR<TodayTradesResponse>("/api/v1/engine/trades/today", fetcher, { refreshInterval: 5000 });
  const { data: engineDecisionData, isLoading: engineDecisionsLoading } = useSWR<EngineDecisionResponse>("/api/v1/engine/decisions?pageSize=100", fetcher, { refreshInterval: 5000 });
  // Profile timezone drives the entry-time column so timestamps render in the
  // operator's local zone. We refresh slowly because the value rarely changes.
  const { data: profileData } = useSWR<{ user: { timezone: string | null; autonomousPaperStartTime: string | null } }>("/api/v1/auth/me", fetcher, { refreshInterval: 60_000 });

  const [updatingWorker, setUpdatingWorker] = React.useState<"start" | "stop" | null>(null);
  const [selectedEventId, setSelectedEventId] = React.useState<string | null>(null);
  const [events, setEvents] = React.useState<EngineEvent[]>([]);
  const [activityLoading, setActivityLoading] = React.useState(true);
  const streamErrorShown = React.useRef(false);
  const worker = workerData?.worker;
  const portfolio = portfolioData?.portfolio;
  const chartSignalEvents = React.useMemo(
    () => latestEventPerSymbol((engineDecisionData?.data ?? []).map(mapEngineDecisionToEvent)),
    [engineDecisionData],
  );
  const scannerEvents = chartSignalEvents.length ? chartSignalEvents : events;
  const selectedEvent = scannerEvents.find((event) => event.id === selectedEventId) ?? null;
  const userTimeZone = profileData?.user.timezone ?? null;
  const autonomousStartTime = profileData?.user.autonomousPaperStartTime ?? "07:30";
  const todayTrades = todayTradesData?.trades ?? EMPTY_TODAY_TRADES;
  const todaySummary = todayTradesData?.summary ?? { total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0.0000" };
  const todayPnl = Number(todaySummary.totalPnl);
  const todayPnlBase = portfolio?.initialBalance ?? 0;
  const todayPnlPct = todayPnlBase !== 0 ? (todayPnl / todayPnlBase) * 100 : 0;
  const totalDecisions = scannerEvents.length;
  const passedDecisions = scannerEvents.filter((event) => event.qualityPassed).length;
  const rejectedDecisions = scannerEvents.length - passedDecisions;
  const pnlUp = todayPnl >= 0;
  const autonomousPaperScheduled = isAutonomousPaperScheduled(workerData?.accountTasks);
  const workerAction = autonomousPaperScheduled ? "stop" : "start";
  const workerButtonLabel = updatingWorker === "start"
    ? "Scheduling…"
    : updatingWorker === "stop"
      ? "Stopping…"
      : autonomousPaperScheduled
        ? "Stop autonomous"
        : `Schedule ${autonomousStartTime} start`;

  // Subscribe to the real-time market stream for every symbol represented in
  // today's trades so the "Current price" column ticks live for every row
  // (matching `QuoteRow`), including just-closed positions that the operator
  // is still watching. The stream sends an initial snapshot immediately and
  // reconnects with backoff on drop.
  const subscribedSymbols = React.useMemo(
    () => Array.from(new Set(todayTrades.map((trade) => trade.symbol))),
    [todayTrades],
  );
  const [currentQuotes, setCurrentQuotes] = React.useState<Record<string, Quote>>({});
  React.useEffect(() => {
    // Drop quotes for symbols that have aged off the table entirely so the
    // column can fall back to "—" once a symbol disappears from today's list.
    setCurrentQuotes((prev) => {
      const next: Record<string, Quote> = {};
      for (const symbol of subscribedSymbols) {
        if (prev[symbol]) next[symbol] = prev[symbol];
      }

      if (Object.keys(prev).length === Object.keys(next).length) return prev;
      return next;
    });
  }, [subscribedSymbols]);
  useMarketStream({
    symbols: subscribedSymbols,
    enabled: subscribedSymbols.length > 0,
    onQuote: (quote) => {
      setCurrentQuotes((prev) => ({ ...prev, [quote.symbol]: quote }));
    },
  });

  React.useEffect(() => {
    const source = new EventSource("/api/v1/trade/activity/stream");

    source.addEventListener("snapshot", (message) => {
      const payload = JSON.parse(message.data) as ActivityResponse;
      setEvents(getLatestScanEvents(payload.events ?? []));
      setActivityLoading(false);
      streamErrorShown.current = false;
    });

    source.addEventListener("decision", (message) => {
      const event = JSON.parse(message.data) as EngineEvent;

      setEvents((currentEvents) => {
        return getLatestScanEvents([
          event,
          ...currentEvents.filter((item) => item.id !== event.id),
        ]);
      });
      setActivityLoading(false);
    });


    source.onerror = () => {
      setActivityLoading(false);
      if (!streamErrorShown.current) {
        toast.error("Scanner activity stream disconnected. Reconnecting…");
        streamErrorShown.current = true;
      }
    };

    return () => source.close();
  }, []);

  React.useEffect(() => {
    if (!scannerEvents.length) {
      setSelectedEventId(null);
      return;
    }

    if (!selectedEventId || !scannerEvents.some((event) => event.id === selectedEventId)) {
      setSelectedEventId(scannerEvents[0].id);
    }
  }, [scannerEvents, selectedEventId]);

  async function updateWorker(action: "start" | "stop") {
    if (!portfolio?.accountId) {
      toast.error("No active account found for autonomous paper scheduling");
      return;
    }

    setUpdatingWorker(action);
    try {
      const res = await fetch("/api/v1/trade/worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: action === "start" ? "enable-autonomous-paper" : "disable-autonomous-paper",
          accountId: portfolio.accountId,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? `Failed to ${action} autonomous schedule`);
      await mutateWorker(undefined, { revalidate: true });
      toast.success(action === "start" ? `Autonomous paper scheduled for ${autonomousStartTime} weekdays (${userTimeZone ?? "your timezone"})` : "Autonomous paper schedule stopped");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Worker update failed");
    } finally {
      setUpdatingWorker(null);
    }
  }

  function openTodayTradesWindow() {
    const popup = window.open("/trade/today", TODAY_TRADES_POPUP_NAME, TODAY_TRADES_POPUP_FEATURES);
    if (popup) {
      popup.focus();
      return;
    }
    // Popup was blocked by the browser. Fall back to a regular new tab so the
    // operator still gets the focused view, and surface the cause in the toast.
    const fallback = window.open("/trade/today", "_blank", "noopener,noreferrer");
    if (fallback) {
      toast.warning("Popup blocked — opened today’s trades in a new tab instead.");
    } else {
      toast.error("Could not open today’s trades window. Allow pop-ups and try again.");
    }
  }

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pb-3 pr-1">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Trade</h1>
            <Badge variant={worker?.running ? "success" : "secondary"}>{worker?.running ? "Worker online" : "Worker offline"}</Badge>
            {worker?.running ? (
              <Badge variant={worker.config.autonomousPaperEngine ? "success" : "warning"}>
                {worker.config.autonomousPaperEngine ? "Autonomous enabled" : "Scanner only"}
              </Badge>
            ) : null}
            {autonomousPaperScheduled ? <Badge variant="success">Weekday {autonomousStartTime} {userTimeZone ?? "local"}</Badge> : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Real-time operator console for worker status, scanner decisions, today’s trades, and account P&amp;L.</p>
        </div>
        <Button
          variant={autonomousPaperScheduled ? "outline" : "default"}
          className="w-fit shrink-0"
          onClick={() => void updateWorker(workerAction)}
          disabled={workerLoading || portfolioLoading || updatingWorker !== null || !portfolio?.accountId}
        >
          {autonomousPaperScheduled ? <Power className="size-4" /> : <Play className="size-4" />}
          {workerButtonLabel}
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {portfolioLoading || todayTradesLoading ? (
          <><MetricSkeleton /><MetricSkeleton /><MetricSkeleton /><MetricSkeleton /></>
        ) : (
          <>
            <MetricCard
              title="Balance"
              value={fmtCurrency(portfolio?.equity)}
              description={`${fmtCurrency(portfolio?.cashBalance)} cash available`}
              icon={CircleDollarSign}
            />
            <MetricCard
              title="Today's P&L"
              value={`${fmtCurrency(todayPnl)} (${fmtPct(todayPnlPct)})`}
              description={pnlUp ? "Realized gains exceed losses today" : "Realized losses exceed gains today"}
              icon={TrendingUp}
              valueClassName={pnlUp ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}
            />
            <MetricCard
              title="Win Rate"
              value={todaySummary.total > 0 ? `${todaySummary.winRate.toFixed(1)}%` : "—"}
              description={`${todaySummary.wins} wins / ${todaySummary.losses} losses (closed today)`}
              icon={TrendingUp}
              valueClassName={todaySummary.winRate >= 50 ? "text-green-600 dark:text-green-400" : todaySummary.winRate > 0 ? "text-red-600 dark:text-red-400" : undefined}
            />
            <MetricCard
              title="Total Trades"
              value={String(todaySummary.total)}
              description={`${todaySummary.holding} holding, ${todaySummary.wins + todaySummary.losses} closed today`}
              icon={ListChecks}
            />
          </>
        )}
      </div>

      <div className="grid gap-5 xl:grid-cols-12">
        <div className="space-y-5 xl:col-span-5">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base font-semibold"><ScanLine className="size-4" />Scanner</CardTitle>
                  <CardDescription>Watchlist chart-signal scanner results. Click a stock row to view its decision detail.</CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline">{totalDecisions} scanned</Badge>
                  <Badge variant="success">{passedDecisions} passed</Badge>
                  <Badge variant="destructive">{rejectedDecisions} rejected</Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <ScrollArea className="h-80 pr-4">
                <ScannerDecisionList
                  events={scannerEvents}
                  isLoading={(engineDecisionsLoading && !engineDecisionData && !events.length) || (activityLoading && !scannerEvents.length)}
                  isWorkerRunning={Boolean(worker?.running)}
                  selectedEventId={selectedEventId}
                  onSelectEvent={setSelectedEventId}
                />
              </ScrollArea>
              <ScannerDecisionDetail event={selectedEvent} />
            </CardContent>
          </Card>

        </div>

        <div className="space-y-5 xl:col-span-7">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="text-base font-semibold">Today’s trades</CardTitle>
                  <CardDescription>Episodes opened or closed since midnight, server time.</CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={openTodayTradesWindow}
                    aria-label="Pop out today’s trades into a separate window"
                    title="Pop out today’s trades"
                  >
                    <ExternalLink className="size-4" />
                    Pop out
                  </Button>
                  <Badge variant="secondary">{todaySummary.total} total</Badge>
                  <Badge variant="outline">{todaySummary.holding} holding</Badge>
                  <Badge variant="success">{todaySummary.wins} win</Badge>
                  <Badge variant="destructive">{todaySummary.losses} lose</Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <TodayTradesTable
                trades={todayTrades}
                loading={todayTradesLoading}
                userTimeZone={userTimeZone}
                currentQuotes={currentQuotes}
              />
            </CardContent>
          </Card>
        </div>
      </div>

      <Separator />
    </div>
  );
}
