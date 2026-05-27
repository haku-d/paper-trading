"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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
import { useTradingModeStore } from "@/store/trading-mode";
import { PlusCircle, X } from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Order {
  id: string;
  clientOrderId: string;
  symbol: string;
  side: string;
  orderType: string;
  timeInForce: string;
  qty: number | string | null;
  notional: number | string | null;
  limitPrice: number | string | null;
  stopPrice: number | string | null;
  status: string;
  filledQty: number | string | null;
  filledAvgPrice: number | string | null;
  submittedAt: string;
}

export interface OrderBlotterProps {
  onPlaceOrder?: (symbol?: string) => void;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const fetcher = (url: string) => fetch(url).then((r) => r.json());

/** Statuses shown in the "Open" tab */
const OPEN_STATUSES = new Set([
  "PENDING_NEW",
  "ACCEPTED",
  "OPEN",
  "PARTIALLY_FILLED",
  "PENDING_CANCEL",
  "PENDING_REPLACE",
]);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sideBadgeClass(side: string) {
  const isBuy = side === "BUY" || side === "BUY_TO_COVER";
  return isBuy
    ? "border-transparent bg-green-500/15 text-green-700 dark:bg-green-500/20 dark:text-green-400"
    : "border-transparent bg-red-500/15 text-red-700 dark:bg-red-500/20 dark:text-red-400";
}

type BadgeVariant =
  | "default"
  | "secondary"
  | "destructive"
  | "outline"
  | "success"
  | "warning";

function statusBadgeVariant(status: string): BadgeVariant {
  switch (status) {
    case "OPEN":
    case "ACCEPTED":
    case "PENDING_NEW":
    case "PARTIALLY_FILLED":
    case "PENDING_CANCEL":
    case "PENDING_REPLACE":
      return "default"; // blue via primary
    case "FILLED":
      return "success";
    case "CANCELED":
    case "REJECTED":
    case "EXPIRED":
      return "destructive";
    case "DONE_FOR_DAY":
    case "REPLACED":
    case "SUSPENDED":
      return "secondary";
    default:
      return "outline";
  }
}

function fmtCurrency(val: number | string | null | undefined): string {
  if (val == null) return "—";
  const n = Number(val);
  if (isNaN(n)) return "—";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

function fmtQty(val: number | string | null | undefined): string {
  if (val == null) return "—";
  const n = Number(val);
  if (isNaN(n) || n === 0) return "—";
  return n.toLocaleString();
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ─── OrderTableBody ───────────────────────────────────────────────────────────

function OrderTableBody({
  orders,
  showCancel,
  onCancel,
  cancelingId,
}: {
  orders: Order[];
  showCancel: boolean;
  onCancel?: (id: string) => void;
  cancelingId?: string | null;
}) {
  const colspan = showCancel ? 11 : 10;

  if (!orders.length) {
    return (
      <TableRow>
        <TableCell
          colSpan={colspan}
          className="py-12 text-center text-sm text-muted-foreground"
        >
          {showCancel ? "No open orders" : "No order history"}
        </TableCell>
      </TableRow>
    );
  }

  return (
    <>
      {orders.map((order) => {
        const limitOrStop =
          order.limitPrice != null
            ? fmtCurrency(order.limitPrice)
            : order.stopPrice != null
              ? fmtCurrency(order.stopPrice)
              : "—";

        return (
          <TableRow key={order.id}>
            <TableCell className="font-mono font-semibold">
              {order.symbol}
            </TableCell>

            <TableCell>
              <Badge className={cn("text-xs", sideBadgeClass(order.side))}>
                {order.side}
              </Badge>
            </TableCell>

            <TableCell className="text-xs">
              {order.orderType.replace(/_/g, " ")}
            </TableCell>

            <TableCell className="text-xs">{order.timeInForce}</TableCell>

            <TableCell className="text-right text-xs tabular-nums">
              {fmtQty(order.qty)}
            </TableCell>

            <TableCell className="text-right text-xs tabular-nums">
              {limitOrStop}
            </TableCell>

            <TableCell>
              <Badge
                variant={statusBadgeVariant(order.status)}
                className="text-xs whitespace-nowrap"
              >
                {order.status.replace(/_/g, " ")}
              </Badge>
            </TableCell>

            <TableCell className="text-right text-xs tabular-nums">
              {fmtQty(order.filledQty)}
            </TableCell>

            <TableCell className="text-right text-xs tabular-nums">
              {fmtCurrency(order.filledAvgPrice)}
            </TableCell>

            <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
              {fmtTime(order.submittedAt)}
            </TableCell>

            {showCancel && (
              <TableCell>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                  onClick={() => onCancel?.(order.id)}
                  disabled={cancelingId === order.id}
                  title="Cancel order"
                >
                  <X className="size-3.5" />
                  <span className="sr-only">Cancel order</span>
                </Button>
              </TableCell>
            )}
          </TableRow>
        );
      })}
    </>
  );
}

// ─── OrderTable ───────────────────────────────────────────────────────────────

function OrderTable({
  orders,
  showCancel,
  onCancel,
  cancelingId,
}: {
  orders: Order[];
  showCancel: boolean;
  onCancel?: (id: string) => void;
  cancelingId?: string | null;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead>Side</TableHead>
          <TableHead>Type</TableHead>
          <TableHead>TIF</TableHead>
          <TableHead className="text-right">Qty</TableHead>
          <TableHead className="text-right">Limit / Stop</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Filled Qty</TableHead>
          <TableHead className="text-right">Avg Fill</TableHead>
          <TableHead>Time</TableHead>
          {showCancel && <TableHead className="w-10" />}
        </TableRow>
      </TableHeader>
      <TableBody>
        <OrderTableBody
          orders={orders}
          showCancel={showCancel}
          onCancel={onCancel}
          cancelingId={cancelingId}
        />
      </TableBody>
    </Table>
  );
}

// ─── OrderBlotter ─────────────────────────────────────────────────────────────

export function OrderBlotter({ onPlaceOrder }: OrderBlotterProps) {
  // Open orders — refresh every 3 s so fills show up quickly
  const {
    data: openData,
    isLoading: openLoading,
    mutate: mutateOpen,
  } = useSWR<{ orders: Order[] }>("/api/v1/orders?status=open", fetcher, {
    refreshInterval: 3000,
  });

  // All orders for history tab — refresh less aggressively
  const {
    data: allData,
    isLoading: allLoading,
    mutate: mutateAll,
  } = useSWR<{ orders: Order[] }>("/api/v1/orders?limit=100", fetcher, {
    refreshInterval: 10000,
  });

  const [cancelingId, setCancelingId] = React.useState<string | null>(null);
  const [liveConfirmId, setLiveConfirmId] = React.useState<string | null>(null);
  const mode = useTradingModeStore((s) => s.mode);

  const openOrders = openData?.orders ?? [];
  // History = everything that is NOT in an "open" status bucket
  const historyOrders = (allData?.orders ?? []).filter(
    (o) => !OPEN_STATUSES.has(o.status),
  );

  // ─── Cancel handler ─────────────────────────────────────────────────────

  async function handleCancel(id: string) {
    // Live mode: require confirmation before canceling
    if (mode === "live") {
      setLiveConfirmId(id);
      return;
    }
    await performCancel(id);
  }

  async function performCancel(id: string) {
    setCancelingId(id);
    try {
      const res = await fetch(`/api/v1/orders/${id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Order canceled");
        await Promise.all([mutateOpen(), mutateAll()]);
      } else {
        const json = await res.json();
        toast.error(json?.error ?? "Failed to cancel order");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setCancelingId(null);
    }
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <>
      <div className="space-y-4">
        {/* Toolbar */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {openOrders.length > 0 && (
              <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
                {openOrders.length} open
              </span>
            )}
          </div>
          <Button size="sm" onClick={() => onPlaceOrder?.()}>
            <PlusCircle className="size-4" />
            Place Order
          </Button>
        </div>

        {/* Tabs */}
        <Tabs defaultValue="open">
          <TabsList>
            <TabsTrigger value="open" className="gap-1.5">
              Open
              {openOrders.length > 0 && (
                <span className="rounded-full bg-primary text-primary-foreground px-1.5 py-px text-[10px] font-bold leading-none">
                  {openOrders.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>

          {/* Open orders tab */}
          <TabsContent value="open" className="mt-3">
            {openLoading ? (
              <div className="space-y-2 pt-2">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : (
              <OrderTable
                orders={openOrders}
                showCancel
                onCancel={handleCancel}
                cancelingId={cancelingId}
              />
            )}
          </TabsContent>

          {/* History tab */}
          <TabsContent value="history" className="mt-3">
            {allLoading ? (
              <div className="space-y-2 pt-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : (
              <OrderTable orders={historyOrders} showCancel={false} />
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Live cancel confirmation dialog */}
      <AlertDialog
        open={liveConfirmId !== null}
        onOpenChange={(open) => {
          if (!open) setLiveConfirmId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel live order?</AlertDialogTitle>
            <AlertDialogDescription>
              This cancellation request will be sent to your brokerage. The
              order may already be partially or fully filled before the
              cancellation is processed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelingId !== null}>
              Go Back
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelingId !== null}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                if (liveConfirmId) {
                  const id = liveConfirmId;
                  setLiveConfirmId(null);
                  await performCancel(id);
                }
              }}
            >
              {cancelingId !== null ? "Canceling…" : "Cancel Order"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
