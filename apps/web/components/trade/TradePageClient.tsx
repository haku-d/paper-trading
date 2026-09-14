"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  CheckCircle2,
  CircleDollarSign,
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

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

type Portfolio = {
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
};

type ActivityResponse = {
  events: EngineEvent[];
};

type TodayTradeStatus = "OPEN" | "CLOSED" | "CANCELED" | "FAULTED";

type TodayTrade = {
  id: string;
  symbol: string;
  status: TodayTradeStatus;
  openedAt: string | null;
  closedAt: string | null;
  entryPrice: string | null;
  exitPrice: string | null;
  qty: string | null;
  realizedPnl: string | null;
};

type TodayTradesSummary = {
  total: number;
  holding: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: string;
};

type TodayTradesResponse = {
  trades: TodayTrade[];
  summary: TodayTradesSummary;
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

function fmtPrice(value: string | null | undefined): string {
  if (value == null) return "—";
  const n = Number(value);
  if (Number.isNaN(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

function fmtPnl(value: string | null | undefined): string {
  if (value == null) return "—";
  const n = Number(value);
  if (Number.isNaN(n)) return "—";
  const formatted = n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
  return n > 0 ? `+${formatted}` : formatted;
}

function pnlClassName(value: string | null | undefined): string | undefined {
  if (value == null) return undefined;
  const n = Number(value);
  if (Number.isNaN(n) || n === 0) return undefined;
  return n > 0 ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400";
}

function fmtDateTime(value: string, timeZone?: string | null): string {
  const date = new Date(value);
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    month: "short",
    day: "numeric",
  };
  if (timeZone) options.timeZone = timeZone;
  return date.toLocaleString("en-US", options);
}

function tradeStatusBadge(trade: TodayTrade) {
  if (trade.status === "OPEN") {
    return <Badge variant="secondary">Holding</Badge>;
  }
  if (trade.status === "CLOSED") {
    if (trade.realizedPnl == null) return <Badge variant="outline">Closed</Badge>;
    const pnl = Number(trade.realizedPnl);
    if (!Number.isNaN(pnl) && pnl > 0) return <Badge variant="success">Win</Badge>;
    return <Badge variant="destructive">Lose</Badge>;
  }
  if (trade.status === "CANCELED") return <Badge variant="outline">Canceled</Badge>;
  return <Badge variant="destructive">Faulted</Badge>;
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
                <Badge variant={passed ? "success" : "destructive"}>{passed ? "Passed" : "Rejected"}</Badge>
                <span className="text-xs font-medium tabular-nums text-muted-foreground">{formatScore(event.score)}</span>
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
            <Badge variant={event.qualityPassed ? "success" : "destructive"}>{event.qualityPassed ? "Quality passed" : "Rejected"}</Badge>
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
  const { data: workerData, isLoading: workerLoading, mutate: mutateWorker } = useSWR<{ worker: WorkerStatus }>("/api/v1/trade/worker", fetcher, { refreshInterval: 3000 });
  const { data: portfolioData, isLoading: portfolioLoading } = useSWR<{ portfolio: Portfolio }>("/api/v1/portfolio", fetcher, { refreshInterval: 5000 });
  const { data: todayTradesData, isLoading: todayTradesLoading } = useSWR<TodayTradesResponse>("/api/v1/engine/trades/today", fetcher, { refreshInterval: 5000 });
  // Profile timezone drives the entry-time column so timestamps render in the
  // operator's local zone. We refresh slowly because the value rarely changes.
  const { data: profileData } = useSWR<{ user: { timezone: string | null } }>("/api/v1/auth/me", fetcher, { refreshInterval: 60_000 });

  const [updatingWorker, setUpdatingWorker] = React.useState<"start" | "stop" | null>(null);
  const [selectedEventId, setSelectedEventId] = React.useState<string | null>(null);
  const [events, setEvents] = React.useState<EngineEvent[]>([]);
  const [activityLoading, setActivityLoading] = React.useState(true);
  const streamErrorShown = React.useRef(false);
  const worker = workerData?.worker;
  const portfolio = portfolioData?.portfolio;
  const selectedEvent = events.find((event) => event.id === selectedEventId) ?? null;
  const userTimeZone = profileData?.user.timezone ?? null;
  const todayTrades = todayTradesData?.trades ?? [];
  const todaySummary = todayTradesData?.summary ?? { total: 0, holding: 0, wins: 0, losses: 0, winRate: 0, totalPnl: "0.0000" };
  const todayPnl = Number(todaySummary.totalPnl);
  const todayPnlBase = portfolio?.initialBalance ?? 0;
  const todayPnlPct = todayPnlBase !== 0 ? (todayPnl / todayPnlBase) * 100 : 0;
  const totalDecisions = events.length;
  const passedDecisions = events.filter((event) => event.qualityPassed).length;
  const rejectedDecisions = events.length - passedDecisions;
  const pnlUp = todayPnl >= 0;
  const workerAction = worker?.running ? "stop" : "start";
  const workerButtonLabel = updatingWorker === "start" ? "Starting…" : updatingWorker === "stop" ? "Stopping…" : worker?.running ? "Stop" : "Start autonomous";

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
    if (!events.length) {
      setSelectedEventId(null);
      return;
    }

    if (!selectedEventId || !events.some((event) => event.id === selectedEventId)) {
      setSelectedEventId(events[0].id);
    }
  }, [events, selectedEventId]);

  async function updateWorker(action: "start" | "stop") {
    setUpdatingWorker(action);
    try {
      const res = await fetch("/api/v1/trade/worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "start" ? { autonomousPaperEngine: true } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? `Failed to ${action} worker`);
      await mutateWorker(json, { revalidate: false });
      toast.success(action === "start" ? "Execution worker started" : "Execution worker stopped");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Worker update failed");
    } finally {
      setUpdatingWorker(null);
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
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Real-time operator console for worker status, scanner decisions, today’s trades, and account P&amp;L.</p>
        </div>
        <Button
          variant={worker?.running ? "outline" : "default"}
          className="w-fit shrink-0"
          onClick={() => void updateWorker(workerAction)}
          disabled={workerLoading || updatingWorker !== null}
        >
          {worker?.running ? <Power className="size-4" /> : <Play className="size-4" />}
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
                  <CardDescription>Results from the latest scan. Click a stock row to view its analysis detail.</CardDescription>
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
                  events={events}
                  isLoading={activityLoading}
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
                <div className="flex flex-wrap gap-2">
                  <Badge variant="secondary">{todaySummary.total} total</Badge>
                  <Badge variant="outline">{todaySummary.holding} holding</Badge>
                  <Badge variant="success">{todaySummary.wins} win</Badge>
                  <Badge variant="destructive">{todaySummary.losses} lose</Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {todayTradesLoading ? (
                <div className="space-y-2">
                  {Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-10 w-full" />)}
                </div>
              ) : todayTrades.length === 0 ? (
                <div className="flex min-h-32 flex-col items-center justify-center rounded-lg border border-dashed p-6 text-center">
                  <ListChecks className="size-6 text-muted-foreground" />
                  <p className="mt-2 text-sm font-semibold">No trades yet today</p>
                  <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                    Once the autonomous engine opens or closes an episode, it will show up here with entry/exit prices and P/L.
                  </p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Symbol</TableHead>
                      <TableHead>Entry time</TableHead>
                      <TableHead>Exit time</TableHead>
                      <TableHead className="text-right">Entry price</TableHead>
                      <TableHead className="text-right">Exit price</TableHead>
                      <TableHead className="text-right">P/L</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {todayTrades.map((trade) => (
                      <TableRow key={trade.id}>
                        <TableCell className="font-mono font-semibold">{trade.symbol}</TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {trade.openedAt ? fmtDateTime(trade.openedAt, userTimeZone) : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {trade.closedAt ? fmtDateTime(trade.closedAt, userTimeZone) : "—"}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{fmtPrice(trade.entryPrice)}</TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{trade.status === "OPEN" ? "—" : fmtPrice(trade.exitPrice)}</TableCell>
                        <TableCell className={cn("text-right text-xs tabular-nums font-semibold", pnlClassName(trade.realizedPnl))}>
                          {fmtPnl(trade.realizedPnl)}
                        </TableCell>
                        <TableCell>{tradeStatusBadge(trade)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Separator />
    </div>
  );
}
