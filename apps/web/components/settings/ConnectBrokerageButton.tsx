"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Loader2, Link2 } from "lucide-react";
import { toast } from "sonner";

interface ConnectBrokerageButtonProps {
  /** Prefill a specific broker slug (e.g. "WEALTHSIMPLE"). Optional. */
  broker?: string;
  /** Authorization ID to reconnect an existing connection. Optional. */
  reconnect?: string;
  /** Callback fired when a new connection is detected. */
  onConnected?: () => void;
  /** Already-known connection IDs; used to detect newly created connections. */
  knownConnectionIds?: string[];
  className?: string;
}

export function ConnectBrokerageButton({
  broker,
  reconnect,
  onConnected,
  knownConnectionIds = [],
  className,
}: ConnectBrokerageButtonProps) {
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

  /** Watch for the popup being manually closed without completing the flow. */
  function watchPopupClose() {
    popupCheckRef.current = setInterval(() => {
      if (popupRef.current?.closed) {
        if (popupCheckRef.current) {
          clearInterval(popupCheckRef.current);
          popupCheckRef.current = null;
        }
        // Give polling a few more seconds in case the message already fired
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

  async function handleConnect() {
    setLoading(true);

    // Build the callback URL — SnapTrade will redirect the popup here after connecting
    const callbackUrl = `${window.location.origin}/snaptrade/callback`;

    try {
      const res = await fetch("/api/v1/snaptrade/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ broker, reconnect, callbackUrl }),
      });

      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(json.error ?? "Failed to start broker connection");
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

      // Listen for the callback page posting back that connection is done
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

      // Polling is kept as a fallback (handles webhook-based flows too)
      startPolling(knownConnectionIds);
      watchPopupClose();
    } catch {
      toast.error("Network error — please try again");
      setLoading(false);
    }
  }

  return (
    <Button onClick={handleConnect} disabled={loading} className={className}>
      {loading ? (
        <>
          <Loader2 className="size-4 animate-spin" />
          Waiting for connection…
        </>
      ) : (
        <>
          <Link2 className="size-4" />
          {reconnect ? "Reconnect" : "Connect Brokerage"}
        </>
      )}
    </Button>
  );
}
