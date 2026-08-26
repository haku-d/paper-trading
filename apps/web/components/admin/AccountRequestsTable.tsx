"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type AccountRequestStatus = "PENDING" | "APPROVED" | "REJECTED";

export type AccountRequestRow = {
  id: string;
  email: string;
  status: AccountRequestStatus;
  requestedAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  note: string | null;
};

const statusLabels: Record<AccountRequestStatus, string> = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

const statusBadgeVariants: Record<
  AccountRequestStatus,
  "warning" | "success" | "destructive"
> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "destructive",
};

function formatDate(value: string | null) {
  if (!value) return "—";

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function AccountRequestsTable({
  requests,
}: {
  requests: AccountRequestRow[];
}) {
  const router = useRouter();
  const [selectedRequest, setSelectedRequest] =
    React.useState<AccountRequestRow | null>(null);
  const [password, setPassword] = React.useState("");
  const [initialBalance, setInitialBalance] = React.useState("100000");
  const [submitting, setSubmitting] = React.useState(false);

  function openCreateDialog(request: AccountRequestRow) {
    setSelectedRequest(request);
    setPassword("");
    setInitialBalance("100000");
  }

  function closeCreateDialog() {
    if (submitting) return;
    setSelectedRequest(null);
    setPassword("");
    setInitialBalance("100000");
  }

  async function handleCreateAccount(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedRequest) return;

    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/account-requests/${selectedRequest.id}/approval`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password, initialBalance }),
        },
      );
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        toast.error(json.error ?? "Failed to create account");
        return;
      }

      toast.success(`Created account for ${selectedRequest.email}`);
      setSelectedRequest(null);
      setPassword("");
      setInitialBalance("100000");
      router.refresh();
    } catch {
      toast.error("Network error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Email</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Requested</TableHead>
            <TableHead>Last updated</TableHead>
            <TableHead>Reviewed</TableHead>
            <TableHead>Note</TableHead>
            <TableHead className="text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {requests.map((request) => (
            <TableRow key={request.id}>
              <TableCell className="font-medium">{request.email}</TableCell>
              <TableCell>
                <Badge variant={statusBadgeVariants[request.status]}>
                  {statusLabels[request.status]}
                </Badge>
              </TableCell>
              <TableCell>{formatDate(request.requestedAt)}</TableCell>
              <TableCell>{formatDate(request.updatedAt)}</TableCell>
              <TableCell>{formatDate(request.reviewedAt)}</TableCell>
              <TableCell className="max-w-64 whitespace-normal text-muted-foreground">
                {request.note || "—"}
              </TableCell>
              <TableCell className="text-right">
                {request.status === "PENDING" ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => openCreateDialog(request)}
                  >
                    <UserPlus className="size-3.5" />
                    Create account
                  </Button>
                ) : (
                  <span className="text-sm text-muted-foreground">—</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Dialog open={!!selectedRequest} onOpenChange={(open) => !open && closeCreateDialog()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create user account</DialogTitle>
            <DialogDescription>
              Set the initial password and sandbox balance for{" "}
              <span className="font-medium text-foreground">
                {selectedRequest?.email}
              </span>
              .
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateAccount} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-account-password">Password</Label>
              <Input
                id="new-account-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                minLength={8}
                maxLength={100}
                autoComplete="new-password"
                required
                disabled={submitting}
              />
              <p className="text-xs text-muted-foreground">
                Password must be at least 8 characters.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-account-balance">Initial balance</Label>
              <Input
                id="new-account-balance"
                type="number"
                value={initialBalance}
                onChange={(event) => setInitialBalance(event.target.value)}
                min="0"
                max="1000000000"
                step="0.01"
                inputMode="decimal"
                required
                disabled={submitting}
              />
              <p className="text-xs text-muted-foreground">
                This sets both the account's initial balance and available cash.
              </p>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeCreateDialog}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting && <Loader2 className="size-4 animate-spin" />}
                Create account
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
