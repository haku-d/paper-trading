"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  Activity,
  Bot,
  CheckCircle2,
  CircleDollarSign,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OrderBlotter } from "@/components/trading/OrderBlotter";
import { PositionsTable } from "@/components/trading/PositionsTable";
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

type OrdersResponse = { orders: Array<{ status: string }> };
type ActivitySummary = {
  decisions: number;
  passed: number;
  rejected: number;
};

type ActivityResponse = {
  events: EngineEvent[];
  summary?: ActivitySummary;
};

const OPEN_ORDER_STATUSES = ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED", "PENDING_CANCEL", "PENDING_REPLACE"];

function sortEventsByGeneratedAtDesc(events: EngineEvent[]) {
  return [...events].sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt));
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
  const { data: ordersData } = useSWR<OrdersResponse>("/api/v1/orders?limit=100", fetcher, { refreshInterval: 5000 });

  const [updatingWorker, setUpdatingWorker] = React.useState<"start" | "stop" | null>(null);
  const [selectedEventId, setSelectedEventId] = React.useState<string | null>(null);
  const [events, setEvents] = React.useState<EngineEvent[]>([]);
  const [activitySummary, setActivitySummary] = React.useState<ActivitySummary | undefined>();
  const [activityLoading, setActivityLoading] = React.useState(true);
  const streamErrorShown = React.useRef(false);
  const worker = workerData?.worker;
  const portfolio = portfolioData?.portfolio;
  const selectedEvent = events.find((event) => event.id === selectedEventId) ?? null;
  const openOrders = ordersData?.orders.filter((order) => OPEN_ORDER_STATUSES.includes(order.status)).length ?? 0;
  const filledOrders = ordersData?.orders.filter((order) => order.status === "FILLED").length ?? 0;
  const summary = activitySummary;
  const totalDecisions = summary?.decisions ?? events.length;
  const passedDecisions = summary?.passed ?? events.filter((event) => event.qualityPassed).length;
  const rejectedDecisions = summary?.rejected ?? events.length - passedDecisions;
  const pnlUp = (portfolio?.dailyPnl ?? 0) >= 0;
  const workerAction = worker?.running ? "stop" : "start";
  const workerButtonLabel = updatingWorker === "start" ? "Starting…" : updatingWorker === "stop" ? "Stopping…" : worker?.running ? "Stop" : "Start";

  React.useEffect(() => {
    const source = new EventSource("/api/v1/trade/activity/stream");

    source.addEventListener("snapshot", (message) => {
      const payload = JSON.parse(message.data) as ActivityResponse;
      setEvents(sortEventsByGeneratedAtDesc(payload.events ?? []).slice(0, 25));
      setActivitySummary(payload.summary);
      setActivityLoading(false);
      streamErrorShown.current = false;
    });

    source.addEventListener("decision", (message) => {
      const event = JSON.parse(message.data) as EngineEvent;

      setEvents((currentEvents) => {
        const existingEvent = currentEvents.find((item) => item.id === event.id);
        setActivitySummary((currentSummary) => {
          if (!currentSummary || existingEvent) return currentSummary;
          return {
            decisions: currentSummary.decisions + 1,
            passed: currentSummary.passed + (event.qualityPassed ? 1 : 0),
            rejected: currentSummary.rejected + (event.qualityPassed ? 0 : 1),
          };
        });

        return sortEventsByGeneratedAtDesc([
          event,
          ...currentEvents.filter((item) => item.id !== event.id),
        ]).slice(0, 25);
      });
      setActivityLoading(false);
    });

    source.addEventListener("summary", (message) => {
      setActivitySummary(JSON.parse(message.data) as ActivitySummary);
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
      const res = await fetch("/api/v1/trade/worker", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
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
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Real-time operator console for worker status, scanner decisions, orders, positions, and account P&amp;L.</p>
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
        {portfolioLoading ? <><MetricSkeleton /><MetricSkeleton /><MetricSkeleton /><MetricSkeleton /></> : <>
          <MetricCard title="Balance" value={fmtCurrency(portfolio?.equity)} description={`${fmtCurrency(portfolio?.cashBalance)} cash available`} icon={CircleDollarSign} />
          <MetricCard title="Today's P&L" value={`${fmtCurrency(portfolio?.dailyPnl)} (${fmtPct(portfolio?.dailyPnlPct)})`} description={pnlUp ? "Account is up today" : "Account is down today"} icon={TrendingUp} valueClassName={pnlUp ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"} />
          <MetricCard title="Unrealized P&L" value={fmtCurrency(portfolio?.unrealizedPnl)} description={`${fmtCurrency(portfolio?.marketValue)} in open positions`} icon={Activity} valueClassName={(portfolio?.unrealizedPnl ?? 0) >= 0 ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"} />
          <MetricCard title="Orders" value={`${openOrders} open`} description={`${filledOrders} filled in latest 100 orders`} icon={Bot} />
        </>}
      </div>

      <div className="grid gap-5 xl:grid-cols-12">
        <div className="space-y-5 xl:col-span-5">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base font-semibold"><ScanLine className="size-4" />Scanner</CardTitle>
                  <CardDescription>Click a stock row to view its latest analysis detail.</CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline">{totalDecisions} decisions</Badge>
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
          <Tabs defaultValue="orders" className="w-full">
            <TabsList>
              <TabsTrigger value="orders">Orders</TabsTrigger>
              <TabsTrigger value="positions">Positions</TabsTrigger>
            </TabsList>
            <TabsContent value="orders">
              <Card><CardHeader className="pb-2"><CardTitle className="text-base font-semibold">Recent orders</CardTitle><CardDescription>Updates automatically as the worker dispatches and fills orders.</CardDescription></CardHeader><CardContent><OrderBlotter /></CardContent></Card>
            </TabsContent>
            <TabsContent value="positions">
              <Card><CardHeader className="pb-2"><CardTitle className="text-base font-semibold">Open positions</CardTitle><CardDescription>Current exposure and unrealized profit/loss.</CardDescription></CardHeader><CardContent><PositionsTable /></CardContent></Card>
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <Separator />
    </div>
  );
}
