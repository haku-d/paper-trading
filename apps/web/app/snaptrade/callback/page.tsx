"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

export default function SnapTradeCallbackPage() {
  const [status, setStatus] = useState<"syncing" | "done" | "error">("syncing");

  useEffect(() => {
    async function run() {
      try {
        const res = await fetch("/api/v1/snaptrade/sync", { method: "POST" });
        if (!res.ok) throw new Error("sync failed");
        setStatus("done");
        if (window.opener) {
          window.opener.postMessage(
            { type: "SNAPTRADE_CONNECTED" },
            window.location.origin,
          );
          window.close();
        }
      } catch {
        setStatus("error");
        if (window.opener) {
          window.opener.postMessage(
            { type: "SNAPTRADE_ERROR" },
            window.location.origin,
          );
        }
      }
    }
    run();
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="text-center space-y-4 p-8">
        {status === "syncing" && (
          <>
            <Loader2 className="size-10 animate-spin mx-auto text-primary" />
            <p className="text-lg font-medium">Finalizing connection…</p>
            <p className="text-sm text-muted-foreground">
              Please wait while we sync your account.
            </p>
          </>
        )}
        {status === "done" && (
          <>
            <CheckCircle2 className="size-10 mx-auto text-green-500" />
            <p className="text-lg font-medium">Brokerage connected!</p>
            <p className="text-sm text-muted-foreground">
              You can close this window.
            </p>
          </>
        )}
        {status === "error" && (
          <>
            <XCircle className="size-10 mx-auto text-destructive" />
            <p className="text-lg font-medium">Something went wrong</p>
            <p className="text-sm text-muted-foreground">
              Please close this window and try again.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
