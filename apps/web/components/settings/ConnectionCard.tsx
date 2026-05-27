"use client";

import * as React from "react";
import { toast } from "sonner";
import { RefreshCw, Trash2, Zap, CheckCircle2, Clock, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface LinkedAccount {
  id: string;
  name: string;
  cashBalance: number | string;
  mode: string;
  currency: string;
}

interface Connection {
  id: string;
  brokerage: string;
  brokerageName: string;
  status: string;
  lastSyncedAt: string | null;
  accounts: LinkedAccount[];
}

interface ConnectionCardProps {
  connection: Connection;
  onDisconnected?: () => void;
}

function StatusBadge({ status }: { status: string }) {
  const variants: Record<string, { icon: React.ReactNode; label: string; className: string }> = {
    active: {
      icon: <CheckCircle2 className="size-3" />,
      label: "Active",
      className: "bg-green-500/15 text-green-700 dark:text-green-400",
    },
    pending: {
      icon: <Clock className="size-3" />,
      label: "Pending",
      className: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-400",
    },
    error: {
      icon: <AlertCircle className="size-3" />,
      label: "Error",
      className: "bg-red-500/15 text-red-700 dark:text-red-400",
    },
  };

  const v = variants[status] ?? variants.pending;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        v.className,
      )}
    >
      {v.icon}
      {v.label}
    </span>
  );
}

export function ConnectionCard({ connection, onDisconnected }: ConnectionCardProps) {
  const [syncing, setSyncing] = React.useState(false);
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [disconnecting, setDisconnecting] = React.useState(false);

  async function handleSync() {
    setSyncing(true);
    try {
      const res = await fetch(`/api/v1/snaptrade/connections/${connection.id}/sync`, {
        method: "POST",
      });
      if (res.ok) {
        toast.success("Account synced successfully");
      } else {
        toast.error("Sync failed — please try again");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      const res = await fetch(`/api/v1/snaptrade/connections/${connection.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        toast.success("Brokerage disconnected");
        onDisconnected?.();
      } else {
        const json = await res.json().catch(() => ({})) as { error?: string };
        toast.error(json.error ?? "Failed to disconnect");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setDisconnecting(false);
      setDisconnectOpen(false);
    }
  }

  const fmtCash = (val: number | string, currency: string) =>
    Number(val).toLocaleString("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    });

  const fmtDate = (iso: string | null) => {
    if (!iso) return "Never";
    return new Date(iso).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <>
      <div className="rounded-lg border bg-card p-4 space-y-3">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex size-8 items-center justify-center rounded-full bg-orange-500/15">
              <Zap className="size-4 text-orange-500" />
            </div>
            <div>
              <p className="font-semibold text-sm">
                {connection.brokerageName || connection.brokerage || "Brokerage"}
              </p>
              <p className="text-xs text-muted-foreground">
                Last synced: {fmtDate(connection.lastSyncedAt)}
              </p>
            </div>
          </div>
          <StatusBadge status={connection.status} />
        </div>

        {/* Linked accounts */}
        {connection.accounts.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Linked accounts
            </p>
            {connection.accounts.map((acct) => (
              <div
                key={acct.id}
                className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2"
              >
                <span className="text-sm font-medium">{acct.name}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {fmtCash(acct.cashBalance, acct.currency)}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2 pt-1">
          <Button
            variant="outline"
            size="sm"
            onClick={handleSync}
            disabled={syncing}
            className="gap-1.5"
          >
            <RefreshCw className={cn("size-3.5", syncing && "animate-spin")} />
            {syncing ? "Syncing…" : "Sync Now"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDisconnectOpen(true)}
            className="gap-1.5 text-destructive hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
            Disconnect
          </Button>
        </div>
      </div>

      {/* Disconnect confirmation dialog */}
      <AlertDialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect brokerage?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove your{" "}
              <strong>{connection.brokerageName || connection.brokerage}</strong>{" "}
              connection and deactivate all linked live accounts. Your order
              history will be preserved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnecting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
