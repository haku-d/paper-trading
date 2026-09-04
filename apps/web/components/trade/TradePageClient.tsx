"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  Activity,
  Bot,
  CheckCircle2,
  CircleDollarSign,
  Clock3,
  ListChecks,
  Play,
  Power,
  RefreshCw,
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
type ActivityResponse = { events: EngineEvent[] };

const OPEN_ORDER_STATUSES = ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED", "PENDING_CANCEL", "PENDING_REPLACE"];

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

function fmtDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtTime(value: string): string {
  return new Date(value).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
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

function WorkerConsole({ worker, workerError, workerLoading, updatingWorker, onRefresh, onUpdateWorker }: {
  worker: WorkerStatus | undefined;
  workerError: Error | undefined;
  workerLoading: boolean;
  updatingWorker: "start" | "stop" | null;
  onRefresh: () => void;
  onUpdateWorker: (action: "start" | "stop") => void;
}) {
  return (
    <Card className="h-fit">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base font-semibold"><Bot className="size-4" />Worker control</CardTitle>
            <CardDescription>Execution process and safety gates.</CardDescription>
          </div>
          <Badge variant={worker?.running ? "success" : "secondary"}>{worker?.running ? "Running" : "Stopped"}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {workerError ? <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{workerError.message}</div> : null}
        {workerLoading && !worker ? (
          <div className="space-y-2"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
        ) : (
          <dl className="grid gap-2 text-sm">
            <div className="flex justify-between gap-3 rounded-md border px-3 py-2"><dt className="text-muted-foreground">Started</dt><dd className="text-right tabular-nums">{fmtDateTime(worker?.startedAt ?? null)}</dd></div>
            <div className="flex justify-between gap-3 rounded-md border px-3 py-2"><dt className="text-muted-foreground">Stopped</dt><dd className="text-right tabular-nums">{fmtDateTime(worker?.stoppedAt ?? null)}</dd></div>
            <div className="flex justify-between gap-3 rounded-md border px-3 py-2"><dt className="text-muted-foreground">Process</dt><dd className="text-right tabular-nums">{worker?.processId ? `PID ${worker.processId}` : "—"}</dd></div>
          </dl>
        )}
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">Orders {worker?.config.orderDispatch === false ? "off" : "on"}</Badge>
          <Badge variant="outline">Equity {worker?.config.equitySnapshots === false ? "off" : "on"}</Badge>
          <Badge variant="outline">Sync {worker?.config.liveAccountSync === false ? "off" : "on"}</Badge>
          <Badge variant="outline">Watchlist scanner {worker?.scanner?.running ? "on" : worker?.config.shadowScanner === false ? "off" : "ready"}</Badge>
          <Badge variant="warning">Autonomous plans {worker?.config.autonomousPaperEngine ? "requested" : "off"}</Badge>
        </div>
        <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
          <Button onClick={() => onUpdateWorker("start")} disabled={worker?.running || updatingWorker !== null}><Play className="size-4" />{updatingWorker === "start" ? "Starting…" : "Start"}</Button>
          <Button variant="outline" onClick={() => onUpdateWorker("stop")} disabled={!worker?.running || updatingWorker !== null}><Power className="size-4" />{updatingWorker === "stop" ? "Stopping…" : "Stop"}</Button>
          <Button variant="ghost" onClick={onRefresh} disabled={workerLoading}><RefreshCw className="size-4" />Refresh</Button>
        </div>
      </CardContent>
    </Card>
  );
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

function EngineActivityFeed({ events, isLoading, isWorkerRunning }: { events: EngineEvent[]; isLoading: boolean; isWorkerRunning: boolean }) {
  if (isLoading) return <div className="space-y-3">{Array.from({ length: 4 }).map((_, index) => <Skeleton key={index} className="h-24 w-full" />)}</div>;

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
    <div className="space-y-3">
      {events.map((event) => {
        const passed = event.qualityPassed;
        const Icon = passed ? CheckCircle2 : XCircle;
        return (
          <article key={event.id} className="rounded-lg border bg-card p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 gap-3">
                <div className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", passed ? "bg-green-500/15 text-green-700 dark:text-green-400" : "bg-red-500/15 text-red-700 dark:text-red-400")}><Icon className="size-4" /></div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{event.symbol}</span>
                    <Badge variant={passed ? "success" : "destructive"}>{passed ? "Quality passed" : "Rejected"}</Badge>
                    {event.score != null ? <Badge variant="outline">Score {event.score}/100</Badge> : null}
                    <Badge variant="secondary">{event.recommendation}</Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{event.summary ?? event.qualityReasons[0] ?? "Decision persisted by rules engine."}</p>
                </div>
              </div>
              <div className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtTime(event.generatedAt)}</div>
            </div>
            <div className="mt-3 grid gap-3 text-xs md:grid-cols-3">
              <EventLineGroup title="Scanner" lines={event.scannerLines} fallback="No scanner details recorded." />
              <EventLineGroup title="Setup" lines={event.setupLines} fallback="No setup trigger recorded." />
              <EventLineGroup title="Decision" lines={event.riskLines.length ? event.riskLines : event.qualityReasons} fallback="No decision reason recorded." />
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function TradePageClient() {
  const { data: workerData, error: workerError, isLoading: workerLoading, mutate: mutateWorker } = useSWR<{ worker: WorkerStatus }>("/api/v1/trade/worker", fetcher, { refreshInterval: 3000 });
  const { data: portfolioData, isLoading: portfolioLoading } = useSWR<{ portfolio: Portfolio }>("/api/v1/portfolio", fetcher, { refreshInterval: 5000 });
  const { data: ordersData } = useSWR<OrdersResponse>("/api/v1/orders?limit=100", fetcher, { refreshInterval: 5000 });
  const { data: activityData, isLoading: activityLoading, mutate: mutateActivity } = useSWR<ActivityResponse>("/api/v1/trade/activity?limit=25", fetcher, { refreshInterval: 3000 });

  const [updatingWorker, setUpdatingWorker] = React.useState<"start" | "stop" | null>(null);
  const worker = workerData?.worker;
  const portfolio = portfolioData?.portfolio;
  const events = activityData?.events ?? [];
  const openOrders = ordersData?.orders.filter((order) => OPEN_ORDER_STATUSES.includes(order.status)).length ?? 0;
  const filledOrders = ordersData?.orders.filter((order) => order.status === "FILLED").length ?? 0;
  const passedDecisions = events.filter((event) => event.qualityPassed).length;
  const rejectedDecisions = events.length - passedDecisions;
  const pnlUp = (portfolio?.dailyPnl ?? 0) >= 0;

  async function updateWorker(action: "start" | "stop") {
    setUpdatingWorker(action);
    try {
      const res = await fetch("/api/v1/trade/worker", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? `Failed to ${action} worker`);
      await mutateWorker(json, { revalidate: false });
      await mutateActivity();
      toast.success(action === "start" ? "Execution worker started" : "Execution worker stopped");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Worker update failed");
    } finally {
      setUpdatingWorker(null);
    }
  }

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pb-3 pr-1">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Trade</h1>
            <Badge variant={worker?.running ? "success" : "secondary"}>{worker?.running ? "Worker online" : "Worker offline"}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Real-time operator console for worker status, scanner decisions, orders, positions, and account P&amp;L.</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Clock3 className="size-3.5" />Activity refreshes every 3 seconds</div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <div className="space-y-5">
          <WorkerConsole worker={worker} workerError={workerError} workerLoading={workerLoading} updatingWorker={updatingWorker} onRefresh={() => void mutateWorker()} onUpdateWorker={(action) => void updateWorker(action)} />
          <Card>
            <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base font-semibold"><ListChecks className="size-4" />Latest run summary</CardTitle><CardDescription>Recent persisted strategy decisions.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <div className="flex items-center justify-between rounded-md border px-3 py-2"><span className="text-muted-foreground">Decisions</span><span className="font-medium tabular-nums">{events.length}</span></div>
              <div className="flex items-center justify-between rounded-md border px-3 py-2"><span className="text-muted-foreground">Passed quality</span><span className="font-medium tabular-nums text-green-600 dark:text-green-400">{passedDecisions}</span></div>
              <div className="flex items-center justify-between rounded-md border px-3 py-2"><span className="text-muted-foreground">Rejected</span><span className="font-medium tabular-nums text-red-600 dark:text-red-400">{rejectedDecisions}</span></div>
              <div className="flex items-center justify-between rounded-md border px-3 py-2"><span className="text-muted-foreground">Open orders</span><span className="font-medium tabular-nums">{openOrders}</span></div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-4">
            {portfolioLoading ? <><MetricSkeleton /><MetricSkeleton /><MetricSkeleton /><MetricSkeleton /></> : <>
              <MetricCard title="Balance" value={fmtCurrency(portfolio?.equity)} description={`${fmtCurrency(portfolio?.cashBalance)} cash available`} icon={CircleDollarSign} />
              <MetricCard title="Today's P&L" value={`${fmtCurrency(portfolio?.dailyPnl)} (${fmtPct(portfolio?.dailyPnlPct)})`} description={pnlUp ? "Account is up today" : "Account is down today"} icon={TrendingUp} valueClassName={pnlUp ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"} />
              <MetricCard title="Unrealized P&L" value={fmtCurrency(portfolio?.unrealizedPnl)} description={`${fmtCurrency(portfolio?.marketValue)} in open positions`} icon={Activity} valueClassName={(portfolio?.unrealizedPnl ?? 0) >= 0 ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"} />
              <MetricCard title="Orders" value={`${openOrders} open`} description={`${filledOrders} filled in latest 100 orders`} icon={Bot} />
            </>}
          </div>

          <Tabs defaultValue="activity">
            <TabsList>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="orders">Orders</TabsTrigger>
              <TabsTrigger value="positions">Positions</TabsTrigger>
            </TabsList>
            <TabsContent value="activity">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-base font-semibold"><ScanLine className="size-4" />Scanner and decision stream</CardTitle>
                  <CardDescription>Latest scanner, setup, and quality-gate outputs. This panel polls persisted engine decisions.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ScrollArea className="h-140 pr-4">
                    <EngineActivityFeed events={events} isLoading={activityLoading} isWorkerRunning={Boolean(worker?.running)} />
                  </ScrollArea>
                </CardContent>
              </Card>
            </TabsContent>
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
