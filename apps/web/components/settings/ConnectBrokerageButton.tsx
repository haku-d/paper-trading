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

  // Clean up polling on unmount
  React.useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  function stopPolling() {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    if (timeoutRef.current) { clearTimeout(timeoutRef.current); timeoutRef.current = null; }
    setLoading(false);
  }

  function startPolling(knownIds: string[]) {
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/v1/snaptrade/connections");
        if (!res.ok) return;
        const { connections } = await res.json() as { connections: { id: string }[] };
        const newConn = connections.find((c) => !knownIds.includes(c.id));
        if (newConn) {
          stopPolling();
          toast.success("Brokerage connected successfully!");
          onConnected?.();
        }
      } catch {
        // ignore transient errors while polling
      }
    }, 3000);

    // Stop polling after 5 minutes regardless
    timeoutRef.current = setTimeout(() => {
      stopPolling();
      toast.info("Connection timed out. Please try again if your brokerage wasn't linked.");
    }, 5 * 60 * 1000);
  }

  async function handleConnect() {
    setLoading(true);
    try {
      const res = await fetch("/api/v1/snaptrade/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ broker, reconnect }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({})) as { error?: string };
        toast.error(json.error ?? "Failed to start broker connection");
        setLoading(false);
        return;
      }

      const { redirectURI } = await res.json() as { redirectURI: string };

      // Open the SnapTrade OAuth portal in a popup
      const popup = window.open(
        redirectURI,
        "snaptrade-connect",
        "width=640,height=720,scrollbars=yes,resizable=yes",
      );

      if (!popup) {
        toast.error("Popup was blocked. Please allow popups for this site and try again.");
        setLoading(false);
        return;
      }

      // Start polling for the webhook to fire and create the connection
      startPolling(knownConnectionIds);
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
