"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Bell, BellRing, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SymbolSearch } from "@/components/market/SymbolSearch";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type AlertCondition =
  | "ABOVE"
  | "BELOW"
  | "PERCENT_CHANGE_UP"
  | "PERCENT_CHANGE_DOWN";

type PriceAlert = {
  id: string;
  symbol: string;
  condition: AlertCondition;
  threshold: string | number;
  note: string | null;
  triggered: boolean;
  triggeredAt: string | null;
  createdAt: string;
};

const fetcher = (url: string) => fetch(url).then((res) => res.json());

const conditionLabels: Record<AlertCondition, string> = {
  ABOVE: "Price above",
  BELOW: "Price below",
  PERCENT_CHANGE_UP: "% change up",
  PERCENT_CHANGE_DOWN: "% change down",
};

function formatThreshold(alert: PriceAlert) {
  const value = Number(alert.threshold);
  if (
    alert.condition === "PERCENT_CHANGE_UP" ||
    alert.condition === "PERCENT_CHANGE_DOWN"
  ) {
    return `${value.toFixed(2)}%`;
  }
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

function formatDate(value: string | null) {
  if (!value) return "Not triggered";
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function AlertsPage() {
  const { data, isLoading, mutate } = useSWR<{ alerts: PriceAlert[] }>(
    "/api/v1/alerts",
    fetcher,
    { refreshInterval: 30_000 },
  );

  const [symbol, setSymbol] = React.useState("");
  const [condition, setCondition] = React.useState<AlertCondition>("ABOVE");
  const [threshold, setThreshold] = React.useState("");
  const [note, setNote] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [notificationPermission, setNotificationPermission] = React.useState<
    NotificationPermission | "unsupported"
  >("unsupported");

  React.useEffect(() => {
    if ("Notification" in window) {
      setNotificationPermission(Notification.permission);
    }
  }, []);

  const alerts = data?.alerts ?? [];
  const openAlerts = alerts.filter((alert) => !alert.triggered);
  const triggeredAlerts = alerts.filter((alert) => alert.triggered);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();

    const normalizedSymbol = symbol.trim().toUpperCase();
    if (!normalizedSymbol) {
      toast.error("Select a symbol");
      return;
    }

    setSubmitting(true);

    try {
      const res = await fetch("/api/v1/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: normalizedSymbol,
          condition,
          threshold,
          note,
        }),
      });
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        toast.error(json.error ?? "Failed to create alert");
        return;
      }

      toast.success(`Alert created for ${json.alert.symbol}`);
      setSymbol("");
      setThreshold("");
      setNote("");
      mutate();
    } catch {
      toast.error("Network error");
    } finally {
      setSubmitting(false);
    }
  }

  async function resetAlert(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/v1/alerts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ triggered: false }),
      });
      if (!res.ok) {
        toast.error("Failed to reset alert");
        return;
      }
      toast.success("Alert reset");
      mutate();
    } finally {
      setBusyId(null);
    }
  }

  async function deleteAlert(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/v1/alerts/${id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Failed to delete alert");
        return;
      }
      toast.success("Alert deleted");
      mutate();
    } finally {
      setBusyId(null);
    }
  }

  async function enableBrowserNotifications() {
    if (!("Notification" in window)) {
      toast.error("Browser notifications are not supported in this browser");
      setNotificationPermission("unsupported");
      return;
    }

    if (Notification.permission === "granted") {
      toast.success("Browser notifications are already enabled");
      setNotificationPermission("granted");
      return;
    }

    if (Notification.permission === "denied") {
      toast.error("Browser notifications are blocked for this site");
      setNotificationPermission("denied");
      return;
    }

    const permission = await Notification.requestPermission();
    setNotificationPermission(permission);

    if (permission === "granted") {
      toast.success("Browser notifications enabled for triggered alerts");
    } else if (permission === "denied") {
      toast.error("Browser notifications are blocked for this site");
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Alerts</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Track price and daily movement thresholds while market data streams.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {notificationPermission === "default" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={enableBrowserNotifications}
            >
              <BellRing className="size-4" />
              Enable browser alerts
            </Button>
          )}
          {notificationPermission === "denied" && (
            <Badge variant="outline" className="w-fit text-muted-foreground">
              Browser alerts blocked
            </Badge>
          )}
          <Badge variant="outline" className="w-fit">
            {openAlerts.length} active
          </Badge>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Create Alert</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleSubmit}
            className="grid gap-4 md:grid-cols-[1fr_1.3fr_1fr_1.4fr_auto]"
          >
            <div className="space-y-1.5">
              <Label htmlFor="symbol">Symbol</Label>
              <div className="flex items-center gap-2">
                {symbol && (
                  <Badge variant="secondary" className="font-mono">
                    {symbol}
                  </Badge>
                )}
                <SymbolSearch
                  id="symbol"
                  className="min-w-0 flex-1"
                  placeholder={symbol ? "Change symbol..." : "Search symbol..."}
                  onSelect={(symbol) => setSymbol(symbol.toUpperCase())}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="condition">Condition</Label>
              <Select
                id="condition"
                value={condition}
                onChange={(event) =>
                  setCondition(event.target.value as AlertCondition)
                }
              >
                {Object.entries(conditionLabels).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="threshold">Threshold</Label>
              <Input
                id="threshold"
                value={threshold}
                onChange={(event) => setThreshold(event.target.value)}
                placeholder={
                  condition.startsWith("PERCENT") ? "2.5" : "225.00"
                }
                inputMode="decimal"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="note">Note</Label>
              <Input
                id="note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Optional"
                maxLength={200}
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Bell className="size-4" />
                )}
                Create
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-20 w-full" />
          ))}
        </div>
      ) : alerts.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            No alerts yet.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {[...openAlerts, ...triggeredAlerts].map((alert) => (
            <Card
              key={alert.id}
              className={cn(alert.triggered && "border-green-500/40")}
            >
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{alert.symbol}</span>
                      <Badge
                        variant={alert.triggered ? "success" : "secondary"}
                      >
                        {alert.triggered ? "Triggered" : "Active"}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm">
                      {conditionLabels[alert.condition]}{" "}
                      <span className="font-medium">
                        {formatThreshold(alert)}
                      </span>
                    </p>
                    {alert.note && (
                      <p className="mt-1 text-xs text-muted-foreground truncate">
                        {alert.note}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-muted-foreground">
                      {formatDate(alert.triggeredAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {alert.triggered && (
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        onClick={() => resetAlert(alert.id)}
                        disabled={busyId === alert.id}
                        title="Reset alert"
                      >
                        <RotateCcw className="size-4" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => deleteAlert(alert.id)}
                      disabled={busyId === alert.id}
                      title="Delete alert"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
