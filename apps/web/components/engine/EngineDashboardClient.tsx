"use client";

import useSWR, { mutate } from "swr";
import { useState } from "react";
import { AlertTriangle, FileCheck2, Info, PauseCircle, PlayCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const fetcher = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Request failed: ${response.status}`);
  return response.json();
};

type EngineStatus = {
  account: { id: string; mode: "SANDBOX" | "LIVE" };
  health: {
    status: "RUNNING" | "IDLE" | "PAUSED";
    autonomousPaperEnabled: boolean;
    workerRunning: boolean;
    entriesAllowed: boolean;
    exitProtectionAllowed: boolean;
    reasonCodes: string[];
  };
  risk: {
    activeReservationCount: number;
    openRiskAmount: string;
    reservedCashAmount: string;
    dayRealizedPnl: string;
    entriesApproved: number;
    entriesRejected: number;
    locked: boolean;
    lockReason: string | null;
  };
  funnel: Record<string, number>;
  killSwitches: Array<{ id: string; scope: string; reasonCode: string; reason: string; activatedAt: string }>;
  metrics?: {
    closedTrades: number;
    expectancy: string;
    profitFactor: string;
    totalPnl: string;
  };
};

type TradeList = {
  data: Array<{
    id: string;
    symbol: string;
    status: string;
    plannedRiskAmount: string;
    realizedPnl: string;
    openedAt: string | null;
    exitReason: string | null;
    protection: { entryOrderId: string | null; stopOrderId: string | null; targetOrderId: string | null };
  }>;
};

type DecisionItem = {
  id: string;
  outcome: string;
  symbol: string;
  decidedAt: string;
  reasonCodes: string[];
  scoreCardId: string | null;
  inputSnapshot?: unknown;
};

type DecisionList = {
  data: Array<DecisionItem>;
};

type JournalList = {
  data: Array<{
    id: string;
    eventType: string;
    symbol: string | null;
    reasonCodes: string[];
    occurredAt: string;
    tradeId: string | null;
  }>;
};

function statusVariant(status: EngineStatus["health"]["status"]): "success" | "warning" | "outline" {
  if (status === "RUNNING") return "success";
  if (status === "PAUSED") return "warning";
  return "outline";
}

function formatTime(value: string | null | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleString();
}

function MetricCard({ label, value, description }: { label: string; value: string | number; description?: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl">{value}</CardTitle>
      </CardHeader>
      {description && <CardContent className="text-sm text-muted-foreground">{description}</CardContent>}
    </Card>
  );
}

export function EngineDashboardClient() {
  const [isMutating, setIsMutating] = useState(false);
  const [selectedDecision, setSelectedDecision] = useState<DecisionItem | null>(null);
  const { data: status, error: statusError, isLoading: statusLoading } = useSWR<EngineStatus>("/api/v1/engine/status", fetcher, { refreshInterval: 15_000 });
  const { data: trades, isLoading: tradesLoading } = useSWR<TradeList>("/api/v1/engine/trades?status=OPEN&pageSize=10", fetcher, { refreshInterval: 20_000 });
  const { data: decisions, isLoading: decisionsLoading } = useSWR<DecisionList>("/api/v1/engine/decisions?pageSize=10", fetcher, { refreshInterval: 20_000 });
  const { data: journal, isLoading: journalLoading } = useSWR<JournalList>("/api/v1/engine/journal?pageSize=10", fetcher, { refreshInterval: 20_000 });

  async function control(action: "PAUSE" | "RESUME") {
    setIsMutating(true);
    try {
      const response = await fetch("/api/v1/engine/controls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "PAUSE" ? { action, reason: "Operator paused from engine dashboard" } : { action }),
      });
      if (!response.ok) throw new Error(`Control failed: ${response.status}`);
      await mutate("/api/v1/engine/status");
      toast.success(action === "PAUSE" ? "Engine entries paused" : "Engine entries resumed");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Engine control failed");
    } finally {
      setIsMutating(false);
    }
  }

  if (statusLoading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading engine dashboard">
        <Skeleton className="h-20 w-full" />
        <div className="grid gap-4 md:grid-cols-4">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      </div>
    );
  }

  if (statusError || !status) {
    return (
      <Card role="alert">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><AlertTriangle className="size-5" /> Engine dashboard unavailable</CardTitle>
          <CardDescription>Refresh the page or check API permissions for the selected account.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto">
      <section className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Trading Engine</h1>
            <Badge variant={statusVariant(status.health.status)}>{status.health.status}</Badge>
            <Badge variant={status.account.mode === "LIVE" ? "live" : "secondary"}>{status.account.mode}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Autonomous paper: {status.health.autonomousPaperEnabled ? "flag requested" : "off by default"}. Entries {status.health.entriesAllowed ? "allowed" : "blocked"}; exit protection {status.health.exitProtectionAllowed ? "allowed" : "blocked"}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => mutate("/api/v1/engine/status")}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
          <Button variant="outline" disabled={isMutating || !status.health.entriesAllowed} onClick={() => control("PAUSE")}>
            <PauseCircle className="size-4" /> Pause entries
          </Button>
          <Button disabled={isMutating || status.health.entriesAllowed} onClick={() => control("RESUME")}>
            <PlayCircle className="size-4" /> Resume
          </Button>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><FileCheck2 className="size-5" /> Promotion readiness</CardTitle>
            <CardDescription>Autonomous-paper promotion is blocked until real staged evidence is submitted and approved.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <p>
              Use <code className="rounded bg-muted px-1 py-0.5">apps/web/docs/promotion/autonomous-paper-promotion-template.md</code> to collect replay, live-shadow, paper-advisory, paper-session, incident, metric, and human-signature evidence.
            </p>
            <p>
              Admins can evaluate evidence with <code className="rounded bg-muted px-1 py-0.5">POST /api/v1/engine/promotions/evaluate</code>. Passing this gate does not enable autonomous live trading.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Execution safety</CardTitle>
            <CardDescription>Current worker state for autonomous paper execution.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">Autonomous paper flag</span><Badge variant={status.health.autonomousPaperEnabled ? "warning" : "secondary"}>{status.health.autonomousPaperEnabled ? "requested" : "off"}</Badge></div>
            <div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">Worker</span><Badge variant={status.health.workerRunning ? "success" : "outline"}>{status.health.workerRunning ? "running" : "idle"}</Badge></div>
            <div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">Entries</span><Badge variant={status.health.entriesAllowed ? "success" : "warning"}>{status.health.entriesAllowed ? "allowed" : "blocked"}</Badge></div>
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 md:grid-cols-4" aria-label="Risk utilization">
        <MetricCard label="Open risk" value={`$${status.risk.openRiskAmount}`} description={`${status.risk.activeReservationCount} active reservations`} />
        <MetricCard label="Reserved cash" value={`$${status.risk.reservedCashAmount}`} />
        <MetricCard label="Day realized P&L" value={`$${status.risk.dayRealizedPnl}`} />
        <MetricCard label="Approvals / rejections" value={`${status.risk.entriesApproved} / ${status.risk.entriesRejected}`} description={status.risk.locked ? status.risk.lockReason ?? "Daily risk locked" : "Daily risk state unlocked"} />
      </section>

      {status.metrics && (
        <section className="grid gap-4 md:grid-cols-4" aria-label="Strategy Performance">
          <MetricCard label="Total Realized P&L" value={`$${status.metrics.totalPnl}`} description="All closed trades" />
          <MetricCard label="Expectancy" value={`$${status.metrics.expectancy}`} description="Average P&L per trade" />
          <MetricCard label="Profit Factor" value={status.metrics.profitFactor} description="Gross profit / Gross loss" />
          <MetricCard label="Closed Trades" value={status.metrics.closedTrades} description="Lifetime trades completed" />
        </section>
      )}

      <section className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Pipeline funnel</CardTitle>
            <CardDescription>Counts for candidates, decisions, plans, entries, and trades.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            {Object.entries(status.funnel).map(([key, value]) => (
              <div key={key} className="rounded-md border p-3">
                <div className="text-muted-foreground">{key}</div>
                <div className="mt-1 text-xl font-semibold">{value}</div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Active controls</CardTitle>
            <CardDescription>Pause state blocks entries while preserving exits.</CardDescription>
          </CardHeader>
          <CardContent>
            {status.killSwitches.length === 0 ? (
              <p className="text-sm text-muted-foreground">No active kill switches for this account.</p>
            ) : (
              <div className="space-y-3">
                {status.killSwitches.map((item) => (
                  <div key={item.id} className="rounded-md border p-3 text-sm">
                    <div className="font-medium">{item.reasonCode}</div>
                    <div className="text-muted-foreground">{item.reason}</div>
                    <div className="mt-1 text-xs text-muted-foreground">{formatTime(item.activatedAt)}</div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Active trades</CardTitle>
            <CardDescription>Open trade episodes and protection order linkage.</CardDescription>
          </CardHeader>
          <CardContent>
            {tradesLoading ? <Skeleton className="h-36" /> : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Symbol</TableHead><TableHead>Status</TableHead><TableHead>Risk</TableHead><TableHead>Protection</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {(trades?.data ?? []).length === 0 ? (
                    <TableRow><TableCell colSpan={4} className="text-muted-foreground">No active trades.</TableCell></TableRow>
                  ) : trades?.data.map((trade) => (
                    <TableRow key={trade.id}>
                      <TableCell className="font-medium">{trade.symbol}</TableCell>
                      <TableCell>{trade.status}</TableCell>
                      <TableCell>${trade.plannedRiskAmount}</TableCell>
                      <TableCell>{trade.protection.stopOrderId && trade.protection.targetOrderId ? "Stop + target" : "Needs review"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Decision inspector</CardTitle>
            <CardDescription>Recent quality decisions and rejection reasons.</CardDescription>
          </CardHeader>
          <CardContent>
            {decisionsLoading ? <Skeleton className="h-36" /> : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Time</TableHead><TableHead>Symbol</TableHead><TableHead>Outcome</TableHead><TableHead>Reasons</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {(decisions?.data ?? []).length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-muted-foreground">No decisions yet.</TableCell></TableRow>
                  ) : decisions?.data.map((decision) => (
                    <TableRow key={decision.id}>
                      <TableCell>{formatTime(decision.decidedAt)}</TableCell>
                      <TableCell className="font-medium">{decision.symbol}</TableCell>
                      <TableCell>{decision.outcome}</TableCell>
                      <TableCell className="max-w-40 truncate">{decision.reasonCodes?.length ? decision.reasonCodes.join(", ") : "—"}</TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" onClick={() => setSelectedDecision(decision)}>
                          <Info className="size-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent journal</CardTitle>
            <CardDescription>Auditable engine events for the selected account.</CardDescription>
          </CardHeader>
          <CardContent>
            {journalLoading ? <Skeleton className="h-36" /> : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Time</TableHead><TableHead>Event</TableHead><TableHead>Symbol</TableHead><TableHead>Reasons</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {(journal?.data ?? []).length === 0 ? (
                    <TableRow><TableCell colSpan={4} className="text-muted-foreground">No journal entries yet.</TableCell></TableRow>
                  ) : journal?.data.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>{formatTime(entry.occurredAt)}</TableCell>
                      <TableCell>{entry.eventType}</TableCell>
                      <TableCell>{entry.symbol ?? "—"}</TableCell>
                      <TableCell className="max-w-56 truncate">{entry.reasonCodes?.length ? entry.reasonCodes.join(", ") : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </section>

      <Dialog open={Boolean(selectedDecision)} onOpenChange={(open) => !open && setSelectedDecision(null)}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Decision Details: {selectedDecision?.symbol}</DialogTitle>
            <DialogDescription>
              Outcome: <span className="font-semibold">{selectedDecision?.outcome}</span> at {formatTime(selectedDecision?.decidedAt)}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <div>
              <h4 className="font-medium text-foreground">Reason Codes</h4>
              <div className="mt-1 flex flex-wrap gap-1">
                {selectedDecision?.reasonCodes?.length ? (
                  selectedDecision.reasonCodes.map((code) => (
                    <Badge key={code} variant="secondary">
                      {code}
                    </Badge>
                  ))
                ) : (
                  <span className="text-muted-foreground">None</span>
                )}
              </div>
            </div>
            {Boolean(selectedDecision?.scoreCardId) && (
              <div>
                <h4 className="font-medium text-foreground">Score Card ID</h4>
                <p className="font-mono text-xs text-muted-foreground">{selectedDecision?.scoreCardId}</p>
              </div>
            )}
            {Boolean(selectedDecision?.inputSnapshot) && (
              <div>
                <h4 className="font-medium text-foreground">Candidate & Signal Snapshot</h4>
                <pre className="mt-1 max-h-60 overflow-x-auto rounded bg-muted p-2 font-mono text-xs">
                  {JSON.stringify(selectedDecision?.inputSnapshot, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
