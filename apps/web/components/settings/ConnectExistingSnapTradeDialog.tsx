"use client";

import * as React from "react";
import { Loader2, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface ConnectExistingSnapTradeDialogProps {
  knownConnectionIds?: string[];
  onConnected?: () => void;
  className?: string;
}

export function ConnectExistingSnapTradeDialog({
  knownConnectionIds = [],
  onConnected,
  className,
}: ConnectExistingSnapTradeDialogProps) {
  const [open, setOpen] = React.useState(false);
  const [snapTradeUserId, setSnapTradeUserId] = React.useState("");
  const [snapTradeUserSecret, setSnapTradeUserSecret] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const pollRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const popupRef = React.useRef<Window | null>(null);
  const popupCheckRef = React.useRef<ReturnType<typeof setInterval> | null>(
    null,
  );

  React.useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (popupCheckRef.current) clearInterval(popupCheckRef.current);
    };
  }, []);

  function stopAll() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (popupCheckRef.current) {
      clearInterval(popupCheckRef.current);
      popupCheckRef.current = null;
    }
    setLoading(false);
  }

  function startPolling(knownIds: string[]) {
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/v1/snaptrade/connections");
        if (!res.ok) return;
        const { connections } = (await res.json()) as {
          connections: { id: string }[];
        };
        const newConn = connections.find((c) => !knownIds.includes(c.id));
        if (newConn) {
          stopAll();
          toast.success("Brokerage connected successfully!");
          onConnected?.();
        }
      } catch {
        // ignore transient errors while polling
      }
    }, 3000);

    timeoutRef.current = setTimeout(
      () => {
        stopAll();
        toast.info(
          "Connection timed out. Please try again if your brokerage wasn't linked.",
        );
      },
      5 * 60 * 1000,
    );
  }

  function watchPopupClose() {
    popupCheckRef.current = setInterval(() => {
      if (popupRef.current?.closed) {
        if (popupCheckRef.current) {
          clearInterval(popupCheckRef.current);
          popupCheckRef.current = null;
        }
        setTimeout(() => {
          if (loading) {
            stopAll();
            toast.info(
              "Popup closed. Try again if your brokerage wasn't linked.",
            );
          }
        }, 4000);
      }
    }, 1000);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!snapTradeUserId.trim() || !snapTradeUserSecret.trim()) return;

    const callbackUrl = `${window.location.origin}/snaptrade/callback`;

    setLoading(true);
    try {
      const res = await fetch("/api/v1/snaptrade/connect-existing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapTradeUserId: snapTradeUserId.trim(),
          snapTradeUserSecret: snapTradeUserSecret.trim(),
          callbackUrl,
        }),
      });

      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(
          json.error ?? "Failed to connect with existing credentials",
        );
        setLoading(false);
        return;
      }

      const { redirectURI } = (await res.json()) as { redirectURI: string };

      const popup = window.open(
        redirectURI,
        "snaptrade-connect",
        "width=640,height=720,scrollbars=yes,resizable=yes",
      );

      if (!popup) {
        toast.error(
          "Popup was blocked. Please allow popups for this site and try again.",
        );
        setLoading(false);
        return;
      }

      popupRef.current = popup;
      setOpen(false);

      // Listen for postMessage from the callback page
      function onMessage(event: MessageEvent) {
        if (event.origin !== window.location.origin) return;
        if (event.data?.type === "SNAPTRADE_CONNECTED") {
          window.removeEventListener("message", onMessage);
          stopAll();
          toast.success("Brokerage connected successfully!");
          onConnected?.();
        } else if (event.data?.type === "SNAPTRADE_ERROR") {
          window.removeEventListener("message", onMessage);
          stopAll();
          toast.error("Failed to finalize connection. Please try again.");
        }
      }
      window.addEventListener("message", onMessage);

      startPolling(knownConnectionIds);
      watchPopupClose();
    } catch {
      toast.error("Network error — please try again");
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className={className}>
          <KeyRound className="size-4" />
          Use existing SnapTrade account
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect existing SnapTrade account</DialogTitle>
          <DialogDescription>
            If you already have a SnapTrade user registered with your personal
            API key, enter your credentials below. You can find them in your
            SnapTrade dashboard or from a previous registration response.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="snapUserId">SnapTrade User ID</Label>
            <Input
              id="snapUserId"
              placeholder="e.g. snaptrade-user-abc123"
              value={snapTradeUserId}
              onChange={(e) => setSnapTradeUserId(e.target.value)}
              disabled={loading}
              autoComplete="off"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="snapUserSecret">SnapTrade User Secret</Label>
            <Input
              id="snapUserSecret"
              type="password"
              placeholder="Your user secret"
              value={snapTradeUserSecret}
              onChange={(e) => setSnapTradeUserSecret(e.target.value)}
              disabled={loading}
              autoComplete="off"
            />
          </div>
          <DialogFooter>
            <Button
              type="submit"
              disabled={
                loading ||
                !snapTradeUserId.trim() ||
                !snapTradeUserSecret.trim()
              }
            >
              {loading ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Connecting…
                </>
              ) : (
                "Connect"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
